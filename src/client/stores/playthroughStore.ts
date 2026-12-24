import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";
import {
  branchPlaythrough,
  deleteMessageImage,
  editMessage,
  fetchImageProgress,
  generateMessageImage,
  getContextUsage,
  getPlaythrough,
  impersonateTurn,
  insertManualMessage,
  listProviderConnections,
  previewImagePrompt,
  resummarizeChapter,
  retryTurn,
  retryTurnStream,
  revertToAnchor,
  saveDraft,
  saveMessageImageRequest,
  selectHeadSwipe,
  sendTurn,
  truncatePlaythrough,
  worldStateAction,
} from "../api";
import {
  advancePlaythroughSession,
  beginPlaythroughLoad,
  createPlaythroughSession,
  defaultDraftStorage,
} from "../engine/playthroughSession";
import { createPlaythroughImageActions } from "./playthroughImageActions";
import {
  cancelPendingDraftTimer,
  createPlaythroughLifecycleActions,
} from "./playthroughLifecycleActions";
import { createPlaythroughTurnActions } from "./playthroughTurnActions";
import {
  EMPTY_PATCH_INFO,
  type PlaythroughStoreData,
  type PlaythroughStoreDeps,
  type PlaythroughStoreRuntime,
  type PlaythroughStoreState,
  type ResolvedPlaythroughStoreDeps,
} from "./playthroughTypes";
import { preferencesStore } from "./preferencesStore";

const IMAGE_PROGRESS_POLL_MS = 700;
const DRAFT_DEBOUNCE_MS = 300;

const DEFAULT_DATA: PlaythroughStoreData = {
  playthrough: null,
  loadingPlaythrough: false,
  input: "",
  oocDirective: "",
  impersonating: false,
  choices: [],
  loading: false,
  streamingTurn: null,
  error: null,
  lastPatchInfo: EMPTY_PATCH_INFO,
  sendingMessage: null,
  cancelledNotice: null,
  failedNotice: null,
  tokenUsage: null,
  rawInput: null,
  rawOutput: null,
  editingMessageId: null,
  editDraft: "",
  retryTarget: null,
  retryingTarget: null,
  truncateTarget: null,
  revertTarget: null,
  branchTarget: null,
  actionLoading: false,
  resummarizingChapterId: null,
  viewingChapterId: null,
  imageGeneratingId: null,
  imagePromptStartedAt: null,
  imageGeneratingStartedAt: null,
  imagePreviewMessageId: null,
  imageDeletingId: null,
  imagePromptRequest: null,
  imagePromptError: null,
  imageProgress: null,
  deleteImageTarget: null,
  retryImageTarget: null,
  imageRequestEditor: null,
  imageSaving: false,
};

function createDefaultDeps(): ResolvedPlaythroughStoreDeps {
  return {
    getPlaythrough,
    sendTurn,
    retryTurn,
    retryTurnStream,
    selectHeadSwipe,
    impersonateTurn,
    insertManualMessage,
    editMessage,
    truncatePlaythrough,
    revertToAnchor,
    branchPlaythrough,
    resummarizeChapter,
    worldStateAction,
    getContextUsage,
    saveDraft,
    previewImagePrompt,
    generateMessageImage,
    deleteMessageImage,
    saveMessageImageRequest,
    fetchImageProgress,
    listProviderConnections,
    getChatPreferences: () => preferencesStore.getState().chat,
    getPromptConfigRevisions: () => {
      const s = preferencesStore.getState();
      return {
        choicesEnabled: s.chat.choicesEnabled,
        providersRevision: s.providersRevision,
        presetsRevision: s.presetsRevision,
        settingsSavedRevision: s.settingsSavedRevision,
        lorebooksRevision: s.lorebooksRevision,
        scenariosRevision: s.scenariosRevision,
      };
    },
    setAlwaysDiscardOldImage: (val) =>
      preferencesStore
        .getState()
        .setChatPreference("alwaysDiscardOldImage", val),
    getDraftStorage: defaultDraftStorage,
    draftDebounceMs: DRAFT_DEBOUNCE_MS,
    imageProgressPollMs: IMAGE_PROGRESS_POLL_MS,
    now: () => Date.now(),
  };
}

export function createPlaythroughStore(
  overrides?: Partial<PlaythroughStoreDeps>,
): StoreApi<PlaythroughStoreState> {
  const defaultDeps = createDefaultDeps();
  const deps: ResolvedPlaythroughStoreDeps = {
    ...defaultDeps,
    ...overrides,
    // Backward compatibility for tests that stub only `retryTurn` without `retryTurnStream`.
    retryTurnStream:
      overrides?.retryTurnStream ??
      (overrides?.retryTurn
        ? (playthroughId, messageId, choicesEnabled, onStreamEvent, signal, mode) =>
            overrides.retryTurn!(playthroughId, messageId, choicesEnabled, signal, {
              onStreamEvent,
              mode,
            })
        : defaultDeps.retryTurnStream),
    selectHeadSwipe: overrides?.selectHeadSwipe ?? defaultDeps.selectHeadSwipe,
    impersonateTurn: overrides?.impersonateTurn ?? defaultDeps.impersonateTurn,
    insertManualMessage:
      overrides?.insertManualMessage ?? defaultDeps.insertManualMessage,
  };
  const runtime: PlaythroughStoreRuntime = {
    session: createPlaythroughSession(null),
    turnAbortController: null,
    impersonateAbortController: null,
    imageAbortController: null,
    imageProgressStop: null,
    contextUsageSeq: 0,
    externalActionCount: 0,
    draftFlushTimer: null,
  };

  return createStore<PlaythroughStoreState>((set, get) => {
    const lifecycle = createPlaythroughLifecycleActions(
      set,
      get,
      runtime,
      deps,
    );
    const turns = createPlaythroughTurnActions(set, get, runtime, deps);
    const images = createPlaythroughImageActions(set, get, runtime, deps);

    return {
      ...DEFAULT_DATA,

      // Simple setters
      setPlaythrough: lifecycle.setPlaythrough,
      setInput: lifecycle.setInput,
      setOocDirective: (oocDirective) => set({ oocDirective }),
      setChoices: (choices) => set({ choices }),
      setError: (error) => set({ error }),
      setLastPatchInfo: (lastPatchInfo) => set({ lastPatchInfo }),
      setCancelledNotice: (cancelledNotice) => set({ cancelledNotice }),
      setFailedNotice: (failedNotice) => set({ failedNotice }),
      setTokenUsage: (tokenUsage) => {
        runtime.contextUsageSeq += 1;
        set({ tokenUsage });
      },
      setRawInput: (rawInput) => set({ rawInput }),
      setRawOutput: (rawOutput) => set({ rawOutput }),
      setEditDraft: (editDraft) => set({ editDraft }),
      setRetryTarget: (retryTarget) => set({ retryTarget }),
      setTruncateTarget: (truncateTarget) => set({ truncateTarget }),
      setRevertTarget: (revertTarget) => set({ revertTarget }),
      setBranchTarget: (branchTarget) => set({ branchTarget }),
      setViewingChapterId: (viewingChapterId) => set({ viewingChapterId }),
      setImagePromptError: (imagePromptError) => set({ imagePromptError }),
      setDeleteImageTarget: (deleteImageTarget) => set({ deleteImageTarget }),

      // Lifecycle actions
      loadPlaythrough: lifecycle.loadPlaythrough,
      resetTurnState: lifecycle.resetTurnState,
      refreshContextUsage: lifecycle.refreshContextUsage,
      startEdit: lifecycle.startEdit,
      cancelEdit: lifecycle.cancelEdit,
      saveEdit: lifecycle.saveEdit,
      confirmTruncate: lifecycle.confirmTruncate,
      confirmRevert: lifecycle.confirmRevert,
      confirmBranch: lifecycle.confirmBranch,
      handleResummarizeChapter: lifecycle.handleResummarizeChapter,
      handleWorldStateAction: lifecycle.handleWorldStateAction,
      runExternalAction: lifecycle.runExternalAction,

      // Turn actions
      handleSend: turns.handleSend,
      handleCancel: turns.handleCancel,
      handleImpersonate: turns.handleImpersonate,
      handleCancelImpersonate: turns.handleCancelImpersonate,
      handleInsertManualMessage: turns.handleInsertManualMessage,
      startRetry: turns.startRetry,
      handleRetryRequest: turns.handleRetryRequest,
      handleGenerateNextSwipe: turns.handleGenerateNextSwipe,
      handleSelectSwipe: turns.handleSelectSwipe,

      // Image actions
      handleGenerateImage: images.handleGenerateImage,
      maybeAutoGenerateImage: images.maybeAutoGenerateImage,
      handleCancelImage: images.handleCancelImage,
      stopImageProgress: images.stopImageProgress,
      closeImagePrompt: images.closeImagePrompt,
      rerunImagePrompt: images.rerunImagePrompt,
      requestDeleteImage: images.requestDeleteImage,
      confirmDeleteImage: images.confirmDeleteImage,
      requestImageRetry: images.requestImageRetry,
      confirmImageRetry: images.confirmImageRetry,
      cancelImageRetry: images.cancelImageRetry,
      openImageRequestEditor: images.openImageRequestEditor,
      closeImageRequestEditor: images.closeImageRequestEditor,
      saveImageRequestBody: images.saveImageRequestBody,
      resendEditedImageRequest: images.resendEditedImageRequest,
      generateNewFromImageRequest: images.generateNewFromImageRequest,

      resetForTests() {
        cancelPendingDraftTimer(runtime);
        lifecycle.abortAndClearInFlight();
        beginPlaythroughLoad(runtime.session);
        advancePlaythroughSession(runtime.session, null);
        runtime.contextUsageSeq += 1;
        set({ ...DEFAULT_DATA });
      },
    };
  });
}

export const playthroughStore = createPlaythroughStore();

// Keep context usage meter synchronized whenever the global `choicesEnabled` toggle flips.
let lastObservedChoicesEnabled = preferencesStore.getState().chat.choicesEnabled;
preferencesStore.subscribe((state) => {
  const next = state.chat.choicesEnabled;
  if (next === lastObservedChoicesEnabled) return;
  lastObservedChoicesEnabled = next;
  const activeId = playthroughStore.getState().playthrough?.id;
  if (activeId) {
    playthroughStore.getState().refreshContextUsage(activeId);
  }
});

export function usePlaythroughStore<T>(
  selector: (state: PlaythroughStoreState) => T,
): T {
  return useStore(playthroughStore, selector);
}

export function resetPlaythroughStore(): void {
  playthroughStore.getState().resetForTests();
}

export type {
  DeleteImageTarget,
  FailedResponseNotice,
  ImageGenerationOverrides,
  ImagePromptRequest,
  ImageRequestEditorState,
  PatchInfo,
  PlaythroughStoreDeps,
  PlaythroughStoreState,
  ResolvedImageConnection,
  RetryImageTarget,
  StreamingTurnState,
} from "./playthroughTypes";
