import { toRevertRequestAnchor } from "../../engine/chapterRevert";
import type { Playthrough } from "../../schemas";
import type { TokenUsage, WorldStateAction } from "../api";
import {
  advancePlaythroughSession,
  beginPlaythroughLoad,
  beginSlotRequest,
  extractRawError,
  isLoadCurrent,
  isRequestCurrent,
  resolveDraft,
  resolveDraftToFlushOnSwitch,
  writeLocalDraft,
} from "../engine/playthroughSession";
import {
  EMPTY_PATCH_INFO,
  type PlaythroughStoreDeps,
  type PlaythroughStoreGet,
  type PlaythroughStoreRuntime,
  type PlaythroughStoreSet,
} from "./playthroughTypes";

/**
 * Ordered cheap-to-heavy so `didPromptContextChange` short-circuits on small
 * prompt fields (`scenarioDescription`, `authorNote`, `lorebookIds`, etc.)
 * before traversing larger arrays (`memoryEvents`, `messages`).
 */
const PROMPT_CONTEXT_KEYS = [
  "textProviderId",
  "presetId",
  "scenarioId",
  "scenarioDescription",
  "authorNote",
  "lorebookIds",
  "activeCharacters",
  "worldState",
  "inventory",
  "itemCatalog",
  "playerCharacter",
  "storyMetaSummaries",
  "chapters",
  "characters",
  "characterTemplates",
  "memoryLayers",
  "memoryEvents",
  "messages",
] as const;

const IGNORED_MEMORY_KEYS = new Set(["embedding", "embeddingModel"]);
const IGNORED_MESSAGE_KEYS = new Set(["images"]);

export function isStructurallyEqual(
  a: unknown,
  b: unknown,
  ignoredKeys?: ReadonlySet<string>,
): boolean {
  if (Object.is(a, b)) return true;
  if (a === null || b === null || a === undefined || b === undefined) {
    return a === b;
  }
  if (typeof a !== "object" || typeof b !== "object") return false;

  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b)) return false;
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!isStructurallyEqual(a[i], b[i], ignoredKeys)) return false;
    }
    return true;
  }

  const objA = a as Record<string, unknown>;
  const objB = b as Record<string, unknown>;
  const keysA = Object.keys(objA);
  const keysB = Object.keys(objB);

  for (let i = 0; i < keysA.length; i += 1) {
    const k = keysA[i];
    if (ignoredKeys?.has(k)) continue;
    const valA = objA[k];
    const valB = objB[k];
    if (valA === undefined && valB === undefined) continue;
    if (!isStructurallyEqual(valA, valB, ignoredKeys)) return false;
  }
  for (let i = 0; i < keysB.length; i += 1) {
    const k = keysB[i];
    if (ignoredKeys?.has(k)) continue;
    if (objA[k] === undefined && objB[k] !== undefined) return false;
  }
  return true;
}

/**
 * Pure check determining whether a same-playthrough update altered any field
 * read by `assembleTurnPrompt`. Uses O(1) reference short-circuiting first,
 * then zero-allocation structural equality (ignoring heavy non-prompt fields
 * like float `embedding` vectors and message `images` provenance blobs) so
 * non-prompt updates (`cover`, `galleryImages`, `tags`) never stall the UI or
 * trigger redundant `/context-usage` polls.
 */
export function didPromptContextChange(
  prev: Playthrough | null,
  next: Playthrough,
): boolean {
  if (!prev || prev.id !== next.id) return false;
  for (const key of PROMPT_CONTEXT_KEYS) {
    const prevVal = prev[key];
    const nextVal = next[key];
    if (prevVal === nextVal) continue;
    if (
      (key === "textProviderId" ||
        key === "presetId" ||
        key === "scenarioId") &&
      (prevVal ?? null) === (nextVal ?? null)
    ) {
      continue;
    }
    const ignored =
      key === "memoryEvents" || key === "memoryLayers"
        ? IGNORED_MEMORY_KEYS
        : key === "messages"
          ? IGNORED_MESSAGE_KEYS
          : undefined;
    if (!isStructurallyEqual(prevVal, nextVal, ignored)) {
      return true;
    }
  }
  return false;
}

export function cancelPendingDraftTimer(runtime: PlaythroughStoreRuntime): void {
  if (runtime.draftFlushTimer !== null) {
    clearTimeout(runtime.draftFlushTimer);
    runtime.draftFlushTimer = null;
  }
}

export async function persistDraft(
  deps: PlaythroughStoreDeps,
  playthroughId: string,
  text: string,
): Promise<void> {
  writeLocalDraft(playthroughId, text, deps.getDraftStorage(), deps.now());
  try {
    await deps.saveDraft(playthroughId, text);
  } catch {
    /* server copy optional — local copy survives */
  }
}

export function createPlaythroughLifecycleActions(
  set: PlaythroughStoreSet,
  get: PlaythroughStoreGet,
  runtime: PlaythroughStoreRuntime,
  deps: PlaythroughStoreDeps,
) {
  function clearTransientViewState(options?: { clearTokenUsage?: boolean }) {
    set({
      viewingChapterId: null,
      editingMessageId: null,
      editDraft: "",
      retryTarget: null,
      truncateTarget: null,
      revertTarget: null,
      branchTarget: null,
      resummarizingChapterId: null,
      imagePromptRequest: null,
      imagePromptError: null,
      cancelledNotice: null,
      failedNotice: null,
      rawInput: null,
      rawOutput: null,
      ...(options?.clearTokenUsage ? { tokenUsage: null } : {}),
    });
    if (options?.clearTokenUsage) {
      runtime.contextUsageSeq += 1;
    }
  }

  /** Abort all in-flight turn/image controllers and clear transient loading state (`BUG-059`). */
  function abortAndClearInFlight() {
    const turnController = runtime.turnAbortController;
    runtime.turnAbortController = null;
    turnController?.abort();

    const impersonateController = runtime.impersonateAbortController;
    runtime.impersonateAbortController = null;
    impersonateController?.abort();

    const imgController = runtime.imageAbortController;
    runtime.imageAbortController = null;
    imgController?.abort();

    runtime.externalActionCount = 0;
    get().stopImageProgress();
    set({
      loading: false,
      impersonating: false,
      streamingTurn: null,
      sendingMessage: null,
      retryingTarget: null,
      actionLoading: false,
      resummarizingChapterId: null,
      imageGeneratingId: null,
      imagePreviewMessageId: null,
      imagePromptStartedAt: null,
      imageGeneratingStartedAt: null,
      imageDeletingId: null,
      deleteImageTarget: null,
      retryImageTarget: null,
      imageRequestEditor: null,
      imageSaving: false,
      imagePromptError: null,
    });
  }

  function refreshContextUsage(playthroughId: string) {
    const seq = ++runtime.contextUsageSeq;
    const choicesEnabled = deps.getChatPreferences().choicesEnabled;
    void deps
      .getContextUsage(playthroughId, choicesEnabled)
      .then((usage) => {
        if (
          runtime.session.activePlaythroughId !== playthroughId ||
          runtime.contextUsageSeq !== seq
        ) {
          return;
        }
        set({ tokenUsage: usage });
      })
      .catch(() => {
        /* meter keeps last known value on failure */
      });
  }

  function resetTurnState(
    newPlaythrough: Playthrough | null,
    initialChoices: string[] = [],
    options?: {
      skipDraftFlush?: boolean;
      initialTokenUsage?: TokenUsage | null;
      initialRawInput?: string | null;
      initialRawOutput?: string | null;
    },
  ) {
    cancelPendingDraftTimer(runtime);
    const prev = get();
    const oldId = runtime.session.activePlaythroughId;
    const nextId = newPlaythrough?.id ?? null;
    if (oldId && oldId !== nextId) {
      const draftToFlush = resolveDraftToFlushOnSwitch({
        input: prev.input,
        sendingMessage: prev.sendingMessage,
        loading: prev.loading,
        skipDraftFlush: options?.skipDraftFlush,
      });
      if (draftToFlush !== null) {
        void persistDraft(deps, oldId, draftToFlush);
      }
    }

    beginPlaythroughLoad(runtime.session);
    advancePlaythroughSession(runtime.session, nextId);
    abortAndClearInFlight();

    const lastPatched = newPlaythrough
      ? [...(newPlaythrough.messages ?? [])]
          .reverse()
          .find((m) => m.role === "assistant" && m.patchInfo)
      : undefined;

    let nextInput = "";
    if (newPlaythrough) {
      const { text, localWins } = resolveDraft(
        newPlaythrough,
        deps.getDraftStorage(),
      );
      nextInput = text;
      if (localWins && text && text !== newPlaythrough.draft) {
        void persistDraft(deps, newPlaythrough.id, text);
      }
    }

    const hydratedChoices =
      initialChoices.length > 0
        ? initialChoices
        : (newPlaythrough?.headSwipeState?.candidates[
            newPlaythrough.headSwipeState.activeIndex
          ]?.choices ?? []);

    set({
      playthrough: newPlaythrough,
      loadingPlaythrough: false,
      choices: hydratedChoices,
      error: null,
      lastPatchInfo: lastPatched?.patchInfo ?? EMPTY_PATCH_INFO,
      input: nextInput,
      oocDirective: "",
    });
    const hasInitialTokenUsage = options?.initialTokenUsage != null;
    clearTransientViewState({
      clearTokenUsage: oldId !== nextId && !hasInitialTokenUsage,
    });
    if (
      hasInitialTokenUsage ||
      options?.initialRawInput !== undefined ||
      options?.initialRawOutput !== undefined
    ) {
      if (hasInitialTokenUsage) {
        runtime.contextUsageSeq += 1;
      }
      set({
        ...(hasInitialTokenUsage
          ? { tokenUsage: options.initialTokenUsage ?? null }
          : {}),
        ...(options?.initialRawInput !== undefined
          ? { rawInput: options.initialRawInput ?? null }
          : {}),
        ...(options?.initialRawOutput !== undefined
          ? { rawOutput: options.initialRawOutput ?? null }
          : {}),
      });
    }

    if (newPlaythrough && oldId !== nextId && !hasInitialTokenUsage) {
      refreshContextUsage(newPlaythrough.id);
    }
  }

  /** Guarded same-playthrough state updater exposed to views (`BUG-059`). */
  function setPlaythrough(
    updater:
      | Playthrough
      | null
      | ((prev: Playthrough | null) => Playthrough | null),
    options?: { skipContextRefresh?: boolean },
  ) {
    let refreshId: string | null = null;
    set((state) => {
      const next =
        typeof updater === "function" ? updater(state.playthrough) : updater;
      if (next === null) return state;
      if (
        runtime.session.activePlaythroughId !== null &&
        next.id !== runtime.session.activePlaythroughId
      ) {
        return state;
      }
      if (
        !options?.skipContextRefresh &&
        didPromptContextChange(state.playthrough, next)
      ) {
        refreshId = next.id;
      }
      return { playthrough: next };
    });
    if (refreshId) {
      refreshContextUsage(refreshId);
    }
  }

  function setInput(val: string) {
    set({ input: val });
    cancelPendingDraftTimer(runtime);
    const activeId = runtime.session.activePlaythroughId;
    if (!activeId || get().loading) return;
    if (deps.draftDebounceMs <= 0) {
      void persistDraft(deps, activeId, val);
      return;
    }
    runtime.draftFlushTimer = setTimeout(() => {
      runtime.draftFlushTimer = null;
      if (runtime.session.activePlaythroughId === activeId && !get().loading) {
        void persistDraft(deps, activeId, get().input);
      }
    }, deps.draftDebounceMs);
  }

  async function loadPlaythrough(
    id: string,
    options?: { skipDraftFlush?: boolean },
  ): Promise<Playthrough | null> {
    const loadSeq = beginPlaythroughLoad(runtime.session);
    set({ loadingPlaythrough: true, error: null });
    try {
      const found = await deps.getPlaythrough(id);
      if (!isLoadCurrent(runtime.session, loadSeq)) return null;
      if (found) {
        resetTurnState(found, [], {
          skipDraftFlush: options?.skipDraftFlush,
        });
        return found;
      }
      set({ loadingPlaythrough: false });
      return null;
    } catch (e) {
      if (!isLoadCurrent(runtime.session, loadSeq)) return null;
      set({
        loadingPlaythrough: false,
        error: e instanceof Error ? e.message : String(e),
      });
      return null;
    }
  }

  function startEdit(message: { id: string; content: string }) {
    set({ editingMessageId: message.id, editDraft: message.content });
  }

  function cancelEdit() {
    set({ editingMessageId: null, editDraft: "" });
  }

  function cancelAndFenceImpersonate() {
    if (!runtime.impersonateAbortController && !get().impersonating) return;
    const impersonateController = runtime.impersonateAbortController;
    runtime.impersonateAbortController = null;
    impersonateController?.abort();
    beginSlotRequest(runtime.session, "turn");
    set({ impersonating: false });
  }

  async function saveEdit() {
    const { playthrough, editingMessageId, editDraft, actionLoading } = get();
    if (!playthrough || !editingMessageId || actionLoading) return;
    cancelAndFenceImpersonate();
    const targetPlaythroughId = playthrough.id;
    const ticket = beginSlotRequest(runtime.session, "action");
    set({ actionLoading: true, error: null });
    try {
      const updated = await deps.editMessage(
        targetPlaythroughId,
        editingMessageId,
        editDraft,
      );
      if (!isRequestCurrent(runtime.session, ticket)) return;
      set({ playthrough: updated });
      cancelEdit();
      refreshContextUsage(updated.id);
    } catch (e) {
      if (!isRequestCurrent(runtime.session, ticket)) return;
      set({ error: e instanceof Error ? e.message : String(e) });
    } finally {
      if (isRequestCurrent(runtime.session, ticket)) {
        set({ actionLoading: false });
      }
    }
  }

  async function confirmTruncate() {
    const { playthrough, truncateTarget, actionLoading } = get();
    if (!playthrough || !truncateTarget || actionLoading) return;
    cancelAndFenceImpersonate();
    const targetPlaythroughId = playthrough.id;
    const ticket = beginSlotRequest(runtime.session, "action");
    set({
      actionLoading: true,
      error: null,
      failedNotice: null,
      cancelledNotice: null,
    });
    try {
      const updated = await deps.truncatePlaythrough(
        targetPlaythroughId,
        truncateTarget.id,
      );
      if (!isRequestCurrent(runtime.session, ticket)) return;
      set({
        playthrough: updated,
        choices: [],
        lastPatchInfo: EMPTY_PATCH_INFO,
      });
      clearTransientViewState();
      refreshContextUsage(updated.id);
    } catch (e) {
      if (!isRequestCurrent(runtime.session, ticket)) return;
      set({
        truncateTarget: null,
        failedNotice: {
          message: "Delete up to here failed — nothing was changed.",
          rawError: extractRawError(e),
        },
      });
    } finally {
      if (isRequestCurrent(runtime.session, ticket)) {
        set({ actionLoading: false });
      }
    }
  }

  async function confirmRevert() {
    const { playthrough, revertTarget, actionLoading } = get();
    if (!playthrough || !revertTarget || actionLoading) return;
    cancelAndFenceImpersonate();
    const targetPlaythroughId = playthrough.id;
    const ticket = beginSlotRequest(runtime.session, "action");
    set({
      actionLoading: true,
      error: null,
      failedNotice: null,
      cancelledNotice: null,
    });
    try {
      const updated = await deps.revertToAnchor(
        targetPlaythroughId,
        toRevertRequestAnchor(revertTarget),
      );
      if (!isRequestCurrent(runtime.session, ticket)) return;
      set({
        playthrough: updated,
        choices: [],
        lastPatchInfo: EMPTY_PATCH_INFO,
      });
      clearTransientViewState();
      refreshContextUsage(updated.id);
    } catch (e) {
      if (!isRequestCurrent(runtime.session, ticket)) return;
      set({
        revertTarget: null,
        failedNotice: {
          message: "Revert failed — nothing was changed.",
          rawError: extractRawError(e),
        },
      });
    } finally {
      if (isRequestCurrent(runtime.session, ticket)) {
        set({ actionLoading: false });
      }
    }
  }

  async function confirmBranch(
    branchName?: string,
  ): Promise<Playthrough | null> {
    const { playthrough, branchTarget, actionLoading } = get();
    if (!playthrough || !branchTarget || actionLoading) return null;
    cancelAndFenceImpersonate();
    const targetPlaythroughId = playthrough.id;
    const ticket = beginSlotRequest(runtime.session, "action");
    set({ actionLoading: true, error: null });
    try {
      const branched = await deps.branchPlaythrough(
        targetPlaythroughId,
        branchTarget.id,
        branchName,
      );
      if (!isRequestCurrent(runtime.session, ticket)) return null;
      set({ branchTarget: null });
      resetTurnState(branched);
      return branched;
    } catch (e) {
      if (!isRequestCurrent(runtime.session, ticket)) return null;
      set({
        branchTarget: null,
        failedNotice: {
          message: "Branch failed — nothing was changed.",
          rawError: extractRawError(e),
        },
      });
      return null;
    } finally {
      if (isRequestCurrent(runtime.session, ticket)) {
        set({ actionLoading: false });
      }
    }
  }

  async function handleResummarizeChapter(chapterId: string) {
    const { playthrough, actionLoading } = get();
    if (!playthrough || actionLoading) return;
    const targetPlaythroughId = playthrough.id;
    const ticket = beginSlotRequest(runtime.session, "action");
    set({
      actionLoading: true,
      error: null,
      resummarizingChapterId: chapterId,
    });
    try {
      const updated = await deps.resummarizeChapter(
        targetPlaythroughId,
        chapterId,
      );
      if (!isRequestCurrent(runtime.session, ticket)) return;
      set({ playthrough: updated });
      refreshContextUsage(updated.id);
    } catch (e) {
      if (!isRequestCurrent(runtime.session, ticket)) return;
      set({ error: e instanceof Error ? e.message : String(e) });
    } finally {
      if (isRequestCurrent(runtime.session, ticket)) {
        set({ actionLoading: false, resummarizingChapterId: null });
      }
    }
  }

  async function handleWorldStateAction(
    worldStateId: string,
    action: WorldStateAction,
    name?: string,
    description?: string,
  ): Promise<string | null> {
    const { playthrough, actionLoading } = get();
    if (!playthrough || actionLoading) return "Another action is in progress.";
    const targetPlaythroughId = playthrough.id;
    const ticket = beginSlotRequest(runtime.session, "action");
    set({ actionLoading: true, error: null });
    try {
      const updated = await deps.worldStateAction(
        targetPlaythroughId,
        worldStateId,
        action,
        name,
        description,
      );
      if (!isRequestCurrent(runtime.session, ticket)) return null;
      set({ playthrough: updated });
      refreshContextUsage(updated.id);
      return null;
    } catch (e) {
      if (!isRequestCurrent(runtime.session, ticket)) return null;
      const msg = e instanceof Error ? e.message : String(e);
      set({ error: msg });
      return msg;
    } finally {
      if (isRequestCurrent(runtime.session, ticket)) {
        set({ actionLoading: false });
      }
    }
  }

  async function runExternalAction<T>(task: () => Promise<T>): Promise<T> {
    const startEpoch = runtime.session.sessionEpoch;
    runtime.externalActionCount += 1;
    set({ actionLoading: true });
    try {
      return await task();
    } finally {
      if (runtime.session.sessionEpoch === startEpoch) {
        runtime.externalActionCount = Math.max(
          0,
          runtime.externalActionCount - 1,
        );
        if (runtime.externalActionCount === 0) {
          set({ actionLoading: false });
        }
      }
    }
  }

  return {
    setPlaythrough,
    setInput,
    loadPlaythrough,
    resetTurnState,
    refreshContextUsage,
    startEdit,
    cancelEdit,
    saveEdit,
    confirmTruncate,
    confirmRevert,
    confirmBranch,
    handleResummarizeChapter,
    handleWorldStateAction,
    runExternalAction,
    abortAndClearInFlight,
  };
}
