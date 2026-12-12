import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import {
  chapterSummaryIsStale,
  metaSummaryIsStale,
  VERBATIM_CHAPTER_LIMIT,
} from "../src/engine/chapterLifecycle";
import { takeTurnSnapshot } from "../src/engine/engine";
import type { Chapter, ChatMessage, Playthrough } from "../src/schemas";
import { updateMemoryEventAction } from "../src/server/memoryEventActions";
import { inventoryAction } from "../src/server/midStoryActions";
import {
  MockProvider,
  type ProviderTurn,
  type TurnProvider,
} from "../src/server/provider";
import type { ProviderManager } from "../src/server/providerManager";
import { playthroughRoutes } from "../src/server/routes/playthroughs";
import { turnRoutes } from "../src/server/routes/turns";
import {
  closeChapterAction,
  MIN_CHAPTER_MESSAGES,
  recompactMetaSummaryAction,
  resummarizeChapterAction,
  updateChapterAction,
  worldStateAction,
} from "../src/server/stateActions";
import {
  activeLockCount,
  createPlaythroughRecord,
  getPlaythroughRecord,
  getPlaythroughRecordAsync,
  playthroughDraftPath,
  playthroughPath,
  updatePlaythroughRecord,
} from "../src/server/store";
import { editChatMessage, retryAssistantTurn } from "../src/server/turnActions";

const tempDirs: string[] = [];
const openApps: FastifyInstance[] = [];

function makeTempDir(prefix = "bl-foundry-conc-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (openApps.length) {
    const app = openApps.pop();
    if (app) await app.close();
  }
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
};

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeControlledProvider(
  overrides: Partial<TurnProvider> = {},
): TurnProvider {
  const base = new MockProvider();
  return {
    generateTurn: (input, state, choicesEnabled, promptConfig, signal) =>
      base.generateTurn(input, state, choicesEnabled, promptConfig, signal),
    generateScenarioSeed: (preferences, lorebookIds, signal, format) =>
      base.generateScenarioSeed(preferences, lorebookIds, signal, format),
    summarizeChapter: (transcript, signal) =>
      base.summarizeChapter(transcript, signal),
    compactStorySoFar: (input, signal) => base.compactStorySoFar(input, signal),
    generateCharacterSheet: (npc, storyContext, signal, format) =>
      base.generateCharacterSheet(npc, storyContext, signal, format),
    refineCharacterSheet: (
      currentContent,
      originalCardContent,
      feedback,
      storyContext,
      signal,
      format,
    ) =>
      base.refineCharacterSheet(
        currentContent,
        originalCardContent,
        feedback,
        storyContext,
        signal,
        format,
      ),
    reformatCharacterSheet: (currentContent, format, signal, feedback) =>
      base.reformatCharacterSheet(currentContent, format, signal, feedback),
    suggestCharacterTags: (character, libraryTags, signal) =>
      base.suggestCharacterTags(character, libraryTags, signal),
    suggestPlaythroughTags: (playthrough, signal) =>
      base.suggestPlaythroughTags(playthrough, signal),
    brainstormCharacter: (input, signal) =>
      base.brainstormCharacter(input, signal),
    generateNewCharacter: (input, signal) =>
      base.generateNewCharacter(input, signal),
    ...overrides,
  };
}

function makeStubManager(provider: TurnProvider): ProviderManager {
  const stub = {
    getProvider: () => provider,
    getContextWindow: () => 65536,
    getMaxTokens: () => 1200,
    characterTextProviderId: () => null,
    chapterTextProviderId: () => null,
    generationTextProviderId: () => null,
    tagTextProviderId: () => null,
    getTagProvider: () => provider,
    getEmbeddingProvider: () => null,
    activeEmbeddingModel: () => null,
  };
  return stub as unknown as ProviderManager;
}

async function createTestApp(rootDir: string, provider: TurnProvider) {
  const dataDir = join(rootDir, "playthroughs");
  const imagesDir = join(rootDir, "images");
  const settingsDir = join(rootDir, "settings");
  const manager = makeStubManager(provider);
  const app = Fastify();
  openApps.push(app);
  await app.register(turnRoutes, { dataDir, settingsDir, manager });
  await app.register(playthroughRoutes, {
    dataDir,
    imagesDir,
    settingsDir,
    manager,
  });
  await app.ready();
  return { app, dataDir, imagesDir, settingsDir };
}

function appendArchivedChapter(
  pt: Playthrough,
  options: {
    id: string;
    name: string;
    shortDescription?: string;
    fullSummary?: string;
    startTurn: number;
    endTurn: number;
    createdAt: string;
    userMessageId?: string;
    assistantMessageId?: string;
  },
): Chapter {
  const uId = options.userMessageId ?? `m_${options.id}_u`;
  const aId = options.assistantMessageId ?? `m_${options.id}_a`;
  const userMsg: ChatMessage = {
    id: uId,
    role: "user",
    content: `Archived user message for ${options.id}`,
    turn: options.startTurn,
    chapterId: options.id,
    hidden: true,
    createdAt: options.createdAt,
  };
  const assistantMsg: ChatMessage = {
    id: aId,
    role: "assistant",
    content: `Archived assistant message for ${options.id}`,
    turn: options.endTurn,
    chapterId: options.id,
    hidden: true,
    createdAt: options.createdAt,
  };
  const chapter: Chapter = {
    id: options.id,
    name: options.name,
    shortDescription: options.shortDescription ?? `Short ${options.id}`,
    fullSummary: options.fullSummary ?? `Full summary ${options.id}`,
    turnRange: { start: options.startTurn, end: options.endTurn },
    messageIds: [uId, aId],
    memoryEventIds: [],
    createdAt: options.createdAt,
  };
  pt.messages.push(userMsg, assistantMsg);
  pt.chapters.push(chapter);
  return chapter;
}

function appendLiveChapterMessages(
  pt: Playthrough,
  startTurn: number,
  endTurn: number,
  count: number,
  prefix: string,
): string[] {
  const ids: string[] = [];
  const pairCount = Math.ceil(count / 2);
  for (let i = 0; i < pairCount; i += 1) {
    const turnNum = i === pairCount - 1 ? endTurn : startTurn + i;
    const ts = `2026-02-01T00:00:${String(i).padStart(2, "0")}.000Z`;
    const uId = `${prefix}_u_${i}`;
    const aId = `${prefix}_a_${i}`;
    if (ids.length < count) {
      pt.messages.push({
        id: uId,
        role: "user",
        content: `Live user ${prefix} ${i}`,
        turn: turnNum,
        hidden: false,
        createdAt: ts,
      });
      ids.push(uId);
    }
    if (ids.length < count) {
      pt.messages.push({
        id: aId,
        role: "assistant",
        content: `Live assistant ${prefix} ${i}`,
        turn: turnNum,
        hidden: false,
        createdAt: ts,
      });
      ids.push(aId);
    }
  }
  return ids;
}

async function waitForClockPast(isoTimestamp: string): Promise<void> {
  while (new Date().toISOString() <= isoTimestamp) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe("Foundry concurrency and two-phase commit contracts", () => {
  it("closeChapterAction_concurrentGameplayStateEdit_returns409InBothPhasesAndPreservesEdits", async () => {
    const dataDir = makeTempDir();

    // Phase 1: archiveCommit race during compactStorySoFar
    {
      const pt = createPlaythroughRecord(
        dataDir,
        "Close Chapter Phase 1 Gameplay Race",
      );
      const t0 = "2026-01-01T00:00:00.000Z";
      const archivedRanges: Array<{ start: number; end: number }> = [
        { start: 1, end: 1 },
        { start: 2, end: 2 },
        { start: 3, end: 4 },
        { start: 5, end: 6 },
      ];
      for (let i = 1; i <= VERBATIM_CHAPTER_LIMIT + 1; i += 1) {
        const range = archivedRanges[i - 1] ?? { start: i, end: i };
        appendArchivedChapter(pt, {
          id: `ch_${i}`,
          name: `Chapter ${i}`,
          startTurn: range.start,
          endTurn: range.end,
          createdAt: `2026-01-01T00:00:0${i}.000Z`,
        });
      }
      pt.storyMetaSummaries = [
        {
          id: "mch_1",
          chapterIds: ["ch_1"],
          turnRange: { start: 1, end: 1 },
          summary: "Seed meta summary",
          createdAt: t0,
          updatedAt: t0,
        },
      ];
      pt.currentChapterStartedAtTurn = 7;
      pt.turn = 10;
      const liveIds = appendLiveChapterMessages(
        pt,
        7,
        10,
        MIN_CHAPTER_MESSAGES,
        "phase1_live",
      );
      updatePlaythroughRecord(dataDir, pt);

      const compactEntered = createDeferred<void>();
      const compactRelease = createDeferred<{ summary: string }>();
      const phase1Provider = makeControlledProvider({
        async compactStorySoFar() {
          compactEntered.resolve();
          return compactRelease.promise;
        },
      });

      const closePromise = closeChapterAction(
        dataDir,
        pt.id,
        {
          name: "Chapter 5",
          shortDescription: "Short 5",
          fullSummary: "Full summary 5",
        },
        phase1Provider,
        false,
      );
      await compactEntered.promise;

      const invRes = await inventoryAction(dataDir, pt.id, {
        action: "add",
        name: "Storm Lantern",
        quantity: 1,
      });
      expect(invRes.ok).toBe(true);

      compactRelease.resolve({ summary: "Compacted earlier story." });
      const closeResult = await closePromise;

      expect(closeResult.ok).toBe(false);
      if (!closeResult.ok) {
        expect(closeResult.status).toBe(409);
        expect(closeResult.error).toMatch(/state changed/i);
      }

      const persisted = getPlaythroughRecord(dataDir, pt.id);
      expect(persisted).not.toBeNull();
      if (!persisted) return;

      expect(
        persisted.inventory.some(
          (item) => item.itemId === "item_storm_lantern" && item.quantity === 1,
        ),
      ).toBe(true);
      expect(
        (persisted.itemCatalog ?? []).some(
          (item) =>
            item.id === "item_storm_lantern" && item.name === "Storm Lantern",
        ),
      ).toBe(true);
      expect(persisted.chapters).toHaveLength(VERBATIM_CHAPTER_LIMIT + 1);
      for (const id of liveIds) {
        const msg = persisted.messages.find((m) => m.id === id);
        expect(msg?.hidden).toBe(false);
        expect(msg?.chapterId).toBeUndefined();
      }
      expect(activeLockCount()).toBe(0);
    }

    // Phase 2: openingCommit race during opening executeTurn
    {
      const pt2 = createPlaythroughRecord(
        dataDir,
        "Close Chapter Phase 2 Gameplay Race",
      );
      pt2.chapters = [];
      pt2.storyMetaSummaries = [];
      pt2.currentChapterStartedAtTurn = 1;
      pt2.turn = 4;
      appendLiveChapterMessages(pt2, 1, 4, MIN_CHAPTER_MESSAGES, "phase2_live");
      updatePlaythroughRecord(dataDir, pt2);

      const turnEntered = createDeferred<void>();
      const turnRelease = createDeferred<ProviderTurn>();
      const phase2Provider = makeControlledProvider({
        async generateTurn() {
          turnEntered.resolve();
          return turnRelease.promise;
        },
      });

      const close2Promise = closeChapterAction(
        dataDir,
        pt2.id,
        {
          name: "Chapter 1",
          shortDescription: "Short 1",
          fullSummary: "Full summary 1",
        },
        phase2Provider,
        false,
      );
      await turnEntered.promise;

      const wsRes = worldStateAction(
        dataDir,
        pt2.id,
        undefined,
        "add",
        "Curfew Declared",
        "Guards patrol the square",
      );
      expect(wsRes.ok).toBe(true);

      turnRelease.resolve({
        turn: { narrative: "Stale chapter opening." },
      });
      const closeResult2 = await close2Promise;

      expect(closeResult2.ok).toBe(false);
      if (!closeResult2.ok) {
        expect(closeResult2.status).toBe(409);
        expect(closeResult2.error).toMatch(/state changed/i);
      }

      const persisted2 = getPlaythroughRecord(dataDir, pt2.id);
      expect(persisted2).not.toBeNull();
      if (!persisted2) return;

      expect(persisted2.chapters).toHaveLength(1);
      expect(
        persisted2.worldState.some(
          (ws) =>
            ws.name === "Curfew Declared" &&
            ws.description === "Guards patrol the square",
        ),
      ).toBe(true);
      expect(
        persisted2.messages.some((m) => m.content === "Stale chapter opening."),
      ).toBe(false);
      expect(activeLockCount()).toBe(0);
    }
  });

  it("turnAndRetry_concurrentMessageChapterAndMetaSummaryEditsInFlight_preservedWithoutClobbering", async () => {
    const rootDir = makeTempDir();
    let turnGate: {
      entered: Deferred<void>;
      release: Deferred<ProviderTurn>;
    } | null = null;

    const provider = makeControlledProvider({
      async generateTurn() {
        if (!turnGate) {
          throw new Error("Expected active turnGate during generateTurn");
        }
        const gate = turnGate;
        turnGate = null;
        gate.entered.resolve();
        return gate.release.promise;
      },
    });
    const { app, dataDir } = await createTestApp(rootDir, provider);

    const pt = createPlaythroughRecord(
      dataDir,
      "Turn And Retry Concurrent Edits",
    );
    appendArchivedChapter(pt, {
      id: "ch_1",
      name: "Chapter 1",
      fullSummary: "Original Ch 1 summary",
      startTurn: 1,
      endTurn: 1,
      createdAt: "2026-01-01T00:00:01.000Z",
    });
    appendArchivedChapter(pt, {
      id: "ch_2",
      name: "Chapter 2",
      fullSummary: "Original Ch 2 summary",
      startTurn: 2,
      endTurn: 2,
      createdAt: "2026-01-01T00:00:02.000Z",
    });
    pt.storyMetaSummaries = [
      {
        id: "mch_1",
        chapterIds: ["ch_1"],
        turnRange: { start: 1, end: 1 },
        summary: "Initial earlier story summary",
        createdAt: "2026-01-01T00:00:05.000Z",
        updatedAt: "2026-01-01T00:00:05.000Z",
      },
    ];
    pt.turn = 2;
    pt.currentChapterStartedAtTurn = 3;

    const snapBeforeTurn3 = takeTurnSnapshot(pt);
    const u3: ChatMessage = {
      id: "live_u3",
      role: "user",
      content: "Original live message u3",
      turn: 3,
      createdAt: "2026-01-01T00:00:20.000Z",
    };
    const a3: ChatMessage = {
      id: "live_a3",
      role: "assistant",
      content: "Original live message a3",
      turn: 3,
      createdAt: "2026-01-01T00:00:21.000Z",
    };
    pt.turn = 3;
    pt.messages.push(u3, a3);
    pt.snapshots = { ...(pt.snapshots ?? {}), [a3.id]: snapBeforeTurn3 };
    updatePlaythroughRecord(dataDir, pt);

    // Step A: POST /api/turn race
    const gateA = {
      entered: createDeferred<void>(),
      release: createDeferred<ProviderTurn>(),
    };
    turnGate = gateA;

    const turnPromise = app.inject({
      method: "POST",
      url: "/api/turn",
      payload: {
        playthroughId: pt.id,
        input: "Explore the corridor",
        suggestedChoicesEnabled: false,
      },
    });
    await gateA.entered.promise;

    const msgEditRes = await app.inject({
      method: "PUT",
      url: `/api/playthroughs/${pt.id}/messages/${u3.id}`,
      payload: { content: "Edited live message u3" },
    });
    expect(msgEditRes.statusCode).toBe(200);

    const chEditRes = await app.inject({
      method: "PUT",
      url: `/api/playthroughs/${pt.id}/chapters/ch_1`,
      payload: {
        name: "Renamed Ch 1",
        fullSummary: "Updated Ch 1 full summary",
      },
    });
    expect(chEditRes.statusCode).toBe(200);

    const metaEditRes = await app.inject({
      method: "PUT",
      url: `/api/playthroughs/${pt.id}/meta-summary`,
      payload: { summary: "Updated Earlier Story prose" },
    });
    expect(metaEditRes.statusCode).toBe(200);

    gateA.release.resolve({
      turn: { narrative: "Turn 4 narrative." },
    });
    const turnRes = await turnPromise;
    expect(turnRes.statusCode).toBe(200);

    const turnBody = turnRes.json() as { state: Playthrough };
    expect(turnBody.state.turn).toBe(4);

    const respU3 = turnBody.state.messages.find((m) => m.id === u3.id);
    expect(respU3?.content).toBe("Edited live message u3");
    expect(respU3?.editedAt).toBeTruthy();
    const respCh1 = turnBody.state.chapters.find((c) => c.id === "ch_1");
    expect(respCh1?.name).toBe("Renamed Ch 1");
    expect(respCh1?.fullSummary).toBe("Updated Ch 1 full summary");
    expect(turnBody.state.storyMetaSummaries[0]?.summary).toBe(
      "Updated Earlier Story prose",
    );

    const diskAfterTurn = await getPlaythroughRecordAsync(dataDir, pt.id);
    expect(diskAfterTurn).not.toBeNull();
    if (!diskAfterTurn) return;

    const diskU3 = diskAfterTurn.messages.find((m) => m.id === u3.id);
    expect(diskU3?.content).toBe("Edited live message u3");
    expect(diskU3?.editedAt).toBeTruthy();
    const diskCh1 = diskAfterTurn.chapters.find((c) => c.id === "ch_1");
    expect(diskCh1?.name).toBe("Renamed Ch 1");
    expect(diskCh1?.fullSummary).toBe("Updated Ch 1 full summary");
    expect(diskAfterTurn.storyMetaSummaries[0]?.summary).toBe(
      "Updated Earlier Story prose",
    );

    const a4 = diskAfterTurn.messages.at(-1);
    expect(a4?.role).toBe("assistant");
    expect(a4?.turn).toBe(4);
    if (!a4) return;

    // Step B: retryAssistantTurn race
    const gateB = {
      entered: createDeferred<void>(),
      release: createDeferred<ProviderTurn>(),
    };
    turnGate = gateB;

    const retryPromise = retryAssistantTurn(
      dataDir,
      pt.id,
      a4.id,
      provider,
      false,
    );
    await gateB.entered.promise;

    const retryMsgEdit = editChatMessage(
      dataDir,
      pt.id,
      u3.id,
      "Edited u3 during retry",
    );
    expect(retryMsgEdit.ok).toBe(true);

    const retryChEdit = updateChapterAction(dataDir, pt.id, "ch_2", {
      fullSummary: "Updated Ch 2 during retry",
    });
    expect(retryChEdit.ok).toBe(true);

    gateB.release.resolve({
      turn: { narrative: "Retried Turn 4 narrative." },
    });
    const retryOutcome = await retryPromise;
    expect(retryOutcome.ok).toBe(true);

    const diskAfterRetry = await getPlaythroughRecordAsync(dataDir, pt.id);
    expect(diskAfterRetry).not.toBeNull();
    if (!diskAfterRetry) return;

    const finalU3 = diskAfterRetry.messages.find((m) => m.id === u3.id);
    expect(finalU3?.content).toBe("Edited u3 during retry");
    const finalCh2 = diskAfterRetry.chapters.find((c) => c.id === "ch_2");
    expect(finalCh2?.fullSummary).toBe("Updated Ch 2 during retry");
    expect(diskAfterRetry.messages.at(-1)?.content).toBe(
      "Retried Turn 4 narrative.",
    );
    expect(activeLockCount()).toBe(0);
  });

  it("resummarizeChapterAction_concurrentArchivedMessageEditInFlight_refusesStaleOverwriteOrPreservesStaleness", async () => {
    const dataDir = makeTempDir();
    const pt = createPlaythroughRecord(
      dataDir,
      "Resummarize Chapter Archived Edit Race",
    );
    appendArchivedChapter(pt, {
      id: "ch_1",
      name: "Original Ch 1",
      fullSummary: "Original summary 1",
      startTurn: 1,
      endTurn: 1,
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    appendArchivedChapter(pt, {
      id: "ch_2",
      name: "Original Ch 2",
      shortDescription: "Original short 2",
      fullSummary: "Original full summary 2",
      startTurn: 2,
      endTurn: 2,
      createdAt: "2026-01-01T00:00:00.000Z",
      userMessageId: "m_ch2_u",
      assistantMessageId: "m_ch2_a",
    });
    pt.turn = 2;
    pt.currentChapterStartedAtTurn = 3;
    updatePlaythroughRecord(dataDir, pt);

    const summarizeEntered = createDeferred<void>();
    const summarizeRelease = createDeferred<{
      name: string;
      shortDescription: string;
      fullSummary: string;
    }>();
    const provider = makeControlledProvider({
      async summarizeChapter() {
        summarizeEntered.resolve();
        return summarizeRelease.promise;
      },
    });

    const resummarizePromise = resummarizeChapterAction(
      dataDir,
      pt.id,
      "ch_2",
      provider,
    );
    await summarizeEntered.promise;

    const editRes = editChatMessage(
      dataDir,
      pt.id,
      "m_ch2_a",
      "Crucial post-start message edit",
    );
    expect(editRes.ok).toBe(true);

    const editAt = editRes.ok
      ? (editRes.state.messages.find((m) => m.id === "m_ch2_a")?.editedAt ?? "")
      : "";
    await waitForClockPast(editAt);

    summarizeRelease.resolve({
      name: "Stale Ch 2",
      shortDescription: "Stale",
      fullSummary: "Summary of pre-edit transcript",
    });
    const res = await resummarizePromise;

    const persisted = await getPlaythroughRecordAsync(dataDir, pt.id);
    expect(persisted).not.toBeNull();
    if (!persisted) return;

    const persistedCh2 = persisted.chapters.find((ch) => ch.id === "ch_2");
    expect(persistedCh2).toBeDefined();
    if (!persistedCh2) return;

    expect(persisted.messages.find((m) => m.id === "m_ch2_a")?.content).toBe(
      "Crucial post-start message edit",
    );

    if (!res.ok) {
      expect(res.status).toBe(409);
      expect(persistedCh2.name).toBe("Original Ch 2");
      expect(persistedCh2.shortDescription).toBe("Original short 2");
      expect(persistedCh2.fullSummary).toBe("Original full summary 2");
      expect(chapterSummaryIsStale(persistedCh2, persisted.messages)).toBe(
        true,
      );
    } else {
      expect(chapterSummaryIsStale(persistedCh2, persisted.messages)).toBe(
        true,
      );
    }
    expect(activeLockCount()).toBe(0);
  });

  it("recompactMetaSummaryAction_concurrentFoldedChapterEditInFlight_returns409AndPreservesStaleness", async () => {
    const dataDir = makeTempDir();
    const pt = createPlaythroughRecord(
      dataDir,
      "Recompact Meta Summary Folded Chapter Race",
    );
    for (let i = 1; i <= 5; i += 1) {
      appendArchivedChapter(pt, {
        id: `ch_${i}`,
        name: `Chapter ${i}`,
        fullSummary: `Full summary ${i}`,
        startTurn: i,
        endTurn: i,
        createdAt: `2026-01-01T00:00:0${i}.000Z`,
      });
    }
    pt.turn = 5;
    pt.currentChapterStartedAtTurn = 6;
    pt.storyMetaSummaries = [
      {
        id: "mch_1",
        chapterIds: ["ch_1", "ch_2"],
        turnRange: { start: 1, end: 2 },
        summary: "Prior meta summary",
        createdAt: "2026-01-01T00:00:10.000Z",
        updatedAt: "2026-01-01T00:00:10.000Z",
      },
    ];
    updatePlaythroughRecord(dataDir, pt);

    const compactEntered = createDeferred<void>();
    const compactRelease = createDeferred<{ summary: string }>();
    const provider = makeControlledProvider({
      async compactStorySoFar() {
        compactEntered.resolve();
        return compactRelease.promise;
      },
    });

    const recompactPromise = recompactMetaSummaryAction(
      dataDir,
      pt.id,
      provider,
    );
    await compactEntered.promise;

    const chEditRes = updateChapterAction(dataDir, pt.id, "ch_1", {
      fullSummary: "Updated Ch 1 prose while compacting",
    });
    expect(chEditRes.ok).toBe(true);

    const chUpdatedAt = chEditRes.ok
      ? (chEditRes.state.chapters.find((ch) => ch.id === "ch_1")?.updatedAt ??
        "")
      : "";
    await waitForClockPast(chUpdatedAt);

    compactRelease.resolve({ summary: "Stale compaction of old Ch 1" });
    const res = await recompactPromise;

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.status).toBe(409);
    }

    const persisted = await getPlaythroughRecordAsync(dataDir, pt.id);
    expect(persisted).not.toBeNull();
    if (!persisted) return;

    const persistedCh1 = persisted.chapters.find((ch) => ch.id === "ch_1");
    expect(persistedCh1?.fullSummary).toBe(
      "Updated Ch 1 prose while compacting",
    );
    expect(persisted.storyMetaSummaries[0]?.summary).toBe("Prior meta summary");
    expect(
      metaSummaryIsStale(persisted.storyMetaSummaries[0], persisted.chapters),
    ).toBe(true);
    expect(activeLockCount()).toBe(0);
  });

  it("postTurn_concurrentDraftClearInFlight_neverResurrectsStaleDraftInResponseOrOnDisk", async () => {
    const rootDir = makeTempDir();
    const entered = createDeferred<void>();
    const release = createDeferred<ProviderTurn>();
    const provider = makeControlledProvider({
      async generateTurn() {
        entered.resolve();
        return release.promise;
      },
    });
    const { app, dataDir } = await createTestApp(rootDir, provider);

    const pt = createPlaythroughRecord(dataDir, "Draft Clear In-Flight Race");
    const initDraftRes = await app.inject({
      method: "PUT",
      url: `/api/playthroughs/${pt.id}/draft`,
      payload: { content: "active composer draft" },
    });
    expect(initDraftRes.statusCode).toBe(200);

    const turnPromise = app.inject({
      method: "POST",
      url: "/api/turn",
      payload: {
        playthroughId: pt.id,
        input: "Step through the archway",
        suggestedChoicesEnabled: false,
      },
    });
    await entered.promise;

    const clearDraftRes = await app.inject({
      method: "PUT",
      url: `/api/playthroughs/${pt.id}/draft`,
      payload: { content: "" },
    });
    expect(clearDraftRes.statusCode).toBe(200);

    release.resolve({
      turn: { narrative: "Beyond the archway lies a courtyard." },
    });
    const turnRes = await turnPromise;
    expect(turnRes.statusCode).toBe(200);

    const turnBody = turnRes.json() as { state: Playthrough };
    expect(turnBody.state.draft).toBe("");

    const reloaded = await getPlaythroughRecordAsync(dataDir, pt.id);
    expect(reloaded).not.toBeNull();
    expect(reloaded?.draft).toBe("");

    const rawDraft = JSON.parse(
      readFileSync(playthroughDraftPath(dataDir, pt.id), "utf8"),
    ) as { draft?: unknown };
    expect(rawDraft.draft).toBe("");

    const rawRecord = JSON.parse(
      readFileSync(playthroughPath(dataDir, pt.id), "utf8"),
    ) as Record<string, unknown>;
    expect("draft" in rawRecord).toBe(false);
    expect("draftUpdatedAt" in rawRecord).toBe(false);

    expect(activeLockCount()).toBe(0);
  });

  it("turnAndRetry_concurrentChapterArchivalPhase1_returns409AndPreservesArchivedChapterAndEventChapterId", async () => {
    // Part A: lagging POST /api/turn vs concurrent closeChapterAction Phase 1
    // (continuation mode, no openingMessage, opening turn fails -> turn & tail msg id unchanged)
    {
      const rootDir = makeTempDir("bl-foundry-arch-turn-");
      const turnEntered = createDeferred<void>();
      const turnRelease = createDeferred<ProviderTurn>();
      const turnProvider = makeControlledProvider({
        async generateTurn() {
          turnEntered.resolve();
          return turnRelease.promise;
        },
      });
      const { app, dataDir } = await createTestApp(rootDir, turnProvider);

      const pt = createPlaythroughRecord(dataDir, "Archive vs Turn");
      pt.chapters = [];
      pt.storyMetaSummaries = [];
      pt.currentChapterStartedAtTurn = 1;
      pt.turn = 3;
      const liveIds = appendLiveChapterMessages(
        pt,
        1,
        3,
        MIN_CHAPTER_MESSAGES,
        "arch_turn",
      );
      updatePlaythroughRecord(dataDir, pt);

      const turnPromise = app.inject({
        method: "POST",
        url: "/api/turn",
        payload: {
          playthroughId: pt.id,
          input: "Continue onward",
          suggestedChoicesEnabled: false,
        },
      });
      await turnEntered.promise;

      const failingOpeningProvider = makeControlledProvider({
        async generateTurn() {
          throw new Error("Simulated opening failure");
        },
      });
      const closeRes = await closeChapterAction(
        dataDir,
        pt.id,
        {
          name: "Chapter 1",
          shortDescription: "Archived while turn in flight",
          fullSummary: "Full archived chapter 1",
        },
        failingOpeningProvider,
        false,
      );
      expect(closeRes.ok).toBe(true);

      turnRelease.resolve({ turn: { narrative: "Stale turn narrative." } });
      const turnRes = await turnPromise;
      expect(turnRes.statusCode).toBe(409);

      const persisted = await getPlaythroughRecordAsync(dataDir, pt.id);
      expect(persisted).not.toBeNull();
      expect(persisted?.chapters).toHaveLength(1);
      expect(persisted?.currentChapterStartedAtTurn).toBe(4);
      for (const id of liveIds) {
        const msg = persisted?.messages.find((m) => m.id === id);
        expect(msg?.hidden).toBe(true);
        expect(msg?.chapterId).toBe(persisted?.chapters[0]?.id);
      }
    }

    // Part B: lagging retryAssistantTurn vs concurrent closeChapterAction Phase 1
    {
      const dataDir = makeTempDir("bl-foundry-arch-retry-");
      const pt = createPlaythroughRecord(dataDir, "Archive vs Retry");
      pt.chapters = [];
      pt.storyMetaSummaries = [];
      pt.currentChapterStartedAtTurn = 1;
      pt.turn = 3;
      const liveIds = appendLiveChapterMessages(
        pt,
        1,
        3,
        MIN_CHAPTER_MESSAGES,
        "arch_retry",
      );
      const lastAssistantId = liveIds[liveIds.length - 1];
      pt.snapshots = {
        [lastAssistantId]: takeTurnSnapshot({ ...pt, turn: 2 }),
      };
      updatePlaythroughRecord(dataDir, pt);

      const retryEntered = createDeferred<void>();
      const retryRelease = createDeferred<ProviderTurn>();
      const retryProvider = makeControlledProvider({
        async generateTurn() {
          retryEntered.resolve();
          return retryRelease.promise;
        },
      });

      const retryPromise = retryAssistantTurn(
        dataDir,
        pt.id,
        lastAssistantId,
        retryProvider,
        false,
      );
      await retryEntered.promise;

      const failingOpeningProvider = makeControlledProvider({
        async generateTurn() {
          throw new Error("Simulated opening failure");
        },
      });
      const closeRes = await closeChapterAction(
        dataDir,
        pt.id,
        {
          name: "Chapter 1",
          shortDescription: "Archived while retry in flight",
          fullSummary: "Full archived chapter 1",
        },
        failingOpeningProvider,
        false,
      );
      expect(closeRes.ok).toBe(true);

      retryRelease.resolve({ turn: { narrative: "Stale retry narrative." } });
      const retryOutcome = await retryPromise;
      expect(retryOutcome.ok).toBe(false);
      if (!retryOutcome.ok) {
        expect(retryOutcome.status).toBe(409);
      }

      const persisted = await getPlaythroughRecordAsync(dataDir, pt.id);
      expect(persisted?.chapters).toHaveLength(1);
      expect(persisted?.currentChapterStartedAtTurn).toBe(4);
      for (const id of liveIds) {
        const msg = persisted?.messages.find((m) => m.id === id);
        expect(msg?.hidden).toBe(true);
        expect(msg?.chapterId).toBe(persisted?.chapters[0]?.id);
      }
    }

    // Part C: concurrent updateMemoryEventAction during closeChapterAction compaction preserves evt.chapterId
    {
      const dataDir = makeTempDir("bl-foundry-arch-evt-");
      const pt = createPlaythroughRecord(dataDir, "Archive Event Edit Merge");
      const t0 = "2026-01-01T00:00:00.000Z";
      for (let i = 1; i <= VERBATIM_CHAPTER_LIMIT + 1; i += 1) {
        appendArchivedChapter(pt, {
          id: `ch_${i}`,
          name: `Chapter ${i}`,
          startTurn: i,
          endTurn: i,
          createdAt: `2026-01-01T00:00:0${i}.000Z`,
        });
      }
      pt.storyMetaSummaries = [
        {
          id: "mch_1",
          chapterIds: ["ch_1"],
          turnRange: { start: 1, end: 1 },
          summary: "Seed meta",
          createdAt: t0,
          updatedAt: t0,
        },
      ];
      pt.currentChapterStartedAtTurn = VERBATIM_CHAPTER_LIMIT + 2;
      pt.turn = VERBATIM_CHAPTER_LIMIT + 4;
      appendLiveChapterMessages(
        pt,
        VERBATIM_CHAPTER_LIMIT + 2,
        pt.turn,
        MIN_CHAPTER_MESSAGES,
        "evt_live",
      );
      pt.memoryEvents.push({
        id: "ev_live_1",
        playthroughId: pt.id,
        branchId: pt.branchId,
        turn: pt.turn,
        type: "event",
        summary: "Original event summary",
        importance: 4,
        tags: ["clue"],
        createdAt: "2026-02-01T00:00:02.000Z",
      });
      updatePlaythroughRecord(dataDir, pt);

      const compactEntered = createDeferred<void>();
      const compactRelease = createDeferred<{ summary: string }>();
      const provider = makeControlledProvider({
        async compactStorySoFar() {
          compactEntered.resolve();
          return compactRelease.promise;
        },
      });

      const closePromise = closeChapterAction(
        dataDir,
        pt.id,
        {
          name: "Chapter 5",
          shortDescription: "Short 5",
          fullSummary: "Full 5",
        },
        provider,
        false,
      );
      await compactEntered.promise;

      const editEvtRes = await updateMemoryEventAction(
        dataDir,
        pt.id,
        "ev_live_1",
        { summary: "Edited event summary during compaction", pinned: true },
      );
      expect(editEvtRes.ok).toBe(true);

      compactRelease.resolve({ summary: "Compacted earlier story." });
      const closeRes = await closePromise;
      expect(closeRes.ok).toBe(true);

      const persisted = await getPlaythroughRecordAsync(dataDir, pt.id);
      const closedChapter = persisted?.chapters.at(-1);
      expect(closedChapter).toBeDefined();
      const updatedEvt = persisted?.memoryEvents.find(
        (e) => e.id === "ev_live_1",
      );
      expect(updatedEvt?.summary).toBe(
        "Edited event summary during compaction",
      );
      expect(updatedEvt?.pinned).toBe(true);
      expect(updatedEvt?.chapterId).toBe(closedChapter?.id);
    }

    expect(activeLockCount()).toBe(0);
  });

  it("retryAssistantTurn_archivedMessage_returns400AndCloseChapterRoute_concurrentEditDuringSummarize_returns409", async () => {
    // Part A: retryAssistantTurn rejects archived chapter assistant message with 400
    {
      const dataDir = makeTempDir("bl-foundry-retry-arch-");
      const pt = createPlaythroughRecord(dataDir, "Retry Archived Guard");
      appendArchivedChapter(pt, {
        id: "ch_1",
        name: "Chapter 1",
        startTurn: 1,
        endTurn: 1,
        createdAt: "2026-01-01T00:00:01.000Z",
        userMessageId: "m_ch1_u",
        assistantMessageId: "m_ch1_a",
      });
      pt.turn = 1;
      pt.currentChapterStartedAtTurn = 2;
      pt.snapshots = {
        m_ch1_a: takeTurnSnapshot({ ...pt, turn: 0, chapters: [] }),
      };
      updatePlaythroughRecord(dataDir, pt);

      const retryRes = await retryAssistantTurn(
        dataDir,
        pt.id,
        "m_ch1_a",
        new MockProvider(),
        false,
      );
      expect(retryRes.ok).toBe(false);
      if (!retryRes.ok) {
        expect(retryRes.status).toBe(400);
        expect(retryRes.error).toMatch(/archived/i);
      }

      const persisted = await getPlaythroughRecordAsync(dataDir, pt.id);
      expect(persisted?.chapters).toHaveLength(1);
      expect(persisted?.messages.find((m) => m.id === "m_ch1_u")?.hidden).toBe(
        true,
      );
      expect(
        persisted?.messages.find((m) => m.id === "m_ch1_a")?.chapterId,
      ).toBe("ch_1");
    }

    // Part B: POST /api/playthroughs/:id/close-chapter returns 409 if a closeable message is edited during summarizeChapter
    {
      const rootDir = makeTempDir("bl-foundry-close-route-race-");
      const summarizeEntered = createDeferred<void>();
      const summarizeRelease = createDeferred<{
        name: string;
        shortDescription: string;
        fullSummary: string;
      }>();
      const provider = makeControlledProvider({
        async summarizeChapter() {
          summarizeEntered.resolve();
          return summarizeRelease.promise;
        },
      });
      const { app, dataDir } = await createTestApp(rootDir, provider);

      const pt = createPlaythroughRecord(dataDir, "Close Route Summarize Race");
      pt.chapters = [];
      pt.currentChapterStartedAtTurn = 1;
      pt.turn = 3;
      const liveIds = appendLiveChapterMessages(
        pt,
        1,
        3,
        MIN_CHAPTER_MESSAGES,
        "route_live",
      );
      updatePlaythroughRecord(dataDir, pt);

      const closePromise = app.inject({
        method: "POST",
        url: `/api/playthroughs/${pt.id}/close-chapter`,
        payload: { openingMode: "continuation" },
      });
      await summarizeEntered.promise;

      const editRes = await app.inject({
        method: "PUT",
        url: `/api/playthroughs/${pt.id}/messages/${liveIds[0]}`,
        payload: { content: "Edited while summarizing" },
      });
      expect(editRes.statusCode).toBe(200);

      summarizeRelease.resolve({
        name: "Stale Chapter",
        shortDescription: "Stale",
        fullSummary: "Summarized before edit",
      });
      const closeRes = await closePromise;
      expect(closeRes.statusCode).toBe(409);

      const persisted = await getPlaythroughRecordAsync(dataDir, pt.id);
      expect(persisted?.chapters).toHaveLength(0);
      const editedMsg = persisted?.messages.find((m) => m.id === liveIds[0]);
      expect(editedMsg?.content).toBe("Edited while summarizing");
      expect(editedMsg?.hidden).toBe(false);
      expect(editedMsg?.chapterId).toBeUndefined();
    }

    expect(activeLockCount()).toBe(0);
  });
});
