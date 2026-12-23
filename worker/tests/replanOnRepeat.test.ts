jest.mock("../src/ai/gemini", () => ({ getGeminiClient: () => ({}), closestGeminiAspectRatio: () => "4:3" }));
import { replanFeedbackFor } from "../src/pipeline/stage2Masked/pipeline";
import { lessonsFromFailedJob } from "../src/pipeline/roomBriefReuse";
import { failedPlanFeedback } from "../src/pipeline/roomBrief";
import fixture from "./fixtures/replan-narrow-bedroom.json";

// Dec 2026, job_40e2de27 (narrow bedroom): the plan put a double bed across
// the room against the right wall; Gemini followed it and pushed that wall
// back on every staging. The manual retry (job_6a4ff000) planned the left
// wall, seen only as a strip at the photo edge, and Gemini turned the camera
// on all three stagings.
const first: any = (fixture as any).job_40e2de27;
const retry: any = (fixture as any).job_6a4ff000;
const att = (job: any, n: number) => job.reports.find((r: any) => r.attempt === n);

describe("re-plan when Gemini followed the bed plan and changed the room twice", () => {
  it("job_40e2de27 attempts 2 and 3: the right wall pushed back in the same place -> new plan avoiding that wall", () => {
    const lessons = replanFeedbackFor(att(first, 2), att(first, 3));
    expect(lessons).not.toBeNull();
    expect(lessons!.join(" ")).toContain('"the plain wall on the right of the photo"');
    expect(lessons!.join(" ")).toContain("pushing a wall or the floor edge back (about 80–88% of the way across the photo)");
    expect(lessons!.join(" ")).toContain("headboard against a shorter end wall");
  });
  it("attempt 1 (rejected before tracing for the door wall) then attempt 2 -> not yet: only one room change", () => {
    expect(replanFeedbackFor(att(first, 1), att(first, 2))).toBeNull();
  });
  it("job_6a4ff000: two reshaped stagings with the bed on the planned wall -> new plan", () => {
    const lessons = replanFeedbackFor(att(retry, 1), att(retry, 2));
    expect(lessons!.join(" ")).toContain('"the plain wall on the left of the photo"');
    expect(lessons!.join(" ")).toContain("turning or zooming the camera");
  });
  it("Gemini put the bed somewhere else -> no re-plan (the plan wasn't tried)", () => {
    const offPlan = { ...att(first, 3), bedWall: { ...att(first, 3).bedWall, answer: { ...att(first, 3).bedWall.answer, onPlannedWall: "no" } } };
    expect(replanFeedbackFor(att(first, 2), offPlan)).toBeNull();
  });
  it("a room change in a different place, or a different reason -> no re-plan", () => {
    const elsewhere = { ...att(first, 3), floorMovedCheck: { moved: true, atXPct: [10, 18] }, skirtingBeside: { runs: [{ x1Pct: 10, x2Pct: 18 }] } };
    expect(replanFeedbackFor(att(first, 2), elsewhere)).toBeNull();
    const floating = { ...att(first, 3), reasonsList: ["furniture floating"] };
    expect(replanFeedbackFor(att(first, 2), floating)).toBeNull();
    expect(replanFeedbackFor(att(retry, 1), { ...att(retry, 2), reasonsList: ["room changed to fit the furniture"] })).toBeNull();
  });
  it("a different planned wall on each staging, or no bed check -> no re-plan", () => {
    const otherWall = { ...att(first, 3), bedWall: { ...att(first, 3).bedWall, plannedWall: "the wall straight ahead with the window" } };
    expect(replanFeedbackFor(att(first, 2), otherWall)).toBeNull();
    const { bedWall: _b, ...noCheck } = att(first, 3);
    expect(replanFeedbackFor(att(first, 2), noCheck)).toBeNull();
    expect(replanFeedbackFor(null, att(first, 3))).toBeNull();
  });
});

describe("a manual retry learns from its failed original job", () => {
  it("job_40e2de27 failed on room changes with the bed on the right wall -> the retry is told not to use it", () => {
    const lessons = lessonsFromFailedJob(first, "bedroom");
    expect(lessons).toEqual(failedPlanFeedback({ bedWall: "the plain wall on the right of the photo", how: "room changed", atXPct: [80, 88] }));
  });
  it("a retry of the failed retry learns both walls", () => {
    const withReplan = { ...retry, reports: [...retry.reports, { attempt: 4, carryRound: undefined, replan: { plannedWall: "the plain wall on the right of the photo", feedback: ["earlier lesson"] } }] };
    const lessons = lessonsFromFailedJob(withReplan, "bedroom");
    expect(lessons.join(" ")).toContain('"the plain wall on the left of the photo"');
    expect(lessons).toContain("earlier lesson");
  });
  it("nothing to learn: a published job, another room type, or a failure for another reason", () => {
    expect(lessonsFromFailedJob({ ...first, ok: true }, "bedroom")).toEqual([]);
    expect(lessonsFromFailedJob(first, "living_room")).toEqual([]);
    expect(lessonsFromFailedJob({ ok: false, reports: [{ attempt: 1, reasonsList: ["furniture floating"], bedWall: att(first, 2).bedWall }] }, "bedroom")).toEqual([]);
    expect(lessonsFromFailedJob(null, "bedroom")).toEqual([]);
  });
});
