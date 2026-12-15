import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useCallback, useMemo } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useStore } from "zustand";
import { createInitialPlaythrough } from "../../src/engine/engine";
import type { ChatMessage, Playthrough } from "../../src/schemas";

vi.mock("../../src/client/engine/displayFormat", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../src/client/engine/displayFormat")
    >();
  return {
    ...actual,
    formatDuration: vi.fn(actual.formatDuration),
  };
});

import {
  impersonateTurn as apiImpersonateTurn,
  insertManualMessage as apiInsertManualMessage,
  sendTurn as apiSendTurn,
  type InsertManualMessageResponse,
  type TokenUsage,
  type TurnResponse,
} from "../../src/client/api/playthroughs";
import { PromptComposer } from "../../src/client/components/common/PromptComposer/PromptComposer";
import {
  ChatPanel,
  type ChatPanelProps,
} from "../../src/client/components/views/PlayView/ChatPanel";
import { formatDuration } from "../../src/client/engine/displayFormat";
import {
  draftStorageKey,
  resolveContinueTurn,
  type DraftStorageLike,
} from "../../src/client/engine/playthroughSession";
import {
  createPlaythroughStore,
  resetPlaythroughStore,
  type PlaythroughStoreDeps,
} from "../../src/client/stores/playthroughStore";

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

function makeAbortError(message = "Aborted"): Error {
  const err = new Error(message);
  err.name = "AbortError";
  return err;
}

function makeMessage(
  id: string,
  role: ChatMessage["role"],
  content: string,
  overrides: Partial<ChatMessage> = {},
): ChatMessage {
  return {
    id,
    role,
    content,
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeTokenUsage(estimated: number): TokenUsage {
  return {
    estimated,
    contextWindow: 32000,
    breakdown: {
      modules: 100,
      outputFormat: 50,
      lorebook: 0,
      storySoFar: 0,
      stateSummary: 50,
      chatHistory: Math.max(0, estimated - 200),
      memoryEvents: 0,
      lorebookDepth: 0,
      userInput: 0,
    },
  };
}

function makePlaythrough(
  id = "play_9b_stress",
  messages?: ChatMessage[],
): Playthrough {
  const base = createInitialPlaythrough("Authoring Stress Story");
  const branchId = `${id}_branch`;
  const fixedIso = "2026-01-01T00:00:00.000Z";
  const characters = base.characters.map((c, idx) => ({
    ...c,
    id: `${id}_char_${idx}`,
    playthroughId: id,
    branchId,
    createdAt: fixedIso,
    updatedAt: fixedIso,
  }));
  return {
    ...base,
    id,
    branchId,
    turn: 1,
    createdAt: fixedIso,
    updatedAt: fixedIso,
    characters,
    activeCharacters: characters.map((c) => c.id),
    messages: messages ?? [
      makeMessage(`${id}_u1`, "user", "Hello there.", { turn: 1 }),
      makeMessage(`${id}_a1`, "assistant", "Mira greets you warmly.", {
        turn: 1,
        durationMs: 1150,
      }),
    ],
  };
}

function createInMemoryDraftStorage(): {
  storage: DraftStorageLike;
  map: Map<string, string>;
} {
  const map = new Map<string, string>();
  const storage: DraftStorageLike = {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
  return { storage, map };
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function flushMicrotasks(ticks = 4): Promise<void> {
  for (let i = 0; i < ticks; i += 1) {
    await Promise.resolve();
  }
}

function createSseDoneResponse(payload: TurnResponse): Response {
  const encoder = new TextEncoder();
  const sseText = `event: done\ndata: ${JSON.stringify(payload)}\n\n`;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(sseText));
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

function createJsonResponse(payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

const stableNoopMsg = (_msg: ChatMessage) => {};
const stableNoopChoice = (_choice: string) => {};

type ConnectedHarnessProps = {
  store: ReturnType<typeof createPlaythroughStore>;
  chatPanelOverrides?: Partial<ChatPanelProps>;
};

function ConnectedChatPanelHarness({
  store,
  chatPanelOverrides,
}: ConnectedHarnessProps) {
  const playthrough = useStore(store, (s) => s.playthrough);
  const input = useStore(store, (s) => s.input);
  const oocDirective = useStore(store, (s) => s.oocDirective);
  const impersonating = useStore(store, (s) => s.impersonating);
  const loading = useStore(store, (s) => s.loading);
  const actionLoading = useStore(store, (s) => s.actionLoading);
  const choices = useStore(store, (s) => s.choices);
  const lastPatchInfo = useStore(store, (s) => s.lastPatchInfo);
  const sendingMessage = useStore(store, (s) => s.sendingMessage);
  const cancelledNotice = useStore(store, (s) => s.cancelledNotice);
  const failedNotice = useStore(store, (s) => s.failedNotice);
  const tokenUsage = useStore(store, (s) => s.tokenUsage);
  const viewingChapterId = useStore(store, (s) => s.viewingChapterId);
  const resummarizingChapterId = useStore(
    store,
    (s) => s.resummarizingChapterId,
  );
  const rawInput = useStore(store, (s) => s.rawInput);
  const rawOutput = useStore(store, (s) => s.rawOutput);
  const editingMessageId = useStore(store, (s) => s.editingMessageId);
  const editDraft = useStore(store, (s) => s.editDraft);
  const retryingTarget = useStore(store, (s) => s.retryingTarget);

  const setInput = useStore(store, (s) => s.setInput);
  const setOocDirective = useStore(store, (s) => s.setOocDirective);
  const handleSend = useStore(store, (s) => s.handleSend);
  const handleCancel = useStore(store, (s) => s.handleCancel);
  const handleImpersonate = useStore(store, (s) => s.handleImpersonate);
  const handleCancelImpersonate = useStore(
    store,
    (s) => s.handleCancelImpersonate,
  );
  const handleInsertManualMessage = useStore(
    store,
    (s) => s.handleInsertManualMessage,
  );
  const startEdit = useStore(store, (s) => s.startEdit);
  const saveEdit = useStore(store, (s) => s.saveEdit);
  const cancelEdit = useStore(store, (s) => s.cancelEdit);
  const setEditDraft = useStore(store, (s) => s.setEditDraft);
  const handleRetryRequest = useStore(store, (s) => s.handleRetryRequest);
  const handleSelectSwipe = useStore(store, (s) => s.handleSelectSwipe);
  const handleGenerateNextSwipe = useStore(
    store,
    (s) => s.handleGenerateNextSwipe,
  );
  const setTruncateTarget = useStore(store, (s) => s.setTruncateTarget);
  const handleResummarizeChapter = useStore(
    store,
    (s) => s.handleResummarizeChapter,
  );
  const setCancelledNotice = useStore(store, (s) => s.setCancelledNotice);
  const setFailedNotice = useStore(store, (s) => s.setFailedNotice);
  const setViewingChapterId = useStore(store, (s) => s.setViewingChapterId);

  const canContinue = useMemo(
    () =>
      playthrough
        ? resolveContinueTurn(playthrough.messages) !== null
        : false,
    [playthrough],
  );

  const dismissNotice = useCallback(
    () => setCancelledNotice(null),
    [setCancelledNotice],
  );
  const dismissFailedNotice = useCallback(
    () => setFailedNotice(null),
    [setFailedNotice],
  );
  const returnToCurrentChapter = useCallback(
    () => setViewingChapterId(null),
    [setViewingChapterId],
  );
  const onSend = useCallback(() => {
    void handleSend();
  }, [handleSend]);
  const onImpersonate = useCallback(() => {
    void handleImpersonate();
  }, [handleImpersonate]);
  const onInsertManualMessage = useCallback(
    (role: "user" | "assistant") => {
      void handleInsertManualMessage(role);
    },
    [handleInsertManualMessage],
  );

  if (!playthrough) return null;

  return (
    <ChatPanel
      playthrough={playthrough}
      input={input}
      onInputChange={setInput}
      onSend={onSend}
      loading={loading}
      actionLoading={actionLoading}
      choices={choices}
      choicesEnabled={true}
      showDebug={false}
      showContextUsage={false}
      showGenerationTime={true}
      canContinue={canContinue}
      onChoiceSelect={stableNoopChoice}
      editingMessageId={editingMessageId}
      editDraft={editDraft}
      onEditDraftChange={setEditDraft}
      onStartEdit={startEdit}
      onSaveEdit={saveEdit}
      onCancelEdit={cancelEdit}
      onRetryRequest={handleRetryRequest}
      retryingTargetId={retryingTarget?.messageId ?? null}
      onSelectSwipe={handleSelectSwipe}
      onGenerateNextSwipe={handleGenerateNextSwipe}
      onRequestTruncate={setTruncateTarget}
      onRevertRequest={stableNoopMsg}
      lastPatchInfo={lastPatchInfo}
      sendingMessage={sendingMessage}
      cancelledNotice={cancelledNotice}
      failedNotice={failedNotice}
      onDismissNotice={dismissNotice}
      onDismissFailedNotice={dismissFailedNotice}
      onCancel={handleCancel}
      tokenUsage={tokenUsage}
      viewingChapterId={viewingChapterId}
      onReturnToCurrentChapter={returnToCurrentChapter}
      onResummarizeChapter={handleResummarizeChapter}
      resummarizingChapterId={resummarizingChapterId}
      rawInput={rawInput}
      rawOutput={rawOutput}
      oocDirective={oocDirective}
      onOocDirectiveChange={setOocDirective}
      impersonating={impersonating}
      onImpersonate={onImpersonate}
      onCancelImpersonate={handleCancelImpersonate}
      onInsertManualMessage={onInsertManualMessage}
      {...chatPanelOverrides}
    />
  );
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  resetPlaythroughStore();
  vi.clearAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  cleanup();
  resetPlaythroughStore();
});

describe("Phase 9B: Authoring API, Store Races, Soak & Connected UI Stress", () => {
  it("clientApi_AuthoringWireSerialization_OmitsBlankGuidanceAndOocAcrossBufferedAndStreaming", async () => {
    const pt = makePlaythrough("play_1");
    const turnResponse: TurnResponse = {
      narrative: "Wind rattles the shutters.",
      state: pt,
      applied: [],
      rejected: [],
      warnings: [],
      tokenUsage: makeTokenUsage(450),
    };
    const capturedCalls: Array<{
      url: string;
      init: RequestInit | undefined;
    }> = [];

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input, init) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        capturedCalls.push({ url, init });

        if (url.endsWith("/impersonate")) {
          return createJsonResponse({ draft: "Drafted line" });
        }
        if (url.endsWith("/messages/manual")) {
          return createJsonResponse({
            state: pt,
            message: pt.messages[0],
          });
        }
        if (url === "/api/turn/stream") {
          return createSseDoneResponse(turnResponse);
        }
        if (url === "/api/turn") {
          return createJsonResponse(turnResponse);
        }
        throw new Error(`Unexpected fetch URL: ${url}`);
      });

    const controller = new AbortController();

    // 1. Blank guidance is omitted on /impersonate
    await apiImpersonateTurn("play_1", "  \t ", controller.signal);
    expect(capturedCalls[0].url).toBe("/api/playthroughs/play_1/impersonate");
    expect(capturedCalls[0].init?.signal).toBe(controller.signal);
    const body0 = JSON.parse(String(capturedCalls[0].init?.body)) as Record<
      string,
      unknown
    >;
    expect(body0).toEqual({});
    expect("guidance" in body0).toBe(false);

    // 2. Non-blank guidance is trimmed on /impersonate
    await apiImpersonateTurn("play_1", "  ask politely  ", controller.signal);
    expect(capturedCalls[1].url).toBe("/api/playthroughs/play_1/impersonate");
    expect(capturedCalls[1].init?.signal).toBe(controller.signal);
    expect(JSON.parse(String(capturedCalls[1].init?.body))).toEqual({
      guidance: "ask politely",
    });

    // 3. Buffered /api/turn omits whitespace-only oocDirective
    await apiSendTurn("play_1", "Look around", true, controller.signal, {
      oocDirective: "   \n  ",
    });
    expect(capturedCalls[2].url).toBe("/api/turn");
    expect(capturedCalls[2].init?.signal).toBe(controller.signal);
    const body2 = JSON.parse(String(capturedCalls[2].init?.body)) as Record<
      string,
      unknown
    >;
    expect(body2).toEqual({
      playthroughId: "play_1",
      input: "Look around",
      suggestedChoicesEnabled: true,
      hideUserMessage: false,
    });
    expect("oocDirective" in body2).toBe(false);

    // 4. Streaming /api/turn/stream omits whitespace-only oocDirective
    const onStream1 = vi.fn();
    await apiSendTurn("play_1", "Look around", false, controller.signal, {
      oocDirective: "   ",
      onStreamEvent: onStream1,
    });
    expect(capturedCalls[3].url).toBe("/api/turn/stream");
    expect(capturedCalls[3].init?.signal).toBe(controller.signal);
    const body3 = JSON.parse(String(capturedCalls[3].init?.body)) as Record<
      string,
      unknown
    >;
    expect(body3).toEqual({
      playthroughId: "play_1",
      input: "Look around",
      suggestedChoicesEnabled: false,
      hideUserMessage: false,
    });
    expect("oocDirective" in body3).toBe(false);

    // 5. Streaming /api/turn/stream trims and includes non-empty oocDirective
    const onStream2 = vi.fn();
    await apiSendTurn("play_1", "Look around", false, controller.signal, {
      oocDirective: "  storm hits  ",
      onStreamEvent: onStream2,
    });
    expect(capturedCalls[4].url).toBe("/api/turn/stream");
    expect(capturedCalls[4].init?.signal).toBe(controller.signal);
    expect(JSON.parse(String(capturedCalls[4].init?.body))).toEqual({
      playthroughId: "play_1",
      input: "Look around",
      suggestedChoicesEnabled: false,
      hideUserMessage: false,
      oocDirective: "storm hits",
    });

    // 6. Manual message insertion posts exact role & content
    await apiInsertManualMessage("play_1", "user", "Manual line");
    expect(capturedCalls[5].url).toBe(
      "/api/playthroughs/play_1/messages/manual",
    );
    expect(JSON.parse(String(capturedCalls[5].init?.body))).toEqual({
      role: "user",
      content: "Manual line",
    });

    expect(fetchSpy).toHaveBeenCalledTimes(6);
  });

  it("playthroughStore_ImpersonateAndManualErrorPreservation_ContinueOoc_And_MutualExclusion", async () => {
    const pt = makePlaythrough("play_2");
    expect(resolveContinueTurn(pt.messages)).not.toBeNull();

    const saveDraft = vi.fn(async () => ({
      ok: true,
      draftUpdatedAt: "2026-01-01T00:00:10.000Z",
    }));
    const sendTurn = vi.fn<PlaythroughStoreDeps["sendTurn"]>();
    const retryTurnStream =
      vi.fn<NonNullable<PlaythroughStoreDeps["retryTurnStream"]>>();
    const selectHeadSwipe =
      vi.fn<NonNullable<PlaythroughStoreDeps["selectHeadSwipe"]>>();
    const impersonateTurn =
      vi.fn<NonNullable<PlaythroughStoreDeps["impersonateTurn"]>>();
    const insertManualMessage =
      vi.fn<NonNullable<PlaythroughStoreDeps["insertManualMessage"]>>();
    const getContextUsage = vi.fn(async () => makeTokenUsage(400));

    const store = createPlaythroughStore({
      impersonateTurn,
      insertManualMessage,
      sendTurn,
      retryTurnStream,
      selectHeadSwipe,
      saveDraft,
      getContextUsage,
      draftDebounceMs: 0,
      getDraftStorage: () => null,
    });

    store.getState().resetTurnState(pt);

    // 1. handleImpersonate with whitespace input + rejection preserves draft & OOC
    store.getState().setInput("   \n\t  ");
    store.getState().setOocDirective("Keep rain");
    impersonateTurn.mockRejectedValueOnce(new Error("Upstream 502"));

    await store.getState().handleImpersonate();
    expect(impersonateTurn).toHaveBeenCalledWith(
      "play_2",
      undefined,
      expect.any(AbortSignal),
    );
    expect(store.getState().impersonating).toBe(false);
    expect(store.getState().input).toBe("   \n\t  ");
    expect(store.getState().oocDirective).toBe("Keep rain");
    expect(store.getState().failedNotice?.message).toBe(
      "Impersonate failed — your draft was left unchanged.",
    );

    // 2. Mutual exclusion while handleImpersonate is pending
    const pendingImp = createDeferred<{ draft: string; model?: string }>();
    impersonateTurn.mockImplementationOnce(() => pendingImp.promise);

    const impRun = store.getState().handleImpersonate();
    expect(store.getState().impersonating).toBe(true);

    await store.getState().handleSend();
    await store.getState().handleInsertManualMessage("user", "race");
    await store.getState().handleRetryRequest(pt.messages[1]);
    await store.getState().handleSelectSwipe(pt.messages[1].id, 0);

    expect(sendTurn).toHaveBeenCalledTimes(0);
    expect(insertManualMessage).toHaveBeenCalledTimes(0);
    expect(retryTurnStream).toHaveBeenCalledTimes(0);
    expect(selectHeadSwipe).toHaveBeenCalledTimes(0);

    pendingImp.resolve({ draft: "Draft finished" });
    await impRun;
    expect(store.getState().impersonating).toBe(false);

    // 3. handleInsertManualMessage error preserves input, oocDirective, and avoids clearing draft
    store.getState().setInput("Unsent draft");
    store.getState().setOocDirective("Keep rain");
    saveDraft.mockClear();
    insertManualMessage.mockRejectedValueOnce(new Error("500 Write Error"));

    await store.getState().handleInsertManualMessage("user");
    expect(store.getState().input).toBe("Unsent draft");
    expect(store.getState().oocDirective).toBe("Keep rain");
    expect(saveDraft).not.toHaveBeenCalledWith("play_2", "");
    expect(store.getState().actionLoading).toBe(false);
    expect(store.getState().error).toBe("500 Write Error");

    // 4. handleInsertManualMessage with explicitContent keeps composer input & OOC intact
    const explicitMsg = makeMessage(
      "msg_explicit_1",
      "assistant",
      "Explicit beat",
      { turn: 2 },
    );
    const stateAfterExplicit: Playthrough = {
      ...structuredClone(pt),
      turn: 2,
      messages: [...structuredClone(pt.messages), explicitMsg],
    };
    insertManualMessage.mockResolvedValueOnce({
      state: stateAfterExplicit,
      message: explicitMsg,
    });

    await store
      .getState()
      .handleInsertManualMessage("assistant", "  Explicit beat  ");
    expect(insertManualMessage).toHaveBeenLastCalledWith(
      "play_2",
      "assistant",
      "Explicit beat",
    );
    expect(store.getState().input).toBe("Unsent draft");
    expect(store.getState().oocDirective).toBe("Keep rain");

    // 5. handleInsertManualMessage from composer clears input & choices while preserving OOC
    store.getState().setChoices(["Choice A", "Choice B"]);
    store.getState().setInput("  Manual turn  ");
    const manualMsg = makeMessage("msg_manual_2", "user", "Manual turn", {
      turn: 3,
    });
    const stateAfterManual: Playthrough = {
      ...structuredClone(stateAfterExplicit),
      turn: 3,
      messages: [...structuredClone(stateAfterExplicit.messages), manualMsg],
    };
    insertManualMessage.mockResolvedValueOnce({
      state: stateAfterManual,
      message: manualMsg,
    });

    await store.getState().handleInsertManualMessage("user");
    expect(insertManualMessage).toHaveBeenLastCalledWith(
      "play_2",
      "user",
      "Manual turn",
    );
    expect(store.getState().input).toBe("");
    expect(store.getState().choices).toEqual([]);
    expect(store.getState().oocDirective).toBe("Keep rain");

    // 6. Continue mode preserves OOC on failure, clears OOC on commit, keeps input === ""
    store.getState().setOocDirective("Shift tension");
    sendTurn.mockRejectedValueOnce(new Error("Continue network error"));
    await store.getState().handleSend();

    expect(sendTurn).toHaveBeenLastCalledWith(
      "play_2",
      expect.any(String),
      true,
      expect.any(AbortSignal),
      expect.objectContaining({
        hideUserMessage: true,
        oocDirective: "Shift tension",
      }),
    );
    expect(store.getState().oocDirective).toBe("Shift tension");
    expect(store.getState().input).toBe("");

    const continueReply = makeMessage(
      "msg_continue_1",
      "assistant",
      "Rain pounds the cobbles.",
      { turn: 3 },
    );
    const stateAfterContinue: Playthrough = {
      ...structuredClone(stateAfterManual),
      turn: 3,
      messages: [...structuredClone(stateAfterManual.messages), continueReply],
    };
    sendTurn.mockResolvedValueOnce({
      narrative: "Rain pounds the cobbles.",
      state: stateAfterContinue,
      applied: [],
      rejected: [],
      warnings: [],
      tokenUsage: makeTokenUsage(550),
    });

    await store.getState().handleSend();
    expect(store.getState().oocDirective).toBe("");
    expect(store.getState().input).toBe("");
  });

  it("playthroughStore_ImpersonateCancelAndDebouncedDraft_FencesSettlementAndTimers", async () => {
    vi.useFakeTimers();

    const { storage: draftStorage, map: draftMap } =
      createInMemoryDraftStorage();
    const u1 = makeMessage("msg_u1", "user", "First player line", { turn: 1 });
    const a1 = makeMessage("msg_a1", "assistant", "First reply", { turn: 1 });
    const u2 = makeMessage("msg_u2", "user", "Second player line", { turn: 2 });
    const a2 = makeMessage("msg_a2", "assistant", "Second reply", { turn: 2 });
    const pt1 = makePlaythrough("play_race_1", [u1, a1, u2, a2]);
    pt1.turn = 2;

    const serverDrafts = new Map<string, string>();
    let currentServerPt: Playthrough = structuredClone(pt1);

    const def1 = createDeferred<{ draft: string; model?: string }>();
    const def2 = createDeferred<{ draft: string; model?: string }>();
    const impQueue = [def1, def2];

    const impersonateTurn = vi.fn(
      (_id: string, _guidance?: string, _signal?: AbortSignal) => {
        const next = impQueue.shift();
        if (!next) {
          throw new Error("Unexpected impersonateTurn call");
        }
        return next.promise;
      },
    );

    const insertManualMessage = vi.fn(
      async (
        _id: string,
        role: "user" | "assistant",
        content: string,
      ): Promise<InsertManualMessageResponse> => {
        const msg = makeMessage("msg_manual_race", role, content, { turn: 2 });
        currentServerPt = {
          ...structuredClone(currentServerPt),
          turn: 2,
          messages: [...structuredClone(currentServerPt.messages), msg],
        };
        return {
          state: structuredClone(currentServerPt),
          message: msg,
        };
      },
    );

    const saveDraft = vi.fn(async (id: string, content: string) => {
      serverDrafts.set(id, content);
      return {
        ok: true,
        draftUpdatedAt: new Date(Date.now()).toISOString(),
      };
    });

    const getPlaythrough = vi.fn(async (id: string) => ({
      ...structuredClone(currentServerPt),
      id,
      draft: serverDrafts.get(id) ?? "",
      draftUpdatedAt: new Date(Date.now()).toISOString(),
    }));

    const store = createPlaythroughStore({
      getPlaythrough,
      impersonateTurn,
      insertManualMessage,
      saveDraft,
      getContextUsage: vi.fn(async () => makeTokenUsage(450)),
      getDraftStorage: () => draftStorage,
      draftDebounceMs: 50,
    });

    try {
      store.getState().resetTurnState(pt1);

      // Step 1: Cancel + restart sequence (cancel aborts in-flight call; once settled, restart succeeds)
      store.getState().setInput("rough note");
      const call1 = store.getState().handleImpersonate();
      expect(store.getState().impersonating).toBe(true);
      store.getState().handleCancelImpersonate();
      // While the aborted request is still settling, a second call is gated by `impersonating`
      await store.getState().handleImpersonate();
      expect(impersonateTurn).toHaveBeenCalledTimes(1);

      def1.reject(makeAbortError());
      await call1;
      expect(store.getState().impersonating).toBe(false);
      expect(store.getState().failedNotice).toBeNull();

      const call2 = store.getState().handleImpersonate();
      expect(store.getState().impersonating).toBe(true);
      def2.resolve({ draft: "Draft two" });
      await call2;
      expect(store.getState().input).toBe("Draft two");
      expect(store.getState().impersonating).toBe(false);
      expect(store.getState().failedNotice).toBeNull();

      // Step 2: Debounced draft timer cancellation on manual insert
      saveDraft.mockClear();
      store.getState().setInput("Manual user line");
      expect(saveDraft).not.toHaveBeenCalled();

      await store.getState().handleInsertManualMessage("user");
      vi.advanceTimersByTime(60);
      await flushMicrotasks();

      expect(saveDraft).toHaveBeenCalledWith(pt1.id, "");
      expect(saveDraft).not.toHaveBeenCalledWith(pt1.id, "Manual user line");
      expect(draftMap.has(draftStorageKey(pt1.id))).toBe(false);

      await store.getState().loadPlaythrough(pt1.id);
      expect(store.getState().input).toBe("");
    } finally {
      store.getState().resetForTests();
      vi.useRealTimers();
    }
  });

  it("BUG-175: confirmTruncate cancels or fences an in-flight handleImpersonate so stale drafts for deleted messages cannot overwrite input — see docs/BUGS.md", async () => {
    const u1 = makeMessage("msg_u1", "user", "First move", { turn: 1 });
    const a1 = makeMessage("msg_a1", "assistant", "First reply", { turn: 1 });
    const u2 = makeMessage("msg_u2", "user", "Second move", { turn: 2 });
    const a2 = makeMessage("msg_a2", "assistant", "Second reply", { turn: 2 });
    const pt1 = makePlaythrough("play_race_trunc", [u1, a1, u2, a2]);
    pt1.turn = 2;

    const truncatedPt: Playthrough = {
      ...structuredClone(pt1),
      turn: 1,
      messages: [structuredClone(u1), structuredClone(a1)],
    };

    const def = createDeferred<{ draft: string; model?: string }>();
    const store = createPlaythroughStore({
      impersonateTurn: vi.fn(() => def.promise),
      truncatePlaythrough: vi.fn(async () => structuredClone(truncatedPt)),
      saveDraft: vi.fn(async () => ({
        ok: true,
        draftUpdatedAt: "2026-01-01T00:00:10.000Z",
      })),
      getContextUsage: vi.fn(async () => makeTokenUsage(450)),
      getDraftStorage: () => null,
      draftDebounceMs: 0,
    });

    try {
      store.getState().resetTurnState(pt1);
      const pendingImp = store.getState().handleImpersonate();
      expect(store.getState().impersonating).toBe(true);

      store.getState().setTruncateTarget(u2);
      await store.getState().confirmTruncate();

      def.resolve({ draft: "STALE_DRAFT_FOR_DELETED_MESSAGES" });
      await pendingImp;

      expect(store.getState().playthrough?.messages).toHaveLength(2);
      expect(store.getState().impersonating).toBe(false);
      expect(store.getState().input).not.toBe(
        "STALE_DRAFT_FOR_DELETED_MESSAGES",
      );
    } finally {
      store.getState().resetForTests();
    }
  });

  it("playthroughStore_Seeded120StepAuthoringSoak_IsDeterministicAndLeakFree", async () => {
    type PendingOp =
      | {
          seq: number;
          kind: "impersonate";
          ptId: string;
          epochAtMint: number;
          deferred: Deferred<{ draft: string }>;
          settled: boolean;
          promise: Promise<void>;
        }
      | {
          seq: number;
          kind: "send";
          ptId: string;
          epochAtMint: number;
          inputSent: string;
          deferred: Deferred<TurnResponse>;
          settled: boolean;
          promise: Promise<void>;
        }
      | {
          seq: number;
          kind: "manual";
          ptId: string;
          epochAtMint: number;
          role: "user" | "assistant";
          content: string;
          deferred: Deferred<InsertManualMessageResponse>;
          settled: boolean;
          promise: Promise<void>;
        };

    const PT_IDS = ["pt_a", "pt_b", "pt_c"] as const;

    async function runSoak(seed: number) {
      vi.useRealTimers();
      vi.useFakeTimers();
      vi.setSystemTime(1_700_000_000_000);

      const rng = mulberry32(seed);
      const { storage: draftStorage } = createInMemoryDraftStorage();

      const templates: Record<string, Playthrough> = {
        pt_a: makePlaythrough("pt_a"),
        pt_b: makePlaythrough("pt_b"),
        pt_c: makePlaythrough("pt_c"),
      };

      const opLog: string[] = [];
      const saveDraftCalls: Array<[string, string]> = [];
      const pendingOps: PendingOp[] = [];
      let nextOpSeq = 0;
      let currentEpoch = 0;

      const cloneTemplate = (id: string): Playthrough =>
        structuredClone(templates[id]);

      const buildNextState = (
        ptId: string,
        role: "user" | "assistant",
        content: string,
        suffix: string,
      ): Playthrough => {
        const base = cloneTemplate(ptId);
        const msg = makeMessage(`${ptId}_${suffix}`, role, content, {
          turn: base.turn + 1,
          createdAt: new Date(Date.now()).toISOString(),
        });
        return {
          ...base,
          turn: base.turn + 1,
          messages: [...base.messages, msg],
        };
      };

      let forceNoAbortReject = false;

      const impersonateTurn = vi.fn(
        (id: string, guidance?: string, signal?: AbortSignal) => {
          const def = createDeferred<{ draft: string }>();
          const abortOnSignal = !forceNoAbortReject && rng() < 0.5;
          if (abortOnSignal && signal) {
            signal.addEventListener("abort", () => {
              def.reject(makeAbortError());
            });
          }
          const seq = ++nextOpSeq;
          opLog.push(
            `api:impersonate(${id},${guidance ?? "<none>"},seq=${seq})`,
          );
          pendingOps.push({
            seq,
            kind: "impersonate",
            ptId: id,
            epochAtMint: currentEpoch,
            deferred: def,
            settled: false,
            promise: Promise.resolve(),
          });
          return def.promise;
        },
      );

      const sendTurn = vi.fn<PlaythroughStoreDeps["sendTurn"]>(
        (id, inputText, _choicesEnabled, signal, options) => {
          const def = createDeferred<TurnResponse>();
          const abortOnSignal = !forceNoAbortReject && rng() < 0.5;
          if (abortOnSignal && signal) {
            signal.addEventListener("abort", () => {
              def.reject(makeAbortError());
            });
          }
          const seq = ++nextOpSeq;
          opLog.push(
            `api:send(${id},hide=${Boolean(options?.hideUserMessage)},ooc=${options?.oocDirective ?? ""},seq=${seq},text=${inputText.slice(0, 12)})`,
          );
          pendingOps.push({
            seq,
            kind: "send",
            ptId: id,
            epochAtMint: currentEpoch,
            inputSent: inputText,
            deferred: def,
            settled: false,
            promise: Promise.resolve(),
          });
          return def.promise;
        },
      );

      const insertManualMessage = vi.fn<
        NonNullable<PlaythroughStoreDeps["insertManualMessage"]>
      >((id, role, content) => {
        const def = createDeferred<InsertManualMessageResponse>();
        const seq = ++nextOpSeq;
        opLog.push(`api:manual(${id},${role},${content},seq=${seq})`);
        pendingOps.push({
          seq,
          kind: "manual",
          ptId: id,
          epochAtMint: currentEpoch,
          role,
          content,
          deferred: def,
          settled: false,
          promise: Promise.resolve(),
        });
        return def.promise;
      });

      const saveDraft = vi.fn(async (id: string, content: string) => {
        saveDraftCalls.push([id, content]);
        return {
          ok: true,
          draftUpdatedAt: new Date(Date.now()).toISOString(),
        };
      });

      const store = createPlaythroughStore({
        getPlaythrough: vi.fn(async (id: string) => cloneTemplate(id)),
        impersonateTurn,
        sendTurn,
        insertManualMessage,
        saveDraft,
        getContextUsage: vi.fn(async () => makeTokenUsage(400)),
        getDraftStorage: () => draftStorage,
        draftDebounceMs: 300,
      });

      const switchPlaythrough = (nextId: string, label: string) => {
        currentEpoch += 1;
        store.getState().resetTurnState(cloneTemplate(nextId));
        opLog.push(`${label}:switch(${nextId},epoch=${currentEpoch})`);
        expect(store.getState().oocDirective).toBe("");
      };

      const settlePendingOp = async (
        op: PendingOp,
        mode: "resolve" | "reject" | "abort",
      ) => {
        if (op.settled) return;
        op.settled = true;

        const isStale =
          op.epochAtMint !== currentEpoch ||
          store.getState().playthrough?.id !== op.ptId;
        const beforeActiveId = store.getState().playthrough?.id ?? null;
        const beforeInput = store.getState().input;
        const beforeOoc = store.getState().oocDirective;

        if (op.kind === "impersonate") {
          if (mode === "resolve") {
            op.deferred.resolve({
              draft: isStale
                ? `STALE_DRAFT_SEQ_${op.seq}`
                : `Draft seq ${op.seq}`,
            });
          } else if (mode === "abort") {
            op.deferred.reject(makeAbortError(`Abort seq ${op.seq}`));
          } else {
            op.deferred.reject(new Error(`Imp err seq ${op.seq}`));
          }
        } else if (op.kind === "send") {
          if (mode === "resolve") {
            const nextPt = buildNextState(
              op.ptId,
              "assistant",
              isStale ? `STALE_SEND_SEQ_${op.seq}` : `Reply seq ${op.seq}`,
              `send_${op.seq}`,
            );
            op.deferred.resolve({
              narrative: `Reply seq ${op.seq}`,
              choices: [`Choice ${op.seq}`],
              state: nextPt,
              applied: [],
              rejected: [],
              warnings: [],
              tokenUsage: makeTokenUsage(500 + op.seq),
            });
          } else if (mode === "abort") {
            op.deferred.reject(makeAbortError(`Send abort seq ${op.seq}`));
          } else {
            op.deferred.reject(new Error(`Send err seq ${op.seq}`));
          }
        } else {
          if (mode === "resolve") {
            const nextPt = buildNextState(
              op.ptId,
              op.role,
              isStale
                ? `STALE_MANUAL_SEQ_${op.seq}`
                : `Manual seq ${op.seq}: ${op.content}`,
              `manual_${op.seq}`,
            );
            op.deferred.resolve({
              state: nextPt,
              message: nextPt.messages[nextPt.messages.length - 1],
            });
          } else {
            op.deferred.reject(new Error(`Manual err seq ${op.seq}`));
          }
        }

        await op.promise;
        await flushMicrotasks();
        opLog.push(`settle(seq=${op.seq},kind=${op.kind},mode=${mode},stale=${isStale})`);

        if (isStale) {
          expect(store.getState().playthrough?.id ?? null).toBe(
            beforeActiveId,
          );
          expect(store.getState().input).toBe(beforeInput);
          expect(store.getState().oocDirective).toBe(beforeOoc);
        }
      };

      const startImpersonateTracked = (label: string) => {
        const beforeCount = pendingOps.length;
        const promise = store.getState().handleImpersonate();
        if (pendingOps.length > beforeCount) {
          pendingOps[pendingOps.length - 1].promise = promise;
        }
        opLog.push(label);
        return promise;
      };

      const startSendTracked = (label: string) => {
        const beforeCount = pendingOps.length;
        const promise = store.getState().handleSend();
        if (pendingOps.length > beforeCount) {
          pendingOps[pendingOps.length - 1].promise = promise;
        }
        opLog.push(label);
        return promise;
      };

      const startManualTracked = (
        role: "user" | "assistant",
        label: string,
      ) => {
        const beforeCount = pendingOps.length;
        const promise = store.getState().handleInsertManualMessage(role);
        if (pendingOps.length > beforeCount) {
          pendingOps[pendingOps.length - 1].promise = promise;
        }
        opLog.push(label);
        return promise;
      };

      try {
        switchPlaythrough("pt_a", "init");

        for (let step = 0; step < 120; step += 1) {
          if (step === 15) {
            // Explicit ABA re-entry (pt_a -> pt_b -> pt_a) with pending stale promises
            for (const op of pendingOps) {
              if (!op.settled) {
                await settlePendingOp(op, "resolve");
              }
            }
            switchPlaythrough("pt_a", "aba_pre");
            store.getState().setInput("ABA draft on A");
            store.getState().setOocDirective("ABA OOC A");
            forceNoAbortReject = true;
            startImpersonateTracked("aba:impA");
            const staleImpA = pendingOps[pendingOps.length - 1];

            switchPlaythrough("pt_b", "aba_mid");
            store.getState().setInput("ABA turn on B");
            startSendTracked("aba:sendB");
            const staleSendB = pendingOps[pendingOps.length - 1];
            forceNoAbortReject = false;

            switchPlaythrough("pt_a", "aba_return");
            store.getState().setInput("fresh_aba_input");
            store.getState().setOocDirective("fresh_aba_ooc");

            await settlePendingOp(staleImpA, "resolve");
            await settlePendingOp(staleSendB, "resolve");

            expect(store.getState().playthrough?.id).toBe("pt_a");
            expect(store.getState().input).toBe("fresh_aba_input");
            expect(store.getState().oocDirective).toBe("fresh_aba_ooc");
            continue;
          }

          const roll = rng();
          if (roll < 0.14) {
            const text =
              rng() < 0.25 ? "   \t " : `Draft step ${step} (${Math.floor(rng() * 100)})`;
            store.getState().setInput(text);
            opLog.push(`step(${step}):setInput(${text})`);
          } else if (roll < 0.26) {
            const note = rng() < 0.3 ? "" : `OOC step ${step}`;
            store.getState().setOocDirective(note);
            opLog.push(`step(${step}):setOoc(${note})`);
          } else if (roll < 0.38) {
            startImpersonateTracked(`step(${step}):impersonate`);
          } else if (roll < 0.45) {
            store.getState().handleCancelImpersonate();
            await flushMicrotasks();
            opLog.push(`step(${step}):cancelImpersonate`);
          } else if (roll < 0.57) {
            startSendTracked(`step(${step}):send`);
          } else if (roll < 0.63) {
            store.getState().handleCancel();
            await flushMicrotasks();
            opLog.push(`step(${step}):cancelSend`);
          } else if (roll < 0.75) {
            const role = rng() < 0.5 ? "user" : "assistant";
            startManualTracked(role, `step(${step}):manual(${role})`);
          } else if (roll < 0.87) {
            const unsettled = pendingOps.filter((op) => !op.settled);
            if (unsettled.length > 0) {
              const target =
                unsettled[Math.floor(rng() * unsettled.length)];
              const modeRoll = rng();
              const mode =
                modeRoll < 0.55
                  ? "resolve"
                  : modeRoll < 0.8
                    ? "reject"
                    : "abort";
              await settlePendingOp(target, mode);
            } else {
              opLog.push(`step(${step}):settle_noop`);
            }
          } else if (roll < 0.94) {
            vi.advanceTimersByTime(300);
            await flushMicrotasks();
            opLog.push(`step(${step}):advance300`);
          } else {
            const nextPt = PT_IDS[Math.floor(rng() * PT_IDS.length)];
            switchPlaythrough(nextPt, `step(${step})`);
          }
        }

        // Drain all remaining deferreds & timers
        for (const op of pendingOps) {
          if (!op.settled) {
            await settlePendingOp(op, "resolve");
          }
        }
        vi.advanceTimersByTime(300);
        await flushMicrotasks();

        const finalState = store.getState();
        expect(finalState.impersonating).toBe(false);
        expect(finalState.loading).toBe(false);
        expect(finalState.actionLoading).toBe(false);

        const finalSnapshot = {
          activeId: finalState.playthrough?.id ?? null,
          input: finalState.input,
          oocDirective: finalState.oocDirective,
          impersonating: finalState.impersonating,
          loading: finalState.loading,
          actionLoading: finalState.actionLoading,
          choices: finalState.choices,
          failedNotice: finalState.failedNotice,
        };

        store.getState().resetForTests();
        expect(vi.getTimerCount()).toBe(0);

        return { opLog, saveDraftCalls, finalSnapshot };
      } finally {
        store.getState().resetForTests();
        vi.useRealTimers();
      }
    }

    const run1 = await runSoak(1337);
    const run2 = await runSoak(1337);

    expect(run1.opLog).toEqual(run2.opLog);
    expect(run1.saveDraftCalls).toEqual(run2.saveDraftCalls);
    expect(run1.finalSnapshot).toEqual(run2.finalSnapshot);
  });

  it("promptComposerAndConnectedChatPanel_WhitespaceGuardsContinueBridgeImpersonateAndMemoIsolation", async () => {
    // ── Part A: PromptComposer boundary props ──
    const { rerender } = render(
      <PromptComposer
        value={"   \n\t  "}
        onChange={vi.fn()}
        onSend={vi.fn()}
        onCancel={vi.fn()}
        loading={false}
        canContinue={false}
        oocDirective="   "
        onOocDirectiveChange={vi.fn()}
        onImpersonate={vi.fn()}
        onCancelImpersonate={vi.fn()}
        onInsertManualMessage={vi.fn()}
      />,
    );

    expect(
      screen.getByRole("button", { name: /insert message/i }),
    ).toBeDisabled();
    expect(screen.getByRole("button", { name: /^send$/i })).toBeDisabled();

    // Whitespace input with canContinue={true}: Insert still disabled, Continue enabled
    rerender(
      <PromptComposer
        value={"   \n\t  "}
        onChange={vi.fn()}
        onSend={vi.fn()}
        onCancel={vi.fn()}
        loading={false}
        canContinue={true}
        oocDirective="   "
        onOocDirectiveChange={vi.fn()}
        onImpersonate={vi.fn()}
        onCancelImpersonate={vi.fn()}
        onInsertManualMessage={vi.fn()}
      />,
    );

    expect(
      screen.getByRole("button", { name: /insert message/i }),
    ).toBeDisabled();
    const continueBtn = screen.getByRole("button", { name: /^continue$/i });
    expect(continueBtn).not.toBeDisabled();

    // Open OOC with whitespace oocDirective="   ": toggle not active, Clear button rendered
    const oocTogglePartA = screen.getByRole("button", {
      name: /toggle ooc director note/i,
    });
    fireEvent.click(oocTogglePartA);
    expect(oocTogglePartA).not.toHaveAttribute("data-active", "true");
    expect(
      screen.getByRole("button", { name: /clear ooc note/i }),
    ).toBeInTheDocument();

    // Busy with valid text disables Impersonate, Insert message, and Send
    rerender(
      <PromptComposer
        value="Valid text"
        onChange={vi.fn()}
        onSend={vi.fn()}
        onCancel={vi.fn()}
        loading={false}
        busy={true}
        canContinue={false}
        oocDirective="   "
        onOocDirectiveChange={vi.fn()}
        onImpersonate={vi.fn()}
        onCancelImpersonate={vi.fn()}
        onInsertManualMessage={vi.fn()}
      />,
    );

    expect(screen.getByRole("button", { name: /impersonate/i })).toBeDisabled();
    expect(
      screen.getByRole("button", { name: /insert message/i }),
    ).toBeDisabled();
    expect(screen.getByRole("button", { name: /^send$/i })).toBeDisabled();

    cleanup();

    // ── Part B: Connected ChatPanel harness subscribing to createPlaythroughStore ──
    const pt1 = makePlaythrough("play_ui_1");
    pt1.chapters = [
      {
        id: "ch_1",
        name: "Chapter One",
        shortDescription: "Opening",
        fullSummary: "Opening summary",
        turnRange: { start: 1, end: 1 },
        messageIds: [],
        memoryEventIds: [],
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ];
    const pt2 = makePlaythrough("play_ui_2");

    const imp1 = createDeferred<{ draft: string; model?: string }>();
    const imp2 = createDeferred<{ draft: string; model?: string }>();
    let impCallIdx = 0;

    const impersonateTurn = vi.fn(
      (_id: string, _guidance?: string, signal?: AbortSignal) => {
        impCallIdx += 1;
        if (impCallIdx === 1) {
          signal?.addEventListener("abort", () => {
            imp1.reject(makeAbortError());
          });
          return imp1.promise;
        }
        return imp2.promise;
      },
    );

    const insertedUserMsg = makeMessage(
      "msg_ui_manual_user",
      "user",
      "I study the oak door.",
      { turn: 2 },
    );
    const ptAfterManualUser: Playthrough = {
      ...structuredClone(pt1),
      turn: 2,
      messages: [...structuredClone(pt1.messages), insertedUserMsg],
    };
    const insertManualMessage = vi.fn(async () => ({
      state: structuredClone(ptAfterManualUser),
      message: insertedUserMsg,
    }));

    const continueReplyMsg = makeMessage(
      "msg_ui_continue_a2",
      "assistant",
      "Mira drops a tarnished brass key by the threshold.",
      { turn: 2, durationMs: 920 },
    );
    const ptAfterContinue: Playthrough = {
      ...structuredClone(ptAfterManualUser),
      turn: 2,
      messages: [
        ...structuredClone(ptAfterManualUser.messages),
        continueReplyMsg,
      ],
    };

    const sendTurn = vi.fn<PlaythroughStoreDeps["sendTurn"]>();
    sendTurn
      .mockRejectedValueOnce(new Error("Upstream 502"))
      .mockResolvedValueOnce({
        narrative: continueReplyMsg.content,
        state: structuredClone(ptAfterContinue),
        applied: [],
        rejected: [],
        warnings: [],
        tokenUsage: makeTokenUsage(620),
      });

    const saveDraft = vi.fn(async () => ({
      ok: true,
      draftUpdatedAt: "2026-01-01T00:00:10.000Z",
    }));

    const store = createPlaythroughStore({
      impersonateTurn,
      insertManualMessage,
      sendTurn,
      saveDraft,
      getContextUsage: vi.fn(async () => makeTokenUsage(500)),
      draftDebounceMs: 0,
      getDraftStorage: () => null,
    });

    store.getState().resetTurnState(pt1);

    render(<ConnectedChatPanelHarness store={store} />);

    // 1. Open OOC, type directive, collapse -> data-active="true" remains
    const oocToggle = screen.getByRole("button", {
      name: /toggle ooc director note/i,
    });
    fireEvent.click(oocToggle);
    fireEvent.change(screen.getByLabelText(/director \/ ooc note/i), {
      target: { value: "Have Mira drop her key" },
    });
    fireEvent.click(oocToggle);
    expect(screen.queryByLabelText(/director \/ ooc note/i)).toBeNull();
    expect(
      screen.getByRole("button", { name: /toggle ooc director note/i }),
    ).toHaveAttribute("data-active", "true");

    // 2. Click Impersonate (pending) -> Cancel impersonate (Drafting…) renders,
    //    Insert & Send disabled, ChatMessageCard memo preserved (formatDuration not called with 1150)
    vi.mocked(formatDuration).mockClear();
    fireEvent.click(screen.getByRole("button", { name: /impersonate/i }));

    const cancelImpBtn = screen.getByRole("button", {
      name: /cancel impersonate/i,
    });
    expect(cancelImpBtn).toHaveTextContent("Drafting…");
    expect(
      screen.getByRole("button", { name: /insert message/i }),
    ).toBeDisabled();
    expect(screen.getByRole("button", { name: /^continue$/i })).toBeDisabled();

    const calledDurations = vi
      .mocked(formatDuration)
      .mock.calls.map((args) => args[0]);
    expect(calledDurations).not.toContain(1150);

    // 3. Cancel impersonate preserves oocDirective
    await act(async () => {
      fireEvent.click(cancelImpBtn);
      await flushMicrotasks();
    });
    expect(store.getState().impersonating).toBe(false);
    expect(store.getState().oocDirective).toBe("Have Mira drop her key");

    // 4. Impersonate again & resolve -> composer displays draft, sendTurn not called
    fireEvent.click(screen.getByRole("button", { name: /impersonate/i }));
    await act(async () => {
      imp2.resolve({ draft: "I study the oak door." });
      await flushMicrotasks();
    });
    expect(screen.getByPlaceholderText(/plain text is action/i)).toHaveValue(
      "I study the oak door.",
    );
    expect(sendTurn).not.toHaveBeenCalled();

    // 5. Open Insert menu -> Insert as User -> clears composer, flips to enabled Continue, OOC retains data-active="true"
    const insertMenuBtn = screen.getByRole("button", {
      name: /insert message/i,
    });
    fireEvent.pointerDown(insertMenuBtn);
    fireEvent.click(insertMenuBtn);

    const insertAsUser = screen.getByRole("menuitem", {
      name: /insert as user/i,
    });
    await act(async () => {
      fireEvent.click(insertAsUser);
      await flushMicrotasks();
    });

    expect(screen.getByPlaceholderText(/plain text is action/i)).toHaveValue(
      "",
    );
    const enabledContinueBtn = screen.getByRole("button", {
      name: /^continue$/i,
    });
    expect(enabledContinueBtn).not.toBeDisabled();
    expect(
      screen.getByRole("button", { name: /toggle ooc director note/i }),
    ).toHaveAttribute("data-active", "true");

    // 6. Click Continue when sendTurn rejects -> oocDirective & data-active="true" persist
    await act(async () => {
      fireEvent.click(enabledContinueBtn);
      await flushMicrotasks();
    });
    expect(store.getState().oocDirective).toBe("Have Mira drop her key");
    expect(
      screen.getByRole("button", { name: /toggle ooc director note/i }),
    ).toHaveAttribute("data-active", "true");

    // 7. Click Continue again when sendTurn succeeds -> oocDirective clears & data-active is gone
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^continue$/i }));
      await flushMicrotasks();
    });
    expect(store.getState().oocDirective).toBe("");
    expect(
      screen.getByRole("button", { name: /toggle ooc director note/i }),
    ).not.toHaveAttribute("data-active");

    // 8. Viewing archived chapter hides composer; returning shows it; resetTurnState clears OOC
    act(() => {
      store.getState().setViewingChapterId("ch_1");
    });
    expect(screen.queryByRole("button", { name: /impersonate/i })).toBeNull();

    act(() => {
      store.getState().setViewingChapterId(null);
    });
    expect(
      screen.getByRole("button", { name: /impersonate/i }),
    ).toBeInTheDocument();

    act(() => {
      store.getState().setOocDirective("Temporary directive before switch");
      store.getState().resetTurnState(pt2);
    });
    expect(store.getState().oocDirective).toBe("");
  });
});
