import type { RoomBrief } from "./roomBrief";
import { canonicalRoomTypeForBrief, failedPlanFeedback } from "./roomBrief";

// Manual retries keep the original job's furniture plan (owner, Dec 2026:
// job_46eb8a63, a retry asking only for brighter light, got a brand-new plan
// that put the TV unit in front of a door, while the original job's plan had
// it under the heat pump). A retry is a new job, so it could not see the
// plan; it is read back from the original job's saved work files instead.
// A new plan is still made when the retry note asks for furniture or layout
// changes, the room type or staging style changed, or no saved plan is found.
// STAGE2_RETRY_REUSE_PLAN=off turns this off.
export const RETRY_REUSE_PLAN = String(process.env.STAGE2_RETRY_REUSE_PLAN ?? "on").trim().toLowerCase() !== "off";

// Words that mean the user wants the furniture or its layout changed. Kept
// broad on purpose: a missed match costs a fresh plan (as before), a wrong
// "no" would repeat a layout the user asked to change.
const LAYOUT_WORDS = [
  "move", "moved", "moving", "remove", "removed", "delete", "add", "added", "adding", "replace", "swap",
  "rearrange", "re-arrange", "reposition", "relocate", "place", "placed", "placement", "put", "position", "layout",
  "lay out", "arrange", "arrangement", "orientation", "rotate", "instead", "fewer", "smaller", "bigger", "larger",
  "furniture", "furnish", "furnished", "sofa", "couch", "lounge suite", "sectional", "chair", "chairs", "armchair",
  "stool", "stools", "bench", "ottoman", "table", "tables", "desk", "bed", "beds", "bedside", "nightstand",
  "headboard", "tv", "television", "cabinet", "unit", "sideboard", "console", "buffet", "dresser", "drawers",
  "wardrobe", "bookcase", "bookshelf", "shelf", "shelves", "rug", "rugs", "mat", "lamp", "lamps", "plant", "plants",
  "artwork", "art", "picture", "pictures", "painting", "mirror", "decor", "cushion", "cushions", "vase", "dining",
  "office", "nursery", "declutter", "empty", "block", "blocks", "blocking", "blocked", "door", "doors", "doorway",
  "walkway",
];
const LAYOUT_RE = new RegExp(`\\b(${LAYOUT_WORDS.map((w) => w.replace(/[-\s]/g, "[-\\s]?")).join("|")})\\b`, "i");

/** True when a manual-retry note asks for the furniture or layout to change. */
export function retryNoteAsksForLayoutChange(note: string | null | undefined): boolean {
  const t = String(note || "").trim();
  if (!t) return false;
  return LAYOUT_RE.test(t);
}

export type ReusePlanDecision =
  | { reuse: true; brief: RoomBrief; from: string }
  | { reuse: false; reason: string };

/**
 * Decide whether a manual retry keeps its original job's plan, and load it.
 * readParentFile(name) returns the text of the original job's saved work file
 * (e.g. "attempt1/2_room_brief.json") or null.
 */
export async function loadReusablePlan(params: {
  note: string | null | undefined;
  roomType: string;
  stagingStyle: string;
  parentRoomType: string | null | undefined;
  parentStagingStyle: string | null | undefined;
  readParentFile: (name: string) => Promise<string | null>;
  maxAttempts?: number;
}): Promise<ReusePlanDecision> {
  if (!RETRY_REUSE_PLAN) return { reuse: false, reason: "turned off" };
  if (retryNoteAsksForLayoutChange(params.note)) return { reuse: false, reason: "retry note asks for furniture or layout changes" };
  const rt = canonicalRoomTypeForBrief(params.roomType);
  const prt = params.parentRoomType ? canonicalRoomTypeForBrief(params.parentRoomType) : "";
  if (!prt) return { reuse: false, reason: "original room type unknown" };
  if (prt !== rt) return { reuse: false, reason: `room type changed (${prt} -> ${rt})` };
  const st = String(params.stagingStyle || "").trim().toLowerCase();
  const pst = String(params.parentStagingStyle || "").trim().toLowerCase();
  if (pst && st && pst !== st) return { reuse: false, reason: `staging style changed (${pst} -> ${st})` };
  // Every attempt of a job uses the same plan; the first one saved is taken.
  for (let a = 1; a <= (params.maxAttempts ?? 3); a++) {
    const name = `attempt${a}/2_room_brief.json`;
    let text: string | null = null;
    try { text = await params.readParentFile(name); } catch { text = null; }
    if (!text) continue;
    try {
      const brief = JSON.parse(text);
      if (brief && Array.isArray(brief.layout) && brief.layout.length && Array.isArray(brief.walls)) {
        return { reuse: true, brief: brief as RoomBrief, from: name };
      }
    } catch {}
  }
  return { reuse: false, reason: "no saved plan on the original job" };
}

/**
 * Lessons for a manual retry's new plan from its original job (Dec 2026,
 * job_40e2de27 then retry job_6a4ff000): when the original job failed and,
 * on a staging where Gemini put the bed on the planned wall, the room was
 * changed or reshaped to fit it, the retry must not plan that wall again —
 * neither by reusing the plan nor by a fresh plan that knows nothing.
 * Lessons the original job already gave its own re-plan are carried too.
 * Returns [] when there is nothing to learn. Bedrooms only.
 */
export function lessonsFromFailedJob(parentMasked: any, roomType: string): string[] {
  if (!/^bedroom/i.test(canonicalRoomTypeForBrief(roomType))) return [];
  if (!parentMasked || parentMasked.ok !== false || !Array.isArray(parentMasked.reports)) return [];
  const lessons: string[] = [];
  const walls = new Set<string>();
  for (const r of parentMasked.reports as any[]) {
    if (!r || r.carryRound) continue;
    if (Array.isArray(r.replan?.feedback)) {
      for (const l of r.replan.feedback) if (typeof l === "string" && !lessons.includes(l)) lessons.push(l);
      if (r.replan.plannedWall) walls.add(String(r.replan.plannedWall).trim());
    }
    const reasons: string[] = Array.isArray(r.reasonsList) ? r.reasonsList : [];
    const reshaped = reasons.includes("room reshaped");
    const changed = reasons.includes("room changed to fit the furniture");
    const wall = String(r.bedWall?.plannedWall || "").trim();
    const followed = String(r.bedWall?.answer?.onPlannedWall || "").trim().toLowerCase() === "yes"
      && String(r.bedWall?.answer?.bedPresent || "").trim().toLowerCase() === "yes";
    if (!(reshaped || changed) || !followed || !wall || walls.has(wall)) continue;
    walls.add(wall);
    lessons.push(...failedPlanFeedback({ bedWall: wall, how: reshaped ? "room reshaped" : "room changed", atXPct: reshaped ? null : r.floorMovedCheck?.atXPct ?? null }));
  }
  return lessons;
}
