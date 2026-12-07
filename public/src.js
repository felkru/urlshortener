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
        body: JSON.stringify({ type: "event", payload: { website: WEBSITE, hostname: location.hostname, url: "/interstitial", name: name } }),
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

  document.getElementById("download").addEventListener("click", function () { count("install_clicked"); });

  // The extension's content script marks the page; it then opens the PDF at the passage and
  // answers. Without an answer in 3 seconds the page shows its normal content again.
  const installed = document.documentElement.dataset.pdfHighlightLinks;
  if (installed) {
    const handoff = document.getElementById("handoff");
    const install = document.getElementById("install");
    handoff.hidden = false;
    install.hidden = true;
    const id = Math.random().toString(36).slice(2);
    let answered = false;
    window.addEventListener("message", function (e) {
      if (e.source !== window || !e.data || e.data.source !== "pdfhl-extension" || e.data.id !== id) return;
      answered = true;
      if (e.data.ok) count("interstitial_handoff");
      else { handoff.textContent = "The extension couldn't open this PDF; use the button below."; install.hidden = false; }
    });
    setTimeout(function () {
      if (answered) return;
      handoff.hidden = true;
      install.hidden = false;
    }, 3000);
    window.postMessage({ source: "src-interstitial", type: "open", url: target, id: id }, location.origin);
  } else {
    count("interstitial_shown_no_extension");
  }

  // One PDF button, depending on what the browser can do with #page=N.
  const works = window.pdfSupport && window.pdfSupport.pageAnchorWorks(navigator.userAgent, navigator.pdfViewerEnabled, navigator.maxTouchPoints, navigator.platform);
  if (page && !works) {
    document.getElementById("open-page").hidden = true;
    document.getElementById("open-plain").hidden = false;
    const note = document.getElementById("page-note");
    if (note) note.hidden = false;
  }
})();
