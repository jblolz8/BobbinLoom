import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  COMPRESSED_EVENT_CAP,
  MEMORY_ROTATION_THRESHOLD,
  MILESTONE_IMPORTANCE_FLOOR,
  cosineSimilarity,
  getAllMemoryEvents,
  retrieveMemoriesVector,
  rotateMemoryEvents,
} from "../src/engine/contextBudgeting";
import {
  createInitialPlaythrough,
  takeTurnSnapshot,
} from "../src/engine/engine";
import { buildFleshOutStoryContext } from "../src/server/stateActions";
import {
  branchPlaythroughRecord,
  createPlaythroughFromSeedRecord,
  getPlaythroughRecord,
  updatePlaythroughRecord,
} from "../src/server/store";
import { revertAction } from "../src/server/turnActions";
import type {
  Chapter,
  ChatMessage,
  MemoryEvent,
  Playthrough,
  ScenarioSeed,
} from "../src/schemas";

const tempRoots: string[] = [];

function createTempDataDir(): string {
  const root = mkdtempSync(join(tmpdir(), "bobbinloom-mem-"));
  tempRoots.push(root);
  return join(root, "playthroughs");
}

afterEach(() => {
  while (tempRoots.length > 0) {
    const root = tempRoots.pop();
    if (root) rmSync(root, { recursive: true, force: true });
  }
});

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function seededVector(dims: number, rng: () => number): number[] {
  return Array.from({ length: dims }, () => {
    const val = rng() * 2 - 1;
    return val === 0 ? 0 : val;
  });
}

function isoAt(step: number, offsetSeconds = 0): string {
  const baseMs = Date.UTC(2026, 0, 1, 0, 0, 0);
  return new Date(baseMs + step * 300_000 + offsetSeconds * 1000).toISOString();
}

function makeEvent(
  state: Pick<Playthrough, "id" | "branchId">,
  overrides: Partial<MemoryEvent> & {
    id: string;
    turn: number;
    summary: string;
  },
): MemoryEvent {
  return {
    playthroughId: state.id,
    branchId: state.branchId,
    type: "story",
    importance: 2,
    tags: [],
    createdAt: isoAt(overrides.turn, 2),
    ...overrides,
  };
}

function makeMessage(
  id: string,
  role: ChatMessage["role"],
  content: string,
  turn: number,
  extra?: Partial<ChatMessage>,
): ChatMessage {
  return {
    id,
    role,
    content,
    turn,
    createdAt: isoAt(turn, role === "user" ? 0 : 1),
    ...extra,
  };
}

describe("memory retrieval, rotation, and timeline isolation", () => {
  it("cosineSimilarity handles empty, mismatched, zero/-0, orthogonal, opposite, and parallel vectors", () => {
    // Empty and mismatched vectors
    expect(cosineSimilarity([], [])).toBe(0);
    expect(cosineSimilarity([], [1, 2])).toBe(0);
    expect(cosineSimilarity([1, 2], [])).toBe(0);
    expect(cosineSimilarity([1, 2], [1, 2, 3])).toBe(0);

    // Zero and signed-zero vectors
    expect(cosineSimilarity([0, 0], [1, 2])).toBe(0);
    expect(cosineSimilarity([-0, 0], [0, -0])).toBe(0);
    expect(cosineSimilarity([-0, 0], [1, 1])).toBe(0);

    // Orthogonal, opposite, and parallel vectors
    expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0, 10);
    expect(cosineSimilarity([3, -4], [-3, 4])).toBeCloseTo(-1, 10);
    expect(cosineSimilarity([2, 4, 6], [1, 2, 3])).toBeCloseTo(1, 10);
  });

  it("BUG-024: cosineSimilarity handles extreme magnitudes without NaN overflow and guards NaN components", () => {
    // Extreme magnitudes overflow dot/normA/normB to Infinity -> Infinity/Infinity = NaN
    const extremeSim = cosineSimilarity([1e200, 1e200], [1e200, 1e200]);
    expect(Number.isFinite(extremeSim)).toBe(true);
    expect(extremeSim).toBeCloseTo(1, 5);

    // NaN components propagate NaN instead of returning finite 0
    const nanSim = cosineSimilarity([1, Number.NaN], [1, 0]);
    expect(Number.isFinite(nanSim)).toBe(true);
    expect(nanSim).toBe(0);
  });

  it("retrieveMemoriesVector enforces vector boost from compressed layer, keyword scoring hierarchy, exact 800-token cutoff, and 64-dim scale invariance", () => {
    // 1. Empty events -> ""
    const emptyState = createInitialPlaythrough("Empty Memories");
    expect(retrieveMemoriesVector(emptyState, [1, 0, 0])).toBe("");

    // 2. Compressed-layer event with matching query embedding outranks live orthogonal event
    const layerState = createInitialPlaythrough("Layer Ranking");
    layerState.memoryLayers = {
      recent: [],
      compressed: [
        makeEvent(layerState, {
          id: "evt_comp_match",
          turn: 1,
          importance: 2,
          summary: "Compressed memory match",
          embedding: [1, 0, 0],
        }),
      ],
    };
    layerState.memoryEvents = [
      makeEvent(layerState, {
        id: "evt_live_ortho",
        turn: 1,
        importance: 2,
        summary: "Live orthogonal event",
        embedding: [0, 1, 0],
      }),
    ];
    const layerOutput = retrieveMemoriesVector(layerState, [1, 0, 0]);
    expect(layerOutput).toContain("RELEVANT MEMORIES:");
    expect(layerOutput.indexOf("Compressed memory match")).toBeLessThan(
      layerOutput.indexOf("Live orthogonal event"),
    );

    // 3. Keyword scoring hierarchy: active (+8+3+6) > active untagged (+8+3) > inactive (+8) > baseline (+0)
    const keywordState = createInitialPlaythrough("Keyword Hierarchy");
    const activeChar = keywordState.characters[0];
    const inactiveChar = {
      ...activeChar,
      id: "inst_inactive_bram",
      name: "Bram",
    };
    keywordState.characters = [activeChar, inactiveChar];
    keywordState.activeCharacters = [activeChar.id];
    keywordState.memoryEvents = [
      makeEvent(keywordState, {
        id: "evt_base",
        turn: 1,
        importance: 1,
        summary: "Baseline memory entry",
        tags: [],
      }),
      makeEvent(keywordState, {
        id: "evt_inactive",
        turn: 1,
        importance: 1,
        summary: "Inactive character entry",
        characterInstanceId: inactiveChar.id,
        tags: [],
      }),
      makeEvent(keywordState, {
        id: "evt_active_untagged",
        turn: 1,
        importance: 1,
        summary: "Active untagged entry",
        characterInstanceId: activeChar.id,
        tags: [],
      }),
      makeEvent(keywordState, {
        id: "evt_active_tagged",
        turn: 1,
        importance: 1,
        summary: "Active tagged entry",
        characterInstanceId: activeChar.id,
        tags: [activeChar.name.toUpperCase()],
      }),
    ];
    const keywordOutput = retrieveMemoriesVector(keywordState, []);
    const idxTagged = keywordOutput.indexOf("Active tagged entry");
    const idxUntagged = keywordOutput.indexOf("Active untagged entry");
    const idxInactive = keywordOutput.indexOf("Inactive character entry");
    const idxBase = keywordOutput.indexOf("Baseline memory entry");
    expect(idxTagged).toBeGreaterThan(-1);
    expect(idxTagged).toBeLessThan(idxUntagged);
    expect(idxUntagged).toBeLessThan(idxInactive);
    expect(idxInactive).toBeLessThan(idxBase);

    // 4. Exact 800-token word-budget boundary: 197 words (798 <= 800) included vs 198 words (802 > 800) excluded
    const boundaryState197 = createInitialPlaythrough("Budget 197");
    const summary197 = Array.from({ length: 197 }, (_, i) => `w${i}`).join(" ");
    boundaryState197.memoryEvents = [
      makeEvent(boundaryState197, {
        id: "evt_197",
        turn: 1,
        importance: 3,
        summary: summary197,
      }),
    ];
    const out197 = retrieveMemoriesVector(boundaryState197, []);
    expect(out197).toContain("RELEVANT MEMORIES:");
    expect(out197).toContain(summary197);

    const boundaryState198 = createInitialPlaythrough("Budget 198");
    const summary198 = Array.from({ length: 198 }, (_, i) => `w${i}`).join(" ");
    boundaryState198.memoryEvents = [
      makeEvent(boundaryState198, {
        id: "evt_198",
        turn: 1,
        importance: 3,
        summary: summary198,
      }),
    ];
    expect(retrieveMemoriesVector(boundaryState198, [])).toBe("");

    // 5. 64-dim seeded vectors obey budget cap and yield identical ordering under 2x and 5x scaling
    const rng = mulberry32(42);
    const query64 = seededVector(64, rng);
    const vecState = createInitialPlaythrough("64-Dim Scale Invariance");
    const paddingWords = Array.from({ length: 14 }, (_, w) => `tok${w}`).join(
      " ",
    );
    // Each summary is 15 words -> 15 * 4 + 10 = 70 tokens; max 11 fit in 800 tokens (770 <= 800)
    vecState.memoryEvents = Array.from({ length: 25 }, (_, i) =>
      makeEvent(vecState, {
        id: `evt_64_${i}`,
        turn: i + 1,
        importance: (i % 5) + 1,
        summary: `VecEvent${i} ${paddingWords}`,
        embedding: seededVector(64, rng),
      }),
    );

    const out1x = retrieveMemoriesVector(vecState, query64);
    const out2x = retrieveMemoriesVector(
      vecState,
      query64.map((v) => v * 2),
    );
    const out5x = retrieveMemoriesVector(
      vecState,
      query64.map((v) => v * 5),
    );

    const selectedLines = out1x.split("\n").slice(1);
    expect(selectedLines).toHaveLength(11);
    expect(out2x).toBe(out1x);
    expect(out5x).toBe(out1x);
  });

  it("rotateMemoryEvents enforces 59->60 boundary, 3-layer ID-collision cap, 55-milestone cap, and 6-epoch 360-event soak immutability", () => {
    expect(MEMORY_ROTATION_THRESHOLD).toBe(60);
    expect(COMPRESSED_EVENT_CAP).toBe(50);
    expect(MILESTONE_IMPORTANCE_FLOOR).toBe(4);

    // 1. 59 -> 60 boundary
    const state59 = createInitialPlaythrough("Boundary 59");
    state59.memoryEvents = Array.from({ length: 59 }, (_, i) =>
      makeEvent(state59, {
        id: `evt_b_${i}`,
        turn: i + 1,
        importance: 3,
        summary: `Event ${i + 1}`,
      }),
    );
    const unchanged = rotateMemoryEvents(state59);
    expect(unchanged).toBe(state59);

    const state60: Playthrough = {
      ...state59,
      memoryEvents: [
        ...state59.memoryEvents,
        makeEvent(state59, {
          id: "evt_b_59",
          turn: 60,
          importance: 3,
          summary: "Event 60",
        }),
      ],
    };
    const rotated60 = rotateMemoryEvents(state60);
    expect(rotated60).not.toBe(state60);
    expect(rotated60.memoryEvents).toEqual([]);
    expect(rotated60.memoryLayers?.recent).toEqual([]);
    expect(rotated60.memoryLayers?.compressed).toHaveLength(
      COMPRESSED_EVENT_CAP,
    );

    // 2. 3-layer ID collisions collapsing to <= 50 unique events keeps all unique with live winning
    const collisionState = createInitialPlaythrough("Collision Cap");
    collisionState.memoryLayers = {
      compressed: Array.from({ length: 20 }, (_, i) =>
        makeEvent(collisionState, {
          id: `col_${i}`,
          turn: i + 1,
          importance: 4,
          summary: `compressed_${i}`,
        }),
      ),
      recent: Array.from({ length: 20 }, (_, i) =>
        makeEvent(collisionState, {
          id: `col_${i + 10}`,
          turn: i + 11,
          importance: 4,
          summary: `recent_${i + 10}`,
        }),
      ),
    };
    // 25 unique live IDs (col_15..col_39) + 35 repeats = 60 live events -> 40 total unique IDs (<= 50)
    const uniqueLive = Array.from({ length: 25 }, (_, i) =>
      makeEvent(collisionState, {
        id: `col_${i + 15}`,
        turn: i + 16,
        importance: 4,
        summary: `live_${i + 15}`,
      }),
    );
    const duplicateLive = Array.from({ length: 35 }, (_, k) => {
      const targetIdx = 25 + (k % 15);
      return makeEvent(collisionState, {
        id: `col_${targetIdx}`,
        turn: targetIdx + 1,
        importance: 4,
        summary: `live_${targetIdx}`,
      });
    });
    collisionState.memoryEvents = [...uniqueLive, ...duplicateLive];

    const rotatedCollision = rotateMemoryEvents(collisionState);
    const compressedCollision = rotatedCollision.memoryLayers!.compressed;
    expect(rotatedCollision.memoryEvents).toEqual([]);
    expect(rotatedCollision.memoryLayers?.recent).toEqual([]);
    expect(compressedCollision).toHaveLength(40);
    const byId = new Map(compressedCollision.map((e) => [e.id, e]));
    expect(byId.get("col_0")?.summary).toBe("compressed_0");
    expect(byId.get("col_12")?.summary).toBe("recent_12");
    expect(byId.get("col_17")?.summary).toBe("live_17");
    expect(byId.get("col_24")?.summary).toBe("live_24");
    expect(byId.get("col_35")?.summary).toBe("live_35");

    // 3. 55 milestones (importance >= 4) + 10 routine (importance < 4) -> newest 50 milestones chronologically, 0 routine
    const milestoneState = createInitialPlaythrough("Milestone Priority");
    const routineTurns = new Set([2, 8, 14, 20, 26, 32, 38, 44, 50, 56]);
    milestoneState.memoryEvents = Array.from({ length: 65 }, (_, idx) => {
      const turn = idx + 1;
      const isRoutine = routineTurns.has(turn);
      return makeEvent(milestoneState, {
        id: `evt_ms_${turn}`,
        turn,
        importance: isRoutine ? 3 : 4,
        summary: `${isRoutine ? "Routine" : "Milestone"} at turn ${turn}`,
      });
    });
    const rotatedMilestones = rotateMemoryEvents(milestoneState);
    const keptMilestones = rotatedMilestones.memoryLayers!.compressed;
    expect(keptMilestones).toHaveLength(50);
    expect(
      keptMilestones.every((e) => e.importance >= MILESTONE_IMPORTANCE_FLOOR),
    ).toBe(true);
    const allMilestoneTurns = Array.from({ length: 65 }, (_, i) => i + 1).filter(
      (t) => !routineTurns.has(t),
    );
    expect(keptMilestones.map((e) => e.turn)).toEqual(
      allMilestoneTurns.slice(-50),
    );

    // 4. 6 consecutive rotation epochs (360 seeded events) soak + immutability
    const rng = mulberry32(42);
    let soakState = createInitialPlaythrough("6-Epoch Soak");
    let firstEpochInput: Playthrough | null = null;
    let firstEpochFrozen: Playthrough | null = null;

    for (let epoch = 0; epoch < 6; epoch++) {
      const batch = Array.from({ length: 60 }, (_, idx) => {
        const turn = epoch * 60 + idx + 1;
        return makeEvent(soakState, {
          id: `soak_e${epoch}_${idx}`,
          turn,
          importance: Math.floor(rng() * 5) + 1,
          summary: `Soak event turn ${turn}`,
        });
      });

      const epochInput: Playthrough = {
        ...soakState,
        memoryEvents: batch,
      };
      const frozenInput = structuredClone(epochInput);
      const originalEventsRef = epochInput.memoryEvents;
      const originalEventsCopy = structuredClone(batch);

      if (epoch === 0) {
        firstEpochInput = epochInput;
        firstEpochFrozen = structuredClone(epochInput);
      }

      const epochRotated = rotateMemoryEvents(epochInput);

      expect(epochRotated).not.toBe(epochInput);
      expect(epochInput).toEqual(frozenInput);
      expect(epochInput.memoryEvents).toBe(originalEventsRef);
      expect(epochInput.memoryEvents).toEqual(originalEventsCopy);
      expect(epochRotated.memoryEvents).toEqual([]);
      expect(epochRotated.memoryLayers?.recent).toEqual([]);

      const compressed = epochRotated.memoryLayers!.compressed;
      expect(compressed).toHaveLength(COMPRESSED_EVENT_CAP);
      for (let i = 1; i < compressed.length; i++) {
        expect(compressed[i].turn).toBeGreaterThanOrEqual(
          compressed[i - 1].turn,
        );
      }

      soakState = epochRotated;
    }

    expect(firstEpochInput).toEqual(firstEpochFrozen);
  });

  it("buildFleshOutStoryContext honors chapter, recent, and timeline scopes, hidden exclusion, 12k char cap, and storyMetaSummaries precedence", () => {
    const base = createInitialPlaythrough("FleshOut Context");
    const targetChar = {
      ...base.characters[0],
      name: "Lyra",
      description: "An observant harbor scout.",
      storyRole: "Ally",
    };
    base.characters = [targetChar];
    base.activeCharacters = [targetChar.id];
    base.lorebookIds = [];

    const makeChapter = (n: number): Chapter => ({
      id: `ch_${n}`,
      name: `Chapter ${n}`,
      shortDescription: `Summary of chapter ${n}`,
      fullSummary: `Full summary of chapter ${n}`,
      turnRange: { start: (n - 1) * 3 + 1, end: n * 3 },
      messageIds: [],
      memoryEventIds: [],
      createdAt: isoAt(n * 3),
    });

    // 1. storyMetaSummaries produces "Earlier Story Summary:" and suppresses "Recent Story Chapters:"
    const metaState: Playthrough = {
      ...structuredClone(base),
      chapters: [makeChapter(1), makeChapter(2), makeChapter(3), makeChapter(4)],
      storyMetaSummaries: [
        {
          id: "mch_1",
          chapterIds: ["ch_1", "ch_2"],
          turnRange: { start: 1, end: 6 },
          summary: "Older meta digest",
          createdAt: isoAt(6),
          updatedAt: isoAt(6),
        },
        {
          id: "mch_2",
          chapterIds: ["ch_1", "ch_2", "ch_3"],
          turnRange: { start: 1, end: 9 },
          summary: "Latest consolidated arc summary.",
          createdAt: isoAt(9),
          updatedAt: isoAt(9),
        },
      ],
    };
    const metaContext = buildFleshOutStoryContext(metaState, targetChar);
    expect(metaContext).toContain(
      "Earlier Story Summary:\nLatest consolidated arc summary.",
    );
    expect(metaContext).not.toContain("Recent Story Chapters:");

    // 2. Without metas, chapters produces "Recent Story Chapters:" (last 3 only)
    const chaptersOnlyState: Playthrough = {
      ...structuredClone(base),
      chapters: [makeChapter(1), makeChapter(2), makeChapter(3), makeChapter(4)],
      storyMetaSummaries: [],
    };
    const chaptersContext = buildFleshOutStoryContext(
      chaptersOnlyState,
      targetChar,
    );
    expect(chaptersContext).toContain("Recent Story Chapters:");
    expect(chaptersContext).not.toContain("Earlier Story Summary:");
    expect(chaptersContext).not.toContain("Chapter 1:");
    expect(chaptersContext).toContain("- Chapter 2:");
    expect(chaptersContext).toContain("- Chapter 3:");
    expect(chaptersContext).toContain("- Chapter 4:");

    // 3. scope: "chapter" filters !hidden && turn >= currentChapterStartedAtTurn & enforces 12,000-char cap keeping newest whole messages
    const msgDropOld = "OLD_DROP_" + "a".repeat(91); // 100 chars
    const msgKeepMid = "MID_KEEP_" + "b".repeat(5991); // 6000 chars
    const msgKeepNew = "NEW_KEEP_" + "c".repeat(5991); // 6000 chars (6000 + 6000 = 12000 <= 12000; + 100 > 12000)
    const chapterScopeState: Playthrough = {
      ...structuredClone(base),
      currentChapterStartedAtTurn: 5,
      messages: [
        makeMessage("m_prev", "assistant", "Prior chapter message", 4),
        makeMessage("m_hidden", "user", "Hidden chapter instruction", 5, {
          hidden: true,
        }),
        makeMessage("m_old", "user", msgDropOld, 5),
        makeMessage("m_mid", "assistant", msgKeepMid, 6),
        makeMessage("m_new", "user", msgKeepNew, 7),
      ],
    };
    const chapterScopeCtx = buildFleshOutStoryContext(
      chapterScopeState,
      targetChar,
      4000,
      { scope: "chapter" },
    );
    expect(chapterScopeCtx).toContain("Current Chapter Dialogue & Scene Transcript:");
    expect(chapterScopeCtx).not.toContain("Prior chapter message");
    expect(chapterScopeCtx).not.toContain("Hidden chapter instruction");
    expect(chapterScopeCtx).not.toContain("OLD_DROP_");
    expect(chapterScopeCtx).toContain(msgKeepMid);
    expect(chapterScopeCtx).toContain(msgKeepNew);

    // 4. scope: "chapter" falls back to last 8 non-hidden when current chapter has no visible messages
    const pad2 = (n: number) => String(n).padStart(2, "0");
    const fallbackMessages: ChatMessage[] = Array.from(
      { length: 10 },
      (_, idx) =>
        makeMessage(
          `fb_${idx + 1}`,
          idx % 2 === 0 ? "user" : "assistant",
          `FallbackMsg_${pad2(idx + 1)}`,
          idx + 1,
        ),
    );
    fallbackMessages.push(
      makeMessage("fb_hidden", "user", "FallbackHiddenInstruction", 100, {
        hidden: true,
      }),
    );
    const fallbackState: Playthrough = {
      ...structuredClone(base),
      currentChapterStartedAtTurn: 100,
      messages: fallbackMessages,
    };
    const fallbackCtx = buildFleshOutStoryContext(
      fallbackState,
      targetChar,
      4000,
      { scope: "chapter" },
    );
    expect(fallbackCtx).not.toContain("FallbackMsg_01");
    expect(fallbackCtx).not.toContain("FallbackMsg_02");
    expect(fallbackCtx).not.toContain("FallbackHiddenInstruction");
    for (let i = 3; i <= 10; i++) {
      expect(fallbackCtx).toContain(`FallbackMsg_${pad2(i)}`);
    }

    // 5. scope: "recent" honors recentCount and skips hidden messages
    const recentState: Playthrough = {
      ...structuredClone(base),
      messages: [
        makeMessage("r1", "user", "RecentVisible_1", 1),
        makeMessage("r2", "assistant", "RecentVisible_2", 2),
        makeMessage("r3", "user", "RecentHidden_Skip", 3, { hidden: true }),
        makeMessage("r4", "assistant", "RecentVisible_3", 4),
        makeMessage("r5", "user", "RecentVisible_4", 5),
      ],
    };
    const recentCtx = buildFleshOutStoryContext(recentState, targetChar, 4000, {
      scope: "recent",
      recentCount: 3,
    });
    expect(recentCtx).toContain("Recent Scene Transcript:");
    expect(recentCtx).not.toContain("RecentVisible_1");
    expect(recentCtx).not.toContain("RecentHidden_Skip");
    expect(recentCtx).toContain("RecentVisible_2");
    expect(recentCtx).toContain("RecentVisible_3");
    expect(recentCtx).toContain("RecentVisible_4");

    // 6. scope: "timeline" pulls from getAllMemoryEvents (including compressed), matches importance >= 3 or case-insensitive char name in tags/summary, and caps at last 15
    const timelineState: Playthrough = {
      ...structuredClone(base),
      memoryLayers: {
        recent: [],
        compressed: [
          ...Array.from({ length: 12 }, (_, idx) =>
            makeEvent(base, {
              id: `tl_comp_${idx + 1}`,
              turn: idx + 1,
              importance: 3,
              summary: `CompressedHighlight_${pad2(idx + 1)}`,
            }),
          ),
          makeEvent(base, {
            id: "tl_skip_low",
            turn: 13,
            importance: 2,
            tags: ["weather"],
            summary: "Unrelated drizzle over docks",
          }),
        ],
      },
      memoryEvents: [
        makeEvent(base, {
          id: "tl_tag_match",
          turn: 14,
          importance: 1,
          tags: ["lYrA"],
          summary: "Low-importance tag highlight",
        }),
        makeEvent(base, {
          id: "tl_summary_match",
          turn: 15,
          importance: 2,
          tags: [],
          summary: "Someone whispered about lyra near the pier",
        }),
        ...Array.from({ length: 4 }, (_, idx) =>
          makeEvent(base, {
            id: `tl_live_${idx + 1}`,
            turn: 16 + idx,
            importance: 4,
            summary: `LiveHighlight_${idx + 1}`,
          }),
        ),
        makeEvent(base, {
          id: "tl_skip_live_low",
          turn: 20,
          importance: 1,
          tags: ["misc"],
          summary: "Quiet gull on a piling",
        }),
      ],
    };
    const timelineCtx = buildFleshOutStoryContext(
      timelineState,
      targetChar,
      4000,
      { scope: "timeline" },
    );
    expect(timelineCtx).toContain("Story Timeline Highlights:");
    // 12 compressed matching + 6 live matching = 18 matching -> last 15 kept (tl_comp_1..3 dropped)
    expect(timelineCtx).not.toContain("CompressedHighlight_01");
    expect(timelineCtx).not.toContain("CompressedHighlight_02");
    expect(timelineCtx).not.toContain("CompressedHighlight_03");
    expect(timelineCtx).toContain("CompressedHighlight_04");
    expect(timelineCtx).toContain("CompressedHighlight_12");
    expect(timelineCtx).toContain("Low-importance tag highlight");
    expect(timelineCtx).toContain("Someone whispered about lyra near the pier");
    expect(timelineCtx).toContain("LiveHighlight_4");
    expect(timelineCtx).not.toContain("Unrelated drizzle over docks");
    expect(timelineCtx).not.toContain("Quiet gull on a piling");

    const highlightSection = timelineCtx
      .split("Story Timeline Highlights:\n")[1]
      .split("\n\n")[0];
    expect(highlightSection.split("\n")).toHaveLength(15);
    expect(getAllMemoryEvents(timelineState)).toHaveLength(20);
  });

  function buildRotatedSeedPlaythrough(dataDir: string): {
    pt: Playthrough;
    expectedEmbeddings: Map<number, number[]>;
  } {
    const seed: ScenarioSeed = {
      character: {
        name: "Lyra",
        content: "[Role]: Harbor Guide\n[Traits]: Sharp-eyed",
      },
      startingWorldState: [
        { name: "Dawn", description: "First light over the stone quay." },
      ],
      items: [
        {
          id: "item_compass",
          name: "Brass Compass",
          type: "tool",
          description: "Always points north.",
          quantity: 1,
        },
      ],
      additionalCharacters: [],
      openingText: "Mist curls across the harbor stones.",
    };

    let pt = createPlaythroughFromSeedRecord(
      dataDir,
      "Seed Rotation Journey",
      seed,
      undefined,
      undefined,
      [],
      "Harbor mystery",
      true,
      true,
    );
    updatePlaythroughRecord(dataDir, pt);

    const expectedEmbeddings = new Map<number, number[]>();

    for (let t = 1; t <= 60; t++) {
      const snapshot = takeTurnSnapshot(pt);
      const userId = `msg_u_${t}`;
      const assistantId = `msg_a_${t}`;

      pt.messages.push(
        makeMessage(userId, "user", `Player turn ${t} action`, t),
        makeMessage(assistantId, "assistant", `Story turn ${t} outcome`, t),
      );
      pt.turn = t;
      pt.snapshots = { ...(pt.snapshots ?? {}), [assistantId]: snapshot };

      const emb = seededVector(16, mulberry32(1000 + t));
      expectedEmbeddings.set(t, emb);

      pt.memoryEvents.push(
        makeEvent(pt, {
          id: `evt_seed_${t}`,
          turn: t,
          importance: 4,
          summary: `Seed milestone event at turn ${t}`,
          tags: ["harbor"],
          ...(t <= 3 ? { chapterId: "ch_1" } : {}),
          embedding: emb,
        }),
      );

      if (t === 3) {
        for (const m of pt.messages) {
          if (m.turn !== undefined && m.turn >= 1 && m.turn <= 3) {
            m.chapterId = "ch_1";
            m.hidden = true;
          }
        }
        pt.chapters = [
          {
            id: "ch_1",
            name: "Harbor Arrival",
            shortDescription: "First three turns at the quay.",
            fullSummary: "Lyra met the player at dawn on the quay.",
            turnRange: { start: 1, end: 3 },
            messageIds: [
              "msg_u_1",
              "msg_a_1",
              "msg_u_2",
              "msg_a_2",
              "msg_u_3",
              "msg_a_3",
            ],
            memoryEventIds: ["evt_seed_1", "evt_seed_2", "evt_seed_3"],
            createdAt: isoAt(3, 5),
          },
        ];
        pt.currentChapterStartedAtTurn = 4;
      }

      if (t < 60) {
        expect(rotateMemoryEvents(pt)).toBe(pt);
      } else {
        pt = rotateMemoryEvents(pt);
      }
    }

    expect(pt.memoryEvents).toEqual([]);
    expect(pt.memoryLayers?.compressed).toHaveLength(COMPRESSED_EVENT_CAP);
    updatePlaythroughRecord(dataDir, pt);

    return { pt, expectedEmbeddings };
  }

  it("seed playthrough crossing rotation threshold preserves rotated embeddings across disk round-trip", () => {
    const dataDir = createTempDataDir();
    const { pt, expectedEmbeddings } = buildRotatedSeedPlaythrough(dataDir);

    // Reload from disk (runs repairMemoryEventTurns) and verify JSON round-trip preserves embeddings
    const reloaded = getPlaythroughRecord(dataDir, pt.id);
    expect(reloaded).not.toBeNull();
    const compressed = reloaded!.memoryLayers?.compressed ?? [];
    expect(compressed).toHaveLength(COMPRESSED_EVENT_CAP);
    expect(compressed.map((e) => e.turn)).toEqual(
      Array.from({ length: 50 }, (_, i) => i + 11),
    );
    for (const ev of compressed) {
      expect(ev.embedding).toBeDefined();
      expect(ev.embedding).toHaveLength(16);
      const expected = expectedEmbeddings.get(ev.turn)!;
      for (let d = 0; d < 16; d++) {
        expect(ev.embedding![d]).toBeCloseTo(expected[d], 10);
      }
    }
  });

  it("BUG-022: createPlaythroughFromSeed initializes memoryLayers so branching/reverting across turn-60 rotation isolates compressed events", () => {
    const dataDir = createTempDataDir();
    const { pt } = buildRotatedSeedPlaythrough(dataDir);

    // Branching at Turn 2 message must NOT leak Turn 60 rotated compressed events
    const branched = branchPlaythroughRecord(
      dataDir,
      pt.id,
      "msg_a_2",
      "Early Branch",
    );
    expect(branched).not.toBeNull();
    expect(branched!.turn).toBe(2);
    expect(branched!.memoryEvents.every((e) => e.turn <= 2)).toBe(true);
    const branchedCompressed = branched!.memoryLayers?.compressed ?? [];
    expect(branchedCompressed.filter((e) => e.turn > 2)).toHaveLength(0);

    // Reverting to ch_1 (turns 1..3) must NOT leak Turn 60 rotated compressed events
    const reverted = revertAction(dataDir, pt.id, {
      kind: "chapter",
      chapterId: "ch_1",
    });
    expect(reverted.ok).toBe(true);
    if (!reverted.ok) throw new Error(reverted.error);
    expect(reverted.state.turn).toBe(3);
    expect(reverted.state.memoryEvents.every((e) => e.turn <= 3)).toBe(true);
    const revertedCompressed = reverted.state.memoryLayers?.compressed ?? [];
    expect(revertedCompressed.filter((e) => e.turn > 3)).toHaveLength(0);
  });
});
