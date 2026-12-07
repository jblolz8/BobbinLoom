import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import type { Playthrough } from "../src/schemas";
import { saveImageBytes } from "../src/server/imageStore";
import {
  type ChapterCompactionInput,
  MockProvider,
  type ProviderTurn,
  type TurnProvider,
  VERBATIM_CHAPTER_LIMIT,
} from "../src/server/provider";
import type { ProviderManager } from "../src/server/providerManager";
import { imageRoutes } from "../src/server/routes/images";
import { playthroughRoutes } from "../src/server/routes/playthroughs";
import { turnRoutes } from "../src/server/routes/turns";
import {
  closeChapterAction,
  MIN_CHAPTER_MESSAGES,
} from "../src/server/stateActions";
import {
  activeLockCount,
  createPlaythroughRecord,
  getPlaythroughRecord,
  mutatePlaythroughAsync,
  playthroughFolderPath,
  playthroughImagesDir,
  updatePlaythroughRecord,
} from "../src/server/store";
import { retryAssistantTurn } from "../src/server/turnActions";

const tempDirs: string[] = [];
const openApps: FastifyInstance[] = [];

function makeTempDir(prefix = "bobbinloom-phase6b-"): string {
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
    embedTexts: (texts, signal) => base.embedTexts(texts, signal),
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
  await app.register(imageRoutes, {
    dataDir,
    imagesDir,
    settingsDir,
    manager,
  });
  await app.ready();
  return { app, dataDir, imagesDir, settingsDir };
}

describe("Phase 6B two-phase concurrency guarantees", () => {
  it("turnRoute_twoPhasePostTurn_noStatePatch_mergesAllConcurrentMetadataGalleryAttachAndPortraitDelete", async () => {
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

    const pt = createPlaythroughRecord(dataDir, "Original Story Title");
    const ptImagesDir = playthroughImagesDir(dataDir, pt.id);
    const coverFile = saveImageBytes(
      Buffer.from("png-cover-1"),
      "image/png",
      ptImagesDir,
    ).file;
    const attachFile = saveImageBytes(
      Buffer.from("png-attach-2"),
      "image/png",
      ptImagesDir,
    ).file;
    const galleryFile = saveImageBytes(
      Buffer.from("png-gallery-3"),
      "image/png",
      ptImagesDir,
    ).file;
    const pKeep = saveImageBytes(
      Buffer.from("png-portrait-keep-4"),
      "image/png",
      ptImagesDir,
    ).file;
    const pDel = saveImageBytes(
      Buffer.from("png-portrait-del-5"),
      "image/png",
      ptImagesDir,
    ).file;

    const now = new Date().toISOString();
    const c1 = pt.characters[0];
    expect(c1.templateId).toBeTruthy();
    expect(pt.characterTemplates.some((tpl) => tpl.id === c1.templateId)).toBe(
      true,
    );

    c1.avatars = [
      {
        file: pKeep,
        turn: 1,
        prompt: "Keep portrait",
        providerId: "",
        model: "",
        createdAt: now,
      },
      {
        file: pDel,
        turn: 1,
        prompt: "Delete portrait",
        providerId: "",
        model: "",
        createdAt: now,
      },
    ];
    c1.avatarFile = pDel;
    pt.turn = 1;
    pt.messages = [
      {
        id: "m0",
        role: "assistant",
        content: "Opening scene in the rain.",
        turn: 1,
        createdAt: now,
      },
    ];
    updatePlaythroughRecord(dataDir, pt);

    const turnPromise = app.inject({
      method: "POST",
      url: "/api/turn",
      payload: {
        playthroughId: pt.id,
        input: "Examine the lantern.",
        suggestedChoicesEnabled: false,
      },
    });
    await entered.promise;

    const renameRes = await app.inject({
      method: "PUT",
      url: `/api/playthroughs/${pt.id}`,
      payload: { name: "Renamed Mid-Turn" },
    });
    expect(renameRes.statusCode).toBe(200);

    const tagsRes = await app.inject({
      method: "PUT",
      url: `/api/playthroughs/${pt.id}/tags`,
      payload: { tags: ["mystery", "noir"] },
    });
    expect(tagsRes.statusCode).toBe(200);
    const normalizedTags = (tagsRes.json() as Playthrough).tags ?? [];

    const draftRes = await app.inject({
      method: "PUT",
      url: `/api/playthroughs/${pt.id}/draft`,
      payload: { content: "Draft typing..." },
    });
    expect(draftRes.statusCode).toBe(200);

    const coverRes = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/cover`,
      payload: { file: coverFile },
    });
    expect(coverRes.statusCode).toBe(200);

    const attachRes = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/messages/m0/images/attach`,
      payload: { file: attachFile, label: "Clue" },
    });
    expect(attachRes.statusCode).toBe(200);

    const delPortraitRes = await app.inject({
      method: "DELETE",
      url: `/api/playthroughs/${pt.id}/characters/${c1.id}/portraits/${pDel}`,
    });
    expect(delPortraitRes.statusCode).toBe(200);

    await mutatePlaythroughAsync(dataDir, pt.id, (fresh) => {
      if (!fresh) return { result: null };
      fresh.galleryImages = [
        ...(fresh.galleryImages ?? []),
        {
          file: galleryFile,
          label: "Concurrent gallery item",
          createdAt: new Date().toISOString(),
        },
      ];
      return { state: fresh, result: fresh };
    });

    release.resolve({
      turn: {
        narrative: "The lantern reveals a scratched key.",
        statePatch: undefined,
      },
    });
    const turnRes = await turnPromise;
    expect(turnRes.statusCode).toBe(200);

    const persisted = getPlaythroughRecord(dataDir, pt.id);
    expect(persisted).not.toBeNull();
    if (!persisted) return;

    expect(persisted.turn).toBe(2);
    expect(persisted.messages.at(-1)?.role).toBe("assistant");
    expect(persisted.messages.at(-1)?.content).toBe(
      "The lantern reveals a scratched key.",
    );
    expect(persisted.name).toBe("Renamed Mid-Turn");
    expect(persisted.tags).toEqual(normalizedTags);
    expect(persisted.tags).toEqual(["theme:mystery", "theme:noir"]);
    expect(persisted.draft).toBe("Draft typing...");
    expect(persisted.cover?.file).toBe(coverFile);

    const persistedM0 = persisted.messages.find((m) => m.id === "m0");
    expect(
      (persistedM0?.images ?? []).some(
        (img) => img.file === attachFile && img.prompt === "Clue",
      ),
    ).toBe(true);
    expect(
      (persisted.galleryImages ?? []).some((g) => g.file === galleryFile),
    ).toBe(true);

    const persistedC1 = persisted.characters.find((c) => c.id === c1.id);
    expect((persistedC1?.avatars ?? []).map((a) => a.file)).toEqual([pKeep]);
    expect(persistedC1?.avatarFile).toBe(pKeep);
    expect(activeLockCount()).toBe(0);
  });

  it("retryAssistantTurn_twoPhaseRewind_preservesConcurrentEditsAndNeverResurrectsRewoundPortrait", async () => {
    const rootDir = makeTempDir();
    const fastProvider = makeControlledProvider({
      async generateTurn(input) {
        return {
          turn: {
            narrative: `Response to ${input.raw}`,
            statePatch: undefined,
          },
        };
      },
    });
    const { app, dataDir, imagesDir } = await createTestApp(
      rootDir,
      fastProvider,
    );

    const pt = createPlaythroughRecord(dataDir, "Retry Two-Phase Rewind");
    const ptImagesDir = playthroughImagesDir(dataDir, pt.id);
    const c1 = pt.characters[0];

    const p1 = saveImageBytes(
      Buffer.from("retry-portrait-1"),
      "image/png",
      ptImagesDir,
    ).file;
    const p2 = saveImageBytes(
      Buffer.from("retry-portrait-2"),
      "image/png",
      ptImagesDir,
    ).file;
    const p3 = saveImageBytes(
      Buffer.from("retry-portrait-3"),
      "image/png",
      ptImagesDir,
    ).file;
    const coverFile = saveImageBytes(
      Buffer.from("retry-cover-file"),
      "image/png",
      ptImagesDir,
    ).file;

    // Turn 1 + portrait p1
    const t1Res = await app.inject({
      method: "POST",
      url: "/api/turn",
      payload: {
        playthroughId: pt.id,
        input: "Turn 1 step",
        suggestedChoicesEnabled: false,
      },
    });
    expect(t1Res.statusCode).toBe(200);

    const p1Res = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/characters/${c1.id}/portrait`,
      payload: { file: p1, label: "Portrait 1" },
    });
    expect(p1Res.statusCode).toBe(200);

    // Turn 2 (snapshot captures [p1] before Turn 2)
    const t2Res = await app.inject({
      method: "POST",
      url: "/api/turn",
      payload: {
        playthroughId: pt.id,
        input: "Turn 2 step",
        suggestedChoicesEnabled: false,
      },
    });
    expect(t2Res.statusCode).toBe(200);
    const t2Body = t2Res.json() as { state: Playthrough };
    const m2 = t2Body.state.messages.at(-1);
    expect(m2?.role).toBe("assistant");
    if (!m2) return;

    // Turn 3 + portrait p2 + manual cover (p2 syncs onto Turn 3's HEAD snapshot,
    // leaving Turn 2's snapshot with [p1] so retrying m2 genuinely rewinds p2)
    const t3Res = await app.inject({
      method: "POST",
      url: "/api/turn",
      payload: {
        playthroughId: pt.id,
        input: "Turn 3 step",
        suggestedChoicesEnabled: false,
      },
    });
    expect(t3Res.statusCode).toBe(200);

    const p2Res = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/characters/${c1.id}/portrait`,
      payload: { file: p2, label: "Portrait 2" },
    });
    expect(p2Res.statusCode).toBe(200);

    const coverRes = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/cover`,
      payload: { file: coverFile },
    });
    expect(coverRes.statusCode).toBe(200);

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
      m2.id,
      retryProvider,
      false,
      65536,
      undefined,
      undefined,
      imagesDir,
    );
    await retryEntered.promise;

    const draftRes = await app.inject({
      method: "PUT",
      url: `/api/playthroughs/${pt.id}/draft`,
      payload: { content: "Draft written during retry" },
    });
    expect(draftRes.statusCode).toBe(200);

    const clearCoverRes = await app.inject({
      method: "DELETE",
      url: `/api/playthroughs/${pt.id}/cover`,
    });
    expect(clearCoverRes.statusCode).toBe(200);

    const p3Res = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/characters/${c1.id}/portrait`,
      payload: { file: p3, label: "Portrait 3" },
    });
    expect(p3Res.statusCode).toBe(200);

    retryRelease.resolve({
      turn: {
        narrative: "Regenerated Turn 2 narrative.",
        statePatch: undefined,
      },
    });
    const retryResult = await retryPromise;
    expect(retryResult.ok).toBe(true);

    const finalPt = getPlaythroughRecord(dataDir, pt.id);
    expect(finalPt).not.toBeNull();
    if (!finalPt) return;

    const finalC1 = finalPt.characters.find((c) => c.id === c1.id);
    expect((finalC1?.avatars ?? []).map((a) => a.file)).toEqual([p1, p3]);
    expect(finalC1?.avatarFile).toBe(p3);
    expect(existsSync(join(ptImagesDir, p2))).toBe(false);
    expect(existsSync(join(ptImagesDir, p3))).toBe(true);
    expect(finalPt.draft).toBe("Draft written during retry");
    expect(finalPt.cover).toBeUndefined();
    expect(existsSync(join(ptImagesDir, coverFile))).toBe(false);
    expect(activeLockCount()).toBe(0);
  });

  it("turnRoute_twoPhasePostTurn_concurrentTurnTruncateOrDelete_returns409Or404WithoutResurrection", async () => {
    const rootDir = makeTempDir();
    let pauseGate: {
      entered: Deferred<void>;
      release: Deferred<ProviderTurn>;
    } | null = null;

    const provider = makeControlledProvider({
      async generateTurn(input) {
        if (pauseGate) {
          const gate = pauseGate;
          pauseGate = null;
          gate.entered.resolve();
          return gate.release.promise;
        }
        return {
          turn: {
            narrative: `Instant narrative for ${input.raw}`,
            statePatch: undefined,
          },
        };
      },
    });
    const { app, dataDir } = await createTestApp(rootDir, provider);

    // Case A: concurrent POST /api/turn -> Turn A returns 409, Turn B preserved
    {
      const ptA = createPlaythroughRecord(dataDir, "Race Case A");
      const seedA = await app.inject({
        method: "POST",
        url: "/api/turn",
        payload: {
          playthroughId: ptA.id,
          input: "Initial A",
          suggestedChoicesEnabled: false,
        },
      });
      expect(seedA.statusCode).toBe(200);

      const gateA = {
        entered: createDeferred<void>(),
        release: createDeferred<ProviderTurn>(),
      };
      pauseGate = gateA;

      const turnAPromise = app.inject({
        method: "POST",
        url: "/api/turn",
        payload: {
          playthroughId: ptA.id,
          input: "Turn A",
          suggestedChoicesEnabled: false,
        },
      });
      await gateA.entered.promise;

      const turnBRes = await app.inject({
        method: "POST",
        url: "/api/turn",
        payload: {
          playthroughId: ptA.id,
          input: "Turn B",
          suggestedChoicesEnabled: false,
        },
      });
      expect(turnBRes.statusCode).toBe(200);

      gateA.release.resolve({
        turn: {
          narrative: "Stale Turn A narrative",
          statePatch: undefined,
        },
      });
      const turnARes = await turnAPromise;
      expect(turnARes.statusCode).toBe(409);
      expect((turnARes.json() as { error: string }).error).toMatch(
        /timeline changed/i,
      );

      const persistedA = getPlaythroughRecord(dataDir, ptA.id);
      expect(persistedA?.turn).toBe(2);
      expect(
        persistedA?.messages.some(
          (m) => m.content === "Instant narrative for Turn B",
        ),
      ).toBe(true);
      expect(
        persistedA?.messages.some(
          (m) => m.content === "Stale Turn A narrative",
        ),
      ).toBe(false);
    }

    // Case B: concurrent POST /api/playthroughs/:id/truncate -> Turn A returns 409
    {
      const ptB = createPlaythroughRecord(dataDir, "Race Case B");
      const s1 = await app.inject({
        method: "POST",
        url: "/api/turn",
        payload: {
          playthroughId: ptB.id,
          input: "Turn 1",
          suggestedChoicesEnabled: false,
        },
      });
      expect(s1.statusCode).toBe(200);
      const s2 = await app.inject({
        method: "POST",
        url: "/api/turn",
        payload: {
          playthroughId: ptB.id,
          input: "Turn 2",
          suggestedChoicesEnabled: false,
        },
      });
      expect(s2.statusCode).toBe(200);
      const stateAfterS2 = (s2.json() as { state: Playthrough }).state;
      const u2Id = stateAfterS2.messages[2].id;

      const gateB = {
        entered: createDeferred<void>(),
        release: createDeferred<ProviderTurn>(),
      };
      pauseGate = gateB;

      const turnAPromise = app.inject({
        method: "POST",
        url: "/api/turn",
        payload: {
          playthroughId: ptB.id,
          input: "Turn 3 stale",
          suggestedChoicesEnabled: false,
        },
      });
      await gateB.entered.promise;

      const truncRes = await app.inject({
        method: "POST",
        url: `/api/playthroughs/${ptB.id}/truncate`,
        payload: { messageId: u2Id },
      });
      expect(truncRes.statusCode).toBe(200);

      gateB.release.resolve({
        turn: {
          narrative: "Stale Turn 3 post-truncate",
          statePatch: undefined,
        },
      });
      const turnARes = await turnAPromise;
      expect(turnARes.statusCode).toBe(409);
      expect((turnARes.json() as { error: string }).error).toMatch(
        /timeline changed/i,
      );

      const persistedB = getPlaythroughRecord(dataDir, ptB.id);
      expect(persistedB?.turn).toBe(1);
      expect(persistedB?.messages).toHaveLength(2);
      expect(
        persistedB?.messages.some(
          (m) => m.content === "Stale Turn 3 post-truncate",
        ),
      ).toBe(false);
    }

    // Case C: concurrent DELETE /api/playthroughs/:id -> Turn A returns 404 without resurrecting folder
    {
      const ptC = createPlaythroughRecord(dataDir, "Race Case C");
      const seedC = await app.inject({
        method: "POST",
        url: "/api/turn",
        payload: {
          playthroughId: ptC.id,
          input: "Initial C",
          suggestedChoicesEnabled: false,
        },
      });
      expect(seedC.statusCode).toBe(200);

      const gateC = {
        entered: createDeferred<void>(),
        release: createDeferred<ProviderTurn>(),
      };
      pauseGate = gateC;

      const turnAPromise = app.inject({
        method: "POST",
        url: "/api/turn",
        payload: {
          playthroughId: ptC.id,
          input: "Turn 2 zombie",
          suggestedChoicesEnabled: false,
        },
      });
      await gateC.entered.promise;

      const delRes = await app.inject({
        method: "DELETE",
        url: `/api/playthroughs/${ptC.id}`,
      });
      expect(delRes.statusCode).toBe(200);

      gateC.release.resolve({
        turn: {
          narrative: "Zombie Turn 2",
          statePatch: undefined,
        },
      });
      const turnARes = await turnAPromise;
      expect(turnARes.statusCode).toBe(404);
      expect(existsSync(playthroughFolderPath(dataDir, ptC.id))).toBe(false);
      expect(getPlaythroughRecord(dataDir, ptC.id)).toBeNull();
    }

    expect(activeLockCount()).toBe(0);
  });

  it("closeChapterAction_twoPhaseArchiveAndOpening_concurrentTurnReturns409AndPreservesCommittedWork", async () => {
    const rootDir = makeTempDir();
    const instantTurnProvider = makeControlledProvider({
      async generateTurn(input) {
        return {
          turn: {
            narrative: `Concurrent turn: ${input.raw}`,
            statePatch: undefined,
          },
        };
      },
    });
    const { app, dataDir } = await createTestApp(rootDir, instantTurnProvider);

    const pt = createPlaythroughRecord(dataDir, "Close Chapter Two-Phase");
    const existingChapterCount = VERBATIM_CHAPTER_LIMIT + 1;
    for (let i = 1; i <= existingChapterCount; i += 1) {
      const chId = `ch_${i}`;
      const startTurn = (i - 1) * 2 + 1;
      const endTurn = startTurn + 1;
      const uId = `ch${i}_u`;
      const aId = `ch${i}_a`;
      const chTs = `2026-01-0${i}T00:00:00.000Z`;
      pt.messages.push(
        {
          id: uId,
          role: "user",
          content: `Archived user ${i}`,
          turn: startTurn,
          chapterId: chId,
          hidden: true,
          createdAt: chTs,
        },
        {
          id: aId,
          role: "assistant",
          content: `Archived assistant ${i}`,
          turn: endTurn,
          chapterId: chId,
          hidden: true,
          createdAt: chTs,
        },
      );
      pt.chapters.push({
        id: chId,
        name: `Chapter ${i}`,
        shortDescription: `Short ${i}`,
        fullSummary: `Full summary ${i}`,
        turnRange: { start: startTurn, end: endTurn },
        messageIds: [uId, aId],
        memoryEventIds: [],
        createdAt: chTs,
      });
      pt.turn = endTurn;
    }

    pt.storyMetaSummaries = [
      {
        id: "mch_1",
        chapterIds: ["ch_1"],
        turnRange: { start: 1, end: 2 },
        summary: "Seed meta summary",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ];

    const chapterStartTurn = pt.turn + 1;
    pt.currentChapterStartedAtTurn = chapterStartTurn;
    const pairCount = Math.ceil(MIN_CHAPTER_MESSAGES / 2);
    for (let k = 0; k < pairCount; k += 1) {
      const turnNum = chapterStartTurn + k;
      const ts = `2026-02-01T00:00:${String(k).padStart(2, "0")}.000Z`;
      pt.messages.push(
        {
          id: `live_u_${k}`,
          role: "user",
          content: `Live user ${turnNum}`,
          turn: turnNum,
          createdAt: ts,
        },
        {
          id: `live_a_${k}`,
          role: "assistant",
          content: `Live assistant ${turnNum}`,
          turn: turnNum,
          createdAt: ts,
        },
      );
      pt.turn = turnNum;
    }
    updatePlaythroughRecord(dataDir, pt);

    // Phase 1 race: pause inside compactStorySoFar, commit concurrent turn, release -> 409
    const compactEntered = createDeferred<void>();
    const compactRelease = createDeferred<{ summary: string }>();
    const phase1Provider = makeControlledProvider({
      async compactStorySoFar(_input: ChapterCompactionInput) {
        compactEntered.resolve();
        return compactRelease.promise;
      },
    });

    const close1Promise = closeChapterAction(
      dataDir,
      pt.id,
      {
        name: "Chapter 5 Attempt 1",
        shortDescription: "Short 5a",
        fullSummary: "Full summary 5a",
      },
      phase1Provider,
      false,
    );
    await compactEntered.promise;

    const concTurn1Res = await app.inject({
      method: "POST",
      url: "/api/turn",
      payload: {
        playthroughId: pt.id,
        input: "Phase 1 concurrent move",
        suggestedChoicesEnabled: false,
      },
    });
    expect(concTurn1Res.statusCode).toBe(200);

    compactRelease.resolve({ summary: "Stale Phase 1 compaction prose" });
    const close1Outcome = await close1Promise;
    expect(close1Outcome.ok).toBe(false);
    if (!close1Outcome.ok) {
      expect(close1Outcome.status).toBe(409);
    }

    const afterPhase1 = getPlaythroughRecord(dataDir, pt.id);
    expect(afterPhase1).not.toBeNull();
    if (!afterPhase1) return;
    expect(afterPhase1.chapters).toHaveLength(existingChapterCount);
    expect(afterPhase1.storyMetaSummaries[0].summary).toBe("Seed meta summary");
    expect(
      afterPhase1.messages.some(
        (m) => m.content === "Concurrent turn: Phase 1 concurrent move",
      ),
    ).toBe(true);

    // Phase 2 race: compactStorySoFar instant, pause inside generateTurn (opening),
    // commit concurrent turn while Phase 1 archive is already on disk, release -> 409
    const openingEntered = createDeferred<void>();
    const openingRelease = createDeferred<ProviderTurn>();
    const phase2Provider = makeControlledProvider({
      async compactStorySoFar() {
        return { summary: "Phase 2 committed compaction prose" };
      },
      async generateTurn() {
        openingEntered.resolve();
        return openingRelease.promise;
      },
    });

    const close2Promise = closeChapterAction(
      dataDir,
      pt.id,
      {
        name: "Chapter 5 Committed",
        shortDescription: "Short 5",
        fullSummary: "Full summary 5",
      },
      phase2Provider,
      false,
    );
    await openingEntered.promise;

    const committedMidPhase2 = getPlaythroughRecord(dataDir, pt.id);
    expect(committedMidPhase2?.chapters).toHaveLength(existingChapterCount + 1);

    const concTurn2Res = await app.inject({
      method: "POST",
      url: "/api/turn",
      payload: {
        playthroughId: pt.id,
        input: "Phase 2 concurrent move",
        suggestedChoicesEnabled: false,
      },
    });
    expect(concTurn2Res.statusCode).toBe(200);

    openingRelease.resolve({
      turn: {
        narrative: "Stale chapter opening narrative",
        statePatch: undefined,
      },
    });
    const close2Outcome = await close2Promise;
    expect(close2Outcome.ok).toBe(false);
    if (!close2Outcome.ok) {
      expect(close2Outcome.status).toBe(409);
    }

    const afterPhase2 = getPlaythroughRecord(dataDir, pt.id);
    expect(afterPhase2).not.toBeNull();
    if (!afterPhase2) return;

    expect(afterPhase2.chapters).toHaveLength(existingChapterCount + 1);
    expect(
      afterPhase2.chapters.some((ch) => ch.name === "Chapter 5 Committed"),
    ).toBe(true);
    expect(afterPhase2.storyMetaSummaries[0].summary).toBe(
      "Phase 2 committed compaction prose",
    );
    expect(
      afterPhase2.messages.some(
        (m) => m.content === "Concurrent turn: Phase 2 concurrent move",
      ),
    ).toBe(true);
    expect(
      afterPhase2.messages.some(
        (m) => m.content === "Stale chapter opening narrative",
      ),
    ).toBe(false);
    expect(activeLockCount()).toBe(0);
  });
});
