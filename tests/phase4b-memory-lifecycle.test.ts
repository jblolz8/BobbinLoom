import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  addMemoryEvent,
  applyMemoryEmbeddings,
  COMPRESSED_EVENT_CAP,
  createInitialPlaythrough,
  deleteMemoryEvent,
  findMemoryEventById,
  getAllMemoryEvents,
  MEMORY_ROTATION_THRESHOLD,
  MILESTONE_IMPORTANCE_FLOOR,
  repairMemoryEventTurns,
  rotateMemoryEvents,
  takeTurnSnapshot,
  updateMemoryEvent,
} from "../src/engine/engine";
import {
  computeVectorCoverage,
  normalizeEventDraftPayload,
} from "../src/client/engine/journalEvents";
import { closeChapterAction } from "../src/server/stateActions";
import {
  createPlaythroughRecord,
  getPlaythroughRecord,
  updatePlaythroughRecord,
} from "../src/server/store";
import { revertAction } from "../src/server/turnActions";
import {
  MockProvider,
  type ProviderTurn,
  type TurnProvider,
} from "../src/server/provider";
import type {
  Chapter,
  ChatMessage,
  MemoryEvent,
  Playthrough,
  TurnSnapshot,
} from "../src/schemas";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "bobbinloom-p4b-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeEvent(
  overrides: Partial<MemoryEvent> & { id: string; turn: number },
): MemoryEvent {
  return {
    playthroughId: "play_test",
    branchId: "branch_test",
    type: "story",
    summary: `Event ${overrides.id} at turn ${overrides.turn}`,
    importance: 2,
    tags: [],
    createdAt: `2026-01-01T00:00:${String(overrides.turn % 60).padStart(2, "0")}.000Z`,
    ...overrides,
  };
}

function makeChapter(
  id: string,
  start: number,
  end: number,
  memoryEventIds: string[] = [],
  messageIds: string[] = [],
): Chapter {
  return {
    id,
    name: `Chapter ${id}`,
    shortDescription: `Summary for ${id}`,
    fullSummary: `Full summary for ${id} covering turns ${start}..${end}.`,
    turnRange: { start, end },
    messageIds,
    memoryEventIds,
    createdAt: `2026-01-01T00:${String(end).padStart(2, "0")}:00.000Z`,
  };
}

class OpeningStubProvider extends MockProvider implements TurnProvider {
  override async generateTurn(): Promise<ProviderTurn> {
    return {
      turn: {
        narrative: "Chapter 2 opens in the quiet courtyard beyond the vault.",
        choices: ["Inspect the courtyard", "Check your notes"],
      },
    };
  }
}

describe("Phase 4b memory event lifecycle & invariants", () => {
  it("normalizeEventDraftPayload_and_computeVectorCoverage_edgeMatrix", () => {
    const invalidCases: Array<{
      draft: Parameters<typeof normalizeEventDraftPayload>[0];
      fallbackTurn: number;
    }> = [
      {
        draft: {
          summary: "   ",
          turn: "1",
          type: "manual",
          importance: 3,
          tags: [],
          pinned: false,
        },
        fallbackTurn: 1,
      },
      {
        draft: {
          summary: "Negative turn",
          turn: "-1",
          type: "manual",
          importance: 3,
          tags: [],
          pinned: false,
        },
        fallbackTurn: 1,
      },
      {
        draft: {
          summary: "Fractional turn",
          turn: "1.5",
          type: "manual",
          importance: 3,
          tags: [],
          pinned: false,
        },
        fallbackTurn: 1,
      },
      {
        draft: {
          summary: "Infinite turn",
          turn: "Infinity",
          type: "manual",
          importance: 3,
          tags: [],
          pinned: false,
        },
        fallbackTurn: 1,
      },
      {
        draft: {
          summary: "Empty turn with invalid fallback",
          turn: "",
          type: "manual",
          importance: 3,
          tags: [],
          pinned: false,
        },
        fallbackTurn: -1,
      },
    ];

    for (const { draft, fallbackTurn } of invalidCases) {
      const res = normalizeEventDraftPayload(draft, fallbackTurn);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.error.length).toBeGreaterThan(0);
      }
    }

    // Valid fallback turn + importance clamping
    const fallbackValid = normalizeEventDraftPayload(
      {
        summary: "  Found brass compass  ",
        turn: "   ",
        type: "discovery",
        importance: 9,
        tags: ["compass"],
        pinned: true,
      },
      4,
    );
    expect(fallbackValid).toEqual({
      ok: true,
      payload: {
        summary: "Found brass compass",
        turn: 4,
        type: "discovery",
        importance: 5,
        tags: ["compass"],
        pinned: true,
      },
    });

    // computeVectorCoverage matrix
    expect(computeVectorCoverage([], "embed-v2")).toEqual({
      total: 0,
      embedded: 0,
      outdated: 0,
      missing: 0,
      mode: "ready",
    });

    const emptyVecEvent = makeEvent({
      id: "ev_empty_vec",
      turn: 1,
      embedding: [],
      embeddingModel: "embed-v2",
    });
    expect(computeVectorCoverage([emptyVecEvent], "embed-v2")).toEqual({
      total: 1,
      embedded: 0,
      outdated: 0,
      missing: 1,
      mode: "needs-backfill",
    });

    const legacyVecEvent = makeEvent({
      id: "ev_legacy_vec",
      turn: 2,
      embedding: [1, 0],
      embeddingModel: undefined,
    });
    expect(computeVectorCoverage([legacyVecEvent], "embed-v2")).toEqual({
      total: 1,
      embedded: 0,
      outdated: 1,
      missing: 0,
      mode: "needs-backfill",
    });

    const readyEvent = makeEvent({
      id: "ev_ready_vec",
      turn: 3,
      embedding: [0.5, 0.5],
      embeddingModel: "embed-v2",
    });
    expect(
      computeVectorCoverage([readyEvent, emptyVecEvent], "   "),
    ).toEqual({
      total: 2,
      embedded: 1,
      outdated: 0,
      missing: 1,
      mode: "keyword-only",
    });

    expect(computeVectorCoverage([readyEvent], "embed-v2")).toEqual({
      total: 1,
      embedded: 1,
      outdated: 0,
      missing: 0,
      mode: "ready",
    });
  });

  it("BUG-029: normalizeEventDraftPayload clamps NaN importance to 3 and normalizes -0 turn to +0", () => {
    // Adversarial Row F: negative-zero turn, whitespace type, NaN importance, case-insensitive duplicate tags
    const rowF = normalizeEventDraftPayload(
      {
        summary: "Sealed vault",
        turn: "-0",
        type: "  ",
        importance: Number.NaN,
        tags: ["  ", "Key", "key"],
        pinned: false,
      },
      3,
    );
    expect(rowF.ok).toBe(true);
    if (rowF.ok) {
      expect(Object.is(rowF.payload.turn, 0)).toBe(true);
      expect(rowF.payload.importance).toBe(3);
      expect(rowF.payload.type).toBe("manual");
      expect(rowF.payload.tags).toEqual(["Key"]);
      expect(rowF.payload.pinned).toBe(false);
    }
  });

  it("addAndUpdateMemoryEvent_chapterOverlapClampingAndStaleModelProvenance", () => {
    let pt = createInitialPlaythrough("Overlap & Clamping");
    pt.turn = 12;
    pt.chapters = [makeChapter("ch_1", 1, 5), makeChapter("ch_2", 5, 10)];

    // Overlapping boundary turn 5 resolves to first matching chapter (ch_1)
    const boundaryRes = addMemoryEvent(pt, {
      id: "ev_boundary",
      summary: "Crossed the bridge",
      turn: 5,
    });
    pt = boundaryRes.playthrough;
    expect(boundaryRes.event.chapterId).toBe("ch_1");
    expect(pt.chapters.find((c) => c.id === "ch_1")?.memoryEventIds).toContain(
      "ev_boundary",
    );
    expect(
      pt.chapters.find((c) => c.id === "ch_2")?.memoryEventIds,
    ).not.toContain("ev_boundary");

    // Negative/float/NaN turn & importance clamping
    const negRes = addMemoryEvent(pt, {
      id: "ev_neg",
      summary: "Before turn 1",
      turn: -4.2,
      importance: 0,
    });
    pt = negRes.playthrough;
    expect(negRes.event.turn).toBe(0);
    expect(negRes.event.importance).toBe(1);
    expect(negRes.event.chapterId).toBeUndefined();

    const floatRes = addMemoryEvent(pt, {
      id: "ev_float",
      summary: "Mid chapter",
      turn: 3.9,
      importance: 99,
    });
    pt = floatRes.playthrough;
    expect(floatRes.event.turn).toBe(3);
    expect(floatRes.event.importance).toBe(5);
    expect(floatRes.event.chapterId).toBe("ch_1");

    const nanRes = addMemoryEvent(pt, {
      id: "ev_nan",
      summary: "Fallback to current turn",
      turn: Number.NaN,
      importance: Number.NaN,
    });
    pt = nanRes.playthrough;
    expect(nanRes.event.turn).toBe(12);
    expect(nanRes.event.importance).toBe(3);
    expect(nanRes.event.chapterId).toBeUndefined();

    // Seed embedded event to verify empty array & null clearing
    const seeded = addMemoryEvent(pt, {
      id: "ev_prov",
      summary: "Old embedded memory",
      turn: 11,
      embedding: [0.1, 0.2],
      embeddingModel: "old-model",
    });
    pt = seeded.playthrough;

    // Empty array clears both embedding and embeddingModel
    const clearedEmpty = updateMemoryEvent(pt, "ev_prov", {
      embedding: [],
    });
    expect(clearedEmpty).not.toBeNull();
    expect(clearedEmpty!.event.embedding).toBeUndefined();
    expect(clearedEmpty!.event.embeddingModel).toBeUndefined();
    const persistedEmpty = findMemoryEventById(
      clearedEmpty!.playthrough,
      "ev_prov",
    );
    expect(persistedEmpty?.embedding).toBeUndefined();
    expect(persistedEmpty?.embeddingModel).toBeUndefined();

    // Null clears both embedding and embeddingModel
    const clearedNull = updateMemoryEvent(pt, "ev_prov", {
      embedding: null,
    });
    expect(clearedNull).not.toBeNull();
    expect(clearedNull!.event.embedding).toBeUndefined();
    expect(clearedNull!.event.embeddingModel).toBeUndefined();
    const persistedNull = findMemoryEventById(
      clearedNull!.playthrough,
      "ev_prov",
    );
    expect(persistedNull?.embedding).toBeUndefined();
    expect(persistedNull?.embeddingModel).toBeUndefined();
  });

  it("BUG-028: updateMemoryEvent clears stale embeddingModel when replacing embedding without model", () => {
    const pt = createInitialPlaythrough("Stale Provenance Probe");
    const seeded = addMemoryEvent(pt, {
      id: "ev_prov",
      summary: "Old embedded memory",
      turn: 11,
      embedding: [0.1, 0.2],
      embeddingModel: "old-model",
    });

    const updated = updateMemoryEvent(seeded.playthrough, "ev_prov", {
      embedding: [0.9, 0.1],
    });
    expect(updated).not.toBeNull();
    expect(updated!.event.embedding).toEqual([0.9, 0.1]);
    expect(updated!.event.embeddingModel).toBeUndefined();
  });

  it("memoryEvents_manualAndTurnCuratedLifecycle_survivesRepairCompressionChapterCloseAndRevert", async () => {
    const rootDir = makeTempDir();
    const dataDir = join(rootDir, "playthroughs");
    const imagesDir = join(rootDir, "images");

    let pt = createPlaythroughRecord(dataDir, "Lifecycle Run");
    pt.messages = [];
    pt.snapshots = {};
    pt.turn = 0;

    const addTurnPair = (
      turnNum: number,
      userAt: string,
      assistantAt: string,
      opts?: { archivedChapterId?: string; appliedPatchLine?: string },
    ) => {
      const snap: TurnSnapshot = takeTurnSnapshot(pt);
      const uId = `msg_u_${turnNum}_${pt.messages.length}`;
      const aId = `msg_a_${turnNum}_${pt.messages.length}`;
      const userMsg: ChatMessage = {
        id: uId,
        role: "user",
        content: `Player action at turn ${turnNum}`,
        createdAt: userAt,
        turn: turnNum,
        ...(opts?.archivedChapterId
          ? { chapterId: opts.archivedChapterId, hidden: true }
          : {}),
      };
      const assistantMsg: ChatMessage = {
        id: aId,
        role: "assistant",
        content: `Narrative outcome at turn ${turnNum}`,
        createdAt: assistantAt,
        turn: turnNum,
        ...(opts?.archivedChapterId
          ? { chapterId: opts.archivedChapterId, hidden: true }
          : {}),
        ...(opts?.appliedPatchLine
          ? {
              patchInfo: {
                applied: [opts.appliedPatchLine],
                rejected: [],
                warnings: [],
              },
            }
          : {}),
      };
      pt.messages.push(userMsg, assistantMsg);
      pt.snapshots = { ...(pt.snapshots ?? {}), [aId]: snap };
      pt.turn = turnNum;
      return [uId, aId];
    };

    // Closed ch-1 covering turns 1..3
    const ch1MsgIds = [
      ...addTurnPair(
        1,
        "2026-01-01T00:01:00.000Z",
        "2026-01-01T00:01:05.000Z",
        { archivedChapterId: "ch-1" },
      ),
      ...addTurnPair(
        2,
        "2026-01-01T00:02:00.000Z",
        "2026-01-01T00:02:05.000Z",
        { archivedChapterId: "ch-1" },
      ),
      ...addTurnPair(
        3,
        "2026-01-01T00:03:00.000Z",
        "2026-01-01T00:03:05.000Z",
        { archivedChapterId: "ch-1" },
      ),
    ];
    pt.chapters = [makeChapter("ch-1", 1, 3, [], ch1MsgIds)];
    pt.currentChapterStartedAtTurn = 4;

    // At least 6 live non-hidden unarchived messages across turns 4 & 5
    addTurnPair(4, "2026-01-01T00:04:00.000Z", "2026-01-01T00:04:05.000Z", {
      appliedPatchLine: "memory event added: Corrupt AI event",
    });
    addTurnPair(4, "2026-01-01T00:04:10.000Z", "2026-01-01T00:04:15.000Z");
    addTurnPair(5, "2026-01-01T00:10:00.000Z", "2026-01-01T00:10:05.000Z", {
      appliedPatchLine: "memory event added: Curated AI event",
    });

    expect(pt.messages.filter((m) => !m.hidden && !m.chapterId).length).toBe(6);

    // 1. Add manual event at turn 2 & verify structural sharing
    const beforeMessages = pt.messages;
    const beforeSnapshots = pt.snapshots;
    const manualAdded = addMemoryEvent(pt, {
      id: "ev-manual",
      summary: "Manual clue discovered",
      turn: 2,
      createdAt: "2026-01-01T00:02:06.000Z",
    });
    pt = manualAdded.playthrough;
    expect(manualAdded.event.type).toBe("manual");
    expect(manualAdded.event.turnCurated).toBe(true);
    expect(manualAdded.event.chapterId).toBe("ch-1");
    expect(pt.chapters.find((c) => c.id === "ch-1")?.memoryEventIds).toContain(
      "ev-manual",
    );
    expect(pt.messages).toBe(beforeMessages);
    expect(pt.snapshots).toBe(beforeSnapshots);

    // 2. Seed uncurated AI events and curate ev-ai from turn 5 -> 2
    pt.memoryEvents = [
      ...pt.memoryEvents,
      makeEvent({
        id: "ev-ai",
        playthroughId: pt.id,
        branchId: pt.branchId,
        turn: 5,
        type: "story",
        summary: "Curated AI event",
        createdAt: "2026-01-01T00:10:07.000Z",
      }),
      makeEvent({
        id: "ev-corrupt",
        playthroughId: pt.id,
        branchId: pt.branchId,
        turn: 99,
        type: "story",
        summary: "Corrupt AI event",
        createdAt: "2026-01-01T00:04:08.000Z",
      }),
    ];

    const curated = updateMemoryEvent(pt, "ev-ai", { turn: 2 });
    expect(curated).not.toBeNull();
    pt = curated!.playthrough;
    expect(curated!.event.turn).toBe(2);
    expect(curated!.event.turnCurated).toBe(true);
    expect(curated!.event.chapterId).toBe("ch-1");
    expect(pt.chapters.find((c) => c.id === "ch-1")?.memoryEventIds).toContain(
      "ev-ai",
    );

    // 3. Persist & reload: repairMemoryEventTurns repairs ev-corrupt 99 -> 4, leaves manual & curated untouched
    updatePlaythroughRecord(dataDir, pt);
    const reloaded = getPlaythroughRecord(dataDir, pt.id);
    expect(reloaded).not.toBeNull();
    pt = reloaded!;

    const reloadedCorrupt = findMemoryEventById(pt, "ev-corrupt");
    const reloadedManual = findMemoryEventById(pt, "ev-manual");
    const reloadedAi = findMemoryEventById(pt, "ev-ai");
    expect(reloadedCorrupt?.turn).toBe(4);
    expect(reloadedManual?.turn).toBe(2);
    expect(reloadedAi?.turn).toBe(2);
    expect(reloadedAi?.turnCurated).toBe(true);
    // Second pass must be a no-op
    expect(repairMemoryEventTurns(pt)).toBe(false);

    // 4. Rotate into compressed layer, then move ev-ai from turn 2 -> 5
    pt = rotateMemoryEvents(pt, 1);
    expect(pt.memoryEvents).toEqual([]);
    expect(pt.memoryLayers?.compressed.some((e) => e.id === "ev-ai")).toBe(
      true,
    );

    const moved = updateMemoryEvent(pt, "ev-ai", { turn: 5 });
    expect(moved).not.toBeNull();
    pt = moved!.playthrough;
    expect(moved!.event.turn).toBe(5);
    expect(moved!.event.turnCurated).toBe(true);
    expect(moved!.event.chapterId).toBeUndefined();
    expect(
      pt.chapters.find((c) => c.id === "ch-1")?.memoryEventIds,
    ).not.toContain("ev-ai");
    expect(pt.chapters.find((c) => c.id === "ch-1")?.memoryEventIds).toContain(
      "ev-manual",
    );

    updatePlaythroughRecord(dataDir, pt);

    // 5. Close chapter 2 with stub provider
    const closeRes = await closeChapterAction(
      dataDir,
      pt.id,
      {
        name: "Chapter 2",
        shortDescription: "The Vault",
        fullSummary: "Turns 4 and 5 inside the vault.",
      },
      new OpeningStubProvider(),
      false,
    );
    expect(closeRes.ok).toBe(true);
    if (!closeRes.ok) return;
    pt = closeRes.state;

    expect(pt.chapters).toHaveLength(2);
    const ch2 = pt.chapters[1];
    const aiAfterClose = pt.memoryLayers?.compressed.find(
      (e) => e.id === "ev-ai",
    );
    const manualAfterClose = pt.memoryLayers?.compressed.find(
      (e) => e.id === "ev-manual",
    );
    expect(aiAfterClose?.chapterId).toBe(ch2.id);
    expect(manualAfterClose?.chapterId).toBe("ch-1");

    // 6. Revert chapter 2: ch-2 dropped, ev-ai untagged in compressed while turn=5 & turnCurated=true survive
    const revertRes = revertAction(
      dataDir,
      pt.id,
      { kind: "chapter", chapterId: ch2.id },
      imagesDir,
    );
    expect(revertRes.ok).toBe(true);
    if (!revertRes.ok) return;
    const reverted = revertRes.state;

    expect(reverted.chapters.map((c) => c.id)).toEqual(["ch-1"]);
    const aiAfterRevert = reverted.memoryLayers?.compressed.find(
      (e) => e.id === "ev-ai",
    );
    const manualAfterRevert = reverted.memoryLayers?.compressed.find(
      (e) => e.id === "ev-manual",
    );
    expect(aiAfterRevert).toBeDefined();
    expect(aiAfterRevert?.chapterId).toBeUndefined();
    expect(aiAfterRevert?.turn).toBe(5);
    expect(aiAfterRevert?.turnCurated).toBe(true);
    expect(manualAfterRevert?.chapterId).toBe("ch-1");
  });

  it("rotateMemoryEvents_capBoundariesAndTwelveEpochThreeTierSoak", () => {
    // Boundary 1: empty memoryEvents with 70 compressed events -> same reference
    const b1 = createInitialPlaythrough("Boundary 1");
    b1.memoryEvents = [];
    b1.memoryLayers = {
      recent: [],
      compressed: Array.from({ length: 70 }, (_, i) =>
        makeEvent({ id: `b1_${i}`, turn: i + 1, pinned: true }),
      ),
    };
    expect(rotateMemoryEvents(b1)).toBe(b1);

    // Boundary 2: 50 pinned (importance 1) + 10 unpinned milestones (importance 5)
    const b2 = createInitialPlaythrough("Boundary 2");
    b2.memoryEvents = [
      ...Array.from({ length: 50 }, (_, i) =>
        makeEvent({
          id: `pin_${i}`,
          turn: i + 1,
          importance: 1,
          pinned: true,
        }),
      ),
      ...Array.from({ length: 10 }, (_, i) =>
        makeEvent({
          id: `mile_${i}`,
          turn: 51 + i,
          importance: 5,
          pinned: false,
        }),
      ),
    ];
    const b2Rotated = rotateMemoryEvents(b2);
    const b2Comp = b2Rotated.memoryLayers?.compressed ?? [];
    expect(b2Rotated.memoryEvents).toEqual([]);
    expect(b2Rotated.memoryLayers?.recent).toEqual([]);
    expect(b2Comp).toHaveLength(COMPRESSED_EVENT_CAP);
    expect(b2Comp.filter((e) => e.id.startsWith("pin_"))).toHaveLength(50);
    expect(b2Comp.filter((e) => e.id.startsWith("mile_"))).toHaveLength(0);

    // Boundary 3: 49 pinned (importance 1) + 5 unpinned milestones (importance 4, turns 1..5) + 6 routine (importance 2)
    const b3 = createInitialPlaythrough("Boundary 3");
    b3.memoryEvents = [
      ...Array.from({ length: 49 }, (_, i) =>
        makeEvent({
          id: `b3_pin_${i}`,
          turn: i + 1,
          importance: 1,
          pinned: true,
        }),
      ),
      ...Array.from({ length: 5 }, (_, i) =>
        makeEvent({
          id: `b3_mile_t${i + 1}`,
          turn: i + 1,
          importance: MILESTONE_IMPORTANCE_FLOOR,
          pinned: false,
        }),
      ),
      ...Array.from({ length: 6 }, (_, i) =>
        makeEvent({
          id: `b3_rout_${i}`,
          turn: 100 + i,
          importance: 2,
          pinned: false,
        }),
      ),
    ];
    const b3Rotated = rotateMemoryEvents(b3);
    const b3Comp = b3Rotated.memoryLayers?.compressed ?? [];
    expect(b3Comp).toHaveLength(50);
    expect(b3Comp.filter((e) => e.id.startsWith("b3_pin_"))).toHaveLength(49);
    expect(b3Comp.filter((e) => e.id.startsWith("b3_rout_"))).toHaveLength(0);
    const keptB3Milestones = b3Comp.filter((e) =>
      e.id.startsWith("b3_mile_t"),
    );
    expect(keptB3Milestones).toHaveLength(1);
    expect(keptB3Milestones[0].id).toBe("b3_mile_t5");
    expect(keptB3Milestones[0].turn).toBe(5);

    // 12-epoch soak (60 events/epoch = 720 total events) across all 3 regimes
    const rng = mulberry32(42);
    let soakPt = createInitialPlaythrough("12-Epoch Soak");
    const epochPlans: Array<{
      pinned: number;
      milestones: number;
      routine: number;
    }> = [
      // Regime 1: pinned + milestones < 50
      { pinned: 10, milestones: 10, routine: 40 },
      { pinned: 10, milestones: 4, routine: 46 },
      { pinned: 10, milestones: 4, routine: 46 },
      // Regime 2: pinned + milestones > 50, pinned < 50 (pinned: 40 -> 45 -> 49)
      { pinned: 10, milestones: 15, routine: 35 },
      { pinned: 5, milestones: 15, routine: 40 },
      { pinned: 4, milestones: 15, routine: 41 },
      // Regime 3: pinned grows 49 -> 50 -> 51 -> 56 > 50, then stays > 50
      { pinned: 1, milestones: 10, routine: 49 },
      { pinned: 1, milestones: 10, routine: 49 },
      { pinned: 5, milestones: 10, routine: 45 },
      { pinned: 0, milestones: 20, routine: 40 },
      { pinned: 0, milestones: 20, routine: 40 },
      { pinned: 0, milestones: 20, routine: 40 },
    ];

    const allPinnedIds: string[] = [];
    let totalCreated = 0;

    for (let epoch = 0; epoch < epochPlans.length; epoch++) {
      const plan = epochPlans[epoch];
      const batch: MemoryEvent[] = [];

      const pushBatchItem = (kind: "pinned" | "milestone" | "routine") => {
        totalCreated += 1;
        const turn = totalCreated;
        const id = `soak_e${epoch}_${totalCreated}`;
        const isManual = rng() < 0.5;
        const importance =
          kind === "pinned"
            ? 1 + Math.floor(rng() * 2) // 1 or 2 so unpinning drops them below milestone floor
            : kind === "milestone"
              ? MILESTONE_IMPORTANCE_FLOOR + Math.floor(rng() * 2)
              : 1 + Math.floor(rng() * 3);
        const pinned = kind === "pinned";
        if (pinned) allPinnedIds.push(id);
        batch.push(
          makeEvent({
            id,
            playthroughId: soakPt.id,
            branchId: soakPt.branchId,
            turn,
            type: isManual ? "manual" : "story",
            summary: `Soak event ${id}`,
            importance,
            pinned,
            ...(isManual ? {} : { turnCurated: true }),
          }),
        );
      };

      const kinds: Array<"pinned" | "milestone" | "routine"> = [
        ...Array.from({ length: plan.pinned }, () => "pinned" as const),
        ...Array.from({ length: plan.milestones }, () => "milestone" as const),
        ...Array.from({ length: plan.routine }, () => "routine" as const),
      ];
      // Deterministic Fisher-Yates shuffle
      for (let i = kinds.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        [kinds[i], kinds[j]] = [kinds[j], kinds[i]];
      }
      for (const k of kinds) pushBatchItem(k);

      expect(batch).toHaveLength(MEMORY_ROTATION_THRESHOLD);
      soakPt = { ...soakPt, memoryEvents: batch };
      soakPt = rotateMemoryEvents(soakPt);

      const comp = soakPt.memoryLayers?.compressed ?? [];
      expect(soakPt.memoryEvents).toEqual([]);
      expect(soakPt.memoryLayers?.recent).toEqual([]);
      expect(comp).toHaveLength(
        Math.max(COMPRESSED_EVENT_CAP, allPinnedIds.length),
      );

      // 100% pin survival, zero ID duplication, chronological order
      const compIds = comp.map((e) => e.id);
      expect(new Set(compIds).size).toBe(comp.length);
      for (const pinId of allPinnedIds) {
        expect(compIds).toContain(pinId);
      }
      for (let i = 1; i < comp.length; i++) {
        expect(comp[i].turn).toBeGreaterThan(comp[i - 1].turn);
      }

      const compPinned = comp.filter((e) => e.pinned === true).length;
      const compMilestones = comp.filter(
        (e) => e.pinned !== true && e.importance >= MILESTONE_IMPORTANCE_FLOOR,
      ).length;
      const compRoutine = comp.filter(
        (e) => e.pinned !== true && e.importance < MILESTONE_IMPORTANCE_FLOOR,
      ).length;
      expect(compPinned).toBe(allPinnedIds.length);
      if (epoch <= 2) {
        // Regime 1: pinned + milestones < 50 -> routine events retained
        expect(compRoutine).toBeGreaterThan(0);
      } else if (epoch <= 5) {
        // Regime 2: pinned + milestones > 50, pinned < 50 -> milestoneBudget = 50 - pinned, routine = 0
        expect(compMilestones).toBe(COMPRESSED_EVENT_CAP - compPinned);
        expect(compRoutine).toBe(0);
      } else {
        // Regime 3: pinned >= 50 -> zero milestones, zero routine
        expect(compMilestones).toBe(0);
        expect(compRoutine).toBe(0);
      }
    }

    expect(totalCreated).toBe(720);
    expect(allPinnedIds).toHaveLength(56);
    expect(soakPt.memoryLayers?.compressed).toHaveLength(56);

    // Unpin 20 pinned events (leaving 36 pinned) and run 1 more epoch -> milestoneBudget === 14 recovery
    for (const idToUnpin of allPinnedIds.slice(0, 20)) {
      const res = updateMemoryEvent(soakPt, idToUnpin, { pinned: false });
      expect(res).not.toBeNull();
      soakPt = res!.playthrough;
    }

    const recoveryBatch: MemoryEvent[] = Array.from({ length: 60 }, (_, i) => {
      totalCreated += 1;
      const isMilestone = i < 20;
      const isManual = rng() < 0.5;
      return makeEvent({
        id: `soak_recovery_${totalCreated}`,
        playthroughId: soakPt.id,
        branchId: soakPt.branchId,
        turn: totalCreated,
        type: isManual ? "manual" : "story",
        summary: `Recovery event ${totalCreated}`,
        importance: isMilestone ? 5 : 2,
        pinned: false,
        ...(isManual ? {} : { turnCurated: true }),
      });
    });

    soakPt = { ...soakPt, memoryEvents: recoveryBatch };
    soakPt = rotateMemoryEvents(soakPt);
    const recoveredComp = soakPt.memoryLayers?.compressed ?? [];
    expect(recoveredComp).toHaveLength(50);
    expect(recoveredComp.filter((e) => e.pinned === true)).toHaveLength(36);
    expect(
      recoveredComp.filter(
        (e) => e.pinned !== true && e.importance >= MILESTONE_IMPORTANCE_FLOOR,
      ),
    ).toHaveLength(14);
    expect(
      recoveredComp.filter(
        (e) => e.pinned !== true && e.importance < MILESTONE_IMPORTANCE_FLOOR,
      ),
    ).toHaveLength(0);

    // Attach messages with conflicting patchInfo turns so repairMemoryEventTurns exercises its guard
    const sampleRotated = recoveredComp[0];
    soakPt.messages = [
      {
        id: "msg_repair_probe",
        role: "assistant",
        content: "Probe narrative",
        createdAt: sampleRotated.createdAt,
        turn: 999,
        patchInfo: {
          applied: [`memory event added: ${sampleRotated.summary}`],
          rejected: [],
          warnings: [],
        },
      },
    ];
    expect(repairMemoryEventTurns(soakPt)).toBe(false);
  });

  it("memoryEvents_200StepStructuralSharingSoak_preservesIdentityAndNoOps", () => {
    const rng = mulberry32(1337);
    let pt: Playthrough = createInitialPlaythrough("200-Step Sharing Soak");
    pt.turn = 25;

    // 400 messages + 80 snapshots
    const messages: ChatMessage[] = [];
    const snapshots: Record<string, TurnSnapshot> = {};
    const baseSnap = takeTurnSnapshot(pt);
    for (let i = 0; i < 400; i++) {
      const id = `soak_msg_${i}`;
      const role = i % 2 === 0 ? ("user" as const) : ("assistant" as const);
      messages.push({
        id,
        role,
        content: `Soak message ${i}`,
        createdAt: `2026-01-01T00:00:${String(i % 60).padStart(2, "0")}.000Z`,
        turn: Math.floor(i / 2) + 1,
      });
      if (role === "assistant" && Object.keys(snapshots).length < 80) {
        snapshots[id] = baseSnap;
      }
    }
    pt.messages = messages;
    pt.snapshots = snapshots;

    // 20 archived chapters (turns 1..20)
    const chapters: Chapter[] = Array.from({ length: 20 }, (_, i) =>
      makeChapter(`ch_${i + 1}`, i + 1, i + 1),
    );

    // 120 events across compressed (40), recent (40), memoryEvents (40)
    const compressed: MemoryEvent[] = [];
    const recent: MemoryEvent[] = [];
    const live: MemoryEvent[] = [];
    let nextSeq = 0;

    const seedBucket = (
      bucket: MemoryEvent[],
      prefix: string,
      count: number,
    ) => {
      for (let i = 0; i < count; i++) {
        nextSeq += 1;
        const turn = (nextSeq % 24) + 1;
        const ch = chapters.find(
          (c) => turn >= c.turnRange.start && turn <= c.turnRange.end,
        );
        const id = `${prefix}_${i}`;
        if (ch) ch.memoryEventIds.push(id);
        bucket.push(
          makeEvent({
            id,
            playthroughId: pt.id,
            branchId: pt.branchId,
            turn,
            summary: `Initial summary ${id}`,
            importance: (nextSeq % 5) + 1,
            ...(ch ? { chapterId: ch.id } : {}),
          }),
        );
      }
    };

    seedBucket(compressed, "comp", 40);
    seedBucket(recent, "rec", 40);
    seedBucket(live, "live", 40);

    pt.chapters = chapters;
    pt.memoryLayers = { compressed, recent };
    pt.memoryEvents = live;

    expect(pt.messages).toHaveLength(400);
    expect(Object.keys(pt.snapshots)).toHaveLength(80);
    expect(pt.chapters).toHaveLength(20);
    expect(getAllMemoryEvents(pt)).toHaveLength(120);

    // No-op identity contracts
    const missingDelete = deleteMemoryEvent(pt, "missing-id");
    expect(missingDelete.deleted).toBe(false);
    expect(missingDelete.playthrough).toBe(pt);

    expect(updateMemoryEvent(pt, "missing-id", { summary: "noop" })).toBeNull();
    expect(applyMemoryEmbeddings(pt, new Map())).toBe(pt);

    const mismatchedMap = new Map([
      [
        "comp_0",
        {
          embedding: [0.4, 0.6],
          embeddingModel: "embed-v2",
          expectedSummary: "DOES_NOT_MATCH",
        },
      ],
    ]);
    expect(applyMemoryEmbeddings(pt, mismatchedMap)).toBe(pt);

    const assertCoreInvariants = (prev: Playthrough, next: Playthrough) => {
      expect(next.messages).toBe(prev.messages);
      expect(next.snapshots).toBe(prev.snapshots);
      expect(next.characters).toBe(prev.characters);
      expect(next.characterTemplates).toBe(prev.characterTemplates);
      expect(next.itemCatalog).toBe(prev.itemCatalog);
    };

    // 200 deterministic operations across add, update, delete, applyMemoryEmbeddings
    for (let step = 0; step < 200; step++) {
      const prev = pt;
      const all = getAllMemoryEvents(prev);
      const roll = rng();

      if (roll < 0.25 || all.length <= 60) {
        // addMemoryEvent
        nextSeq += 1;
        const turn = 1 + Math.floor(rng() * 25); // 1..20 archived, 21..25 active
        const expectedChapterId = prev.chapters.find(
          (c) => turn >= c.turnRange.start && turn <= c.turnRange.end,
        )?.id;
        const res = addMemoryEvent(prev, {
          id: `soak_added_${step}_${nextSeq}`,
          summary: `Added event ${step}`,
          turn,
          importance: 1 + Math.floor(rng() * 5),
        });
        pt = res.playthrough;

        assertCoreInvariants(prev, pt);
        expect(pt.memoryLayers).toBe(prev.memoryLayers);
        if (!expectedChapterId) {
          expect(pt.chapters).toBe(prev.chapters);
        } else {
          for (let i = 0; i < prev.chapters.length; i++) {
            if (prev.chapters[i].id !== expectedChapterId) {
              expect(pt.chapters[i]).toBe(prev.chapters[i]);
            }
          }
        }
      } else if (roll < 0.6) {
        // updateMemoryEvent (alternate same-turn vs cross-chapter turn move)
        const target = all[Math.floor(rng() * all.length)];
        const inLive = prev.memoryEvents.some((e) => e.id === target.id);
        const inComp = prev.memoryLayers!.compressed.some(
          (e) => e.id === target.id,
        );
        const inRecent = prev.memoryLayers!.recent.some(
          (e) => e.id === target.id,
        );
        const crossChapter = step % 2 === 0;
        const newTurn = crossChapter
          ? 1 + Math.floor(rng() * 25)
          : target.turn;
        const newChapterId = crossChapter
          ? prev.chapters.find(
              (c) =>
                newTurn >= c.turnRange.start && newTurn <= c.turnRange.end,
            )?.id
          : target.chapterId;

        const res = updateMemoryEvent(prev, target.id, {
          summary: `Updated ${target.id} step ${step}`,
          importance: 1 + Math.floor(rng() * 5),
          ...(crossChapter ? { turn: newTurn } : {}),
        });
        expect(res).not.toBeNull();
        pt = res!.playthrough;

        assertCoreInvariants(prev, pt);
        if (!inLive) expect(pt.memoryEvents).toBe(prev.memoryEvents);
        if (!inComp && !inRecent) {
          expect(pt.memoryLayers).toBe(prev.memoryLayers);
        } else {
          if (!inComp) {
            expect(pt.memoryLayers!.compressed).toBe(
              prev.memoryLayers!.compressed,
            );
          }
          if (!inRecent) {
            expect(pt.memoryLayers!.recent).toBe(prev.memoryLayers!.recent);
          }
        }
        if (!crossChapter || newChapterId === target.chapterId) {
          expect(pt.chapters).toBe(prev.chapters);
        } else {
          for (let i = 0; i < prev.chapters.length; i++) {
            const chId = prev.chapters[i].id;
            if (chId !== target.chapterId && chId !== newChapterId) {
              expect(pt.chapters[i]).toBe(prev.chapters[i]);
            }
          }
        }
      } else if (roll < 0.8) {
        // deleteMemoryEvent
        const target = all[Math.floor(rng() * all.length)];
        const inLive = prev.memoryEvents.some((e) => e.id === target.id);
        const inComp = prev.memoryLayers!.compressed.some(
          (e) => e.id === target.id,
        );
        const inRecent = prev.memoryLayers!.recent.some(
          (e) => e.id === target.id,
        );

        const res = deleteMemoryEvent(prev, target.id);
        expect(res.deleted).toBe(true);
        pt = res.playthrough;

        assertCoreInvariants(prev, pt);
        if (!inLive) expect(pt.memoryEvents).toBe(prev.memoryEvents);
        if (!inComp && !inRecent) {
          expect(pt.memoryLayers).toBe(prev.memoryLayers);
        } else {
          if (!inComp) {
            expect(pt.memoryLayers!.compressed).toBe(
              prev.memoryLayers!.compressed,
            );
          }
          if (!inRecent) {
            expect(pt.memoryLayers!.recent).toBe(prev.memoryLayers!.recent);
          }
        }
        if (!target.chapterId) {
          expect(pt.chapters).toBe(prev.chapters);
        } else {
          for (let i = 0; i < prev.chapters.length; i++) {
            if (prev.chapters[i].id !== target.chapterId) {
              expect(pt.chapters[i]).toBe(prev.chapters[i]);
            }
          }
        }
      } else {
        // applyMemoryEmbeddings
        const t1 = all[Math.floor(rng() * all.length)];
        const t2 = all[Math.floor(rng() * all.length)];
        const updates = new Map([
          [
            t1.id,
            {
              embedding: [0.6, 0.8],
              embeddingModel: "embed-v2",
              expectedSummary: t1.summary,
            },
          ],
          [
            t2.id,
            {
              embedding: [0.8, 0.6],
              embeddingModel: "embed-v2",
              expectedSummary: "STALE_MISMATCH",
            },
          ],
        ]);
        const expectedStamped = t1.id !== t2.id ? [t1.id] : [];
        const touchedLive = expectedStamped.some((id) =>
          prev.memoryEvents.some((e) => e.id === id),
        );
        const touchedComp = expectedStamped.some((id) =>
          prev.memoryLayers!.compressed.some((e) => e.id === id),
        );
        const touchedRecent = expectedStamped.some((id) =>
          prev.memoryLayers!.recent.some((e) => e.id === id),
        );

        pt = applyMemoryEmbeddings(prev, updates);
        if (expectedStamped.length === 0) {
          expect(pt).toBe(prev);
        } else {
          assertCoreInvariants(prev, pt);
          expect(pt.chapters).toBe(prev.chapters);
          if (!touchedLive) expect(pt.memoryEvents).toBe(prev.memoryEvents);
          if (!touchedComp && !touchedRecent) {
            expect(pt.memoryLayers).toBe(prev.memoryLayers);
          } else {
            if (!touchedComp) {
              expect(pt.memoryLayers!.compressed).toBe(
                prev.memoryLayers!.compressed,
              );
            }
            if (!touchedRecent) {
              expect(pt.memoryLayers!.recent).toBe(prev.memoryLayers!.recent);
            }
          }
        }
      }
    }
  });
});
