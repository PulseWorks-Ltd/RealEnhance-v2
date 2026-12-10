import { loadReusablePlan, retryNoteAsksForLayoutChange } from "../src/pipeline/roomBriefReuse";

const savedBrief = {
  roomSummary: "Open-plan kitchen and living room",
  camera: "The camera stands in the kitchen",
  landmarks: [],
  walls: [{ name: "heat pump wall", description: "wall with the heat pump", usableForLargeFurniture: true, partlyVisible: false }],
  zones: [],
  kitchenVisible: true,
  layout: [{ item: "TV unit", placement: "under the heat pump on the heat pump wall" }],
  relationships: [],
  avoid: [],
  keepUntouched: [],
};

function reader(files: Record<string, string>) {
  const asked: string[] = [];
  return { asked, read: async (name: string) => { asked.push(name); return files[name] ?? null; } };
}

const base = { roomType: "kitchen_living", stagingStyle: "standard_listing", parentRoomType: "kitchen_living", parentStagingStyle: "standard_listing" };

describe("manual retry keeps the original furniture plan", () => {
  test("lighting-only notes keep the plan", () => {
    for (const note of [
      "Brighten interior with natural warm white light.", // job_46eb8a63
      "", "Make it brighter", "more light please", "less yellow, cooler tones", "Warmer lighting", "the sky outside looks fake",
    ]) expect(retryNoteAsksForLayoutChange(note)).toBe(false);
  });

  test("notes about furniture or layout make a new plan", () => {
    for (const note of [
      "Move the TV unit under the heat pump", "Remove the rug", "add a dining table", "the sofa blocks the door",
      "Put the bed on the other wall", "smaller couch", "Rearrange the living area", "different layout", "no TV",
    ]) expect(retryNoteAsksForLayoutChange(note)).toBe(true);
  });

  test("job_46eb8a63: lighting note, same room -> the original job's saved plan is used", async () => {
    const r = reader({ "attempt1/2_room_brief.json": JSON.stringify(savedBrief) });
    const d = await loadReusablePlan({ ...base, note: "Brighten interior with natural warm white light.", readParentFile: r.read });
    expect(d.reuse).toBe(true);
    if (d.reuse) {
      expect(d.from).toBe("attempt1/2_room_brief.json");
      expect(d.brief.layout[0].placement).toContain("heat pump");
    }
  });

  test("falls back to a later attempt's saved plan", async () => {
    const r = reader({ "attempt2/2_room_brief.json": JSON.stringify(savedBrief) });
    const d = await loadReusablePlan({ ...base, note: "", readParentFile: r.read });
    expect(d.reuse && d.from).toBe("attempt2/2_room_brief.json");
  });

  test("layout note -> new plan, without reading the saved one", async () => {
    const r = reader({ "attempt1/2_room_brief.json": JSON.stringify(savedBrief) });
    const d = await loadReusablePlan({ ...base, note: "move the TV under the heat pump", readParentFile: r.read });
    expect(d.reuse).toBe(false);
    expect(r.asked).toEqual([]);
  });

  test("room type or style changed, or unknown -> new plan", async () => {
    const r = reader({ "attempt1/2_room_brief.json": JSON.stringify(savedBrief) });
    expect((await loadReusablePlan({ ...base, roomType: "bedroom", note: "", readParentFile: r.read })).reuse).toBe(false);
    expect((await loadReusablePlan({ ...base, stagingStyle: "luxury", note: "", readParentFile: r.read })).reuse).toBe(false);
    expect((await loadReusablePlan({ ...base, parentRoomType: null, note: "", readParentFile: r.read })).reuse).toBe(false);
  });

  test("no saved plan, or a broken one -> new plan", async () => {
    expect((await loadReusablePlan({ ...base, note: "", readParentFile: reader({}).read })).reuse).toBe(false);
    const bad = reader({ "attempt1/2_room_brief.json": "{not json", "attempt2/2_room_brief.json": JSON.stringify({ layout: [] }) });
    expect((await loadReusablePlan({ ...base, note: "", readParentFile: bad.read })).reuse).toBe(false);
    const throws = async () => { throw new Error("s3 down"); };
    expect((await loadReusablePlan({ ...base, note: "", readParentFile: throws })).reuse).toBe(false);
  });
});
