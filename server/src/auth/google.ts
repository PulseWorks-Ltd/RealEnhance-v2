import type { Express, Request, Response, NextFunction } from "express";
import passport from "passport";
import { Strategy as GoogleStrategy, type StrategyOptions } from "passport-google-oauth20";
import { upsertUserFromGoogle, getUserByEmail, updateUser } from "../services/users.js";
import { googleSignupTermsAcceptance } from "../legal/terms.js";
import { getDisplayName } from "@realenhance/shared/users.js";
import {
  POPUP_COMPLETE_SCRIPT,
  POPUP_COMPLETE_SCRIPT_PATH,
  allowPopupOpener,
  renderPopupCompleteHtml,
} from "./googlePopupComplete.js";
// Seat limits removed - unlimited users per agency

/** Resolve public base URL safely (prod vs local) */
function getBaseUrl(): string {
  const base =
    process.env.OAUTH_BASE_URL || process.env.BASE_URL || "http://localhost:5000";
  return base.replace(/\/+$/, "");
}

/** Configure Passport Google strategy */
function initPassport() {
  const { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET } = process.env as Record<string, string | undefined>;
  if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET) {
    console.warn("[auth] Missing GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET. Google login disabled.");
    // Don't initialize the strategy if credentials are missing
    return false;
  }

  const opts: StrategyOptions = {
    clientID: GOOGLE_CLIENT_ID,
    clientSecret: GOOGLE_CLIENT_SECRET,
    callbackURL: process.env.GOOGLE_CALLBACK_URL!,
  };

  // Helpful startup log to verify redirect URI configuration in prod
  try {
    console.log("[auth] Google OAuth callbackURL:", (opts as any).callbackURL);
    if (process.env.PUBLIC_ORIGIN) {
      console.log("[auth] PUBLIC_ORIGIN:", process.env.PUBLIC_ORIGIN);
    }
  } catch {
    /* noop */
  }

  passport.use(
    new GoogleStrategy(
      opts,
      // (NO req param here → matches StrategyOptions overload)
      async (accessToken, _refreshToken, profile, done) => {
        try {
          const email = profile.emails?.[0]?.value;
          const emailVerified = profile.emails?.[0]?.verified ?? false;
          const googleId = profile.id;
          const name = profile.displayName ?? "Unnamed User";
          const firstName = profile.name?.givenName;
          const lastName = profile.name?.familyName;

          if (!email) {
            return done(new Error("No email returned from Google profile"));
          }

          // Security: Only link verified emails
          if (!emailVerified) {
            console.warn(`[Google OAuth] Unverified email for ${email}, proceeding with caution`);
          }

          // Check for existing user by email BEFORE creating
          let user = await getUserByEmail(email);

          if (user) {
            // Account exists - link Google to it
            if (user.googleId && user.googleId !== googleId) {
              return done(new Error("This email is already linked to a different Google account"));
            }

            // Link Google to existing account
            const authProvider =
              user.passwordHash && user.authProvider === "email" ? "both" as const :
              !user.passwordHash ? "google" as const :
              user.authProvider;

            await updateUser(user.id, {
              googleId,
              firstName: firstName || user.firstName,
              lastName: lastName || user.lastName,
              name: name || user.name,
              authProvider
            });

            // Fetch updated user
            user = await getUserByEmail(email) || user;
            console.log(`[Google OAuth] Linked Google account to existing user ${user.id}`);
          } else {
            // No existing user - create new Google-only account. Every
            // "Continue with Google" button shows the Terms notice, so the
            // current Terms version is recorded for the new account.
            user = await upsertUserFromGoogle({
              email,
              name,
              firstName,
              lastName,
              googleId,
              termsAcceptance: googleSignupTermsAcceptance(),
            });
            console.log(`[Google OAuth] Created new Google user ${user.id}`);
          }

          if (!user.agencyId && user.hasSeenWelcome !== false) {
            user = await updateUser(user.id, { hasSeenWelcome: false });
          }

          const displayName = getDisplayName(user);

          const sessionUser = {
            id: (user as any).id,
            name: (user as any).name,
            firstName: (user as any).firstName ?? null,
            lastName: (user as any).lastName ?? null,
            displayName,
            email: (user as any).email,
            emailVerified: (user as any).emailVerified === true,
            credits: (user as any).credits,
            agencyId: (user as any).agencyId ?? null,
            role: (user as any).role ?? "member",
            hasSeenWelcome: (user as any).hasSeenWelcome === false ? false : true,
          };

          return done(null, sessionUser as any);
        } catch (err) {
          return done(err as Error);
        }
      }
    )
  );

  // Minimal session payload with broad typing to satisfy TS
  passport.serializeUser((user: any, done) => {
    done(null, user);
  });
  passport.deserializeUser((obj: any, done) => {
    done(null, obj);
  });

  return true;
}

/** Ensure passport middleware is mounted (after express-session) */
function ensurePassportInit(app: Express) {
  app.use(passport.initialize());
  app.use(passport.session());
}

export function attachGoogleAuth(app: Express) {
  const googleEnabled = initPassport();
  ensurePassportInit(app);

  // Only register Google OAuth routes if credentials are configured
  if (!googleEnabled) {
    // Return error for Google auth attempts when not configured
    app.get("/auth/google", (_req: Request, res: Response) => {
      res.status(503).json({ error: "Google authentication is not configured" });
    });
    app.get("/auth/google/callback", (_req: Request, res: Response) => {
      res.status(503).json({ error: "Google authentication is not configured" });
    });
    return;
  }

  // Script for the "Signed in" popup page (kept out of the HTML so the
  // existing Content-Security-Policy, script-src 'self', still applies).
  app.get(POPUP_COMPLETE_SCRIPT_PATH, (_req: Request, res: Response) => {
    res.setHeader("Content-Type", "application/javascript; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache");
    res.send(POPUP_COMPLETE_SCRIPT);
  });

  // Step 1: start Google OAuth
  app.get(
    "/auth/google",
    (_req: Request, res: Response, next: NextFunction) => {
      allowPopupOpener(res);
      next();
    },
    passport.authenticate("google", {
      scope: ["profile", "email"],
      // Force account picker and explicit consent even if Google has an active session
      prompt: "select_account consent",
      accessType: "offline",
    }) as unknown as (req: any, res: any, next: NextFunction) => void
  );

  // Step 2: callback
  app.get(
    "/auth/google/callback",
    passport.authenticate("google", {
      failureRedirect: "/login?error=google_oauth_failed",
      session: true,
    }) as unknown as (req: any, res: any, next: NextFunction) => void,
    async (req: Request, res: Response) => {
      const authed: any = (req as any).user;
      const fullUser = await getUserByEmail(authed.email);

      if (fullUser?.isActive === false) {
        const cookieName = "realsess";
        const cookieOpts = {
          httpOnly: true,
          sameSite: "lax" as const,
          secure: process.env.NODE_ENV === "production",
          domain: process.env.NODE_ENV === "production" ? ".realenhance.co.nz" : undefined,
          path: "/",
        };

        if (req.session) {
          await new Promise<void>((resolve) => {
            req.session!.destroy(() => resolve());
          });
        }

        res.clearCookie(cookieName, cookieOpts);

        const disabledHtml = `<!doctype html>
<html lang="en">
  <meta charset="utf-8" />
  <title>Account disabled</title>
  <body>
    <p>Your account has been disabled. Please contact your agency admin or support.</p>
    <p><a href="/login">Return to login</a></p>
  </body>
</html>`;

        res.status(403).send(disabledHtml);
        return;
      }

      const displayName = fullUser ? getDisplayName(fullUser) : authed.displayName;

      (req.session as any).user = {
        id: authed.id,
        name: authed.name ?? null,
        firstName: authed.firstName ?? fullUser?.firstName ?? null,
        lastName: authed.lastName ?? fullUser?.lastName ?? null,
        displayName,
        email: authed.email,
        emailVerified: fullUser?.emailVerified === true,
        credits: authed.credits,
        agencyId: fullUser?.agencyId ?? authed.agencyId ?? null,
        role: (fullUser?.role as any) ?? authed.role ?? "member",
        hasSeenWelcome: fullUser?.hasSeenWelcome === false ? false : true,
      };

      const clientOrigins = (process.env.PUBLIC_ORIGIN || "").split(",").map(s => s.trim()).filter(Boolean);
      const client = clientOrigins[0] || "http://localhost:3000";
      const toClient = new URL("/auth/complete", client).toString();

      // Small page that notifies the opener and then closes; falls back to a
      // redirect if closing is blocked. See googlePopupComplete.ts.
      const html = renderPopupCompleteHtml(client, toClient);
      allowPopupOpener(res);
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.send(html);
    }
  );

  // Logout
  app.post("/auth/logout", (req: Request, res: Response, next: NextFunction) => {
    (req as any).logout?.((err: unknown) => {
      if (err) return next(err as Error);
      req.session.destroy(() => {
        res.clearCookie("realsess", {
          httpOnly: true,
          sameSite: "lax",
          secure: process.env.NODE_ENV === "production",
          domain: process.env.NODE_ENV === "production" ? ".realenhance.co.nz" : undefined,
          path: "/",
        });
        res.json({ ok: true });
      });
    });
  });

  // Note: We previously hosted a server-side /auth/complete shim. We now
  // redirect directly to the client to finish the flow.
}
