# URL Shortener

A small personal URL shortener (Express + MongoDB). Following a short link is public;
everything else needs a login or an API token.

## Routes

| Route | Who | What |
| --- | --- | --- |
| `GET /<slug>` | public | 302 redirect to the target; 404 for unknown slugs. Links to a passage in a PDF get a page instead (see below) |
| `GET /preview/<slug>.jpg\|png` | public | the screenshot of a PDF link's passage |
| `GET /download/pdf-highlight-links.zip` | public | the PDF Highlight Links browser extension (file in `DATA_DIR/downloads/`) |
| `GET /public/*` | public | stylesheet and script of the pages |
| `GET /login`, `POST /login` | public | sign-in form |
| `GET /setup?token=…`, `POST /setup` | setup token, only while no login exists | creates the one login, then answers 404 for good |
| `GET /` | login | the admin page: list, filter, add, edit, delete, change password |
| `POST /logout` | login + CSRF token | signs out every browser |
| `POST /account/password` | login + CSRF token | change the password (needs the current one) |
| `GET /api/session` | login or token | who is signed in, and the CSRF token for the page |
| `GET /api/links` | login or token | all links |
| `POST /api/links` | login or token | create: `{"url": "...", "slug": "..."}`; `{"url": "...", "random": true}` draws a random slug (below); with neither the next free number is used |
| `PUT /api/links/<slug>` | login or token | change the target: `{"url": "..."}` |
| `DELETE /api/links/<slug>` | login or token | delete (and its preview) |
| `PUT /api/links/<slug>/preview` | login or token | attach a preview to a PDF link: `{"page": 23, "quote": "...", "image": "<base64 JPEG or PNG, at most 1.5 MB>"}` |
| `GET`, `DELETE /api/links/<slug>/preview` | login or token | read or remove it |

The old open routes `POST /add`, `GET /redirects` and `GET /success` are gone (404).

Typed by hand: when a slug is unknown as written, hyphens, spaces and capitals are dropped and the
result is tried (`Fazaza-fahumu-fafefu` redirects to `/fazazafahumufafefu`). The exact slug always
wins, so existing slugs with a hyphen or a capital keep working.

Extra host names: `PUBLIC_ONLY_HOSTS` (comma-separated) lists host names that serve only the public
part (short links, previews, the download). The login, the admin page and the API answer 404 there.
On such a host `/` is the "open a source" page: a box for the code of a short link, so the code
need not be typed into the address bar (where a browser may send each keystroke to its search
engine for suggestions). `/?q=<code>` answers with a page that moves on to the short link (not a redirect: browsers apply the
form's `form-action` rule to redirects after a form submission); a pasted full link works too.
The page counts `lookup_submitted` (event name only, never the code) in the self-hosted Umami,
with the same off switch, Do Not Track and Global Privacy Control rules as the PDF passage page.

## Random slugs

`{"random": true}` draws a slug that is easy to read, say and type on a laptop: lowercase only
(no Shift), no digits or symbols, consonant-vowel syllables such as `bakuzetenapusedamu`.

| | letters | count |
| --- | --- | --- |
| consonants | `b d f g h k m n p r s t v z` | 14 |
| vowels | `a e u` | 3 |

Left out because they are confused with other characters: `l` (I, 1), `i` (l), `o` (0, O), and
`c j q w x y` (fewer letters, all easy ones). Since every consonant is followed by a vowel,
pairs like `rn` (looks like `m`) can't appear. A syllable is one of 42 (5.39 bits); a slug has
9 syllables, 18 letters, so 42^9 = 4.1 × 10^14 slugs, about **48.5 bits**. With at most 5000
links and 240 redirects per minute and address, guessing a link takes on the order of a
million years per address. A slug that is already taken is drawn again (up to 20 times).

## Links to a passage in a PDF

Browsers highlight `#:~:text=...` (text fragments) on web pages but not in PDFs. For short links
whose target is a PDF passage, `GET /<slug>` serves a small page instead of the redirect when the
link has a preview, or when the target's path ends in `.pdf` and has `#page=N` or a text fragment.
Short links for this use the host name `src.felkru.com` (same app, same slugs).

- **With the PDF Highlight Links extension** (its content script marks the page): the page hands
  the full target URL, fragment included, to the extension, which opens the PDF at the passage.
- **Without it**: the screenshot of the passage (highlighted), the page number, the passage as
  text, one button to the PDF, and how to install the extension (unpacked for now; it is not in
  the Chrome Web Store yet).
- **Which PDF button** (`public/pdf-support.js`, tested in `test/pdf-links.test.js`): "Open the PDF
  at page N" (`#page=N`) where the browser shows PDFs itself and honours `#page`: Chrome, Edge,
  Firefox and Safari on a computer. Otherwise a plain "Open the PDF" with "The passage is on
  page N" next to it: phones and tablets (mobile Chrome downloads PDFs, iOS ignores page
  anchors; iPadOS is told apart from a Mac by its touch points), and browsers that report
  `navigator.pdfViewerEnabled === false`.
- Previews are files in `DATA_DIR/previews/` (`<slug>.json` with page and quote, `<slug>.jpg` or
  `.png`), not in the database; deleting a link deletes its preview.
- **Usage counts**: the page sends anonymous events to the self-hosted Umami at
  stats.corrigible.org (`interstitial_shown_no_extension`, `install_clicked`,
  `interstitial_handoff`; event names only, no slug, target or text). Off with the page's
  "Don't count my visits" button, or Do Not Track / Global Privacy Control.

## Login

There is one user. The password is stored only as a scrypt hash (N=32768, r=8, p=3, random
salt) in the database, next to the links. A sign-in sets the cookie `__Host-urlsession`
(`Secure`, `HttpOnly`, `SameSite=Lax`, 30 days), signed with `SESSION_SECRET`. Requests from
the browser that change something must come from the app's own origin and carry the session's
CSRF token (`X-CSRF-Token` header, or `_csrf` in a form).

Wrong tries are slowed down, separately for passwords, API tokens and the setup token: per
address the first 4 are free, the 5th locks that address for 30 seconds, and every further one
doubles the lock up to 15 minutes. For passwords there is also a cap across all addresses of
20 wrong tries per 10 minutes; addresses the owner has signed in from before (the last 8 are
remembered) skip that cap, so a stranger cannot lock the owner out. During a lock the answer is
`429` with `Retry-After`, also for the right password. The right API token is never locked, and
redirects are never locked.

### First-time setup

1. Put `SESSION_SECRET` and `SETUP_TOKEN` (each `openssl rand -hex 32`) into the service's
   environment and restart it. The log says "the one-time setup page is open".
2. Open `https://<host>/setup?token=<SETUP_TOKEN>`, choose a user name and a password
   (12 to 128 characters; let the password manager generate it).
3. The page closes as soon as the login exists. Empty `SETUP_TOKEN` again and restart.

## API token (for scripts and agents)

`API_TOKEN` in the service's environment is a bearer token for the `/api` routes. It needs no
cookie and no CSRF token. It cannot change the password.

```sh
# the token is kept as the line url-felkru-token=... in ~/.env
TOKEN=$(grep '^url-felkru-token=' ~/.env | cut -d= -f2-)
curl -sS -X POST https://url.felkru.com/api/links \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"slug": "my-talk", "url": "https://example.org/slides"}'
# → 201 {"slug":"my-talk","url":"https://example.org/slides","short_url":"https://url.felkru.com/my-talk"}

curl -sS https://url.felkru.com/api/links -H "Authorization: Bearer $TOKEN"                 # list
curl -sS -X PUT https://url.felkru.com/api/links/my-talk -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"url": "https://example.org/new"}'               # change
curl -sS -X DELETE https://url.felkru.com/api/links/my-talk -H "Authorization: Bearer $TOKEN" # delete
```

Answers: `400` invalid input (the `error` field says why), `401` no or wrong token, `409` slug
exists already, `429` too many requests or wrong tries.

## Rules for links

- Targets: `http` and `https` only, at most 2048 characters, a full host name, no user name or
  password in the URL, no spaces or control characters, not the shortener itself. Input without
  a scheme gets `https://`. `javascript:`, `data:`, `file:` and every other scheme are refused.
- Slugs: 1 to 64 characters from `A-Z a-z 0-9 - _`, case-sensitive, and not a name the app
  uses itself (`login`, `logout`, `setup`, `api`, `public`, `account`, `add`, …). Older links
  with other characters keep working and can be edited or deleted.
- At most 5000 links; request bodies up to 8 kB.

## Rotating secrets

| What | How |
| --- | --- |
| Password | Admin page → "Change password" (needs the current one). Every other session ends. |
| Lost password | `node scripts/reset-login.js --yes` inside the container removes the login (links stay). Then do the first-time setup again with a new `SETUP_TOKEN`. |
| API token | Put a new `openssl rand -hex 32` into the environment as `API_TOKEN`, restart the service, update the copies (`url-felkru-token` in `~/.env`). The old token stops working at once. |
| Session secret | New `SESSION_SECRET`, restart: every browser is signed out. |
| Database password | Change it at the database host, update `db_uri`, restart. |

## Configuration

| Variable | Meaning |
| --- | --- |
| `db_uri` | MongoDB connection string. Links: database `felkrucom`, collection `short_urls`, one document `{ function: "sync urls", <slug>: <target>, … }`. Login: collection `shortener_auth`. |
| `PORT` | default 3000 |
| `PUBLIC_ORIGIN` | default `https://url.felkru.com`; used for the origin check and in `short_url` |
| `SESSION_SECRET` | at least 32 characters; without it browser login is switched off |
| `API_TOKEN` | at least 32 characters; without it the token API is switched off |
| `SETUP_TOKEN` | at least 32 characters; only needed for the first-time setup |
| `DATA_DIR` | default `./data`; previews and the extension download live here (a volume on the server) |

Redirects work without any of the three secrets; the admin side then stays closed.
No secret belongs in this repository: they live in the environment of the server.

## Behind a proxy

The app expects a reverse proxy in front that terminates TLS and sets `X-Forwarded-For` to the
address that connected to it (Traefik does). If that address is Cloudflare's, the visitor's
address is taken from `CF-Connecting-IP`; from anywhere else that header is ignored. Forwarded headers are believed only when the
connection itself comes from a private address (the proxy). The address
is only used for the rate limits (240 redirects and 120 admin or API requests per minute and
address) and in the log lines about sign-ins.

Every page sends a strict `Content-Security-Policy` (no inline script, `frame-ancestors 'none'`),
`X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: same-origin` and
`Cache-Control: no-store`. Errors never include a stack trace.

## Run and test locally

```sh
npm ci
cp sample.env .env   # fill in db_uri and the secrets
npm run dev
npm test             # end-to-end tests with an in-memory store, no database needed
```

## Deploy

The image builds from this repository's `main` branch (see `Dockerfile`: Node 22, locked
dependencies, runs as the unprivileged `node` user). On the server:

```sh
docker compose up -d --build url-shortener
```
