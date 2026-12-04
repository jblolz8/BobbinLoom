import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  branchPlaythroughRecord,
  createPlaythroughRecord,
  duplicatePlaythroughRecord,
  getPlaythroughRecord,
  listPlaythroughRecords,
  listPlaythroughTimelines,
  updatePlaythroughRecord,
} from "../src/server/store";
import { ensureMessageTurns, takeTurnSnapshot } from "../src/engine/engine";
import type { ChatMessage, Playthrough } from "../src/schemas";

let tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
  tempDirs = [];
});

describe("branching playthroughs", () => {
  it("ensureMessageTurns assigns sequential turn numbers to legacy messages", () => {
    const messages: ChatMessage[] = [
      {
        id: "m0",
        role: "assistant",
        content: "Opening scene",
        createdAt: "2026-09-01T00:00:00Z",
      },
      {
        id: "m1",
        role: "user",
        content: "Look around",
        createdAt: "2026-09-01T00:01:00Z",
      },
      {
        id: "m2",
        role: "assistant",
        content: "You see a dark hall.",
        createdAt: "2026-09-01T00:01:05Z",
      },
      {
        id: "m3",
        role: "user",
        content: "Open the door",
        createdAt: "2026-09-01T00:02:00Z",
      },
      {
        id: "m4",
        role: "assistant",
        content: "The door creaks open.",
        createdAt: "2026-09-01T00:02:05Z",
      },
    ];

    ensureMessageTurns(messages);

    expect(messages[0].turn).toBe(0);
    expect(messages[1].turn).toBe(1);
    expect(messages[2].turn).toBe(1);
    expect(messages[3].turn).toBe(2);
    expect(messages[4].turn).toBe(2);
  });

  it("branches a playthrough from an intermediate message and rolls back world state", () => {
    const dir = mkdtempSync(join(tmpdir(), "bobbinloom-branch-"));
    tempDirs.push(dir);

    const original = createPlaythroughRecord(dir, "Main Quest");
    original.activeCharacters = ["char_1"];
    original.worldState = [
      { id: "ws0", name: "entered_tavern", description: "" },
    ];
    original.inventory = [{ itemId: "gold_coin", quantity: 10 }];

    // Simulate Turn 1: snapshot taken at turn 0, then user + assistant added
    const snapshotTurn0 = takeTurnSnapshot(original);
    original.turn = 1;
    original.activeCharacters = ["char_1", "char_2"];
    original.worldState.push({
      id: "ws1",
      name: "found_cellar",
      description: "",
    });
    original.inventory.push({ itemId: "rusty_key", quantity: 1 });
    original.memoryEvents.push({
      id: "ev1",
      playthroughId: original.id,
      branchId: original.branchId,
      turn: 1,
      type: "event",
      summary: "Found the rusty key in the cellar",
      importance: 3,
      tags: ["discovery"],
      createdAt: "2026-09-01T00:01:05Z",
    });

    original.messages.push(
      {
        id: "msg_u1",
        role: "user",
        content: "I go down to the cellar",
        createdAt: "2026-09-01T00:01:00Z",
        turn: 1,
      },
      {
        id: "msg_a1",
        role: "assistant",
        content: "You find a rusty key.",
        createdAt: "2026-09-01T00:01:05Z",
        turn: 1,
      },
    );
    original.snapshots = { msg_a1: snapshotTurn0 };

    // Simulate Turn 2: snapshot taken at turn 1, then user + assistant added
    const snapshotTurn1 = takeTurnSnapshot(original);
    original.turn = 2;
    original.activeCharacters = ["char_1", "char_2", "char_3"];
    original.worldState.push({
      id: "ws2",
      name: "unlocked_dungeon",
      description: "",
    });
    original.inventory.push({ itemId: "magic_sword", quantity: 1 });
    original.memoryEvents.push({
      id: "ev2",
      playthroughId: original.id,
      branchId: original.branchId,
      turn: 2,
      type: "event",
      summary: "Claimed the magic sword in the dungeon",
      importance: 5,
      tags: ["loot"],
      createdAt: "2026-09-01T00:02:05Z",
    });

    original.messages.push(
      {
        id: "msg_u2",
        role: "user",
        content: "I unlock the heavy iron door",
        createdAt: "2026-09-01T00:02:00Z",
        turn: 2,
      },
      {
        id: "msg_a2",
        role: "assistant",
        content: "The door swings wide to reveal a magic sword!",
        createdAt: "2026-09-01T00:02:05Z",
        turn: 2,
      },
    );
    original.snapshots.msg_a2 = snapshotTurn1;

    updatePlaythroughRecord(dir, original);

    // Now branch off right after msg_a1 (Turn 1 assistant message)
    const branch = branchPlaythroughRecord(
      dir,
      original.id,
      "msg_a1",
      "Alternative Cellar Choice",
    );

    expect(branch).not.toBeNull();
    expect(branch?.id).not.toBe(original.id);
    expect(branch?.branchId).not.toBe(original.branchId);
    expect(branch?.parentBranchId).toBe(original.branchId);
    expect(branch?.name).toBe("Alternative Cellar Choice");
    expect(branch?.createdFromTurn).toBe(1);

    // Messages should be truncated after msg_a1
    expect(branch?.messages.map((m) => m.id)).toEqual(["msg_u1", "msg_a1"]);

    // World state should be rolled back to Turn 1 (before Turn 2 ran)
    expect(branch?.turn).toBe(1);
    expect(branch?.activeCharacters).toEqual(["char_1", "char_2"]);
    expect(
      branch?.worldState.find((w) => w.name === "found_cellar"),
    ).toBeDefined();
    expect(
      branch?.worldState.find((w) => w.name === "unlocked_dungeon"),
    ).toBeUndefined();
    expect(branch?.inventory.some((i) => i.itemId === "rusty_key")).toBe(true);
    expect(branch?.inventory.some((i) => i.itemId === "magic_sword")).toBe(
      false,
    );

    // Memory events should only contain turn 1 events, re-keyed to the new branch
    expect(branch?.memoryEvents.length).toBe(1);
    expect(branch?.memoryEvents[0].summary).toBe(
      "Found the rusty key in the cellar",
    );
    expect(branch?.memoryEvents[0].playthroughId).toBe(branch?.id);
    expect(branch?.memoryEvents[0].branchId).toBe(branch?.branchId);

    // Snapshots: only retained for messages that still exist
    expect(branch?.snapshots).toHaveProperty("msg_a1");
    expect(branch?.snapshots).not.toHaveProperty("msg_a2");

    expect(branch?.rootPlaythroughId).toBe(original.id);
    expect(branch?.isTimelineBranch).toBe(true);

    // Verify original playthrough is completely untouched on disk
    const reloadedOriginal = getPlaythroughRecord(dir, original.id);
    expect(reloadedOriginal?.turn).toBe(2);
    expect(reloadedOriginal?.activeCharacters).toEqual([
      "char_1",
      "char_2",
      "char_3",
    ]);
    expect(reloadedOriginal?.messages.length).toBe(4);
    expect(
      reloadedOriginal?.worldState.find((w) => w.name === "unlocked_dungeon"),
    ).toBeDefined();
  });

  it("creates timeline branches linked to the root family while duplicate creates standalone copies", () => {
    const dir = mkdtempSync(join(tmpdir(), "bobbinloom-branch-"));
    tempDirs.push(dir);

    const original = createPlaythroughRecord(dir, "Epic Story");
    original.messages.push({
      id: "m1",
      role: "assistant",
      content: "Hello",
      createdAt: "2026-09-01T00:00:00Z",
      turn: 0,
    });
    updatePlaythroughRecord(dir, original);

    // 1. Timeline branch
    const branch = branchPlaythroughRecord(
      dir,
      original.id,
      "m1",
      "Secret Path",
    );
    expect(branch?.rootPlaythroughId).toBe(original.id);
    expect(branch?.isTimelineBranch).toBe(true);

    // 2. Duplicate creates an unlinked standalone copy
    const standaloneCopy = duplicatePlaythroughRecord(dir, original.id);
    expect(standaloneCopy?.rootPlaythroughId).toBeUndefined();
    expect(standaloneCopy?.isTimelineBranch).toBeUndefined();

    // 3. Default list hides timeline branches, shows root and standalone copies
    const defaultList = listPlaythroughRecords(dir);
    const listedIds = defaultList.playthroughs.map((p) => p.id);
    expect(listedIds).toContain(original.id);
    expect(listedIds).toContain(standaloneCopy?.id);
    expect(listedIds).not.toContain(branch?.id);

    // 4. Including branches shows everything
    const fullList = listPlaythroughRecords(dir, {
      includeTimelineBranches: true,
    });
    expect(fullList.playthroughs.map((p) => p.id)).toContain(branch?.id);

    // 5. listPlaythroughTimelines returns the branch family only
    const timelinesFromRoot = listPlaythroughTimelines(dir, original.id);
    expect(timelinesFromRoot.map((p) => p.id)).toEqual(
      expect.arrayContaining([original.id, branch!.id]),
    );
    expect(timelinesFromRoot.map((p) => p.id)).not.toContain(standaloneCopy!.id);

    const timelinesFromBranch = listPlaythroughTimelines(dir, branch!.id);
    expect(timelinesFromBranch.map((p) => p.id)).toEqual(
      expect.arrayContaining([original.id, branch!.id]),
    );
  });

  it("un-archives surviving messages when branching mid-chapter or at the end of a closed chapter (BUG-017)", () => {
    const dir = mkdtempSync(join(tmpdir(), "bobbinloom-branch-archive-"));
    tempDirs.push(dir);

    const original = createPlaythroughRecord(dir, "Chronicle");
    original.turn = 3;
    original.currentChapterStartedAtTurn = 3;
    original.chapters = [
      {
        id: "ch_1",
        name: "Chapter One",
        shortDescription: "The start",
        fullSummary: "Things began.",
        turnRange: { start: 1, end: 2 },
        messageIds: ["m1", "m2", "m3", "m4"],
        memoryEventIds: ["mem_1"],
        createdAt: "2026-09-01T00:05:00Z",
      },
    ];
    original.memoryEvents = [
      {
        id: "mem_1",
        playthroughId: original.id,
        branchId: original.branchId,
        type: "milestone",
        summary: "Entered the gates",
        importance: 4,
        tags: ["Gate"],
        turn: 1,
        chapterId: "ch_1",
        createdAt: "2026-09-01T00:01:00Z",
      },
    ];
    const snapBeforeTurn2 = takeTurnSnapshot({
      ...original,
      turn: 1,
      chapters: [],
      currentChapterStartedAtTurn: 1,
    });
    const snapBeforeTurn3 = takeTurnSnapshot({
      ...original,
      turn: 2,
      currentChapterStartedAtTurn: 3,
    });
    original.messages = [
      {
        id: "m1",
        role: "user",
        content: "Turn 1 in",
        createdAt: "2026-09-01T00:01:00Z",
        turn: 1,
        chapterId: "ch_1",
        hidden: true,
      },
      {
        id: "m2",
        role: "assistant",
        content: "Turn 1 out",
        createdAt: "2026-09-01T00:01:10Z",
        turn: 1,
        chapterId: "ch_1",
        hidden: true,
      },
      {
        id: "m3",
        role: "user",
        content: "Turn 2 in",
        createdAt: "2026-09-01T00:02:00Z",
        turn: 2,
        chapterId: "ch_1",
        hidden: true,
      },
      {
        id: "m4",
        role: "assistant",
        content: "Turn 2 out",
        createdAt: "2026-09-01T00:02:10Z",
        turn: 2,
        chapterId: "ch_1",
        hidden: true,
      },
      {
        id: "m5",
        role: "user",
        content: "Chapter opening instruction",
        createdAt: "2026-09-01T00:03:00Z",
        turn: 3,
        hidden: true,
      },
      {
        id: "m6",
        role: "assistant",
        content: "Chapter two opens",
        createdAt: "2026-09-01T00:03:10Z",
        turn: 3,
        chapterOpening: true,
      },
    ];
    original.snapshots = {
      m4: snapBeforeTurn2,
      m6: snapBeforeTurn3,
    };
    updatePlaythroughRecord(dir, original);

    // Mid-chapter branch (at m2): ch_1 is dropped and m1/m2 become visible live messages.
    const midBranch = branchPlaythroughRecord(dir, original.id, "m2", "Mid Ch1");
    expect(midBranch).not.toBeNull();
    expect(midBranch!.chapters).toHaveLength(0);
    expect(midBranch!.messages.map((m) => m.id)).toEqual(["m1", "m2"]);
    expect(midBranch!.messages.every((m) => !m.hidden && !m.chapterId)).toBe(
      true,
    );
    expect(midBranch!.memoryEvents[0]?.chapterId).toBeUndefined();

    // End-of-closed-chapter branch (at m4): snapshot still holds ch_1, so trailing chapter
    // is un-archived and the branch resumes live instead of opening empty.
    const endBranch = branchPlaythroughRecord(dir, original.id, "m4", "End Ch1");
    expect(endBranch).not.toBeNull();
    expect(endBranch!.chapters).toHaveLength(0);
    expect(endBranch!.messages.map((m) => m.id)).toEqual([
      "m1",
      "m2",
      "m3",
      "m4",
    ]);
    expect(endBranch!.messages.every((m) => !m.hidden && !m.chapterId)).toBe(
      true,
    );
    expect(endBranch!.memoryEvents[0]?.chapterId).toBeUndefined();
  });

  it("returns null when attempting to branch an unknown playthrough or message", () => {
    const dir = mkdtempSync(join(tmpdir(), "bobbinloom-branch-"));
    tempDirs.push(dir);

    const created = createPlaythroughRecord(dir, "Single Run");
    expect(branchPlaythroughRecord(dir, "non_existent_id", "msg_1")).toBeNull();
    expect(
      branchPlaythroughRecord(dir, created.id, "non_existent_msg"),
    ).toBeNull();
  });

  it("falls back to the nearest earlier snapshot when the exact branch checkpoint is missing", () => {
    const dir = mkdtempSync(join(tmpdir(), "bobbinloom-branch-"));
    tempDirs.push(dir);

    const original = createPlaythroughRecord(dir, "Walkback");
    original.activeCharacters = ["c1"];
    original.worldState = [{ id: "f0", name: "f0", description: "" }];
    original.snapshots = {};

    // Turn 1
    const s0 = takeTurnSnapshot(original); // turn 0
    original.turn = 1;
    original.worldState.push({ id: "f1", name: "f1", description: "" });
    original.activeCharacters = ["c1", "c2"];
    original.messages.push(
      {
        id: "u1",
        role: "user",
        content: "one",
        createdAt: "2026-01-01T00:00:00Z",
        turn: 1,
      },
      {
        id: "a1",
        role: "assistant",
        content: "A1",
        createdAt: "2026-01-01T00:00:01Z",
        turn: 1,
      },
    );
    original.snapshots.a1 = s0;

    // Turn 2
    const s1 = takeTurnSnapshot(original); // turn 1
    original.turn = 2;
    original.worldState.push({ id: "f2", name: "f2", description: "" });
    original.activeCharacters = ["c1", "c2", "c3"];
    original.messages.push(
      {
        id: "u2",
        role: "user",
        content: "two",
        createdAt: "2026-01-01T00:00:02Z",
        turn: 2,
      },
      {
        id: "a2",
        role: "assistant",
        content: "A2",
        createdAt: "2026-01-01T00:00:03Z",
        turn: 2,
      },
    );
    original.snapshots.a2 = s1;

    // Turn 3
    const s2 = takeTurnSnapshot(original); // turn 2
    original.turn = 3;
    original.worldState.push({ id: "f3", name: "f3", description: "" });
    original.messages.push(
      {
        id: "u3",
        role: "user",
        content: "three",
        createdAt: "2026-01-01T00:00:04Z",
        turn: 3,
      },
      {
        id: "a3",
        role: "assistant",
        content: "A3",
        createdAt: "2026-01-01T00:00:05Z",
        turn: 3,
      },
    );
    original.snapshots.a3 = s2;

    updatePlaythroughRecord(dir, original);

    // Simulate a lost checkpoint: the turn-2 assistant's snapshot is the exact
    // one branchPlaythroughRecord would restore when branching at the turn-1
    // assistant. Delete it (as a prior truncate/retry would).
    const saved = getPlaythroughRecord(dir, original.id)!;
    saved.snapshots = saved.snapshots ?? {};
    delete saved.snapshots.a2;
    updatePlaythroughRecord(dir, saved);

    const branch = branchPlaythroughRecord(dir, original.id, "a1", "walkback");
    expect(branch).not.toBeNull();
    if (!branch) return;

    // Must NOT keep the latest world state (flags f0..f3). It reverts to the
    // nearest snapshot at-or-before the branch point: a1's own snapshot (turn 0).
    expect(branch.turn).toBe(0);
    expect(branch.worldState.length).toBe(1);
    expect(branch.worldState[0].name).toBe("f0");
    expect(branch.activeCharacters).toEqual(["c1"]);
  });

  it("restores memoryLayers from the branch-point snapshot and re-keys them to the new branch", () => {
    const dir = mkdtempSync(join(tmpdir(), "bobbinloom-branch-"));
    tempDirs.push(dir);

    const original = createPlaythroughRecord(dir, "Layers");
    const branchId = original.branchId;
    original.snapshots = {};

    // Turn 1: snapshot captures empty layers, then a recent event is added.
    const s0 = takeTurnSnapshot(original);
    original.turn = 1;
    original.messages.push(
      {
        id: "u1",
        role: "user",
        content: "one",
        createdAt: "2026-01-01T00:00:00Z",
        turn: 1,
      },
      {
        id: "a1",
        role: "assistant",
        content: "A1",
        createdAt: "2026-01-01T00:00:01Z",
        turn: 1,
      },
    );
    original.snapshots.a1 = s0;
    original.memoryLayers = {
      recent: [
        {
          id: "r1",
          playthroughId: original.id,
          branchId,
          turn: 1,
          type: "event",
          summary: "recent",
          importance: 1,
          tags: [],
          createdAt: "2026-01-01T00:00:01Z",
        },
      ],
      compressed: [],
    };

    // Turn 2: snapshot captures recent:[r1]; after the turn the recent layer is
    // compacted into compressed, simulating auto-compression.
    const s1 = takeTurnSnapshot(original);
    original.turn = 2;
    original.messages.push(
      {
        id: "u2",
        role: "user",
        content: "two",
        createdAt: "2026-01-01T00:00:02Z",
        turn: 2,
      },
      {
        id: "a2",
        role: "assistant",
        content: "A2",
        createdAt: "2026-01-01T00:00:03Z",
        turn: 2,
      },
    );
    original.snapshots.a2 = s1;
    original.memoryLayers = {
      recent: [],
      compressed: [
        {
          id: "c2",
          playthroughId: original.id,
          branchId,
          turn: 2,
          type: "event",
          summary: "compacted",
          importance: 1,
          tags: [],
          createdAt: "2026-01-01T00:00:03Z",
        },
      ],
    };
    updatePlaythroughRecord(dir, original);

    const branch = branchPlaythroughRecord(dir, original.id, "a1", "layers");
    expect(branch).not.toBeNull();
    if (!branch) return;

    // Branch restores from a2's snapshot (captured at turn 1), which held recent:[r1].
    expect(branch.memoryLayers?.recent.some((e) => e.id === "r1")).toBe(true);
    // The turn-2 compressed event must NOT leak into the branch.
    expect(branch.memoryLayers?.compressed.some((e) => e.id === "c2")).toBe(
      false,
    );
    // Restored layer events are re-keyed to the new branch/playthrough.
    const restored = branch.memoryLayers?.recent.find((e) => e.id === "r1");
    expect(restored?.branchId).toBe(branch.branchId);
    expect(restored?.playthroughId).toBe(branch.id);
  });

  it("duplicatePlaythroughRecord assigns a fresh branchId and clears timeline lineage fields", () => {
    const dir = mkdtempSync(join(tmpdir(), "bobbinloom-branch-"));
    tempDirs.push(dir);

    const root = createPlaythroughRecord(dir, "Original Story");
    root.messages.push({
      id: "m1",
      role: "assistant",
      content: "Scene 1",
      createdAt: "2026-01-01T00:00:00Z",
      turn: 1,
    });
    updatePlaythroughRecord(dir, root);

    const branch = branchPlaythroughRecord(dir, root.id, "m1", "Child Branch")!;
    const dup = duplicatePlaythroughRecord(dir, branch.id)!;

    expect(dup).not.toBeNull();
    expect(dup.id).not.toBe(branch.id);
    expect(dup.branchId).not.toBe(branch.branchId);
    expect(dup.branchId).not.toBe(root.branchId);
    expect(dup.parentBranchId).toBeUndefined();
    expect(dup.rootPlaythroughId).toBeUndefined();
    expect(Boolean(dup.isTimelineBranch)).toBe(false);
    expect(dup.createdFromTurn).toBeUndefined();
  });
});
