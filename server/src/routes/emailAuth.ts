import { Router, Request, Response } from "express";
import { createUserWithPassword, getUserByEmail, getUserById, updateUser } from "../services/users.js";
import { hashPassword, comparePassword, validatePassword, validateEmail } from "../utils/password.js";
import { createResetToken, consumeResetToken, checkResetThrottle } from "../services/passwordResetTokens.js";
import { sendEmailVerificationEmail, sendPasswordResetEmail, sendPasswordChangedEmail, sendGoogleAccountResetEmail, type PasswordChangeKind } from "../services/email.js";
import { invalidateSessionsForUser } from "../services/sessionStore.js";
import { grantSignupCreditsOnce } from "../services/signupCredits.js";
import { getDisplayName } from "@realenhance/shared/users.js";
import type { UserRecord } from "@realenhance/shared/types.js";
import { createAgency } from "@realenhance/shared/agencies.js";
import { createEmailVerificationToken, consumeEmailVerificationToken } from "../services/emailVerificationTokens.js";
import { checkSignupThrottle, checkVerificationResendThrottle, signupLooksLikeBot, requestIp, emailDomain } from "../services/abuseGuards.js";
import { checkTermsAcceptance } from "../legal/terms.js";
// Seat limits removed - unlimited users per agency

export function emailAuthRouter() {
  const r = Router();

  const genericResetMessage = {
    message: "If an account exists for that email, we've sent a reset link.",
  } as const;

  const buildSessionUser = (user: UserRecord) => {
    const displayName = getDisplayName(user);
    return {
      id: user.id,
      name: user.name ?? null,
      firstName: user.firstName ?? null,
      lastName: user.lastName ?? null,
      displayName,
      email: user.email,
      emailVerified: user.emailVerified === true,
      credits: user.credits,
      agencyId: user.agencyId ?? null,
      role: user.role ?? "member",
      hasSeenWelcome: user.hasSeenWelcome === false ? false : true,
      hasReceivedSignupCredits: user.hasReceivedSignupCredits === true,
    };
  };

  /** Public site address for links in emails (same rule as the reset link). */
  const publicBaseUrl = (req: Request) => {
    const baseEnv = process.env.RESET_BASE_URL?.replace(/\/+$/, "");
    const originHeader = (req.headers.origin as string | undefined)?.replace(/\/+$/, "");
    const hostDerived = `${req.protocol}://${req.get("host")}`.replace(/\/+$/, "");
    return baseEnv || originHeader || hostDerived;
  };

  /**
   * After any password change: sign the account out elsewhere and email a
   * security notice. Best-effort; never undoes or fails the change itself.
   * keepCurrentSession keeps the browser that made the change signed in.
   */
  const afterPasswordChange = async (req: Request, user: UserRecord, kind: PasswordChangeKind, keepCurrentSession: boolean) => {
    try {
      const removed = await invalidateSessionsForUser(user.id, keepCurrentSession ? { exceptSessionId: req.sessionID } : {});
      console.log(`[auth] password ${kind} for user ${user.id}; signed out ${removed} other session(s)`);
    } catch (err) {
      console.warn(`[auth] could not sign out other sessions for ${user.id}`, err);
    }
    try {
      const result = await sendPasswordChangedEmail({
        toEmail: user.email,
        displayName: getDisplayName(user),
        kind,
        resetPageLink: `${publicBaseUrl(req)}/forgot-password`,
      });
      if (!result.ok) console.warn(`[auth] password ${kind} notice not sent to user ${user.id}: ${result.error}`);
    } catch (err) {
      console.warn(`[auth] password ${kind} notice failed for ${user.id}`, err);
    }
  };

  const requireAuthedUser = async (req: Request, res: Response): Promise<UserRecord | null> => {
    const sessUser = (req.session as any)?.user;
    if (!sessUser?.id) {
      res.status(401).json({ error: "Authentication required" });
      return null;
    }
    const full = await getUserById(sessUser.id);
    if (!full) {
      res.status(401).json({ error: "Authentication required" });
      return null;
    }

    if (full.isActive === false) {
      res.status(403).json({ error: "USER_DISABLED", message: "Account is disabled" });
      return null;
    }
    return full;
  };

  // POST /api/auth/signup - Create new user with email+password
  r.post("/signup", async (req: Request, res: Response) => {
    try {
      const { agencyName, fullName, email, password, confirmPassword } = req.body || {};

      // Bots: the hidden field filled in, or the form sent faster than a person
      // could type it (see abuseGuards). Nothing is created and no email is sent.
      const botReason = signupLooksLikeBot(req.body);
      if (botReason) {
        console.warn(`[abuse] signup blocked (${botReason}) ip=${requestIp(req)} domain=${emailDomain(email)}`);
        return res.status(400).json({ error: "We couldn't create your account. Please try again." });
      }

      const cleanedAgencyName = typeof agencyName === "string" ? agencyName.trim() : "";
      const cleanedFullName = typeof fullName === "string" ? fullName.trim() : "";

      if (!cleanedFullName) {
        return res.status(400).json({ error: "User full name is required" });
      }

      if (!email || !password) {
        return res.status(400).json({ error: "Email and password are required" });
      }

      if (password !== confirmPassword) {
        return res.status(400).json({ error: "Passwords do not match" });
      }

      // Validate email format
      const emailValidation = validateEmail(email);
      if (!emailValidation.valid) {
        return res.status(400).json({ error: emailValidation.error });
      }

      // Validate password strength
      const passwordValidation = validatePassword(password);
      if (!passwordValidation.valid) {
        return res.status(400).json({ error: passwordValidation.error });
      }

      // No account without accepting the current Terms (version and time are recorded).
      const terms = checkTermsAcceptance(req.body, "email_signup");
      if (!terms.ok) {
        return res.status(terms.status).json({ error: terms.error });
      }

      const [firstNameRaw, ...lastParts] = cleanedFullName.split(/\s+/).filter(Boolean);
      const cleanedFirst = firstNameRaw || undefined;
      const cleanedLast = lastParts.join(" ") || undefined;

      // Check if user already exists
      const normalizedEmail = email.toLowerCase().trim();

      // Limits on sign-ups (each one sends an email to the address typed in).
      const throttle = await checkSignupThrottle(requestIp(req), normalizedEmail);
      if (!throttle.allowed) {
        console.warn(`[abuse] signup throttled (${throttle.reason}) ip=${requestIp(req)} domain=${emailDomain(normalizedEmail)}`);
        return res.status(429).json({ error: "Too many sign-up attempts. Please try again later, or contact us if you need help." });
      }
      const existingUser = await getUserByEmail(normalizedEmail);
      if (existingUser) {
        return res.status(409).json({ error: "User with this email already exists" });
      }

      // Hash password
      const passwordHash = await hashPassword(password);

      // Create user
      const newUser = await createUserWithPassword({
        email: normalizedEmail,
        name: cleanedFullName,
        firstName: cleanedFirst,
        lastName: cleanedLast,
        passwordHash,
        role: cleanedAgencyName ? "owner" : undefined,
        termsAcceptance: terms.acceptance,
      });

      let signedUpUser = await updateUser(newUser.id, {
        emailVerified: false,
        hasSeenWelcome: false,
      });

      if (cleanedAgencyName) {
        const agency = await createAgency({
          name: cleanedAgencyName,
          ownerId: newUser.id,
        });

        signedUpUser = await updateUser(newUser.id, {
          agencyId: agency.agencyId,
          role: "owner",
          emailVerified: false,
          hasSeenWelcome: false,
        });
      }

      // Launch trial removed from auto-signup; users must enter a promo code via /trial/start

      // Create verification token + send email
      const tokenRecord = await createEmailVerificationToken(signedUpUser.id);
      const clientBase = (process.env.CLIENT_URL || req.headers.origin || `${req.protocol}://${req.get("host")}`).replace(/\/+$/, "");
      const verifyLink = `${clientBase}/verify-email?token=${encodeURIComponent(tokenRecord.token)}`;
      await sendEmailVerificationEmail({
        toEmail: signedUpUser.email,
        verifyLink,
        displayName: getDisplayName(signedUpUser),
      });

      const sessionUser = buildSessionUser(signedUpUser);

      // Create session (same as Google OAuth)
      (req.session as any).user = sessionUser;

      // Return user (without password fields)
      res.status(201).json(sessionUser);

    } catch (error) {
      console.error("[emailAuth] Signup error:", error);
      res.status(500).json({ error: "Failed to create account" });
    }
  });

  // POST /api/auth/login - Login with email+password
  r.post("/login", async (req: Request, res: Response) => {
    try {
      const { email, password } = req.body;

      // Validate inputs
      if (!email || !password) {
        return res.status(400).json({ error: "Email and password are required" });
      }

      // Find user by email
      const user = await getUserByEmail(email.toLowerCase().trim());
      if (!user) {
        return res.status(401).json({ error: "Invalid email or password" });
      }

      if (user.isActive === false) {
        return res.status(403).json({ error: "Account disabled", code: "USER_DISABLED" });
      }

      // Check if this is an OAuth-only user (no password set)
      if (!user.passwordHash) {
        return res.status(400).json({
          error: "This account has no password set. Sign in with Google, then you can set a password in Settings.",
          code: "AUTH_NO_PASSWORD",
          isOAuthOnly: true,
          authProvider: user.authProvider
        });
      }

      // Verify password
      const isValidPassword = await comparePassword(password, user.passwordHash);
      if (!isValidPassword) {
        return res.status(401).json({ error: "Invalid email or password" });
      }

      const sessionUser = buildSessionUser(user);
      (req.session as any).user = sessionUser;

      console.log("[AUTH_COOKIE_SET]", {
        domain: process.env.NODE_ENV === "production" ? ".realenhance.co.nz" : undefined,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
        path: "/",
      });

      // Return user (without password fields)
      res.json(sessionUser);

    } catch (error) {
      console.error("[emailAuth] Login error:", error);
      res.status(500).json({ error: "Login failed" });
    }
  });

  // POST /api/auth/request-reset - non-enumerating
  r.post("/request-reset", async (req: Request, res: Response) => {
    const emailRaw = (req.body?.email || "").toString().trim().toLowerCase();
    const requesterIp = (req.headers["x-forwarded-for"] as string)?.split(",")[0]?.trim() || req.ip;

    try {
      if (!emailRaw) return res.status(200).json(genericResetMessage);

      const throttle = await checkResetThrottle(emailRaw, requesterIp);
      if (!throttle.allowed) {
        console.warn(`[reset] throttled for ${emailRaw} ip=${requesterIp} counts`, throttle);
        return res.status(200).json(genericResetMessage);
      }

      const user = await getUserByEmail(emailRaw);
      if (user && user.isActive === false) {
        console.warn(`[reset] disabled user requested reset ${emailRaw}`);
        return res.status(200).json(genericResetMessage);
      }
      if (!user) {
        console.log("[reset] no account for the requested email; nothing sent");
        return res.status(200).json(genericResetMessage);
      }
      if (!user.passwordHash) {
        // Google-only account: explain how to sign in instead of sending nothing.
        const sent = await sendGoogleAccountResetEmail({
          toEmail: user.email,
          displayName: getDisplayName(user),
          loginLink: `${publicBaseUrl(req)}/login`,
        });
        console.log(`[reset] user ${user.id} has no password (Google sign-in); sign-in help email ${sent.ok ? "sent" : `not sent: ${sent.error}`}`);
        return res.status(200).json(genericResetMessage);
      }

      const { token, expiresAt } = await createResetToken(user.id, user.email);
      const ttlMinutes = Number(process.env.RESET_TOKEN_TTL_MINUTES || 30);

      const baseEnv = process.env.RESET_BASE_URL?.replace(/\/+$/, "");
      const originHeader = (req.headers.origin as string | undefined)?.replace(/\/+$/, "");
      const hostDerived = `${req.protocol}://${req.get("host")}`.replace(/\/+$/, "");
      const base = baseEnv || originHeader || hostDerived;
      const resetLink = `${base}/reset-password?token=${encodeURIComponent(token)}`;

      const emailResult = await sendPasswordResetEmail({
        toEmail: user.email,
        resetLink,
        displayName: getDisplayName(user),
        ttlMinutes,
      });

      if (!emailResult.ok) {
        console.warn(`[reset] failed to send email to ${user.email}:`, emailResult.error);
      } else {
        console.log(`[reset] email queued for ${user.email}, expires ${expiresAt}`);
      }
    } catch (err) {
      console.error("[reset] request-reset error", err);
    }

    return res.status(200).json(genericResetMessage);
  });

  // POST /api/auth/confirm-reset
  r.post("/confirm-reset", async (req: Request, res: Response) => {
    try {
      const { token, newPassword } = req.body;

      if (!token || !newPassword) {
        return res.status(400).json({ error: "Invalid or expired link." });
      }

      const passwordValidation = validatePassword(newPassword);
      if (!passwordValidation.valid) {
        return res.status(400).json({ error: passwordValidation.error });
      }

      const tokenResult = await consumeResetToken(token);
      if (!tokenResult) {
        return res.status(400).json({ error: "Invalid or expired link." });
      }

      const user = await getUserById(tokenResult.userId);
      if (!user || user.email.toLowerCase() !== tokenResult.email.toLowerCase()) {
        return res.status(400).json({ error: "Invalid or expired link." });
      }

      if (user.isActive === false) {
        return res.status(403).json({ error: "Account is disabled", code: "USER_DISABLED" });
      }

      if (user.passwordHash) {
        const same = await comparePassword(newPassword, user.passwordHash);
        if (same) {
          return res.status(400).json({ error: "New password must be different from the old password" });
        }
      }

      const passwordHash = await hashPassword(newPassword);
      await updateUser(user.id, { passwordHash });

      console.log(`[reset] password reset for user ${user.id}`);
      await afterPasswordChange(req, user, "reset", false);
      return res.json({ ok: true });
    } catch (err) {
      console.error("[reset] confirm-reset error", err);
      return res.status(400).json({ error: "Invalid or expired link." });
    }
  });

  // POST /api/auth/change-password (authenticated)
  r.post("/change-password", async (req: Request, res: Response) => {
    try {
      const { currentPassword, newPassword } = req.body;
      if (!currentPassword || !newPassword) {
        return res.status(400).json({ error: "Current and new passwords are required" });
      }

      const user = await requireAuthedUser(req, res);
      if (!user) return;

      if (!user.passwordHash) {
        return res.status(400).json({ error: "Password not set for this account" });
      }

      const matches = await comparePassword(currentPassword, user.passwordHash);
      if (!matches) {
        return res.status(400).json({ error: "Current password is incorrect" });
      }

      const passwordValidation = validatePassword(newPassword);
      if (!passwordValidation.valid) {
        return res.status(400).json({ error: passwordValidation.error });
      }

      const same = await comparePassword(newPassword, user.passwordHash);
      if (same) {
        return res.status(400).json({ error: "New password must be different from the old password" });
      }

      const passwordHash = await hashPassword(newPassword);
      const updated = await updateUser(user.id, { passwordHash });

      // Refresh session
      (req.session as any).user = buildSessionUser(updated);
      await afterPasswordChange(req, updated, "changed", true);

      return res.json({ ok: true });
    } catch (err) {
      console.error("[auth] change-password error", err);
      return res.status(500).json({ error: "Failed to change password" });
    }
  });

  // POST /api/auth/set-password - Set password for OAuth-only users (authenticated)
  r.post("/set-password", async (req: Request, res: Response) => {
    try {
      const { newPassword } = req.body;

      if (!newPassword) {
        return res.status(400).json({ error: "Password is required" });
      }

      const user = await requireAuthedUser(req, res);
      if (!user) return;

      // Check if user already has a password
      if (user.passwordHash) {
        return res.status(400).json({
          error: "Password already set. Use 'Change Password' instead.",
          code: "PASSWORD_ALREADY_SET"
        });
      }

      // Validate password strength
      const passwordValidation = validatePassword(newPassword);
      if (!passwordValidation.valid) {
        return res.status(400).json({ error: passwordValidation.error });
      }

      // Hash and set password
      const passwordHash = await hashPassword(newPassword);
      user.passwordHash = passwordHash;

      // Update authProvider to "both" if was Google-only
      if (user.authProvider === "google") {
        user.authProvider = "both";
      }

      const updated = await updateUser(user.id, { passwordHash, authProvider: user.authProvider });

      // Refresh session
      (req.session as any).user = buildSessionUser(updated);
      await afterPasswordChange(req, updated, "set", true);

      console.log(`[auth] Password set for OAuth user ${user.id}`);
      return res.json({
        ok: true,
        message: "Password set successfully. You can now log in with email and password."
      });
    } catch (err) {
      console.error("[auth] set-password error", err);
      return res.status(500).json({ error: "Failed to set password" });
    }
  });

  // GET /api/auth/verify-email?token=... - consume token and mark verified
  r.get("/verify-email", async (req: Request, res: Response) => {
    try {
      const token = String(req.query.token || "").trim();
      if (!token) {
        return res.status(400).json({ error: "Verification token is required" });
      }

      const tokenResult = await consumeEmailVerificationToken(token);
      if (!tokenResult) {
        return res.status(400).json({ error: "Invalid or expired verification token" });
      }

      const user = await getUserById(tokenResult.userId);
      if (!user) {
        return res.status(404).json({ error: "User not found" });
      }

      const updated = await updateUser(user.id, { emailVerified: true });
      if (updated.agencyId) {
        await grantSignupCreditsOnce({
          userId: updated.id,
          agencyId: updated.agencyId,
        });
      }

      const refreshedUser = await getUserById(updated.id);
      const sessionUser = buildSessionUser(refreshedUser || updated);
      if ((req.session as any)?.user?.id === updated.id) {
        (req.session as any).user = sessionUser;
      }

      return res.json({ ok: true, verified: true });
    } catch (err) {
      console.error("[auth] verify-email error", err);
      return res.status(500).json({ error: "Failed to verify email" });
    }
  });

  // POST /api/auth/resend-verification - resend verification email for current user
  r.post("/resend-verification", async (req: Request, res: Response) => {
    try {
      const user = await requireAuthedUser(req, res);
      if (!user) return;

      if (user.emailVerified === true) {
        return res.json({ ok: true, alreadyVerified: true });
      }

      const throttle = await checkVerificationResendThrottle(user.id);
      if (!throttle.allowed) {
        console.warn(`[abuse] verification resend throttled (${throttle.reason}) user=${user.id}`);
        return res.status(429).json({
          error: throttle.reason === "minute"
            ? "We've just sent you an email. Please wait a minute before asking for another."
            : "We've sent several verification emails today. Please check your inbox and spam folder, or try again tomorrow.",
        });
      }

      const tokenRecord = await createEmailVerificationToken(user.id);
      const clientBase = (process.env.CLIENT_URL || req.headers.origin || `${req.protocol}://${req.get("host")}`).replace(/\/+$/, "");
      const verifyLink = `${clientBase}/verify-email?token=${encodeURIComponent(tokenRecord.token)}`;

      const result = await sendEmailVerificationEmail({
        toEmail: user.email,
        verifyLink,
        displayName: getDisplayName(user),
      });

      if (!result.ok) {
        return res.status(503).json({ error: "Failed to send verification email" });
      }

      return res.json({ ok: true });
    } catch (err) {
      console.error("[auth] resend-verification error", err);
      return res.status(500).json({ error: "Failed to resend verification email" });
    }
  });

  // POST /api/auth/welcome-seen - mark first-login welcome as completed
  r.post("/welcome-seen", async (req: Request, res: Response) => {
    try {
      const user = await requireAuthedUser(req, res);
      if (!user) return;

      const updated = await updateUser(user.id, { hasSeenWelcome: true });
      (req.session as any).user = buildSessionUser(updated);
      return res.json({ ok: true });
    } catch (err) {
      console.error("[auth] welcome-seen error", err);
      return res.status(500).json({ error: "Failed to update welcome state" });
    }
  });

  return r;
}
