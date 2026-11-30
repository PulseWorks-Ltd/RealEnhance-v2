jest.mock("../src/ai/gemini", () => ({ getGeminiClient: () => ({}), closestGeminiAspectRatio: () => "4:3" }));
import fs from "fs";
import path from "path";
import { dropStorageOnPartWalls, buildRoomBriefInstruction } from "../src/pipeline/roomBrief";

// Nov 2026, job_49a8206e: a 1.5 m sideboard planned against a wall seen only as
// a narrow strip beside the sliding doors; Gemini added a wall to make room.
describe("storage pieces only against walls the photo shows enough of", () => {
  const wall = (name: string, partlyVisible: boolean, usable = true) => ({ name, description: "", usableForLargeFurniture: usable, partlyVisible });
  it("drops the sideboard from job_49a8206e's real plan, keeps the dining set", () => {
    const brief = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/brief_49a8206e.json"), "utf8"));
    const { brief: out, changed } = dropStorageOnPartWalls(brief, "kitchen_dining");
    expect(changed).toHaveLength(1);
    expect(out.layout.map((l: any) => l.item).join(" | ")).not.toMatch(/sideboard/i);
    expect(out.layout.map((l: any) => l.item).join(" | ")).toMatch(/Dining table/);
    expect(((out as any).relationships || []).join(" ")).not.toMatch(/sideboard/i);
  });
  it("keeps a sideboard on a fully visible wall", () => {
    const brief: any = { walls: [wall("the plain wall on the left", false)], layout: [{ item: "Sideboard (1.4 m)", placement: "flat against the plain wall on the left, centred" }] };
    expect(dropStorageOnPartWalls(brief, "living_dining").changed).toHaveLength(0);
  });
  it("drops a console or bookcase on a wall marked unusable for large furniture", () => {
    const brief: any = { walls: [wall("the wall on the right with the window", false, false)], layout: [{ item: "Bookcase", placement: "against the wall on the right with the window" }] };
    expect(dropStorageOnPartWalls(brief, "living_room").changed).toHaveLength(1);
  });
  it("never touches TV units, other room types, or pieces that name no wall", () => {
    const part = wall("the wall on the right of the photo", true);
    expect(dropStorageOnPartWalls({ walls: [part], layout: [{ item: "TV unit (1.6 m console)", placement: "against the wall on the right of the photo" }] } as any, "living_room").changed).toHaveLength(0);
    expect(dropStorageOnPartWalls({ walls: [part], layout: [{ item: "Chest of drawers", placement: "against the wall on the right of the photo" }] } as any, "bedroom").changed).toHaveLength(0);
    expect(dropStorageOnPartWalls({ walls: [part], layout: [{ item: "Sideboard", placement: "behind the sofa" }] } as any, "living_room").changed).toHaveLength(0);
  });
  it("the planner is told the rule for every living and dining room type", () => {
    for (const r of ["living_room", "living_dining", "kitchen_dining", "kitchen_living", "kitchen_living_dining", "dining_room"]) {
      expect(buildRoomBriefInstruction(r)).toMatch(/STORAGE PIECES/);
    }
    expect(buildRoomBriefInstruction("bedroom")).not.toMatch(/STORAGE PIECES/);
  });
});
