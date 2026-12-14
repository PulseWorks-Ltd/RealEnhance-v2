import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { ShieldCheck } from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";

/** The server sends errors as {"error": "..."}; show just the message. */
export function friendlyError(err: unknown, fallback: string): string {
  const raw = String((err as any)?.message || "");
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.error === "string" && parsed.error) return parsed.error;
  } catch {
    /* not JSON */
  }
  return raw && !raw.startsWith("{") && raw !== "Request failed" ? raw : fallback;
}

export default function SecuritySettings() {
  const { user, loading, setPassword, changePassword, requestPasswordReset } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();

  const [currentPassword, setCurrentPasswordValue] = useState("");
  const [newPassword, setNewPasswordValue] = useState("");
  const [confirmPassword, setConfirmPasswordValue] = useState("");
  const [changing, setChanging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resetSending, setResetSending] = useState(false);
  const [resetSent, setResetSent] = useState(false);

  // hasPassword comes from the server; authProvider is the older fallback.
  const hasPassword =
    typeof user?.hasPassword === "boolean"
      ? user.hasPassword
      : user?.authProvider === "email" || user?.authProvider === "both";

  const clearForm = () => {
    setCurrentPasswordValue("");
    setNewPasswordValue("");
    setConfirmPasswordValue("");
  };

  const validateNew = (): boolean => {
    if (newPassword !== confirmPassword) {
      setError("The new passwords don't match.");
      return false;
    }
    if (newPassword.length < 8) {
      setError("Your new password must be at least 8 characters.");
      return false;
    }
    return true;
  };

  const handleSetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!validateNew()) return;
    setChanging(true);
    try {
      await setPassword(newPassword);
      toast({
        title: "Password added",
        description: "You can now sign in with Google or with your email and password. We've emailed you a confirmation.",
      });
      clearForm();
    } catch (err) {
      setError(friendlyError(err, "We couldn't add your password. Please try again."));
    } finally {
      setChanging(false);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!validateNew()) return;
    setChanging(true);
    try {
      await changePassword(currentPassword, newPassword);
      toast({
        title: "Password changed",
        description: "We've emailed you a confirmation and signed you out on your other devices.",
      });
      clearForm();
    } catch (err) {
      setError(friendlyError(err, "We couldn't change your password. Please try again."));
    } finally {
      setChanging(false);
    }
  };

  const handleSendReset = async () => {
    if (!user?.email) return;
    setResetSending(true);
    try {
      await requestPasswordReset(user.email);
    } catch {
      // The server never reveals whether an email exists; show the same message.
    } finally {
      setResetSending(false);
      setResetSent(true);
    }
  };

  if (loading) {
    return <div className="container mx-auto p-6 max-w-3xl">Loading...</div>;
  }

  if (!user) {
    navigate("/login?redirect=/settings/security");
    return null;
  }

  return (
    <div className="container mx-auto p-6 max-w-3xl space-y-6">
      <Card>
        <CardHeader>
          <CardTitle data-testid="text-security-title">Password &amp; security</CardTitle>
          <CardDescription>
            {hasPassword
              ? "Change the password you use to sign in."
              : "You currently sign in with Google. Add a password to also sign in with your email address."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {error && (
            <div className="p-3 rounded-md bg-destructive/10 text-destructive text-sm mb-4" role="alert">
              {error}
            </div>
          )}

          {hasPassword ? (
            <form className="space-y-4" onSubmit={handleChangePassword} data-testid="form-change-password">
              <div className="space-y-2">
                <Label htmlFor="currentPassword">Current password</Label>
                <Input
                  id="currentPassword"
                  type="password"
                  autoComplete="current-password"
                  value={currentPassword}
                  onChange={(e) => setCurrentPasswordValue(e.target.value)}
                  disabled={changing}
                  required
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="newPasswordChange">New password</Label>
                <Input
                  id="newPasswordChange"
                  type="password"
                  autoComplete="new-password"
                  value={newPassword}
                  onChange={(e) => setNewPasswordValue(e.target.value)}
                  disabled={changing}
                  required
                  minLength={8}
                />
                <p className="text-xs text-muted-foreground">At least 8 characters.</p>
              </div>
              <div className="space-y-2">
                <Label htmlFor="confirmPasswordChange">Confirm new password</Label>
                <Input
                  id="confirmPasswordChange"
                  type="password"
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPasswordValue(e.target.value)}
                  disabled={changing}
                  required
                  minLength={8}
                />
              </div>
              <Button type="submit" disabled={changing}>
                {changing ? "Changing password..." : "Change password"}
              </Button>
            </form>
          ) : (
            <form className="space-y-4" onSubmit={handleSetPassword} data-testid="form-set-password">
              <div className="space-y-2">
                <Label htmlFor="newPassword">New password</Label>
                <Input
                  id="newPassword"
                  type="password"
                  autoComplete="new-password"
                  value={newPassword}
                  onChange={(e) => setNewPasswordValue(e.target.value)}
                  disabled={changing}
                  required
                  minLength={8}
                />
                <p className="text-xs text-muted-foreground">At least 8 characters.</p>
              </div>
              <div className="space-y-2">
                <Label htmlFor="confirmPassword">Confirm password</Label>
                <Input
                  id="confirmPassword"
                  type="password"
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPasswordValue(e.target.value)}
                  disabled={changing}
                  required
                  minLength={8}
                />
              </div>
              <Button type="submit" disabled={changing}>
                {changing ? "Adding password..." : "Add password"}
              </Button>
            </form>
          )}

          {hasPassword && (
            <div className="mt-6 pt-4 border-t border-border/60 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-sm">
              <div>
                <p className="font-medium text-foreground">Forgotten your current password?</p>
                <p className="text-muted-foreground">
                  {resetSent
                    ? `If ${user.email} can receive a reset link, it's on its way. Check your inbox.`
                    : `We'll email a reset link to ${user.email}.`}
                </p>
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={handleSendReset}
                disabled={resetSending || resetSent}
                data-testid="button-send-reset-link"
              >
                {resetSending ? "Sending..." : resetSent ? "Link sent" : "Email me a reset link"}
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      <div className="flex gap-3 rounded-lg border border-border/60 bg-muted/30 p-4 text-sm text-muted-foreground">
        <ShieldCheck className="w-5 h-5 shrink-0 text-emerald-600" aria-hidden="true" />
        <p>
          Whenever your password is changed, we email you and sign you out on your other devices. If you get one of
          these emails and didn't make the change, reset your password straight away and contact us at{" "}
          <a href="mailto:hello@pulseworks.co.nz" className="font-medium text-foreground underline">hello@pulseworks.co.nz</a>.
        </p>
      </div>
    </div>
  );
}
