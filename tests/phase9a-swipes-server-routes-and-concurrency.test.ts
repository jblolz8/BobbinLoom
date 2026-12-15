import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../src/client/api/client";
import {
  retryTurn,
  retryTurnStream,
  selectHeadSwipe,
  sendTurn,
} from "../src/client/api/playthroughs";
import { createPlaythroughFromSeed, takeTurnSnapshot } from "../src/engine/engine";
import type { TurnStreamEvent } from "../src/engine/turnStreamParser";
import {
  PlaythroughSchema,
  type Playthrough,
  type ScenarioSeed,
} from "../src/schemas";
import {
  saveImageBytes,
  sweepOrphansInDataDir,
} from "../src/server/imageStore";
import { backfillMemoryEventsAction } from "../src/server/memoryEventActions";
import {
  exportPlaythroughArchive,
  importPlaythroughArchive,
} from "../src/server/playthroughArchive/playthroughPackage";
import {
  MockProvider,
  type ProviderTurn,
  type TurnProvider,
} from "../src/server/provider";
import {
  NonRetryableHttpError,
  TimeoutError,
} from "../src/server/provider/openaiClient";
import type { ProviderManager } from "../src/server/providerManager";
import { characterRoutes } from "../src/server/routes/characters";
import { imageRoutes } from "../src/server/routes/images";
import { playthroughRoutes } from "../src/server/routes/playthroughs";
import { turnRoutes } from "../src/server/routes/turns";
import {
  createPlaythroughRecord,
  deletePlaythroughRecordAsync,
  duplicatePlaythroughRecord,
  getPlaythroughRecord,
  playthroughImagesDir,
  updatePlaythroughRecord,
} from "../src/server/store";
import { selectHeadSwipeAction } from "../src/server/turnActions";

const ORIGINAL_FETCH = globalThis.fetch;
const tempDirs: string[] = [];
const apps: FastifyInstance[] = [];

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

function makeStubTurnProvider(overrides: Partial<TurnProvider>): TurnProvider {
  return Object.assign(new MockProvider(), overrides);
}

function makeStubManager(provider: TurnProvider): ProviderManager {
  const stub = {
    getProvider: () => provider,
    getContextWindow: () => 32768,
    getMaxTokens: () => 2048,
    characterTextProviderId: () => null,
    getEmbeddingProvider: () => null,
    activeEmbeddingModel: () => null,
    imageConnection: () => null,
    imageConnectionById: () => null,
    resolveImagePromptConfig: () => null,
  };
  return stub as unknown as ProviderManager;
}

async function createServer(manager: ProviderManager) {
  const root = mkdtempSync(join(tmpdir(), "bl-phase9a-routes-"));
  tempDirs.push(root);
  const dataDir = join(root, "playthroughs");
  const imagesDir = join(root, "images");
  const settingsDir = join(root, "data");
  const charactersDir = join(root, "characters");
  const lorebooksDir = join(root, "lorebooks");
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(imagesDir, { recursive: true });
  mkdirSync(settingsDir, { recursive: true });
  mkdirSync(charactersDir, { recursive: true });
  mkdirSync(lorebooksDir, { recursive: true });

  const app = Fastify({ forceCloseConnections: true });
  apps.push(app);
  await app.register(turnRoutes, {
    dataDir,
    imagesDir,
    settingsDir,
    lorebooksDir,
    manager,
  });
  await app.register(playthroughRoutes, {
    dataDir,
    imagesDir,
    settingsDir,
    charactersDir,
    lorebooksDir,
    manager,
  });
  await app.register(characterRoutes, {
    dataDir,
    imagesDir,
    charactersDir,
    settingsDir,
    providerManager: manager,
  });
  await app.register(imageRoutes, {
    dataDir,
    imagesDir,
    settingsDir,
    charactersDir,
    lorebooksDir,
    manager,
  });
  const baseUrl = await app.listen({ port: 0, host: "127.0.0.1" });
  return {
    app,
    dataDir,
    imagesDir,
    settingsDir,
    charactersDir,
    lorebooksDir,
    baseUrl,
  };
}

function stubFetchToBaseUrl(baseUrl: string) {
  const spy = vi.fn<typeof fetch>(async (input, init) => {
    const rawUrl =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const resolved = rawUrl.startsWith("/") ? `${baseUrl}${rawUrl}` : rawUrl;
    if (input instanceof Request) {
      return ORIGINAL_FETCH(new Request(resolved, input), init);
    }
    return ORIGINAL_FETCH(resolved, init);
  });
  vi.stubGlobal("fetch", spy);
  return spy;
}

function makeTinyPngBase64(seedByte: number): string {
  const buf = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
    0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde, seedByte & 0xff,
  ]);
  return buf.toString("base64");
}

function playthroughJsonPath(dataDir: string, id: string): string {
  return join(dataDir, id, `${id}.json`);
}

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  while (apps.length > 0) {
    const app = apps.pop();
    if (app) await app.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("Phase 9A: Server Routes, Streaming Errors, Concurrency & Persistence", () => {
  it("retryStreamAndSwipeRoutes_preflightRejectionsAndMalformedPayloads_returnJson4xxWithoutHijackOrDiskChange", async () => {
    let callCount = 0;
    const generateTurn = vi.fn<TurnProvider["generateTurn"]>(
      async (): Promise<ProviderTurn> => {
        callCount += 1;
        return { turn: { narrative: `Turn reply #${callCount}` } };
      },
    );
    const server = await createServer(
      makeStubManager(makeStubTurnProvider({ generateTurn })),
    );
    stubFetchToBaseUrl(server.baseUrl);

    const pt = createPlaythroughRecord(server.dataDir, "Preflight Route Checks");
    const turn1Res = await server.app.inject({
      method: "POST",
      url: "/api/turn",
      payload: {
        playthroughId: pt.id,
        input: "Look around the plaza.",
        suggestedChoicesEnabled: false,
      },
    });
    expect(turn1Res.statusCode).toBe(200);
    const pt1 = (turn1Res.json() as { state: Playthrough }).state;
    const u1 = pt1.messages[0];
    const a1 = pt1.messages[1];
    expect(u1.role).toBe("user");
    expect(a1.role).toBe("assistant");

    const openingSeed: ScenarioSeed = {
      character: {
        name: "Lyra",
        content: "[Species]: Human\n\n[Appearance]\nTall.",
      },
      startingWorldState: [
        { name: "Dawn", description: "First light over the harbor." },
      ],
      items: [],
      additionalCharacters: [],
      openingText: "Opening greeting at dawn.",
    };
    const openingPt = createPlaythroughFromSeed("Turn 0 Opening", openingSeed);
    updatePlaythroughRecord(server.dataDir, openingPt);
    const openingAssistantId = openingPt.messages[0].id;

    const archivedPt = createPlaythroughRecord(server.dataDir, "Archived Story");
    archivedPt.turn = 1;
    archivedPt.messages.push(
      {
        id: "msg_archived_user",
        role: "user",
        content: "Archived player action",
        createdAt: "2026-01-01T00:00:00.000Z",
        turn: 1,
        chapterId: "ch_1",
      },
      {
        id: "msg_archived_assistant",
        role: "assistant",
        content: "Archived assistant reply",
        createdAt: "2026-01-01T00:00:00.000Z",
        turn: 1,
        chapterId: "ch_1",
      },
    );
    updatePlaythroughRecord(server.dataDir, archivedPt);

    const ptFile = playthroughJsonPath(server.dataDir, pt.id);
    const openingFile = playthroughJsonPath(server.dataDir, openingPt.id);
    const archivedFile = playthroughJsonPath(server.dataDir, archivedPt.id);

    const ptBytesBefore = readFileSync(ptFile, "utf8");
    const openingBytesBefore = readFileSync(openingFile, "utf8");
    const archivedBytesBefore = readFileSync(archivedFile, "utf8");

    generateTurn.mockClear();

    const preflightProbes: Array<{
      playthroughId: string;
      payload: Record<string, unknown>;
      expectedStatus: number;
      expectedErrorSubstring?: string;
    }> = [
      {
        playthroughId: "play_nonexistent",
        payload: { messageId: a1.id },
        expectedStatus: 404,
      },
      {
        playthroughId: pt.id,
        payload: { messageId: "msg_missing" },
        expectedStatus: 404,
      },
      {
        playthroughId: pt.id,
        payload: { messageId: "" },
        expectedStatus: 404,
      },
      {
        playthroughId: pt.id,
        payload: { messageId: a1.id, mode: "bogus" },
        expectedStatus: 400,
      },
      {
        playthroughId: pt.id,
        payload: { messageId: u1.id },
        expectedStatus: 400,
        expectedErrorSubstring: "Only assistant responses can be retried",
      },
      {
        playthroughId: archivedPt.id,
        payload: { messageId: "msg_archived_assistant" },
        expectedStatus: 400,
        expectedErrorSubstring:
          "Archived chapter messages cannot be retried; revert to the chapter first",
      },
      {
        playthroughId: openingPt.id,
        payload: { messageId: openingAssistantId },
        expectedStatus: 400,
        expectedErrorSubstring: "No user message exists before this response",
      },
    ];

    for (const probe of preflightProbes) {
      const res = await server.app.inject({
        method: "POST",
        url: `/api/playthroughs/${probe.playthroughId}/retry/stream`,
        payload: probe.payload,
      });

      expect(res.statusCode).toBe(probe.expectedStatus);
      const contentType = String(res.headers["content-type"] ?? "");
      expect(contentType).toContain("application/json");
      expect(contentType).not.toContain("text/event-stream");
      if (probe.expectedErrorSubstring) {
        expect((res.json() as { error: string }).error).toBe(
          probe.expectedErrorSubstring,
        );
      }
      expect(readFileSync(ptFile, "utf8")).toBe(ptBytesBefore);
      expect(readFileSync(openingFile, "utf8")).toBe(openingBytesBefore);
      expect(readFileSync(archivedFile, "utf8")).toBe(archivedBytesBefore);
    }

    expect(generateTurn).toHaveBeenCalledTimes(0);

    // Create a 2-candidate head swipe and probe malformed POST /swipe payloads
    const swiped = await retryTurnStream(pt.id, a1.id, false, () => {});
    expect(swiped.state.headSwipeState?.candidates).toHaveLength(2);
    const headId = a1.id;
    const ptBytesAfterSwipe = readFileSync(ptFile, "utf8");

    const malformedSwipePayloads: Array<Record<string, unknown>> = [
      { messageId: "", index: 0 },
      { messageId: headId, index: -1 },
      { messageId: headId, index: 0.5 },
      { messageId: headId, index: 2 },
    ];

    for (const payload of malformedSwipePayloads) {
      const res = await server.app.inject({
        method: "POST",
        url: `/api/playthroughs/${pt.id}/swipe`,
        payload,
      });
      expect(res.statusCode).toBe(400);
      expect(String(res.headers["content-type"] ?? "")).toContain(
        "application/json",
      );
      expect(readFileSync(ptFile, "utf8")).toBe(ptBytesAfterSwipe);
    }
  });

  it("retryRoutes_modeSemanticsMidStreamErrorsAndBlankNarrative_enforcesContracts", async () => {
    let turnHandler: TurnProvider["generateTurn"] = async () => ({
      turn: { narrative: "Default" },
    });
    const provider = makeStubTurnProvider({
      generateTurn: (...args) => turnHandler(...args),
    });
    const server = await createServer(makeStubManager(provider));
    stubFetchToBaseUrl(server.baseUrl);

    const pt = createPlaythroughRecord(
      server.dataDir,
      "Mode Semantics & Mid-Stream Errors",
    );

    turnHandler = async () => ({ turn: { narrative: "Turn 1 base reply" } });
    const t1Res = await server.app.inject({
      method: "POST",
      url: "/api/turn",
      payload: {
        playthroughId: pt.id,
        input: "Turn 1 action",
        suggestedChoicesEnabled: false,
      },
    });
    expect(t1Res.statusCode).toBe(200);
    const a1 = (t1Res.json() as { state: Playthrough }).state.messages[1];

    turnHandler = async () => ({ turn: { narrative: "Turn 2 base reply" } });
    const t2Res = await server.app.inject({
      method: "POST",
      url: "/api/turn",
      payload: {
        playthroughId: pt.id,
        input: "Turn 2 action",
        suggestedChoicesEnabled: false,
      },
    });
    expect(t2Res.statusCode).toBe(200);
    const a2 = (t2Res.json() as { state: Playthrough }).state.messages[3];

    // Non-streaming POST /retry with mode: "swipe" on head keeps a2.id & creates 2 candidates
    turnHandler = async () => ({ turn: { narrative: "Turn 2 swipe reply" } });
    const headRetryRes = await server.app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/retry`,
      payload: {
        messageId: a2.id,
        suggestedChoicesEnabled: false,
        mode: "swipe",
      },
    });
    expect(headRetryRes.statusCode).toBe(200);
    const headRetryBody = headRetryRes.json() as { state: Playthrough };
    expect(headRetryBody.state.messages.at(-1)?.id).toBe(a2.id);
    expect(headRetryBody.state.headSwipeState?.candidates).toHaveLength(2);

    // Non-streaming POST /retry with mode: "swipe" on older a1 safely downgrades to "replace"
    turnHandler = async () => ({
      turn: { narrative: "Turn 1 replaced reply" },
    });
    const olderRetryRes = await server.app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/retry`,
      payload: {
        messageId: a1.id,
        suggestedChoicesEnabled: false,
        mode: "swipe",
      },
    });
    expect(olderRetryRes.statusCode).toBe(200);
    const olderRetryBody = olderRetryRes.json() as { state: Playthrough };
    expect(olderRetryBody.state.turn).toBe(1);
    expect(olderRetryBody.state.messages).toHaveLength(2);
    expect(olderRetryBody.state.headSwipeState).toBeUndefined();
    const headId = olderRetryBody.state.messages[1].id;
    expect(headId).not.toBe(a1.id);

    // Attach imgA to Candidate 0 and imgB to Candidate 1 without gallery, then replace head
    const ptImgDir = playthroughImagesDir(server.dataDir, pt.id);
    const { file: imgA } = saveImageBytes(
      Buffer.from(makeTinyPngBase64(10), "base64"),
      "image/png",
      ptImgDir,
    );
    const { file: imgB } = saveImageBytes(
      Buffer.from(makeTinyPngBase64(11), "base64"),
      "image/png",
      ptImgDir,
    );

    const attachARes = await server.app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/messages/${headId}/images/attach`,
      payload: { file: imgA, label: "Candidate 0 art" },
    });
    expect(attachARes.statusCode).toBe(200);

    turnHandler = async () => ({ turn: { narrative: "Head swipe take 2" } });
    await retryTurnStream(pt.id, headId, false, () => {});

    const attachBRes = await server.app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/messages/${headId}/images/attach`,
      payload: { file: imgB, label: "Candidate 1 art" },
    });
    expect(attachBRes.statusCode).toBe(200);
    expect(
      getPlaythroughRecord(server.dataDir, pt.id)?.galleryImages,
    ).toBeUndefined();
    expect(existsSync(join(ptImgDir, imgA))).toBe(true);
    expect(existsSync(join(ptImgDir, imgB))).toBe(true);

    turnHandler = async () => ({
      turn: { narrative: "Destructive replace take" },
    });
    const replaced = await retryTurnStream(
      pt.id,
      headId,
      false,
      () => {},
      undefined,
      "replace",
    );
    expect(replaced.state.headSwipeState).toBeUndefined();
    const replacedHeadId = replaced.state.messages.at(-1)?.id;
    expect(replacedHeadId).toBeDefined();
    expect(replacedHeadId).not.toBe(headId);
    expect(existsSync(join(ptImgDir, imgA))).toBe(false);
    expect(existsSync(join(ptImgDir, imgB))).toBe(false);

    // Mid-stream provider errors after thinking + partial narrative leave disk byte-identical
    const ptFile = playthroughJsonPath(server.dataDir, pt.id);
    const bytesBeforeTimeout = readFileSync(ptFile, "utf8");
    const timeoutEvents: TurnStreamEvent[] = [];
    turnHandler = async (
      _input,
      _state,
      _choices,
      _promptConfig,
      _signal,
      _regex,
      _queryEmb,
      _embedModel,
      onStreamEvent,
    ) => {
      onStreamEvent?.({ type: "thinking" });
      onStreamEvent?.({ type: "narrative", delta: "Partial" });
      throw new TimeoutError(5000);
    };

    let timeoutErr: unknown;
    try {
      await retryTurnStream(pt.id, replacedHeadId!, false, (ev) =>
        timeoutEvents.push(ev),
      );
    } catch (err) {
      timeoutErr = err;
    }
    expect(timeoutErr).toBeInstanceOf(ApiError);
    expect((timeoutErr as ApiError).status).toBe(504);
    expect(timeoutEvents).toEqual([
      { type: "thinking" },
      { type: "narrative", delta: "Partial" },
    ]);
    expect(readFileSync(ptFile, "utf8")).toBe(bytesBeforeTimeout);

    const bytesBeforeRateLimit = readFileSync(ptFile, "utf8");
    const rateLimitEvents: TurnStreamEvent[] = [];
    turnHandler = async (
      _input,
      _state,
      _choices,
      _promptConfig,
      _signal,
      _regex,
      _queryEmb,
      _embedModel,
      onStreamEvent,
    ) => {
      onStreamEvent?.({ type: "thinking" });
      onStreamEvent?.({ type: "narrative", delta: "Partial" });
      throw new NonRetryableHttpError(429, "Rate limited");
    };

    let rateLimitErr: unknown;
    try {
      await retryTurnStream(pt.id, replacedHeadId!, false, (ev) =>
        rateLimitEvents.push(ev),
      );
    } catch (err) {
      rateLimitErr = err;
    }
    expect(rateLimitErr).toBeInstanceOf(ApiError);
    expect((rateLimitErr as ApiError).status).toBe(429);
    expect(rateLimitEvents).toEqual([
      { type: "thinking" },
      { type: "narrative", delta: "Partial" },
    ]);
    expect(readFileSync(ptFile, "utf8")).toBe(bytesBeforeRateLimit);

    // Whitespace-only narrative clamps cleanly on a head swipe
    turnHandler = async () => ({ turn: { narrative: "  \n\t  " } });
    const blankSwipe = await retryTurnStream(
      pt.id,
      replacedHeadId!,
      false,
      () => {},
    );
    expect(blankSwipe.narrative).toBe(
      "The provider returned an empty response.",
    );
    expect(blankSwipe.state.messages.at(-1)?.content).toBe(
      "The provider returned an empty response.",
    );
    expect(
      blankSwipe.state.headSwipeState?.candidates.at(-1)?.message.content,
    ).toBe("The provider returned an empty response.");
  });

  it("swipe_switchToNonLatestThenGenerateThirdAndDraftSidecar_preservesAllTakesAndDraft", async () => {
    let turnHandler: TurnProvider["generateTurn"] = async () => ({
      turn: { narrative: "Default" },
    });
    const provider = makeStubTurnProvider({
      generateTurn: (...args) => turnHandler(...args),
    });
    const server = await createServer(makeStubManager(provider));
    stubFetchToBaseUrl(server.baseUrl);

    const pt = createPlaythroughRecord(
      server.dataDir,
      "Non-Latest Swipe & Draft Sidecar",
    );

    const draftRes = await server.app.inject({
      method: "PUT",
      url: `/api/playthroughs/${pt.id}/draft`,
      payload: { content: "Unsent draft notes" },
    });
    expect(draftRes.statusCode).toBe(200);
    expect(getPlaythroughRecord(server.dataDir, pt.id)?.draft).toBe(
      "Unsent draft notes",
    );

    // Turn 1 -> Candidate 0 ("WS Take 0")
    turnHandler = async () => ({
      turn: {
        narrative: "Take 0 narrative.",
        statePatch: {
          worldStateAdd: [
            { name: "WS Take 0", description: "World state from take 0" },
          ],
        },
      },
    });
    const t1Res = await server.app.inject({
      method: "POST",
      url: "/api/turn",
      payload: {
        playthroughId: pt.id,
        input: "Investigate the study",
        suggestedChoicesEnabled: false,
      },
    });
    expect(t1Res.statusCode).toBe(200);
    const headId = (t1Res.json() as { state: Playthrough }).state.messages[1].id;
    expect(getPlaythroughRecord(server.dataDir, pt.id)?.draft).toBe(
      "Unsent draft notes",
    );

    // Swipe -> Candidate 1 ("WS Take 1")
    turnHandler = async () => ({
      turn: {
        narrative: "Take 1 narrative.",
        statePatch: {
          worldStateAdd: [
            { name: "WS Take 1", description: "World state from take 1" },
          ],
        },
      },
    });
    await retryTurnStream(pt.id, headId, false, () => {});
    expect(getPlaythroughRecord(server.dataDir, pt.id)?.draft).toBe(
      "Unsent draft notes",
    );

    // Switch back to Candidate 0
    const backTo0 = await selectHeadSwipe(pt.id, headId, 0);
    expect(backTo0.state.headSwipeState?.activeIndex).toBe(0);
    expect(getPlaythroughRecord(server.dataDir, pt.id)?.draft).toBe(
      "Unsent draft notes",
    );

    // While activeIndex === 0, generate Candidate 2 ("WS Take 2")
    turnHandler = async () => ({
      turn: {
        narrative: "Take 2 narrative.",
        statePatch: {
          worldStateAdd: [
            { name: "WS Take 2", description: "World state from take 2" },
          ],
        },
      },
    });
    await retryTurnStream(pt.id, headId, false, () => {});

    const reloaded = getPlaythroughRecord(server.dataDir, pt.id)!;
    expect(reloaded.headSwipeState?.candidates).toHaveLength(3);
    expect(reloaded.headSwipeState?.activeIndex).toBe(2);
    expect(reloaded.headSwipeState?.candidates[0].message.content).toBe(
      "Take 0 narrative.",
    );
    expect(reloaded.headSwipeState?.candidates[1].message.content).toBe(
      "Take 1 narrative.",
    );
    expect(reloaded.headSwipeState?.candidates[2].message.content).toBe(
      "Take 2 narrative.",
    );
    expect(
      PlaythroughSchema.parse(JSON.parse(JSON.stringify(reloaded))),
    ).toEqual(reloaded);
    expect(reloaded.draft).toBe("Unsent draft notes");

    // Cycle 2 -> 0 -> 1 -> 2 verifying exact worldState restoration and draft persistence
    const wsNames = (state: Playthrough) => state.worldState.map((w) => w.name);

    const cycle0 = await selectHeadSwipe(pt.id, headId, 0);
    expect(wsNames(cycle0.state)).toContain("WS Take 0");
    expect(wsNames(cycle0.state)).not.toContain("WS Take 1");
    expect(wsNames(cycle0.state)).not.toContain("WS Take 2");
    expect(getPlaythroughRecord(server.dataDir, pt.id)?.draft).toBe(
      "Unsent draft notes",
    );

    const cycle1 = await selectHeadSwipe(pt.id, headId, 1);
    expect(wsNames(cycle1.state)).toContain("WS Take 1");
    expect(wsNames(cycle1.state)).not.toContain("WS Take 0");
    expect(wsNames(cycle1.state)).not.toContain("WS Take 2");
    expect(getPlaythroughRecord(server.dataDir, pt.id)?.draft).toBe(
      "Unsent draft notes",
    );

    const cycle2 = await selectHeadSwipe(pt.id, headId, 2);
    expect(wsNames(cycle2.state)).toContain("WS Take 2");
    expect(wsNames(cycle2.state)).not.toContain("WS Take 0");
    expect(wsNames(cycle2.state)).not.toContain("WS Take 1");
    expect(getPlaythroughRecord(server.dataDir, pt.id)?.draft).toBe(
      "Unsent draft notes",
    );

    // Send Turn 2 via POST /api/turn -> clears headSwipeState & snapshots WS Take 2
    turnHandler = async () => ({
      turn: { narrative: "Turn 2 continues from take 2." },
    });
    const t2Res = await server.app.inject({
      method: "POST",
      url: "/api/turn",
      payload: {
        playthroughId: pt.id,
        input: "Proceed down the stairs",
        suggestedChoicesEnabled: false,
      },
    });
    expect(t2Res.statusCode).toBe(200);
    const t2State = (t2Res.json() as { state: Playthrough }).state;
    expect(t2State.headSwipeState).toBeUndefined();
    const t2HeadId = t2State.messages.at(-1)!.id;
    const t2PreTurnSnap = t2State.snapshots?.[t2HeadId];
    expect(t2PreTurnSnap?.worldState.map((w) => w.name)).toContain("WS Take 2");
    expect(t2PreTurnSnap?.worldState.map((w) => w.name)).not.toContain(
      "WS Take 0",
    );
    expect(t2PreTurnSnap?.worldState.map((w) => w.name)).not.toContain(
      "WS Take 1",
    );
  });

  it("swipe_concurrentTurnVsSwipeSwitch_rejectsStaleTurnWith409", async () => {
    let turnHandler: TurnProvider["generateTurn"] = async () => ({
      turn: { narrative: "Default" },
    });
    const provider = makeStubTurnProvider({
      generateTurn: (...args) => turnHandler(...args),
    });
    const server = await createServer(makeStubManager(provider));
    stubFetchToBaseUrl(server.baseUrl);

    const ptA = createPlaythroughRecord(
      server.dataDir,
      "Concurrent Turn vs Swipe Switch",
    );
    turnHandler = async () => ({ turn: { narrative: "A Take 0" } });
    const t1 = await server.app.inject({
      method: "POST",
      url: "/api/turn",
      payload: {
        playthroughId: ptA.id,
        input: "Step inside",
        suggestedChoicesEnabled: false,
      },
    });
    const headIdA = (t1.json() as { state: Playthrough }).state.messages[1].id;

    turnHandler = async () => ({ turn: { narrative: "A Take 1" } });
    const swipe1 = await retryTurnStream(ptA.id, headIdA, false, () => {});
    expect(swipe1.state.headSwipeState?.activeIndex).toBe(1);

    const enteredTurnGate = createDeferred<void>();
    const releaseTurnGate = createDeferred<void>();
    turnHandler = async () => {
      enteredTurnGate.resolve();
      await releaseTurnGate.promise;
      return { turn: { narrative: "Turn 2 conflict" } };
    };

    const turnPromise = sendTurn(ptA.id, "Next move", false, undefined, {
      onStreamEvent: () => {},
    });
    await enteredTurnGate.promise;

    const switchRes = await selectHeadSwipe(ptA.id, headIdA, 0);
    expect(switchRes.state.headSwipeState?.activeIndex).toBe(0);

    releaseTurnGate.resolve();

    let turnErr: unknown;
    try {
      await turnPromise;
    } catch (err) {
      turnErr = err;
    }
    expect(turnErr).toBeInstanceOf(ApiError);
    expect((turnErr as ApiError).status).toBe(409);
    expect((turnErr as ApiError).message).toMatch(/Playthrough state changed/i);

    const onDiskA = getPlaythroughRecord(server.dataDir, ptA.id)!;
    expect(onDiskA.headSwipeState?.activeIndex).toBe(0);
    expect(onDiskA.turn).toBe(1);
    expect(onDiskA.messages).toHaveLength(2);
  });

  it("BUG-170: swipe_concurrentHeadImageOrTextEditDuringSwipe_rejects409InsteadOfStealingEdits", async () => {
    let turnHandler: TurnProvider["generateTurn"] = async () => ({
      turn: { narrative: "Default" },
    });
    const provider = makeStubTurnProvider({
      generateTurn: (...args) => turnHandler(...args),
    });
    const server = await createServer(makeStubManager(provider));
    stubFetchToBaseUrl(server.baseUrl);

    const ptB = createPlaythroughRecord(
      server.dataDir,
      "Concurrent Head Edit During Swipe",
    );
    turnHandler = async () => ({ turn: { narrative: "C0 narrative" } });
    const t1B = await server.app.inject({
      method: "POST",
      url: "/api/turn",
      payload: {
        playthroughId: ptB.id,
        input: "Inspect vault",
        suggestedChoicesEnabled: false,
      },
    });
    const headIdB = (t1B.json() as { state: Playthrough }).state.messages[1].id;

    turnHandler = async () => ({ turn: { narrative: "C1 narrative" } });
    const swipeC1 = await retryTurnStream(ptB.id, headIdB, false, () => {});
    expect(swipeC1.state.headSwipeState?.candidates).toHaveLength(2);
    expect(swipeC1.state.headSwipeState?.activeIndex).toBe(1);
    expect(swipeC1.state.messages.at(-1)?.images).toBeUndefined();

    const ptImgDirB = playthroughImagesDir(server.dataDir, ptB.id);
    const { file: imgB } = saveImageBytes(
      Buffer.from(makeTinyPngBase64(22), "base64"),
      "image/png",
      ptImgDirB,
    );

    const enteredC2Gate = createDeferred<void>();
    const releaseC2Gate = createDeferred<void>();
    turnHandler = async () => {
      enteredC2Gate.resolve();
      await releaseC2Gate.promise;
      return { turn: { narrative: "Take 3" } };
    };

    const swipeC2Promise = retryTurnStream(ptB.id, headIdB, false, () => {});
    await enteredC2Gate.promise;

    const attachInFlightRes = await server.app.inject({
      method: "POST",
      url: `/api/playthroughs/${ptB.id}/messages/${headIdB}/images/attach`,
      payload: { file: imgB, label: "Attached in flight" },
    });
    expect(attachInFlightRes.statusCode).toBe(200);

    const editInFlightRes = await server.app.inject({
      method: "PUT",
      url: `/api/playthroughs/${ptB.id}/messages/${headIdB}`,
      payload: { content: "C1 Edited In Flight" },
    });
    expect(editInFlightRes.statusCode).toBe(200);

    releaseC2Gate.resolve();

    let conflictErr: unknown;
    try {
      await swipeC2Promise;
    } catch (err) {
      conflictErr = err;
    }
    expect(conflictErr).toBeInstanceOf(ApiError);
    expect((conflictErr as ApiError).status).toBe(409);

    const onDiskB = getPlaythroughRecord(server.dataDir, ptB.id)!;
    expect(onDiskB.headSwipeState?.candidates).toHaveLength(2);
    expect(onDiskB.headSwipeState?.activeIndex).toBe(1);
    expect(onDiskB.messages.at(-1)?.content).toBe("C1 Edited In Flight");
    expect(onDiskB.messages.at(-1)?.images?.map((i) => i.file)).toEqual([imgB]);
    expect(
      onDiskB.headSwipeState?.candidates[1].message.images?.map((i) => i.file),
    ).toEqual([imgB]);
  });

  it("duplicateBranchAndArchive_withActiveHeadSwipes_remapsIdsAndProtectsInactiveMedia", async () => {
    let callCount = 0;
    const provider = makeStubTurnProvider({
      async generateTurn(): Promise<ProviderTurn> {
        callCount += 1;
        if (callCount === 1) {
          return {
            turn: {
              narrative: "Candidate 0: Scout watches the ridge.",
              statePatch: {
                characterAddSimple: [
                  {
                    name: "Scout",
                    description: "Looks ahead",
                    storyRole: "Scout",
                  },
                ],
              },
            },
          };
        }
        return {
          turn: {
            narrative: "Candidate 1: Guard arrives at the gate.",
            statePatch: {
              characterAddSimple: [
                {
                  name: "Guard",
                  description: "Stands watch by the gate",
                  storyRole: "Guard",
                },
              ],
              memoryEvents: [
                {
                  type: "event",
                  summary: "Guard arrived",
                  importance: 3,
                  tags: ["guard"],
                },
              ],
            },
          },
        };
      },
    });
    const server = await createServer(makeStubManager(provider));
    stubFetchToBaseUrl(server.baseUrl);

    const pt = createPlaythroughRecord(
      server.dataDir,
      "Duplicate Branch & Archive Swipes",
    );
    const t1Res = await server.app.inject({
      method: "POST",
      url: "/api/turn",
      payload: {
        playthroughId: pt.id,
        input: "Survey the outpost",
        suggestedChoicesEnabled: false,
      },
    });
    expect(t1Res.statusCode).toBe(200);
    const headId = (t1Res.json() as { state: Playthrough }).state.messages[1].id;

    const ptImgDir = playthroughImagesDir(server.dataDir, pt.id);
    const { file: imgA } = saveImageBytes(
      Buffer.from(makeTinyPngBase64(31), "base64"),
      "image/png",
      ptImgDir,
    );
    const attachARes = await server.app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/messages/${headId}/images/attach`,
      payload: { file: imgA, label: "Scout ridge scene" },
    });
    expect(attachARes.statusCode).toBe(200);

    await retryTurnStream(pt.id, headId, false, () => {});
    const { file: imgB } = saveImageBytes(
      Buffer.from(makeTinyPngBase64(32), "base64"),
      "image/png",
      ptImgDir,
    );
    const attachBRes = await server.app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/messages/${headId}/images/attach`,
      payload: { file: imgB, label: "Guard gate scene" },
    });
    expect(attachBRes.statusCode).toBe(200);
    expect(
      getPlaythroughRecord(server.dataDir, pt.id)?.galleryImages,
    ).toBeUndefined();

    // Switch original to activeIndex: 0 and branch from headId
    await selectHeadSwipe(pt.id, headId, 0);
    const branchRes = await server.app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/branch`,
      payload: { messageId: headId, name: "Branch C0" },
    });
    expect(branchRes.statusCode).toBe(201);
    const branched = branchRes.json() as Playthrough;
    expect(branched.headSwipeState).toBeUndefined();
    expect(branched.characters.some((c) => c.name === "Scout")).toBe(true);
    expect(branched.characters.some((c) => c.name === "Guard")).toBe(false);
    expect(
      branched.memoryEvents.some((e) => e.summary === "Guard arrived"),
    ).toBe(false);
    expect(
      existsSync(join(playthroughImagesDir(server.dataDir, branched.id), imgA)),
    ).toBe(true);
    expect(
      existsSync(join(playthroughImagesDir(server.dataDir, branched.id), imgB)),
    ).toBe(false);
    expect(
      getPlaythroughRecord(server.dataDir, pt.id)?.headSwipeState?.candidates,
    ).toHaveLength(2);

    // Switch original back to activeIndex: 1, duplicate & archive-roundtrip, then delete original & sweep
    await selectHeadSwipe(pt.id, headId, 1);

    const dup = duplicatePlaythroughRecord(server.dataDir, pt.id);
    expect(dup).not.toBeNull();
    if (!dup) return;

    const exported = exportPlaythroughArchive(pt.id, {
      dataDir: server.dataDir,
      imagesDir: server.imagesDir,
    });
    expect(exported).not.toBeNull();
    if (!exported) return;

    const imported = importPlaythroughArchive(exported.zip, {
      dataDir: server.dataDir,
      imagesDir: server.imagesDir,
    });

    expect(await deletePlaythroughRecordAsync(server.dataDir, pt.id)).toBe(true);
    sweepOrphansInDataDir(server.dataDir, server.imagesDir);

    const copies = [dup, imported.playthrough];
    for (const copySeed of copies) {
      const copy = getPlaythroughRecord(server.dataDir, copySeed.id);
      expect(copy).not.toBeNull();
      if (!copy) return;

      expect(copy.id).not.toBe(pt.id);
      expect(copy.branchId).not.toBe(pt.branchId);
      expect(copy.headSwipeState?.candidates).toHaveLength(2);
      expect(copy.headSwipeState?.activeIndex).toBe(1);

      const copyImgDir = playthroughImagesDir(server.dataDir, copy.id);
      expect(existsSync(join(copyImgDir, imgA))).toBe(true);
      expect(existsSync(join(copyImgDir, imgB))).toBe(true);

      let checkedEvents = 0;
      let checkedCharacters = 0;
      for (const cand of copy.headSwipeState?.candidates ?? []) {
        for (const ev of cand.newEventArtifacts ?? []) {
          checkedEvents += 1;
          expect(ev.playthroughId).toBe(copy.id);
          expect(ev.branchId).toBe(copy.branchId);
        }
        for (const char of [
          ...(cand.retroactiveDelta?.charactersAdded ?? []),
          ...(cand.retroactiveDelta?.charactersUpdated ?? []),
        ]) {
          checkedCharacters += 1;
          expect(char.playthroughId).toBe(copy.id);
          expect(char.branchId).toBe(copy.branchId);
        }
      }
      expect(checkedEvents).toBeGreaterThan(0);
      expect(checkedCharacters).toBeGreaterThan(0);

      const switched = await selectHeadSwipeAction(
        server.dataDir,
        copy.id,
        headId,
        0,
      );
      expect(switched.ok).toBe(true);
      if (!switched.ok) return;

      expect(switched.state.headSwipeState?.activeIndex).toBe(0);
      expect(
        switched.state.messages.at(-1)?.images?.map((i) => i.file),
      ).toEqual([imgA]);
      const restoredScout = switched.state.characters.find(
        (c) => c.name === "Scout",
      );
      expect(restoredScout).toBeDefined();
      expect(restoredScout?.playthroughId).toBe(copy.id);
      expect(restoredScout?.branchId).toBe(copy.branchId);
      expect(
        switched.state.characters.some((c) => c.name === "Guard"),
      ).toBe(false);
      expect(
        switched.state.memoryEvents.some((e) => e.summary === "Guard arrived"),
      ).toBe(false);
    }
  });

  it("portraitsAndBackfill_underActiveHeadSwipeState_collapseOnPortraitWriteAndPreserveBackfilledEmbeddings", async () => {
    let call = 0;
    const provider = makeStubTurnProvider({
      async generateTurn(): Promise<ProviderTurn> {
        call += 1;
        return {
          turn: {
            narrative: `Backfill take ${call}`,
            statePatch: {
              memoryEvents: [
                {
                  type: "event",
                  summary: `Event from take ${call}`,
                  importance: 3,
                  tags: ["backfill"],
                },
              ],
            },
          },
        };
      },
    });
    const server = await createServer(makeStubManager(provider));
    stubFetchToBaseUrl(server.baseUrl);

    const pt = createPlaythroughRecord(server.dataDir, "Portrait & Backfill Swipes");
    const charId = pt.characters[0].id;
    const t1 = await server.app.inject({
      method: "POST",
      url: "/api/turn",
      payload: { playthroughId: pt.id, input: "Meet Mira", suggestedChoicesEnabled: false },
    });
    expect(t1.statusCode).toBe(200);
    const headId = (t1.json() as { state: Playthrough }).state.messages[1].id;

    // Create swipe Candidate 1 (without embeddings yet)
    await retryTurnStream(pt.id, headId, false, () => {});
    const beforeBackfill = getPlaythroughRecord(server.dataDir, pt.id)!;
    expect(beforeBackfill.headSwipeState?.candidates).toHaveLength(2);
    const cand1Event = beforeBackfill.memoryEvents.find(
      (e) => e.summary === "Event from take 2",
    )!;
    expect(cand1Event.embedding).toBeUndefined();

    // Run Backfill while headSwipeState is active
    const backfillRes = await backfillMemoryEventsAction(
      server.dataDir,
      pt.id,
      {
        providerId: "embed-backfill",
        model: "embed-v2",
        embedTexts: async (texts) => texts.map((_, i) => [0.9, 0.1 + i * 0.05]),
      },
    );
    expect(backfillRes.ok).toBe(true);
    if (!backfillRes.ok) return;
    expect(backfillRes.embeddedCount).toBeGreaterThan(0);

    // Cycle 1 -> 0 -> 1 and verify Candidate 1's backfilled embedding survives!
    await selectHeadSwipe(pt.id, headId, 0);
    const backTo1 = await selectHeadSwipe(pt.id, headId, 1);
    const restoredCand1Ev = backTo1.state.memoryEvents.find(
      (e) => e.id === cand1Event.id,
    );
    expect(restoredCand1Ev?.embedding).toEqual([0.9, 0.1]);
    expect(restoredCand1Ev?.embeddingModel).toBe("embed-v2");

    // Portrait upload collapses headSwipeState so the portrait cannot vanish on swipe
    const ptImgDir = playthroughImagesDir(server.dataDir, pt.id);
    const { file: portraitFile } = saveImageBytes(
      Buffer.from(makeTinyPngBase64(77), "base64"),
      "image/png",
      ptImgDir,
    );
    const uploadRes = await server.app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/characters/${charId}/portrait`,
      payload: { file: portraitFile, label: "Mira portrait" },
    });
    expect(uploadRes.statusCode).toBe(200);
    const afterUpload = getPlaythroughRecord(server.dataDir, pt.id)!;
    expect(afterUpload.headSwipeState).toBeUndefined();
    expect(afterUpload.characters[0].avatarFile).toBe(portraitFile);

    // Re-create a head swipe where Candidate 0's retroactiveDelta holds a portrait ref,
    // then delete that portrait -> headSwipeState collapses and disk bytes sweep cleanly!
    await retryTurnStream(pt.id, headId, false, () => {});
    const withSwipe = getPlaythroughRecord(server.dataDir, pt.id)!;
    expect(withSwipe.headSwipeState?.candidates).toHaveLength(2);
    const delPortraitRes = await server.app.inject({
      method: "DELETE",
      url: `/api/playthroughs/${pt.id}/characters/${charId}/portraits/${portraitFile}`,
    });
    expect(delPortraitRes.statusCode).toBe(200);
    const afterDel = getPlaythroughRecord(server.dataDir, pt.id)!;
    expect(afterDel.headSwipeState).toBeUndefined();
    expect(afterDel.characters[0].avatarFile).toBeUndefined();
    expect(existsSync(join(ptImgDir, portraitFile))).toBe(false);
  });

  it("inFlightHeadImageGeneration_whenSwipedMidRender_returns409AndDoesNotAttachToWrongCandidate", async () => {
    let n = 0;
    const provider = makeStubTurnProvider({
      async generateTurn(): Promise<ProviderTurn> {
        n += 1;
        return { turn: { narrative: `Image race take ${n}` } };
      },
    });
    const enteredRender = createDeferred<void>();
    const releaseRender = createDeferred<void>();
    const stubImageManager = {
      ...makeStubManager(provider),
      imageConnection: () => ({
        id: "img_conn",
        label: "Stub Image",
        baseUrl: "http://127.0.0.1:7860",
        model: "stub-xl",
        temperature: 0.7,
        maxTokens: 512,
        contextWindow: 4096,
        kind: "image" as const,
        apiStyle: "openai" as const,
      }),
      imageConnectionById: () => ({
        id: "img_conn",
        label: "Stub Image",
        baseUrl: "http://127.0.0.1:7860",
        model: "stub-xl",
        temperature: 0.7,
        maxTokens: 512,
        contextWindow: 4096,
        kind: "image" as const,
        apiStyle: "openai" as const,
      }),
      getImageProvider: () => ({
        async generateImage() {
          enteredRender.resolve();
          await releaseRender.promise;
          return {
            images: [
              {
                bytes: Buffer.from(makeTinyPngBase64(99), "base64"),
                mime: "image/png",
              },
            ],
            providerId: "img_conn",
            model: "stub-xl",
            durationMs: 25,
            rawRequest: "{}",
          };
        },
      }),
    } as unknown as ProviderManager;

    const server = await createServer(stubImageManager);
    stubFetchToBaseUrl(server.baseUrl);

    const pt = createPlaythroughRecord(server.dataDir, "Image Race Fence");
    const t1 = await server.app.inject({
      method: "POST",
      url: "/api/turn",
      payload: { playthroughId: pt.id, input: "Walk in", suggestedChoicesEnabled: false },
    });
    const headId = (t1.json() as { state: Playthrough }).state.messages[1].id;
    await retryTurnStream(pt.id, headId, false, () => {});
    expect(getPlaythroughRecord(server.dataDir, pt.id)?.headSwipeState?.activeIndex).toBe(1);

    // Start generating an image on Candidate 1 (with both overrides so no text prompt call runs)
    const imgPromise = server.app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/messages/${headId}/image`,
      payload: {
        promptOverride: "lantern lit hall",
        negativeOverride: "blurry",
      },
    });
    await enteredRender.promise;

    // Switch swipe to Candidate 0 while image render is in flight
    await selectHeadSwipe(pt.id, headId, 0);
    releaseRender.resolve();

    const imgRes = await imgPromise;
    expect(imgRes.statusCode).toBe(409);

    const onDisk = getPlaythroughRecord(server.dataDir, pt.id)!;
    expect(onDisk.headSwipeState?.activeIndex).toBe(0);
    expect(onDisk.messages.at(-1)?.images).toBeUndefined();
    expect(onDisk.headSwipeState?.candidates[0].message.images).toBeUndefined();
    expect(onDisk.headSwipeState?.candidates[1].message.images).toBeUndefined();
  });

  it("retryTurnWithOnStreamEventWithoutMode_defaultsToReplaceAndTurn0SwipeRoutePreservesTurnZero", async () => {
    let call = 0;
    const provider = makeStubTurnProvider({
      async generateTurn(): Promise<ProviderTurn> {
        call += 1;
        return { turn: { narrative: `Take ${call}` } };
      },
    });
    const server = await createServer(makeStubManager(provider));
    stubFetchToBaseUrl(server.baseUrl);

    // 1. retryTurn(..., { onStreamEvent }) without mode defaults to "replace" (no silent flip to "swipe")
    const pt = createPlaythroughRecord(server.dataDir, "RetryTurn Default Mode");
    const t1 = await server.app.inject({
      method: "POST",
      url: "/api/turn",
      payload: { playthroughId: pt.id, input: "Hello", suggestedChoicesEnabled: false },
    });
    const headId = (t1.json() as { state: Playthrough }).state.messages[1].id;
    const retried = await retryTurn(pt.id, headId, false, undefined, {
      onStreamEvent: () => {},
    });
    expect(retried.state.headSwipeState).toBeUndefined();
    expect(retried.state.messages.at(-1)?.id).not.toBe(headId);

    // 2. Turn-0 opening swipe over POST /api/playthroughs/:id/swipe with a turn-0 baseline snapshot
    const seed: ScenarioSeed = {
      character: { name: "Lyra", content: "[Species]: Human" },
      startingWorldState: [],
      items: [],
      additionalCharacters: [],
      openingText: "Opening A",
    };
    const pt0 = createPlaythroughFromSeed("Turn0 HTTP Swipe", seed);
    const openMsg = pt0.messages[0];
    pt0.snapshots = { [openMsg.id]: takeTurnSnapshot(pt0) };
    pt0.headSwipeState = {
      messageId: openMsg.id,
      activeIndex: 0,
      candidates: [
        { message: structuredClone(openMsg), choices: ["Open A choice"], turn: 0 },
        {
          message: { ...structuredClone(openMsg), content: "Opening B" },
          choices: ["Open B choice"],
          turn: 0,
        },
      ],
    };
    updatePlaythroughRecord(server.dataDir, pt0);

    const sw = await selectHeadSwipe(pt0.id, openMsg.id, 1);
    expect(sw.state.turn).toBe(0);
    expect(sw.state.messages[0].content).toBe("Opening B");
    expect(sw.choices).toEqual(["Open B choice"]);
  });
});
