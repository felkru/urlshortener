"use strict";
// The few server-rendered pages (login, first-time setup, messages). No inline script or style,
// so the strict Content-Security-Policy holds; every value is escaped.

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function layout(title, body, head = "") {
  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="robots" content="noindex, nofollow" />
${head}    <title>${esc(title)} - URL Shortener</title>
    <link href="/public/style.css" rel="stylesheet" />
  </head>
  <body>
    <main class="narrow">
${body}
    </main>
  </body>
</html>
`;
}

function notice(message, kind = "error") {
  return message ? `      <p class="notice ${kind}" role="alert">${esc(message)}</p>\n` : "";
}

function loginPage({ error, username } = {}) {
  return layout(
    "Sign in",
    `      <h1>URL Shortener</h1>
${notice(error)}      <form method="post" action="/login" class="card">
        <label for="username">User name</label>
        <input id="username" name="username" type="text" autocomplete="username" autocapitalize="none" spellcheck="false" maxlength="64" required autofocus value="${esc(username)}" />
        <label for="password">Password</label>
        <input id="password" name="password" type="password" autocomplete="current-password" maxlength="128" required />
        <button type="submit">Sign in</button>
      </form>`
  );
}

function setupPage({ token, error, username, min, max }) {
  return layout(
    "Set up the login",
    `      <h1>Set up the login</h1>
      <p>This page works once: it creates the one login for this shortener and then closes for good.</p>
${notice(error)}      <form method="post" action="/setup" class="card">
        <input type="hidden" name="token" value="${esc(token)}" />
        <label for="username">User name</label>
        <input id="username" name="username" type="text" autocomplete="username" autocapitalize="none" spellcheck="false" maxlength="64" required value="${esc(username || "felix")}" />
        <label for="password">New password (${min} to ${max} characters)</label>
        <input id="password" name="password" type="password" autocomplete="new-password" minlength="${min}" maxlength="${max}" required />
        <label for="password2">Repeat the password</label>
        <input id="password2" name="password2" type="password" autocomplete="new-password" minlength="${min}" maxlength="${max}" required />
        <button type="submit">Create login</button>
      </form>`
  );
}

// The page a short-link host shows at "/": a box for the code under a source. Typed here, the
// code goes only to this site; typed into the address bar, a browser may send every keystroke to
// its search engine for suggestions.
function lookupPage({ host, error, value } = {}) {
  return layout(
    "Open a source",
    `      <h1>Open a source</h1>
      <p>Type the code shown under the source: the letters after <code>${esc(host)}/</code>. Hyphens, spaces and capital letters don't matter.</p>
${notice(error)}      <form method="get" action="/" class="card" id="lookup">
        <label for="code">Code</label>
        <input id="code" name="q" type="text" autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" maxlength="120" required autofocus placeholder="fazaza-fahumu-fafefu" value="${esc(value)}" />
        <button type="submit">Open</button>
      </form>
      <p class="fine">Typed here, the code goes only to this site. This page counts that a code was opened, never which one. <button type="button" id="no-count" class="link"></button></p>
      <script src="/public/open.js"></script>`
  );
}

// Answer to a code that exists: moves on to the short link by itself. Not a redirect, because
// browsers apply the form's form-action rule to every redirect that follows a form submission,
// and the short link usually redirects to another site.
function lookupFoundPage(slug) {
  const path = "/" + encodeURIComponent(slug);
  return layout(
    "Opening the source",
    `      <h1>Opening the source</h1>
      <p><a href="${esc(path)}">Open it</a> if nothing happens.</p>`,
    `    <meta http-equiv="refresh" content="0; url=${esc(path)}" />\n`
  );
}

function messagePage(title, message) {
  return layout(title, `      <h1>${esc(title)}</h1>\n      <p>${esc(message)}</p>\n      <p><a href="/">Back</a></p>`);
}

module.exports = { esc, loginPage, setupPage, messagePage, lookupPage, lookupFoundPage };
