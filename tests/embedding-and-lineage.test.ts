import { describe, expect, it } from "vitest";
import {
  resolveActiveEmbeddingModel,
  type EmbeddingRegistryLike,
} from "../src/engine/embeddingModel";
import {
  buildTimelineGraphNodes,
  isTimelineBranchPlaythrough,
  resolveTimelineLineage,
} from "../src/engine/timelineLineage";
import { getAllMemoryEvents } from "../src/engine/contextBudgeting";
import {
  computeVectorCoverage,
  filterChapterEventGroups,
  groupEventsByChapter,
} from "../src/client/engine/journalEvents";
import type { MemoryEvent, Playthrough } from "../src/schemas";

const DEFAULT_TIMESTAMP = "2026-01-01T00:00:00.000Z";

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle<T>(items: readonly T[], rng: () => number): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = copy[i];
    copy[i] = copy[j];
    copy[j] = tmp;
  }
  return copy;
}

function isoAt(secondsOffset: number): string {
  return new Date(Date.UTC(2026, 0, 1, 0, 0, secondsOffset)).toISOString();
}

function makePlaythrough(overrides: Partial<Playthrough> = {}): Playthrough {
  const id = overrides.id ?? "pt_default";
  return {
    schemaVersion: 2,
    id,
    name: overrides.name ?? id,
    branchId: overrides.branchId ?? `br_${id}`,
    turn: 1,
    worldState: [],
    playerCharacter: {
      name: "Traveler",
      description: "",
      bodyType: "",
      appearance: "",
      clothing: [],
      conditions: [],
      flags: [],
    },
    characters: [],
    activeCharacters: [],
    characterTemplates: [],
    inventory: [],
    memoryEvents: [],
    messages: [],
    lorebookIds: [],
    chapters: [],
    storyMetaSummaries: [],
    currentChapterStartedAtTurn: 1,
    createdAt: DEFAULT_TIMESTAMP,
    updatedAt: DEFAULT_TIMESTAMP,
    ...overrides,
  };
}

function makeEvent(overrides: Partial<MemoryEvent> = {}): MemoryEvent {
  const id = overrides.id ?? "evt_default";
  return {
    id,
    playthroughId: "pt_soak",
    branchId: "br_soak",
    turn: 1,
    type: "scene",
    summary: `Event ${id}`,
    importance: 3,
    tags: [],
    createdAt: DEFAULT_TIMESTAMP,
    ...overrides,
  };
}

describe("embeddingModel and timelineLineage and journalEvents", () => {
  const embeddingCases: ReadonlyArray<{
    label: string;
    registry: EmbeddingRegistryLike | null | undefined;
    expected: string | null;
  }> = [
    {
      label: "null registry",
      registry: null,
      expected: null,
    },
    {
      label: "undefined registry",
      registry: undefined,
      expected: null,
    },
    {
      label: "empty string embeddingTextProviderId ignores activeTextProviderId",
      registry: {
        activeTextProviderId: "conn_text",
        embeddingTextProviderId: "",
        connections: [{ id: "conn_text", kind: "text", model: "story-v1" }],
      } as EmbeddingRegistryLike,
      expected: null,
    },
    {
      label: "null embeddingTextProviderId ignores activeTextProviderId",
      registry: {
        activeTextProviderId: "conn_text",
        embeddingTextProviderId: null,
        connections: [{ id: "conn_text", kind: "text", model: "story-v1" }],
      } as EmbeddingRegistryLike,
      expected: null,
    },
    {
      label: "undefined embeddingTextProviderId ignores activeTextProviderId",
      registry: {
        activeTextProviderId: "conn_text",
        embeddingTextProviderId: undefined,
        connections: [{ id: "conn_text", kind: "text", model: "story-v1" }],
      } as EmbeddingRegistryLike,
      expected: null,
    },
    {
      label: "image connection returns null even when embeddingModel is set",
      registry: {
        embeddingTextProviderId: "conn_img",
        embeddingModel: "text-embedding-3-small",
        connections: [{ id: "conn_img", kind: "image", model: "sdxl-1" }],
      },
      expected: null,
    },
    {
      label: "dangling provider id returns null",
      registry: {
        embeddingTextProviderId: "conn_missing",
        embeddingModel: "text-embedding-3-small",
        connections: [{ id: "conn_text", kind: "text", model: "story-v1" }],
      },
      expected: null,
    },
    {
      label: "trims explicit embeddingModel on text connection",
      registry: {
        embeddingTextProviderId: "conn_text",
        embeddingModel: "  text-embedding-3-small  ",
        connections: [{ id: "conn_text", kind: "text", model: "story-v1" }],
      },
      expected: "text-embedding-3-small",
    },
    {
      label: "falls back to connection model when embeddingModel is whitespace",
      registry: {
        embeddingTextProviderId: "conn_text",
        embeddingModel: "   \t\n  ",
        connections: [
          { id: "conn_text", kind: "text", model: "conn-embed-v2" },
        ],
      },
      expected: "conn-embed-v2",
    },
    {
      label: "returns null when embeddingModel is whitespace and connection model is empty",
      registry: {
        embeddingTextProviderId: "conn_text",
        embeddingModel: "   ",
        connections: [{ id: "conn_text", kind: "text", model: "" }],
      },
      expected: null,
    },
  ];

  it.each(embeddingCases)(
    "resolveActiveEmbeddingModel_BoundaryMatrix_HandlesNullImageDanglingTrimAndFallback — $label",
    ({ registry, expected }) => {
      // Arrange / Act
      const actual = resolveActiveEmbeddingModel(registry);

      // Assert
      expect(actual).toBe(expected);
    },
  );

  // Regression guard for BUG-198: whitespace-only conn.model trims to null
  it("resolveActiveEmbeddingModel_WhitespaceOnlyConnectionModel_ReturnsNull", () => {
    // Arrange
    const registry: EmbeddingRegistryLike = {
      embeddingTextProviderId: "conn_ws",
      embeddingModel: "   ",
      connections: [{ id: "conn_ws", kind: "text", model: "   " }],
    };

    // Act
    const actual = resolveActiveEmbeddingModel(registry);

    // Assert
    expect(actual).toBeNull();
  });

  const branchPredicateCases: ReadonlyArray<{
    label: string;
    record: Pick<
      Playthrough,
      "id" | "isTimelineBranch" | "parentBranchId" | "rootPlaythroughId"
    >;
    expected: boolean;
  }> = [
    {
      label: "clean root with no branch fields",
      record: { id: "pt_root" },
      expected: false,
    },
    {
      label: "self-rooted import",
      record: {
        id: "pt_import",
        rootPlaythroughId: "pt_import",
        isTimelineBranch: false,
        parentBranchId: undefined,
      },
      expected: false,
    },
    {
      label: "empty-string branch fields",
      record: {
        id: "pt_empty",
        rootPlaythroughId: "",
        parentBranchId: "",
        isTimelineBranch: false,
      },
      expected: false,
    },
    {
      label: "isTimelineBranch true alone",
      record: {
        id: "pt_flag",
        isTimelineBranch: true,
      },
      expected: true,
    },
    {
      label: "parentBranchId alone",
      record: {
        id: "pt_parent",
        parentBranchId: "branch_main",
      },
      expected: true,
    },
    {
      label: "rootPlaythroughId differing from id alone",
      record: {
        id: "pt_root_ref",
        rootPlaythroughId: "pt_other",
      },
      expected: true,
    },
  ];

  it.each(branchPredicateCases)(
    "isTimelineBranchPlaythrough_BoundaryMatrix_DistinguishesSelfRootedImportsFromTrueBranches — $label",
    ({ record, expected }) => {
      // Arrange / Act
      const actual = isTimelineBranchPlaythrough(record);

      // Assert
      expect(actual).toBe(expected);
    },
  );

  it("TimelineLineage_SelfRootedCollisionsAndDeepUnrootedChain_IsPermutationDeterministicAndConservesCounts", () => {
    // Arrange
    const chain: Playthrough[] = Array.from({ length: 120 }, (_, i) =>
      makePlaythrough({
        id: `pt_chain_${i}`,
        branchId: `br_chain_${i}`,
        rootPlaythroughId: undefined,
        isTimelineBranch: i > 0,
        parentBranchId: i > 0 ? `br_chain_${i - 1}` : undefined,
        createdFromTurn: i > 0 ? i : undefined,
        createdAt: isoAt(i),
        updatedAt: isoAt(i),
      }),
    );

    const collidingPairs = [0, 1].map((k) => {
      const child = makePlaythrough({
        id: `pt_child_${k}`,
        branchId: `br_collide_${k}`,
        parentBranchId: `br_collide_${k}`,
        rootPlaythroughId: `pt_self_${k}`,
        isTimelineBranch: true,
        createdFromTurn: 5,
        createdAt: isoAt(120 + k * 2),
        updatedAt: isoAt(120 + k * 2),
      });
      const selfRoot = makePlaythrough({
        id: `pt_self_${k}`,
        branchId: `br_collide_${k}`,
        rootPlaythroughId: `pt_self_${k}`,
        isTimelineBranch: false,
        parentBranchId: undefined,
        createdAt: isoAt(120 + k * 2 + 1),
        updatedAt: isoAt(120 + k * 2 + 1),
      });
      return { k, child, selfRoot };
    });

    const selfRootTurn0 = makePlaythrough({
      id: "pt_self_t0",
      branchId: "br_self_t0",
      rootPlaythroughId: "pt_self_t0",
      isTimelineBranch: false,
      parentBranchId: undefined,
      createdFromTurn: 0,
      createdAt: isoAt(124),
      updatedAt: isoAt(124),
    });
    const childRootOnlyTurn0 = makePlaythrough({
      id: "pt_child_t0",
      branchId: "br_child_t0",
      rootPlaythroughId: "pt_self_t0",
      parentBranchId: undefined,
      isTimelineBranch: true,
      createdFromTurn: 0,
      createdAt: isoAt(125),
      updatedAt: isoAt(125),
    });

    const dataset: Playthrough[] = [
      ...chain,
      ...collidingPairs.flatMap((pair) => [pair.child, pair.selfRoot]),
      selfRootTurn0,
      childRootOnlyTurn0,
    ];
    expect(dataset).toHaveLength(126);

    const rng = mulberry32(1337);
    let baselineSnapshot: {
      parentIds: Array<readonly [string, string | null]>;
      rootIds: Array<readonly [string, string]>;
      familyIds: Array<readonly [string, string[]]>;
      childrenCounts: Array<readonly [string, number]>;
      graphItems: Array<{
        id: string;
        parentId: string | null;
        edgeLabel: string | null;
        isActive: boolean;
        isSelected: boolean;
      }>;
    } | null = null;

    // Act / Assert
    for (let run = 0; run < 20; run++) {
      const permuted = shuffle(dataset, rng);
      const lineage = resolveTimelineLineage(permuted);
      const graph = buildTimelineGraphNodes(permuted, {
        activeId: "pt_child_0",
        selectedId: "pt_chain_119",
      });

      for (const { k, selfRoot, child } of collidingPairs) {
        expect(isTimelineBranchPlaythrough(selfRoot)).toBe(false);
        expect(isTimelineBranchPlaythrough(child)).toBe(true);
        expect(lineage.byBranchId.get(`br_collide_${k}`)?.id).toBe(selfRoot.id);
        expect(lineage.parentByPlaythroughId.get(child.id)?.id).toBe(
          selfRoot.id,
        );
        expect(lineage.rootByPlaythroughId.get(child.id)?.id).toBe(selfRoot.id);
      }

      expect(lineage.rootByPlaythroughId.get("pt_chain_119")?.id).toBe(
        "pt_chain_0",
      );

      let totalChildrenCount = 0;
      for (const count of lineage.childrenCountById.values()) {
        totalChildrenCount += count;
      }
      let definedParentCount = 0;
      for (const parent of lineage.parentByPlaythroughId.values()) {
        if (parent !== undefined) definedParentCount += 1;
      }
      expect(totalChildrenCount).toBe(definedParentCount);
      expect(graph.parentByChildId.size).toBe(definedParentCount);

      for (const [rootId, members] of lineage.familyByRootId.entries()) {
        expect(members[0]?.id).toBe(rootId);
      }

      const snapshot = {
        parentIds: [...lineage.parentByPlaythroughId.entries()]
          .map(([id, parent]) => [id, parent?.id ?? null] as const)
          .sort(([a], [b]) => a.localeCompare(b)),
        rootIds: [...lineage.rootByPlaythroughId.entries()]
          .map(([id, root]) => [id, root.id] as const)
          .sort(([a], [b]) => a.localeCompare(b)),
        familyIds: [...lineage.familyByRootId.entries()]
          .map(([rootId, members]) => [rootId, members.map((m) => m.id)] as const)
          .sort(([a], [b]) => a.localeCompare(b)),
        childrenCounts: [...lineage.childrenCountById.entries()].sort(
          ([a], [b]) => a.localeCompare(b),
        ),
        graphItems: graph.graphItems.map((item) => ({
          id: item.id,
          parentId: item.parentId,
          edgeLabel: item.edgeLabel ?? null,
          isActive: Boolean(item.isActive),
          isSelected: Boolean(item.isSelected),
        })),
      };

      if (baselineSnapshot === null) {
        baselineSnapshot = snapshot;
      } else {
        expect(snapshot).toEqual(baselineSnapshot);
      }
    }
  });

  it("JournalEvents_ThousandEventMixedLayerSoak_ConservesVectorAndGroupCountsWithOrderIndependence", () => {
    // Arrange
    const rng = mulberry32(7331);
    const chapters: Playthrough["chapters"] = Array.from(
      { length: 20 },
      (_, idx) => {
        const num = idx + 1;
        return {
          id: `ch_${num}`,
          name: `Chapter ${num}`,
          shortDescription: `Short ${num}`,
          fullSummary: `Full ${num}`,
          turnRange: { start: idx * 10 + 1, end: num * 10 },
          messageIds: [],
          memoryEventIds: [],
          createdAt: isoAt(num),
        };
      },
    );

    const storyMetaSummaries: Playthrough["storyMetaSummaries"] = [
      {
        id: "mch_1",
        chapterIds: Array.from({ length: 12 }, (_, idx) => `ch_${idx + 1}`),
        turnRange: { start: 1, end: 120 },
        summary: "Cumulative summary for chapters 1 through 12.",
        createdAt: isoAt(100),
        updatedAt: isoAt(100),
      },
    ];

    const compressed: MemoryEvent[] = [];
    const recent: MemoryEvent[] = [];
    const live: MemoryEvent[] = [];

    for (let i = 0; i < 1000; i++) {
      const id = `evt_${i}`;
      const bucket = i < 21 ? i : Math.floor(rng() * 21);
      const chapterId = bucket === 0 ? undefined : `ch_${bucket}`;
      const turn = 1 + Math.floor(rng() * 250);
      const importance = 1 + Math.floor(rng() * 5);
      const hasToken = rng() < 0.2;
      const summary = hasToken
        ? `Spotted the beacon signal ${i}`
        : `Logged lantern patrol ${i}`;
      const tags = hasToken ? ["beacon", `grp_${i % 5}`] : [`grp_${i % 5}`];
      const createdAt = isoAt(i);

      if (i < 100) {
        compressed.push(
          makeEvent({
            id,
            chapterId,
            turn,
            importance,
            summary: `stale compressed ${i}`,
            tags,
            embedding: [0.9],
            embeddingModel: "stale-compressed",
            createdAt,
          }),
        );
        recent.push(
          makeEvent({
            id,
            chapterId,
            turn,
            importance,
            summary: `stale recent ${i}`,
            tags,
            embedding: [0.8],
            embeddingModel: "stale-recent",
            createdAt,
          }),
        );
        live.push(
          makeEvent({
            id,
            chapterId,
            turn,
            importance,
            summary,
            tags,
            embedding: [0.1],
            embeddingModel: "embed-v2",
            createdAt,
          }),
        );
        continue;
      }

      const embedKind = Math.floor(rng() * 5);
      let embedding: number[] | undefined;
      let embeddingModel: string | undefined;
      switch (embedKind) {
        case 0:
          embedding = undefined;
          embeddingModel = undefined;
          break;
        case 1:
          embedding = [];
          embeddingModel = "embed-v2";
          break;
        case 2:
          embedding = [0.1];
          embeddingModel = "embed-v2";
          break;
        case 3:
          embedding = [0.2];
          embeddingModel = "embed-v1";
          break;
        default:
          embedding = [0.3];
          embeddingModel = undefined;
          break;
      }

      const event = makeEvent({
        id,
        chapterId,
        turn,
        importance,
        summary,
        tags,
        embedding,
        embeddingModel,
        createdAt,
      });

      const layerPick = i % 3;
      if (layerPick === 0) {
        compressed.push(event);
      } else if (layerPick === 1) {
        recent.push(event);
      } else {
        live.push(event);
      }
    }

    const pt = makePlaythrough({
      id: "pt_soak",
      branchId: "br_soak",
      chapters,
      storyMetaSummaries,
      memoryLayers: {
        compressed,
        recent,
      },
      memoryEvents: live,
    });

    // Act
    const all = getAllMemoryEvents(pt);
    const groups = groupEventsByChapter(pt);
    const coverage = computeVectorCoverage(all, "embed-v2");
    const paddedCoverage = computeVectorCoverage(all, "  embed-v2  ");
    const keywordNull = computeVectorCoverage(all, null);
    const keywordWhitespace = computeVectorCoverage(all, "   ");

    // Assert — deduplication & live-layer precedence
    expect(all).toHaveLength(1000);
    const byId = new Map(all.map((e) => [e.id, e]));
    for (let i = 0; i < 100; i++) {
      const winner = byId.get(`evt_${i}`);
      expect(winner?.embeddingModel).toBe("embed-v2");
      expect(winner?.embedding).toEqual([0.1]);
    }

    // Assert — chapter grouping, ordering, and count conservation
    const groupedTotal = groups.reduce((sum, g) => sum + g.events.length, 0);
    expect(groupedTotal).toBe(1000);
    expect(groups.map((g) => g.chapterId)).toEqual([
      null,
      "ch_20",
      "ch_19",
      "ch_18",
      "ch_17",
      "ch_16",
      "ch_15",
      "ch_14",
      "ch_13",
      "compacted",
    ]);
    for (const group of groups) {
      const events = group.events;
      for (let i = 0; i < events.length - 1; i++) {
        expect(events[i].turn).toBeGreaterThanOrEqual(events[i + 1].turn);
      }
    }

    // Assert — vector coverage conservation, trimming, and shuffle invariance
    expect(coverage.total).toBe(1000);
    expect(coverage.embedded + coverage.outdated + coverage.missing).toBe(1000);
    expect(coverage.embedded).toBeGreaterThan(0);
    expect(coverage.outdated).toBeGreaterThan(0);
    expect(coverage.missing).toBeGreaterThan(0);
    expect(coverage.mode).toBe("needs-backfill");
    expect(coverage).toEqual(paddedCoverage);

    for (let run = 0; run < 10; run++) {
      expect(computeVectorCoverage(shuffle(all, rng), "embed-v2")).toEqual(
        coverage,
      );
    }

    // Assert — keyword-only mode
    expect(keywordNull).toEqual(keywordWhitespace);
    expect(keywordNull.mode).toBe("keyword-only");
    expect(keywordNull.outdated).toBe(0);
    expect(keywordNull.embedded + keywordNull.missing).toBe(1000);
    expect(keywordNull.embedded).toBe(coverage.embedded + coverage.outdated);
    expect(keywordNull.missing).toBe(coverage.missing);

    // Assert — filterChapterEventGroups monotonicity across minImportance 0..5
    for (const query of ["", "beacon"]) {
      let previousCount = Number.POSITIVE_INFINITY;
      for (let minImportance = 0; minImportance <= 5; minImportance++) {
        const filtered = filterChapterEventGroups(groups, query, minImportance);
        const count = filtered.reduce((sum, g) => sum + g.events.length, 0);
        expect(count).toBeLessThanOrEqual(previousCount);
        if (minImportance === 0 && query === "") {
          expect(count).toBe(1000);
        }
        if (minImportance === 0 && query === "beacon") {
          expect(count).toBeGreaterThan(0);
          expect(count).toBeLessThan(1000);
        }
        if (minImportance > 0) {
          for (const g of filtered) {
            for (const e of g.events) {
              expect(e.importance).toBeGreaterThanOrEqual(minImportance);
            }
          }
        }
        previousCount = count;
      }
    }
  });
});
