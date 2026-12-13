import type { TermsAcceptance, TermsAcceptanceMethod } from "@realenhance/shared/types.js";

/**
 * Current Terms of Service version. Must match TERMS_VERSION in
 * client/src/legal/terms.ts (a client test checks this). Change both when the
 * Terms wording changes.
 */
export const TERMS_VERSION = "2026-12-13";

export type TermsCheck =
  | { ok: true; acceptance: TermsAcceptance }
  | { ok: false; status: number; error: string };

/**
 * Checks that a sign-up request accepted the current Terms. The form sends
 * `acceptTerms: true` and the `termsVersion` it showed; an older version means
 * the page is out of date, so the person is asked to reload rather than being
 * recorded as accepting wording they didn't see.
 */
export function checkTermsAcceptance(
  body: unknown,
  method: TermsAcceptanceMethod,
  now: Date = new Date(),
): TermsCheck {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  if (b.acceptTerms !== true) {
    return { ok: false, status: 400, error: "Please accept the Terms of Service and Privacy Policy to create an account." };
  }
  if (b.termsVersion !== TERMS_VERSION) {
    return { ok: false, status: 409, error: "Our Terms of Service have been updated. Please refresh the page and try again." };
  }
  return { ok: true, acceptance: { version: TERMS_VERSION, acceptedAt: now.toISOString(), method } };
}

/** Record for a new account created with "Continue with Google". */
export function googleSignupTermsAcceptance(now: Date = new Date()): TermsAcceptance {
  return { version: TERMS_VERSION, acceptedAt: now.toISOString(), method: "google_signup" };
}
