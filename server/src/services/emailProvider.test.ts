/**
 * EMAIL_PROVIDER switch: Mailgun requests are built correctly (address,
 * region, login, sender, content, attachments), SendGrid stays the default,
 * and nothing is sent when the chosen provider has no settings.
 * Uses a fake fetch: no email is ever sent.
 */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

for (const k of ["EMAIL_PROVIDER", "EMAIL_FROM", "MAILGUN_API_KEY", "MAILGUN_DOMAIN", "MAILGUN_REGION", "MAILGUN_API_BASE", "SENDGRID_API_KEY", "SENDGRID_FROM_EMAIL", "SENDGRID_USE_TEMPLATES"]) {
  delete process.env[k];
}

const email = await import("./email.js");
const realFetch = globalThis.fetch;
type Call = { url: string; init: RequestInit };
let calls: Call[] = [];

function fakeFetch(status = 200) {
  calls = [];
  globalThis.fetch = (async (url: any, init: any) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify({ id: "<x@mg>", message: "Queued" }), { status });
  }) as typeof fetch;
}

function useMailgun(extra: Record<string, string> = {}) {
  process.env.EMAIL_PROVIDER = "mailgun";
  process.env.MAILGUN_API_KEY = "key-test-123";
  process.env.MAILGUN_DOMAIN = "mg.example.com";
  Object.assign(process.env, extra);
}

afterEach(() => {
  globalThis.fetch = realFetch;
  for (const k of ["EMAIL_PROVIDER", "EMAIL_FROM", "MAILGUN_API_KEY", "MAILGUN_DOMAIN", "MAILGUN_REGION", "MAILGUN_API_BASE"]) delete process.env[k];
});

test("SendGrid is the default provider", () => {
  assert.equal(email.emailProvider(), "sendgrid");
  assert.equal(email.emailConfigured(), false);
});

test("Mailgun: sends to the US address with the API key and form fields", async () => {
  useMailgun();
  fakeFetch();
  assert.equal(email.emailProvider(), "mailgun");
  assert.equal(email.emailConfigured(), true);
  assert.equal(email.defaultFromEmail(), "RealEnhance <noreply@mg.example.com>");

  const ok = await email.sendEmail({ to: "a@example.com", from: email.defaultFromEmail(), subject: "Hi", text: "Plain", html: "<p>Hi</p>" });
  assert.equal(ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.mailgun.net/v3/mg.example.com/messages");
  const headers = calls[0].init.headers as Record<string, string>;
  assert.equal(headers.Authorization, `Basic ${Buffer.from("api:key-test-123").toString("base64")}`);
  const form = calls[0].init.body as FormData;
  assert.equal(form.get("to"), "a@example.com");
  assert.equal(form.get("from"), "RealEnhance <noreply@mg.example.com>");
  assert.equal(form.get("subject"), "Hi");
  assert.equal(form.get("text"), "Plain");
  assert.equal(form.get("html"), "<p>Hi</p>");
});

test("Mailgun: EU region, custom sender and attachments", async () => {
  useMailgun({ MAILGUN_REGION: "eu", EMAIL_FROM: "RealEnhance <hello@mg.example.com>" });
  fakeFetch();
  await email.sendEmail({
    to: "a@example.com",
    from: email.defaultFromEmail(),
    subject: "Zip",
    text: "x",
    attachments: [{ filename: "photos.zip", content: Buffer.from("zipdata"), type: "application/zip" }],
  });
  assert.equal(calls[0].url, "https://api.eu.mailgun.net/v3/mg.example.com/messages");
  const form = calls[0].init.body as FormData;
  assert.equal(form.get("from"), "RealEnhance <hello@mg.example.com>");
  const file = form.get("attachment") as File;
  assert.equal(file.name, "photos.zip");
  assert.equal(await file.text(), "zipdata");
});

test("Mailgun: the real password emails go through it", async () => {
  useMailgun();
  fakeFetch();
  const reset = await email.sendPasswordResetEmail({ toEmail: "a@example.com", resetLink: "https://www.realenhance.co.nz/reset-password?token=t" });
  assert.equal(reset.ok, true);
  const changed = await email.sendPasswordChangedEmail({ toEmail: "a@example.com", kind: "changed", resetPageLink: "https://www.realenhance.co.nz/forgot-password" });
  assert.equal(changed.ok, true);
  assert.equal(calls.length, 2);
  assert.equal((calls[0].init.body as FormData).get("subject"), "Reset your RealEnhance password");
  assert.equal((calls[1].init.body as FormData).get("subject"), "Your RealEnhance password was changed");
});

test("Mailgun: a rejected send is reported, not thrown", async () => {
  useMailgun();
  fakeFetch(401);
  const res = await email.sendPasswordResetEmail({ toEmail: "a@example.com", resetLink: "https://x/reset" });
  assert.equal(res.ok, false);
});

test("Mailgun without its settings sends nothing", async () => {
  process.env.EMAIL_PROVIDER = "mailgun";
  fakeFetch();
  assert.equal(email.emailConfigured(), false);
  const res = await email.sendPasswordResetEmail({ toEmail: "a@example.com", resetLink: "https://x/reset" });
  assert.equal(res.ok, false);
  assert.equal(calls.length, 0);
});

test("sender address: common formatting is tidied, broken values fall back safely", async () => {
  const n = email.normaliseFromAddress;
  assert.equal(n("noreply@mg.example.com"), "noreply@mg.example.com");
  assert.equal(n("RealEnhance <noreply@mg.example.com>"), "RealEnhance <noreply@mg.example.com>");
  assert.equal(n('"RealEnhance <noreply@mg.example.com>"'), "RealEnhance <noreply@mg.example.com>");
  assert.equal(n("'noreply@mg.example.com'"), "noreply@mg.example.com");
  assert.equal(n("`RealEnhance <noreply@mg.example.com>`"), "RealEnhance <noreply@mg.example.com>");
  assert.equal(n('"Real Enhance" <noreply@mg.example.com>'), "Real Enhance <noreply@mg.example.com>");
  assert.equal(n("<noreply@mg.example.com>"), "noreply@mg.example.com");
  // Unusable values
  assert.equal(n("RealEnhance <noreply@` + mg.example.com + `>"), null);
  assert.equal(n("RealEnhance"), null);
  assert.equal(n("noreply@"), null);
  assert.equal(n("RealEnhance <noreply@mg.example.com"), null);

  // A broken EMAIL_FROM falls back to noreply@ the Mailgun domain, and the send goes ahead.
  useMailgun({ EMAIL_FROM: "RealEnhance <noreply@` + mg.example.com + `>", MAILGUN_DOMAIN: " https://mg.example.com/ " });
  fakeFetch();
  assert.equal(email.defaultFromEmail(), "RealEnhance <noreply@mg.example.com>");
  const res = await email.sendPasswordResetEmail({ toEmail: "a@example.com", resetLink: "https://x/reset" });
  assert.equal(res.ok, true);
  assert.equal(calls[0].url, "https://api.mailgun.net/v3/mg.example.com/messages");
  assert.equal((calls[0].init.body as FormData).get("from"), "RealEnhance <noreply@mg.example.com>");
});
