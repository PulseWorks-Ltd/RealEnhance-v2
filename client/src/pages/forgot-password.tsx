import { useState } from "react";
import { useAuth } from "@/context/AuthContext";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export default function ForgotPassword() {
  const { requestPasswordReset } = useAuth();
  const [email, setEmail] = useState("");
  const [loading, setLoading] = useState(false);
  const [submitted, setSubmitted] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    try {
      await requestPasswordReset(email.trim());
    } catch {
      // Show the same message either way, so the page never reveals whether an account exists.
    } finally {
      setLoading(false);
      setSubmitted(true);
    }
  };

  return (
    <div className="relative min-h-screen flex items-center justify-center p-4">
      <div className="absolute inset-0 -z-10 bg-gradient-to-b from-brand-primary/90 via-brand-primary/75 to-brand-accent/80" />
      <Card className="w-full max-w-md shadow-lg">
        <CardHeader>
          <CardTitle className="text-2xl font-bold text-center">Reset your password</CardTitle>
          <CardDescription className="text-center">
            Enter your email and we'll send you a reset link.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {submitted ? (
            <div className="space-y-4" role="status" data-testid="reset-confirmation">
              <div className="rounded-md border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900">
                <p className="font-semibold">Check your email</p>
                <p className="mt-1">
                  If there's a RealEnhance account for <span className="font-medium">{email.trim()}</span>, we've sent
                  it an email. It should arrive within a few minutes. Check your spam or junk folder too.
                </p>
              </div>
              <p className="text-sm text-muted-foreground">
                Usually sign in with Google? Your account may not have a password. The email will explain how to sign in.
              </p>
              <div className="flex flex-col gap-2">
                <Button asChild className="w-full">
                  <a href="/login">Back to sign in</a>
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className="w-full"
                  onClick={() => setSubmitted(false)}
                  data-testid="button-try-different-email"
                >
                  Try a different email
                </Button>
              </div>
            </div>
          ) : (
            <form className="space-y-4" onSubmit={handleSubmit}>
              <div className="space-y-2">
                <Label htmlFor="email">Email</Label>
                <Input
                  id="email"
                  type="email"
                  placeholder="you@example.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                  disabled={loading}
                />
              </div>
              <Button type="submit" className="w-full" disabled={loading}>
                {loading ? "Sending..." : "Send reset link"}
              </Button>
              <div className="text-center text-sm">
                Remembered it? <a href="/login" className="text-primary underline-offset-4 hover:underline">Back to sign in</a>
              </div>
            </form>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
