import type { StoreApi } from "zustand/vanilla";
import type { RevertTarget } from "../../engine/chapterRevert";
import type {
  ChatMessage,
  ImageApiStyle,
  ImageInstructionMode,
  MessageImage,
  Playthrough,
} from "../../schemas";
import type {
  branchPlaythrough,
  deleteMessageImage,
  editMessage,
  fetchImageProgress,
  generateMessageImage,
  getContextUsage,
  getPlaythrough,
  ImageGenerationProgress,
  impersonateTurn,
  insertManualMessage,
  listProviderConnections,
  ManualMessageRole,
  previewImagePrompt,
  resummarizeChapter,
  retryTurn,
  retryTurnStream,
  revertToAnchor,
  saveDraft,
  saveMessageImageRequest,
  selectHeadSwipe,
  sendTurn,
  TokenUsage,
  truncatePlaythrough,
  WorldStateAction,
  worldStateAction,
} from "../api";
import type {
  DraftStorageLike,
  PlaythroughSessionState,
} from "../engine/playthroughSession";
import type { ResolvedChatPreferences } from "../api/settings";

/** One generated image queued for removal: the thumbnail's X sets it, PlayView's
 *  ConfirmModal renders it, `confirmDeleteImage` consumes it. */
export type DeleteImageTarget = {
  messageId: string;
  file: string;
  prompt: string;
};

/** In-chat failure notice shown when a send or retry fails (non-abort). */
export type FailedResponseNotice = {
  message: string;
  rawError?: string;
  durationMs?: number;
};

export type PatchInfo = {
  applied: string[];
  rejected: string[];
  warnings: string[];
};

export const EMPTY_PATCH_INFO: PatchInfo = {
  applied: [],
  rejected: [],
  warnings: [],
};

/** Active streaming turn state shown in `GeneratingResponse` while an SSE turn is in flight. */
export type StreamingTurnState = {
  targetPlaythroughId: string;
  sessionEpoch: number;
  narrative: string;
  thinking: boolean;
};

/** Overrides the preview modal or re-send flow posts back. */
export type ImageGenerationOverrides = {
  promptOverride?: string;
  negativeOverride?: string;
  /** Optional per-render seed override from ImagePromptModal (`0` is a valid seed). */
  seed?: number;
  imageProviderId?: string;
  promptDurationMs?: number;
  writerPrompt?: string;
  writerNegative?: string;
  promptRequest?: string;
  promptResponse?: string;
  rawRequest?: string;
  replaceFile?: string;
};

/** One generated image queued for a re-send confirmation. */
export type RetryImageTarget = {
  message: ChatMessage;
  file: string;
  body: string;
  prompt: string;
};

/** Open state for the stored image request-body JSON editor. */
export type ImageRequestEditorState = {
  message: ChatMessage;
  file: string;
  image?: MessageImage;
  body: string;
  connection: { label: string; model: string; apiStyle: ImageApiStyle } | null;
};

/** Generated prompt awaiting user review in `ImagePromptModal`. */
export type ImagePromptRequest = {
  message: ChatMessage;
  prompt: string;
  negativePrompt: string;
  promptDurationMs?: number;
  writerPrompt?: string;
  writerNegative?: string;
  promptRequest?: string;
  promptResponse?: string;
  context?: { historyMessages: number; instructionMode: ImageInstructionMode };
  warnings?: string[];
  apiStyle?: ImageApiStyle;
};

/** Connection summary an image request resolves to. */
export type ResolvedImageConnection = {
  id: string;
  label: string;
  model: string;
  apiStyle: ImageApiStyle;
};

/** Single non-reactive runtime fence shared by lifecycle, turn, and image actions. */
export interface PlaythroughStoreRuntime {
  session: PlaythroughSessionState;
  turnAbortController: AbortController | null;
  impersonateAbortController: AbortController | null;
  imageAbortController: AbortController | null;
  imageProgressStop: (() => void) | null;
  contextUsageSeq: number;
  externalActionCount: number;
  draftFlushTimer: ReturnType<typeof setTimeout> | null;
}

/** Injectable dependencies for pure headless Node tests of `createPlaythroughStore`. */
export interface PlaythroughStoreDeps {
  getPlaythrough: typeof getPlaythrough;
  sendTurn: typeof sendTurn;
  retryTurn: typeof retryTurn;
  retryTurnStream?: typeof retryTurnStream;
  selectHeadSwipe?: typeof selectHeadSwipe;
  impersonateTurn?: typeof impersonateTurn;
  insertManualMessage?: typeof insertManualMessage;
  editMessage: typeof editMessage;
  truncatePlaythrough: typeof truncatePlaythrough;
  revertToAnchor: typeof revertToAnchor;
  branchPlaythrough: typeof branchPlaythrough;
  resummarizeChapter: typeof resummarizeChapter;
  worldStateAction: typeof worldStateAction;
  getContextUsage: typeof getContextUsage;
  saveDraft: typeof saveDraft;
  previewImagePrompt: typeof previewImagePrompt;
  generateMessageImage: typeof generateMessageImage;
  deleteMessageImage: typeof deleteMessageImage;
  saveMessageImageRequest: typeof saveMessageImageRequest;
  fetchImageProgress: typeof fetchImageProgress;
  listProviderConnections: typeof listProviderConnections;
  getChatPreferences: () => ResolvedChatPreferences;
  /** Snapshot of client-side prompt/metering config revisions for mid-turn staleness detection. */
  getPromptConfigRevisions?: () => {
    choicesEnabled: boolean;
    providersRevision: number;
    presetsRevision: number;
    settingsSavedRevision: number;
    lorebooksRevision: number;
    scenariosRevision?: number;
  };
  setAlwaysDiscardOldImage: (val: boolean) => void;
  getDraftStorage: () => DraftStorageLike | null;
  draftDebounceMs: number;
  imageProgressPollMs: number;
  now: () => number;
}

export type ResolvedPlaythroughStoreDeps = PlaythroughStoreDeps & {
  retryTurnStream: typeof retryTurnStream;
  selectHeadSwipe: typeof selectHeadSwipe;
  impersonateTurn: typeof impersonateTurn;
  insertManualMessage: typeof insertManualMessage;
};

export interface PlaythroughStoreData {
  playthrough: Playthrough | null;
  loadingPlaythrough: boolean;
  input: string;
  oocDirective: string;
  impersonating: boolean;
  choices: string[];
  loading: boolean;
  streamingTurn: StreamingTurnState | null;
  error: string | null;
  lastPatchInfo: PatchInfo;
  sendingMessage: string | null;
  cancelledNotice: string | null;
  failedNotice: FailedResponseNotice | null;
  tokenUsage: TokenUsage | null;
  rawInput: string | null;
  rawOutput: string | null;
  editingMessageId: string | null;
  editDraft: string;
  retryTarget: ChatMessage | null;
  retryingTarget: { messageId: string } | null;
  truncateTarget: ChatMessage | null;
  revertTarget: RevertTarget | null;
  branchTarget: ChatMessage | null;
  actionLoading: boolean;
  resummarizingChapterId: string | null;
  viewingChapterId: string | null;
  imageGeneratingId: string | null;
  imagePromptStartedAt: number | null;
  imageGeneratingStartedAt: number | null;
  imagePreviewMessageId: string | null;
  imageDeletingId: string | null;
  imagePromptRequest: ImagePromptRequest | null;
  imagePromptError: string | null;
  imageProgress: ImageGenerationProgress | null;
  deleteImageTarget: DeleteImageTarget | null;
  retryImageTarget: RetryImageTarget | null;
  imageRequestEditor: ImageRequestEditorState | null;
  imageSaving: boolean;
}

export interface PlaythroughStoreActions {
  setPlaythrough: (
    updater:
      | Playthrough
      | null
      | ((prev: Playthrough | null) => Playthrough | null),
    options?: { skipContextRefresh?: boolean },
  ) => void;
  setInput: (val: string) => void;
  setOocDirective: (val: string) => void;
  setChoices: (choices: string[]) => void;
  setError: (val: string | null) => void;
  setLastPatchInfo: (info: PatchInfo) => void;
  setCancelledNotice: (val: string | null) => void;
  setFailedNotice: (val: FailedResponseNotice | null) => void;
  setTokenUsage: (tu: TokenUsage | null) => void;
  setRawInput: (val: string | null) => void;
  setRawOutput: (val: string | null) => void;
  setEditDraft: (val: string) => void;
  setRetryTarget: (msg: ChatMessage | null) => void;
  setTruncateTarget: (msg: ChatMessage | null) => void;
  setRevertTarget: (target: RevertTarget | null) => void;
  setBranchTarget: (msg: ChatMessage | null) => void;
  setViewingChapterId: (id: string | null) => void;
  setImagePromptError: (err: string | null) => void;
  setDeleteImageTarget: (target: DeleteImageTarget | null) => void;

  // Lifecycle & non-turn actions
  loadPlaythrough: (
    id: string,
    options?: { skipDraftFlush?: boolean },
  ) => Promise<Playthrough | null>;
  resetTurnState: (
    newPlaythrough: Playthrough | null,
    initialChoices?: string[],
    options?: {
      skipDraftFlush?: boolean;
      initialTokenUsage?: TokenUsage | null;
      initialRawInput?: string | null;
      initialRawOutput?: string | null;
    },
  ) => void;
  refreshContextUsage: (playthroughId: string) => void;
  startEdit: (message: ChatMessage) => void;
  cancelEdit: () => void;
  saveEdit: () => Promise<void>;
  confirmTruncate: () => Promise<void>;
  confirmRevert: () => Promise<void>;
  confirmBranch: (branchName?: string) => Promise<Playthrough | null>;
  handleResummarizeChapter: (chapterId: string) => Promise<void>;
  handleWorldStateAction: (
    worldStateId: string,
    action: WorldStateAction,
    name?: string,
    description?: string,
  ) => Promise<string | null>;
  runExternalAction: <T>(task: () => Promise<T>) => Promise<T>;

  // Turn actions
  handleSend: () => Promise<void>;
  handleCancel: () => void;
  handleImpersonate: () => Promise<void>;
  handleCancelImpersonate: () => void;
  handleInsertManualMessage: (
    role: ManualMessageRole,
    explicitContent?: string,
  ) => Promise<void>;
  startRetry: () => Promise<void>;
  handleRetryRequest: (msg: ChatMessage) => Promise<void>;
  handleGenerateNextSwipe: (msg: ChatMessage) => Promise<void>;
  handleSelectSwipe: (messageId: string, index: number) => Promise<void>;

  // Image actions
  handleGenerateImage: (
    message: ChatMessage,
    overrides?: ImageGenerationOverrides,
  ) => Promise<void>;
  maybeAutoGenerateImage: (
    message: ChatMessage | undefined,
    expectedPlaythroughId: string,
    expectedSessionEpoch: number,
  ) => Promise<void>;
  handleCancelImage: () => void;
  stopImageProgress: () => void;
  closeImagePrompt: () => void;
  rerunImagePrompt: () => Promise<void>;
  requestDeleteImage: (message: ChatMessage, file: string) => void;
  confirmDeleteImage: () => Promise<void>;
  requestImageRetry: (message: ChatMessage, file: string) => void;
  confirmImageRetry: (discardAlways: boolean) => Promise<void>;
  cancelImageRetry: () => void;
  openImageRequestEditor: (message: ChatMessage, file: string) => Promise<void>;
  closeImageRequestEditor: () => void;
  saveImageRequestBody: (body: string) => Promise<string | null>;
  resendEditedImageRequest: (body: string) => Promise<string | null>;
  generateNewFromImageRequest: (body: string) => Promise<string | null>;

  resetForTests: () => void;
}

export type PlaythroughStoreState = PlaythroughStoreData &
  PlaythroughStoreActions;

export type PlaythroughStoreSet = StoreApi<PlaythroughStoreState>["setState"];
export type PlaythroughStoreGet = StoreApi<PlaythroughStoreState>["getState"];
