import { windowAreas } from "../src/validators/stage1AOutlookContentGuard";

describe("outlook content guard — whole windows from survey panes", () => {
  it("joins the panes of one door (side by side and stacked) into one window", () => {
    // kd: three upper door panes plus a lower pane, and a separate kitchen window.
    const w = windowAreas([
      [0.615, 0.335, 0.701, 0.509], [0.685, 0.33, 0.802, 0.526], [0.789, 0.303, 0.942, 0.547],
      [0.62, 0.52, 0.70, 0.67],
      [0.32, 0.336, 0.38, 0.454], [0.383, 0.344, 0.437, 0.452],
    ]);
    expect(w).toHaveLength(2);
    const door = w.find((b) => b[0] > 0.5)!;
    expect(door[0]).toBeLessThan(0.615); expect(door[2]).toBeGreaterThan(0.942);
    expect(door[1]).toBeLessThan(0.303); expect(door[3]).toBeGreaterThan(0.67);
  });

  it("keeps windows far apart separate", () => {
    expect(windowAreas([[0.05, 0.3, 0.2, 0.5], [0.6, 0.3, 0.75, 0.5]])).toHaveLength(2);
  });
});
