import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createInitialPlaythrough,
  createPlaythroughFromSeed,
  takeTurnSnapshot,
} from "../src/engine/engine";
import {
  formatPlaythroughAsMarkdown,
  formatPlaythroughAsText,
} from "../src/engine/storyExport";
import type { Playthrough, PromptConfig, ScenarioSeed } from "../src/schemas";
import { saveImageBytes } from "../src/server/imageStore";
import { OpenAICompatibleProvider } from "../src/server/openAiCompatibleProvider";
import {
  MockProvider,
  type ProviderTurn,
  type TurnProvider,
} from "../src/server/provider";
import { impersonatePlayerTurn } from "../src/server/provider/impersonate";
import { TimeoutError } from "../src/server/provider/openaiClient";
import {
  assembleTurnPrompt,
  estimateTokens,
  PROMPT_MESSAGE_OVERHEAD_TOKENS,
} from "../src/server/provider/promptBuilder";
import type { ResolvedProviderConfig } from "../src/server/providerConfig";
import type { ProviderManager } from "../src/server/providerManager";
import { turnRoutes } from "../src/server/routes/turns";
import {
  branchPlaythroughRecord,
  createPlaythroughRecord,
  getPlaythroughRecord,
  playthroughImagesDir,
  updatePlaythroughRecord,
} from "../src/server/store";
import {
  editChatMessage,
  executeTurn,
  insertManualMessage,
  retryAssistantTurn,
  revertAction,
  truncateChat,
} from "../src/server/turnActions";

const tempDirs: string[] = [];
const apps: FastifyInstance[] = [];

const MINIMAL_PROMPT_CONFIG: PromptConfig = {
  modules: {
    turn: [
      {
        id: "sys_main",
        name: "System",
        description: "Core narrator prompt",
        enabled: true,
        order: 1,
        content: "You are the narrator.",
        role: "system",
      },
    ],
  },
};

function makeResolvedConfig(
  overrides: Partial<ResolvedProviderConfig> = {},
): ResolvedProviderConfig {
  return {
    providerId: "prov_test_9b",
    label: "Test 9B Provider",
    baseUrl: "https://mock-llm.local/v1",
    apiKey: "test-key",
    model: "test-model-9b",
    temperature: 0.7,
    maxTokens: 512,
    contextWindow: 8192,
    maxRetries: 0,
    timeoutMs: 30_000,
    ...overrides,
  };
}

function makeStubTurnProvider(overrides: Partial<TurnProvider>): TurnProvider {
  return Object.assign(new MockProvider(), overrides);
}

function makeStubManager(options: {
  provider?: TurnProvider;
  resolvedConfig?: ResolvedProviderConfig | null;
  fetchImpl?: typeof fetch;
}): ProviderManager {
  const provider = options.provider ?? new MockProvider();
  const stub = {
    getProvider: () => provider,
    resolveTaskProvider: () => provider,
    resolveTaskProviderConfig: () => options.resolvedConfig ?? null,
    getFetchImpl: () => options.fetchImpl ?? fetch,
    getContextWindow: () => options.resolvedConfig?.contextWindow ?? 32768,
    getMaxTokens: () => options.resolvedConfig?.maxTokens ?? 1200,
    characterTextProviderId: () => null,
    getEmbeddingProvider: () => null,
    activeEmbeddingModel: () => null,
    imageConnection: () => null,
    imageConnectionById: () => null,
    resolveImagePromptConfig: () => null,
  };
  return stub as unknown as ProviderManager;
}

async function createTestApp(manager: ProviderManager) {
  const root = mkdtempSync(join(tmpdir(), "bl-phase9b-"));
  tempDirs.push(root);
  const dataDir = join(root, "playthroughs");
  const imagesDir = join(root, "images");
  const settingsDir = join(root, "data");
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(imagesDir, { recursive: true });
  mkdirSync(settingsDir, { recursive: true });

  const app = Fastify({ forceCloseConnections: true });
  apps.push(app);
  await app.register(turnRoutes, {
    dataDir,
    imagesDir,
    settingsDir,
    manager,
  });
  await app.ready();
  return { app, dataDir, imagesDir, settingsDir };
}

function makeTinyPngBase64(seedByte: number): string {
  const buf = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
    0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde, seedByte & 0xff,
  ]);
  return buf.toString("base64");
}

function makeChatCompletionResponse(content: string, model = "test-model-9b") {
  return new Response(
    JSON.stringify({
      id: "chatcmpl-test",
      object: "chat.completion",
      model,
      choices: [
        {
          index: 0,
          message: { role: "assistant", content },
          finish_reason: "stop",
        },
      ],
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

afterEach(async () => {
  vi.restoreAllMocks();
  while (apps.length > 0) {
    const app = apps.pop();
    if (app) await app.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("Phase 9B: ADR-0003 Frozen TurnProvider & Standalone Impersonate", () => {
  it("enforces ADR-0003: TurnProvider implementations do NOT add an impersonate method", () => {
    const mock = new MockProvider();
    const openai = new OpenAICompatibleProvider(makeResolvedConfig());
    expect("impersonate" in mock).toBe(false);
    expect("impersonate" in openai).toBe(false);
    expect(typeof impersonatePlayerTurn).toBe("function");
  });

  it("impersonatePlayerTurn works deterministically offline in mock mode (null config) with and without guidance", async () => {
    const pt = createInitialPlaythrough("Offline Impersonate");
    pt.playerCharacter.name = "Avery";
    pt.messages.push({
      id: "msg_1",
      role: "assistant",
      content: "Mira slides a brass key across the wet bar counter.",
      createdAt: "2026-01-01T00:00:00.000Z",
      turn: 0,
    });

    const withoutGuidance = await impersonatePlayerTurn(null, {
      playthrough: pt,
    });
    expect(withoutGuidance.draft.trim().length).toBeGreaterThan(0);
    expect(withoutGuidance.model).toBe("mock");
    expect(typeof withoutGuidance.durationMs).toBe("number");

    const withGuidance = await impersonatePlayerTurn(null, {
      playthrough: pt,
      guidance: "pocket the key cautiously and ask about the docks",
    });
    expect(withGuidance.draft).toContain("pocket the key cautiously");
    expect(withGuidance.model).toBe("mock");
  });

  it("impersonatePlayerTurn sends player persona, active cast, scenario, visible transcript, guidance, strips <think> blocks & name prefixes, and respects tight contextWindow", async () => {
    const pt = createInitialPlaythrough("Real Provider Impersonate");
    pt.playerCharacter.name = "Kael";
    pt.playerCharacter.description = "A cautious courier with quick hands.";
    pt.scenarioDescription = "Rain-slicked lantern market at midnight.";
    pt.messages = [
      {
        id: "msg_old",
        role: "assistant",
        content: `ANCIENT_OUT_OF_BUDGET_CONTEXT ${"x".repeat(4000)}`,
        createdAt: "2026-01-01T00:00:00.000Z",
        turn: 1,
      },
      {
        id: "msg_hidden",
        role: "user",
        content: "HIDDEN_SYNTHETIC_CONTINUE_INSTRUCTION",
        createdAt: "2026-01-01T00:00:01.000Z",
        turn: 2,
        hidden: true,
      },
      {
        id: "msg_recent",
        role: "assistant",
        content: "Mira taps the counter. 'Well? Are you taking the job or not?'",
        createdAt: "2026-01-01T00:00:02.000Z",
        turn: 2,
      },
    ];

    let capturedBody: { messages?: Array<{ role: string; content: string }> } =
      {};
    const fetchSpy = vi.fn<typeof fetch>(async (_url, init) => {
      capturedBody = JSON.parse(String(init?.body ?? "{}")) as typeof capturedBody;
      return makeChatCompletionResponse(
        '<think>Let me stay in character as Kael.</think>\nKael: I lean against the counter and lower my voice. "Depends on what the lantern guild is paying."',
      );
    });

    const config = makeResolvedConfig({
      contextWindow: 1200,
      maxTokens: 256,
    });
    const out = await impersonatePlayerTurn(
      config,
      {
        playthrough: pt,
        guidance: "ask {{user}}'s fee casually",
      },
      fetchSpy,
    );

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const joinedPrompt = (capturedBody.messages ?? [])
      .map((m) => m.content)
      .join("\n");
    expect(joinedPrompt).toContain("Kael");
    expect(joinedPrompt).toContain("cautious courier");
    expect(joinedPrompt).toContain("Rain-slicked lantern market");
    expect(joinedPrompt).toContain("Mira taps the counter");
    expect(joinedPrompt).toContain("ask Kael's fee casually");
    // Hidden synthetic instructions & out-of-budget old messages must be excluded
    expect(joinedPrompt).not.toContain("HIDDEN_SYNTHETIC_CONTINUE_INSTRUCTION");
    expect(joinedPrompt).not.toContain("ANCIENT_OUT_OF_BUDGET_CONTEXT");

    // Outer <think> wrapper and leading "Kael:" speaker prefix stripped cleanly
    expect(out.draft).not.toContain("<think>");
    expect(out.draft).not.toMatch(/^Kael:/i);
    expect(out.draft).toBe(
      'I lean against the counter and lower my voice. "Depends on what the lantern guild is paying."',
    );
    expect(out.model).toBe("test-model-9b");
  });

  it("impersonatePlayerTurn respects AbortSignal and throws when provider returns empty content after stripping <think>", async () => {
    const pt = createInitialPlaythrough("Abort Test");
    const controller = new AbortController();
    controller.abort();

    await expect(
      impersonatePlayerTurn(null, { playthrough: pt }, fetch, controller.signal),
    ).rejects.toThrow();

    const emptyFetch = vi.fn<typeof fetch>(async () =>
      makeChatCompletionResponse("<think>only thoughts, no output</think>"),
    );
    await expect(
      impersonatePlayerTurn(
        makeResolvedConfig(),
        { playthrough: pt },
        emptyFetch,
      ),
    ).rejects.toThrow(/empty/i);
  });

  it("POST /api/playthroughs/:id/impersonate returns draft without mutating playthrough on disk and returns 404/400 on bad requests", async () => {
    const fetchSpy = vi.fn<typeof fetch>(async () =>
      makeChatCompletionResponse(
        '<thought>reasoning</thought>I check the lock twice before stepping inside.',
      ),
    );
    const manager = makeStubManager({
      resolvedConfig: makeResolvedConfig(),
      fetchImpl: fetchSpy,
    });
    const { app, dataDir } = await createTestApp(manager);

    const pt = createPlaythroughRecord(dataDir, "Impersonate Route Story");
    const path = join(dataDir, pt.id, `${pt.id}.json`);
    const beforeBytes = readFileSync(path, "utf8");

    const res = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/impersonate`,
      payload: { guidance: "check the door carefully" },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      draft: string;
      durationMs?: number;
      model?: string;
    };
    expect(body.draft).toBe("I check the lock twice before stepping inside.");
    expect(body.model).toBe("test-model-9b");
    expect(readFileSync(path, "utf8")).toBe(beforeBytes);

    const missing = await app.inject({
      method: "POST",
      url: "/api/playthroughs/play_missing/impersonate",
      payload: {},
    });
    expect(missing.statusCode).toBe(404);

    const invalid = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/impersonate`,
      payload: { guidance: "a".repeat(4001) },
    });
    expect(invalid.statusCode).toBe(400);
  });

  it("impersonatePlayerTurn reserves full config.maxTokens so estimatedPromptTokens + max_tokens fits contextWindow", async () => {
    const pt = createInitialPlaythrough("Tight Reserve Impersonate");
    pt.messages = Array.from({ length: 12 }, (_, idx) => ({
      id: `msg_h_${idx}`,
      role: idx % 2 === 0 ? ("user" as const) : ("assistant" as const),
      content: `Turn ${idx} detail: ${"w".repeat(860)}`,
      createdAt: "2026-01-01T00:00:00.000Z",
      turn: idx + 1,
    }));

    let capturedMessages: Array<{ role: string; content: string }> = [];
    let capturedMaxTokens = 0;
    const fetchSpy = vi.fn<typeof fetch>(async (_url, init) => {
      const parsed = JSON.parse(String(init?.body ?? "{}")) as {
        messages?: Array<{ role: string; content: string }>;
        max_tokens?: number;
      };
      capturedMessages = parsed.messages ?? [];
      capturedMaxTokens = parsed.max_tokens ?? 0;
      return makeChatCompletionResponse("I steady my breathing and step forward.");
    });

    const config = makeResolvedConfig({
      contextWindow: 4096,
      maxTokens: 2048,
    });
    const out = await impersonatePlayerTurn(config, { playthrough: pt }, fetchSpy);

    expect(out.draft).toBe("I steady my breathing and step forward.");
    expect(capturedMaxTokens).toBe(2048);
    const estimatedPromptTokens = capturedMessages.reduce(
      (sum, m) => sum + estimateTokens(m.content.length) + PROMPT_MESSAGE_OVERHEAD_TOKENS,
      0,
    );
    expect(estimatedPromptTokens + capturedMaxTokens).toBeLessThanOrEqual(4096);
  });

  it("POST /api/playthroughs/:id/impersonate maps TimeoutError to 504 and provider 500 errors to 502 without mutating disk", async () => {
    let mode: "timeout" | "http500" = "timeout";
    const fetchSpy = vi.fn<typeof fetch>(async () => {
      if (mode === "timeout") {
        throw new TimeoutError(5000);
      }
      return new Response("upstream failure", { status: 500 });
    });

    const manager = makeStubManager({
      resolvedConfig: makeResolvedConfig({ maxRetries: 0 }),
      fetchImpl: fetchSpy,
    });
    const { app, dataDir } = await createTestApp(manager);
    const pt = createPlaythroughRecord(dataDir, "Impersonate Error Mapping");
    const path = join(dataDir, pt.id, `${pt.id}.json`);
    const beforeBytes = readFileSync(path, "utf8");

    const timeoutRes = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/impersonate`,
      payload: {},
    });
    expect(timeoutRes.statusCode).toBe(504);
    expect(readFileSync(path, "utf8")).toBe(beforeBytes);

    mode = "http500";
    const errRes = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/impersonate`,
      payload: {},
    });
    expect(errRes.statusCode).toBe(502);
    expect(readFileSync(path, "utf8")).toBe(beforeBytes);
  });
});

describe("Phase 9B: Manual User / Assistant Message Insertion", () => {
  it("POST /api/playthroughs/:id/messages/manual rejects blank content / invalid role (400) and missing playthrough (404)", async () => {
    const { app, dataDir } = await createTestApp(makeStubManager({}));
    const pt = createPlaythroughRecord(dataDir, "Manual Validation Story");

    const blank = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/messages/manual`,
      payload: { role: "user", content: "   \n\t  " },
    });
    expect(blank.statusCode).toBe(400);

    const badRole = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/messages/manual`,
      payload: { role: "system", content: "Not allowed" },
    });
    expect(badRole.statusCode).toBe(400);

    const missing = await app.inject({
      method: "POST",
      url: "/api/playthroughs/play_missing/messages/manual",
      payload: { role: "user", content: "Hello" },
    });
    expect(missing.statusCode).toBe(404);
  });

  it("inserts manual user/assistant messages with zero LLM call, strips snapshot embeddings (ADR-0002), collapses headSwipeState, and sweeps orphaned non-active swipe images", async () => {
    const providerSpy = vi.fn();
    const provider = makeStubTurnProvider({
      generateTurn: providerSpy as unknown as TurnProvider["generateTurn"],
    });
    const { app, dataDir, imagesDir } = await createTestApp(
      makeStubManager({ provider }),
    );

    const pt = createPlaythroughRecord(dataDir, "Manual Insert Swipes Story");
    pt.turn = 1;
    // Attach a live embedded memory event so we verify ADR-0002 strips embeddings from the snapshot
    pt.memoryEvents = [
      {
        id: "ev_live_emb",
        playthroughId: pt.id,
        branchId: pt.branchId,
        turn: 1,
        type: "discovery",
        summary: "Found a silver compass",
        importance: 3,
        tags: ["compass"],
        embedding: [0.1, 0.2, 0.3],
        embeddingModel: "embed-v1",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ];

    const ptImgDir = playthroughImagesDir(dataDir, pt.id);
    const activeImgFile = saveImageBytes(
      Buffer.from(makeTinyPngBase64(11), "base64"),
      "image/png",
      ptImgDir,
    ).file;
    const orphanImgFile = saveImageBytes(
      Buffer.from(makeTinyPngBase64(22), "base64"),
      "image/png",
      ptImgDir,
    ).file;
    const msgU1 = {
      id: "msg_u1",
      role: "user" as const,
      content: "Look around.",
      createdAt: "2026-01-01T00:00:00.000Z",
      turn: 1,
    };
    const msgA1 = {
      id: "msg_a1",
      role: "assistant" as const,
      content: "Take 1 active",
      createdAt: "2026-01-01T00:00:01.000Z",
      turn: 1,
      images: [
        {
          file: activeImgFile,
          prompt: "active",
          providerId: "img",
          model: "m",
          createdAt: "2026-01-01T00:00:01.000Z",
        },
      ],
    };
    const msgA1Alt = {
      ...msgA1,
      content: "Take 2 discarded",
      images: [
        {
          file: orphanImgFile,
          prompt: "orphan",
          providerId: "img",
          model: "m",
          createdAt: "2026-01-01T00:00:02.000Z",
        },
      ],
    };
    pt.messages = [msgU1, msgA1];
    pt.snapshots = { [msgA1.id]: takeTurnSnapshot(pt) };
    pt.headSwipeState = {
      messageId: msgA1.id,
      activeIndex: 0,
      candidates: [
        { message: msgA1, turn: 1 },
        { message: msgA1Alt, turn: 1 },
      ],
    };
    updatePlaythroughRecord(dataDir, pt);

    expect(existsSync(join(ptImgDir, activeImgFile))).toBe(true);
    expect(existsSync(join(ptImgDir, orphanImgFile))).toBe(true);

    const res = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/messages/manual`,
      payload: {
        role: "user",
        content: '  I set the compass on the table. "Take a look."  ',
      },
    });
    expect(res.statusCode).toBe(200);
    expect(providerSpy).not.toHaveBeenCalled();

    const { state, message } = res.json() as {
      state: Playthrough;
      message: Playthrough["messages"][number];
    };
    expect(message.role).toBe("user");
    expect(message.content).toBe(
      'I set the compass on the table. "Take a look."',
    );
    expect(message.turn).toBe(2);
    expect(message.chapterId).toBeUndefined();
    expect(state.turn).toBe(2);
    expect(state.headSwipeState).toBeUndefined();

    // Pre-insert snapshot captured with zero derived embeddings (ADR-0002)
    const snap = state.snapshots?.[message.id];
    expect(snap).toBeDefined();
    expect(snap?.turn).toBe(1);
    expect(snap?.memoryEvents[0]?.embedding).toBeUndefined();
    expect(snap?.memoryEvents[0]?.embeddingModel).toBeUndefined();
    // Live memory event retains its embedding
    expect(state.memoryEvents[0]?.embedding).toEqual([0.1, 0.2, 0.3]);

    // Orphaned non-active swipe candidate image swept; active image preserved
    expect(existsSync(join(ptImgDir, activeImgFile))).toBe(true);
    expect(existsSync(join(ptImgDir, orphanImgFile))).toBe(false);
  });

  it("supports Edit, Truncate, Branch, Revert, Retry (swipe/replace), and Story Export uniformly on manually inserted messages", async () => {
    const root = mkdtempSync(join(tmpdir(), "bl-phase9b-ops-"));
    tempDirs.push(root);
    const dataDir = join(root, "playthroughs");
    const imagesDir = join(root, "images");
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(imagesDir, { recursive: true });

    const pt = createPlaythroughRecord(dataDir, "Uniform Manual Ops");
    const turn1 = await executeTurn(
      pt,
      "Open the gate.",
      new MockProvider(),
      false,
      32768,
      undefined,
      MINIMAL_PROMPT_CONFIG,
    );
    updatePlaythroughRecord(dataDir, turn1.state);

    // 1. Insert manual user + manual assistant
    const manualUserRes = insertManualMessage(
      dataDir,
      pt.id,
      "user",
      "I whisper to Mira.",
      imagesDir,
    );
    expect(manualUserRes.ok).toBe(true);
    if (!manualUserRes.ok) return;

    const manualAssistantRes = insertManualMessage(
      dataDir,
      pt.id,
      "assistant",
      "Mira nods and points toward the harbor tower.",
      imagesDir,
    );
    expect(manualAssistantRes.ok).toBe(true);
    if (!manualAssistantRes.ok) return;

    const manualUserId = manualUserRes.message.id;
    const manualAssistantId = manualAssistantRes.message.id;

    // 2. Story Export includes both manual messages uniformly
    const md = formatPlaythroughAsMarkdown(manualAssistantRes.state);
    const txt = formatPlaythroughAsText(manualAssistantRes.state);
    expect(md).toContain("I whisper to Mira.");
    expect(md).toContain("Mira nods and points toward the harbor tower.");
    expect(txt).toContain("I whisper to Mira.");
    expect(txt).toContain("Mira nods and points toward the harbor tower.");

    // 3. Edit works on manual message
    const edited = editChatMessage(
      dataDir,
      pt.id,
      manualAssistantId,
      "Mira nods and points toward the lighthouse.",
    );
    expect(edited.ok).toBe(true);
    if (!edited.ok) return;
    expect(edited.state.messages.at(-1)?.content).toBe(
      "Mira nods and points toward the lighthouse.",
    );

    // 4. Branch from manual assistant message succeeds cleanly
    const branch = branchPlaythroughRecord(
      dataDir,
      pt.id,
      manualAssistantId,
      "Manual Branch",
    );
    expect(branch).not.toBeNull();
    expect(branch?.messages.at(-1)?.content).toBe(
      "Mira nods and points toward the lighthouse.",
    );
    expect(branch?.turn).toBe(manualAssistantRes.message.turn);

    // 5. Retry in "swipe" mode on manual assistant (preceded by manual user) works cleanly!
    const customProvider = makeStubTurnProvider({
      async generateTurn(): Promise<ProviderTurn> {
        return {
          turn: { narrative: "Regenerated take 2 after manual user." },
        };
      },
    });
    const retried = await retryAssistantTurn(
      dataDir,
      pt.id,
      manualAssistantId,
      customProvider,
      false,
      32768,
      undefined,
      MINIMAL_PROMPT_CONFIG,
      imagesDir,
      undefined,
      undefined,
      null,
      undefined,
      { mode: "swipe" },
    );
    expect(retried.ok).toBe(true);
    if (!retried.ok) return;
    expect(retried.state.headSwipeState?.candidates).toHaveLength(2);
    expect(retried.state.headSwipeState?.candidates[0].message.content).toBe(
      "Mira nods and points toward the lighthouse.",
    );
    expect(retried.state.messages.at(-1)?.content).toBe(
      "Regenerated take 2 after manual user.",
    );

    // 6. Insert a consecutive manual assistant message (no user message in between) ->
    // retrying it must cleanly return 400 rather than corrupting the prior assistant message!
    const consecutiveManual = insertManualMessage(
      dataDir,
      pt.id,
      "assistant",
      "A distant bell tolls twice.",
      imagesDir,
    );
    expect(consecutiveManual.ok).toBe(true);
    if (!consecutiveManual.ok) return;

    const badRetry = await retryAssistantTurn(
      dataDir,
      pt.id,
      consecutiveManual.message.id,
      customProvider,
      false,
      32768,
      undefined,
      MINIMAL_PROMPT_CONFIG,
      imagesDir,
    );
    expect(badRetry.ok).toBe(false);
    if (!badRetry.ok) {
      expect(badRetry.status).toBe(400);
    }

    // 7. Truncate the consecutive manual assistant message -> exact rewind (turn restored)
    const afterTruncAssistant = truncateChat(
      dataDir,
      pt.id,
      consecutiveManual.message.id,
      imagesDir,
    );
    expect(afterTruncAssistant.ok).toBe(true);
    if (!afterTruncAssistant.ok) return;
    expect(afterTruncAssistant.state.turn).toBe(retried.state.turn);

    // 8. Truncate down to manualUserId -> deletes manual user + retried assistant and rewinds to turn 1
    const afterTruncUser = truncateChat(dataDir, pt.id, manualUserId, imagesDir);
    expect(afterTruncUser.ok).toBe(true);
    if (!afterTruncUser.ok) return;
    expect(afterTruncUser.state.turn).toBe(1);
    expect(afterTruncUser.state.messages).toHaveLength(2);

    // 9. Insert trailing manual user message, then truncate ONLY that trailing user message ->
    // turn counter cleanly rewinds back to 1 (no orphan bumped turn)
    const trailingUser = insertManualMessage(
      dataDir,
      pt.id,
      "user",
      "Trailing solo user line.",
      imagesDir,
    );
    expect(trailingUser.ok).toBe(true);
    if (!trailingUser.ok) return;
    expect(trailingUser.state.turn).toBe(2);

    const afterTruncTrailingUser = truncateChat(
      dataDir,
      pt.id,
      trailingUser.message.id,
      imagesDir,
    );
    expect(afterTruncTrailingUser.ok).toBe(true);
    if (!afterTruncTrailingUser.ok) return;
    expect(afterTruncTrailingUser.state.turn).toBe(1);
    expect(afterTruncTrailingUser.state.messages).toHaveLength(2);

    // 10. Revert to an archived chapter containing a manual assistant message -> exact restore
    const preArchive = getPlaythroughRecord(dataDir, pt.id)!;
    const chManual = insertManualMessage(
      dataDir,
      pt.id,
      "assistant",
      "Archived manual narrator note.",
      imagesDir,
    );
    expect(chManual.ok).toBe(true);
    if (!chManual.ok) return;
    const withChapter = chManual.state;
    const archivedIds = withChapter.messages.map((m) => m.id);
    for (const m of withChapter.messages) {
      m.chapterId = "ch_1";
      m.hidden = true;
    }
    withChapter.chapters = [
      {
        id: "ch_1",
        name: "Chapter 1",
        shortDescription: "Short",
        fullSummary: "Summary",
        turnRange: { start: 1, end: withChapter.turn },
        messageIds: archivedIds,
        memoryEventIds: [],
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ];
    withChapter.currentChapterStartedAtTurn = withChapter.turn + 1;
    updatePlaythroughRecord(dataDir, withChapter);

    const postChapterManual = insertManualMessage(
      dataDir,
      pt.id,
      "assistant",
      "Chapter 2 manual opening.",
      imagesDir,
    );
    expect(postChapterManual.ok).toBe(true);
    if (!postChapterManual.ok) return;

    const reverted = revertAction(
      dataDir,
      pt.id,
      { kind: "chapter", chapterId: "ch_1" },
      imagesDir,
    );
    expect(reverted.ok).toBe(true);
    if (!reverted.ok) return;
    expect(reverted.state.chapters).toHaveLength(0);
    expect(reverted.state.messages.at(-1)?.content).toBe(
      "Archived manual narrator note.",
    );
    expect(reverted.state.messages.at(-1)?.hidden).toBeFalsy();
    expect(reverted.state.messages.at(-1)?.chapterId).toBeUndefined();
    expect(preArchive.turn).toBe(1);
  });
});

describe("Phase 9B: One-Shot [OOC] Director Note", () => {
  it("assembleTurnPrompt is byte-identical when oocDirective is absent/blank, and injects a framed system note expanding {{user}} before current input when present", () => {
    const pt = createInitialPlaythrough("OOC Prompt Assembly");
    pt.playerCharacter.name = "Rowan";
    pt.messages = [
      {
        id: "msg_u1",
        role: "user",
        content: "I step into the courtyard.",
        createdAt: "2026-01-01T00:00:00.000Z",
        turn: 1,
      },
      {
        id: "msg_a1",
        role: "assistant",
        content: "Snow drifts across the flagstones.",
        createdAt: "2026-01-01T00:00:01.000Z",
        turn: 1,
      },
    ];

    const input = {
      raw: 'I call out. "Anyone there?"',
      actionText: "I call out.",
      spokenText: ["Anyone there?"],
    };

    const baseline = assembleTurnPrompt(
      input,
      pt,
      false,
      [],
      { contextWindow: 8192, reserveOutputTokens: 512 },
      MINIMAL_PROMPT_CONFIG,
    );
    const blankOoc = assembleTurnPrompt(
      input,
      pt,
      false,
      [],
      { contextWindow: 8192, reserveOutputTokens: 512 },
      MINIMAL_PROMPT_CONFIG,
      { oocDirective: "   \n\t  " },
    );
    expect(blankOoc).toEqual(baseline);

    const withOoc = assembleTurnPrompt(
      input,
      pt,
      false,
      [],
      { contextWindow: 8192, reserveOutputTokens: 512 },
      MINIMAL_PROMPT_CONFIG,
      { oocDirective: "Have a sudden thunderstorm interrupt {{user}}." },
    );

    const userInputIdx = withOoc.messages.findIndex(
      (m) => m.role === "user" && m.content === input.raw,
    );
    expect(userInputIdx).toBeGreaterThan(0);

    const oocMsg = withOoc.messages[userInputIdx - 1];
    expect(oocMsg.role).toBe("system");
    expect(oocMsg.content).toContain("OOC");
    expect(oocMsg.content).toContain(
      "Have a sudden thunderstorm interrupt Rowan.",
    );
    expect(oocMsg.content.toLowerCase()).toContain("this turn only");
    expect(withOoc.promptUsage.estimated).toBeGreaterThan(
      baseline.promptUsage.estimated,
    );
  });

  it("threads one-shot oocDirective through POST /api/turn and POST /api/turn/stream without ever persisting it into messages, snapshots, export, or the next turn", async () => {
    const capturedPrompts: Array<Array<{ role: string; content: string }>> = [];
    const fetchSpy = vi.fn<typeof fetch>(async (_url, init) => {
      const parsed = JSON.parse(String(init?.body ?? "{}")) as {
        messages?: Array<{ role: string; content: string }>;
        stream?: boolean;
      };
      capturedPrompts.push(parsed.messages ?? []);
      const turnJson = JSON.stringify({
        narrative: "Thunder cracks above the courtyard.",
        choices: ["Take shelter"],
      });
      if (parsed.stream) {
        const sse = [
          `data: ${JSON.stringify({ choices: [{ delta: { content: turnJson } }] })}\n\n`,
          "data: [DONE]\n\n",
        ].join("");
        return new Response(sse, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      }
      return makeChatCompletionResponse(turnJson);
    });

    const provider = new OpenAICompatibleProvider(
      makeResolvedConfig(),
      fetchSpy,
    );
    const { app, dataDir } = await createTestApp(
      makeStubManager({ provider }),
    );
    const pt = createPlaythroughRecord(dataDir, "OOC Route Story");

    const secretOoc = "SECRET_OOC_DIRECTIVE_9B: trigger a sudden lightning strike";

    // Turn 1 via /api/turn with oocDirective
    const turn1Res = await app.inject({
      method: "POST",
      url: "/api/turn",
      payload: {
        playthroughId: pt.id,
        input: "I look up at the sky.",
        suggestedChoicesEnabled: true,
        oocDirective: secretOoc,
      },
    });
    expect(turn1Res.statusCode).toBe(200);
    expect(
      capturedPrompts[0]?.some((m) => m.content.includes(secretOoc)),
    ).toBe(true);

    // Persisted record, messages, snapshots, and story export must contain ZERO OOC text
    const saved = getPlaythroughRecord(dataDir, pt.id)!;
    expect(JSON.stringify(saved)).not.toContain(secretOoc);
    expect(formatPlaythroughAsMarkdown(saved)).not.toContain(secretOoc);

    // Turn 2 via /api/turn/stream with a DIFFERENT oocDirective
    const streamOoc = "STREAM_OOC_DIRECTIVE_9B: reveal a hidden trapdoor";
    const turn2Res = await app.inject({
      method: "POST",
      url: "/api/turn/stream",
      payload: {
        playthroughId: pt.id,
        input: "I inspect the cellar floor.",
        suggestedChoicesEnabled: false,
        oocDirective: streamOoc,
      },
    });
    expect(turn2Res.statusCode).toBe(200);
    expect(
      capturedPrompts[1]?.some((m) => m.content.includes(streamOoc)),
    ).toBe(true);
    expect(
      capturedPrompts[1]?.some((m) => m.content.includes(secretOoc)),
    ).toBe(false);

    // Turn 3 without oocDirective -> neither OOC note appears
    const turn3Res = await app.inject({
      method: "POST",
      url: "/api/turn",
      payload: {
        playthroughId: pt.id,
        input: "I climb down the ladder.",
        suggestedChoicesEnabled: false,
      },
    });
    expect(turn3Res.statusCode).toBe(200);
    expect(
      capturedPrompts[2]?.some(
        (m) => m.content.includes(secretOoc) || m.content.includes(streamOoc),
      ),
    ).toBe(false);

    // Final saved playthrough has zero OOC leakage anywhere
    const finalSaved = getPlaythroughRecord(dataDir, pt.id)!;
    expect(JSON.stringify(finalSaved)).not.toContain(secretOoc);
    expect(JSON.stringify(finalSaved)).not.toContain(streamOoc);

    // Oversized oocDirective rejected with 400
    const badOoc = await app.inject({
      method: "POST",
      url: "/api/turn",
      payload: {
        playthroughId: pt.id,
        input: "Hello",
        oocDirective: "z".repeat(4001),
      },
    });
    expect(badOoc.statusCode).toBe(400);
  });
});
