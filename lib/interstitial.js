"use strict";
// The page a short link to a passage in a PDF shows instead of a bare redirect. Browsers can't
// highlight text in PDFs, so: with the PDF Highlight Links extension installed, the page hands
// the link to it (it opens the PDF at the highlighted passage); without it, the page shows a
// screenshot of the passage, highlighted, its page number, a button to the PDF, and how to
// install the extension.
const { esc } = require("./pages");

/** What a target URL says about itself: PDF-like path, #page=N, a text fragment. */
function pdfInfo(target) {
  let u;
  try {
    u = new URL(target);
  } catch {
    return null;
  }
  const hashAt = target.indexOf("#");
  const base = hashAt < 0 ? target : target.slice(0, hashAt);
  const fragment = hashAt < 0 ? "" : target.slice(hashAt + 1);
  const at = fragment.indexOf(":~:");
  const plain = at < 0 ? fragment : fragment.slice(0, at);
  const directive = at < 0 ? "" : fragment.slice(at + 3);
  const m = /(?:^|&)page=(\d{1,5})(?:&|$)/.exec(plain);
  return {
    base,
    host: u.hostname,
    page: m ? Number(m[1]) : null,
    text: textOf(directive),
    looksPdf: /\.pdf$/i.test(u.pathname),
  };
}

/** The first text directive as readable text ("start … end"), or "". */
function textOf(directive) {
  const param = directive.split("&").find((p) => p.startsWith("text="));
  if (!param) return "";
  const tokens = param.slice(5).split(",");
  if (tokens.length > 1 && tokens[0].endsWith("-")) tokens.shift();
  if (tokens.length > 1 && tokens[tokens.length - 1].startsWith("-")) tokens.pop();
  try {
    return tokens.map(decodeURIComponent).join(" … ");
  } catch {
    return "";
  }
}

/** Whether a link gets the page: it has a preview, or it points to a .pdf with #page or a text fragment. */
function isPdfLink(info, preview) {
  return Boolean(info && (preview || (info.looksPdf && (info.text || info.page))));
}

/** Where the extension comes from (served by the app; see README). */
const EXTENSION_ZIP = "/download/pdf-highlight-links.zip";

function interstitialPage({ slug, target, info, preview }) {
  const page = (preview && preview.page) || info.page || null;
  const quote = (preview && preview.quote) || info.text || "";
  const pageUrl = page ? `${info.base}#page=${page}` : info.base;
  const version = preview && preview.made_at ? Date.parse(preview.made_at).toString(36) : "";
  const image = preview && preview.image ? `/preview/${encodeURIComponent(slug)}.${preview.image}?v=${version}` : null;
  const title = page ? `A passage on page ${page} of a PDF` : "A passage in a PDF";
  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="robots" content="noindex, nofollow" />
    <title>${esc(title)}</title>
    <link href="/public/src.css" rel="stylesheet" />
    <script src="/public/pdf-support.js" defer></script>
    <script src="/public/src.js" defer></script>
  </head>
  <body>
    <main class="src" id="src" data-target="${esc(target)}" data-page="${esc(page || "")}">
      <p class="handoff" id="handoff" hidden>Opening the PDF at the highlighted passage…</p>
      <h1>${page ? `The passage is on <span class="pageno">page ${esc(page)}</span> of this PDF` : "This link points to a passage in a PDF"}</h1>
${image ? `      <figure class="shot">
        <img src="${esc(image)}" alt="Screenshot of the passage in the PDF, highlighted${page ? ` (page ${esc(page)})` : ""}" />
      </figure>
` : ""}${quote ? `      <blockquote>${esc(quote)}</blockquote>
` : ""}      <p class="actions">
        <a class="button" id="open-page" href="${esc(pageUrl)}" rel="noreferrer">${page ? `Open the PDF at page ${esc(page)}` : "Open the PDF"}</a>
        <a class="button" id="open-plain" href="${esc(info.base)}" rel="noreferrer" hidden>Open the PDF</a>
        ${page ? `<span class="pagenote" id="page-note" hidden>The passage is on page ${esc(page)}.</span>` : ""}
      </p>
      <p class="from">The PDF is on <b>${esc(info.host)}</b>.</p>
      <section class="install" id="install">
        <h2>Open such links right at the passage</h2>
        <p>Browsers don't highlight text inside PDFs. The <b>PDF Highlight Links</b> extension adds that: with it, this link opens the PDF scrolled to the passage, highlighted.</p>
        <ol>
          <li><a id="download" href="${EXTENSION_ZIP}">Download the extension</a> (zip file) and unzip it.</li>
          <li>Open <code>chrome://extensions</code> (paste it into the address bar) and turn on <b>Developer mode</b>, top right.</li>
          <li>Click <b>Load unpacked</b> and choose the unzipped folder <code>pdf-highlight-links</code>.</li>
          <li>Come back to this page and reload it.</li>
        </ol>
        <p class="muted">For Chrome, Edge, Brave and other Chromium browsers on a computer. The extension isn't in the Chrome Web Store yet, which is why it is installed this way for now.</p>
      </section>
      <p class="muted small" id="counts">This page counts anonymously how often it is shown and how often the extension is downloaded (no addresses, links or text). <button type="button" class="linklike" id="no-count">Don't count my visits</button></p>
    </main>
  </body>
</html>
`;
}

module.exports = { pdfInfo, isPdfLink, interstitialPage, textOf, EXTENSION_ZIP };
