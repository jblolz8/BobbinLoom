import type { TurnStreamEvent } from "../../engine/turnStreamParser";
import type { Playthrough } from "../../schemas";
import {
  beginSlotRequest,
  extractRawError,
  isAbortError,
  isRequestCurrent,
  resolveContinueTurn,
} from "../engine/playthroughSession";
import {
  cancelPendingDraftTimer,
  persistDraft,
} from "./playthroughLifecycleActions";
import type {
  PlaythroughStoreDeps,
  PlaythroughStoreGet,
  PlaythroughStoreRuntime,
  PlaythroughStoreSet,
} from "./playthroughTypes";

export function createPlaythroughTurnActions(
  set: PlaythroughStoreSet,
  get: PlaythroughStoreGet,
  runtime: PlaythroughStoreRuntime,
  deps: PlaythroughStoreDeps,
) {
  async function handleSend() {
    const state = get();
    const { playthrough, loading, actionLoading, input } = state;
    if (!playthrough || loading || actionLoading) return;
    const trimmedInput = input.trim();
    const continueTurn = resolveContinueTurn(playthrough.messages);
    const isContinue = !trimmedInput && continueTurn !== null;
    if (!trimmedInput && !isContinue) return;

    const currentInput = trimmedInput
      ? input
      : (continueTurn?.instruction ?? "");
    const targetPlaythroughId = playthrough.id;
    const choicesEnabled = deps.getChatPreferences().choicesEnabled;
    const ticket = beginSlotRequest(runtime.session, "turn");

    cancelPendingDraftTimer(runtime);
    set({
      input: "",
      sendingMessage: trimmedInput ? currentInput : null,
      loading: true,
      streamingTurn: null,
      error: null,
      cancelledNotice: null,
      failedNotice: null,
    });

    const controller = new AbortController();
    runtime.turnAbortController = controller;
    const startTime = performance.now();

    const pendingDeltas: string[] = [];
    let rafHandle: number | null = null;

    const cancelPendingStreamFlush = () => {
      if (rafHandle !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafHandle);
      }
      rafHandle = null;
      pendingDeltas.length = 0;
    };

    const flushPendingDeltas = () => {
      rafHandle = null;
      if (pendingDeltas.length === 0) return;
      const combined = pendingDeltas.join("");
      pendingDeltas.length = 0;
      if (!isRequestCurrent(runtime.session, ticket)) return;
      set((prev) => {
        const current = prev.streamingTurn ?? {
          targetPlaythroughId,
          sessionEpoch: ticket.sessionEpoch,
          narrative: "",
          thinking: false,
        };
        return {
          streamingTurn: {
            ...current,
            thinking: false,
            narrative: current.narrative + combined,
          },
        };
      });
    };

    const handleStreamEvent = (event: TurnStreamEvent) => {
      if (!isRequestCurrent(runtime.session, ticket)) return;
      if (event.type === "thinking") {
        if (pendingDeltas.length > 0) return;
        set((prev) => {
          const current = prev.streamingTurn ?? {
            targetPlaythroughId,
            sessionEpoch: ticket.sessionEpoch,
            narrative: "",
            thinking: false,
          };
          if (current.narrative.length > 0 || current.thinking) {
            return prev;
          }
          return {
            streamingTurn: { ...current, thinking: true },
          };
        });
        return;
      }

      pendingDeltas.push(event.delta);
      if (typeof requestAnimationFrame === "function") {
        if (rafHandle === null) {
          rafHandle = requestAnimationFrame(flushPendingDeltas);
        }
      } else {
        flushPendingDeltas();
      }
    };

    try {
      const response = await deps.sendTurn(
        targetPlaythroughId,
        currentInput,
        choicesEnabled,
        controller.signal,
        {
          ...(isContinue ? { hideUserMessage: true } : {}),
          onStreamEvent: handleStreamEvent,
        },
      );
      cancelPendingStreamFlush();
      if (!isRequestCurrent(runtime.session, ticket)) return;
      set({
        playthrough: response.state,
        choices: response.choices ?? [],
        lastPatchInfo: {
          applied: response.applied,
          rejected: response.rejected,
          warnings: response.warnings,
        },
        tokenUsage: response.tokenUsage ?? null,
        rawInput: response.rawInput ?? null,
        rawOutput: response.rawOutput ?? null,
        streamingTurn: null,
      });
      if (!isContinue) void persistDraft(deps, targetPlaythroughId, "");
      void get().maybeAutoGenerateImage(
        response.state.messages[response.state.messages.length - 1],
        targetPlaythroughId,
        ticket.sessionEpoch,
      );
    } catch (e) {
      cancelPendingStreamFlush();
      if (!isRequestCurrent(runtime.session, ticket)) return;
      const durationMs = Math.round(performance.now() - startTime);
      if (!isContinue) set({ input: currentInput });
      if (isAbortError(e) || controller.signal.aborted) {
        set({
          cancelledNotice: isContinue
            ? "Response cancelled."
            : "Response cancelled — message restored to input.",
          failedNotice: null,
        });
      } else {
        set({
          failedNotice: {
            message: isContinue
              ? "Continue failed — nothing was sent."
              : "Generation failed — your message was restored to the input box.",
            rawError: extractRawError(e),
            durationMs,
          },
        });
      }
    } finally {
      cancelPendingStreamFlush();
      if (runtime.turnAbortController === controller) {
        runtime.turnAbortController = null;
      }
      if (isRequestCurrent(runtime.session, ticket)) {
        set({
          loading: false,
          streamingTurn: null,
          sendingMessage: null,
        });
      }
    }
  }

  function handleCancel() {
    runtime.turnAbortController?.abort();
  }

  async function startRetry() {
    const { playthrough, retryTarget, loading } = get();
    if (!playthrough || !retryTarget || loading) return;
    const target = retryTarget;
    const targetPlaythroughId = playthrough.id;
    const choicesEnabled = deps.getChatPreferences().choicesEnabled;
    const ticket = beginSlotRequest(runtime.session, "turn");

    set({
      retryTarget: null,
      loading: true,
      streamingTurn: null,
      retryingTarget: { messageId: target.id },
      error: null,
      failedNotice: null,
      cancelledNotice: null,
    });

    const controller = new AbortController();
    runtime.turnAbortController = controller;
    const startTime = performance.now();

    try {
      const response = await deps.retryTurn(
        targetPlaythroughId,
        target.id,
        choicesEnabled,
        controller.signal,
      );
      if (!isRequestCurrent(runtime.session, ticket)) return;
      set({
        playthrough: response.state,
        choices: response.choices ?? [],
        lastPatchInfo: {
          applied: response.applied,
          rejected: response.rejected,
          warnings: response.warnings,
        },
        tokenUsage: response.tokenUsage ?? null,
        rawInput: response.rawInput ?? null,
        rawOutput: response.rawOutput ?? null,
        editingMessageId: null,
        editDraft: "",
      });
      void get().maybeAutoGenerateImage(
        response.state.messages[response.state.messages.length - 1],
        targetPlaythroughId,
        ticket.sessionEpoch,
      );
    } catch (e) {
      if (!isRequestCurrent(runtime.session, ticket)) return;
      const durationMs = Math.round(performance.now() - startTime);
      if (isAbortError(e)) {
        let latest: Playthrough | null = null;
        try {
          latest = await deps.getPlaythrough(targetPlaythroughId);
        } catch {
          latest = null;
        }
        if (!isRequestCurrent(runtime.session, ticket)) return;
        if (
          latest &&
          !latest.messages.some((message) => message.id === target.id)
        ) {
          set({
            playthrough: latest,
            cancelledNotice:
              "The retry finished before the cancel landed — the story already has the new response.",
            failedNotice: null,
          });
        } else {
          set({
            cancelledNotice: "Retry cancelled — nothing was deleted.",
            failedNotice: null,
          });
        }
      } else {
        set({
          failedNotice: {
            message: "Retry failed — the response is unchanged.",
            rawError: extractRawError(e),
            durationMs,
          },
        });
      }
    } finally {
      if (runtime.turnAbortController === controller) {
        runtime.turnAbortController = null;
      }
      if (isRequestCurrent(runtime.session, ticket)) {
        set({
          retryingTarget: null,
          streamingTurn: null,
          loading: false,
        });
      }
    }
  }

  return {
    handleSend,
    handleCancel,
    startRetry,
  };
}
