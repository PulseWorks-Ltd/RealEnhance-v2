/**
 * In-app password change: the current password is required, the new one
 * works afterwards, the old one stops working, the signed-in user is told
 * whether they have a password, and the security notice has the right wording.
 *
 * Runs the real auth routes against a throwaway file user store (no Redis,
 * no database, no email is sent).
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "realenhance-password-test-"));
process.env.DATA_DIR = tempDataDir;
delete process.env.REDIS_URL;
delete process.env.DATABASE_PUBLIC_URL;
delete process.env.SENDGRID_API_KEY;
process.env.DATABASE_URL = "postgres://test:test@127.0.0.1:9/realenhance_test";
process.env.NODE_ENV = "development";

let base = "";
let server: Server;
let TERMS_VERSION = "";
let buildPasswordChangedEmail: typeof import("../services/email.js").buildPasswordChangedEmail;

before(async () => {
  const express = (await import("express")).default;
  const session = (await import("express-session")).default;
  TERMS_VERSION = (await import("../legal/terms.js")).TERMS_VERSION;
  buildPasswordChangedEmail = (await import("../services/email.js")).buildPasswordChangedEmail;
  const { emailAuthRouter } = await import("./emailAuth.js");
  const { authUserRouter } = await import("./authUser.js");

  const app = express();
  app.use(express.json());
  app.use(session({ name: "realsess", secret: "test-secret", resave: false, saveUninitialized: false }));
  app.use("/api/auth", emailAuthRouter());
  app.use("/api/auth-user", authUserRouter());
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => {
  server?.close();
  fs.rmSync(tempDataDir, { recursive: true, force: true });
});

const OLD = "Original-Strong-Pass-123!";
const NEW = "Brand-New-Strong-Pass-456!";

async function post(pathname: string, body: unknown, cookie = "") {
  const res = await fetch(`${base}${pathname}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Forwarded-For": `10.1.0.${Math.floor(Math.random() * 250) + 1}`,
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: JSON.stringify(body),
  });
  const setCookie = res.headers.get("set-cookie") || "";
  return { res, cookie: setCookie.split(";")[0] || cookie, json: (await res.json().catch(() => ({}))) as any };
}

test("change password: needs the current password, then only the new one works", async () => {
  const email = `pw-change-${Date.now()}@example.com`;
  const signup = await post("/api/auth/signup", {
    fullName: "Test Person",
    email,
    password: OLD,
    confirmPassword: OLD,
    acceptTerms: true,
    termsVersion: TERMS_VERSION,
  });
  assert.equal(signup.res.status, 201, JSON.stringify(signup.json));
  const cookie = signup.cookie;

  const me = await fetch(`${base}/api/auth-user`, { headers: { Cookie: cookie } });
  const meJson = (await me.json()) as any;
  assert.equal(meJson.hasPassword, true);
  assert.equal(meJson.authProvider, "email");
  assert.ok(!("passwordHash" in meJson), "password hash must never be sent to the browser");

  const wrong = await post("/api/auth/change-password", { currentPassword: "not-it-123456", newPassword: NEW }, cookie);
  assert.equal(wrong.res.status, 400);
  assert.equal(wrong.json.error, "Current password is incorrect");

  const signedOut = await post("/api/auth/change-password", { currentPassword: OLD, newPassword: NEW });
  assert.equal(signedOut.res.status, 401, "must be signed in");

  const ok = await post("/api/auth/change-password", { currentPassword: OLD, newPassword: NEW }, cookie);
  assert.equal(ok.res.status, 200, JSON.stringify(ok.json));

  // The browser that made the change stays signed in.
  const stillIn = await fetch(`${base}/api/auth-user`, { headers: { Cookie: cookie } });
  assert.equal(stillIn.status, 200);

  const oldLogin = await post("/api/auth/login", { email, password: OLD });
  assert.notEqual(oldLogin.res.status, 200, "old password must stop working");
  const newLogin = await post("/api/auth/login", { email, password: NEW });
  assert.equal(newLogin.res.status, 200, JSON.stringify(newLogin.json));
});

test("security notice wording covers each kind of change", () => {
  const when = new Date("2026-12-14T01:30:00.000Z");
  const changed = buildPasswordChangedEmail({
    toEmail: "a@example.com",
    displayName: "Sam <b>",
    kind: "changed",
    changedAt: when,
    resetPageLink: "https://www.realenhance.co.nz/forgot-password",
    supportEmail: "hello@pulseworks.co.nz",
  });
  assert.equal(changed.subject, "Your RealEnhance password was changed");
  assert.match(changed.text, /14 December 2026/);
  assert.match(changed.text, /other devices/);
  assert.match(changed.text, /hello@pulseworks\.co\.nz/);
  assert.match(changed.text, /https:\/\/www\.realenhance\.co\.nz\/forgot-password/);
  assert.ok(changed.html.includes("Sam &lt;b&gt;") && !changed.html.includes("Sam <b>"), "name is escaped in HTML");
  assert.doesNotMatch(changed.text + changed.html, /\bAI\b/);

  const reset = buildPasswordChangedEmail({ ...baseArgs(), kind: "reset" });
  assert.match(reset.text, /all devices/);
  const set = buildPasswordChangedEmail({ ...baseArgs(), kind: "set" });
  assert.equal(set.subject, "A password was added to your RealEnhance account");
});

function baseArgs() {
  return {
    toEmail: "a@example.com",
    changedAt: new Date(),
    resetPageLink: "https://www.realenhance.co.nz/forgot-password",
    supportEmail: "hello@pulseworks.co.nz",
  };
}
