import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createInitialPlaythrough,
  findPreviousChapterForOpening,
  metaSummaryIsStale,
  parseUserInput,
  pendingCompactionChapters,
  reconcileChaptersAfterTruncation,
} from "../src/engine/engine";
import {
  buildTimelineGraphNodes,
  resolveTimelineLineage,
} from "../src/engine/timelineLineage";
import {
  filterChapterEventGroups,
  groupEventsByChapter,
} from "../src/client/engine/journalEvents";
import { deriveMeterTotals } from "../src/client/utils/meterTotals";
import { assembleTurnPrompt } from "../src/server/provider/promptBuilder";
import { buildTokenUsage, truncateChat } from "../src/server/turnActions";
import {
  createPlaythroughRecord,
  updatePlaythroughRecord,
} from "../src/server/store";
import type { Chapter, ChapterMetaSummary, Playthrough } from "../src/schemas";

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeChapter(
  id: string,
  name: string,
  turn: number,
  createdAt: string,
  updatedAt?: string,
): Chapter {
  return {
    id,
    name,
    shortDescription: `short ${name}`,
    fullSummary: `full ${name}`,
    turnRange: { start: turn, end: turn },
    messageIds: [],
    memoryEventIds: [],
    createdAt,
    ...(updatedAt ? { updatedAt } : {}),
  };
}

describe("Phase 4A: chapter lifecycle, overflow metering, Event Log & timeline lineage", () => {
  it("reconcileChaptersAfterTruncation un-archives orphaned chapters while keeping synthetic hidden messages (BUG-018)", () => {
    const dir = mkdtempSync(join(tmpdir(), "bobbinloom-p4a-trunc-"));
    tempDirs.push(dir);
    const pt = createPlaythroughRecord(dir, "Truncate Archive");
    pt.chapters = [
      {
        id: "ch_1",
        name: "Chapter 1",
        shortDescription: "s",
        fullSummary: "f",
        turnRange: { start: 1, end: 2 },
        messageIds: ["m1", "m2", "m3"],
        memoryEventIds: ["mem_1"],
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ];
    pt.messages = [
      {
        id: "m0_synth",
        role: "user",
        content: "Hidden opening instruction",
        createdAt: "2026-01-01T00:00:00.000Z",
        turn: 0,
        hidden: true,
      },
      {
        id: "m1",
        role: "user",
        content: "Turn 1",
        createdAt: "2026-01-01T00:01:00.000Z",
        turn: 1,
        chapterId: "ch_1",
        hidden: true,
      },
      {
        id: "m2",
        role: "assistant",
        content: "Turn 1 reply",
        createdAt: "2026-01-01T00:01:10.000Z",
        turn: 1,
        chapterId: "ch_1",
        hidden: true,
      },
      {
        id: "m3",
        role: "user",
        content: "Turn 2",
        createdAt: "2026-01-01T00:02:00.000Z",
        turn: 2,
        chapterId: "ch_1",
        hidden: true,
      },
    ];
    pt.memoryEvents = [
      {
        id: "mem_1",
        playthroughId: pt.id,
        branchId: pt.branchId,
        type: "action",
        summary: "Did thing",
        importance: 3,
        tags: [],
        turn: 1,
        chapterId: "ch_1",
        createdAt: "2026-01-01T00:01:10.000Z",
      },
    ];
    updatePlaythroughRecord(dir, pt);

    const res = truncateChat(dir, pt.id, "m3");
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.state.chapters).toHaveLength(0);
    // Synthetic hidden message without chapterId stays hidden
    expect(res.state.messages[0].hidden).toBe(true);
    // Surviving archived messages become live again
    expect(res.state.messages[1].hidden).toBe(false);
    expect(res.state.messages[1].chapterId).toBeUndefined();
    expect(res.state.messages[2].hidden).toBe(false);
    expect(res.state.messages[2].chapterId).toBeUndefined();
    expect(res.state.memoryEvents[0].chapterId).toBeUndefined();
  });

  it("findPreviousChapterForOpening targets the chapter preceding the viewed chapter (BUG-019)", () => {
    const ch1 = makeChapter("ch_1", "One", 1, "2026-01-01T00:00:00.000Z");
    const ch2 = makeChapter("ch_2", "Two", 2, "2026-01-02T00:00:00.000Z");
    const ch3 = makeChapter("ch_3", "Three", 3, "2026-01-03T00:00:00.000Z");
    const list = [ch1, ch2, ch3];

    expect(findPreviousChapterForOpening(list, null)?.id).toBe("ch_3");
    expect(findPreviousChapterForOpening(list, "ch_3")?.id).toBe("ch_2");
    expect(findPreviousChapterForOpening(list, "ch_2")?.id).toBe("ch_1");
    expect(findPreviousChapterForOpening(list, "ch_1")).toBeUndefined();
  });

  it("derives metaSummaryIsStale and pendingCompactionChapters without stored flags", () => {
    const ch1 = makeChapter(
      "ch_1",
      "One",
      1,
      "2026-01-01T00:00:00.000Z",
      "2026-01-05T00:00:00.000Z",
    );
    const ch2 = makeChapter("ch_2", "Two", 2, "2026-01-02T00:00:00.000Z");
    const ch3 = makeChapter("ch_3", "Three", 3, "2026-01-03T00:00:00.000Z");
    const ch4 = makeChapter("ch_4", "Four", 4, "2026-01-04T00:00:00.000Z");
    const ch5 = makeChapter("ch_5", "Five", 5, "2026-01-04T12:00:00.000Z");
    const meta: ChapterMetaSummary = {
      id: "mch_1",
      chapterIds: ["ch_1"],
      turnRange: { start: 1, end: 1 },
      summary: "Old C1",
      createdAt: "2026-01-04T00:00:00.000Z",
      updatedAt: "2026-01-04T00:00:00.000Z",
    };

    expect(metaSummaryIsStale(meta, [ch1, ch2])).toBe(true);
    expect(
      metaSummaryIsStale(
        { ...meta, updatedAt: "2026-01-06T00:00:00.000Z" },
        [ch1, ch2],
      ),
    ).toBe(false);
    expect(
      pendingCompactionChapters([ch1, ch2, ch3, ch4, ch5], [meta]).map(
        (c) => c.id,
      ),
    ).toEqual(["ch_2"]);
  });

  it("surfaces droppedHistoryChars/droppedHistoryMessages on TokenUsage without altering 9-key meter tiling", () => {
    const state = createInitialPlaythrough("Overflow Meter");
    for (let i = 0; i < 12; i++) {
      state.messages.push({
        id: `m_${i}`,
        role: i % 2 === 0 ? "user" : "assistant",
        content: `Turn ${i}: ${"A very long story paragraph with detail. ".repeat(40)}`,
        createdAt: "2026-01-01T00:00:00.000Z",
        turn: Math.floor(i / 2) + 1,
      });
    }

    const assembled = assembleTurnPrompt(
      parseUserInput("Look around"),
      state,
      false,
      [],
      { contextWindow: 4096, reserveOutputTokens: 1024 },
      { modules: { turn: [] } },
    );

    expect(assembled.droppedHistoryMessages).toBeGreaterThan(0);
    expect(assembled.droppedHistoryChars).toBeGreaterThan(0);
    expect(assembled.promptUsage.droppedHistoryMessages).toBe(
      assembled.droppedHistoryMessages,
    );
    expect(assembled.promptUsage.droppedHistoryChars).toBe(
      assembled.droppedHistoryChars,
    );
    expect(Object.keys(assembled.promptUsage.breakdown)).toHaveLength(9);

    const tokenUsage = buildTokenUsage(assembled.promptUsage, 4096, state);
    expect(tokenUsage.droppedHistoryMessages).toBe(
      assembled.droppedHistoryMessages,
    );
    const totals = deriveMeterTotals(tokenUsage);
    const sumBreakdown = Object.values(tokenUsage.breakdown).reduce(
      (a, b) => a + b,
      0,
    );
    expect(totals.total).toBe(sumBreakdown);
  });

  it("groups Event Log with clean singular/plural labels and searches event tags", () => {
    const pt = createInitialPlaythrough("Journal Events");
    pt.chapters = [makeChapter("ch_1", "Prologue", 1, "2026-01-01T00:00:00Z")];
    pt.storyMetaSummaries = [
      {
        id: "mch_1",
        chapterIds: ["ch_1"],
        turnRange: { start: 1, end: 1 },
        summary: "Prologue summary",
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-01T00:00:00Z",
      },
    ];
    pt.memoryLayers = {
      recent: [],
      compressed: [
        {
          id: "mem_1",
          playthroughId: pt.id,
          branchId: pt.branchId,
          type: "discovery",
          summary: "Opened the vault",
          importance: 4,
          tags: ["IronVault", "Mira"],
          turn: 1,
          chapterId: "ch_1",
          createdAt: "2026-01-01T00:00:00Z",
        },
      ],
    };
    pt.memoryEvents = [
      {
        id: "mem_2",
        playthroughId: pt.id,
        branchId: pt.branchId,
        type: "dialogue",
        summary: "Spoke to the guard",
        importance: 2,
        tags: ["Watchtower"],
        turn: 3,
        createdAt: "2026-01-02T00:00:00Z",
      },
    ];

    const groups = groupEventsByChapter(pt);
    expect(groups.map((g) => g.chapterName)).toEqual([
      "Current Chapter",
      "Earlier Story (1 chapter)",
    ]);

    const filteredByTag = filterChapterEventGroups(groups, "ironvault", 0);
    expect(filteredByTag).toHaveLength(1);
    expect(filteredByTag[0].events.map((e) => e.id)).toEqual(["mem_1"]);
  });

  it("resolveTimelineLineage enforces root-first branchId claim and cycle guards", () => {
    const root: Playthrough = {
      ...createInitialPlaythrough("Root"),
      id: "play_root",
      branchId: "branch_shared",
      createdAt: "2026-01-02T00:00:00Z",
    };
    const child: Playthrough = {
      ...createInitialPlaythrough("Child"),
      id: "play_child",
      branchId: "branch_shared", // legacy colliding branchId, older createdAt
      parentBranchId: "branch_shared",
      rootPlaythroughId: "play_root",
      isTimelineBranch: true,
      createdFromTurn: 4,
      createdAt: "2026-01-01T00:00:00Z",
    };

    const lineage = resolveTimelineLineage([child, root]);
    expect(lineage.parentByPlaythroughId.get("play_child")?.id).toBe(
      "play_root",
    );
    expect(lineage.rootByPlaythroughId.get("play_child")?.id).toBe("play_root");

    const { graphItems, childrenCountById } = buildTimelineGraphNodes(
      [child, root],
      { activeId: "play_child", selectedId: "play_root" },
    );
    expect(childrenCountById.get("play_root")).toBe(1);
    const childNode = graphItems.find((n) => n.id === "play_child");
    expect(childNode?.parentId).toBe("play_root");
    expect(childNode?.edgeLabel).toBe("Forked at T4");
    expect(childNode?.isActive).toBe(true);
  });

  it("reconcileChaptersAfterTruncation handles direct unit invocation cleanly", () => {
    const pt = createInitialPlaythrough("Direct Reconcile");
    pt.chapters = [
      {
        id: "ch_1",
        name: "Ch1",
        shortDescription: "s",
        fullSummary: "f",
        turnRange: { start: 1, end: 1 },
        messageIds: ["m1"],
        memoryEventIds: [],
        createdAt: "2026-01-01T00:00:00Z",
      },
    ];
    pt.messages = [
      {
        id: "m1",
        role: "assistant",
        content: "hi",
        createdAt: "2026-01-01T00:00:00Z",
        turn: 1,
        chapterId: "ch_1",
        hidden: true,
      },
    ];
    reconcileChaptersAfterTruncation(pt, { unarchiveTrailingChapter: true });
    expect(pt.chapters).toHaveLength(0);
    expect(pt.messages[0].hidden).toBe(false);
    expect(pt.messages[0].chapterId).toBeUndefined();
  });
});
