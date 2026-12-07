"use strict";
// The "open a source" page (lib/pages.js lookupPage): counts that the form was used, nothing else.
(function () {
  const form = document.getElementById("lookup");
  if (!form) return;
  const WEBSITE = "1afd7937-4aa1-497f-b2ff-d077f42cc89a"; // Umami: PDF Highlight Links (short-link pages)

  // Anonymous count (the event name only, never the code) to stats.corrigible.org; off with the
  // button, Do Not Track or Global Privacy Control. Same switch as the PDF passage page.
  let noCount = navigator.globalPrivacyControl === true || navigator.doNotTrack === "1";
  try { noCount = noCount || localStorage.getItem("src-no-count") === "1"; } catch (e) { /* storage blocked */ }
  const button = document.getElementById("no-count");
  function show() {
    button.textContent = noCount ? "Not counting your visits (undo)" : "Don't count my visits";
  }
  button.addEventListener("click", function () {
    noCount = !noCount;
    try { localStorage.setItem("src-no-count", noCount ? "1" : "0"); } catch (e) { /* ignore */ }
    show();
  });
  show();

  form.addEventListener("submit", function () {
    if (noCount) return;
    try {
      fetch("https://stats.corrigible.org/api/send", {
        method: "POST", keepalive: true, credentials: "omit",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "event", payload: { website: WEBSITE, hostname: location.hostname, url: "/lookup", name: "lookup_submitted" } }),
      }).catch(function () {});
    } catch (e) { /* ignore */ }
  });
})();
