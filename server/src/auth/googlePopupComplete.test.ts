import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";

import {
  POPUP_COMPLETE_SCRIPT,
  POPUP_COMPLETE_SCRIPT_PATH,
  allowPopupOpener,
  renderPopupCompleteHtml,
} from "./googlePopupComplete.js";

const ORIGIN = "https://www.realenhance.co.nz";
const REDIRECT = "https://www.realenhance.co.nz/auth/complete";

test("popup page has no inline script, only the same-origin script file", () => {
  const html = renderPopupCompleteHtml(ORIGIN, REDIRECT);
  const scripts = html.match(/<script\b[^>]*>[\s\S]*?<\/script>/g) ?? [];
  assert.equal(scripts.length, 1);
  assert.match(scripts[0], new RegExp(`^<script src="${POPUP_COMPLETE_SCRIPT_PATH}"`));
  assert.match(scripts[0], /><\/script>$/, "script tag must be empty");
  assert.ok(POPUP_COMPLETE_SCRIPT_PATH.startsWith("/"), "script must be served from the API itself");
  assert.ok(!/\son[a-z]+=/i.test(html), "no inline event handlers");
  assert.match(html, /Signed in\. You can close this window\./);
});

test("popup page passes the target origin and redirect as data attributes", () => {
  const html = renderPopupCompleteHtml(ORIGIN, REDIRECT);
  assert.match(html, new RegExp(`data-target-origin="${ORIGIN}"`));
  assert.match(html, new RegExp(`data-redirect="${REDIRECT}"`));
});

test("popup page escapes attribute values", () => {
  const html = renderPopupCompleteHtml('x"><script>alert(1)</script>', "y&z");
  assert.ok(!html.includes("<script>alert"));
  assert.match(html, /data-target-origin="x&quot;&gt;&lt;script&gt;alert\(1\)&lt;\/script&gt;"/);
  assert.match(html, /data-redirect="y&amp;z"/);
});

test("allowPopupOpener sets COOP to unsafe-none on that response only", () => {
  const headers: Record<string, string> = {};
  allowPopupOpener({ setHeader: (k: string, v: string) => { headers[k] = v; } } as any);
  assert.deepEqual(headers, { "Cross-Origin-Opener-Policy": "unsafe-none" });
});

function runScript(opts: {
  hasOpener: boolean;
  closes: boolean;
  // Attributes on the <script> tag; null = document.currentScript unavailable
  attrs?: Record<string, string> | null;
}) {
  const posted: Array<{ data: unknown; targetOrigin: string }> = [];
  const replaced: string[] = [];
  let closeCalls = 0;
  const timers: Array<() => void> = [];
  const win: any = {
    closed: false,
    opener: opts.hasOpener
      ? { postMessage: (data: unknown, targetOrigin: string) => posted.push({ data, targetOrigin }) }
      : null,
    close() { closeCalls++; if (opts.closes) win.closed = true; },
    open() { return null; },
    location: { replace: (url: string) => replaced.push(url) },
  };
  const attrs = opts.attrs === undefined ? { "data-target-origin": ORIGIN, "data-redirect": REDIRECT } : opts.attrs;
  const intervals: Array<() => void> = [];
  const context = {
    window: win,
    document: { currentScript: attrs === null ? null : { getAttribute: (n: string) => attrs[n] ?? null } },
    setInterval: (fn: () => void) => { intervals.push(fn); return 1; },
    clearInterval: () => {},
    setTimeout: (fn: () => void) => { timers.push(fn); return 1; },
  };
  vm.runInNewContext(POPUP_COMPLETE_SCRIPT, context);
  intervals.forEach((fn) => fn());
  timers.forEach((fn) => fn());
  return { posted, replaced, closeCalls };
}

test("script messages the opener with auth:success and closes the popup", () => {
  const r = runScript({ hasOpener: true, closes: true });
  assert.equal(JSON.stringify(r.posted), JSON.stringify([{ data: { type: "auth:success" }, targetOrigin: ORIGIN }]));
  assert.ok(r.closeCalls >= 1);
  assert.deepEqual(r.replaced, [], "no redirect once the popup has closed");
});

test("script falls back to the redirect when the popup cannot close", () => {
  const r = runScript({ hasOpener: false, closes: false });
  assert.deepEqual(r.posted, []);
  assert.deepEqual(r.replaced, [REDIRECT]);
});

test("missing script attributes: no message, no redirect, no error", () => {
  for (const attrs of [{}, null] as const) {
    for (const closes of [true, false]) {
      let r: ReturnType<typeof runScript> | undefined;
      assert.doesNotThrow(() => { r = runScript({ hasOpener: true, closes, attrs }); });
      assert.deepEqual(r!.posted, [], "no auth:success message without a target origin");
      assert.deepEqual(r!.replaced, [], "no redirect without a destination");
      assert.ok(r!.closeCalls >= 1, "still tries to close the popup");
    }
  }
});
