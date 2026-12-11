/**
 * Security regression tests for the Google sign-in popup fix.
 *
 * These run the real Google routes (attachGoogleAuth), the real Helmet
 * defaults, real sessions and the real /api/auth and /api/me routes, in the
 * same order as server/src/index.ts. Only the call out to Google is replaced:
 * the "google" Passport strategy is swapped for a stand-in after the real
 * routes are registered (Passport looks the strategy up on each request).
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const SITE = "https://www.realenhance.co.nz";
const SECOND_SITE = "https://realenhance.co.nz";
const DISABLED_EMAIL = "disabled-user@example.com";

// Isolate from any real services: in-memory user store, no real Redis,
// fake Google credentials. Must be set before the app code is imported.
// User records go to a throwaway folder, never the project's server/data.
const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "realenhance-google-test-"));
process.env.DATA_DIR = tempDataDir;
delete process.env.REDIS_URL;
delete process.env.DATABASE_PUBLIC_URL;
// The login router imports the database module, which needs an address to
// load. This one points nowhere, so a real database can never be reached.
process.env.DATABASE_URL = "postgres://test:test@127.0.0.1:9/realenhance_test";
process.env.NODE_ENV = "development";
process.env.GOOGLE_CLIENT_ID = "test-client-id";
process.env.GOOGLE_CLIENT_SECRET = "test-client-secret";
process.env.GOOGLE_CALLBACK_URL = "http://localhost/auth/google/callback";
process.env.PUBLIC_ORIGIN = `${SITE},${SECOND_SITE}`;

let base = "";
let server: Server;
let controlServer: Server;
let controlBase = "";
let helmetDefaults: Record<string, string | null>;

before(async () => {
  const express = (await import("express")).default;
  const helmet = (await import("helmet")).default;
  const session = (await import("express-session")).default;
  const cookieParser = (await import("cookie-parser")).default;
  const passport = (await import("passport")).default;
  const { attachGoogleAuth } = await import("./google.js");
  const { emailAuthRouter } = await import("../routes/emailAuth.js");
  const { registerMeRoutes } = await import("../routes.me.js");
  const sharedUsers = await import("@realenhance/shared/users.js");

  // A disabled account in the in-memory store
  const disabled = await sharedUsers.createUser({ email: DISABLED_EMAIL, authProvider: "google" });
  await sharedUsers.updateUser({ ...disabled, isActive: false });

  const app = express();
  app.set("trust proxy", 1);
  app.use(helmet());
  app.use(cookieParser());
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));
  app.use(
    session({
      name: "realsess",
      secret: "test-secret",
      resave: false,
      saveUninitialized: false,
      cookie: { httpOnly: true, sameSite: "lax", secure: false, path: "/" },
    }),
  );
  app.get("/health", (_req, res) => { res.json({ ok: true }); });
  attachGoogleAuth(app);
  app.use("/api/auth", emailAuthRouter());
  registerMeRoutes(app);

  // Stand-in for Google: ?code=ok / ?code=disabled succeed, any other code
  // fails, no code starts the sign-in (redirect to Google).
  passport.use("google", {
    name: "google",
    authenticate(this: any, req: any) {
      const code = req.query.code;
      if (code === "ok") return this.success({ id: "user_ok", email: "ok-user@example.com", name: "OK" });
      if (code === "disabled") return this.success({ id: disabled.id, email: DISABLED_EMAIL, name: "Disabled" });
      if (code) return this.fail();
      return this.redirect("https://accounts.google.com/o/oauth2/v2/auth?test=1");
    },
  } as any);

  server = app.listen(0);
  base = `http://localhost:${(server.address() as AddressInfo).port}`;

  // Control: Helmet defaults on a route with nothing else involved
  const control = express();
  control.use(helmet());
  control.get("/health", (_req, res) => { res.json({ ok: true }); });
  controlServer = control.listen(0);
  controlBase = `http://localhost:${(controlServer.address() as AddressInfo).port}`;

  helmetDefaults = securityHeaders(await fetch(controlBase + "/health"));
  assert.equal(helmetDefaults["cross-origin-opener-policy"], "same-origin");
  assert.match(helmetDefaults["content-security-policy"] ?? "", /script-src 'self'/);
});

after(() => {
  server?.close();
  controlServer?.close();
  fs.rmSync(tempDataDir, { recursive: true, force: true });
});

function get(path: string, init: RequestInit = {}) {
  return fetch(base + path, { redirect: "manual", ...init });
}
const coop = (r: Response) => r.headers.get("cross-origin-opener-policy");

const SECURITY_HEADERS = [
  "content-security-policy",
  "cross-origin-opener-policy",
  "cross-origin-resource-policy",
  "origin-agent-cluster",
  "referrer-policy",
  "strict-transport-security",
  "x-content-type-options",
  "x-dns-prefetch-control",
  "x-download-options",
  "x-frame-options",
  "x-permitted-cross-domain-policies",
  "x-xss-protection",
];
function securityHeaders(r: Response) {
  return Object.fromEntries(SECURITY_HEADERS.map((h) => [h, r.headers.get(h)]));
}


// ---- The two responses that should relax COOP ----

test("/auth/google start redirect: COOP unsafe-none, all other Helmet headers unchanged", async () => {
  const r = await get("/auth/google");
  assert.equal(r.status, 302);
  assert.match(r.headers.get("location") ?? "", /^https:\/\/accounts\.google\.com\//);
  assert.equal(coop(r), "unsafe-none");
  assert.deepEqual(
    { ...securityHeaders(r), "cross-origin-opener-policy": "same-origin" },
    helmetDefaults,
  );
});

test("successful callback page: COOP unsafe-none, Helmet CSP intact, no inline script", async () => {
  const r = await get("/auth/google/callback?code=ok");
  assert.equal(r.status, 200);
  assert.equal(coop(r), "unsafe-none");
  assert.deepEqual(
    { ...securityHeaders(r), "cross-origin-opener-policy": "same-origin" },
    helmetDefaults,
  );
  const body = await r.text();
  assert.ok(!/<script>/.test(body), "no inline script");
  assert.match(body, /<script src="\/auth\/google\/popup-complete\.js"/);
  assert.match(body, /data-target-origin="https:\/\/www\.realenhance\.co\.nz"/);
  assert.match(body, /data-redirect="https:\/\/www\.realenhance\.co\.nz\/auth\/complete"/);
});

// ---- Everything else keeps Helmet's same-origin ----

test("failed sign-in keeps same-origin", async () => {
  const r = await get("/auth/google/callback?code=rejected");
  assert.equal(r.status, 302);
  assert.equal(r.headers.get("location"), "/login?error=google_oauth_failed");
  assert.equal(coop(r), "same-origin");
});

test("callback without a code keeps same-origin", async () => {
  const r = await get("/auth/google/callback");
  assert.equal(r.status, 302);
  assert.equal(coop(r), "same-origin");
});

test("disabled-account response keeps same-origin", async () => {
  const r = await get("/auth/google/callback?code=disabled");
  assert.equal(r.status, 403);
  assert.match(await r.text(), /Your account has been disabled/);
  assert.equal(coop(r), "same-origin");
});

test("popup script file keeps same-origin and Helmet defaults", async () => {
  const r = await get("/auth/google/popup-complete.js");
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-type") ?? "", /^application\/javascript/);
  assert.deepEqual(securityHeaders(r), helmetDefaults);
});

test("/auth/logout keeps same-origin", async () => {
  const r = await get("/auth/logout", { method: "POST" });
  assert.equal(coop(r), "same-origin");
});

test("/api/me keeps same-origin", async () => {
  const r = await get("/api/me");
  assert.equal(coop(r), "same-origin");
  assert.deepEqual(securityHeaders(r), helmetDefaults);
});

test("/api/auth/login keeps same-origin", async () => {
  const r = await get("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
  assert.equal(coop(r), "same-origin");
  assert.deepEqual(securityHeaders(r), helmetDefaults);
});

test("/health keeps the original Helmet security headers", async () => {
  const r = await get("/health");
  assert.deepEqual(securityHeaders(r), helmetDefaults);
});

for (const path of ["/auth/googlex", "/auth/google/other", "/auth/google-callback", "/auth/google/callback/extra"]) {
  test(`lookalike route ${path} does not get the relaxed policy`, async () => {
    const r = await get(path);
    assert.notEqual(coop(r), "unsafe-none");
    assert.equal(coop(r), "same-origin");
  });
}

// ---- Callback destination cannot be steered by the request ----

test("hostile query parameters and forged headers cannot change the callback target", async () => {
  const qs = new URLSearchParams({
    code: "ok",
    redirect: "https://evil.example",
    returnTo: "//evil.example",
    state: "https://evil.example",
    origin: "https://evil.example",
    next: "https://evil.example/auth/complete",
  });
  const r = await get(`/auth/google/callback?${qs}`, {
    headers: {
      Origin: "https://evil.example",
      Referer: "https://evil.example/login",
      "X-Forwarded-Host": "evil.example",
      "X-Forwarded-Proto": "http",
      Host: "evil.example",
    },
  });
  assert.equal(r.status, 200);
  const body = await r.text();
  assert.ok(!body.includes("evil.example"), "no attacker value in the page");
  assert.match(body, /data-target-origin="https:\/\/www\.realenhance\.co\.nz"/);
  assert.match(body, /data-redirect="https:\/\/www\.realenhance\.co\.nz\/auth\/complete"/);
  assert.equal(r.headers.get("location"), null);
});

test("hostile query parameters on the start route do not change where it redirects", async () => {
  const r = await get("/auth/google?redirect=https://evil.example&returnTo=//evil.example", {
    headers: { Origin: "https://evil.example", Referer: "https://evil.example/" },
  });
  assert.equal(r.status, 302);
  assert.match(r.headers.get("location") ?? "", /^https:\/\/accounts\.google\.com\//);
  assert.ok(!(r.headers.get("location") ?? "").includes("evil.example"));
});
