"use strict";
// Which "Open the PDF" button the short-link page shows (Felix, 2026-12-02: "display either one
// depending on browser support"):
//   "Open the PDF at page N" (URL with #page=N) where the browser shows PDFs itself and honours
//     #page=N: Chrome, Edge, Firefox and Safari on a computer;
//   otherwise a plain "Open the PDF" with "The passage is on page N." next to it: phones and
//     tablets (mobile Chrome downloads PDFs; iOS ignores page anchors), and any browser that
//     says it has no PDF viewer (navigator.pdfViewerEnabled === false).
(function (root) {
  function pageAnchorWorks(ua, pdfViewerEnabled, maxTouchPoints, platform) {
    ua = String(ua || "");
    if (pdfViewerEnabled === false) return false;
    const mobile = /Android|iPhone|iPad|iPod|Mobile|Silk|Kindle|Opera Mini|IEMobile/i.test(ua) ||
      // iPadOS presents itself as a Mac; touch points tell it apart
      (/Macintosh/.test(ua) && (maxTouchPoints || 0) > 1) || platform === "iPad";
    if (mobile) return false;
    const desktop = /(Windows NT|Macintosh|Mac OS X|X11|Linux x86_64|CrOS)/.test(ua);
    const known = /(Chrome|Chromium|Edg|Firefox|Safari)\//.test(ua);
    if (desktop && known) return true;
    return pdfViewerEnabled === true; // unknown desktop browser: trust the flag if it has one
  }
  const api = { pageAnchorWorks };
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.pdfSupport = api;
})(typeof window === "object" ? window : globalThis);
