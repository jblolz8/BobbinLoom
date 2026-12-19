import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createInitialPlaythrough,
  takeTurnSnapshot,
} from "../src/engine/engine";
import {
  ImageGenerationSettingsSchema,
  PlaythroughSchema,
  TurnSnapshotSchema,
  type CharacterFormat,
  type Playthrough,
  type PromptConfig,
  type PromptPreset,
} from "../src/schemas";
import { saveAppSettings } from "../src/server/appSettingsStore";
import { resolvePlaythroughPromptConfig } from "../src/server/promptConfigStore";
import { ProviderManager } from "../src/server/providerManager";
import { imageRoutes } from "../src/server/routes/images";
import { playthroughRoutes } from "../src/server/routes/playthroughs";
import { turnRoutes } from "../src/server/routes/turns";
import {
  branchPlaythroughRecord,
  createPlaythroughRecord,
  getPlaythroughRecord,
  updatePlaythroughRecord,
} from "../src/server/store";
import { mergeConcurrentPlaythroughEdits } from "../src/server/turnActions";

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
  responder?: (call: CapturedCall) => { content: string } | string,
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
    const replySpec = responder?.(call);
    const content =
      typeof replySpec === "string"
        ? replySpec
        : replySpec?.content ??
          JSON.stringify({
            narrative: `Reply from ${call.model ?? "unknown"}`,
            statePatch: {},
            choices: ["Continue"],
          });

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

describe("Phase 10B — Schema, TurnSnapshot exclusion, Branching & Concurrent Merge", () => {
  it("PlaythroughSchema accepts legacy records, explicit IDs, and nulls while TurnSnapshotSchema excludes both fields", () => {
    const base = createInitialPlaythrough("Schema Compat Story");
    const legacyParsed = PlaythroughSchema.parse(base);
    expect(legacyParsed.textProviderId).toBeUndefined();
    expect(legacyParsed.presetId).toBeUndefined();

    const pinnedParsed = PlaythroughSchema.parse({
      ...base,
      textProviderId: "conn_pinned",
      presetId: "preset_noir",
    });
    expect(pinnedParsed.textProviderId).toBe("conn_pinned");
    expect(pinnedParsed.presetId).toBe("preset_noir");

    const nulledParsed = PlaythroughSchema.parse({
      ...base,
      textProviderId: null,
      presetId: null,
    });
    expect(nulledParsed.textProviderId).toBeNull();
    expect(nulledParsed.presetId).toBeNull();

    // Must NOT be in TurnSnapshotSchema
    expect("textProviderId" in TurnSnapshotSchema.shape).toBe(false);
    expect("presetId" in TurnSnapshotSchema.shape).toBe(false);
    const snap = takeTurnSnapshot(pinnedParsed) as Record<string, unknown>;
    expect("textProviderId" in snap).toBe(false);
    expect("presetId" in snap).toBe(false);
  });

  it("branchPlaythroughRecord preserves textProviderId & presetId and mergeConcurrentPlaythroughEdits merges mid-turn changes", () => {
    const dataDir = makeDir("bl-10b-branch-");
    const pt = createPlaythroughRecord(dataDir, "Parent Story");
    pt.textProviderId = "conn_pinned";
    pt.presetId = "preset_noir";
    pt.messages.push(
      {
        id: "msg_u1",
        role: "user",
        content: "Knock on the door",
        createdAt: new Date().toISOString(),
        turn: 1,
      },
      {
        id: "msg_a1",
        role: "assistant",
        content: "The door creaks open.",
        createdAt: new Date().toISOString(),
        turn: 1,
      },
    );
    pt.snapshots = { msg_a1: takeTurnSnapshot(pt) };
    updatePlaythroughRecord(dataDir, pt);

    const branched = branchPlaythroughRecord(dataDir, pt.id, "msg_a1");
    expect(branched).not.toBeNull();
    expect(branched!.textProviderId).toBe("conn_pinned");
    expect(branched!.presetId).toBe("preset_noir");

    // Concurrent merge: user changed pins on disk while a turn was in flight
    const baseline = structuredClone(pt);
    const nextState = structuredClone(pt);
    const onDisk = structuredClone(pt);
    onDisk.textProviderId = "conn_new";
    onDisk.presetId = null;

    mergeConcurrentPlaythroughEdits(onDisk, nextState, baseline);
    expect(nextState.textProviderId).toBe("conn_new");
    expect(nextState.presetId).toBeNull();
  });
});

describe("Phase 10B — resolvePlaythroughPromptConfig & ProviderManager precedence (ADR-0003)", () => {
  it("resolvePlaythroughPromptConfig honors Working Config when unpinned, saved preset when pinned, and graceful fallback when deleted", () => {
    const settingsDir = makeDir("bl-10b-prompt-");
    const defaultPreset = makePreset("default", "Default", {
      systemPrompt: "SAVED_DEFAULT_SYS",
      prefill: "SAVED_DEFAULT_PREFILL",
    });
    const noirPreset = makePreset("noir", "Noir", {
      systemPrompt: "SAVED_NOIR_SYS",
      prefill: "SAVED_NOIR_PREFILL",
    });
    writeFileSync(
      join(settingsDir, "prompt-presets.json"),
      JSON.stringify([defaultPreset, noirPreset], null, 2),
    );
    const workingConfig: PromptConfig = {
      modules: {
        turn: [
          {
            id: "mod_working",
            name: "Working Scratchpad",
            description: "Unsaved edit",
            order: 1,
            role: "system",
            content: "LIVE_WORKING_SCRATCHPAD",
            enabled: true,
          },
        ],
      },
      assistantPrefill: "LIVE_WORKING_PREFILL",
    };
    saveAppSettings(settingsDir, {
      activePresetId: "default",
      promptConfig: workingConfig,
    });

    // Unpinned (null / undefined / whitespace) -> Working Prompt Config
    const unpinned = resolvePlaythroughPromptConfig(settingsDir, null);
    expect(unpinned.pinned).toBe(false);
    expect(unpinned.missingPin).toBe(false);
    expect(unpinned.promptConfig.modules.turn[0]?.content).toBe(
      "LIVE_WORKING_SCRATCHPAD",
    );

    const blankPin = resolvePlaythroughPromptConfig(settingsDir, "   ");
    expect(blankPin.pinned).toBe(false);
    expect(blankPin.missingPin).toBe(false);

    // Pinned -> saved preset, ignoring unsaved Working Prompt Config edits
    const pinned = resolvePlaythroughPromptConfig(settingsDir, "noir");
    expect(pinned.pinned).toBe(true);
    expect(pinned.missingPin).toBe(false);
    expect(pinned.id).toBe("noir");
    expect(pinned.promptConfig.modules.turn[0]?.content).toBe("SAVED_NOIR_SYS");
    expect(pinned.promptConfig.assistantPrefill).toBe("SAVED_NOIR_PREFILL");

    // Deleted/unknown pin -> graceful fallback to Working Prompt Config with missingPin: true
    const missing = resolvePlaythroughPromptConfig(settingsDir, "deleted_preset");
    expect(missing.pinned).toBe(false);
    expect(missing.missingPin).toBe(true);
    expect(missing.promptConfig.modules.turn[0]?.content).toBe(
      "LIVE_WORKING_SCRATCHPAD",
    );
  });

  it("ProviderManager honors playthrough.textProviderId > active for turns and taskProviders[task] > playthrough.textProviderId > active for auxiliary tasks", () => {
    const dir = makeDir("bl-10b-pm-");
    const manager = new ProviderManager(dir);
    const activeConn = manager.createConnection({
      label: "Global Active",
      kind: "text",
      baseUrl: "http://127.0.0.1:1001/v1",
      model: "global-active-model",
      contextWindow: 65536,
      maxTokens: 1600,
    });
    const pinnedConn = manager.createConnection({
      label: "Story Pinned",
      kind: "text",
      baseUrl: "http://127.0.0.1:1002/v1",
      model: "story-pinned-model",
      contextWindow: 16384,
      maxTokens: 900,
    });
    const taskConn = manager.createConnection({
      label: "Chapter Specialist",
      kind: "text",
      baseUrl: "http://127.0.0.1:1003/v1",
      model: "chapter-task-model",
      contextWindow: 32768,
      maxTokens: 2048,
    });
    const imgConn = manager.createConnection({
      label: "Image Endpoint",
      kind: "image",
      baseUrl: "http://127.0.0.1:1004/v1",
      model: "img-model",
    });
    manager.setActiveConnection(activeConn.id);

    // 1) Story turn helpers
    expect(manager.resolvePlaythroughTextProviderId(null)).toBeUndefined();
    expect(manager.resolvePlaythroughTextProviderId(pinnedConn.id)).toBe(
      pinnedConn.id,
    );
    expect(manager.resolvePlaythroughTextProviderId("deleted-id")).toBeUndefined();
    expect(manager.resolvePlaythroughTextProviderId(imgConn.id)).toBeUndefined();

    expect(manager.getPlaythroughContextWindow(pinnedConn.id)).toBe(16384);
    expect(manager.getPlaythroughContextWindow("deleted-id")).toBe(65536);
    expect(manager.getPlaythroughMaxTokens(pinnedConn.id)).toBe(900);
    expect(manager.getPlaythroughMaxTokens(null)).toBe(1600);
    expect(manager.getPlaythroughProviderConfig(pinnedConn.id)?.model).toBe(
      "story-pinned-model",
    );
    expect(manager.getPlaythroughProviderConfig("deleted-id")?.model).toBe(
      "global-active-model",
    );

    // 2) Auxiliary tasks: when taskProviders.chapter is unset -> falls back to playthrough.textProviderId
    expect(
      manager.resolvePlaythroughTaskProviderId("chapter", pinnedConn.id),
    ).toBe(pinnedConn.id);
    expect(
      manager.resolvePlaythroughTaskProviderConfig("chapter", pinnedConn.id)?.model,
    ).toBe("story-pinned-model");

    // 3) When taskProviders.chapter IS set -> explicit global task override wins over playthrough.textProviderId
    manager.setTaskProviderOverrides({ chapter: taskConn.id });
    expect(
      manager.resolvePlaythroughTaskProviderId("chapter", pinnedConn.id),
    ).toBe(taskConn.id);
    expect(
      manager.resolvePlaythroughTaskProviderConfig("chapter", pinnedConn.id)?.model,
    ).toBe("chapter-task-model");

    // 4) Deleting the task override connection causes chapter task to fall back to playthrough.textProviderId
    manager.deleteConnection(taskConn.id);
    expect(
      manager.resolvePlaythroughTaskProviderId("chapter", pinnedConn.id),
    ).toBe(pinnedConn.id);

    // 5) Deleting the playthrough pinned connection falls back cleanly to global active
    manager.deleteConnection(pinnedConn.id);
    expect(
      manager.resolvePlaythroughTaskProviderId("chapter", pinnedConn.id),
    ).toBeUndefined();
    expect(manager.getPlaythroughContextWindow(pinnedConn.id)).toBe(65536);

    // 6) Existing resolveTaskProvider contract stays untouched
    expect(manager.resolveTaskProviderId("generation", activeConn.id)).toBe(
      activeConn.id,
    );
  });
});

describe("Phase 10B — Full Fastify Route Integration (context, turns, retry, swipe, impersonate, chapters, tags, images)", () => {
  async function createFullHarness(
    responder?: (call: CapturedCall) => { content: string } | string,
  ) {
    const root = makeDir("bl-10b-routes-");
    const dataDir = join(root, "playthroughs");
    const settingsDir = join(root, "settings");
    const imagesDir = join(root, "images");
    const { fetchImpl, calls } = makeFetchRecorder(responder);
    const manager = new ProviderManager(settingsDir, process.env, fetchImpl);

    const globalConn = manager.createConnection({
      label: "Global Model",
      kind: "text",
      baseUrl: "http://127.0.0.1:4101/v1",
      model: "global-text-v1",
      contextWindow: 65536,
      maxTokens: 1200,
    });
    const pinnedConn = manager.createConnection({
      label: "Pinned Story Model",
      kind: "text",
      baseUrl: "http://127.0.0.1:4102/v1",
      model: "pinned-text-v2",
      contextWindow: 12000,
      maxTokens: 800,
    });
    const taskConn = manager.createConnection({
      label: "Task Specialist Model",
      kind: "text",
      baseUrl: "http://127.0.0.1:4103/v1",
      model: "task-specialist-v3",
      contextWindow: 32768,
      maxTokens: 1000,
    });
    const imageConn = manager.createConnection({
      label: "Image Renderer",
      kind: "image",
      baseUrl: "http://127.0.0.1:4104/v1",
      model: "sdxl-v1",
    });
    manager.setActiveConnection(globalConn.id);
    manager.setActiveConnection(imageConn.id);

    const defaultPreset = makePreset("default", "Default", {
      systemPrompt: "GLOBAL_DEFAULT_SYSTEM",
      positivePrefix: "GLOBAL_STYLE",
    });
    const noirPreset = makePreset("noir", "Noir Story", {
      systemPrompt: "NOIR_PINNED_SYSTEM ".repeat(60),
      sectionName: "NoirDossier",
      positivePrefix: "NOIR_CINEMATIC_STYLE",
    });
    writeFileSync(
      join(settingsDir, "prompt-presets.json"),
      JSON.stringify([defaultPreset, noirPreset], null, 2),
    );
    saveAppSettings(settingsDir, {
      activePresetId: "default",
      promptConfig: {
        modules: {
          turn: [
            {
              id: "mod_working",
              name: "Working Scratchpad",
              description: "Working",
              order: 1,
              role: "system",
              content: "UNSAVED_WORKING_SCRATCHPAD_PROMPT",
              enabled: true,
            },
          ],
        },
        imageGeneration: ImageGenerationSettingsSchema.parse({
          positivePrefix: "WORKING_IMAGE_STYLE",
        }),
      },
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

    return {
      app,
      dataDir,
      settingsDir,
      manager,
      calls,
      globalConn,
      pinnedConn,
      taskConn,
      imageConn,
      noirPreset,
    };
  }

  it("PUT /api/playthroughs/:id/context validates IDs, normalizes blank strings to null, preserves headSwipeState, and allows unpinning deleted IDs", async () => {
    const h = await createFullHarness();
    const createRes = await h.app.inject({
      method: "POST",
      url: "/api/playthroughs",
      payload: {
        name: "Context Override Story",
        textProviderId: h.pinnedConn.id,
        presetId: "noir",
      },
    });
    expect(createRes.statusCode).toBe(201);
    const pt = createRes.json() as Playthrough;
    expect(pt.textProviderId).toBe(h.pinnedConn.id);
    expect(pt.presetId).toBe("noir");

    // Reject unknown textProviderId, image-kind textProviderId, and unknown presetId
    const badText = await h.app.inject({
      method: "PUT",
      url: `/api/playthroughs/${pt.id}/context`,
      payload: { textProviderId: "missing-conn" },
    });
    expect(badText.statusCode).toBe(400);

    const imgAsText = await h.app.inject({
      method: "PUT",
      url: `/api/playthroughs/${pt.id}/context`,
      payload: { textProviderId: h.imageConn.id },
    });
    expect(imgAsText.statusCode).toBe(400);

    const badPreset = await h.app.inject({
      method: "PUT",
      url: `/api/playthroughs/${pt.id}/context`,
      payload: { presetId: "missing-preset" },
    });
    expect(badPreset.statusCode).toBe(400);

    // Seed a headSwipeState and verify updating pins does NOT collapse it
    const diskPt = getPlaythroughRecord(h.dataDir, pt.id)!;
    const swipeMsg = {
      id: "msg_head_1",
      role: "assistant" as const,
      content: "Candidate 0",
      createdAt: new Date().toISOString(),
      turn: 1,
    };
    diskPt.messages.push(swipeMsg);
    diskPt.headSwipeState = {
      messageId: swipeMsg.id,
      activeIndex: 0,
      candidates: [
        { message: swipeMsg, turn: 1 },
        { message: { ...swipeMsg, content: "Candidate 1" }, turn: 1 },
      ],
    };
    updatePlaythroughRecord(h.dataDir, diskPt);

    // Empty / whitespace normalizes to null (unpinned) and preserves headSwipeState
    const clearRes = await h.app.inject({
      method: "PUT",
      url: `/api/playthroughs/${pt.id}/context`,
      payload: { textProviderId: "   ", presetId: "" },
    });
    expect(clearRes.statusCode).toBe(200);
    const cleared = clearRes.json() as Playthrough;
    expect(cleared.textProviderId).toBeNull();
    expect(cleared.presetId).toBeNull();
    expect(cleared.headSwipeState?.candidates).toHaveLength(2);

    // Pin again, then delete provider & preset on disk; unpinning via null MUST still succeed
    const rePin = await h.app.inject({
      method: "PUT",
      url: `/api/playthroughs/${pt.id}/context`,
      payload: { textProviderId: h.pinnedConn.id, presetId: "noir" },
    });
    expect(rePin.statusCode).toBe(200);

    h.manager.deleteConnection(h.pinnedConn.id);
    writeFileSync(
      join(h.settingsDir, "prompt-presets.json"),
      JSON.stringify([makePreset("default", "Default")], null, 2),
    );

    const unpinDeleted = await h.app.inject({
      method: "PUT",
      url: `/api/playthroughs/${pt.id}/context`,
      payload: { textProviderId: null, presetId: null },
    });
    expect(unpinDeleted.statusCode).toBe(200);
    expect((unpinDeleted.json() as Playthrough).textProviderId).toBeNull();
    expect((unpinDeleted.json() as Playthrough).presetId).toBeNull();
  });

  it("routes /api/turn, /api/turn/stream, /retry, /retry/stream, /context-usage, and /impersonate to pinned overrides without rewinding pins on retry/swipe/truncate/revert", async () => {
    const h = await createFullHarness((call) => {
      if (call.messages?.some((m) => m.content.includes("Impersonate") || m.content.includes("player"))) {
        // Impersonate returns plain prose
        const isImpersonate = call.messages?.some((m) =>
          m.content.toLowerCase().includes("write the next player"),
        );
        if (isImpersonate) {
          return { content: "I step quietly into the alley." };
        }
      }
      return {
        content: JSON.stringify({
          narrative: `Narrated by ${call.model}`,
          statePatch: {},
          choices: ["Press on"],
        }),
      };
    });

    // Set global generation task override to verify impersonate STILL follows playthrough.textProviderId
    h.manager.setTaskProviderOverrides({ generation: h.taskConn.id });

    const pt = createPlaythroughRecord(h.dataDir, "Turn Routing Story");

    // Unpinned context-usage uses global contextWindow (65536) and Working Config
    const unpinnedUsageRes = await h.app.inject({
      method: "GET",
      url: `/api/playthroughs/${pt.id}/context-usage`,
    });
    expect(unpinnedUsageRes.statusCode).toBe(200);
    const unpinnedUsage = unpinnedUsageRes.json() as {
      contextWindow: number;
      breakdown: { modules: number };
    };
    expect(unpinnedUsage.contextWindow).toBe(65536);

    // Pin provider + preset mid-story
    const pinRes = await h.app.inject({
      method: "PUT",
      url: `/api/playthroughs/${pt.id}/context`,
      payload: { textProviderId: h.pinnedConn.id, presetId: "noir" },
    });
    expect(pinRes.statusCode).toBe(200);

    // Pinned context-usage reflects pinned contextWindow (12000) & larger noir system module tokens
    const pinnedUsageRes = await h.app.inject({
      method: "GET",
      url: `/api/playthroughs/${pt.id}/context-usage`,
    });
    expect(pinnedUsageRes.statusCode).toBe(200);
    const pinnedUsage = pinnedUsageRes.json() as {
      contextWindow: number;
      breakdown: { modules: number };
    };
    expect(pinnedUsage.contextWindow).toBe(12000);
    expect(pinnedUsage.breakdown.modules).toBeGreaterThan(
      unpinnedUsage.breakdown.modules,
    );

    // 1) POST /api/turn uses pinnedConn & noir preset (NOT Working Scratchpad)
    const turnRes = await h.app.inject({
      method: "POST",
      url: "/api/turn",
      payload: { playthroughId: pt.id, input: "Open the shutter." },
    });
    expect(turnRes.statusCode).toBe(200);
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0].model).toBe("pinned-text-v2");
    expect(
      h.calls[0].messages?.some((m) => m.content.includes("NOIR_PINNED_SYSTEM")),
    ).toBe(true);
    expect(
      h.calls[0].messages?.some((m) =>
        m.content.includes("UNSAVED_WORKING_SCRATCHPAD_PROMPT"),
      ),
    ).toBe(false);
    const afterTurn1 = (turnRes.json() as { state: Playthrough }).state;
    const headMsg = afterTurn1.messages[afterTurn1.messages.length - 1]!;

    // 2) POST /api/playthroughs/:id/impersonate uses pinnedConn (ignoring taskProviders.generation!)
    const impRes = await h.app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/impersonate`,
      payload: { guidance: "Be cautious" },
    });
    expect(impRes.statusCode).toBe(200);
    expect(h.calls.at(-1)?.model).toBe("pinned-text-v2");

    // 3) POST /api/turn/stream uses pinnedConn & noir preset
    const streamRes = await h.app.inject({
      method: "POST",
      url: "/api/turn/stream",
      payload: { playthroughId: pt.id, input: "Walk down the rain-slick stairs." },
    });
    expect(streamRes.statusCode).toBe(200);
    expect(h.calls.at(-1)?.model).toBe("pinned-text-v2");
    expect(
      h.calls
        .at(-1)
        ?.messages?.some((m) => m.content.includes("NOIR_PINNED_SYSTEM")),
    ).toBe(true);

    // 4) Change pins AFTER turn 1, then retry (swipe & replace) and switch swipes — pins MUST NOT rewind!
    const afterStreamPt = getPlaythroughRecord(h.dataDir, pt.id)!;
    const headMsg2 = afterStreamPt.messages[afterStreamPt.messages.length - 1]!;

    const retrySwipeRes = await h.app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/retry`,
      payload: { messageId: headMsg2.id, mode: "swipe" },
    });
    expect(retrySwipeRes.statusCode).toBe(200);
    expect(h.calls.at(-1)?.model).toBe("pinned-text-v2");
    const afterSwipeRetry = (retrySwipeRes.json() as { state: Playthrough }).state;
    expect(afterSwipeRetry.textProviderId).toBe(h.pinnedConn.id);
    expect(afterSwipeRetry.presetId).toBe("noir");

    // Switch back to swipe 0 — pins remain intact
    const swipeBackRes = await h.app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/swipe`,
      payload: { messageId: headMsg2.id, index: 0 },
    });
    expect(swipeBackRes.statusCode).toBe(200);
    const afterSwipeSelect = (swipeBackRes.json() as { state: Playthrough }).state;
    expect(afterSwipeSelect.textProviderId).toBe(h.pinnedConn.id);
    expect(afterSwipeSelect.presetId).toBe("noir");

    // Retry stream also routes to pinnedConn & noir
    const retryStreamRes = await h.app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/retry/stream`,
      payload: { messageId: headMsg2.id, mode: "replace" },
    });
    expect(retryStreamRes.statusCode).toBe(200);
    expect(h.calls.at(-1)?.model).toBe("pinned-text-v2");
    expect(
      h.calls
        .at(-1)
        ?.messages?.some((m) => m.content.includes("NOIR_PINNED_SYSTEM")),
    ).toBe(true);
    expect(getPlaythroughRecord(h.dataDir, pt.id)?.textProviderId).toBe(
      h.pinnedConn.id,
    );

    // Truncate back to headMsg — pins MUST NOT rewind
    const truncRes = await h.app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/truncate`,
      payload: { messageId: headMsg.id },
    });
    expect(truncRes.statusCode).toBe(200);
    const afterTrunc = truncRes.json() as Playthrough;
    expect(afterTrunc.textProviderId).toBe(h.pinnedConn.id);
    expect(afterTrunc.presetId).toBe("noir");

    // 5) Graceful fallback when pinned provider & preset are deleted mid-story
    h.manager.deleteConnection(h.pinnedConn.id);
    writeFileSync(
      join(h.settingsDir, "prompt-presets.json"),
      JSON.stringify([makePreset("default", "Default")], null, 2),
    );

    const fallbackUsageRes = await h.app.inject({
      method: "GET",
      url: `/api/playthroughs/${pt.id}/context-usage`,
    });
    expect(fallbackUsageRes.statusCode).toBe(200);
    expect(
      (fallbackUsageRes.json() as { contextWindow: number }).contextWindow,
    ).toBe(65536);

    const fallbackTurnRes = await h.app.inject({
      method: "POST",
      url: "/api/turn",
      payload: { playthroughId: pt.id, input: "Continue after pin deletion." },
    });
    expect(fallbackTurnRes.statusCode).toBe(200);
    expect(h.calls.at(-1)?.model).toBe("global-text-v1");
    expect(
      h.calls
        .at(-1)
        ?.messages?.some((m) =>
          m.content.includes("UNSAVED_WORKING_SCRATCHPAD_PROMPT"),
        ),
    ).toBe(true);
  });

  it("routes auxiliary story tasks (close-chapter, resummarize, suggest-tags, flesh-out/draft) via taskProviders[task] > playthrough.textProviderId > active and image/prompt via pinned preset", async () => {
    const h = await createFullHarness((call) => {
      const joined = (call.messages ?? []).map((m) => m.content).join("\n");
      if (joined.includes("shortDescription") || joined.includes("fullSummary")) {
        return {
          content: JSON.stringify({
            name: "Rainy Investigation",
            shortDescription: "Clues gathered in the fog.",
            fullSummary: "The detective uncovered a key lead in the alley.",
          }),
        };
      }
      if (joined.includes("VNDB-style tagger")) {
        return { content: JSON.stringify({ tags: ["theme:mystery", "setting:urban"] }) };
      }
      if (joined.includes("NoirDossier") || joined.includes("character sheet")) {
        return {
          content: JSON.stringify({
            content: "[NoirDossier]\nSharp-eyed informant.",
          }),
        };
      }
      if (joined.includes("positive") && joined.includes("negative")) {
        return {
          content: JSON.stringify({
            positive: "rainy alley, fedora, neon reflections",
            negative: "blurry",
          }),
        };
      }
      return {
        content: JSON.stringify({
          narrative: "Chapter opens in the smoky office.",
          statePatch: {},
        }),
      };
    });

    const pt = createPlaythroughRecord(h.dataDir, "Aux Task Story");
    pt.textProviderId = h.pinnedConn.id;
    pt.presetId = "noir";
    pt.characters.push({
      id: "char_simple_1",
      playthroughId: pt.id,
      branchId: pt.branchId,
      name: "Vex",
      storyRole: "Informant",
      description: "Knows every back alley.",
      mood: "guarded",
      towardPlayer: "neutral",
      memorySummary: "",
      conditions: [],
      flags: [],
      clothing: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    pt.activeCharacters.push("char_simple_1");
    // Add enough messages to close a chapter (MIN_CHAPTER_MESSAGES = 6)
    for (let i = 1; i <= 6; i++) {
      pt.messages.push({
        id: `msg_${i}`,
        role: i % 2 === 1 ? "user" : "assistant",
        content: `Turn message ${i} in the rainy alley.`,
        createdAt: new Date().toISOString(),
        turn: Math.ceil(i / 2),
      });
    }
    pt.turn = 3;
    updatePlaythroughRecord(h.dataDir, pt);

    // 1) Task overrides unset ("Follow Active") -> all auxiliary story tasks use playthrough.textProviderId!
    const tagRes1 = await h.app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/suggest-tags`,
      payload: {},
    });
    expect(tagRes1.statusCode).toBe(200);
    expect(h.calls.at(-1)?.model).toBe("pinned-text-v2");

    const draftRes1 = await h.app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/characters/char_simple_1/flesh-out/draft`,
      payload: {},
    });
    expect(draftRes1.statusCode).toBe(200);
    expect(h.calls.at(-1)?.model).toBe("pinned-text-v2");
    expect(
      h.calls.at(-1)?.messages?.some((m) => m.content.includes("NoirDossier")),
    ).toBe(true);

    const closeRes = await h.app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/close-chapter`,
      payload: { openingMode: "continuation" },
    });
    expect(closeRes.statusCode).toBe(200);
    // Both summarizeChapter and the opening turn used pinned-text-v2 & noir preset
    const lastTwo = h.calls.slice(-2);
    expect(lastTwo.every((c) => c.model === "pinned-text-v2")).toBe(true);
    expect(
      lastTwo[1]?.messages?.some((m) => m.content.includes("NOIR_PINNED_SYSTEM")),
    ).toBe(true);

    const closedPt = (closeRes.json() as { state: Playthrough }).state;
    const chapterId = closedPt.chapters[0]!.id;

    // 2) Now set explicit global task overrides -> explicit task overrides WIN over playthrough.textProviderId!
    h.manager.setTaskProviderOverrides({
      chapter: h.taskConn.id,
      character: h.taskConn.id,
      tag: h.taskConn.id,
    });

    const tagRes2 = await h.app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/suggest-tags`,
      payload: {},
    });
    expect(tagRes2.statusCode).toBe(200);
    expect(h.calls.at(-1)?.model).toBe("task-specialist-v3");

    const draftRes2 = await h.app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/characters/char_simple_1/flesh-out/draft`,
      payload: {},
    });
    expect(draftRes2.statusCode).toBe(200);
    expect(h.calls.at(-1)?.model).toBe("task-specialist-v3");

    const resummarizeRes = await h.app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/chapters/${chapterId}/resummarize`,
    });
    expect(resummarizeRes.statusCode).toBe(200);
    expect(h.calls.at(-1)?.model).toBe("task-specialist-v3");

    // 3) Image prompt route uses pinned preset's imageGeneration.positivePrefix (NOIR_CINEMATIC_STYLE)
    // and falls back image prompt writer to playthrough.textProviderId when imageConn.promptProviderId is unset
    const imgPromptRes = await h.app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/messages/msg_2/image/prompt`,
      payload: {},
    });
    expect(imgPromptRes.statusCode).toBe(200);
    const imgPreview = imgPromptRes.json() as { prompt: string };
    expect(imgPreview.prompt).toContain("NOIR_CINEMATIC_STYLE");
    expect(imgPreview.prompt).not.toContain("WORKING_IMAGE_STYLE");
    expect(h.calls.at(-1)?.model).toBe("pinned-text-v2");
  });

  it("close-chapter honors 4-tier body.providerId precedence and re-meters post-close tokenUsage after concurrent textProviderId edits", async () => {
    let onSummarizeStart: (() => void) | null = null;
    const h = await createFullHarness((call) => {
      const joined = (call.messages ?? []).map((m) => m.content).join("\n");
      if (joined.includes("shortDescription") || joined.includes("fullSummary")) {
        onSummarizeStart?.();
        return {
          content: JSON.stringify({
            name: "Midnight Docks",
            shortDescription: "Shipments inspected.",
            fullSummary: "The harbor logs confirmed the smuggler route.",
          }),
        };
      }
      return {
        content: JSON.stringify({
          narrative: "Dawn breaks over the empty pier.",
          statePatch: {},
        }),
      };
    });

    const explicitConn = h.manager.createConnection({
      label: "Explicit Body Override",
      kind: "text",
      baseUrl: "http://127.0.0.1:4199/v1",
      model: "explicit-body-v9",
      contextWindow: 40960,
      maxTokens: 1100,
    });

    // 1) Explicit body.providerId beats taskProviders.chapter > playthrough.textProviderId > active
    h.manager.setTaskProviderOverrides({ chapter: h.taskConn.id });
    const pt1 = createPlaythroughRecord(h.dataDir, "Four-Tier Chapter Close");
    pt1.textProviderId = h.pinnedConn.id;
    pt1.presetId = "noir";
    for (let i = 1; i <= 6; i++) {
      pt1.messages.push({
        id: `m1_${i}`,
        role: i % 2 === 1 ? "user" : "assistant",
        content: `Harbor line ${i}`,
        createdAt: new Date().toISOString(),
        turn: Math.ceil(i / 2),
      });
    }
    pt1.turn = 3;
    updatePlaythroughRecord(h.dataDir, pt1);

    const resExplicit = await h.app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt1.id}/close-chapter`,
      payload: { openingMode: "continuation", providerId: explicitConn.id },
    });
    expect(resExplicit.statusCode).toBe(200);
    expect(h.calls.slice(-2).every((c) => c.model === "explicit-body-v9")).toBe(
      true,
    );
    // Post-close ContextMeter usage ALWAYS meters against the playthrough's
    // story-turn provider (`h.pinnedConn`, 12000), never the one-off chapter override.
    expect(
      (resExplicit.json() as { tokenUsage: { contextWindow: number } })
        .tokenUsage.contextWindow,
    ).toBe(12000);

    // 2) Concurrent mid-close textProviderId edit updates post-close tokenUsage.contextWindow
    h.manager.setTaskProviderOverrides({ chapter: null });
    const pt2 = createPlaythroughRecord(h.dataDir, "Concurrent Pin Close");
    pt2.textProviderId = null; // starts on globalConn (65536)
    pt2.presetId = "noir";
    for (let i = 1; i <= 6; i++) {
      pt2.messages.push({
        id: `m2_${i}`,
        role: i % 2 === 1 ? "user" : "assistant",
        content: `Dock line ${i}`,
        createdAt: new Date().toISOString(),
        turn: Math.ceil(i / 2),
      });
    }
    pt2.turn = 3;
    updatePlaythroughRecord(h.dataDir, pt2);

    onSummarizeStart = () => {
      // Simulate user pinning pinnedConn (contextWindow: 12000) while chapter close is in flight
      const live = getPlaythroughRecord(h.dataDir, pt2.id)!;
      live.textProviderId = h.pinnedConn.id;
      updatePlaythroughRecord(h.dataDir, live);
    };

    const resConcurrent = await h.app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt2.id}/close-chapter`,
      payload: { openingMode: "continuation" },
    });
    expect(resConcurrent.statusCode).toBe(200);
    const concurrentBody = resConcurrent.json() as {
      state: Playthrough;
      tokenUsage: { contextWindow: number };
    };
    expect(concurrentBody.state.textProviderId).toBe(h.pinnedConn.id);
    expect(concurrentBody.tokenUsage.contextWindow).toBe(12000);
  });

  it("direct character flesh-out commit & portrait prompt honor pinned textProviderId, taskProviders.character, and pinned preset format/imageGeneration", async () => {
    const h = await createFullHarness((call) => {
      const joined = (call.messages ?? []).map((m) => m.content).join("\n");
      if (joined.includes("NoirDossier") || joined.includes("character sheet")) {
        return {
          content: JSON.stringify({
            content: "[NoirDossier]\nVeteran dockside fixer with a silver lighter.",
          }),
        };
      }
      if (joined.includes("positive") && joined.includes("negative")) {
        return {
          content: JSON.stringify({
            positive: "portrait, trenchcoat, rain, dramatic lighting",
            negative: "blurry",
          }),
        };
      }
      return { content: JSON.stringify({ narrative: "ok", statePatch: {} }) };
    });

    const pt = createPlaythroughRecord(h.dataDir, "FleshOut And Portrait Story");
    pt.textProviderId = h.pinnedConn.id;
    pt.presetId = "noir";
    pt.characters.push(
      {
        id: "char_commit_1",
        playthroughId: pt.id,
        branchId: pt.branchId,
        name: "Sloane",
        storyRole: "Fixer",
        description: "Deals in quiet favors.",
        mood: "calm",
        towardPlayer: "neutral",
        memorySummary: "",
        conditions: [],
        flags: [],
        clothing: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      {
        id: "char_commit_2",
        playthroughId: pt.id,
        branchId: pt.branchId,
        name: "Marek",
        storyRole: "Watchman",
        description: "Patrols pier 9.",
        mood: "alert",
        towardPlayer: "wary",
        memorySummary: "",
        conditions: [],
        flags: [],
        clothing: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    );
    updatePlaythroughRecord(h.dataDir, pt);

    // 1) taskProviders.character unset -> direct flesh-out uses pinned textProviderId + NoirDossier format
    const fleshRes1 = await h.app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/characters/char_commit_1/flesh-out`,
      payload: {},
    });
    expect(fleshRes1.statusCode).toBe(200);
    expect(h.calls.at(-1)?.model).toBe("pinned-text-v2");
    expect(
      h.calls.at(-1)?.messages?.some((m) => m.content.includes("NoirDossier")),
    ).toBe(true);

    // 2) taskProviders.character set -> overrides provider while keeping pinned preset's NoirDossier format
    h.manager.setTaskProviderOverrides({ character: h.taskConn.id });
    const fleshRes2 = await h.app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/characters/char_commit_2/flesh-out`,
      payload: {},
    });
    expect(fleshRes2.statusCode).toBe(200);
    expect(h.calls.at(-1)?.model).toBe("task-specialist-v3");
    expect(
      h.calls.at(-1)?.messages?.some((m) => m.content.includes("NoirDossier")),
    ).toBe(true);

    // 3) Portrait prompt route on newly fleshed-out detailed character uses pinned preset positivePrefix & pinned textProviderId
    const portraitPromptRes = await h.app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/characters/char_commit_1/portrait/prompt`,
      payload: {},
    });
    expect(portraitPromptRes.statusCode).toBe(200);
    const portraitPreview = portraitPromptRes.json() as { prompt: string };
    expect(portraitPreview.prompt).toContain("NOIR_CINEMATIC_STYLE");
    expect(portraitPreview.prompt).not.toContain("WORKING_IMAGE_STYLE");
    expect(h.calls.at(-1)?.model).toBe("pinned-text-v2");
  });
});
