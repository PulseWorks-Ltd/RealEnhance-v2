// server/src/services/abuseGuards.ts
// Stops the site being used to send unwanted emails (Nov 2026: a security
// notice reported that bots could submit the sign-up form without limit, and
// the admin list filled with identical "Anna Davison" trial agencies — each
// sign-up sends a verification email to whatever address was typed in).
//
//  - Sign-up:  5 an hour and 20 a day from one internet connection (IP);
//              3 attempts a day for one email address.
//  - "Resend verification email": 1 a minute and 5 a day per account.
//  - Team invites: 20 an hour and 60 a day per person sending them.
//  - Bot trap on the sign-up form: a hidden field people never see (bots fill
//    it in), and a form submitted faster than a person could type.
// Password resets already have their own limits (checkResetThrottle).
// Counters live in Redis (in memory if Redis is down), like the reset limits.

import type { Request } from "express";
import { incrementCounter } from "./passwordResetTokens.js";

const HOUR = 60 * 60;
const DAY = 24 * HOUR;

export function requestIp(req: Request): string {
  return ((req.headers["x-forwarded-for"] as string) || "").split(",")[0]?.trim() || req.ip || "unknown";
}

export type GuardResult = { allowed: true } | { allowed: false; reason: string };

async function within(limits: Array<[key: string, ttl: number, max: number]>): Promise<string | null> {
  const counts = await Promise.all(limits.map(([key, ttl]) => incrementCounter(key, ttl)));
  const hit = limits.findIndex(([, , max], i) => counts[i] > max);
  return hit >= 0 ? limits[hit][0] : null;
}

export async function checkSignupThrottle(ip: string, email: string): Promise<GuardResult> {
  const hit = await within([
    [`abuse:signup:ip:${ip}:h`, HOUR, 5],
    [`abuse:signup:ip:${ip}:d`, DAY, 20],
    [`abuse:signup:email:${email}:d`, DAY, 3],
  ]);
  return hit ? { allowed: false, reason: hit.includes(":email:") ? "email" : "ip" } : { allowed: true };
}

export async function checkVerificationResendThrottle(userId: string): Promise<GuardResult> {
  const hit = await within([
    [`abuse:verify-resend:${userId}:m`, 60, 1],
    [`abuse:verify-resend:${userId}:d`, DAY, 5],
  ]);
  return hit ? { allowed: false, reason: hit.endsWith(":m") ? "minute" : "day" } : { allowed: true };
}

export async function checkInviteThrottle(userId: string): Promise<GuardResult> {
  const hit = await within([
    [`abuse:invite:${userId}:h`, HOUR, 20],
    [`abuse:invite:${userId}:d`, DAY, 60],
  ]);
  return hit ? { allowed: false, reason: hit.endsWith(":h") ? "hour" : "day" } : { allowed: true };
}

// The sign-up form sends `hp` (a hidden field that must stay empty) and
// `formMs` (milliseconds between the form appearing and being submitted).
// A form from an older cached page sends neither and is not treated as a bot.
export const MIN_FORM_MS = 2500;
export function signupLooksLikeBot(body: any): string | null {
  const hp = typeof body?.hp === "string" ? body.hp.trim() : "";
  if (hp) return "hidden field filled in";
  const ms = Number(body?.formMs);
  if (body?.formMs !== undefined && Number.isFinite(ms) && ms >= 0 && ms < MIN_FORM_MS) return `submitted ${ms} ms after the form appeared`;
  return null;
}

/** Only the domain of an address, for logs (never the full address). */
export function emailDomain(email: string): string {
  const at = String(email || "").lastIndexOf("@");
  return at >= 0 ? String(email).slice(at + 1) : "?";
}
