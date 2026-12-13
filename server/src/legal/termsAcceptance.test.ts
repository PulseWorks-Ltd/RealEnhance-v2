/**
 * Terms acceptance is required for new email accounts and recorded (version,
 * time, method) for email and Google sign-ups. Existing accounts are untouched.
 *
 * Runs the real sign-up route and the real Google sign-in verify function
 * against a throwaway file user store (no Redis, no database, no email).
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "realenhance-terms-test-"));
process.env.DATA_DIR = tempDataDir;
delete process.env.REDIS_URL;
delete process.env.DATABASE_PUBLIC_URL;
delete process.env.SENDGRID_API_KEY;
process.env.DATABASE_URL = "postgres://test:test@127.0.0.1:9/realenhance_test";
process.env.NODE_ENV = "development";
process.env.GOOGLE_CLIENT_ID = "test-client-id";
process.env.GOOGLE_CLIENT_SECRET = "test-client-secret";
process.env.GOOGLE_CALLBACK_URL = "http://localhost/auth/google/callback";

let base = "";
let server: Server;
let TERMS_VERSION = "";
let checkTermsAcceptance: typeof import("./terms.js").checkTermsAcceptance;
let users: typeof import("@realenhance/shared/users.js");
let googleVerify: (a: string, r: string, profile: any, done: (err: any, user?: any) => void) => Promise<void>;

before(async () => {
  const express = (await import("express")).default;
  const session = (await import("express-session")).default;
  const passport = (await import("passport")).default;
  const terms = await import("./terms.js");
  TERMS_VERSION = terms.TERMS_VERSION;
  checkTermsAcceptance = terms.checkTermsAcceptance;
  users = await import("@realenhance/shared/users.js");
  const { emailAuthRouter } = await import("../routes/emailAuth.js");
  const { attachGoogleAuth } = await import("../auth/google.js");

  const app = express();
  app.use(express.json());
  app.use(session({ name: "realsess", secret: "test-secret", resave: false, saveUninitialized: false }));
  attachGoogleAuth(app);
  app.use("/api/auth", emailAuthRouter());

  // The real Google sign-in verify function (the code that creates accounts).
  googleVerify = (passport as any)._strategy("google")._verify;

  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => {
  server?.close();
  fs.rmSync(tempDataDir, { recursive: true, force: true });
});

function signup(email: string, extra: Record<string, unknown>) {
  return fetch(`${base}/api/auth/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Forwarded-For": `10.0.0.${Math.floor(Math.random() * 250) + 1}` },
    body: JSON.stringify({
      fullName: "Test Person",
      email,
      password: "Sufficiently-Strong-Pass-123!",
      confirmPassword: "Sufficiently-Strong-Pass-123!",
      ...extra,
    }),
  });
}

test("checkTermsAcceptance: requires an explicit tick and the current version", () => {
  const now = new Date("2026-12-12T01:02:03.000Z");
  assert.deepEqual(checkTermsAcceptance({}, "email_signup", now).ok, false);
  assert.equal(checkTermsAcceptance({ acceptTerms: "true", termsVersion: TERMS_VERSION }, "email_signup", now).ok, false);
  const stale = checkTermsAcceptance({ acceptTerms: true, termsVersion: "2020-01-01" }, "email_signup", now);
  assert.equal(stale.ok, false);
  assert.equal(!stale.ok && stale.status, 409);
  const ok = checkTermsAcceptance({ acceptTerms: true, termsVersion: TERMS_VERSION }, "trial_signup", now);
  assert.deepEqual(ok, { ok: true, acceptance: { version: TERMS_VERSION, acceptedAt: now.toISOString(), method: "trial_signup" } });
});

test("email sign-up without ticking the Terms box creates no account", async () => {
  const email = "no-terms@example.com";
  const res = await signup(email, {});
  assert.equal(res.status, 400);
  assert.match(((await res.json()) as any).error, /accept the Terms/);
  assert.equal(await users.getUserByEmail(email), null);
});

test("email sign-up with an out-of-date Terms version creates no account", async () => {
  const email = "old-terms@example.com";
  const res = await signup(email, { acceptTerms: true, termsVersion: "2026-03-09" });
  assert.equal(res.status, 409);
  assert.equal(await users.getUserByEmail(email), null);
});

test("email sign-up with the Terms accepted records version, time and method", async () => {
  const email = "accepted@example.com";
  const before = Date.now();
  const res = await signup(email, { acceptTerms: true, termsVersion: TERMS_VERSION });
  assert.equal(res.status, 201);
  const body = (await res.json()) as any;
  assert.equal(body.email, email);
  const user = await users.getUserByEmail(email);
  assert.ok(user);
  assert.equal(user!.termsAcceptedVersion, TERMS_VERSION);
  assert.equal(user!.termsAcceptanceMethod, "email_signup");
  const at = Date.parse(user!.termsAcceptedAt!);
  assert.ok(at >= before - 1000 && at <= Date.now() + 1000, "timestamp is the time of sign-up");
});

function verifyGoogle(profile: any): Promise<any> {
  return new Promise((resolve, reject) => {
    googleVerify("access", "refresh", profile, (err, user) => (err ? reject(err) : resolve(user)));
  });
}

test("new Google account records the current Terms version (method google_signup)", async () => {
  const email = "new-google@example.com";
  await verifyGoogle({ id: "g-new", displayName: "New Google", name: { givenName: "New", familyName: "Google" }, emails: [{ value: email, verified: true }] });
  const user = await users.getUserByEmail(email);
  assert.ok(user);
  assert.equal(user!.authProvider, "google");
  assert.equal(user!.termsAcceptedVersion, TERMS_VERSION);
  assert.equal(user!.termsAcceptanceMethod, "google_signup");
  assert.ok(!Number.isNaN(Date.parse(user!.termsAcceptedAt!)));
});

test("existing accounts signing in with Google are not marked as accepting", async () => {
  const email = "existing@example.com";
  const existing = await users.createUser({ email, authProvider: "email", passwordHash: "x" });
  assert.equal(existing.termsAcceptedVersion, undefined);
  await verifyGoogle({ id: "g-existing", displayName: "Existing", emails: [{ value: email, verified: true }] });
  const user = await users.getUserByEmail(email);
  assert.equal(user!.authProvider, "both");
  assert.equal(user!.termsAcceptedVersion, undefined);
  assert.equal(user!.termsAcceptedAt, undefined);
  assert.equal(user!.termsAcceptanceMethod, undefined);
});

test("updating an account keeps its recorded acceptance", async () => {
  const user = (await users.getUserByEmail("accepted@example.com"))!;
  await users.updateUser({ ...user, name: "Renamed" });
  const again = (await users.getUserByEmail("accepted@example.com"))!;
  assert.equal(again.name, "Renamed");
  assert.equal(again.termsAcceptedVersion, TERMS_VERSION);
  assert.equal(again.termsAcceptedAt, user.termsAcceptedAt);
});
