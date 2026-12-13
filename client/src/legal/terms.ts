/**
 * Current Terms of Service version and effective date, shown on the Terms page
 * and sent with every sign-up so the server records exactly what was accepted.
 * TERMS_VERSION must match server/src/legal/terms.ts (checked by a test).
 * Change both, and the effective date, whenever the Terms wording changes.
 */
export const TERMS_VERSION = "2026-12-13";
export const TERMS_EFFECTIVE_DATE = "13 December 2026";

/** Fields every sign-up request sends once the Terms box is ticked. */
export function termsAcceptanceFields(accepted: boolean): { acceptTerms: boolean; termsVersion: string } {
  return { acceptTerms: accepted === true, termsVersion: TERMS_VERSION };
}
