"use strict";
// Links to passages in PDFs: random slugs, previews, the short-link page, the PDF button choice.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createApp } = require("../index");
const { MemoryStore } = require("../lib/store");
const { randomSlug, bits, CONSONANTS, VOWELS } = require("../lib/slug");
const { pdfInfo, isPdfLink } = require("../lib/interstitial");
const { pageAnchorWorks } = require("../public/pdf-support");

const API_TOKEN = "t".repeat(40);
const bearer = { Authorization: `Bearer ${API_TOKEN}` };
const PDF = "https://web.archive.org/web/20230616095852id_/https://example.org/report.pdf";
const PNG = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000" + "1f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082", "hex");

async function boot(extra = {}) {
  const store = new MemoryStore({
    plain: "https://example.org/blog",
    pdftext: `${PDF}#page=23:~:text=In%202022%2C%20our%20five,Company%20(TSMC).`,
    pdfpage: `${PDF}#page=7`,
    pdfbare: PDF,
    noext: "https://example.org/download/123#:~:text=hello",
  });
  await store.load();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "short-"));
  const holder = {};
  const server = await new Promise((resolve) => {
    const s = require("http").createServer((req, res) => holder.app(req, res));
    s.listen(0, "127.0.0.1", () => resolve(s));
  });
  const origin = `http://localhost:${server.address().port}`;
  holder.app = createApp({ store, config: { apiToken: API_TOKEN, sessionSecret: "k".repeat(40), log: () => {}, dataDir, publicOrigin: origin, ...extra } });
  const call = (p, opts = {}) => fetch(origin + p, { redirect: "manual", ...opts });
  return { store, call, dataDir, close: () => new Promise((r) => server.close(r)) };
}
const json = (method, body) => ({ method, headers: { ...bearer, "Content-Type": "application/json" }, body: JSON.stringify(body) });

test("random slugs: lowercase consonant-vowel syllables without look-alike letters, ~48 bits", () => {
  for (let i = 0; i < 2000; i++) {
    const s = randomSlug();
    assert.match(s, /^([bdfghkmnprstvz][aeu]){9}$/);
    assert.doesNotMatch(s, /[liIoO01]/);
  }
  assert.equal(CONSONANTS.length * VOWELS.length, 42);
  assert.ok(bits() > 48 && bits() < 49);
});

test("random slug collisions are drawn again", async () => {
  const draws = ["babababababababab", "babababababababab", "dedededededededede"].map((s) => s.slice(0, 18).padEnd(18, "a"));
  let n = 0;
  const t = await boot({ randomSlug: () => draws[Math.min(n++, draws.length - 1)] });
  t.store.links.set(draws[0], "https://example.org/taken");
  const res = await t.call("/api/links", json("POST", { url: "https://example.org/new", random: true }));
  assert.equal(res.status, 201);
  assert.equal((await res.json()).slug, draws[2]);
  const always = await boot({ randomSlug: () => draws[0] });
  always.store.links.set(draws[0], "https://example.org/taken");
  assert.equal((await always.call("/api/links", json("POST", { url: "https://example.org/x", random: true }))).status, 503);
  await t.close();
  await always.close();
});

test("previews: stored with the token only, served, removed with the link", async () => {
  const t = await boot();
  const body = { page: 23, quote: "In 2022, our five largest customers ...", image: PNG.toString("base64") };
  assert.equal((await t.call("/api/links/pdftext/preview", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).status, 401);
  assert.equal((await t.call("/api/links/nope/preview", json("PUT", body))).status, 404);
  assert.equal((await t.call("/api/links/pdftext/preview", json("PUT", { ...body, image: "aGVsbG8=" }))).status, 400, "not an image");
  assert.equal((await t.call("/api/links/pdftext/preview", json("PUT", { ...body, page: 0 }))).status, 400);
  const ok = await t.call("/api/links/pdftext/preview", json("PUT", body));
  assert.equal(ok.status, 200);
  const img = await t.call("/preview/pdftext.png");
  assert.equal(img.status, 200);
  assert.equal(img.headers.get("content-type"), "image/png");
  assert.equal((await t.call("/preview/pdftext.jpg")).status, 404);
  assert.equal((await t.call("/preview/..%2Fx.png")).status, 404);
  assert.equal((await t.call("/api/links/pdftext", { method: "DELETE", headers: bearer })).status, 200);
  assert.equal((await t.call("/preview/pdftext.png")).status, 404);
  assert.equal(fs.readdirSync(path.join(t.dataDir, "previews")).length, 0);
  await t.close();
});

test("a preview body over 2 MB is refused (413)", async () => {
  const t = await boot();
  const res = await t.call("/api/links/pdftext/preview", json("PUT", { page: 1, image: "A".repeat(2_300_000) }));
  assert.equal(res.status, 413);
  await t.close();
});

test("short-link page for PDF passages; other links still redirect", async () => {
  const t = await boot();
  await t.call("/api/links/pdftext/preview", json("PUT", { page: 23, quote: "In 2022, our five largest customers <b>", image: PNG.toString("base64") }));
  const res = await t.call("/pdftext");
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(res.headers.get("content-security-policy"), /connect-src https:\/\/stats\.corrigible\.org/);
  assert.equal(res.headers.get("referrer-policy"), "no-referrer");
  assert.match(html, /page 23/);
  assert.match(html, /src="\/preview\/pdftext\.png\?v=/);
  assert.match(html, /our five largest customers &lt;b&gt;/, "quote escaped");
  assert.match(html, /href="https:\/\/web\.archive\.org\/web\/20230616095852id_\/https:\/\/example\.org\/report\.pdf#page=23"/);
  assert.match(html, /id="open-plain" href="https:\/\/web\.archive\.org\/web\/20230616095852id_\/https:\/\/example\.org\/report\.pdf"/);
  assert.match(html, /data-target="https:\/\/web.archive.org[^"]*#page=23:~:text=In%202022/);
  assert.match(html, /Load unpacked/);
  // without a preview: .pdf with #page or a text fragment still gets the page
  assert.match(await (await t.call("/pdfpage")).text(), /page 7/);
  // plain links and bare PDFs redirect as before
  for (const slug of ["plain", "pdfbare", "noext"]) {
    const r = await t.call("/" + slug);
    assert.equal(r.status, 302, slug);
  }
  await t.close();
});

test("pdfInfo / isPdfLink", () => {
  const i = pdfInfo(`${PDF}#page=3:~:text=a-,b%20c,d,-e`);
  assert.equal(i.page, 3);
  assert.equal(i.text, "b c … d");
  assert.equal(i.host, "web.archive.org");
  assert.ok(isPdfLink(i, null));
  assert.ok(!isPdfLink(pdfInfo("https://example.org/x.html#:~:text=a"), null));
  assert.ok(isPdfLink(pdfInfo("https://example.org/dl?id=3"), { page: 2 }), "a preview makes any link a PDF link");
});

test("PDF button: page anchor only where the browser shows PDFs and honours #page", () => {
  const ua = {
    chromeMac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
    chromeWin: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
    edge: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0",
    firefox: "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0",
    safariMac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Safari/605.1.15",
    chromeAndroid: "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36",
    iphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1",
    ipadDesktopMode: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Safari/605.1.15",
  };
  assert.equal(pageAnchorWorks(ua.chromeMac, true, 0), true);
  assert.equal(pageAnchorWorks(ua.chromeWin, true, 0), true);
  assert.equal(pageAnchorWorks(ua.edge, true, 0), true);
  assert.equal(pageAnchorWorks(ua.firefox, true, 0), true);
  assert.equal(pageAnchorWorks(ua.safariMac, true, 0), true);
  assert.equal(pageAnchorWorks(ua.safariMac, undefined, 0), true, "older Safari without pdfViewerEnabled");
  assert.equal(pageAnchorWorks(ua.chromeAndroid, false, 5), false);
  assert.equal(pageAnchorWorks(ua.chromeAndroid, true, 5), false, "mobile Chrome downloads PDFs");
  assert.equal(pageAnchorWorks(ua.iphone, true, 5), false);
  assert.equal(pageAnchorWorks(ua.ipadDesktopMode, true, 5), false, "iPadOS looks like a Mac but has touch");
  assert.equal(pageAnchorWorks(ua.chromeMac, false, 0), false, "PDF viewer switched off (downloads instead)");
});

test("changing a link's target drops its preview; preview routes accept a trailing slash", async () => {
  const t = await boot();
  const body = { page: 2, quote: "q", image: PNG.toString("base64") };
  assert.equal((await t.call("/api/links/pdftext/preview/", json("PUT", body))).status, 200);
  const html = await (await t.call("/pdftext")).text();
  assert.match(html, /src="\/preview\/pdftext\.png\?v=[0-9a-z]+"/, "versioned image URL");
  assert.equal((await t.call("/api/links/pdftext", json("PUT", { url: `${PDF}#page=9` }))).status, 200);
  assert.equal((await t.call("/api/links/pdftext/preview", { headers: bearer })).status, 404);
  assert.match(await (await t.call("/pdftext")).text(), /page 9/);
  await t.close();
});
