import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import {
  createInitialPlaythrough,
  takeTurnSnapshot,
} from "../src/engine/engine";
import {
  buildTimelineGraphNodes,
  resolveTimelineLineage,
} from "../src/engine/timelineLineage";
import type { Playthrough } from "../src/schemas";
import { playthroughRoutes } from "../src/server/routes/playthroughs";
import {
  branchPlaythroughRecord,
  createPlaythroughRecord,
  deletePlaythroughRecord,
  duplicatePlaythroughRecord,
  getPlaythroughRecord,
  listPlaythroughSummaries,
  listPlaythroughTimelines,
  updatePlaythroughRecord,
} from "../src/server/store";

let tempDirs: string[] = [];
let apps: FastifyInstance[] = [];

afterEach(async () => {
  while (apps.length > 0) {
    const app = apps.pop()!;
    await app.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeNode(
  id: string,
  createdAt: string,
  overrides: Partial<Playthrough> = {},
): Playthrough {
  const base = createInitialPlaythrough(`Playthrough ${id}`);
  return {
    ...base,
    id,
    branchId: `br_${id}`,
    createdAt,
    updatedAt: createdAt,
    ...overrides,
  };
}

function createMulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function fisherYatesShuffle<T>(items: readonly T[], rng: () => number): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

describe("timeline lineage stress & resilience", () => {
  it("resolveTimelineLineage and buildTimelineGraphNodes handle empty, self-parent, 2-cycle, legacy empty branchId, orphans, and Turn-0 edge labels", () => {
    // 1. Empty input
    const emptyLineage = resolveTimelineLineage([]);
    expect(emptyLineage.byId.size).toBe(0);
    expect(emptyLineage.byBranchId.size).toBe(0);
    expect(emptyLineage.parentByPlaythroughId.size).toBe(0);
    expect(emptyLineage.rootByPlaythroughId.size).toBe(0);
    expect(emptyLineage.familyByRootId.size).toBe(0);
    expect(emptyLineage.childrenCountById.size).toBe(0);

    const emptyGraph = buildTimelineGraphNodes([]);
    expect(emptyGraph.graphItems).toEqual([]);
    expect(emptyGraph.parentByChildId.size).toBe(0);
    expect(emptyGraph.childrenCountById.size).toBe(0);

    // 2. Self-parent (parentBranchId === branchId)
    const selfParent = makeNode("play_self", "2026-01-01T00:00:01.000Z", {
      branchId: "br_self",
      parentBranchId: "br_self",
      rootPlaythroughId: "play_self",
      isTimelineBranch: true,
      createdFromTurn: 1,
    });
    const selfLineage = resolveTimelineLineage([selfParent]);
    expect(selfLineage.parentByPlaythroughId.get("play_self")).toBeUndefined();
    expect(selfLineage.rootByPlaythroughId.get("play_self")?.id).toBe(
      "play_self",
    );
    expect(selfLineage.childrenCountById.get("play_self")).toBeUndefined();

    const selfGraph = buildTimelineGraphNodes([selfParent]);
    expect(selfGraph.graphItems).toHaveLength(1);
    expect(selfGraph.graphItems[0].parentId).toBeNull();
    expect(selfGraph.graphItems[0].edgeLabel).toBeUndefined();

    // 3. 2-cycle A <-> B terminates without hanging
    const cycA = makeNode("play_cyc_a", "2026-01-01T00:00:02.000Z", {
      branchId: "br_cyc_a",
      parentBranchId: "br_cyc_b",
      isTimelineBranch: true,
      createdFromTurn: 1,
    });
    const cycB = makeNode("play_cyc_b", "2026-01-01T00:00:03.000Z", {
      branchId: "br_cyc_b",
      parentBranchId: "br_cyc_a",
      isTimelineBranch: true,
      createdFromTurn: 2,
    });
    const cycLineage = resolveTimelineLineage([cycA, cycB]);
    expect(cycLineage.parentByPlaythroughId.get("play_cyc_a")?.id).toBe(
      "play_cyc_b",
    );
    expect(cycLineage.parentByPlaythroughId.get("play_cyc_b")?.id).toBe(
      "play_cyc_a",
    );
    expect(cycLineage.rootByPlaythroughId.get("play_cyc_a")).toBeDefined();
    expect(cycLineage.rootByPlaythroughId.get("play_cyc_b")).toBeDefined();
    expect(cycLineage.childrenCountById.get("play_cyc_a")).toBe(1);
    expect(cycLineage.childrenCountById.get("play_cyc_b")).toBe(1);

    const cycGraph = buildTimelineGraphNodes([cycA, cycB]);
    expect(cycGraph.graphItems).toHaveLength(2);

    // 4. Legacy empty branchId falls back to p.id
    const legacyRoot = makeNode("play_legacy_root", "2026-01-01T00:00:04.000Z", {
      branchId: "",
    });
    const legacyChild = makeNode(
      "play_legacy_child",
      "2026-01-01T00:00:05.000Z",
      {
        branchId: "br_legacy_child",
        parentBranchId: "play_legacy_root",
        isTimelineBranch: true,
        createdFromTurn: 2,
      },
    );
    const legacyLineage = resolveTimelineLineage([legacyChild, legacyRoot]);
    expect(legacyLineage.byBranchId.get("play_legacy_root")?.id).toBe(
      "play_legacy_root",
    );
    expect(
      legacyLineage.parentByPlaythroughId.get("play_legacy_child")?.id,
    ).toBe("play_legacy_root");
    expect(legacyLineage.rootByPlaythroughId.get("play_legacy_child")?.id).toBe(
      "play_legacy_root",
    );
    expect(legacyLineage.childrenCountById.get("play_legacy_root")).toBe(1);

    // 5. Orphan pointing to unknown parent/root resolves cleanly
    const orphan = makeNode("play_orphan", "2026-01-01T00:00:06.000Z", {
      branchId: "br_orphan",
      parentBranchId: "br_unknown_parent",
      rootPlaythroughId: "play_unknown_root",
      isTimelineBranch: true,
      createdFromTurn: 4,
    });
    const orphanLineage = resolveTimelineLineage([orphan]);
    expect(orphanLineage.parentByPlaythroughId.get("play_orphan")).toBeUndefined();
    expect(orphanLineage.rootByPlaythroughId.get("play_orphan")?.id).toBe(
      "play_orphan",
    );
    expect(
      orphanLineage.familyByRootId.get("play_orphan")?.map((p) => p.id),
    ).toEqual(["play_orphan"]);

    const orphanGraph = buildTimelineGraphNodes([orphan]);
    expect(orphanGraph.graphItems[0].parentId).toBeNull();
    expect(orphanGraph.graphItems[0].edgeLabel).toBeUndefined();

    // 6. 3-gen grandchild with missing intermediate parent falls back to rootPlaythroughId & "Forked at T0"
    const root = makeNode("play_root", "2026-01-01T00:00:07.000Z", {
      branchId: "br_root",
    });
    const grandchild = makeNode("play_gc", "2026-01-01T00:00:08.000Z", {
      branchId: "br_gc",
      parentBranchId: "br_missing_mid",
      rootPlaythroughId: "play_root",
      isTimelineBranch: true,
      createdFromTurn: 0,
    });
    const fallbackLineage = resolveTimelineLineage([grandchild, root]);
    expect(fallbackLineage.parentByPlaythroughId.get("play_gc")?.id).toBe(
      "play_root",
    );
    expect(fallbackLineage.rootByPlaythroughId.get("play_gc")?.id).toBe(
      "play_root",
    );
    expect(fallbackLineage.childrenCountById.get("play_root")).toBe(1);
    expect(
      fallbackLineage.familyByRootId.get("play_root")?.map((p) => p.id),
    ).toEqual(["play_root", "play_gc"]);

    const fallbackGraph = buildTimelineGraphNodes([grandchild, root], {
      activeId: "play_gc",
      selectedId: "play_root",
    });
    const rootItem = fallbackGraph.graphItems.find((i) => i.id === "play_root");
    const gcItem = fallbackGraph.graphItems.find((i) => i.id === "play_gc");
    expect(rootItem?.parentId).toBeNull();
    expect(rootItem?.edgeLabel).toBeUndefined();
    expect(rootItem?.isActive).toBe(false);
    expect(rootItem?.isSelected).toBe(true);
    expect(gcItem?.parentId).toBe("play_root");
    expect(gcItem?.edgeLabel).toBe("Forked at T0");
    expect(gcItem?.isActive).toBe(true);
    expect(gcItem?.isSelected).toBe(false);
  });

  it("permuted 36-node multi-generation graph is deterministic and bit-identical across 12 Fisher-Yates shuffles", () => {
    const ts = (idx: number) =>
      new Date(Date.UTC(2026, 0, 1, 0, idx, 0)).toISOString();

    const dataset: Playthrough[] = [];

    // Colliding child has an earlier createdAt than root to prove root-first claiming ignores createdAt order
    const collisionChild = makeNode("n09_collision_child", ts(0), {
      branchId: "br_legacy_collision",
      parentBranchId: "br_legacy_collision",
      rootPlaythroughId: "n00_root",
      isTimelineBranch: true,
      createdFromTurn: 1,
    });
    const rootA = makeNode("n00_root", ts(1), {
      branchId: "br_legacy_collision",
    });
    dataset.push(rootA);

    // 8-deep branch chain off rootA (n01..n08)
    let prevParentBranch = rootA.branchId;
    for (let depth = 1; depth <= 8; depth += 1) {
      const id = `n0${depth}_chain`;
      const node = makeNode(id, ts(depth + 1), {
        branchId: `br_${id}`,
        parentBranchId: prevParentBranch,
        rootPlaythroughId: rootA.id,
        isTimelineBranch: true,
        createdFromTurn: depth,
      });
      dataset.push(node);
      prevParentBranch = node.branchId;
    }

    dataset.push(collisionChild);

    // 10 wide sibling forks directly off rootA (n10..n19)
    for (let i = 10; i < 20; i += 1) {
      dataset.push(
        makeNode(`n${i}_root_sib`, ts(i), {
          branchId: `br_n${i}`,
          parentBranchId: rootA.branchId,
          rootPlaythroughId: rootA.id,
          isTimelineBranch: true,
          createdFromTurn: (i % 4) + 1,
        }),
      );
    }

    // 6 wide sibling forks off depth-2 node n02_chain (n20..n25)
    for (let i = 20; i < 26; i += 1) {
      dataset.push(
        makeNode(`n${i}_mid_sib`, ts(i), {
          branchId: `br_n${i}`,
          parentBranchId: "br_n02_chain",
          rootPlaythroughId: rootA.id,
          isTimelineBranch: true,
          createdFromTurn: (i % 3) + 2,
        }),
      );
    }

    // Secondary 3-node family (n26..n28)
    const rootB = makeNode("n26_root_b", ts(26));
    dataset.push(
      rootB,
      makeNode("n27_b_child1", ts(27), {
        parentBranchId: rootB.branchId,
        rootPlaythroughId: rootB.id,
        isTimelineBranch: true,
        createdFromTurn: 1,
      }),
      makeNode("n28_b_child2", ts(28), {
        parentBranchId: rootB.branchId,
        rootPlaythroughId: rootB.id,
        isTimelineBranch: true,
        createdFromTurn: 3,
      }),
    );

    // 3-node unrooted cycle (n29 -> n31 -> n30 -> n29)
    dataset.push(
      makeNode("n29_cyc", ts(29), {
        branchId: "br_cyc_29",
        parentBranchId: "br_cyc_31",
        isTimelineBranch: true,
        createdFromTurn: 1,
      }),
      makeNode("n30_cyc", ts(30), {
        branchId: "br_cyc_30",
        parentBranchId: "br_cyc_29",
        isTimelineBranch: true,
        createdFromTurn: 2,
      }),
      makeNode("n31_cyc", ts(31), {
        branchId: "br_cyc_31",
        parentBranchId: "br_cyc_30",
        isTimelineBranch: true,
        createdFromTurn: 3,
      }),
    );

    // 4 dangling / malformed orphans (n32..n35)
    dataset.push(
      makeNode("n32_orphan_missing", ts(32), {
        parentBranchId: "br_missing_32",
        rootPlaythroughId: "play_missing_32",
        isTimelineBranch: true,
        createdFromTurn: 5,
      }),
      makeNode("n33_orphan_root_fallback", ts(33), {
        parentBranchId: "br_missing_33",
        rootPlaythroughId: rootA.id,
        isTimelineBranch: true,
        createdFromTurn: 0,
      }),
      makeNode("n34_legacy_empty_branch", ts(34), {
        branchId: "",
        parentBranchId: "br_missing_34",
        isTimelineBranch: true,
        createdFromTurn: 2,
      }),
      makeNode("n35_self_parent", ts(35), {
        branchId: "br_self_35",
        parentBranchId: "br_self_35",
        isTimelineBranch: true,
        createdFromTurn: 1,
      }),
    );

    expect(dataset).toHaveLength(36);
    expect(new Set(dataset.map((n) => n.createdAt)).size).toBe(36);

    const evaluateCanonical = (nodes: readonly Playthrough[]) => {
      const lineage = resolveTimelineLineage(nodes);
      const graph = buildTimelineGraphNodes(nodes);
      return {
        parentByPlaythroughId: [...lineage.parentByPlaythroughId.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([id, parent]) => [id, parent?.id ?? null]),
        rootByPlaythroughId: [...lineage.rootByPlaythroughId.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([id, root]) => [id, root.id]),
        familyByRootId: [...lineage.familyByRootId.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([rootId, members]) => [rootId, members.map((m) => m.id)]),
        childrenCountById: [...lineage.childrenCountById.entries()].sort(
          ([a], [b]) => a.localeCompare(b),
        ),
        graphItems: graph.graphItems.map((item) => ({
          id: item.id,
          parentId: item.parentId,
          edgeLabel: item.edgeLabel ?? null,
        })),
      };
    };

    const baselineLineage = resolveTimelineLineage(dataset);
    expect(baselineLineage.byBranchId.get("br_legacy_collision")?.id).toBe(
      "n00_root",
    );
    expect(baselineLineage.rootByPlaythroughId.get("n08_chain")?.id).toBe(
      "n00_root",
    );
    expect(
      baselineLineage.parentByPlaythroughId.get("n33_orphan_root_fallback")?.id,
    ).toBe("n00_root");

    const baseline = evaluateCanonical(dataset);
    const rng = createMulberry32(42);

    for (let shuffleIdx = 0; shuffleIdx < 12; shuffleIdx += 1) {
      const permuted = fisherYatesShuffle(dataset, rng);
      const beforeSnapshot = structuredClone(permuted);

      const current = evaluateCanonical(permuted);

      expect(permuted).toEqual(beforeSnapshot);
      expect(current).toEqual(baseline);
    }
  });

  it("multi-generation branch, intermediate delete, root delete promotion, and archived-chapter re-branch rewire tree and shelf without orphans", () => {
    const dir = createTempDir("bobbinloom-lineage-disk-");
    const root = createPlaythroughRecord(dir, "Root Saga");

    // Seed Turn 0..2 (archived ch_1) and Turn 3..4 (live) with pre-turn snapshots
    root.turn = 0;
    const snapT1 = takeTurnSnapshot(root);

    root.turn = 1;
    root.worldState = [
      { id: "ws_1", name: "ch1_turn1", description: "After turn 1" },
    ];
    const snapT2 = takeTurnSnapshot(root);

    const ch1 = {
      id: "ch_1",
      name: "Chapter One",
      shortDescription: "Archived opening arc",
      fullSummary: "The hero met Mira in the tavern.",
      turnRange: { start: 1, end: 2 },
      messageIds: ["msg_t1_u", "msg_t1_a", "msg_t2_u", "msg_t2_a"],
      memoryEventIds: ["ev_ch1"],
      createdAt: "2026-01-01T00:03:00.000Z",
    };

    root.turn = 2;
    root.chapters = [ch1];
    root.currentChapterStartedAtTurn = 3;
    root.memoryEvents = [
      {
        id: "ev_ch1",
        playthroughId: root.id,
        branchId: root.branchId,
        turn: 1,
        type: "event",
        summary: "Entered the tavern",
        importance: 3,
        tags: ["tavern"],
        chapterId: "ch_1",
        createdAt: "2026-01-01T00:01:30.000Z",
      },
    ];
    root.worldState = [
      ...root.worldState,
      { id: "ws_2", name: "ch1_closed", description: "After ch_1" },
    ];
    const snapT3 = takeTurnSnapshot(root);

    root.turn = 3;
    root.worldState = [
      ...root.worldState,
      { id: "ws_3", name: "ch2_turn3", description: "After turn 3" },
    ];
    const snapT4 = takeTurnSnapshot(root);

    root.turn = 4;
    root.worldState = [
      ...root.worldState,
      { id: "ws_4", name: "ch2_turn4", description: "After turn 4" },
    ];
    root.messages = [
      {
        id: "msg_t0",
        role: "assistant",
        content: "Opening narration",
        createdAt: "2026-01-01T00:00:00.000Z",
        turn: 0,
      },
      {
        id: "msg_t1_u",
        role: "user",
        content: "Enter tavern",
        createdAt: "2026-01-01T00:01:00.000Z",
        turn: 1,
        hidden: true,
        chapterId: "ch_1",
      },
      {
        id: "msg_t1_a",
        role: "assistant",
        content: "Inside archived ch_1 turn 1",
        createdAt: "2026-01-01T00:01:30.000Z",
        turn: 1,
        hidden: true,
        chapterId: "ch_1",
      },
      {
        id: "msg_t2_u",
        role: "user",
        content: "Speak to Mira",
        createdAt: "2026-01-01T00:02:00.000Z",
        turn: 2,
        hidden: true,
        chapterId: "ch_1",
      },
      {
        id: "msg_t2_a",
        role: "assistant",
        content: "Inside archived ch_1 turn 2",
        createdAt: "2026-01-01T00:02:30.000Z",
        turn: 2,
        hidden: true,
        chapterId: "ch_1",
      },
      {
        id: "msg_t3_u",
        role: "user",
        content: "Leave tavern",
        createdAt: "2026-01-01T00:04:00.000Z",
        turn: 3,
      },
      {
        id: "msg_t3_a",
        role: "assistant",
        content: "Stepping into chapter 2",
        createdAt: "2026-01-01T00:04:30.000Z",
        turn: 3,
      },
      {
        id: "msg_t4_u",
        role: "user",
        content: "Follow road",
        createdAt: "2026-01-01T00:05:00.000Z",
        turn: 4,
      },
      {
        id: "msg_t4_a",
        role: "assistant",
        content: "Arrived at crossroads",
        createdAt: "2026-01-01T00:05:30.000Z",
        turn: 4,
      },
    ];
    root.snapshots = {
      msg_t1_a: snapT1,
      msg_t2_a: snapT2,
      msg_t3_a: snapT3,
      msg_t4_a: snapT4,
    };
    updatePlaythroughRecord(dir, root);

    // Branch R -> B1 -> B1a (T3) and R -> B2 (T4), plus standalone Dup
    const b1 = branchPlaythroughRecord(dir, root.id, "msg_t3_a", "Branch B1")!;
    expect(b1).not.toBeNull();
    expect(b1.createdFromTurn).toBe(3);

    const b1a = branchPlaythroughRecord(dir, b1.id, "msg_t3_u", "Branch B1a")!;
    expect(b1a).not.toBeNull();
    expect(b1a.createdFromTurn).toBe(3);
    expect(b1a.parentBranchId).toBe(b1.branchId);
    expect(b1a.rootPlaythroughId).toBe(root.id);

    const b2 = branchPlaythroughRecord(dir, root.id, "msg_t4_a", "Branch B2")!;
    expect(b2).not.toBeNull();
    expect(b2.createdFromTurn).toBe(4);
    expect(b2.chapters.map((c) => c.id)).toEqual(["ch_1"]);

    const dup = duplicatePlaythroughRecord(dir, root.id)!;
    expect(dup).not.toBeNull();
    expect(dup.isTimelineBranch).toBeUndefined();
    expect(dup.rootPlaythroughId).toBeUndefined();
    expect(dup.parentBranchId).toBeUndefined();

    // Delete intermediate B1 -> B1a re-parents to R.branchId
    expect(deletePlaythroughRecord(dir, b1.id)).toBe(true);
    expect(getPlaythroughRecord(dir, b1.id)).toBeNull();

    const b1aAfterIntermediateDelete = getPlaythroughRecord(dir, b1a.id)!;
    expect(b1aAfterIntermediateDelete.parentBranchId).toBe(root.branchId);
    expect(b1aAfterIntermediateDelete.rootPlaythroughId).toBe(root.id);

    // Delete root R -> earliest child B1a (T3 < B2's T4) is promoted to Root, B2 rewired to B1a
    expect(deletePlaythroughRecord(dir, root.id)).toBe(true);
    expect(getPlaythroughRecord(dir, root.id)).toBeNull();

    const promotedB1a = getPlaythroughRecord(dir, b1a.id)!;
    expect(promotedB1a.isTimelineBranch).toBe(false);
    expect(promotedB1a.rootPlaythroughId).toBeUndefined();
    expect(promotedB1a.parentBranchId).toBeUndefined();
    expect(promotedB1a.createdFromTurn).toBeUndefined();

    const rewiredB2 = getPlaythroughRecord(dir, b2.id)!;
    expect(rewiredB2.rootPlaythroughId).toBe(b1a.id);
    expect(rewiredB2.parentBranchId).toBe(b1a.branchId);

    const isolatedDup = getPlaythroughRecord(dir, dup.id)!;
    expect(isolatedDup.isTimelineBranch).toBeUndefined();
    expect(isolatedDup.rootPlaythroughId).toBeUndefined();
    expect(isolatedDup.parentBranchId).toBeUndefined();

    // Branch B3 from B2 at a message inside archived ch_1 -> un-archives ch_1 on B3 and links root to B1a
    const b3 = branchPlaythroughRecord(dir, b2.id, "msg_t1_a", "Branch B3 Ch1")!;
    expect(b3).not.toBeNull();
    expect(b3.rootPlaythroughId).toBe(b1a.id);
    expect(b3.parentBranchId).toBe(b2.branchId);
    expect(b3.createdFromTurn).toBe(1);
    expect(b3.chapters).toEqual([]);
    expect(b3.currentChapterStartedAtTurn).toBe(1);
    expect(b3.messages.map((m) => m.id)).toEqual([
      "msg_t0",
      "msg_t1_u",
      "msg_t1_a",
    ]);
    for (const msg of b3.messages) {
      expect(msg.chapterId).toBeUndefined();
      expect(Boolean(msg.hidden)).toBe(false);
    }
    // Previously archived ch_1 messages must explicitly be un-hidden (hidden === false)
    expect(b3.messages[1].hidden).toBe(false);
    expect(b3.messages[2].hidden).toBe(false);
    // B2 itself still keeps ch_1 archived
    expect(getPlaythroughRecord(dir, b2.id)!.chapters.map((c) => c.id)).toEqual([
      "ch_1",
    ]);

    // listPlaythroughTimelines returns the rewired 3-node family (never Dup, never deleted R/B1)
    const familyFromRoot = listPlaythroughTimelines(dir, b1a.id);
    expect(familyFromRoot.map((t) => t.id)).toEqual([b1a.id, b3.id, b2.id]);
    expect(new Set(familyFromRoot.map((t) => t.id))).toEqual(
      new Set([b1a.id, b2.id, b3.id]),
    );
    expect(familyFromRoot.map((t) => t.id)).not.toContain(dup.id);
    expect(listPlaythroughTimelines(dir, b2.id).map((t) => t.id)).toEqual(
      familyFromRoot.map((t) => t.id),
    );
    expect(listPlaythroughTimelines(dir, b3.id).map((t) => t.id)).toEqual(
      familyFromRoot.map((t) => t.id),
    );
    expect(listPlaythroughTimelines(dir, dup.id).map((t) => t.id)).toEqual([
      dup.id,
    ]);
    expect(listPlaythroughTimelines(dir, root.id)).toEqual([]);

    // listPlaythroughSummaries reflects the rewired family on the shelf
    const shelf = listPlaythroughSummaries(dir);
    expect(new Set(shelf.playthroughs.map((s) => s.id))).toEqual(
      new Set([b1a.id, dup.id]),
    );
    const b1aSummary = shelf.playthroughs.find((s) => s.id === b1a.id)!;
    expect(b1aSummary.timelineCount).toBe(3);
    expect(b1aSummary.branches?.map((b) => b.id)).toEqual([
      b1a.id,
      b3.id,
      b2.id,
    ]);
    expect(b1aSummary.branches?.find((b) => b.id === b1a.id)?.isRoot).toBe(true);
    expect(
      b1aSummary.branches?.find((b) => b.id === b2.id)?.parentBranchId,
    ).toBe(b1a.branchId);
    expect(
      b1aSummary.branches?.find((b) => b.id === b3.id)?.parentBranchId,
    ).toBe(b2.branchId);

    const dupSummary = shelf.playthroughs.find((s) => s.id === dup.id)!;
    expect(dupSummary.timelineCount).toBeUndefined();
    expect(dupSummary.branches).toBeUndefined();

    const groupedShelf = listPlaythroughSummaries(dir, {
      lineageFilter: "grouped",
    });
    const groupedRoot = groupedShelf.playthroughs.find(
      (s) => s.id === b1a.id,
    )!;
    expect(new Set(groupedRoot.childSummaries?.map((c) => c.id))).toEqual(
      new Set([b2.id, b3.id]),
    );
    expect(
      groupedRoot.childSummaries?.every(
        (c) => c.rootPlaythroughId === b1a.id && c.rootName === b1a.name,
      ),
    ).toBe(true);

    const childrenShelf = listPlaythroughSummaries(dir, {
      lineageFilter: "children",
    });
    expect(new Set(childrenShelf.playthroughs.map((c) => c.id))).toEqual(
      new Set([b2.id, b3.id]),
    );
  });

  it("Fastify POST /branch and GET /timelines routes preserve 3-gen lineage, Turn-0 whitespace branchName default, duplicate isolation, and 404/empty guards", async () => {
    const rootDir = createTempDir("bobbinloom-lineage-routes-");
    const dataDir = join(rootDir, "playthroughs");
    const imagesDir = join(rootDir, "images");
    const charactersDir = join(rootDir, "characters");

    const app = Fastify();
    apps.push(app);
    await app.register(playthroughRoutes, {
      dataDir,
      imagesDir,
      charactersDir,
    });

    const createRes = await app.inject({
      method: "POST",
      url: "/api/playthroughs",
      payload: { name: "Chronicle" },
    });
    expect(createRes.statusCode).toBe(201);
    const root = createRes.json() as Playthrough;

    // Seed Turn 0..2 messages and pre-turn snapshots on root
    root.createdAt = "2020-01-01T00:00:00.000Z";
    root.updatedAt = "2020-01-01T00:04:00.000Z";
    root.turn = 0;
    const snapT1 = takeTurnSnapshot(root);
    root.turn = 1;
    const snapT2 = takeTurnSnapshot(root);
    root.turn = 2;
    root.messages = [
      {
        id: "msg_t0",
        role: "assistant",
        content: "Turn 0 opening",
        createdAt: "2026-01-01T00:00:00.000Z",
        turn: 0,
      },
      {
        id: "msg_t1_u",
        role: "user",
        content: "Turn 1 action",
        createdAt: "2026-01-01T00:01:00.000Z",
        turn: 1,
      },
      {
        id: "msg_t1_a",
        role: "assistant",
        content: "Turn 1 response",
        createdAt: "2026-01-01T00:02:00.000Z",
        turn: 1,
      },
      {
        id: "msg_t2_u",
        role: "user",
        content: "Turn 2 action",
        createdAt: "2026-01-01T00:03:00.000Z",
        turn: 2,
      },
      {
        id: "msg_t2_a",
        role: "assistant",
        content: "Turn 2 response",
        createdAt: "2026-01-01T00:04:00.000Z",
        turn: 2,
      },
    ];
    root.snapshots = {
      msg_t1_a: snapT1,
      msg_t2_a: snapT2,
    };
    updatePlaythroughRecord(dataDir, root);

    // 1. Branch root -> child at Turn 2
    const childRes = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${root.id}/branch`,
      payload: { messageId: "msg_t2_a", name: "Second Arc" },
    });
    expect(childRes.statusCode).toBe(201);
    const child = childRes.json() as Playthrough;
    expect(child.name).toBe("Second Arc");
    expect(child.parentBranchId).toBe(root.branchId);
    expect(child.rootPlaythroughId).toBe(root.id);
    expect(child.createdFromTurn).toBe(2);
    expect(child.isTimelineBranch).toBe(true);

    // 2. Branch child -> grandchild at Turn 0 with whitespace-only branch name
    const grandchildRes = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${child.id}/branch`,
      payload: { messageId: "msg_t0", name: "   " },
    });
    expect(grandchildRes.statusCode).toBe(201);
    const grandchild = grandchildRes.json() as Playthrough;
    expect(grandchild.name).toBe("Second Arc (Branch T0)");
    expect(grandchild.createdFromTurn).toBe(0);
    expect(grandchild.turn).toBe(0);
    expect(grandchild.parentBranchId).toBe(child.branchId);
    expect(grandchild.rootPlaythroughId).toBe(root.id);
    expect(grandchild.isTimelineBranch).toBe(true);
    expect(grandchild.messages.map((m) => m.id)).toEqual(["msg_t0"]);

    // 3. Duplicate creates an unlinked copy outside the timeline family
    const dupRes = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${root.id}/duplicate`,
    });
    expect(dupRes.statusCode).toBe(201);
    const dup = dupRes.json() as Playthrough;
    expect(dup.id).not.toBe(root.id);
    expect(dup.branchId).not.toBe(root.branchId);
    expect(dup.name).toBe("Chronicle (copy)");
    expect(dup.rootPlaythroughId).toBeUndefined();
    expect(dup.parentBranchId).toBeUndefined();
    expect(dup.isTimelineBranch).toBeUndefined();
    expect(dup.createdFromTurn).toBeUndefined();

    // 4. GET /timelines returns the 3-node family, excludes dup, and matches engine lineage/graph builders
    const timelinesRes = await app.inject({
      method: "GET",
      url: `/api/playthroughs/${root.id}/timelines`,
    });
    expect(timelinesRes.statusCode).toBe(200);
    const { timelines } = timelinesRes.json() as { timelines: Playthrough[] };

    expect(timelines).toHaveLength(3);
    expect(timelines.map((t) => t.id)).toEqual([
      root.id,
      grandchild.id,
      child.id,
    ]);
    expect(timelines.map((t) => t.id)).not.toContain(dup.id);

    const grandchildTimelinesRes = await app.inject({
      method: "GET",
      url: `/api/playthroughs/${grandchild.id}/timelines`,
    });
    expect(grandchildTimelinesRes.statusCode).toBe(200);
    expect(
      (grandchildTimelinesRes.json() as { timelines: Playthrough[] }).timelines.map(
        (t) => t.id,
      ),
    ).toEqual(timelines.map((t) => t.id));

    const lineage = resolveTimelineLineage(timelines);
    expect(
      lineage.familyByRootId.get(root.id)?.map((t) => t.id),
    ).toEqual(timelines.map((t) => t.id));
    expect(lineage.parentByPlaythroughId.get(root.id)).toBeUndefined();
    expect(lineage.parentByPlaythroughId.get(child.id)?.id).toBe(root.id);
    expect(lineage.parentByPlaythroughId.get(grandchild.id)?.id).toBe(child.id);

    const graph = buildTimelineGraphNodes(timelines, {
      activeId: grandchild.id,
      selectedId: child.id,
    });
    expect(graph.graphItems.map((n) => n.id)).toEqual([
      root.id,
      grandchild.id,
      child.id,
    ]);
    const nodeById = new Map(graph.graphItems.map((n) => [n.id, n]));
    expect(nodeById.get(root.id)?.parentId).toBeNull();
    expect(nodeById.get(root.id)?.edgeLabel).toBeUndefined();
    expect(nodeById.get(child.id)?.parentId).toBe(root.id);
    expect(nodeById.get(child.id)?.edgeLabel).toBe("Forked at T2");
    expect(nodeById.get(child.id)?.isSelected).toBe(true);
    expect(nodeById.get(grandchild.id)?.parentId).toBe(child.id);
    expect(nodeById.get(grandchild.id)?.edgeLabel).toBe("Forked at T0");
    expect(nodeById.get(grandchild.id)?.isActive).toBe(true);

    const dupTimelinesRes = await app.inject({
      method: "GET",
      url: `/api/playthroughs/${dup.id}/timelines`,
    });
    expect(dupTimelinesRes.statusCode).toBe(200);
    expect(
      (dupTimelinesRes.json() as { timelines: Playthrough[] }).timelines.map(
        (t) => t.id,
      ),
    ).toEqual([dup.id]);

    // 5. Unknown playthrough/message guards
    const missingPlaythroughBranch = await app.inject({
      method: "POST",
      url: "/api/playthroughs/play_missing/branch",
      payload: { messageId: "msg_t0" },
    });
    expect(missingPlaythroughBranch.statusCode).toBe(404);

    const missingMessageBranch = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${root.id}/branch`,
      payload: { messageId: "msg_does_not_exist" },
    });
    expect(missingMessageBranch.statusCode).toBe(404);

    const missingTimelines = await app.inject({
      method: "GET",
      url: "/api/playthroughs/play_missing/timelines",
    });
    expect(missingTimelines.statusCode).toBe(200);
    expect(missingTimelines.json()).toEqual({ timelines: [] });
  });
});
