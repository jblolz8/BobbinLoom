import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseUserInput } from "../src/engine/engine";
import { createPlaythroughStore } from "../src/client/stores/playthroughStore";
import { OpenAICompatibleProvider } from "../src/server/openAiCompatibleProvider";
import {
  assembleTurnPrompt,
  formatCalibrationKey,
  PROMPT_MESSAGE_OVERHEAD_TOKENS,
  resolveEffectiveCalibration,
  selectMessagesForBudget,
} from "../src/server/provider/promptBuilder";
import { updatePlaythroughContextAction } from "../src/server/stateActions";
import {
  createPlaythroughRecord,
  getPlaythroughRecord,
  updatePlaythroughRecord,
} from "../src/server/store";
import {
  executeTurn,
  mergeConcurrentPlaythroughEdits,
} from "../src/server/turnActions";
import type { TurnProvider } from "../src/server/provider";
import type { Playthrough, PromptConfig } from "../src/schemas";

const tmpDirs: string[] = [];
function makeTmpDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "bl-meter-cal-"));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of tmpDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const minimalPromptConfig: PromptConfig = {
  modules: { turn: [] },
};

describe("RC-1 through RC-5 — Calibration, BudgetMeta, Zero-Token Guard & Store Fencing", () => {
  it("computes calibrated + overhead droppedHistoryTokens on budgetMeta without scaling promptUsage", () => {
    const msgs = [
      { role: "user" as const, content: "a".repeat(400) },
      { role: "assistant" as const, content: "b".repeat(400) },
      { role: "user" as const, content: "c".repeat(400) },
      { role: "assistant" as const, content: "d".repeat(400) },
    ];
    const selected = selectMessagesForBudget(msgs, 420, 2, 2);
    expect(selected.droppedMessages).toBe(2);
    expect(selected.droppedChars).toBe(800);
    // Each dropped message: ceil((400 / 4) * 2) + 4 = 204 => 408 total
    expect(selected.droppedTokens).toBe(
      2 * (Math.ceil((400 / 4) * 2) + PROMPT_MESSAGE_OVERHEAD_TOKENS),
    );

    const dir = makeTmpDir();
    const pt = createPlaythroughRecord(dir, "Budget Meta Test");
    const plain = assembleTurnPrompt(
      parseUserInput("Hello"),
      pt,
      false,
      [],
      { contextWindow: 32768, reserveOutputTokens: 4096, calibration: 1 },
      minimalPromptConfig,
    );
    const scaled = assembleTurnPrompt(
      parseUserInput("Hello"),
      pt,
      false,
      [],
      { contextWindow: 32768, reserveOutputTokens: 4096, calibration: 2.2 },
      minimalPromptConfig,
    );
    expect(scaled.promptUsage).toEqual(plain.promptUsage);
    expect(scaled.budgetMeta).toEqual({
      reserveOutputTokens: 4096,
      calibration: 2.2,
      droppedHistoryTokens: 0,
    });
  });

  it("resolveEffectiveCalibration enforces tokenCalibrationKey match and safe fallback", () => {
    const keyA = formatCalibrationKey("conn_a", "model-a");
    const keyB = formatCalibrationKey("conn_b", "model-b");
    expect(
      resolveEffectiveCalibration(
        { tokenCalibration: 2.4, tokenCalibrationKey: keyA },
        keyA,
      ),
    ).toBe(2.4);
    expect(
      resolveEffectiveCalibration(
        { tokenCalibration: 2.4, tokenCalibrationKey: keyA },
        keyB,
      ),
    ).toBe(1);
    expect(
      resolveEffectiveCalibration({ tokenCalibration: 2.4 }, keyA),
    ).toBe(1);
    // Omitted calibrationKey keeps legacy stub compatibility
    expect(resolveEffectiveCalibration({ tokenCalibration: 2.4 })).toBe(2.4);
  });

  it("ignores prompt_tokens: 0 in both buffered and streaming OpenAI responses and attaches budgetMeta", async () => {
    const dir = makeTmpDir();
    const pt = createPlaythroughRecord(dir, "Zero Usage Test");
    const key = formatCalibrationKey("conn_1", "gpt-test");
    pt.tokenCalibration = 2.0;
    pt.tokenCalibrationKey = key;

    const bufferedFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  narrative: "Buffered scene.",
                  statePatch: {},
                }),
              },
              finish_reason: "stop",
            },
          ],
          usage: { prompt_tokens: 0, completion_tokens: 25 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    const provider = new OpenAICompatibleProvider(
      {
        providerId: "conn_1",
        label: "Test Conn",
        baseUrl: "http://127.0.0.1:4000/v1",
        apiKey: "",
        model: "gpt-test",
        temperature: 0.7,
        maxTokens: 2048,
        contextWindow: 32768,
        maxRetries: 0,
        timeoutMs: 10000,
        jsonMode: "off",
      },
      bufferedFetch as typeof fetch,
    );

    const bufferedTurn = await provider.generateTurn(
      parseUserInput("Look around"),
      pt,
      false,
      minimalPromptConfig,
    );
    expect(bufferedTurn.measuredUsage).toBeUndefined();
    expect(bufferedTurn.budgetMeta?.reserveOutputTokens).toBe(2048);
    expect(bufferedTurn.budgetMeta?.calibration).toBe(2);
    expect(bufferedTurn.calibrationKey).toBe(key);

    // Streaming SSE response with prompt_tokens: 0 must also stay unmeasured
    const sseBody = [
      `data: ${JSON.stringify({
        choices: [
          {
            delta: {
              content: JSON.stringify({
                narrative: "Streamed scene.",
                statePatch: {},
              }),
            },
            finish_reason: "stop",
          },
        ],
      })}\n\n`,
      `data: ${JSON.stringify({
        choices: [],
        usage: { prompt_tokens: 0, completion_tokens: 30 },
      })}\n\n`,
      "data: [DONE]\n\n",
    ].join("");
    const streamFetch = vi.fn(async () =>
      new Response(sseBody, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      }),
    );
    const streamProvider = new OpenAICompatibleProvider(
      {
        providerId: "conn_1",
        label: "Test Conn",
        baseUrl: "http://127.0.0.1:4000/v1",
        apiKey: "",
        model: "gpt-test",
        temperature: 0.7,
        maxTokens: 2048,
        contextWindow: 32768,
        maxRetries: 0,
        timeoutMs: 10000,
        jsonMode: "off",
      },
      streamFetch as typeof fetch,
    );
    const streamedTurn = await streamProvider.generateTurn(
      parseUserInput("Look around"),
      pt,
      false,
      minimalPromptConfig,
      undefined,
      undefined,
      [],
      null,
      () => {},
    );
    expect(streamedTurn.measuredUsage).toBeUndefined();
    expect(streamedTurn.budgetMeta?.reserveOutputTokens).toBe(2048);
    expect(streamedTurn.calibrationKey).toBe(key);
  });

  it("clears tokenCalibration + key on provider switch, keeps them on unrelated edits, and honors skipCalibrationUpdate", async () => {
    const dir = makeTmpDir();
    const pt = createPlaythroughRecord(dir, "Switch Test");
    pt.textProviderId = "conn_a";
    pt.tokenCalibration = 2.3;
    pt.tokenCalibrationKey = "conn_a::model-a";
    updatePlaythroughRecord(dir, pt);

    // Unrelated scenarioDescription edit keeps calibration intact
    const keepRes = updatePlaythroughContextAction(dir, pt.id, {
      scenarioDescription: "Updated setting",
    });
    expect(keepRes.ok).toBe(true);
    if (keepRes.ok) {
      expect(keepRes.state.tokenCalibration).toBe(2.3);
      expect(keepRes.state.tokenCalibrationKey).toBe("conn_a::model-a");
    }

    // Changing textProviderId clears both calibration fields
    const switchRes = updatePlaythroughContextAction(dir, pt.id, {
      textProviderId: "conn_b",
    });
    expect(switchRes.ok).toBe(true);
    if (switchRes.ok) {
      expect(switchRes.state.tokenCalibration).toBeUndefined();
      expect(switchRes.state.tokenCalibrationKey).toBeUndefined();
    }

    // Concurrent mid-turn provider switch clears calibration in mergeConcurrentPlaythroughEdits
    const baseline = getPlaythroughRecord(dir, pt.id)!;
    const onDisk: Playthrough = {
      ...structuredClone(baseline),
      textProviderId: "conn_c",
    };
    const nextState: Playthrough = {
      ...structuredClone(baseline),
      tokenCalibration: 2.9,
      tokenCalibrationKey: "conn_b::model-b",
    };
    mergeConcurrentPlaythroughEdits(onDisk, nextState, baseline);
    expect(nextState.textProviderId).toBe("conn_c");
    expect(nextState.tokenCalibration).toBeUndefined();
    expect(nextState.tokenCalibrationKey).toBeUndefined();

    // executeTurn with skipCalibrationUpdate leaves existing calibration untouched
    const stubProvider: TurnProvider = {
      generateTurn: async () => ({
        turn: { narrative: "New chapter opens.", statePatch: {} },
        promptUsage: {
          estimated: 1000,
          breakdown: {
            modules: 1000,
            outputFormat: 0,
            lorebook: 0,
            storySoFar: 0,
            stateSummary: 0,
            chatHistory: 0,
            memoryEvents: 0,
            lorebookDepth: 0,
            userInput: 0,
          },
        },
        measuredUsage: { promptTokens: 3000, completionTokens: 100 },
        calibrationKey: "conn_chapter::chap-v1",
      }),
      generateScenarioSeed: async () => {
        throw new Error("unused");
      },
      summarizeChapter: async () => {
        throw new Error("unused");
      },
      compactStorySoFar: async () => {
        throw new Error("unused");
      },
      generateCharacterSheet: async () => {
        throw new Error("unused");
      },
      brainstormCharacter: async () => {
        throw new Error("unused");
      },
      suggestPlaythroughTags: async () => {
        throw new Error("unused");
      },
      refineCharacterSheet: async () => {
        throw new Error("unused");
      },
      reformatCharacterSheet: async () => {
        throw new Error("unused");
      },
      suggestCharacterTags: async () => {
        throw new Error("unused");
      },
    };
    const preSkip = {
      ...structuredClone(baseline),
      tokenCalibration: 1.7,
      tokenCalibrationKey: "conn_story::story-v1",
    };
    const skipped = await executeTurn(
      preSkip,
      "Open chapter",
      stubProvider,
      false,
      32768,
      { skipCalibrationUpdate: true },
      minimalPromptConfig,
    );
    expect(skipped.state.tokenCalibration).toBe(1.7);
    expect(skipped.state.tokenCalibrationKey).toBe("conn_story::story-v1");

    const updated = await executeTurn(
      preSkip,
      "Normal turn",
      stubProvider,
      false,
      32768,
      {},
      minimalPromptConfig,
    );
    expect(updated.state.tokenCalibration).toBe(3);
    expect(updated.state.tokenCalibrationKey).toBe("conn_chapter::chap-v1");
    const lastMsg = updated.state.messages[updated.state.messages.length - 1];
    const snap = updated.state.snapshots?.[lastMsg.id];
    expect(snap && "tokenCalibrationKey" in snap).toBe(false);
  });

  it("fences stale /context-usage polls across handleSend and refreshes meter on openingMode: quick (initialTokenUsage: null)", async () => {
    const dir = makeTmpDir();
    const pt = createPlaythroughRecord(dir, "Store Fencing Test");

    let resolveStalePoll!: (u: any) => void;
    const stalePollPromise = new Promise<any>((resolve) => {
      resolveStalePoll = resolve;
    });
    const getContextUsage = vi
      .fn()
      .mockImplementationOnce(() => stalePollPromise)
      .mockResolvedValue({
        estimated: 900,
        contextWindow: 16384,
        reserveOutputTokens: 2048,
        breakdown: {
          modules: 900,
          outputFormat: 0,
          lorebook: 0,
          storySoFar: 0,
          stateSummary: 0,
          chatHistory: 0,
          memoryEvents: 0,
          lorebookDepth: 0,
          userInput: 0,
        },
      });

    const freshMeasuredUsage = {
      estimated: 1200,
      contextWindow: 16384,
      reserveOutputTokens: 2048,
      measured: { promptTokens: 2100 },
      breakdown: {
        modules: 1200,
        outputFormat: 0,
        lorebook: 0,
        storySoFar: 0,
        stateSummary: 0,
        chatHistory: 0,
        memoryEvents: 0,
        lorebookDepth: 0,
        userInput: 0,
      },
    };

    const store = createPlaythroughStore({
      getContextUsage,
      sendTurn: vi.fn(async () => ({
        narrative: "Reply",
        state: { ...pt, turn: 1 },
        applied: [],
        rejected: [],
        warnings: [],
        tokenUsage: freshMeasuredUsage,
      })),
      saveDraft: vi.fn(async () => ({
        ok: true,
        draftUpdatedAt: new Date().toISOString(),
      })),
    });

    // 1) Quick-opening playthrough with `initialTokenUsage: null` triggers refreshContextUsage!
    store.getState().resetTurnState(pt, [], { initialTokenUsage: null });
    expect(getContextUsage).toHaveBeenCalledTimes(1);

    // 2) While that pre-turn poll is still in flight, send a turn that commits fresh measured usage
    store.getState().setInput("Inspect the lantern");
    await store.getState().handleSend();
    expect(store.getState().tokenUsage?.measured?.promptTokens).toBe(2100);

    // 3) Late stale poll resolves AFTER handleSend — contextUsageSeq fence MUST drop it!
    resolveStalePoll({
      estimated: 500,
      contextWindow: 16384,
      breakdown: freshMeasuredUsage.breakdown,
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(store.getState().tokenUsage?.measured?.promptTokens).toBe(2100);
  });
});
