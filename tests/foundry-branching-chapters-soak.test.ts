import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  COMPACT_TRIGGER_COUNT,
  IMPORTANCE_FLOOR,
  metaSummaryIsStale,
  pendingCompactionChapters,
  VERBATIM_CHAPTER_LIMIT,
} from "../src/engine/chapterLifecycle";
import {
  getAllMemoryEvents,
  MEMORY_ROTATION_THRESHOLD,
} from "../src/engine/contextBudgeting";
import { ITEMS } from "../src/engine/demoData";
import { takeTurnSnapshot } from "../src/engine/playthroughFactory";
import type {
  Chapter,
  MemoryEvent,
  ParsedUserInput,
  Playthrough,
  PromptConfig,
  StatePatch,
} from "../src/schemas";
import {
  type ChapterCompactionInput,
  MockProvider,
  type ProviderTurn,
  type TurnProvider,
} from "../src/server/provider";
import {
  closeChapterAction,
  recompactMetaSummaryAction,
} from "../src/server/stateActions";
import {
  activeLockCount,
  branchPlaythroughRecord,
  createPlaythroughRecord,
  getPlaythroughRecord,
  updatePlaythroughRecord,
} from "../src/server/store";
import {
  executeTurn,
  retryAssistantTurn,
  revertAction,
  truncateChat,
} from "../src/server/turnActions";

const tempDirs: string[] = [];

function createTempDataDir(): string {
  const root = mkdtempSync(join(tmpdir(), "bl-foundry-branch-"));
  tempDirs.push(root);
  return join(root, "playthroughs");
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class RecordingCompactionProvider extends MockProvider implements TurnProvider {
  readonly compactionCalls: ChapterCompactionInput[] = [];

  override async compactStorySoFar(
    input: ChapterCompactionInput,
  ): Promise<{ summary: string }> {
    this.compactionCalls.push(structuredClone(input));
    return {
      summary: `Compacted(${input.chapterTranscriptions.map((c) => c.name).join(",")})`,
    };
  }
}

class SoakStubProvider extends MockProvider implements TurnProvider {
  readonly compactionCalls: ChapterCompactionInput[] = [];
  readonly emittedEventsByTurn = new Map<
    number,
    Array<{ summary: string; importance: number; turn: number }>
  >();
  private eventSeq = 0;

  constructor(private readonly rand: () => number) {
    super();
  }

  override async generateTurn(
    input: ParsedUserInput,
    state: Playthrough,
    choicesEnabled: boolean,
    _promptConfig: PromptConfig,
    _signal?: AbortSignal,
  ): Promise<ProviderTurn> {
    const chapterNumber = (state.chapters?.length ?? 0) + 1;
    const nextTurn = state.turn + 1;
    const isFirstTurnOfChapter =
      nextTurn === (state.currentChapterStartedAtTurn ?? 1);
    const isOddChapter = chapterNumber % 2 === 1;

    const baseOffset = Math.floor(this.rand() * 5);
    const memoryEvents = [0, 1, 2].map((i) => {
      this.eventSeq += 1;
      const importance =
        i === 0
          ? ((this.eventSeq - 1) % 2) + 1
          : i === 1
            ? 4 + ((baseOffset + this.eventSeq) % 2)
            : ((baseOffset + this.eventSeq) % 5) + 1;
      const summary = `Ch${chapterNumber} T${nextTurn} E${this.eventSeq} (${input.raw.slice(0, 24)})`;
      return {
        type: i === 1 ? "milestone" : "event",
        summary,
        importance,
        tags: [`ch${chapterNumber}`, `t${nextTurn}`],
      };
    });

    this.emittedEventsByTurn.set(
      nextTurn,
      memoryEvents.map((ev) => ({
        summary: ev.summary,
        importance: ev.importance,
        turn: nextTurn,
      })),
    );

    return {
      turn: {
        narrative: `Chapter ${chapterNumber}, turn ${nextTurn}: ${input.raw}`,
        choices: choicesEnabled ? ["Continue", "Inspect", "Rest"] : undefined,
        statePatch: {
          memoryEvents,
          ...(isFirstTurnOfChapter && isOddChapter
            ? {
                characterAddSimple: [
                  {
                    name: `Scout_${chapterNumber}`,
                    description: `A traveler met in chapter ${chapterNumber}.`,
                    storyRole: "Ally",
                  },
                ],
              }
            : {}),
        },
      },
    };
  }

  override async compactStorySoFar(
    input: ChapterCompactionInput,
  ): Promise<{ summary: string }> {
    this.compactionCalls.push(structuredClone(input));
    return {
      summary: `Compacted(${input.chapterTranscriptions.map((c) => c.name).join(",")})`,
    };
  }
}

class QueuedPatchProvider extends MockProvider implements TurnProvider {
  private index = 0;

  constructor(private readonly patches: StatePatch[]) {
    super();
  }

  override async generateTurn(
    input: ParsedUserInput,
    _state: Playthrough,
    choicesEnabled: boolean,
    _promptConfig: PromptConfig,
    _signal?: AbortSignal,
  ): Promise<ProviderTurn> {
    const statePatch = this.patches[this.index] ?? {};
    this.index += 1;
    return {
      turn: {
        narrative: `Turn ${this.index} response: ${input.raw}`,
        choices: choicesEnabled ? ["Continue"] : undefined,
        statePatch,
      },
    };
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  }
});

describe("branching, chapter compaction soak, and catalog rollback", () => {
  it("branchPlaythroughRecord_trailingUserMessageWithNoNextAssistant_preservesLiveTurnAndWorldState", () => {
    // Arrange
    const dataDir = createTempDataDir();
    const t1 = "2026-06-01T12:00:01.000Z";
    const t2 = "2026-06-01T12:00:02.000Z";
    const t3 = "2026-06-01T12:00:03.000Z";

    const pt = createPlaythroughRecord(dataDir, "Trailing User Branch");
    pt.turn = 0;
    pt.inventory = [{ itemId: "potion", quantity: 1 }];
    pt.worldState = [];
    pt.messages = [];
    pt.snapshots = {};
    pt.memoryEvents = [];

    // Turn 1
    const snap1 = takeTurnSnapshot(pt);
    pt.turn = 1;
    const u1 = {
      id: "msg_u1",
      role: "user" as const,
      content: "Open the corridor",
      turn: 1,
      createdAt: t1,
    };
    const a1 = {
      id: "msg_a1",
      role: "assistant" as const,
      content: "You step into the hall.",
      turn: 1,
      createdAt: t1,
    };
    pt.messages.push(u1, a1);
    pt.snapshots[a1.id] = snap1;

    // Turn 2
    const snap2 = takeTurnSnapshot(pt);
    pt.turn = 2;
    pt.worldState.push({
      id: "ws2",
      name: "unlocked_vault",
      description: "Vault door open",
    });
    pt.inventory = [{ itemId: "potion", quantity: 3 }];
    const ev2: MemoryEvent = {
      id: "ev2",
      playthroughId: pt.id,
      branchId: pt.branchId,
      turn: 2,
      type: "event",
      summary: "Unlocked the vault",
      importance: 4,
      tags: ["vault"],
      createdAt: t2,
    };
    pt.memoryEvents.push(ev2);
    const u2 = {
      id: "msg_u2",
      role: "user" as const,
      content: "Unlock the vault",
      turn: 2,
      createdAt: t2,
    };
    const a2 = {
      id: "msg_a2",
      role: "assistant" as const,
      content: "The vault swings open.",
      turn: 2,
      createdAt: t2,
    };
    pt.messages.push(u2, a2);
    pt.snapshots[a2.id] = snap2;

    // Trailing un-replied user message
    const u3 = {
      id: "msg_u3",
      role: "user" as const,
      content: "Wait before opening",
      turn: 3,
      createdAt: t3,
    };
    pt.messages.push(u3);
    updatePlaythroughRecord(dataDir, pt);

    // Act
    const branch = branchPlaythroughRecord(
      dataDir,
      pt.id,
      a2.id,
      "After A2 Trailing U3",
    );

    // Assert
    expect(branch).not.toBeNull();
    if (!branch) throw new Error("Expected branch to be created");

    expect(branch.messages.map((m) => m.id)).toEqual([
      u1.id,
      a1.id,
      u2.id,
      a2.id,
    ]);
    expect(branch.turn).toBe(2);
    expect(branch.createdFromTurn).toBe(2);
    expect(branch.worldState.some((w) => w.id === "ws2")).toBe(true);
    expect(branch.inventory.find((i) => i.itemId === "potion")?.quantity).toBe(
      3,
    );
    expect(
      branch.memoryEvents.some(
        (e) =>
          e.id === "ev2" &&
          e.playthroughId === branch.id &&
          e.branchId === branch.branchId,
      ),
    ).toBe(true);
    expect(Object.keys(branch.snapshots ?? {}).sort()).toEqual(
      [a1.id, a2.id].sort(),
    );
  });

  it("pendingCompactionAndRecompact_sameMillisecondCreatedAtTie_ordersDeterministicallyByTurnRange", async () => {
    // Arrange
    const dataDir = createTempDataDir();
    const sameTimestamp = "2026-06-01T12:00:00.000Z";
    const makeChapter = (index: number): Chapter => {
      const start = (index - 1) * 3 + 1;
      const end = index * 3;
      return {
        id: `ch_${index}`,
        name: `Chapter ${index}`,
        shortDescription: `Short ${index}`,
        fullSummary: `Full summary ${index}`,
        turnRange: { start, end },
        messageIds: [],
        memoryEventIds: [],
        createdAt: sameTimestamp,
      };
    };

    const ch1 = makeChapter(1);
    const ch2 = makeChapter(2);
    const ch3 = makeChapter(3);
    const ch4 = makeChapter(4);
    const ch5 = makeChapter(5);
    const reversedChapters = [ch5, ch4, ch3, ch2, ch1];

    const pt = createPlaythroughRecord(dataDir, "Tie Ordering Recompact");
    pt.chapters = structuredClone(reversedChapters);
    pt.storyMetaSummaries = [
      {
        id: "mch_1",
        chapterIds: ["ch_2", "ch_1"],
        turnRange: { start: 1, end: 6 },
        summary: "Old",
        createdAt: sameTimestamp,
        updatedAt: sameTimestamp,
      },
    ];
    updatePlaythroughRecord(dataDir, pt);

    const recordingProvider = new RecordingCompactionProvider();

    // Act
    const pending = pendingCompactionChapters(
      reversedChapters,
      [],
      VERBATIM_CHAPTER_LIMIT,
    );
    const recompactRes = await recompactMetaSummaryAction(
      dataDir,
      pt.id,
      recordingProvider,
    );

    // Assert
    expect(pending.map((ch) => ch.id)).toEqual([ch1.id, ch2.id]);
    expect(recompactRes.ok).toBe(true);
    expect(recordingProvider.compactionCalls).toHaveLength(1);
    expect(
      recordingProvider.compactionCalls[0].chapterTranscriptions.map(
        (c) => c.name,
      ),
    ).toEqual([ch1.name, ch2.name]);
    if (recompactRes.ok) {
      expect(recompactRes.state.storyMetaSummaries?.[0]?.chapterIds).toEqual([
        "ch_1",
        "ch_2",
      ]);
    }
  });

  it("chapterCompactionBranchAndRevert_sevenChapterRotationSoak_preservesRollingMetaSummaryEventsAndBranches", async () => {
    // Arrange
    const dataDir = createTempDataDir();
    let pt = createPlaythroughRecord(dataDir, "Seven Chapter Soak");
    const rand = mulberry32(0x7c4a9701);
    const provider = new SoakStubProvider(rand);
    let totalEmittedEvents = 0;

    // Act & Assert across 7 sequential chapters
    for (let c = 1; c <= 7; c++) {
      for (let t = 1; t <= 3; t++) {
        const exec = await executeTurn(
          pt,
          `Chapter ${c} action ${t}`,
          provider,
          false,
        );
        pt = exec.state;
        totalEmittedEvents += 3;
      }
      updatePlaythroughRecord(dataDir, pt);

      const closeRes = await closeChapterAction(
        dataDir,
        pt.id,
        {
          name: `Chapter ${c}`,
          shortDescription: `Short ${c}`,
          fullSummary: `Full summary for Chapter ${c}`,
        },
        provider,
        false,
      );
      expect(closeRes.ok).toBe(true);
      if (!closeRes.ok) throw new Error(closeRes.error);
      pt = closeRes.state;
      totalEmittedEvents += 3;

      if (c < COMPACT_TRIGGER_COUNT) {
        expect(pt.storyMetaSummaries).toEqual([]);
        expect(provider.compactionCalls).toHaveLength(0);
      } else if (c === COMPACT_TRIGGER_COUNT) {
        const ch1 = pt.chapters[0];
        expect(pt.storyMetaSummaries).toHaveLength(1);
        expect(pt.storyMetaSummaries[0].chapterIds).toEqual([ch1.id]);
        expect(pt.storyMetaSummaries[0].summary).toBe(ch1.fullSummary);
        expect(provider.compactionCalls).toHaveLength(0);
      } else {
        const foldedCount = c - VERBATIM_CHAPTER_LIMIT;
        const uncompactedCount =
          pt.chapters.length - pt.storyMetaSummaries[0].chapterIds.length;
        expect(uncompactedCount).toBe(VERBATIM_CHAPTER_LIMIT);
        expect(pt.storyMetaSummaries[0].chapterIds).toEqual(
          pt.chapters.slice(0, foldedCount).map((ch) => ch.id),
        );

        const newlyFolded = pt.chapters[foldedCount - 1];
        expect(pt.storyMetaSummaries[0].turnRange).toEqual({
          start: pt.chapters[0].turnRange.start,
          end: newlyFolded.turnRange.end,
        });

        const lastCall = provider.compactionCalls.at(-1);
        expect(lastCall).toBeDefined();

        const newlyFoldedImportant = getAllMemoryEvents(pt).filter(
          (e) =>
            e.chapterId === newlyFolded.id && e.importance >= IMPORTANCE_FLOOR,
        );
        expect(newlyFoldedImportant.length).toBeGreaterThan(0);
        for (const ev of newlyFoldedImportant) {
          expect(
            lastCall?.importantEvents.some(
              (ce) =>
                ce.summary === ev.summary &&
                ce.turn === ev.turn &&
                ce.importance === ev.importance,
            ),
          ).toBe(true);
        }

        const emittedForFoldedChapter: Array<{
          summary: string;
          importance: number;
          turn: number;
        }> = [];
        for (
          let turn = newlyFolded.turnRange.start;
          turn <= newlyFolded.turnRange.end;
          turn++
        ) {
          emittedForFoldedChapter.push(
            ...(provider.emittedEventsByTurn.get(turn) ?? []),
          );
        }
        expect(
          emittedForFoldedChapter.some((e) => e.importance < IMPORTANCE_FLOOR),
        ).toBe(true);
        for (const milestone of emittedForFoldedChapter.filter(
          (e) => e.importance >= 4,
        )) {
          expect(
            lastCall?.importantEvents.some(
              (ce) =>
                ce.summary === milestone.summary &&
                ce.turn === milestone.turn &&
                ce.importance === milestone.importance,
            ),
          ).toBe(true);
        }
      }

      // Stamp distinct ascending createdAt on the just-closed chapter so later closes
      // have strictly monotonic timestamps.
      pt.chapters[c - 1].createdAt =
        `2026-01-01T00:${String(c).padStart(2, "0")}:00.000Z`;
      updatePlaythroughRecord(dataDir, pt);
    }

    expect(totalEmittedEvents).toBeGreaterThan(MEMORY_ROTATION_THRESHOLD);
    expect(pt.memoryLayers?.compressed.length ?? 0).toBeGreaterThan(0);

    // Branch from folded ch_2: restores ch_3 opening snapshot (end of ch_2, before compaction began)
    // and un-archives ch_2 so the branch resumes live inside ch_2 with ch_1 intact.
    const [ch1, ch2, ch3, ch4, ch5] = pt.chapters;
    const ch2LastMsgId = ch2.messageIds[ch2.messageIds.length - 1];
    const branch = branchPlaythroughRecord(
      dataDir,
      pt.id,
      ch2LastMsgId,
      "Folded Branch",
    );

    expect(branch).not.toBeNull();
    if (!branch) throw new Error("Expected folded branch to be created");

    expect(branch.chapters.map((c) => c.id)).toEqual([ch1.id]);
    expect(branch.storyMetaSummaries).toEqual([]);

    const ch2Msgs = branch.messages.filter((m) =>
      ch2.messageIds.includes(m.id),
    );
    expect(ch2Msgs).toHaveLength(ch2.messageIds.length);
    for (const msg of ch2Msgs) {
      expect(msg.hidden).toBe(false);
      expect(msg.chapterId).toBeUndefined();
    }

    const droppedChapterIds = new Set(pt.chapters.slice(1).map((c) => c.id));
    const branchLayerEvents = [
      ...branch.memoryEvents,
      ...(branch.memoryLayers?.recent ?? []),
      ...(branch.memoryLayers?.compressed ?? []),
    ];
    for (const ev of branchLayerEvents) {
      if (ev.chapterId) {
        expect(droppedChapterIds.has(ev.chapterId)).toBe(false);
      }
      expect(ev.playthroughId).toBe(branch.id);
      expect(ev.branchId).toBe(branch.branchId);
    }
    for (const char of branch.characters) {
      expect(char.playthroughId).toBe(branch.id);
      expect(char.branchId).toBe(branch.branchId);
    }

    const originalOnDisk = getPlaythroughRecord(dataDir, pt.id);
    expect(originalOnDisk?.chapters).toHaveLength(7);

    // Revert original to ch_5: restores ch_6 opening snapshot (chapters [ch1..ch5],
    // storyMetaSummaries covering [ch1, ch2]), then drops ch_5 leaving [ch1..ch4].
    const revertRes = revertAction(dataDir, pt.id, {
      kind: "chapter",
      chapterId: ch5.id,
    });
    expect(revertRes.ok).toBe(true);
    if (!revertRes.ok) throw new Error(revertRes.error);

    const reverted = revertRes.state;
    expect(reverted.chapters.map((c) => c.id)).toEqual([
      ch1.id,
      ch2.id,
      ch3.id,
      ch4.id,
    ]);
    expect(reverted.storyMetaSummaries).toHaveLength(1);
    expect(reverted.storyMetaSummaries?.[0]?.chapterIds).toEqual([
      ch1.id,
      ch2.id,
    ]);
    for (const ev of getAllMemoryEvents(reverted)) {
      expect(ev.turn).toBeLessThanOrEqual(ch5.turnRange.end);
    }

    const recompactRes = await recompactMetaSummaryAction(
      dataDir,
      pt.id,
      provider,
    );
    expect(recompactRes.ok).toBe(true);
    if (!recompactRes.ok) throw new Error(recompactRes.error);
    expect(provider.compactionCalls.at(-1)?.priorSummary).toBeNull();
    expect(
      metaSummaryIsStale(
        recompactRes.state.storyMetaSummaries[0],
        recompactRes.state.chapters,
      ),
    ).toBe(false);

    let continuedPt = recompactRes.state;
    for (let t = 1; t <= 3; t++) {
      const exec = await executeTurn(
        continuedPt,
        `Post-revert action ${t}`,
        provider,
        false,
      );
      continuedPt = exec.state;
    }
    updatePlaythroughRecord(dataDir, continuedPt);

    const finalCloseRes = await closeChapterAction(
      dataDir,
      continuedPt.id,
      {
        name: "Chapter 5 Reborn",
        shortDescription: "Short 5 Reborn",
        fullSummary: "Full summary for Chapter 5 Reborn",
      },
      provider,
      false,
    );
    expect(finalCloseRes.ok).toBe(true);
    expect(activeLockCount()).toBe(0);
  }, 20_000);

  it("executeTurnAndTruncate_twoTurnCatalogAndInventoryPatches_rollsBackExactStateAndCatalog", async () => {
    // Arrange
    const dataDir = createTempDataDir();
    let pt = createPlaythroughRecord(dataDir, "Catalog Rollback");
    pt.itemCatalog = structuredClone(ITEMS);
    pt.inventory = [{ itemId: "potion", quantity: 2 }];
    updatePlaythroughRecord(dataDir, pt);

    const provider = new QueuedPatchProvider([
      {
        itemAdd: [
          {
            id: "brass_key",
            name: "Brass Key",
            type: "key",
            description: "Old key",
            quantity: 1,
          },
        ],
        inventoryAdd: [{ itemId: "potion", quantity: 1 }],
      },
      {
        itemUpdate: [{ itemId: "potion", description: "Glowing red vial" }],
        inventoryAdd: [{ itemId: "town_map", quantity: 1 }],
        inventoryRemove: [{ itemId: "potion", quantity: 2 }],
      },
    ]);

    // Act: Turn 1
    const turn1Exec = await executeTurn(
      pt,
      "Find key and potion",
      provider,
      false,
    );
    pt = turn1Exec.state;
    updatePlaythroughRecord(dataDir, pt);

    // Assert: After Turn 1
    expect(pt.itemCatalog?.map((i) => i.id)).toEqual(
      expect.arrayContaining(["potion", "town_map", "brass_key"]),
    );
    expect(pt.inventory.find((i) => i.itemId === "potion")?.quantity).toBe(3);
    expect(pt.inventory.find((i) => i.itemId === "brass_key")?.quantity).toBe(
      1,
    );

    // Act: Turn 2
    const turn2Exec = await executeTurn(
      pt,
      "Drink potions and take map",
      provider,
      false,
    );
    pt = turn2Exec.state;
    updatePlaythroughRecord(dataDir, pt);

    // Assert: After Turn 2
    expect(pt.itemCatalog?.find((i) => i.id === "potion")?.description).toBe(
      "Glowing red vial",
    );
    expect(pt.inventory.find((i) => i.itemId === "potion")?.quantity).toBe(1);
    expect(pt.inventory.find((i) => i.itemId === "brass_key")?.quantity).toBe(
      1,
    );
    expect(pt.inventory.find((i) => i.itemId === "town_map")?.quantity).toBe(1);

    // Act: Truncate Turn 2 assistant message
    const a2 = pt.messages.filter((m) => m.role === "assistant").at(-1);
    expect(a2).toBeDefined();
    if (!a2) throw new Error("Expected Turn 2 assistant message");

    const truncRes = truncateChat(dataDir, pt.id, a2.id);

    // Assert: After truncateChat(a2)
    expect(truncRes.ok).toBe(true);
    if (!truncRes.ok) throw new Error(truncRes.error);

    expect(truncRes.state.turn).toBe(1);
    expect(
      truncRes.state.inventory.find((i) => i.itemId === "town_map"),
    ).toBeUndefined();
    expect(
      truncRes.state.inventory.find((i) => i.itemId === "potion")?.quantity,
    ).toBe(3);
    expect(
      truncRes.state.itemCatalog?.find((i) => i.id === "potion")?.description,
    ).toBe(ITEMS[0].description);
    expect(truncRes.state.itemCatalog?.some((i) => i.id === "brass_key")).toBe(
      true,
    );
    expect(
      truncRes.state.inventory.find((i) => i.itemId === "brass_key")?.quantity,
    ).toBe(1);
  });

  it("branchPlaythroughRecord_snapshotIdentityRemap_preservesBranchOwnershipAcrossRetryTruncateAndRevert", async () => {
    const dataDir = createTempDataDir();
    const provider = new MockProvider();
    let parent = createPlaythroughRecord(dataDir, "Parent Identity");

    // Turn 1: create an archived chapter so revertAction has an archived target
    const t1 = await executeTurn(parent, "Turn 1 action", provider, false);
    parent = t1.state;
    const t2 = await executeTurn(parent, "Turn 2 action", provider, false);
    parent = t2.state;
    parent.memoryLayers = {
      recent: [
        {
          id: "ev_recent_parent",
          playthroughId: parent.id,
          branchId: parent.branchId,
          turn: 1,
          type: "event",
          summary: "Parent recent layer event",
          importance: 3,
          tags: ["layer"],
          createdAt: "2026-01-01T00:00:01.000Z",
        },
      ],
      compressed: [
        {
          id: "ev_comp_parent",
          playthroughId: parent.id,
          branchId: parent.branchId,
          turn: 1,
          type: "event",
          summary: "Parent compressed layer event",
          importance: 4,
          tags: ["layer"],
          createdAt: "2026-01-01T00:00:01.000Z",
        },
      ],
    };
    const t3 = await executeTurn(parent, "Turn 3 action", provider, false);
    parent = t3.state;

    // Archive Turn 1 messages into ch_1 so revertAction can target ch_1 on a branch
    const a1 = parent.messages.find(
      (m) => m.role === "assistant" && m.turn === 1,
    );
    const u1 = parent.messages.find((m) => m.role === "user" && m.turn === 1);
    const a2 = parent.messages.find(
      (m) => m.role === "assistant" && m.turn === 2,
    );
    const a3 = parent.messages.find(
      (m) => m.role === "assistant" && m.turn === 3,
    );
    expect(u1 && a1 && a2 && a3).toBeTruthy();
    if (!u1 || !a1 || !a2 || !a3) return;

    u1.chapterId = "ch_1";
    u1.hidden = true;
    a1.chapterId = "ch_1";
    a1.hidden = true;
    parent.chapters = [
      {
        id: "ch_1",
        name: "Chapter 1",
        shortDescription: "Ch 1",
        fullSummary: "Summary 1",
        turnRange: { start: 1, end: 1 },
        messageIds: [u1.id, a1.id],
        memoryEventIds: [],
        createdAt: "2026-01-01T00:00:02.000Z",
      },
    ];
    parent.currentChapterStartedAtTurn = 2;
    if (parent.snapshots?.[a2.id]) {
      parent.snapshots[a2.id].chapters = structuredClone(parent.chapters);
    }
    if (parent.snapshots?.[a3.id]) {
      parent.snapshots[a3.id].chapters = structuredClone(parent.chapters);
    }
    updatePlaythroughRecord(dataDir, parent);

    const assertOwnedByBranch = (state: Playthrough) => {
      expect(state.id).not.toBe(parent.id);
      expect(state.branchId).not.toBe(parent.branchId);
      for (const char of state.characters) {
        expect(char.playthroughId).toBe(state.id);
        expect(char.branchId).toBe(state.branchId);
      }
      for (const ev of getAllMemoryEvents(state)) {
        expect(ev.playthroughId).toBe(state.id);
        expect(ev.branchId).toBe(state.branchId);
      }
      for (const snap of Object.values(state.snapshots ?? {})) {
        for (const char of snap.characters) {
          expect(char.playthroughId).toBe(state.id);
          expect(char.branchId).toBe(state.branchId);
        }
        for (const ev of [
          ...snap.memoryEvents,
          ...(snap.memoryLayers?.recent ?? []),
          ...(snap.memoryLayers?.compressed ?? []),
        ]) {
          expect(ev.playthroughId).toBe(state.id);
          expect(ev.branchId).toBe(state.branchId);
        }
      }
    };

    // 1. Branch for retryAssistantTurn
    const branchForRetry = branchPlaythroughRecord(
      dataDir,
      parent.id,
      a3.id,
      "Branch Retry",
    );
    expect(branchForRetry).not.toBeNull();
    if (!branchForRetry) return;
    assertOwnedByBranch(branchForRetry);

    const retryRes = await retryAssistantTurn(
      dataDir,
      branchForRetry.id,
      a3.id,
      provider,
      false,
    );
    expect(retryRes.ok).toBe(true);
    if (retryRes.ok) assertOwnedByBranch(retryRes.state);

    // 2. Branch for truncateChat
    const branchForTruncate = branchPlaythroughRecord(
      dataDir,
      parent.id,
      a3.id,
      "Branch Truncate",
    );
    expect(branchForTruncate).not.toBeNull();
    if (!branchForTruncate) return;
    const truncRes = truncateChat(dataDir, branchForTruncate.id, a3.id);
    expect(truncRes.ok).toBe(true);
    if (truncRes.ok) assertOwnedByBranch(truncRes.state);

    // 3. Branch for revertAction
    const branchForRevert = branchPlaythroughRecord(
      dataDir,
      parent.id,
      a3.id,
      "Branch Revert",
    );
    expect(branchForRevert).not.toBeNull();
    if (!branchForRevert) return;
    const revertRes = revertAction(dataDir, branchForRevert.id, {
      kind: "chapter",
      chapterId: "ch_1",
    });
    expect(revertRes.ok).toBe(true);
    if (revertRes.ok) assertOwnedByBranch(revertRes.state);
  });
});
