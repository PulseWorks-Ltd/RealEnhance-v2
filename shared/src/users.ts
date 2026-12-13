// shared/src/users.ts
// User management with Redis storage and file fallback

import { getRedis } from "./redisClient.js";
import type { UserRecord, UserId, TermsAcceptance } from "./types.js";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

function getInitialCredits(): number {
  const raw = process.env.INITIAL_FREE_CREDITS;
  const parsed = raw !== undefined ? Number(raw) : NaN;
  if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  return 3;
}

// File fallback path (same as old users.json)
const getUsersFilePath = (): string => {
  const cwd = process.cwd();
  const repoRoot = path.basename(cwd) === "server" ? path.resolve(cwd, "..") : cwd;
  const dataDir = process.env.DATA_DIR || path.resolve(repoRoot, "server", "data");
  return path.join(dataDir, "users.json");
};

type UsersFileState = Record<UserId, UserRecord>;

/**
 * Load users from file (fallback when Redis unavailable)
 */
function loadUsersFromFile(): UsersFileState {
  const filePath = getUsersFilePath();
  if (!fs.existsSync(filePath)) return {};
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8")) as UsersFileState;
  } catch (err) {
    console.error("[USERS] Failed to read users file:", err);
    return {};
  }
}

/**
 * Save users to file (fallback when Redis unavailable)
 */
function saveUsersToFile(state: UsersFileState): void {
  const filePath = getUsersFilePath();
  const dataDir = path.dirname(filePath);
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }
  fs.writeFileSync(filePath, JSON.stringify(state, null, 2), "utf8");
}

/**
 * Check if Redis is available
 */
async function isRedisAvailable(): Promise<boolean> {
  try {
    const client = getRedis();
    await client.ping();
    return true;
  } catch (err) {
    return false;
  }
}

/**
 * Derive a human-friendly display name with legacy compatibility
 */
export function getDisplayName(user: Pick<UserRecord, "email" | "name" | "firstName" | "lastName">): string {
  const parts = [user.firstName?.trim(), user.lastName?.trim()].filter(Boolean);
  if (parts.length) return parts.join(" ");
  if (user.name && user.name.trim()) return user.name.trim();
  return user.email;
}

/** Terms acceptance as UserRecord fields (empty when not supplied). */
function termsFields(t?: TermsAcceptance): Pick<UserRecord, "termsAcceptedVersion" | "termsAcceptedAt" | "termsAcceptanceMethod"> {
  if (!t) return {};
  return { termsAcceptedVersion: t.version, termsAcceptedAt: t.acceptedAt, termsAcceptanceMethod: t.method };
}

/** Terms acceptance fields for a Redis hash; only fields that are set. */
function termsRedisFields(user: UserRecord): Record<string, string> {
  const out: Record<string, string> = {};
  if (user.termsAcceptedVersion) out.termsAcceptedVersion = user.termsAcceptedVersion;
  if (user.termsAcceptedAt) out.termsAcceptedAt = user.termsAcceptedAt;
  if (user.termsAcceptanceMethod) out.termsAcceptanceMethod = user.termsAcceptanceMethod;
  return out;
}

/**
 * Create a new user
 */
export async function createUser(params: {
  email: string;
  name?: string;
  firstName?: string;
  lastName?: string;
  authProvider?: "google" | "email" | "both";
  passwordHash?: string;
  googleId?: string;
  agencyId?: string;
  role?: "owner" | "admin" | "member";
  termsAcceptance?: TermsAcceptance;
}): Promise<UserRecord> {
  const userId = `user_${crypto.randomUUID()}`;
  const now = new Date().toISOString();

  const legacyName = params.name?.trim();
  const combinedName = `${params.firstName?.trim() || ""} ${params.lastName?.trim() || ""}`.trim();
  const fallbackName = legacyName || combinedName || params.email;

  const user: UserRecord = {
    id: userId,
    email: params.email,
    emailVerified: false,
    name: fallbackName,
    firstName: params.firstName?.trim(),
    lastName: params.lastName?.trim(),
    authProvider: params.authProvider || "email",
    passwordHash: params.passwordHash,
    googleId: params.googleId,
    agencyId: params.agencyId,
    role: params.role,
    isActive: true,
    isSystemUser: false,
    creditUsageCount: 0,
    hasSeenWelcome: false,
    hasReceivedSignupCredits: false,
    credits: getInitialCredits(),
    imageIds: [],
    ...termsFields(params.termsAcceptance),
    createdAt: now,
    updatedAt: now,
  };

  try {
    if (await isRedisAvailable()) {
      // Store in Redis
      const client = getRedis();
      const key = `user:${userId}`;

      await client.hSet(key, {
        id: user.id,
        email: user.email,
        emailVerified: String(user.emailVerified === true),
        name: user.name || "",
        firstName: user.firstName || "",
        lastName: user.lastName || "",
        authProvider: user.authProvider || "",
        passwordHash: user.passwordHash || "",
        isActive: String(user.isActive !== false),
        agencyId: user.agencyId || "",
        role: user.role || "",
        credits: user.credits.toString(),
        isSystemUser: String(user.isSystemUser === true),
        creditUsageCount: String(Math.max(0, Number(user.creditUsageCount || 0))),
        hasSeenWelcome: String(user.hasSeenWelcome === true),
        hasReceivedSignupCredits: String(user.hasReceivedSignupCredits === true),
        imageIds: JSON.stringify(user.imageIds),
        ...termsRedisFields(user),
        createdAt: user.createdAt,
        updatedAt: user.updatedAt,
      });

      // Create email index for lookups
      await client.set(`user:email:${user.email.toLowerCase()}`, userId);

      console.log(`[USERS] Created user ${userId} in Redis`);
    } else {
      // Fallback to file storage
      const state = loadUsersFromFile();
      state[userId] = { ...user, isActive: user.isActive !== false };
      saveUsersToFile(state);
      console.log(`[USERS] Created user ${userId} in file (Redis unavailable)`);
    }

    return user;
  } catch (err) {
    console.error("[USERS] Failed to create user:", err);
    throw new Error("Failed to create user");
  }
}

/**
 * Get user by ID
 */
export async function getUserById(userId: UserId): Promise<UserRecord | null> {
  try {
    if (await isRedisAvailable()) {
      // Load from Redis
      const client = getRedis();
      const key = `user:${userId}`;
      const data = await client.hGetAll(key);

      if (!data || Object.keys(data).length === 0) {
        return null;
      }

      return {
        id: data.id,
        email: data.email,
        emailVerified: data.emailVerified === "true",
        name: data.name,
        firstName: data.firstName || undefined,
        lastName: data.lastName || undefined,
        authProvider: (data.authProvider as "google" | "email" | "both") || undefined,
        passwordHash: data.passwordHash || undefined,
        googleId: data.googleId || undefined,
        agencyId: data.agencyId || undefined,
        role: (data.role as "owner" | "admin" | "member") || undefined,
        isActive: data.isActive !== "false",
        isSystemUser: data.isSystemUser === "true",
        creditUsageCount: Math.max(0, parseInt(data.creditUsageCount || "0", 10) || 0),
        hasSeenWelcome: data.hasSeenWelcome === "true",
        hasReceivedSignupCredits: data.hasReceivedSignupCredits === "true",
        credits: parseInt(data.credits || "0", 10),
        imageIds: data.imageIds ? JSON.parse(data.imageIds) : [],
        termsAcceptedVersion: data.termsAcceptedVersion || undefined,
        termsAcceptedAt: data.termsAcceptedAt || undefined,
        termsAcceptanceMethod: (data.termsAcceptanceMethod as UserRecord["termsAcceptanceMethod"]) || undefined,
        createdAt: data.createdAt,
        updatedAt: data.updatedAt,
      };
    } else {
      // Fallback to file storage
      const state = loadUsersFromFile();
      const user = state[userId];
      if (!user) return null;
      return { ...user, isActive: user.isActive !== false };
    }
  } catch (err) {
    console.error("[USERS] Failed to get user by ID:", err);
    return null;
  }
}

/**
 * Get user by email
 */
export async function getUserByEmail(email: string): Promise<UserRecord | null> {
  try {
    if (await isRedisAvailable()) {
      // Load from Redis using email index
      const client = getRedis();
      const userId = await client.get(`user:email:${email.toLowerCase()}`);

      if (!userId) {
        return null;
      }

      return getUserById(userId);
    } else {
      // Fallback to file storage
      const state = loadUsersFromFile();
      const found = Object.values(state).find(u => u.email === email) || null;
      return found ? { ...found, isActive: found.isActive !== false } : null;
    }
  } catch (err) {
    console.error("[USERS] Failed to get user by email:", err);
    return null;
  }
}

/**
 * Update user
 */
export async function updateUser(user: UserRecord): Promise<void> {
  try {
    user.updatedAt = new Date().toISOString();

    if (await isRedisAvailable()) {
      // Update in Redis
      const client = getRedis();
      const key = `user:${user.id}`;
      const previousEmail = await client.hGet(key, "email");

      await client.hSet(key, {
        id: user.id,
        email: user.email,
        emailVerified: String(user.emailVerified === true),
        name: user.name || "",
        firstName: user.firstName || "",
        lastName: user.lastName || "",
        authProvider: user.authProvider || "",
        passwordHash: user.passwordHash || "",
        googleId: user.googleId || "",
        agencyId: user.agencyId || "",
        role: user.role || "",
        isActive: String(user.isActive !== false),
        credits: user.credits.toString(),
        isSystemUser: String(user.isSystemUser === true),
        creditUsageCount: String(Math.max(0, Number(user.creditUsageCount || 0))),
        hasSeenWelcome: String(user.hasSeenWelcome === true),
        hasReceivedSignupCredits: String(user.hasReceivedSignupCredits === true),
        imageIds: JSON.stringify(user.imageIds),
        // Only written when present, so older accounts (no record) stay unrecorded.
        ...termsRedisFields(user),
        createdAt: user.createdAt,
        updatedAt: user.updatedAt,
      });

      // Update email index
      await client.set(`user:email:${user.email.toLowerCase()}`, user.id);
      // Email changed: the old address must no longer find this account
      // (else the previous owner could still sign in with Google using it).
      if (previousEmail && previousEmail.toLowerCase() !== user.email.toLowerCase()) {
        const oldKey = `user:email:${previousEmail.toLowerCase()}`;
        if ((await client.get(oldKey)) === user.id) await client.del(oldKey);
      }

      console.log(`[USERS] Updated user ${user.id} in Redis`);
    } else {
      // Fallback to file storage
      const state = loadUsersFromFile();
      state[user.id] = { ...user, isActive: user.isActive !== false };
      saveUsersToFile(state);
      console.log(`[USERS] Updated user ${user.id} in file (Redis unavailable)`);
    }
  } catch (err) {
    console.error("[USERS] Failed to update user:", err);
    throw new Error("Failed to update user");
  }
}

/**
 * Upsert user from Google OAuth
 */
export async function upsertUserFromGoogle(params: {
  email: string;
  name: string;
  firstName?: string;
  lastName?: string;
  googleId?: string;
  /** Recorded only when a new account is created; ignored for existing users. */
  termsAcceptance?: TermsAcceptance;
}): Promise<UserRecord> {
  let user = await getUserByEmail(params.email);

  if (!user) {
    // Create new user
    return createUser({
      email: params.email,
      name: params.name,
      firstName: params.firstName,
      lastName: params.lastName,
      authProvider: "google",
      googleId: params.googleId,
      termsAcceptance: params.termsAcceptance,
    });
  } else {
    // Update existing user
    user.name = params.name || user.name;
    user.firstName = params.firstName || user.firstName;
    user.lastName = params.lastName || user.lastName;
    user.googleId = params.googleId || user.googleId;

    // Update authProvider based on passwordHash presence
    if (user.passwordHash && user.authProvider === "email") {
      user.authProvider = "both";
    } else if (!user.passwordHash) {
      user.authProvider = "google";
    }

    await updateUser(user);
    return user;
  }
}

/**
 * Upsert user from email/password auth
 */
export async function upsertUserFromEmail(params: {
  email: string;
  name?: string;
  firstName?: string;
  lastName?: string;
  passwordHash: string;
}): Promise<UserRecord> {
  let user = await getUserByEmail(params.email);

  if (!user) {
    // Create new user
    return createUser({
      email: params.email,
      name: params.name,
      firstName: params.firstName,
      lastName: params.lastName,
      authProvider: "email",
      passwordHash: params.passwordHash,
    });
  } else {
    // Update existing user
    user.name = params.name || user.name;
    user.firstName = params.firstName || user.firstName;
    user.lastName = params.lastName || user.lastName;
    user.passwordHash = params.passwordHash;
    user.authProvider = "email";
    await updateUser(user);
    return user;
  }
}

export async function incrementSystemUserCreditUsage(userId: UserId, amount: number): Promise<UserRecord | null> {
  const normalizedAmount = Number.isFinite(amount) ? Math.max(0, Math.floor(amount)) : 0;
  const user = await getUserById(userId);
  if (!user) return null;
  if (user.isSystemUser !== true) return user;

  user.creditUsageCount = Math.max(0, Number(user.creditUsageCount || 0)) + normalizedAmount;
  await updateUser(user);
  return user;
}

/**
 * Delete user (for cleanup/testing)
 */
export async function deleteUser(userId: UserId): Promise<void> {
  try {
    if (await isRedisAvailable()) {
      // Delete from Redis
      const client = getRedis();

      // Get user first to remove email index
      const user = await getUserById(userId);
      if (user) {
        await client.del(`user:email:${user.email.toLowerCase()}`);
      }

      await client.del(`user:${userId}`);
      console.log(`[USERS] Deleted user ${userId} from Redis`);
    } else {
      // Delete from file
      const state = loadUsersFromFile();
      delete state[userId];
      saveUsersToFile(state);
      console.log(`[USERS] Deleted user ${userId} from file`);
    }
  } catch (err) {
    console.error("[USERS] Failed to delete user:", err);
    throw new Error("Failed to delete user");
  }
}

/**
 * Get all users (for admin/migration purposes)
 */
export async function getAllUsers(): Promise<UserRecord[]> {
  try {
    if (await isRedisAvailable()) {
      // Load all from Redis
      const client = getRedis();
      const keys = await client.keys("user:user_*");

      const users: UserRecord[] = [];
      for (const key of keys) {
        const userId = key.replace("user:", "");
        const user = await getUserById(userId);
        if (user) {
          users.push(user);
        }
      }

      return users;
    } else {
      // Load from file
      const state = loadUsersFromFile();
      return Object.values(state).map((u) => ({ ...u, isActive: u.isActive !== false }));
    }
  } catch (err) {
    console.error("[USERS] Failed to get all users:", err);
    return [];
  }
}
