import { describe, expect, it } from "vitest";
import {
  type ApplyHeadSwipeResult,
  applyHeadSwipe,
  COMPRESSED_EVENT_CAP,
  captureRetroactiveSwipeCandidate,
  commitHeadSwipeState,
  createInitialPlaythrough,
  MEMORY_ROTATION_THRESHOLD,
  MILESTONE_IMPORTANCE_FLOOR,
  remapPlaythroughIdentity,
  remapPlaythroughImageRefs,
  removeImageFromHeadSwipeCandidates,
  takeTurnSnapshot,
} from "../src/engine/engine";
import {
  type CharacterInstance,
  type CharacterTemplate,
  type ChatMessage,
  type EntryTimingState,
  type Item,
  type MemoryEvent,
  type Playthrough,
  PlaythroughSchema,
  type SwipeCandidate,
  type WorldStateEntry,
} from "../src/schemas";
import { collectPlaythroughImageRefs } from "../src/server/store";

const BASE_ISO = "2026-01-01T00:00:00.000Z";

function mulberry32(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

function makeEmbedding(rng: () => number, dim: number): number[] {
  return Array.from({ length: dim }, () => {
    const raw = (rng() * 2 - 1) * 10000;
    return Math.round(raw) / 10000;
  });
}

function makeShaImage(index: number, ext: "png" | "webp" = "png"): string {
  return `${index.toString(16).padStart(64, "0")}.${ext}`;
}

function makeTiming(
  lastActivatedAt: number,
  stickyCount: number,
): EntryTimingState {
  return {
    lastActivatedAt,
    stickyCount,
    delayRemaining: 0,
    cooldownRemaining: 0,
  };
}

function expectSwipeOk(res: ApplyHeadSwipeResult): {
  state: Playthrough;
  choices?: string[];
} {
  expect(res.ok).toBe(true);
  if (!res.ok) {
    throw new Error(
      `Expected applyHeadSwipe to succeed, got ${res.status}: ${res.error}`,
    );
  }
  return { state: res.state, choices: res.choices };
}

function stripRootUpdatedAt(pt: Playthrough): Omit<Playthrough, "updatedAt"> {
  const { updatedAt: _updatedAt, ...rest } = pt;
  return rest;
}

function makeTemplate(
  id: string,
  name: string,
  content: string,
  startingClothing: CharacterTemplate["startingClothing"] = [],
): CharacterTemplate {
  return {
    id,
    name,
    version: 1,
    content,
    summary: `${name} summary`,
    startingClothing,
  };
}

function makeCharacter(params: {
  id: string;
  templateId?: string;
  playthroughId: string;
  branchId: string;
  name: string;
  storyRole?: string;
  description?: string;
  clothing?: CharacterInstance["clothing"];
}): CharacterInstance {
  return {
    id: params.id,
    ...(params.templateId !== undefined
      ? { templateId: params.templateId }
      : {}),
    playthroughId: params.playthroughId,
    branchId: params.branchId,
    name: params.name,
    ...(params.description !== undefined
      ? { description: params.description }
      : {}),
    storyRole: params.storyRole ?? "Companion",
    mood: "neutral",
    towardPlayer: "neutral",
    memorySummary: `${params.name} remembers the journey so far.`,
    conditions: [],
    flags: [],
    clothing: params.clothing ?? [],
    createdAt: BASE_ISO,
    updatedAt: BASE_ISO,
  };
}

function makeMemoryEvent(params: {
  id: string;
  playthroughId: string;
  branchId: string;
  turn: number;
  summary: string;
  importance: number;
  pinned?: boolean;
  embedding?: number[];
  embeddingModel?: string;
  tags?: string[];
}): MemoryEvent {
  return {
    id: params.id,
    playthroughId: params.playthroughId,
    branchId: params.branchId,
    turn: params.turn,
    type: params.importance >= MILESTONE_IMPORTANCE_FLOOR ? "milestone" : "event",
    summary: params.summary,
    importance: params.importance,
    tags: params.tags ?? ["test"],
    ...(params.pinned !== undefined ? { pinned: params.pinned } : {}),
    ...(params.embedding !== undefined ? { embedding: params.embedding } : {}),
    ...(params.embeddingModel !== undefined
      ? { embeddingModel: params.embeddingModel }
      : {}),
    createdAt: BASE_ISO,
  };
}

describe("Phase 9A Head-Turn Swipes — Engine, Boundaries, Identity/Image Remap, Memory Rotation & Scale", () => {
  it("applyHeadSwipe_indexAndSnapshotPreconditions_rejectsInvalidBoundariesWith400", () => {
    const base = createInitialPlaythrough("Boundary Guard Test");
    const u1: ChatMessage = {
      id: "msg_u1",
      role: "user",
      content: "Open the gate.",
      createdAt: BASE_ISO,
      turn: 1,
    };
    const a1: ChatMessage = {
      id: "msg_a1",
      role: "assistant",
      content: "Candidate 1 opens the gate.",
      createdAt: "2026-01-01T00:00:01.000Z",
      turn: 1,
    };
    const preHeadSnapshot = takeTurnSnapshot(base);

    const cand0: SwipeCandidate = {
      message: {
        id: a1.id,
        role: "assistant",
        content: "Candidate 0 stays outside.",
        createdAt: "2026-01-01T00:00:01.000Z",
        turn: 1,
      },
      choices: ["Choice 0"],
      turn: 1,
    };
    const cand1: SwipeCandidate = {
      message: structuredClone(a1),
      choices: ["Choice 1"],
      resolvedStatePatch: {
        worldStateAdd: [{ name: "X", description: "Y" }],
      },
      deterministicIds: {
        worldStateIds: ["ws_x"],
        updatedAt: "2026-01-01T00:00:01.000Z",
      },
      turn: 1,
    };

    const pt: Playthrough = {
      ...structuredClone(base),
      turn: 1,
      worldState: [{ id: "ws_x", name: "X", description: "Y" }],
      messages: [u1, a1],
      snapshots: { [a1.id]: preHeadSnapshot },
      headSwipeState: {
        messageId: a1.id,
        activeIndex: 1,
        candidates: [cand0, cand1],
      },
    };

    const invalidIndices = [
      -1,
      2,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.MIN_SAFE_INTEGER,
    ];
    for (const invalidIndex of invalidIndices) {
      const beforeJson = JSON.stringify(pt);
      const res = applyHeadSwipe(pt, a1.id, invalidIndex);
      expect(res).toEqual({
        ok: false,
        status: 400,
        error: "Swipe index out of bounds (expected 0..1)",
      });
      expect(JSON.stringify(pt)).toBe(beforeJson);
    }

    // Idempotent same-index calls return cloned state without mutating input
    const sameOne = expectSwipeOk(applyHeadSwipe(pt, a1.id, 1));
    expect(sameOne.state).not.toBe(pt);
    expect(sameOne.state).toEqual(pt);
    expect(sameOne.choices).toEqual(["Choice 1"]);
    sameOne.state.messages[1].content = "mutated clone";
    expect(pt.messages[1].content).toBe("Candidate 1 opens the gate.");

    const ptAtZero = expectSwipeOk(applyHeadSwipe(pt, a1.id, 0)).state;
    expect(ptAtZero.headSwipeState?.activeIndex).toBe(0);
    const sameNegZero = expectSwipeOk(applyHeadSwipe(ptAtZero, a1.id, -0));
    expect(sameNegZero.state).not.toBe(ptAtZero);
    expect(sameNegZero.state).toEqual(ptAtZero);
    expect(sameNegZero.choices).toEqual(["Choice 0"]);

    // Mismatched messageId
    expect(applyHeadSwipe(pt, "msg_other", 0)).toEqual({
      ok: false,
      status: 400,
      error: "No head swipe candidates exist for this message",
    });

    // Empty messages with dangling headSwipeState
    const emptyMessagesPt: Playthrough = {
      ...structuredClone(pt),
      messages: [],
    };
    expect(applyHeadSwipe(emptyMessagesPt, a1.id, 0)).toEqual({
      ok: false,
      status: 400,
      error: "Only the latest assistant message can be swiped",
    });

    // Trailing user message after head assistant
    const trailingUserPt: Playthrough = {
      ...structuredClone(pt),
      messages: [
        u1,
        a1,
        {
          id: "msg_u2",
          role: "user",
          content: "Wait a moment.",
          createdAt: "2026-01-01T00:00:02.000Z",
          turn: 2,
        },
      ],
    };
    expect(applyHeadSwipe(trailingUserPt, a1.id, 0)).toEqual({
      ok: false,
      status: 400,
      error: "Only the latest assistant message can be swiped",
    });

    // Archived head assistant
    const archivedHeadPt = structuredClone(pt);
    archivedHeadPt.messages[1].chapterId = "ch_1";
    expect(applyHeadSwipe(archivedHeadPt, a1.id, 0)).toEqual({
      ok: false,
      status: 400,
      error: "Only the latest assistant message can be swiped",
    });

    // Missing preHeadSnapshot when target candidate has state mutations
    const missingSnapshotPt = structuredClone(ptAtZero);
    missingSnapshotPt.snapshots = {};
    expect(applyHeadSwipe(missingSnapshotPt, a1.id, 1)).toEqual({
      ok: false,
      status: 400,
      error: "Pre-turn snapshot missing for head swipe state replay",
    });
  });

  it("applyHeadSwipe_RetroactiveRemovalsTimingClearAndLorebookDetach_ReplaysDeterministically", () => {
    const base = createInitialPlaythrough("Retroactive Replay Test");
    const headId = "msg_head_t1";
    const tplA = makeTemplate("tpl_a", "Lyra", "Original template content for A");
    const charA = makeCharacter({
      id: "char_a",
      templateId: "tpl_a",
      playthroughId: base.id,
      branchId: base.branchId,
      name: "Lyra",
    });
    const itemOld: Item = {
      id: "item_old",
      name: "Rusty Lantern",
      type: "misc",
      description: "An old lantern.",
      stackable: true,
    };
    const itemKeep: Item = {
      id: "item_keep",
      name: "Silver Key",
      type: "key item",
      description: "Opens the vault.",
      stackable: false,
    };
    const wsKeep: WorldStateEntry = {
      id: "ws_keep",
      name: "Gatehouse",
      description: "Original gatehouse desc",
    };
    const wsDrop: WorldStateEntry = {
      id: "ws_drop",
      name: "Fog",
      description: "Thick fog blankets the road",
    };

    const u1: ChatMessage = {
      id: "msg_u1",
      role: "user",
      content: "Step into the courtyard.",
      createdAt: BASE_ISO,
      turn: 1,
    };
    const headMsg: ChatMessage = {
      id: headId,
      role: "assistant",
      content: "Candidate 0 narrative.",
      createdAt: "2026-01-01T00:00:01.000Z",
      turn: 1,
    };

    const preState: Playthrough = {
      ...base,
      turn: 0,
      worldState: [wsKeep, wsDrop],
      characters: [charA],
      activeCharacters: ["char_a"],
      characterTemplates: [tplA],
      lorebookIds: ["lb_keep", "lb_drop"],
      lorebookTimingStates: {
        "lb_keep:1": makeTiming(0, 1),
        "lb_drop:2": makeTiming(0, 1),
      },
      inventory: [{ itemId: "item_old", quantity: 2 }],
      itemCatalog: [itemOld, itemKeep],
      messages: [u1, headMsg],
    };

    const preHeadSnapshot = takeTurnSnapshot(preState);

    // Mutate live Turn-1 state for Candidate 0
    const pt = structuredClone(preState);
    pt.turn = 1;
    pt.snapshots = { [headId]: preHeadSnapshot };
    pt.worldState = [
      {
        id: "ws_keep",
        name: "Gatehouse",
        description: "Updated gatehouse desc",
      },
    ];
    pt.playerCharacter.conditions.push("chilled");
    pt.activeCharacters = [];
    pt.characterTemplates = [
      {
        ...tplA,
        content: "Updated template content for A",
      },
    ];
    pt.inventory = [{ itemId: "item_keep", quantity: 1 }];
    pt.itemCatalog = [itemKeep];
    delete pt.lorebookTimingStates;

    const cand0 = captureRetroactiveSwipeCandidate(
      pt,
      preHeadSnapshot,
      headMsg,
      ["Opt 0"],
    );

    expect(cand0.clearLorebookTimingStates).toBe(true);
    expect(cand0.retroactiveDelta?.worldStateUpdated).toEqual([
      {
        id: "ws_keep",
        name: "Gatehouse",
        description: "Updated gatehouse desc",
      },
    ]);
    expect(cand0.retroactiveDelta?.worldStateRemovedIds).toEqual(["ws_drop"]);
    expect(cand0.retroactiveDelta?.playerCharacter?.conditions).toEqual([
      "chilled",
    ]);
    expect(cand0.retroactiveDelta?.activeCharacters).toEqual([]);
    expect(cand0.retroactiveDelta?.characterTemplatesUpdated).toEqual([
      expect.objectContaining({
        id: "tpl_a",
        content: "Updated template content for A",
      }),
    ]);
    expect(cand0.retroactiveDelta?.inventory).toEqual([
      { itemId: "item_keep", quantity: 1 },
    ]);
    expect(cand0.retroactiveDelta?.itemCatalogRemovedIds).toEqual(["item_old"]);

    const cand1: SwipeCandidate = {
      message: {
        id: headId,
        role: "assistant",
        content: "Candidate 1 narrative.",
        createdAt: "2026-01-01T00:00:02.000Z",
        turn: 1,
      },
      choices: ["Opt 1"],
      resolvedStatePatch: {
        worldStateAdd: [{ name: "Alt", description: "Alt desc" }],
      },
      deterministicIds: {
        worldStateIds: ["ws_alt_1"],
        updatedAt: "2026-01-01T00:00:02.000Z",
      },
      nextLorebookTimingStates: {
        "lb_keep:1": makeTiming(1, 2),
        "lb_drop:2": makeTiming(1, 1),
      },
      turn: 1,
    };

    pt.headSwipeState = {
      messageId: headId,
      activeIndex: 0,
      candidates: [cand0, cand1],
    };

    // Activate Candidate 1, then simulate mid-story lorebook detach of "lb_drop"
    const ptAt1 = expectSwipeOk(applyHeadSwipe(pt, headId, 1)).state;
    expect(ptAt1.lorebookTimingStates?.["lb_keep:1"]).toEqual(
      makeTiming(1, 2),
    );
    expect(ptAt1.lorebookTimingStates?.["lb_drop:2"]).toEqual(
      makeTiming(1, 1),
    );

    ptAt1.lorebookIds = ["lb_keep"];

    // Switch to Candidate 0: retroactive removals + timing clear
    const sw0 = expectSwipeOk(applyHeadSwipe(ptAt1, headId, 0));
    expect(sw0.choices).toEqual(["Opt 0"]);
    expect(sw0.state.lorebookTimingStates).toBeUndefined();
    expect(
      sw0.state.worldState.find((w) => w.id === "ws_drop"),
    ).toBeUndefined();
    expect(
      sw0.state.worldState.find((w) => w.id === "ws_keep")?.description,
    ).toBe("Updated gatehouse desc");
    expect(sw0.state.activeCharacters).toEqual([]);
    expect(
      sw0.state.itemCatalog?.find((i) => i.id === "item_old"),
    ).toBeUndefined();
    expect(
      sw0.state.characterTemplates.find((t) => t.id === "tpl_a")?.content,
    ).toBe("Updated template content for A");
    expect(sw0.state.playerCharacter.conditions).toContain("chilled");
    expect(sw0.state.inventory).toEqual([{ itemId: "item_keep", quantity: 1 }]);
    expect(sw0.state.lorebookIds).toEqual(["lb_keep"]);

    // Switch back to Candidate 1: ws_drop restored, ws_alt_1 added, lb_drop pruned & never resurrected
    const sw1 = expectSwipeOk(applyHeadSwipe(sw0.state, headId, 1));
    expect(sw1.choices).toEqual(["Opt 1"]);
    expect(sw1.state.worldState.find((w) => w.id === "ws_drop")).toEqual(
      wsDrop,
    );
    expect(sw1.state.worldState.find((w) => w.id === "ws_alt_1")).toEqual({
      id: "ws_alt_1",
      name: "Alt",
      description: "Alt desc",
    });
    expect(sw1.state.lorebookIds).toEqual(["lb_keep"]);
    expect(sw1.state.lorebookTimingStates?.["lb_drop:2"]).toBeUndefined();
    expect(sw1.state.lorebookTimingStates?.["lb_keep:1"]).toEqual(
      makeTiming(1, 2),
    );
    expect(sw1.state.activeCharacters).toEqual(["char_a"]);
    expect(
      sw1.state.itemCatalog?.find((i) => i.id === "item_old"),
    ).toBeDefined();
    expect(
      sw1.state.characterTemplates.find((t) => t.id === "tpl_a")?.content,
    ).toBe("Original template content for A");
  });

  it("applyHeadSwipe_MemoryRotationThresholdBoundaryAndCycle_PreservesExactCountsAndEmbeddings", () => {
    const rng = mulberry32(0x9a0001);
    const base = createInitialPlaythrough("Memory Rotation Boundary Test");
    const headMsg: ChatMessage = {
      id: "msg_mem_head",
      role: "assistant",
      content: "Candidate 0 response.",
      createdAt: "2026-01-01T00:01:00.000Z",
      turn: 10,
    };
    const userMsg: ChatMessage = {
      id: "msg_mem_user",
      role: "user",
      content: "Recall the archive.",
      createdAt: "2026-01-01T00:00:59.000Z",
      turn: 10,
    };

    const compressedEvents: MemoryEvent[] = [];
    for (let i = 0; i < 10; i++) {
      const pinned = i < 2;
      const importance = i >= 2 && i < 5 ? MILESTONE_IMPORTANCE_FLOOR : 1;
      compressedEvents.push(
        makeMemoryEvent({
          id: `mem_comp_${i}`,
          playthroughId: base.id,
          branchId: base.branchId,
          turn: 1 + Math.floor(i / 2),
          summary: `Compressed event ${i}`,
          importance,
          pinned,
          embedding: makeEmbedding(rng, 8),
          embeddingModel: "embed-test",
        }),
      );
    }

    const liveCount = MEMORY_ROTATION_THRESHOLD - 1; // 59
    const liveEvents: MemoryEvent[] = [];
    for (let i = 0; i < liveCount; i++) {
      const pinned = i < 4;
      const importance =
        i >= 4 && i < 14
          ? MILESTONE_IMPORTANCE_FLOOR + (i % 2)
          : (i % 2) + 1;
      liveEvents.push(
        makeMemoryEvent({
          id: `mem_live_${i}`,
          playthroughId: base.id,
          branchId: base.branchId,
          turn: 6 + Math.floor(i / 15),
          summary: `Live event ${i}`,
          importance,
          pinned,
          embedding: makeEmbedding(rng, 8),
          embeddingModel: "embed-test",
        }),
      );
    }

    const expectedPinnedIds = [
      ...compressedEvents.filter((e) => e.pinned).map((e) => e.id),
      ...liveEvents.filter((e) => e.pinned).map((e) => e.id),
    ];

    const preState: Playthrough = {
      ...base,
      turn: 9,
      memoryEvents: liveEvents,
      memoryLayers: {
        recent: [],
        compressed: compressedEvents,
      },
      messages: [userMsg, headMsg],
    };

    const preHeadSnapshot = takeTurnSnapshot(preState);
    const expectedLiveIds = preHeadSnapshot.memoryEvents.map((e) => e.id);
    const expectedCompressedIds = (
      preHeadSnapshot.memoryLayers?.compressed ?? []
    ).map((e) => e.id);

    const liveTurn10 = structuredClone(preState);
    liveTurn10.turn = 10;
    liveTurn10.snapshots = { [headMsg.id]: preHeadSnapshot };

    const cand0 = captureRetroactiveSwipeCandidate(
      liveTurn10,
      preHeadSnapshot,
      headMsg,
      ["Stay at 59"],
    );
    expect(cand0.newEventArtifacts).toBeUndefined();

    const cand1Emb = makeEmbedding(rng, 8);
    const cand1Event = makeMemoryEvent({
      id: "mem_cand1_milestone_0",
      playthroughId: base.id,
      branchId: base.branchId,
      turn: 10,
      summary: "Candidate 1 decisive milestone",
      importance: 5,
      embedding: cand1Emb,
      embeddingModel: "embed-test",
    });
    const cand1: SwipeCandidate = {
      message: {
        ...headMsg,
        content: "Candidate 1 response (hits 60).",
        createdAt: "2026-01-01T00:01:01.000Z",
      },
      choices: ["Threshold 60"],
      newEventArtifacts: [cand1Event],
      turn: 10,
    };

    const cand2Events: MemoryEvent[] = [0, 1, 2, 3].map((idx) =>
      makeMemoryEvent({
        id: `mem_cand2_ev_${idx}`,
        playthroughId: base.id,
        branchId: base.branchId,
        turn: 10,
        summary: `Candidate 2 event ${idx}`,
        importance: idx % 2 === 0 ? MILESTONE_IMPORTANCE_FLOOR : 2,
        embedding: makeEmbedding(rng, 8),
        embeddingModel: "embed-test",
      }),
    );
    const cand2: SwipeCandidate = {
      message: {
        ...headMsg,
        content: "Candidate 2 response (hits 63).",
        createdAt: "2026-01-01T00:01:02.000Z",
      },
      choices: ["Threshold 63"],
      newEventArtifacts: cand2Events,
      turn: 10,
    };

    liveTurn10.headSwipeState = {
      messageId: headMsg.id,
      activeIndex: 0,
      candidates: [cand0, cand1, cand2],
    };

    const hopRng = mulberry32(0x9a0002);
    let current = liveTurn10;
    for (let step = 0; step < 240; step++) {
      const targetIndex = Math.floor(hopRng() * 3);
      const res = expectSwipeOk(
        applyHeadSwipe(current, headMsg.id, targetIndex),
      );
      current = res.state;
      expect(Object.keys(current.snapshots ?? {})).toEqual([headMsg.id]);
    }

    // Final visit to Candidate 0: 59 live, 10 compressed, zero duplicates, exact ID sequences
    const final0 = expectSwipeOk(applyHeadSwipe(current, headMsg.id, 0)).state;
    expect(final0.memoryEvents).toHaveLength(59);
    expect(final0.memoryLayers?.compressed).toHaveLength(10);
    const all0Ids = [
      ...final0.memoryEvents.map((e) => e.id),
      ...(final0.memoryLayers?.compressed ?? []).map((e) => e.id),
    ];
    expect(new Set(all0Ids).size).toBe(all0Ids.length);
    expect(final0.memoryEvents.map((e) => e.id)).toEqual(expectedLiveIds);
    expect((final0.memoryLayers?.compressed ?? []).map((e) => e.id)).toEqual(
      expectedCompressedIds,
    );
    expect(
      (final0.memoryLayers?.compressed ?? []).some((e) =>
        e.id.startsWith("mem_cand"),
      ),
    ).toBe(false);

    // Final visit to Candidate 1: rotated to 0 live / 50 compressed, pinned retained, no cand2 leak
    const final1 = expectSwipeOk(applyHeadSwipe(final0, headMsg.id, 1)).state;
    expect(final1.memoryEvents).toHaveLength(0);
    expect(final1.memoryLayers?.compressed).toHaveLength(COMPRESSED_EVENT_CAP);
    const comp1 = final1.memoryLayers?.compressed ?? [];
    const comp1Ids = new Set(comp1.map((e) => e.id));
    for (const pinnedId of expectedPinnedIds) {
      expect(comp1Ids.has(pinnedId)).toBe(true);
    }
    for (const ev2 of cand2Events) {
      expect(comp1Ids.has(ev2.id)).toBe(false);
    }
    const storedCand1Artifact = final1.headSwipeState?.candidates[1]
      .newEventArtifacts?.[0];
    expect(storedCand1Artifact?.id).toBe(cand1Event.id);
    expect(storedCand1Artifact?.embedding).toEqual(cand1Emb);
    expect(storedCand1Artifact?.embeddingModel).toBe("embed-test");
    expect(
      storedCand1Artifact?.embedding?.every((v) => Number.isFinite(v)),
    ).toBe(true);
    const liveCand1Compressed = comp1.find((e) => e.id === cand1Event.id);
    expect(liveCand1Compressed?.embedding).toEqual(cand1Emb);
    expect(liveCand1Compressed?.embeddingModel).toBe("embed-test");

    // Final visit to Candidate 2: rotated to 0 live / 50 compressed, pinned retained, no cand1 leak
    const final2 = expectSwipeOk(applyHeadSwipe(final1, headMsg.id, 2)).state;
    expect(final2.memoryEvents).toHaveLength(0);
    expect(final2.memoryLayers?.compressed).toHaveLength(COMPRESSED_EVENT_CAP);
    const comp2 = final2.memoryLayers?.compressed ?? [];
    const comp2Ids = new Set(comp2.map((e) => e.id));
    for (const pinnedId of expectedPinnedIds) {
      expect(comp2Ids.has(pinnedId)).toBe(true);
    }
    expect(comp2Ids.has(cand1Event.id)).toBe(false);
    const storedCand2Artifacts =
      final2.headSwipeState?.candidates[2].newEventArtifacts ?? [];
    expect(storedCand2Artifacts).toHaveLength(4);
    for (let idx = 0; idx < cand2Events.length; idx++) {
      const expectedEv = cand2Events[idx];
      const artifact = storedCand2Artifacts[idx];
      expect(artifact.id).toBe(expectedEv.id);
      expect(artifact.embedding).toEqual(expectedEv.embedding);
      expect(artifact.embeddingModel).toBe("embed-test");
      expect(artifact.embedding?.every((v) => Number.isFinite(v))).toBe(true);

      const rotatedEv = comp2.find((e) => e.id === expectedEv.id);
      expect(rotatedEv).toBeDefined();
      expect(rotatedEv?.embedding).toEqual(expectedEv.embedding);
      expect(rotatedEv?.embeddingModel).toBe("embed-test");
    }
  });

  it("applyHeadSwipe_MultiCandidateMutationSoak_IsDeterministicAndDriftFree", () => {
    const rng = mulberry32(1337);
    const baseRaw = createInitialPlaythrough("Multi-Candidate Soak");
    const headId = "msg_soak_head";
    const tsFixed = "2026-01-01T00:05:00.000Z";

    const templates: CharacterTemplate[] = Array.from({ length: 4 }, (_, i) =>
      makeTemplate(
        `tpl_soak_${i}`,
        `Templated_${i}`,
        `[Species]: Human\n[Personality]\n- Calm ${i}`,
        [{ slot: "Top", name: `Tunic ${i}` }],
      ),
    );
    const templatedChars: CharacterInstance[] = templates.map((t, i) =>
      makeCharacter({
        id: `char_tpl_${i}`,
        templateId: t.id,
        playthroughId: baseRaw.id,
        branchId: baseRaw.branchId,
        name: t.name,
        clothing: structuredClone(t.startingClothing),
      }),
    );
    const simpleChars: CharacterInstance[] = Array.from(
      { length: 4 },
      (_, i) =>
        makeCharacter({
          id: `char_simple_${i}`,
          playthroughId: baseRaw.id,
          branchId: baseRaw.branchId,
          name: `Simple_${i}`,
          storyRole: `Guard ${i}`,
          description: `Simple guard ${i}`,
        }),
    );
    const allChars = [...templatedChars, ...simpleChars];

    const worldState: WorldStateEntry[] = Array.from({ length: 12 }, (_, i) => ({
      id: `ws_soak_${i}`,
      name: `Fact_${i}`,
      description: `Initial fact ${i}`,
    }));

    const itemCatalog: Item[] = Array.from({ length: 6 }, (_, i) => ({
      id: `item_soak_${i}`,
      name: `Supply_${i}`,
      type: "misc",
      description: `Supply item ${i}`,
      stackable: true,
    }));
    const inventory = itemCatalog.map((item, i) => ({
      itemId: item.id,
      quantity: 5 + i,
    }));

    const u1: ChatMessage = {
      id: "msg_soak_u1",
      role: "user",
      content: "Evaluate every option.",
      createdAt: BASE_ISO,
      turn: 1,
    };
    const headMsg0: ChatMessage = {
      id: headId,
      role: "assistant",
      content: "Candidate 0 baseline response.",
      createdAt: tsFixed,
      turn: 1,
    };

    const preState: Playthrough = {
      ...baseRaw,
      turn: 0,
      worldState,
      characters: allChars,
      activeCharacters: allChars.map((c) => c.id),
      characterTemplates: templates,
      itemCatalog,
      inventory,
      lorebookIds: ["lb_a", "lb_b", "lb_c"],
      lorebookTimingStates: {
        "lb_a:1": makeTiming(0, 1),
        "lb_detached:99": makeTiming(0, 1),
      },
      messages: [u1, headMsg0],
    };
    const preHeadSnapshot = takeTurnSnapshot(preState);

    // Candidate 0 via captureRetroactiveSwipeCandidate
    const liveCand0 = structuredClone(preState);
    liveCand0.turn = 1;
    liveCand0.snapshots = { [headId]: preHeadSnapshot };
    liveCand0.worldState[0] = {
      id: "ws_soak_0",
      name: "Fact_0",
      description: "Retroactively updated fact 0",
    };
    liveCand0.characters[0].mood = "alert";
    liveCand0.playerCharacter.conditions.push("steady");
    delete liveCand0.lorebookTimingStates;

    const cand0 = captureRetroactiveSwipeCandidate(
      liveCand0,
      preHeadSnapshot,
      headMsg0,
      ["Choice 0A", "Choice 0B"],
    );

    const allowedIds = new Set<string>([
      ...worldState.map((w) => w.id),
      ...allChars.map((c) => c.id),
      ...templates.map((t) => t.id),
      ...itemCatalog.map((it) => it.id),
    ]);

    const fleshOutCandidates = new Map<number, string>([
      [1, "char_simple_0"],
      [2, "char_simple_1"],
      [5, "char_simple_2"],
      [8, "char_simple_3"],
    ]);

    const otherCandidates: SwipeCandidate[] = [];
    for (let k = 1; k <= 11; k++) {
      const wsAddId = `ws_cand_${k}`;
      const simpleCharId = `char_added_${k}`;
      const newItemId = `item_cand_${k}`;
      allowedIds.add(wsAddId);
      allowedIds.add(simpleCharId);
      allowedIds.add(newItemId);

      const fleshTarget = fleshOutCandidates.get(k);
      if (fleshTarget) {
        allowedIds.add(`tmpl_fleshed_${fleshTarget}`);
      }

      const evId = `mem_soak_${k}`;
      allowedIds.add(evId);

      const removeWsId = `ws_soak_${(k * 3) % 12}`;
      const addInvId = `item_soak_${k % 6}`;
      const remInvId = `item_soak_${(k + 2) % 6}`;
      const charClothTarget = `char_tpl_${k % 4}`;
      const slotChoices = ["Head", "Hands", "Feet", "Waist"];

      const candidate: SwipeCandidate = {
        message: {
          id: headId,
          role: "assistant",
          content: `Candidate ${k} narrative variation.`,
          createdAt: tsFixed,
          turn: 1,
        },
        choices: [`Choice ${k}A`, `Choice ${k}B`],
        resolvedStatePatch: {
          worldStateAdd: [
            {
              name: `BranchFact_${k}`,
              description: `Fact created by candidate ${k}`,
            },
          ],
          worldStateRemove: [removeWsId],
          characterAddSimple: [
            {
              name: `Envoy_${k}`,
              description: `Envoy arriving in branch ${k}`,
              storyRole: "Envoy",
            },
          ],
          ...(fleshTarget
            ? {
                characterFleshOut: {
                  characterId: fleshTarget,
                  content: `[Species]: Human\n[Gender]: Female\n\n[Personality]\n- Fleshed out in candidate ${k}`,
                  memorySummary: `${fleshTarget} became detailed in candidate ${k}`,
                },
              }
            : {}),
          itemAdd: [
            {
              id: newItemId,
              name: `Token_${k}`,
              type: "misc",
              description: `Token from branch ${k}`,
              quantity: 1 + (k % 3),
              stackable: true,
            },
          ],
          inventoryAdd: [{ itemId: addInvId, quantity: 2 }],
          inventoryRemove: [{ itemId: remInvId, quantity: 3 }],
          characterClothingAdd: [
            {
              characterId: charClothTarget,
              items: [
                {
                  slot: slotChoices[k % slotChoices.length],
                  name: `Garment_${k}`,
                  state: "clean",
                },
              ],
            },
          ],
        },
        deterministicIds: {
          worldStateIds: [wsAddId],
          simpleCharacterIds: [simpleCharId],
          simpleCharacterTimestamps: [tsFixed],
          updatedAt: tsFixed,
        },
        newEventArtifacts: [
          makeMemoryEvent({
            id: evId,
            playthroughId: baseRaw.id,
            branchId: baseRaw.branchId,
            turn: 1,
            summary: `Candidate ${k} event`,
            importance: (k % 5) + 1,
            embedding: makeEmbedding(rng, 8),
            embeddingModel: "embed-soak",
          }),
        ],
        ...(k % 2 === 1
          ? {
              nextLorebookTimingStates: {
                "lb_a:1": makeTiming(1, (k % 3) + 1),
                [`lb_b:${k}`]: makeTiming(1, 1),
                "lb_detached:99": makeTiming(1, 2),
              },
            }
          : { clearLorebookTimingStates: true }),
        turn: 1,
      };
      otherCandidates.push(candidate);
    }

    liveCand0.headSwipeState = {
      messageId: headId,
      activeIndex: 0,
      candidates: [cand0, ...otherCandidates],
    };

    // Record canonical first-visit states for 0..11
    const canonicalStates: Array<Omit<Playthrough, "updatedAt">> = new Array(12);
    const canonicalChoices: Array<string[] | undefined> = new Array(12);
    canonicalStates[0] = stripRootUpdatedAt(liveCand0);
    canonicalChoices[0] = ["Choice 0A", "Choice 0B"];

    let probe = structuredClone(liveCand0);
    for (let idx = 1; idx < 12; idx++) {
      const visit = expectSwipeOk(applyHeadSwipe(probe, headId, idx));
      probe = visit.state;
      canonicalStates[idx] = stripRootUpdatedAt(probe);
      canonicalChoices[idx] = visit.choices;
    }

    const assertStateInvariants = (state: Playthrough) => {
      expect(Number.isFinite(state.turn)).toBe(true);
      expect(state.lorebookTimingStates?.["lb_detached:99"]).toBeUndefined();
      for (const inv of state.inventory) {
        expect(Number.isFinite(inv.quantity)).toBe(true);
        expect(inv.quantity).toBeGreaterThanOrEqual(0);
      }
      for (const ws of state.worldState) {
        expect(allowedIds.has(ws.id)).toBe(true);
      }
      for (const char of state.characters) {
        expect(allowedIds.has(char.id)).toBe(true);
      }
      for (const tpl of state.characterTemplates) {
        expect(allowedIds.has(tpl.id)).toBe(true);
      }
      for (const item of state.itemCatalog ?? []) {
        expect(allowedIds.has(item.id)).toBe(true);
      }
      for (const ev of state.memoryEvents) {
        expect(allowedIds.has(ev.id)).toBe(true);
        expect(Number.isFinite(ev.importance)).toBe(true);
        expect(ev.embedding?.every((n) => Number.isFinite(n)) ?? true).toBe(
          true,
        );
      }
    };

    // Build deterministic 120-hop schedule including self-transitions (240+ hops across both clones)
    const hopRng = mulberry32(1337 ^ 0x500a);
    const hops: number[] = Array.from({ length: 120 }, () =>
      Math.floor(hopRng() * 12),
    );
    // Guarantee at least one explicit self-transition even beyond random chance
    hops[0] = 0;

    let selfTransitionCount = 0;
    let run1 = structuredClone(liveCand0);
    for (const targetIndex of hops) {
      if (targetIndex === run1.headSwipeState?.activeIndex) {
        selfTransitionCount += 1;
      }
      const res = expectSwipeOk(applyHeadSwipe(run1, headId, targetIndex));
      run1 = res.state;
      assertStateInvariants(run1);
    }
    expect(selfTransitionCount).toBeGreaterThan(0);

    // Revisit 0..11 and assert exact deep equality with canonical first visits
    for (let idx = 0; idx < 12; idx++) {
      const revisit = expectSwipeOk(applyHeadSwipe(run1, headId, idx));
      run1 = revisit.state;
      assertStateInvariants(run1);
      expect(stripRootUpdatedAt(run1)).toEqual(canonicalStates[idx]);
      expect(revisit.choices).toEqual(canonicalChoices[idx]);
    }

    // Repeat exact same 500-step sequence + 0..11 revisit on an independent clone
    let run2 = structuredClone(liveCand0);
    for (const targetIndex of hops) {
      run2 = expectSwipeOk(applyHeadSwipe(run2, headId, targetIndex)).state;
    }
    for (let idx = 0; idx < 12; idx++) {
      run2 = expectSwipeOk(applyHeadSwipe(run2, headId, idx)).state;
    }
    expect(stripRootUpdatedAt(run1)).toEqual(stripRootUpdatedAt(run2));
  });

  it("headSwipes_LongHistory25CandidateScaleAndImageRemap_StaysDeltaBoundedAndRemapsRetroactivePortraits", () => {
    const rng = mulberry32(0x5ca1e);
    const base = createInitialPlaythrough("Scale & Image Remap Test");
    const tsLong = "2026-01-01T00:10:00.000Z";

    const templates: CharacterTemplate[] = Array.from({ length: 15 }, (_, i) =>
      makeTemplate(
        `tpl_scale_${i}`,
        `ScaleChar_${i}`,
        `[Species]: Human\n[Gender]: Neutral\n\n[Appearance]\n${"Detailed appearance profile ".repeat(20)}#${i}\n\n[Personality]\n${"Rich character backstory and behavioral traits ".repeat(10)}#${i}`,
        [{ slot: "Top", name: `Coat ${i}` }],
      ),
    );
    const characters: CharacterInstance[] = templates.map((t, i) =>
      makeCharacter({
        id: `char_scale_${i}`,
        templateId: t.id,
        playthroughId: base.id,
        branchId: base.branchId,
        name: t.name,
        clothing: structuredClone(t.startingClothing),
      }),
    );

    const worldState: WorldStateEntry[] = Array.from({ length: 25 }, (_, i) => ({
      id: `ws_scale_${i}`,
      name: `Chronicle_${i}`,
      description: `Long-running chronicle state entry #${i} describing regional politics.`,
    }));

    const messages: ChatMessage[] = [];
    for (let turn = 1; turn <= 120; turn++) {
      messages.push({
        id: `msg_u_${turn}`,
        role: "user",
        content: `Turn ${turn} player action`,
        createdAt: tsLong,
        turn,
      });
      messages.push({
        id: `msg_a_${turn}`,
        role: "assistant",
        content: `Turn ${turn} assistant narrative`,
        createdAt: tsLong,
        turn,
      });
    }
    expect(messages).toHaveLength(240);
    const headMsg = messages[messages.length - 1];
    const headId = headMsg.id;

    const compressedMemory: MemoryEvent[] = Array.from(
      { length: 50 },
      (_, i) =>
        makeMemoryEvent({
          id: `mem_scale_comp_${i}`,
          playthroughId: base.id,
          branchId: base.branchId,
          turn: i + 1,
          summary: `Historical compressed memory event ${i}`,
          importance: (i % 5) + 1,
          pinned: i < 5,
          embedding: makeEmbedding(rng, 128),
          embeddingModel: "embed-scale",
        }),
    );
    const liveMemory: MemoryEvent[] = Array.from({ length: 50 }, (_, i) =>
      makeMemoryEvent({
        id: `mem_scale_live_${i}`,
        playthroughId: base.id,
        branchId: base.branchId,
        turn: 70 + i,
        summary: `Recent live memory event ${i}`,
        importance: (i % 5) + 1,
        pinned: i < 3,
        embedding: makeEmbedding(rng, 128),
        embeddingModel: "embed-scale",
      }),
    );

    const preState: Playthrough = {
      ...base,
      turn: 119,
      worldState,
      characters,
      activeCharacters: characters.map((c) => c.id),
      characterTemplates: templates,
      memoryEvents: liveMemory,
      memoryLayers: {
        recent: [],
        compressed: compressedMemory,
      },
      messages,
    };

    const preHeadSnapshot = takeTurnSnapshot(preState);

    // Candidate 0: mutate ONLY 1 world-state entry, 1 character (mood + portrait), 1 memory event, and attach img0
    const img0 = makeShaImage(1);
    const portA = makeShaImage(900);
    const img0Renamed = makeShaImage(1001);
    const portARenamed = makeShaImage(1900);

    const ptCand0 = structuredClone(preState);
    ptCand0.turn = 120;
    ptCand0.snapshots = { [headId]: preHeadSnapshot };
    ptCand0.worldState[0] = {
      ...ptCand0.worldState[0],
      description: "Mutated world state entry 0 in candidate 0",
    };
    const mutatedCharId = ptCand0.characters[0].id;
    ptCand0.characters[0] = {
      ...ptCand0.characters[0],
      mood: "inspired",
      avatarFile: portA,
      avatars: [
        {
          file: portA,
          turn: 120,
          prompt: "portrait",
          providerId: "test-provider",
          model: "test-model",
          createdAt: tsLong,
        },
      ],
    };
    const cand0NewEvent = makeMemoryEvent({
      id: "mem_scale_cand_0",
      playthroughId: base.id,
      branchId: base.branchId,
      turn: 120,
      summary: "Candidate 0 portrait milestone",
      importance: 4,
      embedding: makeEmbedding(rng, 128),
      embeddingModel: "embed-scale",
    });
    ptCand0.memoryEvents.push(cand0NewEvent);

    const cand0HeadMsg: ChatMessage = {
      ...headMsg,
      content: "Candidate 0 final narrative.",
      images: [
        {
          file: img0,
          prompt: "scene 0",
          providerId: "test-provider",
          model: "test-model",
          createdAt: tsLong,
        },
      ],
    };
    ptCand0.messages[ptCand0.messages.length - 1] = cand0HeadMsg;

    const cand0 = captureRetroactiveSwipeCandidate(
      ptCand0,
      preHeadSnapshot,
      cand0HeadMsg,
      ["Keep portrait"],
    );

    // Append 24 lightweight candidates (25 total)
    const candidateImages = [img0];
    const extraCandidates: SwipeCandidate[] = [];
    for (let k = 1; k <= 24; k++) {
      const imgK = makeShaImage(k + 1);
      candidateImages.push(imgK);
      extraCandidates.push({
        message: {
          ...headMsg,
          content: `Candidate ${k} final narrative.`,
          images: [
            {
              file: imgK,
              prompt: `scene ${k}`,
              providerId: "test-provider",
              model: "test-model",
              createdAt: tsLong,
            },
          ],
        },
        choices: [`Option ${k}`],
        resolvedStatePatch: {
          worldStateAdd: [
            {
              name: `CandidateWS_${k}`,
              description: `Lightweight patch ${k}`,
            },
          ],
        },
        deterministicIds: {
          worldStateIds: [`ws_cand_scale_${k}`],
          updatedAt: tsLong,
        },
        newEventArtifacts: [
          makeMemoryEvent({
            id: `mem_scale_cand_${k}`,
            playthroughId: base.id,
            branchId: base.branchId,
            turn: 120,
            summary: `Candidate ${k} event`,
            importance: 2,
            embedding: makeEmbedding(rng, 128),
            embeddingModel: "embed-scale",
          }),
        ],
        turn: 120,
      });
    }

    ptCand0.headSwipeState = {
      messageId: headId,
      activeIndex: 0,
      candidates: [cand0, ...extraCandidates],
    };

    // Activate Candidate 1 so Candidate 0 lives strictly inside headSwipeState
    const pt = expectSwipeOk(applyHeadSwipe(ptCand0, headId, 1)).state;
    expect(pt.headSwipeState?.activeIndex).toBe(1);
    expect(pt.headSwipeState?.candidates).toHaveLength(25);

    // 1. Schema parse passes
    expect(() => PlaythroughSchema.parse(pt)).not.toThrow();

    // 2. Retroactive delta strict minimality
    expect(cand0.retroactiveDelta?.charactersAdded ?? []).toHaveLength(0);
    expect(cand0.retroactiveDelta?.charactersRemovedIds ?? []).toHaveLength(0);
    expect(cand0.retroactiveDelta?.characterTemplatesAdded ?? []).toHaveLength(
      0,
    );
    expect(cand0.retroactiveDelta?.characterTemplatesUpdated ?? []).toHaveLength(
      0,
    );
    expect(cand0.retroactiveDelta?.worldStateAdded ?? []).toHaveLength(0);
    expect(cand0.retroactiveDelta?.worldStateRemovedIds ?? []).toHaveLength(0);
    expect(cand0.retroactiveDelta?.worldStateUpdated).toHaveLength(1);
    expect(cand0.retroactiveDelta?.charactersUpdated).toHaveLength(1);
    expect(cand0.newEventArtifacts).toHaveLength(1);

    // 3. Delta-bounded storage vs 25 full snapshots
    const swipeBytes = JSON.stringify(pt.headSwipeState).length;
    const snapBytes = JSON.stringify(preHeadSnapshot).length;
    expect(swipeBytes).toBeLessThan(0.15 * 25 * snapBytes);
    expect(Object.keys(pt.snapshots ?? {})).toHaveLength(1);

    // 4. Image refs collection captures all 25 candidate message images + retroactive portA
    const collectedRefs = collectPlaythroughImageRefs(pt);
    for (const file of candidateImages) {
      expect(collectedRefs.has(file)).toBe(true);
    }
    expect(collectedRefs.has(portA)).toBe(true);

    // 5. Identity remapping rewrites 100% of candidate event artifacts & retroactive characters
    const remappedIdentity = remapPlaythroughIdentity(pt, {
      newId: "play_remapped_scale",
      newBranchId: "branch_remapped_scale",
    });
    for (const cand of remappedIdentity.headSwipeState?.candidates ?? []) {
      for (const ev of cand.newEventArtifacts ?? []) {
        expect(ev.playthroughId).toBe("play_remapped_scale");
        expect(ev.branchId).toBe("branch_remapped_scale");
      }
      for (const ch of cand.retroactiveDelta?.charactersUpdated ?? []) {
        expect(ch.playthroughId).toBe("play_remapped_scale");
        expect(ch.branchId).toBe("branch_remapped_scale");
      }
      for (const ch of cand.retroactiveDelta?.charactersAdded ?? []) {
        expect(ch.playthroughId).toBe("play_remapped_scale");
        expect(ch.branchId).toBe("branch_remapped_scale");
      }
    }

    // 6. Image removal & headSwipeState commit
    const img24 = candidateImages[24];
    const ptClone = structuredClone(pt);
    expect(removeImageFromHeadSwipeCandidates(ptClone, img24)).toBe(true);
    expect(
      ptClone.headSwipeState?.candidates[24].message.images,
    ).toBeUndefined();
    expect(collectPlaythroughImageRefs(ptClone).has(img24)).toBe(false);
    expect(commitHeadSwipeState(ptClone)).toBe(true);
    expect(ptClone.headSwipeState).toBeUndefined();

    // 7. Remapping candidate message images works cleanly
    const remappedImages = remapPlaythroughImageRefs(
      pt,
      new Map([
        [img0, img0Renamed],
        [portA, portARenamed],
      ]),
    );
    const sw0 = expectSwipeOk(applyHeadSwipe(remappedImages, headId, 0));
    expect(sw0.state.messages.at(-1)?.images?.[0]?.file).toBe(img0Renamed);
  });

  it("BUG-171: remapPlaythroughImageRefs_remapsRetroactiveDeltaCharacterPortraits", () => {
    const base = createInitialPlaythrough("Retroactive Portrait Remap Bug");
    const tsLong = "2026-01-01T00:10:00.000Z";
    const tpl = makeTemplate(
      "tpl_bug171",
      "Mira",
      "[Species]: Human\n[Appearance]\nCloak.",
      [],
    );
    const char = makeCharacter({
      id: "char_bug171",
      templateId: tpl.id,
      playthroughId: base.id,
      branchId: base.branchId,
      name: "Mira",
    });
    const u1: ChatMessage = {
      id: "msg_u1_b171",
      role: "user",
      content: "Look at Mira",
      createdAt: tsLong,
      turn: 1,
    };
    const headMsg: ChatMessage = {
      id: "msg_a1_b171",
      role: "assistant",
      content: "Candidate 0 narrative",
      createdAt: tsLong,
      turn: 1,
    };
    const preState: Playthrough = {
      ...base,
      turn: 0,
      characters: [char],
      activeCharacters: [char.id],
      characterTemplates: [tpl],
      messages: [u1, headMsg],
    };
    const preHeadSnapshot = takeTurnSnapshot(preState);

    const img0 = makeShaImage(1);
    const portA = makeShaImage(900);
    const img0Renamed = makeShaImage(1001);
    const portARenamed = makeShaImage(1900);

    const ptCand0 = structuredClone(preState);
    ptCand0.turn = 1;
    ptCand0.snapshots = { [headMsg.id]: preHeadSnapshot };
    ptCand0.characters[0] = {
      ...ptCand0.characters[0],
      mood: "inspired",
      avatarFile: portA,
      avatars: [
        {
          file: portA,
          turn: 1,
          prompt: "portrait",
          providerId: "test-provider",
          model: "test-model",
          createdAt: tsLong,
        },
      ],
    };
    const cand0HeadMsg: ChatMessage = {
      ...headMsg,
      images: [
        {
          file: img0,
          prompt: "scene 0",
          providerId: "test-provider",
          model: "test-model",
          createdAt: tsLong,
        },
      ],
    };
    ptCand0.messages[1] = cand0HeadMsg;

    const cand0 = captureRetroactiveSwipeCandidate(
      ptCand0,
      preHeadSnapshot,
      cand0HeadMsg,
      ["Keep portrait"],
    );
    const cand1: SwipeCandidate = {
      message: { ...headMsg, content: "Candidate 1 narrative" },
      choices: ["Option 1"],
      turn: 1,
    };
    ptCand0.headSwipeState = {
      messageId: headMsg.id,
      activeIndex: 0,
      candidates: [cand0, cand1],
    };

    const pt = expectSwipeOk(applyHeadSwipe(ptCand0, headMsg.id, 1)).state;
    const remappedImages = remapPlaythroughImageRefs(
      pt,
      new Map([
        [img0, img0Renamed],
        [portA, portARenamed],
      ]),
    );
    const sw0 = expectSwipeOk(applyHeadSwipe(remappedImages, headMsg.id, 0));
    expect(sw0.state.messages.at(-1)?.images?.[0]?.file).toBe(img0Renamed);
    const mutatedChar = sw0.state.characters.find((c) => c.id === char.id);
    expect(mutatedChar?.avatarFile).toBe(portARenamed);
    expect(mutatedChar?.avatars?.[0]?.file).toBe(portARenamed);
  });
});
