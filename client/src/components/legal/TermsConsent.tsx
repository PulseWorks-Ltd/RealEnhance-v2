// Terms of Service / Privacy Policy consent shown on every account-creation form.
// Links open in a new tab so a half-filled form isn't lost.

const linkClass = "font-semibold text-emerald-700 hover:text-emerald-800 underline";

function TermsLinks() {
  return (
    <>
      <a href="/terms" target="_blank" rel="noopener noreferrer" className={linkClass}>
        Terms of Service
      </a>{" "}
      and{" "}
      <a href="/privacy" target="_blank" rel="noopener noreferrer" className={linkClass}>
        Privacy Policy
      </a>
    </>
  );
}

/** Required tick box for email/password account creation. */
export function TermsCheckbox({
  checked,
  onChange,
  disabled,
  id = "accept-terms",
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  id?: string;
}) {
  return (
    <div className="flex items-start gap-2.5">
      <input
        id={id}
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        disabled={disabled}
        required
        className="mt-0.5 h-4 w-4 shrink-0 rounded border-slate-300 accent-emerald-600"
        data-testid="checkbox-accept-terms"
      />
      <label htmlFor={id} className="text-sm leading-snug text-slate-600">
        I agree to the <TermsLinks />.
      </label>
    </div>
  );
}

/** Notice beside "Continue with Google": signing up this way accepts the Terms. */
export function GoogleTermsNotice() {
  return (
    <p className="text-xs text-slate-500 text-center leading-relaxed" data-testid="text-google-terms-notice">
      By continuing with Google, you agree to our <TermsLinks />. New accounts are created on these terms.
    </p>
  );
}
