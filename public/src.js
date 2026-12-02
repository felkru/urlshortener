"use strict";
// Short-link page for a passage in a PDF (see lib/interstitial.js).
(function () {
  const main = document.getElementById("src");
  if (!main) return;
  const target = main.dataset.target;
  const page = main.dataset.page;
  const WEBSITE = "1afd7937-4aa1-497f-b2ff-d077f42cc89a"; // Umami: PDF Highlight Links

  // Anonymous counts (event names only) to stats.corrigible.org; off with the button, DNT or GPC.
  let noCount = navigator.globalPrivacyControl === true || navigator.doNotTrack === "1";
  try { noCount = noCount || localStorage.getItem("src-no-count") === "1"; } catch (e) { /* storage blocked */ }
  function count(name) {
    if (noCount) return;
    try {
      fetch("https://stats.corrigible.org/api/send", {
        method: "POST", keepalive: true, credentials: "omit",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "event", payload: { website: WEBSITE, hostname: "src.felkru.com", url: "/interstitial", name: name, language: navigator.language, screen: screen.width + "x" + screen.height } }),
      }).catch(function () {});
    } catch (e) { /* ignore */ }
  }
  const noCountButton = document.getElementById("no-count");
  function showCountState() {
    noCountButton.textContent = noCount ? "Not counting your visits (undo)" : "Don't count my visits";
  }
  noCountButton.addEventListener("click", function () {
    noCount = !noCount;
    try { localStorage.setItem("src-no-count", noCount ? "1" : "0"); } catch (e) { /* ignore */ }
    showCountState();
  });
  showCountState();

  // The extension's content script marks the page; it then opens the PDF at the passage.
  const installed = document.documentElement.dataset.pdfHighlightLinks;
  if (installed) {
    document.getElementById("handoff").hidden = false;
    document.getElementById("install").hidden = true;
    count("interstitial_handoff");
    window.postMessage({ source: "src-interstitial", type: "open", url: target }, location.origin);
    return;
  }
  count("interstitial_shown_no_extension");
  document.getElementById("download").addEventListener("click", function () { count("install_clicked"); });

  // One PDF button, depending on what the browser can do with #page=N.
  const works = window.pdfSupport && window.pdfSupport.pageAnchorWorks(navigator.userAgent, navigator.pdfViewerEnabled, navigator.maxTouchPoints, navigator.platform);
  if (page && !works) {
    document.getElementById("open-page").hidden = true;
    document.getElementById("open-plain").hidden = false;
    const note = document.getElementById("page-note");
    if (note) note.hidden = false;
  }
})();
