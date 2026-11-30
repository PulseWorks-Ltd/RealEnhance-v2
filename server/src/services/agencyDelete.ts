// server/src/services/agencyDelete.ts
// Site admin: delete a junk agency (Nov 2026: bots created many identical
// trial agencies through the sign-up form). Only an agency that has clearly
// never been used can be deleted, so a real customer can't be removed by
// mistake:
//  - no plan, no Stripe customer or subscription, not an active subscription;
//  - never ran a job, no saved images or properties, no purchases or credit
//    packs, no credits used, no extra credits;
//  - at most 3 user accounts, none of them a site admin.
// Deleting removes the agency, its user accounts and logins, its pending
// invites and its usage/trial/credit rows, and records the deletion in
// admin_audit. The trial-claim record is kept, so the same email address
// can't claim a new trial.

import { getRedis } from "@realenhance/shared/redisClient.js";
import { pool } from "../db/index.js";

export type DeleteCheck = {
  ok: boolean;
  reasons: string[];
  agency: { agencyId: string; name: string } | null;
  users: Array<{ id: string; email: string }>;
};

function adminEmails(): string[] {
  return (process.env.REALENHANCE_ADMIN_EMAILS || "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);
}

async function count(sql: string, agencyId: string): Promise<number> {
  try {
    const r = await pool.query(sql, [agencyId]);
    return Number(r.rows?.[0]?.n || 0);
  } catch (err: any) {
    // A table that doesn't exist yet holds nothing for this agency.
    if (/does not exist/i.test(String(err?.message || ""))) return 0;
    throw err;
  }
}

async function agencyUsers(agencyId: string): Promise<Array<{ id: string; email: string; key: string }>> {
  const client = getRedis();
  const out: Array<{ id: string; email: string; key: string }> = [];
  for (const key of await client.keys("user:*")) {
    if (key.split(":").length !== 2 || key.startsWith("user:email:")) continue;
    try {
      const t = await client.type(key);
      let rec: any = null;
      if (t === "hash") rec = await client.hGetAll(key);
      else if (t === "string") rec = JSON.parse((await client.get(key)) || "null");
      if (rec && rec.agencyId === agencyId) out.push({ id: String(rec.id || key.slice(5)), email: String(rec.email || ""), key });
    } catch { /* skip unreadable records */ }
  }
  return out;
}

export async function checkAgencyDeletable(agencyId: string): Promise<DeleteCheck> {
  const client = getRedis();
  const reasons: string[] = [];
  const a = await client.hGetAll(`agency:${agencyId}`);
  if (!a || !a.agencyId) return { ok: false, reasons: ["agency not found"], agency: null, users: [] };
  const agency = { agencyId: a.agencyId, name: a.name || "" };

  if (a.planTier) reasons.push(`it has a plan (${a.planTier})`);
  for (const [k, v] of Object.entries(a)) if (/^stripe/i.test(k) && v) reasons.push(`it is linked to Stripe (${k})`);
  if (/^(active|past_due|unpaid)$/i.test(String(a.subscriptionStatus || ""))) reasons.push(`its subscription is ${a.subscriptionStatus}`);

  const users = await agencyUsers(agencyId);
  if (users.length > 3) reasons.push(`it has ${users.length} user accounts`);
  const admins = adminEmails();
  if (users.some((u) => admins.includes(u.email.toLowerCase()))) reasons.push("one of its users is a site admin");
  for (const u of users) if (await client.exists(`user:${u.id}:jobs:awaiting_payment`)) { reasons.push("a user has jobs awaiting payment"); break; }
  if ((await client.sCard(`agency:${agencyId}:bundles`).catch(() => 0)) > 0) reasons.push("it has bought credit bundles");

  const checks: Array<[string, string]> = [
    ["SELECT COUNT(*) AS n FROM job_reservations WHERE agency_id = $1", "it has run jobs"],
    ["SELECT COUNT(*) AS n FROM trial_reservations WHERE agency_id = $1", "it has run trial jobs"],
    ["SELECT COUNT(*) AS n FROM enhanced_images WHERE agency_id = $1", "it has saved images"],
    ["SELECT COUNT(*) AS n FROM properties WHERE agency_id = $1", "it has properties"],
    ["SELECT COUNT(*) AS n FROM addon_purchases WHERE agency_id = $1", "it has bought extra credits"],
    ["SELECT COUNT(*) AS n FROM listing_pack_purchases WHERE agency_id = $1", "it has bought listing packs"],
    ["SELECT COUNT(*) AS n FROM pilot_promo_redemptions WHERE agency_id = $1", "it has redeemed a pilot promo"],
    ["SELECT COALESCE(SUM(included_used + addon_used), 0) AS n FROM agency_month_usage WHERE agency_id = $1", "it has used credits"],
    ["SELECT COALESCE(SUM(addon_images_balance), 0) AS n FROM agency_accounts WHERE agency_id = $1", "it has extra credits left"],
    ["SELECT COALESCE(SUM(trial_credits_used), 0) AS n FROM organisations WHERE agency_id = $1", "it has used trial credits"],
  ];
  for (const [sql, why] of checks) if ((await count(sql, agencyId)) > 0) reasons.push(why);

  return { ok: reasons.length === 0, reasons, agency, users: users.map(({ id, email }) => ({ id, email })) };
}

export async function deleteJunkAgency(agencyId: string, actor: string, requesterIp?: string) {
  const check = await checkAgencyDeletable(agencyId);
  if (!check.ok) return { deleted: false as const, check };
  const client = getRedis();

  // Database rows first (in one transaction), then the Redis records.
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    for (const t of ["agency_month_usage", "agency_accounts", "organisations"]) {
      await db.query(`DELETE FROM ${t} WHERE agency_id = $1`, [agencyId]).catch((err: any) => {
        if (!/does not exist/i.test(String(err?.message || ""))) throw err;
      });
    }
    await db.query(
      "INSERT INTO admin_audit (action, requester_ip, status, details) VALUES ($1, $2, $3, $4)",
      ["delete_junk_agency", requesterIp || null, "done", JSON.stringify({ agencyId, name: check.agency?.name, users: check.users, actor })]
    );
    await db.query("COMMIT");
  } catch (err) {
    await db.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    db.release();
  }

  const keys: string[] = [`agency:${agencyId}`, ...(await client.keys(`agency:${agencyId}:*`))];
  for (const u of check.users) {
    keys.push(`user:${u.id}`, ...(await client.keys(`user:${u.id}:*`)));
    if (u.email) keys.push(`user:email:${u.email.toLowerCase()}`);
  }
  for (const key of await client.keys("invite:*")) {
    const inv = await client.hGetAll(key).catch(() => ({} as Record<string, string>));
    if (inv?.agencyId === agencyId) {
      keys.push(key);
      if (inv.token) keys.push(`invite_token:${inv.token}`);
    }
  }
  if (keys.length) await client.del(keys);
  console.log(`[ADMIN] deleted junk agency ${agencyId} (${check.users.length} user account(s)) by ${actor}`);
  return { deleted: true as const, check };
}
