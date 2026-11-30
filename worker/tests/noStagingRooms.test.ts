jest.mock("../src/ai/gemini", () => ({ getGeminiClient: () => ({}), closestGeminiAspectRatio: () => "4:3" }));
import {
  roomGetsNoStaging,
  noStagingMessage,
  roomAllowsEmptyLayout,
  roomIsLightStaging,
  wallHasDoor,
  checkNoDoorWallForBedOrSofa,
  checkRoomBrief,
  checkBedFits,
  buildRoomBriefInstruction,
} from "../src/pipeline/roomBrief";

// Every value in the app's room-type list (client batch-processor INTERIOR_ROOM_TYPES, normalised).
const APP_ROOM_TYPES = [
  "bedroom", "living_room", "dining_room", "kitchen", "kitchen_dining", "kitchen_living", "living_dining",
  "kitchen_living_dining", "study", "office", "bathroom_1", "bathroom_2", "laundry", "garage", "basement",
  "attic", "hallway", "staircase", "entryway", "closet", "pantry", "sunroom",
];

describe("every room type can be staged (owner, Nov 2026)", () => {
  it("no room type in the app's list skips staging — garages included", () => {
    for (const r of [...APP_ROOM_TYPES, "Garage", "bathroom-1", "auto", ""]) expect(roomGetsNoStaging(r)).toBe(false);
  });
  it("rooms without a full furniture plan are staged lightly", () => {
    for (const r of ["bathroom_1", "bathroom_2", "laundry", "garage", "pantry", "closet", "hallway", "staircase", "entryway"]) expect(roomIsLightStaging(r)).toBe(true);
    for (const r of ["bedroom", "living_room", "kitchen", "study", "sunroom", "basement"]) expect(roomIsLightStaging(r)).toBe(false);
  });
  it("the garage plan asks for small touches, not an empty room", () => {
    const g = buildRoomBriefInstruction("garage");
    expect(g).toMatch(/GARAGE: light staging/);
    expect(g).not.toMatch(/show it clean and empty/);
  });
  it("the no-staging message never mentions AI", () => {
    expect(noStagingMessage("garage")).not.toMatch(/\bAI\b/);
    expect(noStagingMessage("hallway")).not.toMatch(/\bAI\b/);
  });
  it("rooms that may stay empty include garages and hallways, not bedrooms", () => {
    expect(roomAllowsEmptyLayout("garage")).toBe(true);
    expect(roomAllowsEmptyLayout("hallway")).toBe(true);
    expect(roomAllowsEmptyLayout("bedroom")).toBe(false);
  });
});

describe("beds and sofas against walls with doors (owner, Nov 2026)", () => {
  const wall = (name: string, description = "", usable = true) => ({ name, description, usableForLargeFurniture: usable, partlyVisible: false });
  it("reads door walls from the planner's own wall names and descriptions", () => {
    expect(wallHasDoor(wall("the wall on the left of the photo with the entry door frame"))).toBe(true);
    expect(wallHasDoor(wall("the wall on the right with the sliding door"))).toBe(true);
    expect(wallHasDoor(wall("the wall with the built-in wardrobe", "sliding wardrobe doors"))).toBe(true);
    expect(wallHasDoor(wall("the plain wall on the left with no doors"))).toBe(false);
    expect(wallHasDoor(wall("the wall straight ahead opposite the entry door", "plain painted wall"))).toBe(false);
    expect(wallHasDoor(wall("the wall straight ahead with the window"))).toBe(false);
  });
  it("rejects a bed planned on a door wall (Harcourts Bedroom 12)", () => {
    const brief: any = {
      walls: [wall("the wall on the left of the photo with the entry door frame"), wall("the plain wall straight ahead")],
      layout: [{ item: "Single bed (0.9 m wide)", placement: "with its headboard against the wall on the left of the photo with the entry door frame, pushed away from the door" }],
      bedSpace: { bed: "single", bedsideTables: 0, wallMetres: 2, depthMetres: 3 },
    };
    expect(checkNoDoorWallForBedOrSofa(brief)).toHaveLength(1);
    expect(checkRoomBrief(brief, "bedroom").join(" ")).toMatch(/Use a wall with no door first/);
  });
  it("accepts a bed on a plain wall", () => {
    const brief: any = {
      walls: [wall("the wall on the left of the photo with the entry door frame"), wall("the plain wall straight ahead")],
      layout: [{ item: "Queen bed (1.5 m wide)", placement: "headboard against the plain wall straight ahead, centred" }],
    };
    expect(checkNoDoorWallForBedOrSofa(brief)).toHaveLength(0);
  });
  it("rejects a sofa or lounge suite on a door wall, in every living-room combination", () => {
    const brief: any = {
      walls: [wall("the wall on the left with the hallway doorway"), wall("the plain wall straight ahead")],
      layout: [
        { item: "3-seat sofa (2.1 m long)", placement: "back against the wall on the left with the hallway doorway, at the far end" },
        { item: "Lounge suite", placement: "back against the plain wall straight ahead" },
      ],
    };
    expect(checkNoDoorWallForBedOrSofa(brief)).toHaveLength(1);
    for (const r of ["living_room", "living_dining", "kitchen_living", "kitchen_living_dining"]) {
      expect(checkRoomBrief(brief, r).join(" ")).toMatch(/sofa is planned against/);
    }
  });
  it("a free-standing sofa isn't against a wall", () => {
    const brief: any = {
      walls: [wall("the wall on the left with the hallway doorway")],
      layout: [{ item: "2-seat sofa", placement: "free-standing between the living and dining areas, near the wall on the left with the hallway doorway but clear of its path" }],
    };
    expect(checkNoDoorWallForBedOrSofa(brief)).toHaveLength(0);
  });
  it("a bed may use a long plain stretch of a door wall when no door-free wall exists (Harcourts Bedroom 08)", () => {
    const brief: any = {
      walls: [wall("the plain wall on the left with the power outlet", "long plain wall with the entry door at its far end"), wall("the wall on the right with the sliding wardrobe doors")],
      layout: [{ item: "Double bed (1.4 m wide)", placement: "headboard against the plain wall on the left with the power outlet, pushed to the near end away from the entry door" }],
    };
    expect(checkNoDoorWallForBedOrSofa(brief)).toHaveLength(0);
  });
  it("never a wardrobe wall or a balcony/sliding-door wall, even as the last resort", () => {
    const wardrobe: any = {
      walls: [wall("the wall on the right with the sliding wardrobe doors"), wall("the wall on the left with the entry door")],
      layout: [{ item: "Double bed", placement: "headboard against the wall on the right with the sliding wardrobe doors" }],
    };
    expect(checkNoDoorWallForBedOrSofa(wardrobe)).toHaveLength(1);
    const balcony: any = {
      walls: [wall("the far wall with the sliding balcony door"), wall("the wall on the right with the entry door")],
      layout: [{ item: "Single bed", placement: "headboard against the far wall with the sliding balcony door, beside the glass" }],
    };
    expect(checkNoDoorWallForBedOrSofa(balcony)).toHaveLength(1);
  });
  it("a bedroom always needs a bed", () => {
    const brief: any = {
      walls: [wall("the wall on the left with the entry door"), wall("the wall on the right with the built-in wardrobe", "sliding wardrobe doors")],
      layout: [{ item: "Rug", placement: "on the open floor in the middle of the room" }],
    };
    expect(checkRoomBrief(brief, "bedroom").join(" ")).toMatch(/needs a bed/);
  });
  it("a single bed fits a 2.6 m deep room (Harcourts Bedroom 09) and narrow-room advice never points at a door wall", () => {
    expect(checkBedFits({ bedSpace: { bed: "single", bedsideTables: 1, wallMetres: 3.2, depthMetres: 2.6 } } as any)).toHaveLength(0);
    const tooDeep = checkBedFits({ bedSpace: { bed: "double", bedsideTables: 1, wallMetres: 3.2, depthMetres: 2.6 } } as any).join(" ");
    expect(tooDeep).toMatch(/never onto a wall with a door, sliding door or balcony door/);
  });
  it("the planner instructions no longer allow the door-wall stretch", () => {
    const bed = buildRoomBriefInstruction("bedroom");
    expect(bed).toMatch(/\(3\) only if neither exists, a long plain stretch of a wall that has a door/);
    expect(bed).toMatch(/A wall of wardrobe doors is never a bed wall/);
    expect(bed).toMatch(/Never turn it onto an end wall that has a door/);
    const living = buildRoomBriefInstruction("living_dining");
    expect(living).toMatch(/NEVER put a sofa, couch or lounge suite against a wall that has a door/);
  });
});

import { makeCompactBedroomPlan, isCompactBedroom, buildStage2PromptFromRoomBrief } from "../src/pipeline/roomBrief";
// Nov 2026, job_d3a47050: a small bedroom planned with a queen bed, bedside
// table, lamp and rug; Gemini moved the walls to make room.
describe("compact bedrooms: bed, artwork and a plant only", () => {
  const wall = (name: string) => ({ name, description: "", usableForLargeFurniture: true, partlyVisible: false });
  const brief: any = {
    walls: [wall("the plain wall on the left between the entry doorway and the far corner"), wall("the wall straight ahead with the window")],
    bedSpace: { bed: "queen", bedsideTables: 1, wallMetres: 2.8, depthMetres: 2.9 },
    layout: [
      { item: "Queen bed (1.5 m wide, 2.05 m long)", placement: "against the plain wall on the left between the entry doorway and the far corner, toward the far corner" },
      { item: "Bedside table (0.5 m wide)", placement: "in the far corner to the right of the bed" },
      { item: "Table lamp", placement: "on the bedside table" },
      { item: "Area rug (2.0 m by 2.4 m)", placement: "partly under the bed" },
    ],
    relationships: ["The rug sits under the lower two-thirds of the bed."],
  };
  it("trims a small bedroom to bed, art and plant", () => {
    const { brief: out, changed } = makeCompactBedroomPlan(brief, "bedroom");
    const items = out.layout.map((l: any) => l.item).join(" | ");
    expect(items).toMatch(/Double bed/);
    expect(items).not.toMatch(/rug|Bedside|lamp/i);
    expect(items).toMatch(/art/i);
    expect(items).toMatch(/plant/i);
    expect(out.compactRoom).toEqual({ wallMetres: 2.8, depthMetres: 2.9 });
    expect(out.relationships.join(" ")).not.toMatch(/rug/i);
    expect(changed.length).toBeGreaterThan(0);
    const prompt = buildStage2PromptFromRoomBrief(out, { roomType: "bedroom" });
    expect(prompt).toMatch(/SMALL BEDROOM/);
    expect(prompt).not.toMatch(/a rug under the seating/);
  });
  it("leaves normal-sized bedrooms alone", () => {
    expect(isCompactBedroom({ ...brief, bedSpace: { bed: "queen", bedsideTables: 2, wallMetres: 3.6, depthMetres: 3.4 } }, "bedroom")).toBe(false);
    expect(isCompactBedroom(brief, "living_room")).toBe(false);
    expect(makeCompactBedroomPlan({ ...brief, bedSpace: { bed: "queen", wallMetres: 3.6, depthMetres: 3.4 } }, "bedroom").changed).toHaveLength(0);
  });
});

import { makeBedPlanConservative } from "../src/pipeline/roomBrief";
// Nov 2026, job_a498e602: "pushed to the end furthest from the door (against
// the corner or out to the edge of the photo)" let Gemini push the bed to the
// photo edge, which in that room was the doorway end.
describe("bed wording never sends the bed to the door end (fix A)", () => {
  const brief: any = {
    walls: [{ name: "the plain solid wall on the right of the photo", description: "", usableForLargeFurniture: true, partlyVisible: true }],
    layout: [
      { item: "Queen bed (1.5 m wide)", placement: "against the plain solid wall on the right of the photo, centred" },
      { item: "Bedside table", placement: "left of the bed" },
      { item: "Bedside table", placement: "right of the bed, near the door" },
    ],
    bedSpace: { bed: "queen", bedsideTables: 2, wallMetres: 3.6, depthMetres: 3.6 },
  };
  it("says which end, and that the photo edge is no excuse to go next to the door", () => {
    const out = makeBedPlanConservative(brief, "bedroom").brief;
    const bed = out.layout.find((l: any) => /bed\b/i.test(l.item) && !/bedside/i.test(l.item))!;
    expect(bed.placement).toMatch(/furthest from the door/);
    expect(bed.placement).toMatch(/never the end next to the door — not even when the end next to the door is at the edge of the photo/);
    expect(bed.placement).not.toMatch(/against the corner or out to the edge of the photo/);
  });
});

describe("small bedroom: every mention of the bed size follows the smaller bed (fix C)", () => {
  const wall = (name: string) => ({ name, description: "", usableForLargeFurniture: true, partlyVisible: false });
  it("the artwork no longer refers to a queen bed", () => {
    const brief: any = {
      walls: [wall("the plain wall on the right")],
      bedSpace: { bed: "queen", bedsideTables: 0, wallMetres: 3.2, depthMetres: 2.8 },
      layout: [
        { item: "Queen bed (1.5 m wide, 2.05 m long)", placement: "against the plain wall on the right, toward the far corner" },
        { item: "Framed artwork (1.0 m wide)", placement: "centered on the plain wall on the right directly above the headboard of the queen bed" },
      ],
      relationships: ["The queen-size bed is the focus of the room."],
    };
    const { brief: out } = makeCompactBedroomPlan(brief, "bedroom");
    const text = JSON.stringify(out.layout) + JSON.stringify(out.relationships);
    expect(text).not.toMatch(/queen/i);
    expect(out.layout[1].placement).toMatch(/headboard of the double bed/);
    expect(out.relationships[0]).toMatch(/double bed/);
  });
  it("leaves the wording alone when the bed was already a double", () => {
    const brief: any = {
      walls: [wall("the plain wall on the right")],
      bedSpace: { bed: "double", bedsideTables: 0, wallMetres: 3.2, depthMetres: 2.8 },
      layout: [
        { item: "Double bed (1.4 m wide)", placement: "against the plain wall on the right" },
        { item: "Framed artwork", placement: "above the headboard, unlike a king bed would need" },
      ],
    };
    expect(makeCompactBedroomPlan(brief, "bedroom").brief.layout[1].placement).toMatch(/king bed/);
  });
});

// Nov 2026, job_0d5b5a56: the small-bedroom rule added "art above the
// headboard" for a bed under the window; Gemini hung it over the glass.
describe("small bedroom: no artwork above a headboard under a window", () => {
  const wall = (name: string, description = "") => ({ name, description, usableForLargeFurniture: true, partlyVisible: false });
  const base = (placement: string, extra: any[] = []) => ({
    walls: [wall("the wall on the left with the large black-framed window", "exterior wall with a large window"), wall("the plain wall on the right")],
    bedSpace: { bed: "single", bedsideTables: 0, wallMetres: 3, depthMetres: 2.3 },
    layout: [{ item: "Single bed (0.9 m wide)", placement }, ...extra],
  } as any);
  it("adds no art, and the staging prompt asks for none", () => {
    const { brief: out, changed } = makeCompactBedroomPlan(base("low headboard against the wall on the left with the large black-framed window, below the sill"), "bedroom");
    expect(out.layout.some((l: any) => /art/i.test(l.item))).toBe(false);
    expect(out.layout.some((l: any) => /plant/i.test(l.item))).toBe(true);
    expect(changed.join(" ")).not.toMatch(/added artwork/);
    const prompt = buildStage2PromptFromRoomBrief(out, { roomType: "bedroom" });
    expect(prompt).toMatch(/SMALL BEDROOM — add only the bed and the plant listed above — no artwork/);
  });
  it("drops the planner's own art above that headboard", () => {
    const { brief: out } = makeCompactBedroomPlan(base("headboard below the window sill on the wall on the left with the large black-framed window", [{ item: "Framed wall art (0.8 m wide)", placement: "centred above the headboard on the wall on the left with the large black-framed window" }]), "bedroom");
    expect(out.layout.some((l: any) => /art/i.test(l.item))).toBe(false);
  });
  it("still adds art above a headboard on a plain wall", () => {
    const { brief: out } = makeCompactBedroomPlan(base("headboard against the plain wall on the right, toward the far corner"), "bedroom");
    expect(out.layout.some((l: any) => /art/i.test(l.item))).toBe(true);
    expect(buildStage2PromptFromRoomBrief(out, { roomType: "bedroom" })).toMatch(/add only the bed, the artwork above it and the plant listed above\./);
  });
});
