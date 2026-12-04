import { describe, expect, it } from "vitest";
import { createInitialPlaythrough } from "../src/engine/engine";
import {
  getAllMemoryEvents,
  retrieveMemoriesVector,
  rotateMemoryEvents,
  MEMORY_ROTATION_THRESHOLD,
} from "../src/engine/contextBudgeting";
import { buildFleshOutStoryContext } from "../src/server/stateActions";

function withEvents(
  state: ReturnType<typeof createInitialPlaythrough>,
  count: number,
) {
  for (let i = 0; i < count; i++) {
    state.memoryEvents.push({
      id: `mem_${i}`,
      playthroughId: state.id,
      branchId: state.branchId,
      type: "event",
      summary: `event ${i}`,
      importance: 1,
      tags: [],
      turn: i,
      createdAt: "2026-01-01T00:00:00.000Z",
    });
  }
  return state;
}

describe("rotateMemoryEvents", () => {
  it("does nothing below the threshold", () => {
    const state = withEvents(createInitialPlaythrough("Rotate"), 10);
    const next = rotateMemoryEvents(state);
    expect(next.memoryEvents).toHaveLength(10);
    expect(next.memoryLayers?.compressed ?? []).toHaveLength(0);
  });

  it("returns the input unchanged below the threshold", () => {
    const state = withEvents(createInitialPlaythrough("Rotate"), 10);
    expect(rotateMemoryEvents(state)).toBe(state);
  });

  it("moves live events into the compressed layer once the threshold is crossed", () => {
    const state = withEvents(
      createInitialPlaythrough("Rotate"),
      MEMORY_ROTATION_THRESHOLD + 5,
    );
    const next = rotateMemoryEvents(state);
    expect(next.memoryEvents).toHaveLength(0);
    expect(next.memoryLayers?.compressed.length).toBeGreaterThan(0);
  });

  it("never touches messages", () => {
    const state = withEvents(
      createInitialPlaythrough("Rotate"),
      MEMORY_ROTATION_THRESHOLD + 5,
    );
    const before = state.messages.map((m) => ({ ...m }));
    const next = rotateMemoryEvents(state);
    expect(next.messages).toEqual(before);
  });

  it("caps retained compressed events", () => {
    const state = withEvents(
      createInitialPlaythrough("Rotate"),
      MEMORY_ROTATION_THRESHOLD * 4,
    );
    const next = rotateMemoryEvents(state);
    expect(next.memoryLayers!.compressed.length).toBeLessThanOrEqual(50);
  });

  it("preserves importance >= 4 milestones over routine noise while staying <= 50 (BUG-020)", () => {
    const state = createInitialPlaythrough("Milestones");
    state.memoryEvents.push(
      {
        id: "mem_milestone_early",
        playthroughId: state.id,
        branchId: state.branchId,
        type: "milestone",
        summary: "Swore the blood oath at the citadel",
        importance: 5,
        tags: ["Citadel"],
        turn: 1,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "mem_important_early",
        playthroughId: state.id,
        branchId: state.branchId,
        type: "discovery",
        summary: "Found the hidden sigil",
        importance: 4,
        tags: ["Sigil"],
        turn: 2,
        createdAt: "2026-01-01T00:01:00.000Z",
      },
    );
    for (let i = 3; i < MEMORY_ROTATION_THRESHOLD + 10; i++) {
      state.memoryEvents.push({
        id: `mem_routine_${i}`,
        playthroughId: state.id,
        branchId: state.branchId,
        type: "action",
        summary: `Routine step ${i}`,
        importance: 1,
        tags: [],
        turn: i,
        createdAt: "2026-01-01T00:02:00.000Z",
      });
    }

    const next = rotateMemoryEvents(state);
    expect(next.memoryEvents).toHaveLength(0);
    expect(next.memoryLayers!.compressed).toHaveLength(50);
    const ids = next.memoryLayers!.compressed.map((e) => e.id);
    expect(ids[0]).toBe("mem_milestone_early");
    expect(ids[1]).toBe("mem_important_early");
    expect(ids[ids.length - 1]).toBe(
      `mem_routine_${MEMORY_ROTATION_THRESHOLD + 9}`,
    );

    // Downstream timeline consumers still see rotated compressed events
    const context = buildFleshOutStoryContext(
      next,
      {
        id: "char_1",
        playthroughId: next.id,
        branchId: next.branchId,
        name: "Kael",
        description: "Scout",
        storyRole: "Ally",
        mood: "calm",
        towardPlayer: "friendly",
        conditions: [],
        flags: [],
      },
      16384,
      { scope: "timeline" },
    );
    expect(context).toContain("Swore the blood oath at the citadel");
  });

  it("deduplicates layers in getAllMemoryEvents with live memoryEvents winning", () => {
    const state = createInitialPlaythrough("Dedup");
    state.memoryLayers = {
      recent: [],
      compressed: [
        {
          id: "mem_dup",
          playthroughId: state.id,
          branchId: state.branchId,
          type: "action",
          summary: "Old compressed text",
          importance: 2,
          tags: [],
          turn: 1,
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    };
    state.memoryEvents = [
      {
        id: "mem_dup",
        playthroughId: state.id,
        branchId: state.branchId,
        type: "action",
        summary: "Live updated text",
        importance: 4,
        tags: [],
        turn: 1,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ];
    const all = getAllMemoryEvents(state);
    expect(all).toHaveLength(1);
    expect(all[0].summary).toBe("Live updated text");
  });

  it("matches capitalized world-state tags case-insensitively in keyword retrieval (BUG-021)", () => {
    const state = createInitialPlaythrough("WorldStateTag");
    state.worldState = [
      {
        id: "ws_rain",
        name: "Heavy Storm",
        description: "Lightning splits the sky",
      },
    ];
    state.memoryEvents = [
      {
        id: "mem_plain",
        playthroughId: state.id,
        branchId: state.branchId,
        type: "action",
        summary: "Walked down the road",
        importance: 2,
        tags: [],
        turn: 1,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "mem_storm",
        playthroughId: state.id,
        branchId: state.branchId,
        type: "action",
        summary: "Sheltered under the ruined arch",
        importance: 2,
        tags: ["Heavy Storm"],
        turn: 1,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ];
    const retrieved = retrieveMemoriesVector(state, []);
    const lines = retrieved.split("\n").slice(1);
    expect(lines[0]).toContain("Sheltered under the ruined arch");
  });

  it("honours an explicit threshold override", () => {
    const state = withEvents(createInitialPlaythrough("Rotate"), 3);
    const next = rotateMemoryEvents(state, 3);
    expect(next.memoryEvents).toHaveLength(0);
    expect(next.memoryLayers?.compressed).toHaveLength(3);
  });
});
