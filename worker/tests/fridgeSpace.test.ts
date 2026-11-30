jest.mock("../src/ai/gemini", () => ({ getGeminiClient: () => ({}), closestGeminiAspectRatio: () => "4:3" }));
import { addFridgeToPlan, normaliseLandmarkBoxes, buildRoomBriefInstruction } from "../src/pipeline/roomBrief";

// Nov 2026: no staged kitchen ever got a fridge. job_49a8206e's planner found
// the fridge alcove, but nothing planned a fridge and the alcove was listed to
// keep "exactly as in the photo".
const brief = () => ({
  walls: [],
  layout: [{ item: "Dining table", placement: "in front of the island" }],
  keepUntouched: ["the tall white kitchen cabinetry and fridge alcove on the wall on the left", "the rangehood"],
  avoid: ["Do not place any furniture against the wall on the left with tall white kitchen cabinetry and fridge cavity.", "Do not block the sliding door."],
  fridgeSpace: { present: true, description: "recessed alcove between the pantry cupboards and the bench", box_2d: [343, 219, 592, 325] },
} as any);

describe("fridge in the kitchen's empty fridge space", () => {
  it("reads the fridge space's position like the landmarks", () => {
    const b = brief();
    normaliseLandmarkBoxes(b);
    expect(b.fridgeSpace.box).toEqual([0.219, 0.343, 0.325, 0.592]);
    expect(b.fridgeSpace.box_2d).toBeUndefined();
  });
  it("plans a fridge there and lets the keep/avoid lines allow it", () => {
    const b = brief(); normaliseLandmarkBoxes(b);
    const { brief: out, changed } = addFridgeToPlan(b, "kitchen_dining");
    expect(changed.join(" ")).toMatch(/added a fridge/);
    const fridge = out.layout.find((l: any) => /fridge/i.test(l.item))!;
    expect(fridge.placement).toMatch(/inside the empty fridge space \(recessed alcove/);
    expect(out.keepUntouched[0]).toMatch(/except that the fridge stands inside the fridge space/);
    expect(out.keepUntouched[1]).toBe("the rangehood");
    expect(out.avoid[0]).toMatch(/except the fridge/);
    expect(out.avoid[1]).toBe("Do not block the sliding door.");
    expect((out as any).fridgeSpace.usable).toBe(true);
  });
  it("adds no second fridge when the plan already has one", () => {
    const b = brief(); normaliseLandmarkBoxes(b);
    b.layout.push({ item: "Fridge", placement: "in the alcove" });
    expect(addFridgeToPlan(b, "kitchen").brief.layout.filter((l: any) => /fridge/i.test(l.item))).toHaveLength(1);
  });
  it("does nothing without a believable space, or outside kitchens", () => {
    const none: any = { ...brief(), fridgeSpace: { present: false, description: "" } };
    expect(addFridgeToPlan(none, "kitchen").changed).toHaveLength(0);
    const noBox = brief(); delete noBox.fridgeSpace.box_2d;
    const r = addFridgeToPlan(noBox, "kitchen");
    expect(r.brief.layout.some((l: any) => /fridge/i.test(l.item))).toBe(false);
    expect((r.brief as any).fridgeSpace.usable).toBe(false);
    const wide = brief(); wide.fridgeSpace.box_2d = [500, 100, 600, 700]; normaliseLandmarkBoxes(wide); // wide and low: a bench, not a fridge space
    expect(addFridgeToPlan(wide, "kitchen").brief.layout.some((l: any) => /fridge/i.test(l.item))).toBe(false);
    const b = brief(); normaliseLandmarkBoxes(b);
    expect(addFridgeToPlan(b, "living_room").changed).toHaveLength(0);
  });
  it("the planner is asked for the fridge space's position", () => {
    expect(buildRoomBriefInstruction("kitchen")).toMatch(/"fridgeSpace": \{ "present": boolean, "description": string, "box_2d"/);
  });
});
