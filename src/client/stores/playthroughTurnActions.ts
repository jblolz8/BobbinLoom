import {
  isHeadAssistantMessage,
  retryAnchorMessageId,
} from "../../engine/chapterRevert";
import type { TurnStreamEvent } from "../../engine/turnStreamParser";
import type { ChatMessage, Playthrough } from "../../schemas";
import type { ManualMessageRole, RetryMode } from "../api";
import {
  beginSlotRequest,
  extractRawError,
  isAbortError,
  isImageActionBusy,
  isRequestCurrent,
  resolveContinueTurn,
  type PlaythroughRequestTicket,
} from "../engine/playthroughSession";
import {
  cancelPendingDraftTimer,
  isStructurallyEqual,
  persistDraft,
} from "./playthroughLifecycleActions";
import {
  EMPTY_PATCH_INFO,
  type PlaythroughStoreGet,
  type PlaythroughStoreRuntime,
  type PlaythroughStoreSet,
  type ResolvedPlaythroughStoreDeps,
} from "./playthroughTypes";

/**
 * Detects whether any mid-turn Journal Context or override field
 * (`textProviderId`, `presetId`, `scenarioDescription`, `authorNote`, `lorebookIds`)
 * changed between turn start and the committed server state (e.g. merged by
 * `mergeConcurrentPlaythroughEdits`), meaning `response.tokenUsage` reflects
 * pre-edit settings and `ContextMeter` must refresh.
 */
function didConcurrentJournalContextChange(
  before: Playthrough,
  after: Playthrough,
): boolean {
  if ((before.textProviderId ?? null) !== (after.textProviderId ?? null)) {
    return true;
  }
  if ((before.presetId ?? null) !== (after.presetId ?? null)) {
    return true;
  }
  if ((before.scenarioId ?? null) !== (after.scenarioId ?? null)) {
    return true;
  }
  if ((before.scenarioDescription ?? "") !== (after.scenarioDescription ?? "")) {
    return true;
  }
  if (!isStructurallyEqual(before.authorNote ?? null, after.authorNote ?? null)) {
    return true;
  }
  if (!isStructurallyEqual(before.lorebookIds ?? [], after.lorebookIds ?? [])) {
    return true;
  }
  return false;
}

/**
 * Reuses existing `ChatMessage` object references from `prev` whenever an entry
 * in freshly deserialized `next.messages` has the same ID and identical fields,
 * keeping `React.memo` intact on historical `ChatMessageCard`s across swipe
 * switches and retries.
 */
function preserveUnchangedMessages(
  prev: Playthrough | null,
  next: Playthrough,
): Playthrough {
  if (!prev || prev.id !== next.id || prev.messages.length === 0) {
    return next;
  }
  const prevById = new Map(prev.messages.map((m) => [m.id, m]));
  let reusedAny = false;
  const messages = next.messages.map((msg) => {
    const existing = prevById.get(msg.id);
    if (existing && isStructurallyEqual(existing, msg)) {
      reusedAny = true;
      return existing;
    }
    return msg;
  });
  return reusedAny ? { ...next, messages } : next;
}

export function createPlaythroughTurnActions(
  set: PlaythroughStoreSet,
  get: PlaythroughStoreGet,
  runtime: PlaythroughStoreRuntime,
  deps: ResolvedPlaythroughStoreDeps,
) {
  const readPromptRevisions = () =>
    deps.getPromptConfigRevisions?.() ?? {
      choicesEnabled: deps.getChatPreferences().choicesEnabled,
      providersRevision: 0,
      presetsRevision: 0,
      settingsSavedRevision: 0,
      lorebooksRevision: 0,
      scenariosRevision: 0,
    };

  function didPromptRevisionsChange(
    before: ReturnType<typeof readPromptRevisions>,
    after: ReturnType<typeof readPromptRevisions>,
  ): boolean {
    return (
      before.choicesEnabled !== after.choicesEnabled ||
      before.providersRevision !== after.providersRevision ||
      before.presetsRevision !== after.presetsRevision ||
      before.settingsSavedRevision !== after.settingsSavedRevision ||
      before.lorebooksRevision !== after.lorebooksRevision ||
      (before.scenariosRevision ?? 0) !== (after.scenariosRevision ?? 0)
    );
  }

  function isStoreImageBusy(): boolean {
    const s = get();
    return isImageActionBusy({
      imageGeneratingId: s.imageGeneratingId,
      imagePreviewMessageId: s.imagePreviewMessageId,
      imageDeletingId: s.imageDeletingId,
      imageSaving: s.imageSaving,
      hasImageAbort: runtime.imageAbortController !== null,
    });
  }
  function createStreamForwarder(
    targetPlaythroughId: string,
    ticket: PlaythroughRequestTicket,
  ) {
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

    return { handleStreamEvent, cancelPendingStreamFlush };
  }

  async function handleSend() {
    const state = get();
    const { playthrough, loading, actionLoading, impersonating, input, oocDirective } = state;
    if (!playthrough || loading || actionLoading || impersonating) return;
    const trimmedInput = input.trim();
    const continueTurn = resolveContinueTurn(playthrough.messages);
    const isContinue = !trimmedInput && continueTurn !== null;
    if (!trimmedInput && !isContinue) return;

    const currentInput = trimmedInput
      ? input
      : (continueTurn?.instruction ?? "");
    const trimmedOoc = oocDirective.trim();
    const targetPlaythroughId = playthrough.id;
    const turnStartPlaythrough = playthrough;
    const startRevisions = readPromptRevisions();
    const choicesEnabled = startRevisions.choicesEnabled;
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
    const { handleStreamEvent, cancelPendingStreamFlush } =
      createStreamForwarder(targetPlaythroughId, ticket);

    try {
      const response = await deps.sendTurn(
        targetPlaythroughId,
        currentInput,
        choicesEnabled,
        controller.signal,
        {
          ...(isContinue ? { hideUserMessage: true } : {}),
          ...(trimmedOoc ? { oocDirective: trimmedOoc } : {}),
          onStreamEvent: handleStreamEvent,
        },
      );
      cancelPendingStreamFlush();
      if (!isRequestCurrent(runtime.session, ticket)) return;
      runtime.contextUsageSeq += 1;
      set({
        playthrough: preserveUnchangedMessages(get().playthrough, response.state),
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
        // One-shot OOC clears ONLY after the turn commits; failures/cancels preserve it.
        oocDirective: "",
      });
      if (!isContinue) void persistDraft(deps, targetPlaythroughId, "");
      if (
        didConcurrentJournalContextChange(turnStartPlaythrough, response.state) ||
        didPromptRevisionsChange(startRevisions, readPromptRevisions())
      ) {
        void get().refreshContextUsage(targetPlaythroughId);
      }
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

  async function handleImpersonate() {
    const { playthrough, loading, actionLoading, impersonating, input } = get();
    if (!playthrough || loading || actionLoading || impersonating) return;
    const targetPlaythroughId = playthrough.id;
    const guidance = input.trim() || undefined;
    const ticket = beginSlotRequest(runtime.session, "turn");

    const controller = new AbortController();
    runtime.impersonateAbortController = controller;
    const startTime = performance.now();

    set({
      impersonating: true,
      error: null,
      cancelledNotice: null,
      failedNotice: null,
    });

    try {
      const response = await deps.impersonateTurn(
        targetPlaythroughId,
        guidance,
        controller.signal,
      );
      if (!isRequestCurrent(runtime.session, ticket)) return;
      // Write draft into composer and sync draft storage without auto-sending.
      get().setInput(response.draft);
    } catch (e) {
      if (!isRequestCurrent(runtime.session, ticket)) return;
      if (isAbortError(e) || controller.signal.aborted) {
        return;
      }
      const durationMs = Math.round(performance.now() - startTime);
      set({
        failedNotice: {
          message: "Impersonate failed — your draft was left unchanged.",
          rawError: extractRawError(e),
          durationMs,
        },
      });
    } finally {
      if (runtime.impersonateAbortController === controller) {
        runtime.impersonateAbortController = null;
      }
      if (isRequestCurrent(runtime.session, ticket)) {
        set({ impersonating: false });
      }
    }
  }

  function handleCancelImpersonate() {
    runtime.impersonateAbortController?.abort();
  }

  async function handleInsertManualMessage(
    role: ManualMessageRole,
    explicitContent?: string,
  ) {
    const { playthrough, loading, actionLoading, impersonating, input } = get();
    if (
      !playthrough ||
      loading ||
      actionLoading ||
      impersonating ||
      isStoreImageBusy()
    ) {
      return;
    }
    const isFromComposer = explicitContent === undefined;
    const content = (isFromComposer ? input : explicitContent).trim();
    if (!content) return;

    const targetPlaythroughId = playthrough.id;
    const ticket = beginSlotRequest(runtime.session, "turn");

    if (isFromComposer) {
      cancelPendingDraftTimer(runtime);
    }

    set({
      actionLoading: true,
      error: null,
      cancelledNotice: null,
      failedNotice: null,
    });

    try {
      const response = await deps.insertManualMessage(
        targetPlaythroughId,
        role,
        content,
      );
      if (!isRequestCurrent(runtime.session, ticket)) return;
      set({
        playthrough: preserveUnchangedMessages(get().playthrough, response.state),
        ...(isFromComposer ? { input: "" } : {}),
        choices: [],
        editingMessageId: null,
        editDraft: "",
      });
      if (isFromComposer) {
        void persistDraft(deps, targetPlaythroughId, "");
      }
      get().refreshContextUsage(targetPlaythroughId);
    } catch (e) {
      if (!isRequestCurrent(runtime.session, ticket)) return;
      set({
        error: e instanceof Error ? e.message : "Failed to insert message",
      });
    } finally {
      if (isRequestCurrent(runtime.session, ticket)) {
        set({ actionLoading: false });
      }
    }
  }

  async function runStreamingRetry(target: ChatMessage, mode: RetryMode) {
    const { playthrough, loading, actionLoading, impersonating } = get();
    if (!playthrough || loading || actionLoading || impersonating || isStoreImageBusy()) return;
    const targetPlaythroughId = playthrough.id;
    const turnStartPlaythrough = playthrough;
    const startRevisions = readPromptRevisions();
    const choicesEnabled = startRevisions.choicesEnabled;
    const beforeSwipeCount =
      playthrough.headSwipeState?.messageId === target.id
        ? playthrough.headSwipeState.candidates.length
        : 1;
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
    const { handleStreamEvent, cancelPendingStreamFlush } =
      createStreamForwarder(targetPlaythroughId, ticket);

    try {
      const response = await deps.retryTurnStream(
        targetPlaythroughId,
        target.id,
        choicesEnabled,
        handleStreamEvent,
        controller.signal,
        mode,
      );
      cancelPendingStreamFlush();
      if (!isRequestCurrent(runtime.session, ticket)) return;
      runtime.contextUsageSeq += 1;
      set({
        playthrough: preserveUnchangedMessages(get().playthrough, response.state),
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
        editingMessageId: null,
        editDraft: "",
      });
      if (
        didConcurrentJournalContextChange(turnStartPlaythrough, response.state) ||
        didPromptRevisionsChange(startRevisions, readPromptRevisions())
      ) {
        void get().refreshContextUsage(targetPlaythroughId);
      }
      void get().maybeAutoGenerateImage(
        response.state.messages[response.state.messages.length - 1],
        targetPlaythroughId,
        ticket.sessionEpoch,
      );
    } catch (e) {
      cancelPendingStreamFlush();
      if (!isRequestCurrent(runtime.session, ticket)) return;
      const durationMs = Math.round(performance.now() - startTime);
      if (isAbortError(e) || controller.signal.aborted) {
        let latest: Playthrough | null = null;
        try {
          latest = await deps.getPlaythrough(targetPlaythroughId);
        } catch {
          latest = null;
        }
        if (!isRequestCurrent(runtime.session, ticket)) return;
        const landedBeforeCancel =
          mode === "swipe"
            ? Boolean(
                latest &&
                  latest.headSwipeState?.messageId === target.id &&
                  latest.headSwipeState.candidates.length > beforeSwipeCount,
              )
            : Boolean(
                latest &&
                  !latest.messages.some((message) => message.id === target.id),
              );
        if (latest && landedBeforeCancel) {
          const headMsg = latest.messages[latest.messages.length - 1];
          const activeSwipeChoices =
            latest.headSwipeState &&
            latest.headSwipeState.messageId === headMsg?.id
              ? (latest.headSwipeState.candidates[
                  latest.headSwipeState.activeIndex
                ]?.choices ?? [])
              : [];
          set({
            playthrough: preserveUnchangedMessages(get().playthrough, latest),
            choices: activeSwipeChoices,
            lastPatchInfo: headMsg?.patchInfo ?? EMPTY_PATCH_INFO,
            cancelledNotice:
              "The retry finished before the cancel landed — the story already has the new response.",
            failedNotice: null,
          });
          get().refreshContextUsage(targetPlaythroughId);
        } else {
          set({
            cancelledNotice:
              mode === "swipe"
                ? "Swipe cancelled — existing takes are unchanged."
                : "Retry cancelled — nothing was deleted.",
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
      cancelPendingStreamFlush();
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

  async function startRetry() {
    const { retryTarget } = get();
    if (!retryTarget) return;
    await runStreamingRetry(retryTarget, "replace");
  }

  async function handleRetryRequest(msg: ChatMessage) {
    const { playthrough, loading, actionLoading, impersonating } = get();
    if (!playthrough || loading || actionLoading || impersonating || isStoreImageBusy()) return;
    if (retryAnchorMessageId(playthrough, msg.id) === null) return;
    if (isHeadAssistantMessage(playthrough, msg.id)) {
      await runStreamingRetry(msg, "swipe");
      return;
    }
    set({ retryTarget: msg });
  }

  async function handleGenerateNextSwipe(msg: ChatMessage) {
    const { playthrough, loading, actionLoading, impersonating } = get();
    if (!playthrough || loading || actionLoading || impersonating || isStoreImageBusy()) return;
    if (
      !isHeadAssistantMessage(playthrough, msg.id) ||
      retryAnchorMessageId(playthrough, msg.id) === null
    ) {
      return;
    }
    await runStreamingRetry(msg, "swipe");
  }

  async function handleSelectSwipe(messageId: string, index: number) {
    const { playthrough, loading, actionLoading, impersonating } = get();
    if (!playthrough || loading || actionLoading || impersonating || isStoreImageBusy()) return;
    const targetPlaythroughId = playthrough.id;
    const ticket = beginSlotRequest(runtime.session, "turn");

    set({
      actionLoading: true,
      error: null,
      editingMessageId: null,
      editDraft: "",
    });

    try {
      const response = await deps.selectHeadSwipe(
        targetPlaythroughId,
        messageId,
        index,
      );
      if (!isRequestCurrent(runtime.session, ticket)) return;
      const headMsg =
        response.state.messages[response.state.messages.length - 1];
      set({
        playthrough: preserveUnchangedMessages(get().playthrough, response.state),
        choices: response.choices ?? [],
        lastPatchInfo: headMsg?.patchInfo ?? EMPTY_PATCH_INFO,
      });
      get().refreshContextUsage(targetPlaythroughId);
    } catch (e) {
      if (!isRequestCurrent(runtime.session, ticket)) return;
      set({
        error: e instanceof Error ? e.message : "Failed to switch swipe",
      });
    } finally {
      if (isRequestCurrent(runtime.session, ticket)) {
        set({ actionLoading: false });
      }
    }
  }

  return {
    handleSend,
    handleCancel,
    handleImpersonate,
    handleCancelImpersonate,
    handleInsertManualMessage,
    startRetry,
    handleRetryRequest,
    handleGenerateNextSwipe,
    handleSelectSwipe,
  };
}
