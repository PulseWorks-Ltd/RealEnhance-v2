import type { Response } from "express";

/**
 * Google sign-in popup: the page shown after a successful callback.
 *
 * Helmet's default Content-Security-Policy (`script-src 'self'`) blocks
 * inline scripts, so the page loads its script from this API as a separate
 * file instead. Settings are passed to it through data-* attributes.
 */
export const POPUP_COMPLETE_SCRIPT_PATH = "/auth/google/popup-complete.js";

export const POPUP_COMPLETE_SCRIPT = `(function () {
  var el = document.currentScript;
  var targetOrigin = el ? el.getAttribute("data-target-origin") : null;
  var redirectUrl = el ? el.getAttribute("data-redirect") : null;
  function tryClose() {
    try { window.close(); } catch (e) {}
    try {
      var selfWin = window.open("", "_self");
      if (selfWin) selfWin.close();
    } catch (e) {}
  }
  try {
    if (targetOrigin && window.opener && typeof window.opener.postMessage === "function") {
      window.opener.postMessage({ type: "auth:success" }, targetOrigin);
    }
  } catch (e) {}
  tryClose();
  var interval = setInterval(tryClose, 150);
  setTimeout(function () {
    clearInterval(interval);
    tryClose();
    try { if (!window.closed && redirectUrl) window.location.replace(redirectUrl); } catch (e) {}
  }, 900);
})();
`;

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function renderPopupCompleteHtml(targetOrigin: string, redirectUrl: string): string {
  return `<!doctype html>
<html lang="en">
  <meta charset="utf-8" />
  <title>Signed in</title>
  <body>
    <p>Signed in. You can close this window.</p>
    <script src="${POPUP_COMPLETE_SCRIPT_PATH}" data-target-origin="${escapeAttr(targetOrigin)}" data-redirect="${escapeAttr(redirectUrl)}"></script>
  </body>
</html>`;
}

/**
 * Keep the popup connected to the website that opened it.
 *
 * Helmet's default `Cross-Origin-Opener-Policy: same-origin` cuts the link
 * between the popup and the opening website when they are on different
 * domains, so neither side can message or close the other. This relaxes
 * COOP to the browser default for the Google popup responses only.
 */
export function allowPopupOpener(res: Response): void {
  res.setHeader("Cross-Origin-Opener-Policy", "unsafe-none");
}
