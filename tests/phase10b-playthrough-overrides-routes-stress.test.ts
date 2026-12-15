import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import {
  ImageGenerationSettingsSchema,
  type CharacterFormat,
  type Playthrough,
  type PromptConfig,
  type PromptPreset,
} from "../src/schemas";
import { saveAppSettings } from "../src/server/appSettingsStore";
import {
  exportPlaythroughArchive,
  importPlaythroughArchive,
} from "../src/server/playthroughArchive/playthroughPackage";
import { ProviderManager } from "../src/server/providerManager";
import { imageRoutes } from "../src/server/routes/images";
import { playthroughRoutes } from "../src/server/routes/playthroughs";
import { turnRoutes } from "../src/server/routes/turns";
import {
  createPlaythroughRecord,
  getPlaythroughRecord,
  updatePlaythroughRecord,
} from "../src/server/store";

const tempDirs: string[] = [];
const apps: FastifyInstance[] = [];

function makeDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (apps.length > 0) {
    const app = apps.pop();
    if (app) await app.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

type Deferred<T = void> = {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: unknown) => void;
};

function createDeferred<T = void>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makePreset(
  id: string,
  name: string,
  opts: {
    systemPrompt?: string;
    prefill?: string;
    sectionName?: string;
    positivePrefix?: string;
  } = {},
): PromptPreset {
  const sectionName = opts.sectionName ?? `${name}Section`;
  const format: CharacterFormat = {
    sections: [
      {
        name: sectionName,
        order: 1,
        instruction: `Describe ${sectionName}`,
        examples: [`Example ${sectionName}`],
        exampleBody: `Example ${sectionName}`,
        inline: false,
      },
    ],
  };
  return {
    id,
    name,
    readonly: id === "default",
    modules: {
      turn: [
        {
          id: `mod_${id}`,
          name: `Module ${id}`,
          description: `Module for ${name}`,
          order: 1,
          role: "system",
          content: opts.systemPrompt ?? `SYSTEM_MARKER_${id.toUpperCase()}`,
          enabled: true,
        },
      ],
    },
    characterFormat: format,
    squashSystemMessages: false,
    assistantPrefill: opts.prefill ?? `PREFILL_${id.toUpperCase()}`,
    regexScripts: [
      {
        id: `rx_${id}`,
        scriptName: `Regex ${id}`,
        findRegex: "TOKEN_RAW",
        replaceString: `TOKEN_${id.toUpperCase()}`,
        trimStrings: [],
        placement: [2],
        disabled: false,
        markdownOnly: true,
        promptOnly: false,
        runOnEdit: false,
        substituteRegex: 0,
        minDepth: null,
        maxDepth: null,
      },
    ],
    imageGeneration: ImageGenerationSettingsSchema.parse({
      positivePrefix: opts.positivePrefix ?? `STYLE_${id.toUpperCase()}`,
    }),
  };
}

type CapturedCall = {
  url: string;
  model?: string;
  messages?: Array<{ role: string; content: string }>;
  body: Record<string, unknown>;
};

function makeFetchRecorder(
  responder?: (
    call: CapturedCall,
  ) => Promise<{ content: string } | string> | { content: string } | string,
): { fetchImpl: typeof fetch; calls: CapturedCall[] } {
  const calls: CapturedCall[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.toString();
    const rawBody = typeof init?.body === "string" ? init.body : "{}";
    const parsed = JSON.parse(rawBody) as Record<string, unknown>;
    const call: CapturedCall = {
      url,
      model: typeof parsed.model === "string" ? parsed.model : undefined,
      messages: Array.isArray(parsed.messages)
        ? (parsed.messages as Array<{ role: string; content: string }>)
        : undefined,
      body: parsed,
    };
    calls.push(call);

    const isStream = parsed.stream === true;
    const replySpec = await responder?.(call);
    const content =
      typeof replySpec === "string"
        ? replySpec
        : (replySpec?.content ??
          JSON.stringify({
            narrative: `Reply from ${call.model ?? "unknown"}`,
            statePatch: {},
            choices: ["Continue"],
          }));

    if (isStream) {
      const chunkPayload = JSON.stringify({
        model: call.model ?? "stub-model",
        choices: [{ index: 0, delta: { content }, finish_reason: "stop" }],
      });
      const sse = `data: ${chunkPayload}\n\ndata: [DONE]\n\n`;
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(sse));
          controller.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    }

    return new Response(
      JSON.stringify({
        model: call.model ?? "stub-model",
        choices: [
          {
            index: 0,
            message: { role: "assistant", content },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 },
      }),
      {
        status: 200,
        headers: { "Content-Type": "application/json" },
      },
    );
  };
  return { fetchImpl, calls };
}

function writePresets(settingsDir: string, presets: PromptPreset[]): void {
  writeFileSync(
    join(settingsDir, "prompt-presets.json"),
    JSON.stringify(presets, null, 2),
  );
}

function makeWorkingPromptConfig(
  turnContent: string,
  positivePrefix = "WORKING_IMG_DEFAULT",
): PromptConfig {
  return {
    modules: {
      turn: [
        {
          id: "mod_working",
          name: "Working Scratchpad",
          description: "Working prompt config module",
          order: 1,
          role: "system",
          content: turnContent,
          enabled: true,
        },
      ],
    },
    imageGeneration: ImageGenerationSettingsSchema.parse({
      positivePrefix,
    }),
  };
}

describe("Phase 10B — Route Integration, Concurrency, Precedence & Archive Stress", () => {
  it("midStoryPin_SurvivesConcurrentSwipeRetry_SwipeCycle_ChapterAndMessageRevert_Duplicate_AndBranch", async () => {
    const root = makeDir("bl-10b-stress-1-");
    const dataDir = join(root, "playthroughs");
    const settingsDir = join(root, "settings");
    const imagesDir = join(root, "images");

    let gateNextRetry = false;
    const retryStarted = createDeferred<void>();
    const retryGate = createDeferred<void>();
    let turnCounter = 0;

    const { fetchImpl, calls } = makeFetchRecorder(async (call) => {
      const joined = (call.messages ?? []).map((m) => m.content).join("\n");
      if (joined.includes("story archivist") && joined.includes("fullSummary")) {
        return {
          content: JSON.stringify({
            name: "Chapter One",
            shortDescription: "Early leads gathered.",
            fullSummary: "Investigated the harbor warehouses and met key contacts.",
          }),
        };
      }
      if (gateNextRetry) {
        gateNextRetry = false;
        retryStarted.resolve();
        await retryGate.promise;
        return {
          content: JSON.stringify({
            narrative: `Swiped retry reply from ${call.model}`,
            statePatch: {},
            choices: ["Inspect ledger"],
          }),
        };
      }
      turnCounter += 1;
      return {
        content: JSON.stringify({
          narrative: `Turn ${turnCounter} from ${call.model}`,
          statePatch: {},
          choices: ["Proceed"],
        }),
      };
    });

    const manager = new ProviderManager(settingsDir, process.env, fetchImpl);
    const globalConn = manager.createConnection({
      label: "Global",
      kind: "text",
      baseUrl: "http://127.0.0.1:4201/v1",
      model: "model-global",
      contextWindow: 32768,
      maxTokens: 1200,
    });
    const connA = manager.createConnection({
      label: "Conn A",
      kind: "text",
      baseUrl: "http://127.0.0.1:4202/v1",
      model: "model-a",
      contextWindow: 16384,
      maxTokens: 1000,
    });
    const connB = manager.createConnection({
      label: "Conn B",
      kind: "text",
      baseUrl: "http://127.0.0.1:4203/v1",
      model: "model-b",
      contextWindow: 24576,
      maxTokens: 1100,
    });
    manager.setActiveConnection(globalConn.id);

    const defaultPreset = makePreset("default", "Default", {
      systemPrompt: "GLOBAL_DEFAULT_SYS",
    });
    const presetA = makePreset("preset_a", "Preset A", {
      systemPrompt: "PRESET_A_SYS",
    });
    const presetB = makePreset("preset_b", "Preset B", {
      systemPrompt: "PRESET_B_SYS",
    });
    writePresets(settingsDir, [defaultPreset, presetA, presetB]);
    saveAppSettings(settingsDir, {
      activePresetId: "default",
      promptConfig: makeWorkingPromptConfig("GLOBAL_WORKING_SYS"),
    });

    const app = Fastify();
    apps.push(app);
    await app.register(playthroughRoutes, {
      dataDir,
      settingsDir,
      imagesDir,
      manager,
    });
    await app.register(turnRoutes, {
      dataDir,
      settingsDir,
      imagesDir,
      manager,
    });

    // 2. Create an unpinned playthrough
    const createRes = await app.inject({
      method: "POST",
      url: "/api/playthroughs",
      payload: { name: "Mid-Story Pin Survival" },
    });
    expect(createRes.statusCode).toBe(201);
    const createdPt = createRes.json() as Playthrough;
    expect(createdPt.textProviderId).toBeUndefined();
    expect(createdPt.presetId).toBeUndefined();

    // 3. Execute 3 turns while unpinned, then close Chapter 1
    let turn1State!: Playthrough;
    let turn3State!: Playthrough;
    for (let i = 1; i <= 3; i++) {
      const turnRes = await app.inject({
        method: "POST",
        url: "/api/turn",
        payload: { playthroughId: createdPt.id, input: `Action ${i}` },
      });
      expect(turnRes.statusCode).toBe(200);
      expect(calls.at(-1)?.model).toBe("model-global");
      const state = (turnRes.json() as { state: Playthrough }).state;
      if (i === 1) turn1State = state;
      if (i === 3) turn3State = state;
    }
    const msgA1 = turn1State.messages.find(
      (m) => m.role === "assistant" && m.turn === 1,
    )!;
    const msgU3 = turn3State.messages.find(
      (m) => m.role === "user" && m.turn === 3,
    )!;
    expect(msgA1).toBeDefined();
    expect(msgU3).toBeDefined();
    expect(turn3State.messages.filter((m) => !m.hidden)).toHaveLength(6);

    const closeRes = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${createdPt.id}/close-chapter`,
      payload: { openingMode: "continuation" },
    });
    expect(closeRes.statusCode).toBe(200);
    const closedState = (closeRes.json() as { state: Playthrough }).state;
    expect(closedState.chapters).toHaveLength(1);
    const chapter1 = closedState.chapters[0]!;

    // 4. Pin mid-story to (connA, preset_a) and run Turn 4
    const pinARes = await app.inject({
      method: "PUT",
      url: `/api/playthroughs/${createdPt.id}/context`,
      payload: { textProviderId: connA.id, presetId: "preset_a" },
    });
    expect(pinARes.statusCode).toBe(200);

    const turn4Res = await app.inject({
      method: "POST",
      url: "/api/turn",
      payload: { playthroughId: createdPt.id, input: "Examine the dock ledger." },
    });
    expect(turn4Res.statusCode).toBe(200);
    expect(calls.at(-1)?.model).toBe("model-a");
    expect(
      calls.at(-1)?.messages?.some((m) => m.content.includes("PRESET_A_SYS")),
    ).toBe(true);
    const turn4State = (turn4Res.json() as { state: Playthrough }).state;
    const msgA4 = turn4State.messages[turn4State.messages.length - 1]!;
    expect(msgA4.role).toBe("assistant");

    // 5. Start swipe retry paused behind deferred gate while concurrently updating pins to (connB, preset_b)
    gateNextRetry = true;
    const retryPromise = app.inject({
      method: "POST",
      url: `/api/playthroughs/${createdPt.id}/retry`,
      payload: { messageId: msgA4.id, mode: "swipe" },
    });
    await retryStarted.promise;

    const concurrentPinRes = await app.inject({
      method: "PUT",
      url: `/api/playthroughs/${createdPt.id}/context`,
      payload: { textProviderId: connB.id, presetId: "preset_b" },
    });
    expect(concurrentPinRes.statusCode).toBe(200);

    retryGate.resolve();
    const retryRes = await retryPromise;
    expect(retryRes.statusCode).toBe(200);
    const afterRetry = (retryRes.json() as { state: Playthrough }).state;
    expect(afterRetry.headSwipeState?.candidates).toHaveLength(2);
    expect(afterRetry.textProviderId).toBe(connB.id);
    expect(afterRetry.presetId).toBe("preset_b");
    const persistedAfterRetry = getPlaythroughRecord(dataDir, createdPt.id)!;
    expect(persistedAfterRetry.textProviderId).toBe(connB.id);
    expect(persistedAfterRetry.presetId).toBe("preset_b");

    // 6. Cycle swipe 0 -> 1
    const swipe0Res = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${createdPt.id}/swipe`,
      payload: { messageId: msgA4.id, index: 0 },
    });
    expect(swipe0Res.statusCode).toBe(200);
    const swipe0State = (swipe0Res.json() as { state: Playthrough }).state;
    expect(swipe0State.headSwipeState?.activeIndex).toBe(0);
    expect(swipe0State.textProviderId).toBe(connB.id);
    expect(swipe0State.presetId).toBe("preset_b");

    const swipe1Res = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${createdPt.id}/swipe`,
      payload: { messageId: msgA4.id, index: 1 },
    });
    expect(swipe1Res.statusCode).toBe(200);
    const swipe1State = (swipe1Res.json() as { state: Playthrough }).state;
    expect(swipe1State.headSwipeState?.activeIndex).toBe(1);
    expect(swipe1State.textProviderId).toBe(connB.id);
    expect(swipe1State.presetId).toBe("preset_b");

    // Also verify message-anchor revert on an archived message via a checkpoint clone
    const archiveCloneRes = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${createdPt.id}/duplicate`,
    });
    expect(archiveCloneRes.statusCode).toBe(201);
    const archiveClone = archiveCloneRes.json() as Playthrough;
    const msgRevertRes = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${archiveClone.id}/revert`,
      payload: { anchor: { kind: "message", id: msgU3.id } },
    });
    expect(msgRevertRes.statusCode).toBe(200);
    const afterMsgRevert = msgRevertRes.json() as Playthrough;
    expect(afterMsgRevert.chapters).toEqual([]);
    expect(afterMsgRevert.turn).toBe(2);
    expect(afterMsgRevert.textProviderId).toBe(connB.id);
    expect(afterMsgRevert.presetId).toBe("preset_b");

    // 7. Revert Chapter 1 on the original
    const chapterRevertRes = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${createdPt.id}/revert`,
      payload: { anchor: { kind: "chapter", id: chapter1.id } },
    });
    expect(chapterRevertRes.statusCode).toBe(200);
    const afterChapterRevert = chapterRevertRes.json() as Playthrough;
    expect(afterChapterRevert.chapters).toEqual([]);
    expect(afterChapterRevert.turn).toBe(3);
    expect(afterChapterRevert.textProviderId).toBe(connB.id);
    expect(afterChapterRevert.presetId).toBe("preset_b");

    const diskAfterRevert = getPlaythroughRecord(dataDir, createdPt.id)!;
    expect(diskAfterRevert.chapters).toEqual([]);
    expect(diskAfterRevert.turn).toBe(3);
    expect(diskAfterRevert.textProviderId).toBe(connB.id);
    expect(diskAfterRevert.presetId).toBe("preset_b");

    // 8. Duplicate, branch at msg_a1, unpin duplicate, and run post-revert turn on original
    const dupRes = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${createdPt.id}/duplicate`,
    });
    expect(dupRes.statusCode).toBe(201);
    const dupPt = dupRes.json() as Playthrough;
    expect(dupPt.textProviderId).toBe(connB.id);
    expect(dupPt.presetId).toBe("preset_b");

    const branchRes = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${createdPt.id}/branch`,
      payload: { messageId: msgA1.id, name: "Turn 1 Branch" },
    });
    expect(branchRes.statusCode).toBe(201);
    const branchPt = branchRes.json() as Playthrough;
    expect(branchPt.textProviderId).toBe(connB.id);
    expect(branchPt.presetId).toBe("preset_b");

    const unpinDupRes = await app.inject({
      method: "PUT",
      url: `/api/playthroughs/${dupPt.id}/context`,
      payload: { textProviderId: null, presetId: null },
    });
    expect(unpinDupRes.statusCode).toBe(200);
    const unpinnedDup = unpinDupRes.json() as Playthrough;
    expect(unpinnedDup.textProviderId).toBeNull();
    expect(unpinnedDup.presetId).toBeNull();

    const originalAfterUnpinDup = getPlaythroughRecord(dataDir, createdPt.id)!;
    expect(originalAfterUnpinDup.textProviderId).toBe(connB.id);
    expect(originalAfterUnpinDup.presetId).toBe("preset_b");

    const postRevertTurnRes = await app.inject({
      method: "POST",
      url: "/api/turn",
      payload: { playthroughId: createdPt.id, input: "Follow the new lead." },
    });
    expect(postRevertTurnRes.statusCode).toBe(200);
    const lastTurnCall = calls.at(-1);
    expect(lastTurnCall?.model).toBe("model-b");
    expect(
      lastTurnCall?.messages?.some((m) => m.content.includes("PRESET_B_SYS")),
    ).toBe(true);
    expect(
      lastTurnCall?.messages?.some((m) => m.content.includes("PRESET_A_SYS")),
    ).toBe(false);
  });

  it("executeTurn_RoutesNestedCharacterFleshOutViaPlaythroughOverrides_AndPreservesConcurrentPinEdits", async () => {
    const root = makeDir("bl-10b-stress-2-");
    const dataDir = join(root, "playthroughs");
    const settingsDir = join(root, "settings");
    const imagesDir = join(root, "images");

    const sheetStarted = createDeferred<void>();
    const sheetGate = createDeferred<void>();

    const { fetchImpl, calls } = makeFetchRecorder(async (call) => {
      const joined = (call.messages ?? []).map((m) => m.content).join("\n");
      if (joined.includes("character sheet generator")) {
        sheetStarted.resolve();
        await sheetGate.promise;
        return {
          content: JSON.stringify({
            content: "[NoirDossier]\nUndercover courier.",
          }),
        };
      }
      return {
        content: JSON.stringify({
          narrative: "Vex steps forward.",
          statePatch: {
            characterFleshOut: {
              characterId: "char_simple_1",
              content: "",
            },
          },
        }),
      };
    });

    const manager = new ProviderManager(settingsDir, process.env, fetchImpl);
    const globalConn = manager.createConnection({
      label: "Global",
      kind: "text",
      baseUrl: "http://127.0.0.1:4301/v1",
      model: "model-global",
      contextWindow: 32768,
      maxTokens: 1200,
    });
    const connA = manager.createConnection({
      label: "Conn A",
      kind: "text",
      baseUrl: "http://127.0.0.1:4302/v1",
      model: "model-a",
      contextWindow: 16384,
      maxTokens: 1000,
    });
    const connB = manager.createConnection({
      label: "Conn B",
      kind: "text",
      baseUrl: "http://127.0.0.1:4303/v1",
      model: "model-b",
      contextWindow: 8192,
      maxTokens: 900,
    });
    manager.setActiveConnection(globalConn.id);

    const defaultPreset = makePreset("default", "Default");
    const noirPreset = makePreset("noir", "Noir", {
      systemPrompt: "NOIR_TURN_SYS",
      sectionName: "NoirDossier",
    });
    writePresets(settingsDir, [defaultPreset, noirPreset]);
    saveAppSettings(settingsDir, {
      activePresetId: "default",
      promptConfig: makeWorkingPromptConfig("WORKING_PROMPT"),
    });

    const app = Fastify();
    apps.push(app);
    await app.register(playthroughRoutes, {
      dataDir,
      settingsDir,
      imagesDir,
      manager,
    });
    await app.register(turnRoutes, {
      dataDir,
      settingsDir,
      imagesDir,
      manager,
    });

    const createRes = await app.inject({
      method: "POST",
      url: "/api/playthroughs",
      payload: {
        name: "Nested FleshOut Concurrency",
        blank: true,
        textProviderId: connA.id,
        presetId: "noir",
      },
    });
    expect(createRes.statusCode).toBe(201);
    const pt = createRes.json() as Playthrough;

    const now = new Date().toISOString();
    pt.characters.push({
      id: "char_simple_1",
      playthroughId: pt.id,
      branchId: pt.branchId,
      name: "Vex",
      storyRole: "Courier",
      description: "Silent harbor courier.",
      mood: "guarded",
      towardPlayer: "neutral",
      memorySummary: "",
      conditions: [],
      flags: [],
      clothing: [],
      createdAt: now,
      updatedAt: now,
    });
    pt.activeCharacters.push("char_simple_1");
    updatePlaythroughRecord(dataDir, pt);

    const turnPromise = app.inject({
      method: "POST",
      url: "/api/turn",
      payload: { playthroughId: pt.id, input: "Signal Vex from the pier." },
    });

    await sheetStarted.promise;

    const putCtxRes = await app.inject({
      method: "PUT",
      url: `/api/playthroughs/${pt.id}/context`,
      payload: { textProviderId: connB.id, presetId: null },
    });
    expect(putCtxRes.statusCode).toBe(200);

    sheetGate.resolve();
    const turnRes = await turnPromise;
    expect(turnRes.statusCode).toBe(200);

    expect(calls).toHaveLength(2);
    expect(calls[0]!.model).toBe("model-a");
    expect(calls[1]!.model).toBe("model-a");
    expect(
      calls[1]!.messages?.some((m) => m.content.includes("NoirDossier")),
    ).toBe(true);

    const committed = (turnRes.json() as { state: Playthrough }).state;
    expect(committed.characters[0]?.id).toBe("char_simple_1");
    expect(committed.characters[0]?.templateId).toBeTruthy();
    expect(committed.textProviderId).toBe(connB.id);
    expect(committed.presetId).toBeNull();

    const usageRes = await app.inject({
      method: "GET",
      url: `/api/playthroughs/${pt.id}/context-usage`,
    });
    expect(usageRes.statusCode).toBe(200);
    expect((usageRes.json() as { contextWindow: number }).contextWindow).toBe(
      8192,
    );
  });

  it("creationAndContextBoundaryPayloads_EnforceAtomicValidationTrimming_AndMockModeImpersonateFallback", async () => {
    const root = makeDir("bl-10b-stress-3-");
    const dataDir = join(root, "playthroughs");
    const settingsDir = join(root, "settings");
    const imagesDir = join(root, "images");

    const { fetchImpl } = makeFetchRecorder();
    const manager = new ProviderManager(settingsDir, process.env, fetchImpl);
    const globalConn = manager.createConnection({
      label: "Global",
      kind: "text",
      baseUrl: "http://127.0.0.1:4401/v1",
      model: "global-m",
      contextWindow: 32768,
    });
    const pinnedConn = manager.createConnection({
      label: "Pinned",
      kind: "text",
      baseUrl: "http://127.0.0.1:4402/v1",
      model: "pinned-m",
      contextWindow: 16384,
    });
    const imageConn = manager.createConnection({
      label: "Image",
      kind: "image",
      baseUrl: "http://127.0.0.1:4403/v1",
      model: "sdxl-m",
    });
    manager.setActiveConnection(globalConn.id);

    writePresets(settingsDir, [
      makePreset("default", "Default"),
      makePreset("noir", "Noir"),
    ]);

    const app = Fastify();
    apps.push(app);
    await app.register(playthroughRoutes, {
      dataDir,
      settingsDir,
      imagesDir,
      manager,
    });
    await app.register(turnRoutes, {
      dataDir,
      settingsDir,
      imagesDir,
      manager,
    });

    // 1. Creation boundary validations
    const badImgCreate = await app.inject({
      method: "POST",
      url: "/api/playthroughs",
      payload: { name: "BadImg", textProviderId: imageConn.id },
    });
    expect(badImgCreate.statusCode).toBe(400);

    const badProtoCreate = await app.inject({
      method: "POST",
      url: "/api/playthroughs",
      payload: { name: "BadProto", presetId: "__proto__" },
    });
    expect(badProtoCreate.statusCode).toBe(400);

    const blankPinnedRes = await app.inject({
      method: "POST",
      url: "/api/playthroughs",
      payload: {
        name: "BlankPinned",
        blank: true,
        textProviderId: "   ",
        presetId: "noir",
      },
    });
    expect(blankPinnedRes.statusCode).toBe(201);
    const blankPinned = blankPinnedRes.json() as Playthrough;
    expect(blankPinned.textProviderId).toBeUndefined();
    expect(blankPinned.presetId).toBe("noir");

    // 2. Context update validation, atomicity, trimming, and whitespace normalization
    const pinnedCreateRes = await app.inject({
      method: "POST",
      url: "/api/playthroughs",
      payload: {
        name: "Boundary Context Story",
        textProviderId: pinnedConn.id,
        presetId: "default",
      },
    });
    expect(pinnedCreateRes.statusCode).toBe(201);
    const pt = pinnedCreateRes.json() as Playthrough;

    const emptyPut = await app.inject({
      method: "PUT",
      url: `/api/playthroughs/${pt.id}/context`,
      payload: {},
    });
    expect(emptyPut.statusCode).toBe(400);

    const numTextProviderPut = await app.inject({
      method: "PUT",
      url: `/api/playthroughs/${pt.id}/context`,
      payload: { textProviderId: 123 },
    });
    expect(numTextProviderPut.statusCode).toBe(400);

    const arrPresetPut = await app.inject({
      method: "PUT",
      url: `/api/playthroughs/${pt.id}/context`,
      payload: { presetId: ["noir"] },
    });
    expect(arrPresetPut.statusCode).toBe(400);

    const mixedInvalidValidPut = await app.inject({
      method: "PUT",
      url: `/api/playthroughs/${pt.id}/context`,
      payload: { textProviderId: "missing_conn", presetId: "noir" },
    });
    expect(mixedInvalidValidPut.statusCode).toBe(400);
    const diskAfterMixed = getPlaythroughRecord(dataDir, pt.id)!;
    expect(diskAfterMixed.textProviderId).toBe(pinnedConn.id);
    expect(diskAfterMixed.presetId).toBe("default");

    const paddedPut = await app.inject({
      method: "PUT",
      url: `/api/playthroughs/${pt.id}/context`,
      payload: {
        textProviderId: `  ${pinnedConn.id}  `,
        presetId: "  noir  ",
      },
    });
    expect(paddedPut.statusCode).toBe(200);
    const paddedResult = paddedPut.json() as Playthrough;
    expect(paddedResult.textProviderId).toBe(pinnedConn.id);
    expect(paddedResult.presetId).toBe("noir");
    const diskAfterPadded = getPlaythroughRecord(dataDir, pt.id)!;
    expect(diskAfterPadded.textProviderId).toBe(pinnedConn.id);
    expect(diskAfterPadded.presetId).toBe("noir");

    const whitespacePut = await app.inject({
      method: "PUT",
      url: `/api/playthroughs/${pt.id}/context`,
      payload: { textProviderId: "\t\n ", presetId: "\t " },
    });
    expect(whitespacePut.statusCode).toBe(200);
    const whitespaceResult = whitespacePut.json() as Playthrough;
    expect(whitespaceResult.textProviderId).toBeNull();
    expect(whitespaceResult.presetId).toBeNull();
    const diskAfterWhitespace = getPlaythroughRecord(dataDir, pt.id)!;
    expect(diskAfterWhitespace.textProviderId).toBeNull();
    expect(diskAfterWhitespace.presetId).toBeNull();

    // 3. Minimal mock-mode app with 0 connections and dangling textProviderId -> /impersonate returns 200
    const mockRoot = makeDir("bl-10b-mock-");
    const mockDataDir = join(mockRoot, "playthroughs");
    const mockSettingsDir = join(mockRoot, "settings");
    const mockImagesDir = join(mockRoot, "images");
    const mockManager = new ProviderManager(
      mockSettingsDir,
      process.env,
      fetchImpl,
    );

    const mockApp = Fastify();
    apps.push(mockApp);
    await mockApp.register(playthroughRoutes, {
      dataDir: mockDataDir,
      settingsDir: mockSettingsDir,
      imagesDir: mockImagesDir,
      manager: mockManager,
    });
    await mockApp.register(turnRoutes, {
      dataDir: mockDataDir,
      settingsDir: mockSettingsDir,
      imagesDir: mockImagesDir,
      manager: mockManager,
    });

    const mockPt = createPlaythroughRecord(mockDataDir, "Mock Mode Story");
    mockPt.textProviderId = "deleted_conn";
    updatePlaythroughRecord(mockDataDir, mockPt);

    const impRes = await mockApp.inject({
      method: "POST",
      url: `/api/playthroughs/${mockPt.id}/impersonate`,
      payload: {},
    });
    expect(impRes.statusCode).toBe(200);
    const impBody = impRes.json() as { draft: unknown };
    expect(typeof impBody.draft).toBe("string");
    expect((impBody.draft as string).trim().length).toBeGreaterThan(0);
  });

  it("auxiliaryAndImagePromptPrecedence_EnforcesFullHierarchy_ADR0003ScratchpadIsolation_AndDeletionCascade", async () => {
    const root = makeDir("bl-10b-stress-4-");
    const dataDir = join(root, "playthroughs");
    const settingsDir = join(root, "settings");
    const imagesDir = join(root, "images");

    const { fetchImpl, calls } = makeFetchRecorder((call) => {
      const joined = (call.messages ?? []).map((m) => m.content).join("\n");
      if (joined.includes("comma-separated tags describing this moment")) {
        return {
          content: JSON.stringify({
            prompt: "1girl, silver hair, neon alley, rain",
            negative: "blurry, deformed",
          }),
        };
      }
      if (joined.includes("invent a brand-new Detailed Character")) {
        return {
          content: JSON.stringify({
            name: "Sable",
            storyRole: "Harbor Informant",
            description: "Knows every berth on Pier 9.",
            mood: "cautious",
            towardPlayer: "neutral",
            clothing: [{ slot: "Coat", name: "Raincoat", state: "damp" }],
            sheetContent: "[NoirDossier]\nSharp-eyed dockside broker.",
          }),
        };
      }
      if (joined.includes("CHAPTERS TO FOLD IN:")) {
        return {
          content:
            "Consolidated earlier chapters covering the dockside arrival and first clues.",
        };
      }
      return {
        content: JSON.stringify({
          narrative: `Scene from ${call.model}`,
          statePatch: {},
        }),
      };
    });

    const manager = new ProviderManager(settingsDir, process.env, fetchImpl);
    const activeConn = manager.createConnection({
      label: "Active",
      kind: "text",
      baseUrl: "http://127.0.0.1:4501/v1",
      model: "active-m",
      contextWindow: 65536,
      maxTokens: 1200,
    });
    const altActiveConn = manager.createConnection({
      label: "Alt Active",
      kind: "text",
      baseUrl: "http://127.0.0.1:4502/v1",
      model: "alt-active-m",
      contextWindow: 131072,
      maxTokens: 1400,
    });
    const pinnedConn = manager.createConnection({
      label: "Pinned",
      kind: "text",
      baseUrl: "http://127.0.0.1:4503/v1",
      model: "pinned-m",
      contextWindow: 12000,
      maxTokens: 900,
    });
    const promptWriterConn = manager.createConnection({
      label: "Image Prompt Writer",
      kind: "text",
      baseUrl: "http://127.0.0.1:4504/v1",
      model: "img-writer-m",
      contextWindow: 16384,
      maxTokens: 1000,
    });
    const taskConn = manager.createConnection({
      label: "Task Specialist",
      kind: "text",
      baseUrl: "http://127.0.0.1:4505/v1",
      model: "task-m",
      contextWindow: 24000,
      maxTokens: 1000,
    });
    const imageConn = manager.createConnection({
      label: "Image Gen",
      kind: "image",
      baseUrl: "http://127.0.0.1:4506/v1",
      model: "sdxl-v1",
      promptProviderId: promptWriterConn.id,
    });
    manager.setActiveConnection(activeConn.id);
    manager.setActiveConnection(imageConn.id);

    const defaultPreset = makePreset("default", "Default", {
      systemPrompt: "DEFAULT_SYS",
      positivePrefix: "DEFAULT_STYLE",
    });
    const noirV1Preset = makePreset("noir", "Noir", {
      systemPrompt: "NOIR_V1_SYS",
      sectionName: "NoirDossier",
      positivePrefix: "NOIR_STYLE_V1",
    });
    writePresets(settingsDir, [defaultPreset, noirV1Preset]);
    saveAppSettings(settingsDir, {
      activePresetId: "default",
      promptConfig: makeWorkingPromptConfig(
        "WORKING_SCRATCH_V1",
        "WORKING_IMG_V1",
      ),
    });

    const app = Fastify();
    apps.push(app);
    await app.register(playthroughRoutes, {
      dataDir,
      settingsDir,
      imagesDir,
      manager,
    });
    await app.register(turnRoutes, {
      dataDir,
      settingsDir,
      imagesDir,
      manager,
    });
    await app.register(imageRoutes, {
      dataDir,
      settingsDir,
      imagesDir,
      manager,
      fetchImpl,
    });

    // 2. Create pinnedPt (with detailed character + 5 archived chapters for recompact) & unpinnedPt
    const pinnedCreateRes = await app.inject({
      method: "POST",
      url: "/api/playthroughs",
      payload: {
        name: "Pinned Hierarchy Story",
        blank: true,
        textProviderId: pinnedConn.id,
        presetId: "noir",
      },
    });
    expect(pinnedCreateRes.statusCode).toBe(201);
    const pinnedPt = pinnedCreateRes.json() as Playthrough;

    const now = new Date().toISOString();
    pinnedPt.characterTemplates.push({
      id: "tmpl_det_1",
      name: "Mira",
      version: 1,
      content: "[NoirDossier]\nSilver-haired dockside informant.",
      summary: "Harbor informant",
      startingClothing: [],
      createdAt: now,
      updatedAt: now,
    });
    pinnedPt.characters.push({
      id: "char_det_1",
      templateId: "tmpl_det_1",
      playthroughId: pinnedPt.id,
      branchId: pinnedPt.branchId,
      name: "Mira",
      storyRole: "Informant",
      description: "Knows every ship manifest.",
      mood: "guarded",
      towardPlayer: "neutral",
      memorySummary: "Met at Pier 4.",
      conditions: [],
      flags: [],
      clothing: [{ slot: "Coat", name: "Wool coat", state: "dry" }],
      createdAt: now,
      updatedAt: now,
    });
    pinnedPt.activeCharacters.push("char_det_1");
    pinnedPt.chapters = [1, 2, 3, 4, 5].map((n) => ({
      id: `ch_${n}`,
      name: `Chapter ${n}`,
      shortDescription: `Summary ${n}`,
      fullSummary: `Full archived summary for chapter ${n}.`,
      turnRange: { start: (n - 1) * 3 + 1, end: n * 3 },
      messageIds: [],
      memoryEventIds: [],
      createdAt: `2026-01-0${n}T00:00:00.000Z`,
    }));
    pinnedPt.turn = 15;
    pinnedPt.currentChapterStartedAtTurn = 16;
    updatePlaythroughRecord(dataDir, pinnedPt);

    const unpinnedPt = createPlaythroughRecord(dataDir, "Unpinned Story");
    unpinnedPt.textProviderId = null;
    unpinnedPt.presetId = null;
    updatePlaythroughRecord(dataDir, unpinnedPt);

    // 3. Mutate Working Prompt Config & switch active text connection to altActiveConn
    saveAppSettings(settingsDir, {
      activePresetId: "default",
      promptConfig: makeWorkingPromptConfig(
        "WORKING_SCRATCH_V2",
        "WORKING_IMG_V2",
      ),
    });
    manager.setActiveConnection(altActiveConn.id);

    // 4. Verify unpinnedPt picks up altActiveConn + WORKING_SCRATCH_V2 while pinnedPt stays isolated
    const unpinnedUsageRes = await app.inject({
      method: "GET",
      url: `/api/playthroughs/${unpinnedPt.id}/context-usage`,
    });
    expect(unpinnedUsageRes.statusCode).toBe(200);
    expect(
      (unpinnedUsageRes.json() as { contextWindow: number }).contextWindow,
    ).toBe(131072);

    const unpinnedTurnRes = await app.inject({
      method: "POST",
      url: "/api/turn",
      payload: { playthroughId: unpinnedPt.id, input: "Check the harbor." },
    });
    expect(unpinnedTurnRes.statusCode).toBe(200);
    expect(calls.at(-1)?.model).toBe("alt-active-m");
    expect(
      calls
        .at(-1)
        ?.messages?.some((m) => m.content.includes("WORKING_SCRATCH_V2")),
    ).toBe(true);

    const pinnedUsageRes = await app.inject({
      method: "GET",
      url: `/api/playthroughs/${pinnedPt.id}/context-usage`,
    });
    expect(pinnedUsageRes.statusCode).toBe(200);
    expect(
      (pinnedUsageRes.json() as { contextWindow: number }).contextWindow,
    ).toBe(12000);

    const pinnedTurnRes = await app.inject({
      method: "POST",
      url: "/api/turn",
      payload: { playthroughId: pinnedPt.id, input: "Meet Mira." },
    });
    expect(pinnedTurnRes.statusCode).toBe(200);
    expect(calls.at(-1)?.model).toBe("pinned-m");
    expect(
      calls.at(-1)?.messages?.some((m) => m.content.includes("NOIR_V1_SYS")),
    ).toBe(true);
    expect(
      calls
        .at(-1)
        ?.messages?.some((m) => m.content.includes("WORKING_SCRATCH_V2")),
    ).toBe(false);

    // 5. Portrait prompt precedence: promptWriterConn > pinnedConn > active
    const portraitWithWriterRes = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pinnedPt.id}/characters/char_det_1/portrait/prompt`,
      payload: {},
    });
    expect(portraitWithWriterRes.statusCode).toBe(200);
    expect(calls.at(-1)?.model).toBe("img-writer-m");
    expect((portraitWithWriterRes.json() as { prompt: string }).prompt).toContain(
      "NOIR_STYLE_V1",
    );

    manager.deleteConnection(promptWriterConn.id);
    const portraitFallbackPinnedRes = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pinnedPt.id}/characters/char_det_1/portrait/prompt`,
      payload: {},
    });
    expect(portraitFallbackPinnedRes.statusCode).toBe(200);
    expect(calls.at(-1)?.model).toBe("pinned-m");
    expect(
      (portraitFallbackPinnedRes.json() as { prompt: string }).prompt,
    ).toContain("NOIR_STYLE_V1");

    // 6. Auxiliary tasks: taskProviders unset -> pinned-m; taskProviders set -> task-m; deleted -> pinned-m
    const charGenPinnedRes = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pinnedPt.id}/characters/generate`,
      payload: { tier: "detailed", prompt: "Harbor informant" },
    });
    expect(charGenPinnedRes.statusCode).toBe(200);
    expect(calls.at(-1)?.model).toBe("pinned-m");
    expect(
      calls.at(-1)?.messages?.some((m) => m.content.includes("NoirDossier")),
    ).toBe(true);

    const recompactPinnedRes = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pinnedPt.id}/meta-summary/recompact`,
    });
    expect(recompactPinnedRes.statusCode).toBe(200);
    expect(calls.at(-1)?.model).toBe("pinned-m");

    manager.setTaskProviderOverrides({
      character: taskConn.id,
      chapter: taskConn.id,
    });

    const charGenTaskRes = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pinnedPt.id}/characters/generate`,
      payload: { tier: "detailed", prompt: "Harbor informant" },
    });
    expect(charGenTaskRes.statusCode).toBe(200);
    expect(calls.at(-1)?.model).toBe("task-m");

    const recompactTaskRes = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pinnedPt.id}/meta-summary/recompact`,
    });
    expect(recompactTaskRes.statusCode).toBe(200);
    expect(calls.at(-1)?.model).toBe("task-m");

    manager.deleteConnection(taskConn.id);
    const charGenAfterDeleteRes = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pinnedPt.id}/characters/generate`,
      payload: { tier: "detailed", prompt: "Harbor informant" },
    });
    expect(charGenAfterDeleteRes.statusCode).toBe(200);
    expect(calls.at(-1)?.model).toBe("pinned-m");

    // 7. Live preset update on disk takes effect immediately (no stale cache)
    const usageBeforeUpdateRes = await app.inject({
      method: "GET",
      url: `/api/playthroughs/${pinnedPt.id}/context-usage`,
    });
    expect(usageBeforeUpdateRes.statusCode).toBe(200);
    const modulesBefore = (
      usageBeforeUpdateRes.json() as { breakdown: { modules: number } }
    ).breakdown.modules;

    const noirV2Preset = makePreset("noir", "Noir", {
      systemPrompt: "NOIR_V2_SYS ".repeat(40),
      sectionName: "NoirDossier",
      positivePrefix: "NOIR_STYLE_V2",
    });
    writePresets(settingsDir, [defaultPreset, noirV2Preset]);

    const usageAfterUpdateRes = await app.inject({
      method: "GET",
      url: `/api/playthroughs/${pinnedPt.id}/context-usage`,
    });
    expect(usageAfterUpdateRes.statusCode).toBe(200);
    const modulesAfter = (
      usageAfterUpdateRes.json() as { breakdown: { modules: number } }
    ).breakdown.modules;
    expect(modulesAfter).toBeGreaterThan(modulesBefore);

    const turnV2Res = await app.inject({
      method: "POST",
      url: "/api/turn",
      payload: { playthroughId: pinnedPt.id, input: "Check the manifest." },
    });
    expect(turnV2Res.statusCode).toBe(200);
    expect(
      calls.at(-1)?.messages?.some((m) => m.content.includes("NOIR_V2_SYS")),
    ).toBe(true);

    const portraitV2Res = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pinnedPt.id}/characters/char_det_1/portrait/prompt`,
      payload: {},
    });
    expect(portraitV2Res.statusCode).toBe(200);
    expect((portraitV2Res.json() as { prompt: string }).prompt).toContain(
      "NOIR_STYLE_V2",
    );

    // 8. Delete pinnedConn & remove noir preset -> graceful cascade to altActiveConn + WORKING_*_V2
    manager.deleteConnection(pinnedConn.id);
    writePresets(settingsDir, [defaultPreset]);

    const cascadeUsageRes = await app.inject({
      method: "GET",
      url: `/api/playthroughs/${pinnedPt.id}/context-usage`,
    });
    expect(cascadeUsageRes.statusCode).toBe(200);
    expect(
      (cascadeUsageRes.json() as { contextWindow: number }).contextWindow,
    ).toBe(131072);

    const cascadeTurnRes = await app.inject({
      method: "POST",
      url: "/api/turn",
      payload: { playthroughId: pinnedPt.id, input: "Walk into the fog." },
    });
    expect(cascadeTurnRes.statusCode).toBe(200);
    expect(calls.at(-1)?.model).toBe("alt-active-m");
    expect(
      calls
        .at(-1)
        ?.messages?.some((m) => m.content.includes("WORKING_SCRATCH_V2")),
    ).toBe(true);

    const cascadePortraitRes = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pinnedPt.id}/characters/char_det_1/portrait/prompt`,
      payload: {},
    });
    expect(cascadePortraitRes.statusCode).toBe(200);
    expect(calls.at(-1)?.model).toBe("alt-active-m");
    expect((cascadePortraitRes.json() as { prompt: string }).prompt).toContain(
      "WORKING_IMG_V2",
    );
  });

  it("playthroughArchiveExportImport_RoundTripsForeignPinsAcrossInstances_AndSupportsAtomicRecovery", async () => {
    // Server 1 setup
    const root1 = makeDir("bl-10b-arch-1-");
    const dataDir1 = join(root1, "playthroughs");
    const settingsDir1 = join(root1, "settings");
    const imagesDir1 = join(root1, "images");

    const { fetchImpl: fetch1 } = makeFetchRecorder();
    const manager1 = new ProviderManager(settingsDir1, process.env, fetch1);
    const s1ActiveConn = manager1.createConnection({
      label: "S1 Active",
      kind: "text",
      baseUrl: "http://127.0.0.1:4601/v1",
      model: "s1-active",
      contextWindow: 32768,
    });
    const pinnedConn = manager1.createConnection({
      label: "S1 Pinned",
      kind: "text",
      baseUrl: "http://127.0.0.1:4602/v1",
      model: "s1-pinned",
      contextWindow: 16000,
    });
    manager1.setActiveConnection(s1ActiveConn.id);

    writePresets(settingsDir1, [
      makePreset("default", "Default"),
      makePreset("noir", "Noir", { systemPrompt: "NOIR_EXPORT_SYS" }),
    ]);

    const app1 = Fastify();
    apps.push(app1);
    await app1.register(playthroughRoutes, {
      dataDir: dataDir1,
      settingsDir: settingsDir1,
      imagesDir: imagesDir1,
      manager: manager1,
    });
    await app1.register(turnRoutes, {
      dataDir: dataDir1,
      settingsDir: settingsDir1,
      imagesDir: imagesDir1,
      manager: manager1,
    });

    const rootCreateRes = await app1.inject({
      method: "POST",
      url: "/api/playthroughs",
      payload: {
        name: "Exported Noir Story",
        textProviderId: pinnedConn.id,
        presetId: "noir",
      },
    });
    expect(rootCreateRes.statusCode).toBe(201);
    const rootPt = rootCreateRes.json() as Playthrough;

    const turn1Res = await app1.inject({
      method: "POST",
      url: "/api/turn",
      payload: { playthroughId: rootPt.id, input: "Open the case file." },
    });
    expect(turn1Res.statusCode).toBe(200);
    const turn1State = (turn1Res.json() as { state: Playthrough }).state;
    const msgA1 = turn1State.messages.find((m) => m.role === "assistant")!;

    const branchRes = await app1.inject({
      method: "POST",
      url: `/api/playthroughs/${rootPt.id}/branch`,
      payload: { messageId: msgA1.id, name: "Unpinned Preset Branch" },
    });
    expect(branchRes.statusCode).toBe(201);
    const branchPt = branchRes.json() as Playthrough;

    const unpinBranchPresetRes = await app1.inject({
      method: "PUT",
      url: `/api/playthroughs/${branchPt.id}/context`,
      payload: { presetId: null },
    });
    expect(unpinBranchPresetRes.statusCode).toBe(200);
    expect((unpinBranchPresetRes.json() as Playthrough).textProviderId).toBe(
      pinnedConn.id,
    );
    expect((unpinBranchPresetRes.json() as Playthrough).presetId).toBeNull();

    // 2. Export full timeline tree
    const exported = exportPlaythroughArchive(rootPt.id, {
      dataDir: dataDir1,
      imagesDir: imagesDir1,
      includeTimelines: true,
    });
    expect(exported).not.toBeNull();
    expect(exported!.playthroughCount).toBe(2);

    // 3. Isolated Server 2 (only targetActiveConn & default preset)
    const root2 = makeDir("bl-10b-arch-2-");
    const dataDir2 = join(root2, "playthroughs");
    const settingsDir2 = join(root2, "settings");
    const imagesDir2 = join(root2, "images");

    const { fetchImpl: fetch2, calls: calls2 } = makeFetchRecorder();
    const manager2 = new ProviderManager(settingsDir2, process.env, fetch2);
    const targetActiveConn = manager2.createConnection({
      label: "Target Active",
      kind: "text",
      baseUrl: "http://127.0.0.1:4701/v1",
      model: "target-active",
      contextWindow: 48000,
      maxTokens: 1200,
    });
    manager2.setActiveConnection(targetActiveConn.id);

    writePresets(settingsDir2, [makePreset("default", "Default")]);
    saveAppSettings(settingsDir2, {
      activePresetId: "default",
      promptConfig: makeWorkingPromptConfig("TARGET_WORKING_PROMPT"),
    });

    const app2 = Fastify();
    apps.push(app2);
    await app2.register(playthroughRoutes, {
      dataDir: dataDir2,
      settingsDir: settingsDir2,
      imagesDir: imagesDir2,
      manager: manager2,
    });
    await app2.register(turnRoutes, {
      dataDir: dataDir2,
      settingsDir: settingsDir2,
      imagesDir: imagesDir2,
      manager: manager2,
    });

    // 4. Import ZIP into Server 2
    const imported = importPlaythroughArchive(exported!.zip, {
      dataDir: dataDir2,
      imagesDir: imagesDir2,
    });
    expect(imported.importedCount).toBe(2);
    const importedRoot = imported.playthrough;

    const timelinesRes = await app2.inject({
      method: "GET",
      url: `/api/playthroughs/${importedRoot.id}/timelines`,
    });
    expect(timelinesRes.statusCode).toBe(200);
    const { timelines } = timelinesRes.json() as { timelines: Playthrough[] };
    expect(timelines).toHaveLength(2);
    const importedBranch = timelines.find((t) => t.id !== importedRoot.id)!;
    expect(importedBranch).toBeDefined();

    // 5. Verify fresh IDs, preserved foreign pins, graceful fallback, and atomic recovery
    expect(importedRoot.id).not.toBe(rootPt.id);
    expect(importedRoot.id.startsWith("play_")).toBe(true);
    expect(importedRoot.branchId).not.toBe(rootPt.branchId);
    expect(importedRoot.branchId.startsWith("branch_")).toBe(true);
    expect(importedRoot.textProviderId).toBe(pinnedConn.id);
    expect(importedRoot.presetId).toBe("noir");

    expect(importedBranch.id).not.toBe(branchPt.id);
    expect(importedBranch.id.startsWith("play_")).toBe(true);
    expect(importedBranch.branchId).not.toBe(branchPt.branchId);
    expect(importedBranch.branchId.startsWith("branch_")).toBe(true);
    expect(importedBranch.textProviderId).toBe(pinnedConn.id);
    expect(importedBranch.presetId).toBeNull();

    const usage2Res = await app2.inject({
      method: "GET",
      url: `/api/playthroughs/${importedRoot.id}/context-usage`,
    });
    expect(usage2Res.statusCode).toBe(200);
    expect((usage2Res.json() as { contextWindow: number }).contextWindow).toBe(
      48000,
    );

    const turn2Res = await app2.inject({
      method: "POST",
      url: "/api/turn",
      payload: { playthroughId: importedRoot.id, input: "Continue on server 2." },
    });
    expect(turn2Res.statusCode).toBe(200);
    expect(calls2.at(-1)?.model).toBe("target-active");
    expect(
      calls2
        .at(-1)
        ?.messages?.some((m) => m.content.includes("TARGET_WORKING_PROMPT")),
    ).toBe(true);

    const notePutRes = await app2.inject({
      method: "PUT",
      url: `/api/playthroughs/${importedRoot.id}/context`,
      payload: {
        authorNote: { content: "Mid-story steer", depth: 2, enabled: true },
      },
    });
    expect(notePutRes.statusCode).toBe(200);
    const afterNote = notePutRes.json() as Playthrough;
    expect(afterNote.authorNote?.content).toBe("Mid-story steer");
    expect(afterNote.textProviderId).toBe(pinnedConn.id);
    expect(afterNote.presetId).toBe("noir");

    const mixedRecoveryRes = await app2.inject({
      method: "PUT",
      url: `/api/playthroughs/${importedRoot.id}/context`,
      payload: {
        textProviderId: targetActiveConn.id,
        presetId: "missing-preset",
      },
    });
    expect(mixedRecoveryRes.statusCode).toBe(400);
    const diskAfterFailedRecovery = getPlaythroughRecord(
      dataDir2,
      importedRoot.id,
    )!;
    expect(diskAfterFailedRecovery.textProviderId).toBe(pinnedConn.id);
    expect(diskAfterFailedRecovery.presetId).toBe("noir");

    const unpinAllRes = await app2.inject({
      method: "PUT",
      url: `/api/playthroughs/${importedRoot.id}/context`,
      payload: { textProviderId: null, presetId: null },
    });
    expect(unpinAllRes.statusCode).toBe(200);
    const afterUnpinAll = unpinAllRes.json() as Playthrough;
    expect(afterUnpinAll.textProviderId).toBeNull();
    expect(afterUnpinAll.presetId).toBeNull();

    const reExported = exportPlaythroughArchive(importedRoot.id, {
      dataDir: dataDir2,
      imagesDir: imagesDir2,
      includeTimelines: true,
    });
    expect(reExported).not.toBeNull();

    const reImported = importPlaythroughArchive(reExported!.zip, {
      dataDir: dataDir2,
      imagesDir: imagesDir2,
    });
    expect(reImported.playthrough.id).not.toBe(importedRoot.id);
    expect(reImported.playthrough.textProviderId).toBeNull();
    expect(reImported.playthrough.presetId).toBeNull();
  });
});
