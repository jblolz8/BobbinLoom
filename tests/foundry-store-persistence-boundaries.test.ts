import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createInitialPlaythrough,
  takeTurnSnapshot,
} from "../src/engine/playthroughFactory";
import {
  LorebookEntrySchema,
  type LorebookFile,
  type MemoryEvent,
  type Playthrough,
  type PlaythroughListResponse,
} from "../src/schemas";
import { saveImageBytes } from "../src/server/imageStore";
import { buildApp } from "../src/server/index";
import {
  backupFile,
  isBackupEntryName,
  quarantineFile,
  quarantineFolder,
} from "../src/server/persistence";
import { MockProvider, type TurnProvider } from "../src/server/provider";
import type { ProviderManager } from "../src/server/providerManager";
import { playthroughRoutes } from "../src/server/routes/playthroughs";
import {
  createPlaythroughRecord,
  deletePlaythroughRecord,
  deletePlaythroughRecordAsync,
  folderContainsId,
  getCharacterAvatarPath,
  getPlaythroughRecord,
  getPlaythroughRecordAsync,
  invalidatePlaythroughCache,
  listPlaythroughSummaries,
  playthroughDraftPath,
  playthroughPath,
  saveLorebook,
  updatePlaythroughRecord,
  writePlaythroughDraftAsync,
} from "../src/server/store";

const tempDirs: string[] = [];
const appsToClose: FastifyInstance[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createStubProviderManager(): ProviderManager {
  const mockProvider = new MockProvider();
  return {
    getProvider: () => mockProvider,
    getTagProvider: () => mockProvider,
    getContextWindow: () => 32768,
    getMaxTokens: () => 1200,
    generationTextProviderId: () => null,
    chapterTextProviderId: () => null,
    characterTextProviderId: () => null,
    tagTextProviderId: () => null,
    activeEmbeddingModel: () => null,
    getEmbeddingProvider: () => null,
  } as unknown as ProviderManager;
}

function createIsolatedDirs(baseParent: string) {
  const dataDir = join(baseParent, "playthroughs");
  const imagesDir = join(baseParent, "images");
  const settingsDir = join(baseParent, "settings");
  const charactersDir = join(baseParent, "characters");
  const personasDir = join(baseParent, "personas");
  const lorebooksDir = join(baseParent, "lorebooks");

  for (const dir of [
    dataDir,
    imagesDir,
    settingsDir,
    charactersDir,
    personasDir,
    lorebooksDir,
  ]) {
    mkdirSync(dir, { recursive: true });
  }

  return {
    dataDir,
    imagesDir,
    settingsDir,
    charactersDir,
    personasDir,
    lorebooksDir,
  };
}

async function mountPlaythroughApp(
  dirs: ReturnType<typeof createIsolatedDirs>,
): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  appsToClose.push(app);
  await app.register(playthroughRoutes, {
    dataDir: dirs.dataDir,
    imagesDir: dirs.imagesDir,
    charactersDir: dirs.charactersDir,
    settingsDir: dirs.settingsDir,
    personasDir: dirs.personasDir,
    lorebooksDir: dirs.lorebooksDir,
    manager: createStubProviderManager(),
  });
  return app;
}

function seedOrderedPlaythroughs(
  dirs: ReturnType<typeof createIsolatedDirs>,
): void {
  const entries = [
    { name: "P1", updatedAt: "2026-01-05T00:00:00.000Z" },
    { name: "P2", updatedAt: "2026-01-04T00:00:00.000Z" },
    { name: "P3", updatedAt: "2026-01-03T00:00:00.000Z" },
    { name: "P4", updatedAt: "2026-01-02T00:00:00.000Z" },
    { name: "P5", updatedAt: "2026-01-01T00:00:00.000Z" },
  ];

  for (const entry of entries) {
    const pt = createPlaythroughRecord(
      dirs.dataDir,
      entry.name,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        personasDir: dirs.personasDir,
        charactersDir: dirs.charactersDir,
      },
    );
    pt.updatedAt = entry.updatedAt;
    updatePlaythroughRecord(dirs.dataDir, pt);
  }
}

afterEach(async () => {
  vi.useRealTimers();
  invalidatePlaythroughCache();
  for (const app of appsToClose.splice(0)) {
    await app.close();
  }
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("playthroughStore_pathTraversalIds_rejectsEscapesWithoutMutatingOrDeletingExternalDirs", () => {
  function encodePathSegment(id: string): string {
    if (id === ".") return "%2e";
    if (id === "..") return "%2e%2e";
    return encodeURIComponent(id);
  }

  async function assertRejectsMalformedId(badId: string): Promise<void> {
    // Deeply nested sandbox guarantees even unfixed `join(dataDir, "..")` deletes stay inside `root`.
    const root = makeTempDir("bl-trav-");
    const safeParent = join(root, "outer", "inner");
    const dirs = createIsolatedDirs(safeParent);
    const siblingDir = join(safeParent, "sibling");
    mkdirSync(siblingDir, { recursive: true });
    const siblingFile = join(siblingDir, "sibling.json");
    writeFileSync(siblingFile, '{"keep":true}', "utf8");

    const outerCanary = join(root, "outer", "outer-canary.json");
    writeFileSync(outerCanary, '{"canary":true}', "utf8");

    const validPt = createPlaythroughRecord(
      dirs.dataDir,
      "Safe Story",
      undefined,
      undefined,
      undefined,
      undefined,
      {
        personasDir: dirs.personasDir,
        charactersDir: dirs.charactersDir,
      },
    );
    const app = await mountPlaythroughApp(dirs);

    expect(getPlaythroughRecord(dirs.dataDir, badId)).toBeNull();
    await expect(
      getPlaythroughRecordAsync(dirs.dataDir, badId),
    ).resolves.toBeNull();
    await expect(
      writePlaythroughDraftAsync(dirs.dataDir, badId, "injected"),
    ).resolves.toBeNull();
    expect(deletePlaythroughRecord(dirs.dataDir, badId)).toBe(false);
    await expect(
      deletePlaythroughRecordAsync(dirs.dataDir, badId),
    ).resolves.toBe(false);

    if (badId !== "") {
      const enc = encodePathSegment(badId);

      const getRes = await app.inject({
        method: "GET",
        url: `/api/playthroughs/${enc}`,
      });
      expect([400, 404]).toContain(getRes.statusCode);

      const putRes = await app.inject({
        method: "PUT",
        url: `/api/playthroughs/${enc}/draft`,
        payload: { content: "x" },
      });
      expect([400, 404]).toContain(putRes.statusCode);

      const delRes = await app.inject({
        method: "DELETE",
        url: `/api/playthroughs/${enc}`,
      });
      expect([400, 404]).toContain(delRes.statusCode);
    }

    expect(existsSync(siblingFile)).toBe(true);
    expect(readFileSync(siblingFile, "utf8")).toBe('{"keep":true}');
    expect(existsSync(join(siblingDir, "draft.json"))).toBe(false);
    expect(existsSync(outerCanary)).toBe(true);
    expect(existsSync(dirs.dataDir)).toBe(true);
    expect(getPlaythroughRecord(dirs.dataDir, validPt.id)).not.toBeNull();
  }

  it.each(["a/b", "bad\0id"])(
    "rejects non-existent slash/NUL ID %j without mutating or deleting external files",
    async (badId) => {
      await assertRejectsMalformedId(badId);
    },
  );

  it.each(["", ".", "..", "../sibling", "..\\sibling"])(
    "rejects traversal/empty ID %j without mutating or deleting external files",
    async (badId) => {
      await assertRejectsMalformedId(badId);
    },
  );
});

describe("folderContainsId_nonObjectJsonPayloads_returnsFalseWithoutThrowing", () => {
  it.each(["42", "[]", '"text"', "true"])(
    "returns false without throwing for raw JSON payload %s",
    (rawJson) => {
      const folder = makeTempDir("bl-folder-json-");
      writeFileSync(join(folder, "stray.json"), rawJson, "utf8");

      expect(folderContainsId(folder, "play_x")).toBe(false);
    },
  );

  it("folderContainsId returns false without throwing for raw JSON payload null", () => {
    const folder = makeTempDir("bl-folder-json-");
    writeFileSync(join(folder, "stray.json"), "null", "utf8");

    expect(folderContainsId(folder, "play_x")).toBe(false);
  });
});

describe("listPlaythroughSummaries_paginationCoordinateBoundaries_neverWrapsNegativeSlicesOrBypassesPageSize", () => {
  it("returns empty page with accurate total for past-end page=99, pageSize=2", () => {
    const root = makeTempDir("bl-page-store-");
    const dirs = createIsolatedDirs(root);
    seedOrderedPlaythroughs(dirs);

    const res = listPlaythroughSummaries(dirs.dataDir, {
      page: 99,
      pageSize: 2,
    });

    expect(res.total).toBe(5);
    expect(res.playthroughs.map((p) => p.name)).toEqual([]);
  });

  it.each([
    { page: -1, pageSize: 2, expectedNames: ["P1", "P2"] },
    { page: 0, pageSize: 2, expectedNames: ["P1", "P2"] },
    { page: 1, pageSize: 0, expectedNames: ["P1"] },
    { page: 1, pageSize: -2, expectedNames: ["P1"] },
    { page: 1.9, pageSize: 2.8, expectedNames: ["P1", "P2"] },
    { page: Number.NaN, pageSize: 2, expectedNames: ["P1", "P2"] },
  ])(
    "clamps store pagination for page=$page, pageSize=$pageSize",
    ({ page, pageSize, expectedNames }) => {
      const root = makeTempDir("bl-page-store-");
      const dirs = createIsolatedDirs(root);
      seedOrderedPlaythroughs(dirs);

      const res = listPlaythroughSummaries(dirs.dataDir, { page, pageSize });

      expect(res.total).toBe(5);
      expect(res.playthroughs.map((p) => p.name)).toEqual(expectedNames);
    },
  );

  it.each([
    { query: "page=-1&pageSize=2", expectedNames: ["P1", "P2"] },
    { query: "page=0&pageSize=2", expectedNames: ["P1", "P2"] },
    { query: "page=1&pageSize=-2", expectedNames: ["P1"] },
    { query: "page=abc&pageSize=2", expectedNames: ["P1", "P2"] },
  ])(
    "clamps HTTP GET /api/playthroughs?$query",
    async ({ query, expectedNames }) => {
      const root = makeTempDir("bl-page-http-");
      const dirs = createIsolatedDirs(root);
      seedOrderedPlaythroughs(dirs);
      const app = await mountPlaythroughApp(dirs);

      const res = await app.inject({
        method: "GET",
        url: `/api/playthroughs?${query}`,
      });

      expect(res.statusCode).toBe(200);
      const body = JSON.parse(res.body) as PlaythroughListResponse;
      expect(body.total).toBe(5);
      expect(body.playthroughs.map((p) => p.name)).toEqual(expectedNames);
    },
  );
});

it("listPlaythroughSummaries_legacyFlatFilePromotion_stripsSnapshotEmbeddingsAndOmitsInlineDraft", () => {
  const root = makeTempDir("bl-legacy-promote-");
  const dirs = createIsolatedDirs(root);

  const pt = createInitialPlaythrough("Legacy Flat");
  pt.turn = 1;
  const ev1: MemoryEvent = {
    id: "ev_legacy_1",
    playthroughId: pt.id,
    branchId: pt.branchId,
    turn: 1,
    type: "event",
    summary: "Met Mira at the crossroads",
    importance: 3,
    tags: ["intro"],
    embedding: [0.5, 0.5],
    embeddingModel: "legacy-model",
    createdAt: "2026-01-01T00:00:00.000Z",
  };
  pt.memoryEvents.push(ev1);
  pt.snapshots = {
    msg_a1: {
      ...takeTurnSnapshot(pt),
      memoryEvents: [
        {
          ...ev1,
          embedding: [0.5, 0.5],
          embeddingModel: "legacy-model",
        },
      ],
    },
  };
  pt.draft = "flat inline draft";
  pt.draftUpdatedAt = "2026-01-01T00:00:00.000Z";

  const legacyPath = join(dirs.dataDir, `${pt.id}.json`);
  writeFileSync(legacyPath, JSON.stringify(pt), "utf8");
  invalidatePlaythroughCache();

  listPlaythroughSummaries(dirs.dataDir);

  const folderFilePath = playthroughPath(dirs.dataDir, pt.id);
  const draftSidecarPath = playthroughDraftPath(dirs.dataDir, pt.id);
  expect(existsSync(legacyPath)).toBe(false);
  expect(existsSync(folderFilePath)).toBe(true);

  const rawFolderJson = JSON.parse(readFileSync(folderFilePath, "utf8")) as {
    draft?: unknown;
    draftUpdatedAt?: unknown;
    snapshots?: Record<
      string,
      {
        memoryEvents?: Array<{
          embedding?: unknown;
          embeddingModel?: unknown;
        }>;
      }
    >;
  };

  expect(rawFolderJson).not.toHaveProperty("draft");
  expect(rawFolderJson).not.toHaveProperty("draftUpdatedAt");

  const snapEvent = rawFolderJson.snapshots?.msg_a1?.memoryEvents?.[0];
  expect(snapEvent).toBeDefined();
  expect(snapEvent).not.toHaveProperty("embedding");
  expect(snapEvent).not.toHaveProperty("embeddingModel");

  expect(existsSync(draftSidecarPath)).toBe(true);
  const rawDraftJson = JSON.parse(
    readFileSync(draftSidecarPath, "utf8"),
  ) as unknown;
  expect(rawDraftJson).toEqual({
    draft: "flat inline draft",
    draftUpdatedAt: "2026-01-01T00:00:00.000Z",
  });
  expect(getPlaythroughRecord(dirs.dataDir, pt.id)?.draft).toBe(
    "flat inline draft",
  );
});

it("listPlaythroughSummaries_afterQuarantiningCorruptFile_subsequentScanReportsZeroFailures", () => {
  const root = makeTempDir("bl-quarantine-cache-");
  const dirs = createIsolatedDirs(root);

  createPlaythroughRecord(
    dirs.dataDir,
    "Healthy Story",
    undefined,
    undefined,
    undefined,
    undefined,
    {
      personasDir: dirs.personasDir,
      charactersDir: dirs.charactersDir,
    },
  );
  const corruptPath = join(dirs.dataDir, "bad_flat.json");
  writeFileSync(corruptPath, "{broken", "utf8");
  invalidatePlaythroughCache();

  const scan1 = listPlaythroughSummaries(dirs.dataDir);
  const scan2 = listPlaythroughSummaries(dirs.dataDir);

  expect(scan1.playthroughs).toHaveLength(1);
  expect(scan1.failures).toHaveLength(1);
  expect(scan1.failures[0].id).toBe("bad_flat");
  expect(existsSync(corruptPath)).toBe(false);
  expect(scan1.failures[0].backupPath).toBeDefined();
  expect(existsSync(scan1.failures[0].backupPath as string)).toBe(true);
  expect(
    isBackupEntryName(basename(scan1.failures[0].backupPath as string)),
  ).toBe(true);

  expect(scan2.playthroughs).toHaveLength(1);
  expect(scan2.failures).toEqual([]);
});

describe("persistence_sameSecondBackupAndQuarantineBurst_neverOverwritesOrFailsPriorSidecars", () => {
  it.each(["quarantineFile", "backupFile", "quarantineFolder"] as const)(
    "preserves all 5 distinct sidecars within the same second for %s",
    (mode) => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-12-12T09:05:45.000Z"));

      const dir = makeTempDir("bl-burst-");
      const targetPath = join(dir, "target.json");
      const folderPath = join(dir, "folder");
      const returnedPaths: string[] = [];

      for (let k = 0; k < 5; k += 1) {
        let resultPath: string | null = null;
        if (mode === "quarantineFile") {
          writeFileSync(targetPath, `{"v":${k}}`, "utf8");
          resultPath = quarantineFile(targetPath, "corrupt");
          expect(existsSync(targetPath)).toBe(false);
        } else if (mode === "backupFile") {
          writeFileSync(targetPath, `{"v":${k}}`, "utf8");
          resultPath = backupFile(targetPath);
        } else {
          mkdirSync(folderPath, { recursive: true });
          writeFileSync(join(folderPath, "marker.txt"), `folder-${k}`, "utf8");
          resultPath = quarantineFolder(folderPath);
          expect(existsSync(folderPath)).toBe(false);
        }

        expect(resultPath).not.toBeNull();
        const sidecar = resultPath as string;
        expect(isBackupEntryName(basename(sidecar))).toBe(true);
        returnedPaths.push(sidecar);
      }

      expect(new Set(returnedPaths).size).toBe(5);

      for (let k = 0; k < 5; k += 1) {
        const sidecar = returnedPaths[k];
        if (mode === "quarantineFolder") {
          expect(readFileSync(join(sidecar, "marker.txt"), "utf8")).toBe(
            `folder-${k}`,
          );
        } else {
          expect(readFileSync(sidecar, "utf8")).toBe(`{"v":${k}}`);
        }
      }
    },
  );
});

describe("buildApp isolation, deferred cover resolution, and 400 route validation", () => {
  it("listPlaythroughSummaries defers resolveCover until after filtering and pagination", () => {
    const root = makeTempDir("bl-defer-cover-");
    const dirs = createIsolatedDirs(root);
    seedOrderedPlaythroughs(dirs);

    const probedIds: string[] = [];
    const res = listPlaythroughSummaries(dirs.dataDir, {
      page: 2,
      pageSize: 2,
      resolveCover: (p) => {
        probedIds.push(p.id);
        return null;
      },
    });

    expect(res.total).toBe(5);
    expect(res.playthroughs.map((p) => p.name)).toEqual(["P3", "P4"]);
    expect(probedIds).toHaveLength(2);
    expect(probedIds).toEqual(res.playthroughs.map((p) => p.id));
  });

  it("returns 400 instead of 500 for malformed payloads on POST /api/playthroughs, PUT /tags, and POST /branch", async () => {
    const root = makeTempDir("bl-400-routes-");
    const dirs = createIsolatedDirs(root);
    const pt = createPlaythroughRecord(dirs.dataDir, "Validation Target");
    const app = await mountPlaythroughApp(dirs);

    const createBad = await app.inject({
      method: "POST",
      url: "/api/playthroughs",
      payload: { name: "" },
    });
    expect(createBad.statusCode).toBe(400);

    const tagsBad = await app.inject({
      method: "PUT",
      url: `/api/playthroughs/${pt.id}/tags`,
      payload: { tags: "not-an-array" },
    });
    expect(tagsBad.statusCode).toBe(400);

    const branchBad = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/branch`,
      payload: { messageId: "" },
    });
    expect(branchBad.statusCode).toBe(400);
  });

  it("buildApp isolates lorebooksDir and non-sibling imagesDir across turn, stream, retry, flesh-out, close-chapter, and save-to-library", async () => {
    const root = makeTempDir("bl-buildapp-iso-");
    const dirs = createIsolatedDirs(root);
    const nonSiblingImagesDir = makeTempDir("bl-nonsib-img-");

    const sentinelBookId = "lb_isolated_sentinel";
    const sentinelLorebook: LorebookFile = {
      name: "Isolated Lorebook",
      scanDepth: 4,
      caseSensitive: false,
      matchWholeWords: false,
      entries: {
        "1": LorebookEntrySchema.parse({
          uid: 1,
          key: ["starforge"],
          comment: "Starforge Entry",
          content: "ISOLATED_LORE_SENTINEL_CONTENT",
        }),
      },
    };
    saveLorebook(sentinelBookId, sentinelLorebook, dirs.lorebooksDir);

    const observedLoreLookups: string[] = [];
    const observedFleshOutContexts: string[] = [];
    const baseMock = new MockProvider();
    const recordingProvider: TurnProvider = {
      async generateTurn(
        input,
        state,
        choicesEnabled,
        promptConfig,
        signal,
        _globalRegexScripts,
        _queryEmbedding,
        _activeEmbeddingModel,
        onStreamEvent,
        getLorebookLookup,
      ) {
        const found = getLorebookLookup?.(sentinelBookId);
        if (found) observedLoreLookups.push(found.name);
        onStreamEvent?.({ type: "narrative", delta: "Streamed " });
        return baseMock.generateTurn(
          input,
          state,
          choicesEnabled,
          promptConfig,
          signal,
        );
      },
      generateScenarioSeed: (p, l, s, f) =>
        baseMock.generateScenarioSeed(p, l, s, f),
      summarizeChapter: async () => ({
        name: "Chapter 1",
        shortDescription: "Isolated chapter",
        fullSummary: "Full summary of isolated chapter",
      }),
      compactStorySoFar: (i, s) => baseMock.compactStorySoFar(i, s),
      async generateCharacterSheet(npc, storyContext) {
        observedFleshOutContexts.push(storyContext);
        return `[Species]: Human\n[Gender]: Unknown\n\n[Body]\nAverage build\n\n[Appearance]\n${npc.description || "Traveler"}`;
      },
      refineCharacterSheet: (c, o, fb, sc, s, f) =>
        baseMock.refineCharacterSheet(c, o, fb, sc, s, f),
      reformatCharacterSheet: (c, f, s, fb) =>
        baseMock.reformatCharacterSheet(c, f, s, fb),
      suggestCharacterTags: (c, l, s) => baseMock.suggestCharacterTags(c, l, s),
      suggestPlaythroughTags: (p, s) => baseMock.suggestPlaythroughTags(p, s),
      brainstormCharacter: (i, s) => baseMock.brainstormCharacter(i, s),
      generateNewCharacter: (i, s) => baseMock.generateNewCharacter(i, s),
    };

    const manager = {
      getProvider: () => recordingProvider,
      getTagProvider: () => recordingProvider,
      getContextWindow: () => 32768,
      getMaxTokens: () => 1200,
      generationTextProviderId: () => null,
      chapterTextProviderId: () => null,
      characterTextProviderId: () => null,
      tagTextProviderId: () => null,
      activeEmbeddingModel: () => null,
      getEmbeddingProvider: () => null,
    } as unknown as ProviderManager;

    const app = await buildApp({
      logger: false,
      serveStatic: false,
      dataDir: dirs.dataDir,
      imagesDir: nonSiblingImagesDir,
      settingsDir: dirs.settingsDir,
      charactersDir: dirs.charactersDir,
      personasDir: dirs.personasDir,
      lorebooksDir: dirs.lorebooksDir,
      providerManager: manager,
    });
    appsToClose.push(app);

    const pt = createPlaythroughRecord(
      dirs.dataDir,
      "Isolated Story",
      undefined,
      undefined,
      [sentinelBookId],
      "The starforge burns bright",
      {
        personasDir: dirs.personasDir,
        charactersDir: dirs.charactersDir,
      },
    );
    // Add a simple character for flesh-out and attach a portrait stored ONLY in nonSiblingImagesDir
    const validPng = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
      "base64",
    );
    const savedImg = saveImageBytes(validPng, "image/png", nonSiblingImagesDir);
    pt.characters[0].avatarFile = savedImg.file;
    pt.characters.push({
      id: "inst_simple_iso",
      playthroughId: pt.id,
      branchId: pt.branchId,
      name: "Vex",
      storyRole: "Smith",
      description: "Works at the starforge",
      mood: "focused",
      towardPlayer: "neutral",
      memorySummary: "",
      conditions: [],
      flags: [],
      clothing: [],
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    updatePlaythroughRecord(dirs.dataDir, pt);

    // 1. POST /api/turn uses isolated lorebooksDir
    const turnRes = await app.inject({
      method: "POST",
      url: "/api/turn",
      payload: {
        playthroughId: pt.id,
        input: "Ask about the starforge",
        suggestedChoicesEnabled: false,
      },
    });
    expect(turnRes.statusCode).toBe(200);
    expect(observedLoreLookups).toHaveLength(1);

    // 2. POST /api/turn/stream uses isolated lorebooksDir
    const streamRes = await app.inject({
      method: "POST",
      url: "/api/turn/stream",
      payload: {
        playthroughId: pt.id,
        input: "Inspect the starforge anvil",
        suggestedChoicesEnabled: false,
      },
    });
    expect(streamRes.statusCode).toBe(200);
    expect(observedLoreLookups).toHaveLength(2);

    // 3. POST /api/playthroughs/:id/retry uses isolated lorebooksDir
    const afterStream = getPlaythroughRecord(
      dirs.dataDir,
      pt.id,
    ) as Playthrough;
    const lastAssistant = afterStream.messages
      .filter((m) => m.role === "assistant")
      .at(-1);
    expect(lastAssistant).toBeDefined();
    const retryRes = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/retry`,
      payload: {
        messageId: lastAssistant?.id,
        suggestedChoicesEnabled: false,
      },
    });
    expect(retryRes.statusCode).toBe(200);
    expect(observedLoreLookups).toHaveLength(3);

    // 4. POST /flesh-out resolves isolated lorebooksDir into storyContext
    const fleshRes = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/characters/inst_simple_iso/flesh-out`,
      payload: {},
    });
    expect(fleshRes.statusCode).toBe(200);
    expect(observedFleshOutContexts[0]).toContain(
      "ISOLATED_LORE_SENTINEL_CONTENT",
    );

    // 5. POST /close-chapter opening turn uses isolated lorebooksDir
    await app.inject({
      method: "POST",
      url: "/api/turn",
      payload: {
        playthroughId: pt.id,
        input: "Third turn about the starforge",
        suggestedChoicesEnabled: false,
      },
    });
    expect(observedLoreLookups).toHaveLength(4);
    const closeRes = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/close-chapter`,
      payload: { openingMode: "continuation" },
    });
    expect(closeRes.statusCode).toBe(200);
    expect(observedLoreLookups).toHaveLength(5);

    // 6. POST /save-to-library copies portrait from nonSiblingImagesDir
    const saveRes = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/characters/${pt.characters[0].id}/save-to-library`,
      payload: { mode: "update", overwritePortrait: true },
    });
    expect(saveRes.statusCode).toBe(200);
    const savedBody = saveRes.json() as { template: { id: string } };
    const savedAvatar = getCharacterAvatarPath(
      savedBody.template.id,
      "portrait",
      dirs.charactersDir,
    );
    expect(savedAvatar).not.toBeNull();
    expect(existsSync(savedAvatar as string)).toBe(true);
  });
});
