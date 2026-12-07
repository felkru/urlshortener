"use strict";
require("dotenv").config();
const path = require("path");
const express = require("express");
const auth = require("./lib/auth");
const rules = require("./lib/validate");
const pages = require("./lib/pages");
const { Previews } = require("./lib/previews");
const { pdfInfo, isPdfLink, interstitialPage } = require("./lib/interstitial");
const { randomSlug } = require("./lib/slug");
const fs = require("fs");

const USERNAME_RE = /^[a-z0-9][a-z0-9._@+-]{0,63}$/;

function createApp({ store, config }) {
  const origin = config.publicOrigin;
  const ownHost = new URL(origin).host;
  const log = config.log || console.log;
  const sessions = new auth.Sessions(config.sessionSecret);
  const tokenEnabled = typeof config.apiToken === "string" && config.apiToken.length >= 32;
  const setupEnabled = typeof config.setupToken === "string" && config.setupToken.length >= 32;
  // Three separate counters, so noise on one door never locks another: passwords, the setup
  // token, and API tokens (no cap across addresses there: a 256-bit token cannot be guessed,
  // and a stranger must not be able to stop the owner's scripts).
  const failures = new auth.FailureLimiter(config.failureLimits);
  const setupFailures = new auth.FailureLimiter(config.failureLimits);
  const tokenFailures = new auth.FailureLimiter({ ...config.failureLimits, globalMax: Infinity });
  // Addresses the owner has signed in from skip the cap across addresses (not their own backoff).
  const knownAddress = (req) => Boolean(store.user && Array.isArray(store.user.known_addresses) && store.user.known_addresses.includes(req.ipKey));
  // One write to the link list at a time, so "does it exist?" and "store it" cannot interleave.
  let writes = Promise.resolve();
  const exclusive = (fn) => {
    const run = writes.then(fn, fn);
    writes = run.catch(() => {});
    return run;
  };
  const redirectRate = new auth.RateWindow(config.redirectsPerMinute || 240, 60_000);
  const adminRate = new auth.RateWindow(config.adminPerMinute || 120, 60_000);
  const dataDir = config.dataDir || path.join(__dirname, "data");
  const previews = new Previews(path.join(dataDir, "previews"));
  const downloadsDir = path.join(dataDir, "downloads");
  const newSlug = config.randomSlug || (() => randomSlug());

  const app = express();
  app.disable("x-powered-by");
  app.disable("etag");
  app.set("query parser", "simple");

  const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

  // ---- every response: security headers, and who is asking --------------------------------
  app.use((req, res, next) => {
    res.set({
      "Content-Security-Policy":
        "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; " +
        "form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      // same-origin, not no-referrer: with no-referrer browsers send "Origin: null" on form posts,
      // and the origin check below needs the real one. Other sites still get no referrer.
      "Referrer-Policy": "same-origin",
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Permissions-Policy": "camera=(), microphone=(), geolocation=(), clipboard-read=(self), clipboard-write=(self)",
      "Strict-Transport-Security": "max-age=31536000",
      "Cache-Control": "no-store",
    });
    req.clientIp = auth.clientIp(req);
    req.ipKey = auth.ipKey(req.clientIp);
    next();
  });

  // Host names that only serve the public part (short links, previews, the download): the login,
  // the admin page and the API answer 404 there, so they stay reachable through the main host only.
  const publicOnlyHosts = new Set((config.publicOnlyHosts || []).map((h) => String(h).trim().toLowerCase()).filter(Boolean));
  const ADMIN_PATH = /^\/(?:api|login|logout|setup|account)(?:\/|$)/i;
  const hostOf = (req) => String(req.headers.host || "").toLowerCase().replace(/:\d+$/, "");
  const publicOnly = (req) => publicOnlyHosts.has(hostOf(req));
  app.use((req, res, next) => {
    if (publicOnly(req) && ADMIN_PATH.test(req.path)) return res.status(404).json({ error: "not found" });
    next();
  });

  function tooMany(res, seconds, asPage) {
    res.set("Retry-After", String(seconds));
    res.status(429);
    const text = `Too many attempts. Try again in ${seconds} seconds.`;
    return asPage ? res.send(pages.messagePage("Slow down", text)) : res.json({ error: text, retry_after: seconds });
  }

  const limit = (rate) => (req, res, next) => {
    const seconds = rate.hit(req.ipKey);
    return seconds ? tooMany(res, seconds, false) : next();
  };

  // ---- who is signed in: a bearer token (agents) or the session cookie (browser) ------------
  function identify(req, res, next) {
    req.auth = null;
    const header = req.headers.authorization;
    if (typeof header === "string" && header) {
      const m = /^Bearer ([A-Za-z0-9._~+/=-]{1,256})$/.exec(header);
      if (m && tokenEnabled && auth.safeEqual(m[1], config.apiToken)) {
        req.auth = { kind: "token" };
        return next();
      }
      const wait = tokenFailures.waitMs(req.ipKey);
      if (wait) return tooMany(res, Math.ceil(wait / 1000), false);
      tokenFailures.fail(req.ipKey);
      log(`auth: wrong API token from ${req.clientIp}`);
      res.set("WWW-Authenticate", "Bearer");
      return res.status(401).json({ error: "invalid token" });
    }
    const cookie = auth.readCookie(req, auth.COOKIE_NAME);
    if (cookie && store.user) {
      const session = sessions.read(cookie, store.user.session_epoch || 0);
      if (session) req.auth = { kind: "session", csrf: session.csrf, username: store.user.username };
    }
    next();
  }

  // A browser request that changes something must come from our own pages: the Origin header
  // (or Sec-Fetch-Site) has to say so, and it has to carry the session's CSRF token.
  function sameOrigin(req) {
    const o = req.headers.origin;
    if (typeof o === "string" && o && o !== "null") return o === origin;
    // No usable Origin (some privacy settings send "null"): the browser-set Sec-Fetch-Site decides.
    const site = req.headers["sec-fetch-site"];
    if (typeof site === "string" && site) return site === "same-origin";
    return o !== "null"; // neither header: not a browser, so there is no victim's cookie to ride on
  }

  function requireCsrf(req, res, next) {
    if (req.method === "GET" || req.method === "HEAD" || req.auth.kind !== "session") return next();
    const sent = req.headers["x-csrf-token"] || (req.body && req.body._csrf);
    if (!sameOrigin(req) || typeof sent !== "string" || !auth.safeEqual(sent, req.auth.csrf)) {
      return res.status(403).json({ error: "request did not come from the shortener's own page" });
    }
    next();
  }

  function requireSessionPage(req, res, next) {
    if (req.auth && req.auth.kind === "session") return next();
    res.redirect(303, "/login");
  }

  app.use("/public", express.static(path.join(__dirname, "public"), { index: false, dotfiles: "ignore", maxAge: "10m" }));
  app.use("/public", (req, res) => res.status(404).json({ error: "not found" }));

  app.use(express.urlencoded({ extended: false, limit: "8kb", parameterLimit: 20 }));
  // Previews carry a screenshot: their route parses its own, larger body after the login check.
  const PREVIEW_PATH = /^\/api\/links\/[^/]+\/preview\/?$/i; // as loose as Express's own route matching
  const smallJson = express.json({ limit: "8kb" });
  const previewJson = express.json({ limit: "2100kb" });
  app.use((req, res, next) => (PREVIEW_PATH.test(req.path) ? next() : smallJson(req, res, next)));

  // ---- pages --------------------------------------------------------------------------------
  // On a public-only host "/" is the "open a source" page: a box for the code under a source, so
  // the code need not be typed into the address bar. /?q=<code> answers with a page that moves on to the short link.
  const typedSlug = (text) => String(text).trim().replace(/^.*\//, "").toLowerCase().replace(/[\s-]+/g, "");
  app.get("/", (req, res, next) => {
    if (!publicOnly(req)) return next();
    limit(redirectRate)(req, res, () => {
      res.set("Content-Security-Policy",
        "default-src 'none'; script-src 'self'; style-src 'self'; connect-src https://stats.corrigible.org; " +
        "form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
      const host = hostOf(req);
      const q = typeof req.query.q === "string" ? req.query.q.slice(0, 200) : "";
      if (!q.trim()) return res.send(pages.lookupPage({ host }));
      const exact = q.trim().replace(/^.*\//, "");
      const slug = typeof store.links.get(exact) === "string" ? exact : typedSlug(q);
      if (slug && typeof store.links.get(slug) === "string") return res.send(pages.lookupFoundPage(slug));
      res.status(404).send(pages.lookupPage({
        host, value: q,
        error: "No source has this code. Check the letters: they alternate consonant and vowel, and the only vowels are a, e and u.",
      }));
    });
  });

  app.get("/", limit(adminRate), identify, (req, res) => {
    const host = String(req.headers.host || "").toLowerCase();
    if (host !== ownHost && !/^localhost(:\d+)?$/.test(host)) {
      return res.redirect(301, "https://www.felix-krueckel.com/");
    }
    if (!req.auth || req.auth.kind !== "session") return res.redirect(303, "/login");
    res.sendFile(path.join(__dirname, "views", "admin.html"), { cacheControl: false });
  });

  app.get("/login", limit(adminRate), identify, (req, res) => {
    if (!sessions.enabled) return res.status(503).send(pages.messagePage("Login is switched off", "The server has no session secret set."));
    if (req.auth && req.auth.kind === "session") return res.redirect(303, "/");
    res.send(pages.loginPage());
  });

  app.post("/login", limit(adminRate), wrap(async (req, res) => {
    if (!sessions.enabled) return res.status(503).send(pages.messagePage("Login is switched off", "The server has no session secret set."));
    if (!sameOrigin(req)) return res.status(403).send(pages.messagePage("Not allowed", "Please sign in from the shortener's own page."));
    const wait = failures.waitMs(req.ipKey, Date.now(), { skipGlobal: knownAddress(req) });
    if (wait) return tooMany(res, Math.ceil(wait / 1000), true);
    const username = typeof req.body.username === "string" ? req.body.username.trim().toLowerCase() : "";
    const password = typeof req.body.password === "string" ? req.body.password : "";
    // Counted before the check, so a burst of parallel tries cannot slip past the limit.
    const ticket = failures.fail(req.ipKey);
    const user = await store.refreshUser();
    const fits = username.length <= 64 && password.length > 0 && password.length <= auth.PASSWORD_MAX;
    const passwordOk = await auth.verifyPassword(fits ? password : "", user && user.password);
    const ok = Boolean(user) && fits && passwordOk && auth.safeEqual(username, user.username);
    if (!ok) {
      log(`auth: failed login from ${req.clientIp}`);
      const locked = failures.waitMs(req.ipKey, Date.now(), { skipGlobal: knownAddress(req) });
      const hint = locked ? ` Too many tries: wait ${Math.ceil(locked / 1000)} seconds.` : "";
      if (locked) res.set("Retry-After", String(Math.ceil(locked / 1000)));
      return res.status(401).send(pages.loginPage({ error: "Wrong user name or password." + hint, username: username.slice(0, 64) }));
    }
    failures.success(req.ipKey, ticket);
    log(`auth: login from ${req.clientIp}`);
    if (!knownAddress(req)) {
      const known = [req.ipKey, ...(Array.isArray(user.known_addresses) ? user.known_addresses : [])].slice(0, 8);
      await store.updateUser({ known_addresses: known, updated_at: new Date() });
    }
    sessions.setCookie(res, sessions.issue(user.session_epoch || 0));
    res.redirect(303, "/");
  }));

  // First-time setup: only while no user exists, and only with the setup token from the
  // server's environment. Afterwards both routes answer 404 like any unknown page.
  async function setupOpen(req, res, token) {
    const notFound = () => { res.status(404).json({ error: "not found" }); return false; };
    if (!sessions.enabled || !setupEnabled || store.user) return notFound();
    const wait = setupFailures.waitMs(req.ipKey);
    if (wait) { tooMany(res, Math.ceil(wait / 1000), true); return false; }
    // Counted before the check, like a password try.
    const ticket = setupFailures.fail(req.ipKey);
    if (typeof token !== "string" || !auth.safeEqual(token, config.setupToken)) return notFound();
    setupFailures.success(req.ipKey, ticket);
    if (await store.refreshUser()) return notFound();
    return true;
  }

  app.get("/setup", limit(adminRate), wrap(async (req, res) => {
    if (!(await setupOpen(req, res, req.query.token))) return;
    res.send(pages.setupPage({ token: req.query.token, min: auth.PASSWORD_MIN, max: auth.PASSWORD_MAX }));
  }));

  app.post("/setup", limit(adminRate), wrap(async (req, res) => {
    if (!sameOrigin(req)) return res.status(403).send(pages.messagePage("Not allowed", "Please use the setup page itself."));
    if (!(await setupOpen(req, res, req.body.token))) return;
    const username = typeof req.body.username === "string" ? req.body.username.trim().toLowerCase() : "";
    let error = USERNAME_RE.test(username) ? null : "User name: 1 to 64 characters from a-z, 0-9 and . _ @ + -";
    error = error || auth.checkNewPassword(req.body.password, req.body.password2);
    if (error) {
      return res.status(400).send(pages.setupPage({ token: req.body.token, error, username, min: auth.PASSWORD_MIN, max: auth.PASSWORD_MAX }));
    }
    const password = await auth.hashPassword(req.body.password);
    const created = await store.createUser({
      username, password, session_epoch: 1, known_addresses: [req.ipKey], created_at: new Date(), updated_at: new Date(),
    });
    if (!created) return res.status(404).json({ error: "not found" });
    log(`auth: login created for "${username}" from ${req.clientIp}; the setup page is closed now`);
    sessions.setCookie(res, sessions.issue(store.user.session_epoch));
    res.redirect(303, "/");
  }));

  // Signing out raises the session epoch, which ends every session of the one user.
  app.post("/logout", limit(adminRate), identify, requireSessionPage, requireCsrf, wrap(async (req, res) => {
    await store.updateUser({ updated_at: new Date() }, { session_epoch: 1 });
    sessions.clearCookie(res);
    res.redirect(303, "/login");
  }));

  function requireSessionJson(req, res, next) {
    if (req.auth && req.auth.kind === "session") return next();
    res.status(401).json({ error: "sign in in the browser to change the password" });
  }

  app.post("/account/password", limit(adminRate), identify, requireSessionJson, requireCsrf, wrap(async (req, res) => {
    const wait = failures.waitMs(req.ipKey, Date.now(), { skipGlobal: knownAddress(req) });
    if (wait) return tooMany(res, Math.ceil(wait / 1000), false);
    const current = typeof req.body.current === "string" ? req.body.current : "";
    const ticket = failures.fail(req.ipKey);
    const user = await store.refreshUser();
    if (!user || current.length > auth.PASSWORD_MAX || !(await auth.verifyPassword(current, user.password))) {
      return res.status(403).json({ error: "The current password is wrong." });
    }
    failures.success(req.ipKey, ticket);
    const error = auth.checkNewPassword(req.body.password, req.body.password2);
    if (error) return res.status(400).json({ error });
    const password = await auth.hashPassword(req.body.password);
    const updated = await store.updateUser({ password, updated_at: new Date() }, { session_epoch: 1 });
    log(`auth: password changed from ${req.clientIp}`);
    sessions.setCookie(res, sessions.issue(updated.session_epoch));
    res.json({ ok: true });
  }));

  // ---- API: the same routes for the admin page (cookie + CSRF token) and for agents (token) --
  const api = express.Router();
  api.use(limit(adminRate), identify, (req, res, next) => {
    if (req.auth) return next();
    res.set("WWW-Authenticate", "Bearer");
    res.status(401).json({ error: "login or API token required" });
  });
  api.use(requireCsrf);
  api.use((req, res, next) => {
    if (store.ready) return next();
    res.set("Retry-After", "5");
    res.status(503).json({ error: "database not reachable yet" });
  });

  const shortUrl = (slug) => `${origin}/${encodeURIComponent(slug)}`;

  api.get("/session", (req, res) => {
    res.json(req.auth.kind === "session" ? { kind: "session", username: req.auth.username, csrf: req.auth.csrf } : { kind: "token" });
  });

  api.get("/links", (req, res) => {
    const links = [...store.links].map(([slug, url]) => ({ slug, url, preview: Boolean(rules.SLUG_RE.test(slug) && previews.get(slug)) }));
    res.json({ count: links.length, links });
  });

  api.post("/links", wrap((req, res) => exclusive(async () => {
    const target = rules.normalizeTarget(req.body.url, ownHost);
    if (!target.ok) return res.status(400).json({ error: target.error });
    let slug = req.body.slug;
    if (req.body.random === true && (slug === undefined || slug === null || slug === "")) {
      // easy to type and read (see lib/slug.js); a taken one is drawn again
      slug = newSlug();
      for (let i = 0; i < 20 && store.links.has(slug); i++) slug = newSlug();
      if (store.links.has(slug)) return res.status(503).json({ error: "no free random slug found, try again" });
    } else if (slug === undefined || slug === null || slug === "") {
      let n = store.links.size;
      while (store.links.has(String(n))) n += 1;
      slug = String(n);
    }
    const checked = rules.checkSlug(slug);
    if (!checked.ok) return res.status(400).json({ error: checked.error });
    if (store.links.has(slug)) return res.status(409).json({ error: "slug already exists; change it with PUT", slug });
    if (store.links.size >= rules.MAX_LINKS) return res.status(409).json({ error: `limit of ${rules.MAX_LINKS} links reached` });
    await store.putLink(slug, target.url);
    log(`links: created "${slug}" (${req.auth.kind})`);
    res.status(201).json({ slug, url: target.url, short_url: shortUrl(slug) });
  })));

  function existing(req, res) {
    const slug = req.params.slug;
    if (!store.links.has(slug)) { res.status(404).json({ error: "no such slug" }); return null; }
    if (!rules.SLUG_RE.test(slug) && !rules.isManageableLegacySlug(slug)) {
      res.status(400).json({ error: "this old slug can only be changed in the database" });
      return null;
    }
    return slug;
  }

  api.put("/links/:slug", wrap((req, res) => exclusive(async () => {
    const slug = existing(req, res);
    if (slug === null) return;
    const target = rules.normalizeTarget(req.body.url, ownHost);
    if (!target.ok) return res.status(400).json({ error: target.error });
    if (store.links.get(slug) !== target.url) previews.remove(slug); // a preview belongs to its target
    await store.putLink(slug, target.url);
    log(`links: changed "${slug}" (${req.auth.kind})`);
    res.json({ slug, url: target.url, short_url: shortUrl(slug) });
  })));

  api.delete("/links/:slug", wrap((req, res) => exclusive(async () => {
    const slug = existing(req, res);
    if (slug === null) return;
    await store.deleteLink(slug);
    previews.remove(slug);
    log(`links: deleted "${slug}" (${req.auth.kind})`);
    res.json({ deleted: slug });
  })));

  // Preview of a link to a passage in a PDF: { page, quote, image (base64 JPEG or PNG) }.
  api.put("/links/:slug/preview", previewJson, (req, res) => {
    const slug = req.params.slug;
    if (!store.links.has(slug)) return res.status(404).json({ error: "no such slug" });
    const r = previews.put(slug, req.body || {});
    if (r.error) return res.status(400).json({ error: r.error });
    log(`links: preview for "${slug}" (${req.auth.kind})`);
    res.json({ slug, preview: r.preview });
  });
  api.get("/links/:slug/preview", (req, res) => {
    const meta = store.links.has(req.params.slug) && previews.get(req.params.slug);
    if (!meta) return res.status(404).json({ error: "no preview" });
    res.json({ slug: req.params.slug, preview: meta });
  });
  api.delete("/links/:slug/preview", (req, res) => {
    previews.remove(req.params.slug);
    res.json({ deleted: req.params.slug });
  });

  api.use((req, res) => res.status(404).json({ error: "not found" }));
  app.use("/api", api);

  // ---- public files of PDF highlight links: screenshots and the extension -------------------
  app.get("/preview/:file", limit(redirectRate), (req, res) => {
    const m = /^([A-Za-z0-9_-]{1,64})\.(jpg|png)$/.exec(req.params.file);
    const img = m && store.links.has(m[1]) && previews.image(m[1]);
    if (!img || !img.path.endsWith("." + m[2])) return res.status(404).json({ error: "not found" });
    // the page links it with ?v=<version>, so a replaced screenshot gets a new URL
    res.set("Cache-Control", "public, max-age=600");
    res.type(img.type);
    fs.createReadStream(img.path).on("error", () => res.status(404).end()).pipe(res);
  });

  app.get("/download/pdf-highlight-links.zip", limit(redirectRate), (req, res) => {
    const file = path.join(downloadsDir, "pdf-highlight-links.zip");
    if (!fs.existsSync(file)) return res.status(404).json({ error: "not available yet" });
    res.set("Cache-Control", "no-cache");
    res.download(file, "pdf-highlight-links.zip");
  });

  // ---- the public part: following a short link ------------------------------------------------
  app.get("/:slug", limit(redirectRate), (req, res) => {
    if (!store.ready) {
      res.set("Retry-After", "5");
      return res.status(503).json({ error: "starting up, try again in a moment" });
    }
    let target = store.links.get(req.params.slug);
    if (typeof target !== "string") {
      // Typed by hand: "Fazaza-fahumu fafefu" means "fazazafahumufafefu". The exact slug always
      // wins, so an existing slug with a hyphen or a capital keeps working.
      const typed = req.params.slug.toLowerCase().replace(/[\s-]+/g, "");
      if (typed && typed !== req.params.slug && typeof store.links.get(typed) === "string") {
        return res.redirect(302, "/" + encodeURIComponent(typed));
      }
    }
    if (typeof target !== "string" || !/^https?:\/\//i.test(target)) {
      return res.status(404).json({ error: "invalid URL" });
    }
    // A passage in a PDF: a page that hands the link to the extension, or shows where it is.
    const info = pdfInfo(target);
    const preview = rules.SLUG_RE.test(req.params.slug) ? previews.get(req.params.slug) : null;
    if (isPdfLink(info, preview)) {
      res.set({
        "Content-Security-Policy":
          "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; " +
          "connect-src https://stats.corrigible.org; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        "Referrer-Policy": "no-referrer",
      });
      return res.send(interstitialPage({ slug: req.params.slug, target, info, preview }));
    }
    // As before the login was added: a plain 302 without cache or referrer rules of its own.
    res.removeHeader("Cache-Control");
    res.removeHeader("Referrer-Policy");
    res.redirect(302, target);
  });

  app.use((req, res) => res.status(404).json({ error: "not found" }));

  // No stack traces or internals to clients.
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    const status = err && err.status >= 400 && err.status < 500 ? err.status : 500;
    if (status === 500) log(`error: ${err && err.name}${err && err.code ? " " + err.code : ""} on ${req.method} ${req.route ? req.route.path : "?"}`);
    if (res.headersSent) return res.end();
    res.status(status).json({ error: status === 500 ? "internal error" : status === 413 ? "request too large" : "bad request" });
  });

  return app;
}

function configFromEnv(env = process.env) {
  return {
    publicOrigin: (env.PUBLIC_ORIGIN || "https://url.felkru.com").replace(/\/+$/, ""),
    publicOnlyHosts: (env.PUBLIC_ONLY_HOSTS || "").split(","),
    sessionSecret: env.SESSION_SECRET || "",
    apiToken: env.API_TOKEN || "",
    setupToken: env.SETUP_TOKEN || "",
    dataDir: env.DATA_DIR || "",
  };
}

module.exports = { createApp, configFromEnv };

if (require.main === module) {
  const { MongoStore } = require("./lib/store");
  const uri = process.env.db_uri || process.env.DB_URI;
  if (!uri) {
    console.error("db_uri is not set");
    process.exit(1);
  }
  const store = new MongoStore(uri);
  const config = configFromEnv();
  const app = createApp({ store, config });
  const port = process.env.PORT || 3000;

  const load = async () => {
    try {
      await store.load();
      console.log(`loaded ${store.links.size} links; login ${store.user ? "exists" : "is not set up yet"}`);
      if (!store.user && config.setupToken.length >= 32) console.log("the one-time setup page is open (needs the setup token)");
    } catch (err) {
      console.error(`database not reachable (${err && err.name}), trying again in 5 s`);
      setTimeout(load, 5000).unref();
    }
  };
  load();
  // Pick up a login that was reset or changed outside this process within a minute.
  setInterval(() => { if (store.ready) store.refreshUser().catch(() => {}); }, 60_000).unref();

  if (config.sessionSecret.length < 32) console.log("SESSION_SECRET is missing or short: browser login is switched off");
  if (config.apiToken.length < 32) console.log("API_TOKEN is missing or short: the token API is switched off");

  process.on("unhandledRejection", (err) => console.error(`unhandled rejection: ${err && err.name}`));
  const server = app.listen(port, () => console.log(`Listening on port ${port}`));
  for (const signal of ["SIGTERM", "SIGINT"]) {
    process.on(signal, () => {
      server.close(() => store.close().finally(() => process.exit(0)));
      setTimeout(() => process.exit(0), 5000).unref();
    });
  }
}
