import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { TERMS_EFFECTIVE_DATE, TERMS_VERSION, termsAcceptanceFields } from "./terms";

const root = process.cwd(); // client/
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

test("client and server agree on the current Terms version", () => {
  const server = read("../server/src/legal/terms.ts");
  const m = server.match(/export const TERMS_VERSION = "([^"]+)"/);
  assert.ok(m, "server TERMS_VERSION not found");
  assert.equal(TERMS_VERSION, m![1]);
  assert.match(TERMS_EFFECTIVE_DATE, /^\d{1,2} [A-Z][a-z]+ \d{4}$/);
});

test("sign-up forms send an explicit acceptance with the version shown", () => {
  assert.deepEqual(termsAcceptanceFields(true), { acceptTerms: true, termsVersion: TERMS_VERSION });
  assert.equal(termsAcceptanceFields(false).acceptTerms, false);
});

test("every account-creation form requires the Terms tick box", () => {
  for (const page of ["src/pages/signup.tsx", "src/pages/accept-invite.tsx", "src/pages/start-trial.tsx"]) {
    const src = read(page);
    assert.match(src, /<TermsCheckbox /, `${page} has no Terms tick box`);
    assert.match(src, /termsAcceptanceFields\(acceptTerms\)/, `${page} doesn't send acceptance`);
  }
  for (const page of ["src/pages/signup.tsx", "src/pages/login.tsx"]) {
    assert.match(read(page), /<GoogleTermsNotice \/>/, `${page} Google button has no Terms notice`);
  }
});

test("Terms keep the processing licence separate from optional marketing permission", () => {
  const terms = read("src/pages/terms.tsx");
  assert.match(terms, /solely\s+for the purpose of providing the Service/);
  assert.match(terms, /does not allow RealEnhance to use your images in its own marketing/);
  assert.match(terms, /Optional Marketing Permission/);
  assert.match(terms, /does not give this\s+permission/);
  assert.match(terms, /withdraw permission/);
  assert.doesNotMatch(terms, /RealEnhance (owns|shall own) (all )?(generated|processed)/i);
});

test("Privacy Policy matches: no marketing use without separate permission", () => {
  const privacy = read("src/pages/privacy.tsx");
  assert.match(privacy, /processed only for the purpose of delivering the Service/);
  assert.match(privacy, /do not use your images in our marketing unless you have separately and voluntarily/);
  assert.match(privacy, /record of your acceptance of our Terms of Service/);
  assert.doesNotMatch(privacy, /stored temporarily/);
});
