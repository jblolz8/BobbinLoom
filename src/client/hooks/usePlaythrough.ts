import { useEffect, useRef, useState } from "react";
import type {
  AutoScrollBehavior,
  ChatMessage,
  ImageApiStyle,
  ImageInstructionMode,
  MessageFontSize,
  MessageImage,
  Playthrough,
} from "../../schemas";
import {
  adoptLocalPreferences,
  applyMessageFontSize,
  CHAT_PREFERENCE_DEFAULTS,
  deleteMessageImage,
  editMessage,
  fetchImageProgress,
  generateMessageImage,
  getContextUsage,
  getPlaythrough,
  listPlaythroughs,
  listProviderConnections,
  previewImagePrompt,
  worldStateAction,
  resolveChatPreferences,
  resummarizeChapter,
  retryTurn,
  revertToAnchor,
  saveDraft,
  saveMessageImageRequest,
  sendTurn,
  truncatePlaythrough,
  branchPlaythrough,
  updateViewPreferences,
  type ImageGenerationProgress,
  type WorldStateAction,
  type TokenUsage,
} from "../api";
import {
  checkImageRequestBody,
  formatImageRequestBody,
} from "../utils/imageRequestBody";
import {
  toRevertRequestAnchor,
  type RevertTarget,
} from "../../engine/chapterRevert";
import { ApiError } from "../api/client";
import {
  advancePlaythroughSession,
  beginPlaythroughLoad,
  beginSlotRequest,
  createPlaythroughSession,
  isImageActionBusy,
  isLoadCurrent,
  isRequestCurrent,
  isSessionCurrent,
  resolveContinueTurn,
  resolveDraftToFlushOnSwitch,
} from "../engine/playthroughSession";

function toRawError(e: unknown): string {
  if (e instanceof ApiError) return e.rawBody || e.message;
  return e instanceof Error ? e.message : String(e);
}

const DRAFT_KEY_PREFIX = "bobbinloom_draft_";

/** One generated image queued for removal: the thumbnail's X sets it, PlayView's
 *  ConfirmModal renders it, `confirmDeleteImage` consumes it. `prompt` is only the
 *  preview's alt text — the content-addressed file name is the identity. */
export type DeleteImageTarget = {
  messageId: string;
  file: string;
  prompt: string;
};

function draftKey(playthroughId: string): string {
  return `${DRAFT_KEY_PREFIX}${playthroughId}`;
}

/** In-chat failure notice shown when a send or retry fails (non-abort).
 *  The failed message is restored to the input box, so "retry" is just
 *  pressing Send again — the notice carries the reason and raw error. */
export type FailedResponseNotice = {
  message: string;
  rawError?: string;
  durationMs?: number;
};

type ChatSettings = {
  choicesEnabled: boolean;
  showDebug: boolean;
  showContextUsage: boolean;
  showGenerationTime: boolean;
  showMessageTimestamps: boolean;
  showModelName: boolean;
  showMessageNumbers: boolean;
  imagePromptPreview: boolean;
  /** Generate an image for every completed turn without pressing the button.
   *  OFF by default: it costs a text call plus a render per turn, and a local
   *  render runs for minutes. */
  autoImageAfterTurn: boolean;
  /** Skip the confirmation when re-sending an image's request body. OFF by
   *  default: a re-send is the one image action that destroys the image it came
   *  from, so it asks first until the user says otherwise. */
  alwaysDiscardOldImage: boolean;
  autoScrollBehavior: AutoScrollBehavior;
  messageFontSize: MessageFontSize;
};

/** Overrides the preview modal posts back. When BOTH prompt fields are present
 *  the server skips the text call, so the reviewed text is what the image
 *  provider receives and the text model is not paid for twice. */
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
  /** The RE-SEND path: a request body to send verbatim. The server runs no text
   *  call and applies no clamping, and the body's own fields (model, seed, size,
   *  the checkpoint) are what the provider gets — the connection supplies only
   *  where and how to send it. Mutually exclusive with the overrides above.
   *  See `routes/images.ts` and the adapters' `rawBody`. */
  rawRequest?: string;
  /** The image this generation replaces: dropped from the message in the same
   *  write that appends the new one, so a failed render changes nothing. */
  replaceFile?: string;
};

/** One generated image queued for a re-send: the Retry control sets it, PlayView's
 *  ConfirmModal asks the question, `confirmImageRetry` consumes it. The body is
 *  the stored `request` — the Retry button never edits, which is the whole
 *  difference between it and the editor. */
export type RetryImageTarget = {
  message: ChatMessage;
  file: string;
  body: string;
  /** The image's own prompt, for the confirmation's alt text. */
  prompt: string;
};

/** The request-body editor's open state: WHICH image, and the stored body to
 *  seed it with. The editable draft itself lives in the modal (exactly like the
 *  review modal's prompt text), and the modal stays mounted behind the
 *  confirmation that follows a Send — so cancelling a re-send returns to the
 *  edited text rather than re-seeding it from the stored body. */
export type ImageRequestEditorState = {
  message: ChatMessage;
  file: string;
  /** The image metadata for the preview header inside the request editor. */
  image?: MessageImage;
  /** The stored `request`, pretty-printed — the seed, and what Reset restores. */
  body: string;
  /** The connection the re-send will use — the one this image was made with, not
   *  the active one — reduced to what the editor's caption needs. Null when that
   *  connection no longer exists. */
  connection: { label: string; model: string; apiStyle: ImageApiStyle } | null;
};

/** The generated prompt awaiting review in the modal. The message is carried
 *  along so the modal's Generate button can re-enter `handleGenerateImage`
 *  without the component having to look the message up again. */
export type ImagePromptRequest = {
  message: ChatMessage;
  prompt: string;
  negativePrompt: string;
  /** The text provider's measured time for THIS draft — shown live in the modal
   *  and handed back on the generate request so the ref can report it. */
  promptDurationMs?: number;
  /** The model's own answer for THIS draft. Echoed back on the reviewed path,
   *  where the generate request makes no text call of its own. */
  writerPrompt?: string;
  writerNegative?: string;
  /** Raw request/response bodies of the prompt-writing side call, echoed back
   *  on the generate request so the stored ref retains the `prompt call`
   *  disclosure even when the prompt was written during the preview step. */
  promptRequest?: string;
  promptResponse?: string;
  /** What the writer was given for THIS draft (history window + perspective),
   *  straight from the dry run's own report. */
  context?: { historyMessages: number; instructionMode: ImageInstructionMode };
  /** Advisory notes from the prompt-writing call, straight from the dry run —
   *  a suspected refusal used verbatim, or JSON with no usable key. Shown in
   *  the modal above the editable prompt; never blocking. */
  warnings?: string[];
  /** Dialect of the connection that will render this prompt, resolved when the
   *  preview was requested. Drives the modal's a1111-only chunk estimate;
   *  absent (a failed registry read) simply shows no estimate. */
  apiStyle?: ImageApiStyle;
};

/** The connection an image request will actually use, reduced to what the
 *  client needs to know about it: which id to poll for progress, whether the
 *  dialect reports progress at all, and how to label it in the re-send editor. */
export type ResolvedImageConnection = {
  id: string;
  label: string;
  model: string;
  apiStyle: ImageApiStyle;
};

/** Milliseconds between progress reads while an a1111 generation renders. */
const IMAGE_PROGRESS_POLL_MS = 700;

/**
 * Which image connection a request will use — the same rule as the server's
 * `activeConnectionOfKind`, so the client polls the connection the server
 * actually published progress for: the explicit override, else the active
 * image slot, else the first image connection.
 *
 * Never throws: a failed registry read means "unknown dialect", which costs the
 * dialect-specific extras (the estimate and the progress poll) and nothing else.
 */
async function resolveImageConnection(
  overrideId?: string,
): Promise<ResolvedImageConnection | null> {
  try {
    const registry = await listProviderConnections();
    const imageConnections = registry.connections.filter(
      (c) => c.kind === "image",
    );
    const active =
      (overrideId
        ? imageConnections.find((c) => c.id === overrideId)
        : undefined) ??
      imageConnections.find((c) => c.id === registry.activeImageProviderId) ??
      imageConnections[0] ??
      null;
    return active ? toResolvedImageConnection(active) : null;
  } catch {
    return null;
  }
}

function toResolvedImageConnection(connection: {
  id: string;
  label: string;
  model: string;
  apiStyle?: ImageApiStyle;
}): ResolvedImageConnection {
  return {
    id: connection.id,
    label: connection.label,
    model: connection.model,
    apiStyle: connection.apiStyle ?? "openai",
  };
}

/**
 * The connection one GENERATED image's stored body belongs to — deliberately
 * WITHOUT the active-connection fallback `resolveImageConnection` has.
 *
 * A stored body was composed for one dialect and one endpoint, so "the
 * connection this image was made with is gone" is a fact the user needs to see;
 * answering with whichever connection happens to be active now would aim an
 * a1111 body at a Venice endpoint (or the reverse) and quietly render something
 * nobody composed. The server refuses that case too — this is the pre-check that
 * lets the editor say so before a request is made.
 *
 * A ref that recorded no `providerId` at all is the one exception: there is no
 * owner to miss, and the active connection is the only reading the server has
 * either.
 */
async function resolveImageOwner(
  providerId: string | undefined,
): Promise<ResolvedImageConnection | null> {
  if (!providerId) return resolveImageConnection();
  try {
    const registry = await listProviderConnections();
    const owner = registry.connections.find(
      (c) => c.id === providerId && c.kind === "image",
    );
    return owner ? toResolvedImageConnection(owner) : null;
  } catch {
    return null;
  }
}

function readLocalDraft(
  playthroughId: string,
): { text: string; at: number } | null {
  try {
    const raw = localStorage.getItem(draftKey(playthroughId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { text?: unknown; at?: unknown };
    if (typeof parsed.text !== "string" || typeof parsed.at !== "number")
      return null;
    return { text: parsed.text, at: parsed.at };
  } catch {
    return null;
  }
}

/** Persists the draft to both copies: localStorage (immediate) and the server
 *  record (fire-and-forget; failures are fine — the local copy covers). */
async function persistDraft(
  playthroughId: string,
  text: string,
): Promise<void> {
  try {
    if (text) {
      localStorage.setItem(
        draftKey(playthroughId),
        JSON.stringify({ text, at: Date.now() }),
      );
    } else {
      localStorage.removeItem(draftKey(playthroughId));
    }
  } catch {}
  try {
    await saveDraft(playthroughId, text);
  } catch {
    /* server copy optional — local copy survives */
  }
}

/** Newer-wins resolution between the local and server draft copies. */
function resolveDraft(playthrough: Playthrough | null): {
  text: string;
  localWins: boolean;
} {
  if (!playthrough) return { text: "", localWins: false };
  const local = readLocalDraft(playthrough.id);
  const serverText = playthrough.draft ?? "";
  const serverAt = playthrough.draftUpdatedAt
    ? new Date(playthrough.draftUpdatedAt).getTime()
    : 0;
  if (local) {
    return local.at > serverAt
      ? { text: local.text, localWins: true }
      : { text: serverText, localWins: false };
  }
  return { text: serverText, localWins: false };
}

export function usePlaythrough() {
  const [playthrough, setPlaythrough] = useState<Playthrough | null>(null);
  const [input, setInput] = useState("");
  const [chatSettings, setChatSettingsState] = useState<ChatSettings>(
    CHAT_PREFERENCE_DEFAULTS,
  );

  // The chat toggles live on the server now, so this is a read — adopting anything still on the device
  // first — rather than a localStorage parse. Defaults paint immediately and the read replaces them,
  // unless the reader has already changed something: their click is the newer truth.
  const chatTouchedRef = useRef(false);
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const { preferences } = await adoptLocalPreferences();
      if (cancelled || chatTouchedRef.current) return;
      const resolved = resolveChatPreferences(preferences);
      setChatSettingsState(resolved);
      applyMessageFontSize(resolved.messageFontSize);
    })().catch(() => {
      /* A failed read leaves the defaults; the next load tries again. */
    });
    return () => {
      cancelled = true;
    };
  }, []);

  /** One writer for every chat toggle: state first so the click feels instant, then the single leaf
   *  that changed. The server is the source of truth now, so nothing is left on the device. */
  const setChatSetting = (patch: Partial<ChatSettings>) => {
    chatTouchedRef.current = true;
    setChatSettingsState((prev) => ({ ...prev, ...patch }));
    void updateViewPreferences({ chat: patch }).catch(() => {
      /* The next read reconciles; a failed write must not break the toggle. */
    });
  };

  const choicesEnabled = chatSettings.choicesEnabled;
  const showDebug = chatSettings.showDebug;
  const showContextUsage = chatSettings.showContextUsage;
  const showGenerationTime = chatSettings.showGenerationTime;
  const showMessageTimestamps = chatSettings.showMessageTimestamps;
  const showModelName = chatSettings.showModelName;
  const showMessageNumbers = chatSettings.showMessageNumbers;
  const imagePromptPreview = chatSettings.imagePromptPreview;
  const autoImageAfterTurn = chatSettings.autoImageAfterTurn;
  const alwaysDiscardOldImage = chatSettings.alwaysDiscardOldImage;
  const autoScrollBehavior = chatSettings.autoScrollBehavior;
  const messageFontSize = chatSettings.messageFontSize;

  const setChoicesEnabled = (val: boolean) =>
    setChatSetting({ choicesEnabled: val });

  const setAutoImageAfterTurn = (val: boolean) =>
    setChatSetting({ autoImageAfterTurn: val });

  const setShowDebug = (val: boolean) => setChatSetting({ showDebug: val });

  const setShowContextUsage = (val: boolean) =>
    setChatSetting({ showContextUsage: val });

  const setShowGenerationTime = (val: boolean) =>
    setChatSetting({ showGenerationTime: val });

  const setShowMessageTimestamps = (val: boolean) =>
    setChatSetting({ showMessageTimestamps: val });

  const setShowModelName = (val: boolean) =>
    setChatSetting({ showModelName: val });

  const setShowMessageNumbers = (val: boolean) =>
    setChatSetting({ showMessageNumbers: val });

  const setImagePromptPreview = (val: boolean) =>
    setChatSetting({ imagePromptPreview: val });

  const setAlwaysDiscardOldImage = (val: boolean) =>
    setChatSetting({ alwaysDiscardOldImage: val });

  const setAutoScrollBehavior = (val: AutoScrollBehavior) =>
    setChatSetting({ autoScrollBehavior: val });

  const setMessageFontSize = (val: MessageFontSize) => {
    applyMessageFontSize(val);
    setChatSetting({ messageFontSize: val });
  };
  const [choices, setChoices] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastPatchInfo, setLastPatchInfo] = useState<{
    applied: string[];
    rejected: string[];
    warnings: string[];
  }>({
    applied: [],
    rejected: [],
    warnings: [],
  });
  const [sendingMessage, setSendingMessage] = useState<string | null>(null);
  const [cancelledNotice, setCancelledNotice] = useState<string | null>(null);
  const [failedNotice, setFailedNotice] = useState<FailedResponseNotice | null>(
    null,
  );
  const abortControllerRef = useRef<AbortController | null>(null);

  // ── Generated images (per message) ──
  // One message at a time: the id of the message whose image (or whose prompt)
  // is in flight drives the ChatPanel footer, and one abort ref covers both
  // requests, so "Cancel" always kills whichever call is running.
  const [imageGeneratingId, setImageGeneratingId] = useState<string | null>(
    null,
  );
  /** When each in-flight phase began, for the live counters. Set ONCE per phase
   *  and never derived from the ids beside them: `imageProgress` lands every
   *  700ms (and the prompt/response state flips more often than that), so a
   *  derived clock would restart on every update. */
  const [imagePromptStartedAt, setImagePromptStartedAt] = useState<
    number | null
  >(null);
  const [imageGeneratingStartedAt, setImageGeneratingStartedAt] = useState<
    number | null
  >(null);
  const [imagePreviewMessageId, setImagePreviewMessageId] = useState<
    string | null
  >(null);
  const [imageDeletingId, setImageDeletingId] = useState<string | null>(null);
  const [imagePromptRequest, setImagePromptRequest] =
    useState<ImagePromptRequest | null>(null);
  const imagePromptRequestRef = useRef<ImagePromptRequest | null>(null);
  imagePromptRequestRef.current = imagePromptRequest;
  const [imagePromptError, setImagePromptError] = useState<string | null>(null);
  const imageAbortRef = useRef<AbortController | null>(null);
  // Live sampling progress while an a1111 generation renders. `null` reads as
  // "nothing to show" — only a dialect that can report progress ever fills it.
  const [imageProgress, setImageProgress] =
    useState<ImageGenerationProgress | null>(null);
  const imageProgressStopRef = useRef<(() => void) | null>(null);
  const [tokenUsage, setTokenUsage] = useState<TokenUsage | null>(null);
  const [rawInput, setRawInput] = useState<string | null>(null);
  const [rawOutput, setRawOutput] = useState<string | null>(null);

  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [retryTarget, setRetryTarget] = useState<ChatMessage | null>(null);
  /** The response a retry is replacing, while it is in flight. In-flight UI only: nothing is
   *  persisted and a reload forgets it — the same way `sendingMessage` behaves. */
  const [retryingTarget, setRetryingTarget] = useState<{
    messageId: string;
  } | null>(null);
  const [truncateTarget, setTruncateTarget] = useState<ChatMessage | null>(
    null,
  );
  // The pending revert (a chapter, or an archived response). The dialog derives its numbers from
  // the plan itself, so what is stored here is only the anchor and how to name it.
  const [revertTarget, setRevertTarget] = useState<RevertTarget | null>(null);
  const [branchTarget, setBranchTarget] = useState<ChatMessage | null>(null);
  const [deleteImageTarget, setDeleteImageTarget] =
    useState<DeleteImageTarget | null>(null);
  // The re-send path: the image queued for replacement, and the body editor when
  // it is open. Both live here rather than in the components for the same reason
  // the review modal's text lives in the hook — so a re-render, or a confirmation
  // opening on top, never loses what the user typed.
  const [retryImageTarget, setRetryImageTarget] =
    useState<RetryImageTarget | null>(null);
  const [imageRequestEditor, setImageRequestEditor] =
    useState<ImageRequestEditorState | null>(null);
  /** The editor's Save is in flight. Its own flag, not the generation one: a save
   *  renders nothing, so there is no message phase to hang it off. */
  const [imageSaving, setImageSaving] = useState(false);
  const [actionLoading, setActionLoading] = useState(false);
  const [resummarizingChapterId, setResummarizingChapterId] = useState<
    string | null
  >(null);
  const [viewingChapterId, setViewingChapterId] = useState<string | null>(null);

  const activePlaythroughId = playthrough?.id ?? null;
  const sessionRef = useRef(createPlaythroughSession(activePlaythroughId));
  const contextUsageSeqRef = useRef(0);

  /** Guarded same-playthrough state updater exposed to views (InfoPanel / ChatPanel).
   *  Never allows switching IDs or clearing to `null` — use `resetTurnState` for switches
   *  so in-flight requests are always aborted and fenced cleanly (`BUG-059`). */
  function updateActivePlaythrough(
    updater:
      | Playthrough
      | null
      | ((prev: Playthrough | null) => Playthrough | null),
  ) {
    setPlaythrough((prev) => {
      const next = typeof updater === "function" ? updater(prev) : updater;
      if (next === null) return prev;
      if (
        sessionRef.current.activePlaythroughId !== null &&
        next.id !== sessionRef.current.activePlaythroughId
      ) {
        return prev;
      }
      return next;
    });
  }

  useEffect(() => {
    if (!activePlaythroughId) return;
    let cancelled = false;
    const seq = ++contextUsageSeqRef.current;
    getContextUsage(activePlaythroughId, choicesEnabled)
      .then((usage) => {
        if (
          cancelled ||
          sessionRef.current.activePlaythroughId !== activePlaythroughId ||
          contextUsageSeqRef.current !== seq
        ) {
          return;
        }
        setTokenUsage(usage);
      })
      .catch(() => {
        /* meter keeps last known value on failure */
      });
    return () => {
      cancelled = true;
    };
  }, [activePlaythroughId, choicesEnabled]);

  // ── Per-playthrough input draft ──
  // Debounced persist while typing (skipped while a turn is in flight, so the
  // transiently-cleared input during a send never wipes the draft; success
  // clears it explicitly, failure restores it and re-saves).
  useEffect(() => {
    if (!activePlaythroughId || loading) return;
    const timer = window.setTimeout(() => {
      void persistDraft(activePlaythroughId, input);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [input, activePlaythroughId, loading]);

  /** Continue resolution for the last visible message (`user`, truncated `assistant`,
   *  or normal `assistant`), or `null` when the transcript has no visible turns. */
  const continueTurn = playthrough
    ? resolveContinueTurn(playthrough.messages)
    : null;
  const canContinue = continueTurn !== null;
  const continueTooltip = continueTurn?.tooltip;

  function refreshContextUsage(playthroughId: string) {
    const seq = ++contextUsageSeqRef.current;
    getContextUsage(playthroughId, choicesEnabled)
      .then((usage) => {
        if (
          sessionRef.current.activePlaythroughId !== playthroughId ||
          contextUsageSeqRef.current !== seq
        ) {
          return;
        }
        setTokenUsage(usage);
      })
      .catch(() => {
        /* the meter keeps its last value on failure */
      });
  }

  function clearTransientViewState(options?: { clearTokenUsage?: boolean }) {
    setViewingChapterId(null);
    cancelEdit();
    setRetryTarget(null);
    setTruncateTarget(null);
    setRevertTarget(null);
    setBranchTarget(null);
    setResummarizingChapterId(null);
    setImagePromptRequest(null);
    setImagePromptError(null);
    setCancelledNotice(null);
    setFailedNotice(null);
    setRawInput(null);
    setRawOutput(null);
    if (options?.clearTokenUsage) {
      contextUsageSeqRef.current += 1;
      setTokenUsage(null);
    }
  }

  /** Abort all in-flight turn/image controllers and clear every transient loading
   *  or modal state when switching away from a playthrough (`BUG-059`). */
  function abortAndClearInFlight() {
    const turnController = abortControllerRef.current;
    abortControllerRef.current = null;
    turnController?.abort();

    const imgController = imageAbortRef.current;
    imageAbortRef.current = null;
    imgController?.abort();

    stopImageProgress();
    setLoading(false);
    setSendingMessage(null);
    setRetryingTarget(null);
    setActionLoading(false);
    setResummarizingChapterId(null);
    setImageGeneratingId(null);
    setImagePreviewMessageId(null);
    setImagePromptStartedAt(null);
    setImageGeneratingStartedAt(null);
    setImageDeletingId(null);
    setDeleteImageTarget(null);
    setRetryImageTarget(null);
    setImageRequestEditor(null);
    setImageSaving(false);
    setImagePromptError(null);
  }

  async function loadPlaythrough(id: string) {
    const loadSeq = beginPlaythroughLoad(sessionRef.current);
    try {
      const found = await getPlaythrough(id);
      if (!isLoadCurrent(sessionRef.current, loadSeq)) return;
      if (found) {
        resetTurnState(found);
      }
    } catch (e) {
      if (!isLoadCurrent(sessionRef.current, loadSeq)) return;
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  async function handleSend() {
    if (!playthrough || loading) return;
    const trimmedInput = input.trim();
    const isContinue = !trimmedInput && continueTurn !== null;
    if (!trimmedInput && !isContinue) return;
    // Continue sends a hidden instruction so the model replies to or extends the
    // last visible message without rendering a synthetic user bubble.
    const currentInput = trimmedInput
      ? input
      : (continueTurn?.instruction ?? "");
    const targetPlaythroughId = playthrough.id;
    const ticket = beginSlotRequest(sessionRef.current, "turn");

    setInput("");
    setSendingMessage(trimmedInput ? currentInput : null);
    setLoading(true);
    setError(null);
    setCancelledNotice(null);
    setFailedNotice(null);

    const controller = new AbortController();
    abortControllerRef.current = controller;
    const startTime = performance.now();

    try {
      const response = await sendTurn(
        targetPlaythroughId,
        currentInput,
        choicesEnabled,
        controller.signal,
        isContinue ? { hideUserMessage: true } : undefined,
      );
      if (!isRequestCurrent(sessionRef.current, ticket)) return;
      setPlaythrough(response.state);
      setChoices(response.choices ?? []);
      setLastPatchInfo({
        applied: response.applied,
        rejected: response.rejected,
        warnings: response.warnings,
      });
      setTokenUsage(response.tokenUsage ?? null);
      setRawInput(response.rawInput ?? null);
      setRawOutput(response.rawOutput ?? null);
      if (!isContinue) void persistDraft(targetPlaythroughId, "");
      // Continuations included; chapter openings are excluded in the guard.
      void maybeAutoGenerateImage(
        response.state.messages[response.state.messages.length - 1],
        targetPlaythroughId,
        ticket.sessionEpoch,
      );
    } catch (e) {
      if (!isRequestCurrent(sessionRef.current, ticket)) return;
      const durationMs = Math.round(performance.now() - startTime);
      if (!isContinue) setInput(currentInput);
      if (e instanceof DOMException && e.name === "AbortError") {
        setCancelledNotice(
          isContinue
            ? "Response cancelled."
            : "Response cancelled — message restored to input.",
        );
        setFailedNotice(null);
      } else {
        const rawErr = toRawError(e);
        setFailedNotice({
          message: isContinue
            ? "Continue failed — nothing was sent."
            : "Generation failed — your message was restored to the input box.",
          rawError: rawErr,
          durationMs,
        });
      }
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      if (isRequestCurrent(sessionRef.current, ticket)) {
        setLoading(false);
        setSendingMessage(null);
      }
    }
  }

  function handleCancel() {
    abortControllerRef.current?.abort();
  }

  /** Every image-path failure goes through the same in-page failed notice the
   *  send path uses (raw error included) and changes nothing on the record. */
  function reportImageFailure(e: unknown, startTime: number, message: string) {
    setFailedNotice({
      message,
      rawError: toRawError(e),
      durationMs: Math.round(performance.now() - startTime),
    });
  }

  /** True when both reviewed fields are present, i.e. the server will skip the
   *  text call and use the user's text verbatim (modulo prefix + clamping). */
  function hasPromptOverrides(overrides?: ImageGenerationOverrides): boolean {
    return (
      overrides?.promptOverride !== undefined &&
      overrides?.negativeOverride !== undefined
    );
  }

  /** True when the request re-sends a stored body. Not a review caller either —
   *  the body was written (and reviewed) when the image was made, so neither the
   *  text model nor the review modal has anything to add. */
  function hasRawRequest(overrides?: ImageGenerationOverrides): boolean {
    return overrides?.rawRequest !== undefined;
  }

  /**
   * Generate one image for an assistant message — one entry point, four paths:
   *  - preview ON (the default) with no overrides: run the text call only and
   *    hand the composed prompt to the modal. Nothing is generated yet.
   *  - preview ON with BOTH overrides (the modal's Generate button): the server
   *    skips the text call, so no second token spend and the user's edits are
   *    what reaches the image provider.
   *  - preview OFF: a single request, no modal, no overrides.
   *  - a RE-SEND (`rawRequest`, with or without preview): a stored body goes
   *    straight to the image provider, and `replaceFile` drops the image it
   *    replaces in the same write. Free of the review modal on purpose — the
   *    body IS the reviewed text, and the editor that can change it is its own
   *    surface (see `openImageRequestEditor`).
   */
  async function handleGenerateImage(
    message: ChatMessage,
    overrides?: ImageGenerationOverrides,
  ) {
    // Use the single authoritative image-busy guard across generate, preview,
    // delete, save, and abort refs so no two operations contend on the image slot.
    if (!playthrough || imageActionBusy()) return;
    const targetPlaythroughId = playthrough.id;
    const ticket = beginSlotRequest(sessionRef.current, "image");
    const needsPromptCall =
      !hasPromptOverrides(overrides) && !hasRawRequest(overrides);
    const fromReviewModal = hasPromptOverrides(overrides);
    const priorPromptRequest =
      imagePromptRequest?.message.id === message.id ? imagePromptRequest : null;
    // Re-send originates behind the request-body editor, so clear any stale review
    // modal upfront. Review-modal generates stay open with `generating={true}`
    // until success so any error surfaces inline inside the modal (`BUG-061`).
    if (hasRawRequest(overrides)) setImagePromptRequest(null);
    setImagePromptError(null);
    setCancelledNotice(null);
    setFailedNotice(null);

    const controller = new AbortController();
    imageAbortRef.current = controller;
    const startTime = performance.now();

    // Which dialect will render this, read BEFORE the request goes out: the
    // modal labels the estimate with it and the progress poller needs the id.
    // One registry read per generation, and a failure here costs only the
    // dialect-specific extras — never the generation.
    const connection = await resolveImageConnection(overrides?.imageProviderId);
    if (
      controller.signal.aborted ||
      !isRequestCurrent(sessionRef.current, ticket)
    ) {
      if (imageAbortRef.current === controller) imageAbortRef.current = null;
      return;
    }

    let effectiveOverrides: ImageGenerationOverrides | undefined = overrides;

    if (needsPromptCall) {
      setImagePreviewMessageId(message.id);
      setImagePromptStartedAt(performance.now());
      try {
        const preview = await previewImagePrompt(
          targetPlaythroughId,
          message.id,
          overrides?.imageProviderId,
          controller.signal,
        );
        if (
          controller.signal.aborted ||
          !isRequestCurrent(sessionRef.current, ticket)
        ) {
          if (imageAbortRef.current === controller) imageAbortRef.current = null;
          if (isRequestCurrent(sessionRef.current, ticket)) {
            setImagePreviewMessageId(null);
            setImagePromptStartedAt(null);
          }
          return;
        }
        if (imagePromptPreview) {
          setImagePromptError(null);
          setImagePromptRequest({
            message,
            prompt: preview.prompt,
            negativePrompt: preview.negativePrompt,
            warnings: preview.warnings,
            apiStyle: connection?.apiStyle,
            promptDurationMs: preview.promptDurationMs,
            writerPrompt: preview.writerPrompt,
            writerNegative: preview.writerNegative,
            promptRequest: preview.promptRequest,
            promptResponse: preview.promptResponse,
            context: preview.context,
          });
          setImagePreviewMessageId(null);
          setImagePromptStartedAt(null);
          if (imageAbortRef.current === controller) imageAbortRef.current = null;
          return;
        }
        effectiveOverrides = {
          ...overrides,
          promptOverride: preview.prompt,
          negativeOverride: preview.negativePrompt,
          promptDurationMs: preview.promptDurationMs,
          writerPrompt: preview.writerPrompt,
          writerNegative: preview.writerNegative,
          promptRequest: preview.promptRequest,
          promptResponse: preview.promptResponse,
        };
        setImagePreviewMessageId(null);
        setImagePromptStartedAt(null);
      } catch (e) {
        if (imageAbortRef.current === controller) imageAbortRef.current = null;
        if (!isRequestCurrent(sessionRef.current, ticket)) return;
        if (e instanceof DOMException && e.name === "AbortError") {
          setCancelledNotice("Image prompt cancelled.");
        } else {
          reportImageFailure(
            e,
            startTime,
            "Image generation failed — nothing was changed.",
          );
        }
        setImagePreviewMessageId(null);
        setImagePromptStartedAt(null);
        return;
      }
    }

    setImageGeneratingId(message.id);
    setImageGeneratingStartedAt(performance.now());
    // Live progress is a1111-only: this is a no-op for every other dialect.
    startImageProgress(connection, controller.signal);
    const usePriorPrompt =
      hasPromptOverrides(effectiveOverrides) && priorPromptRequest !== null;
    try {
      const res = await generateMessageImage(targetPlaythroughId, message.id, {
        ...effectiveOverrides,
        promptDurationMs:
          effectiveOverrides?.promptDurationMs ??
          (usePriorPrompt ? priorPromptRequest.promptDurationMs : undefined),
        writerPrompt:
          effectiveOverrides?.writerPrompt ??
          (usePriorPrompt ? priorPromptRequest.writerPrompt : undefined),
        writerNegative:
          effectiveOverrides?.writerNegative ??
          (usePriorPrompt ? priorPromptRequest.writerNegative : undefined),
        promptRequest:
          effectiveOverrides?.promptRequest ??
          (usePriorPrompt ? priorPromptRequest.promptRequest : undefined),
        promptResponse:
          effectiveOverrides?.promptResponse ??
          (usePriorPrompt ? priorPromptRequest.promptResponse : undefined),
        signal: controller.signal,
      });
      if (!isRequestCurrent(sessionRef.current, ticket)) return;
      setPlaythrough(res.playthrough);
      setImagePromptRequest(null);
      setImagePromptError(null);
    } catch (e) {
      if (!isRequestCurrent(sessionRef.current, ticket)) return;
      if (e instanceof DOMException && e.name === "AbortError") {
        setCancelledNotice("Image generation cancelled.");
      } else if (fromReviewModal && imagePromptRequestRef.current) {
        setImagePromptError(
          e instanceof Error
            ? e.message
            : "Image generation failed — nothing was changed.",
        );
      } else {
        reportImageFailure(
          e,
          startTime,
          "Image generation failed — nothing was changed.",
        );
      }
    } finally {
      if (imageAbortRef.current === controller) {
        imageAbortRef.current = null;
      }
      if (isRequestCurrent(sessionRef.current, ticket)) {
        stopImageProgress();
        setImageGeneratingId(null);
        setImageGeneratingStartedAt(null);
      }
    }
  }

  /**
   * Opt-in auto-image: fire the image flow for the answer a turn just produced.
   */
  async function maybeAutoGenerateImage(
    message: ChatMessage | undefined,
    expectedPlaythroughId: string,
    expectedSessionEpoch: number,
  ) {
    if (!autoImageAfterTurn || !playthrough) return;
    if (!message || message.role !== "assistant" || message.chapterOpening)
      return;
    if (message.images?.length) return;
    if (imageActionBusy()) return;
    if (!(await resolveImageConnection())) return;
    if (
      !isSessionCurrent(
        sessionRef.current,
        expectedPlaythroughId,
        expectedSessionEpoch,
      )
    )
      return;
    await handleGenerateImage(message);
  }

  function handleCancelImage() {
    imageAbortRef.current?.abort();
  }

  /** Tear the progress loop down and forget its last readout. Idempotent, and
   *  called on every path out of a generation (success, failure, cancel). */
  function stopImageProgress() {
    imageProgressStopRef.current?.();
    imageProgressStopRef.current = null;
    setImageProgress(null);
  }

  /**
   * Poll the server's live-progress endpoint for `connection` until
   * `stopImageProgress`.
   *
   * Only the a1111 dialect reports progress, so every other dialect (and an
   * unresolved connection) starts nothing at all.
   *
   * Best-effort by construction: a failed read is swallowed — it can never
   * disturb the generation — and the loop re-reads only while it has not been
   * stopped, so a response that lands after the generation settled cannot
   * resurrect a stale readout. `signal` is the generation's own: cancelling the
   * generation also cancels the progress read in flight.
   */
  function startImageProgress(
    connection: ResolvedImageConnection | null,
    signal?: AbortSignal,
  ) {
    stopImageProgress();
    if (connection?.apiStyle !== "a1111") return;
    const connectionId = connection.id;
    let stopped = false;
    let timer: number | null = null;

    const tick = async () => {
      try {
        const snapshot = await fetchImageProgress(connectionId, signal);
        if (stopped) return;
        setImageProgress(snapshot.active ? snapshot : null);
      } catch {
        /* a failed (or aborted) progress read is not a generation failure — keep
           the last readout and try again on the next tick */
        if (stopped || signal?.aborted) return;
      }
      if (stopped) return;
      timer = window.setTimeout(() => {
        void tick();
      }, IMAGE_PROGRESS_POLL_MS);
    };

    imageProgressStopRef.current = () => {
      stopped = true;
      if (timer !== null) window.clearTimeout(timer);
      timer = null;
    };
    void tick();
  }

  /** Cancel/close the prompt modal. Closing mid-flight aborts the text call, so
   *  the per-message spinner can never be left stuck — the hook owns the
   *  in-flight state, the modal only owns the prompt text. */
  function closeImagePrompt() {
    if (imageGeneratingId) return;
    setImagePromptRequest(null);
    setImagePromptError(null);
    if (imagePreviewMessageId) imageAbortRef.current?.abort();
  }

  /** Fresh draft from the text model without leaving the modal. */
  async function rerunImagePrompt() {
    const request = imagePromptRequest;
    if (!playthrough || !request || imageGeneratingId || imagePreviewMessageId)
      return;
    const targetPlaythroughId = playthrough.id;
    const ticket = beginSlotRequest(sessionRef.current, "image");
    const controller = new AbortController();
    imageAbortRef.current = controller;
    setImagePreviewMessageId(request.message.id);
    setImagePromptStartedAt(performance.now());
    setImagePromptError(null);
    setCancelledNotice(null);
    setFailedNotice(null);
    try {
      const preview = await previewImagePrompt(
        targetPlaythroughId,
        request.message.id,
        undefined,
        controller.signal,
      );
      if (
        controller.signal.aborted ||
        !isRequestCurrent(sessionRef.current, ticket)
      )
        return;
      setImagePromptError(null);
      setImagePromptRequest({
        ...request,
        prompt: preview.prompt,
        negativePrompt: preview.negativePrompt,
        warnings: preview.warnings,
        promptDurationMs: preview.promptDurationMs,
        writerPrompt: preview.writerPrompt,
        writerNegative: preview.writerNegative,
        promptRequest: preview.promptRequest,
        promptResponse: preview.promptResponse,
        context: preview.context,
      });
    } catch (e) {
      if (!isRequestCurrent(sessionRef.current, ticket)) return;
      if (e instanceof DOMException && e.name === "AbortError") {
        setCancelledNotice("Image prompt cancelled.");
      } else {
        setImagePromptError(
          e instanceof Error
            ? e.message
            : "Failed to re-run image prompt — nothing was changed.",
        );
      }
    } finally {
      if (imageAbortRef.current === controller) {
        imageAbortRef.current = null;
      }
      if (isRequestCurrent(sessionRef.current, ticket)) {
        setImagePreviewMessageId(null);
        setImagePromptStartedAt(null);
      }
    }
  }

  /**
   * Ask to drop one generated image from a message. Nothing is sent yet — this only
   * queues the target, and PlayView's ConfirmModal asks the question (the same
   * retry/truncate shape). The server sweeps the file when nothing else references
   * those bytes, so the confirmation is worded to cover both cases rather than
   * trying to count references on the client.
   */
  function requestDeleteImage(message: ChatMessage, file: string) {
    if (
      !playthrough ||
      imageGeneratingId ||
      imagePreviewMessageId ||
      imageDeletingId
    )
      return;
    const image = (message.images ?? []).find((i) => i.file === file);
    setDeleteImageTarget({
      messageId: message.id,
      file,
      prompt: image?.prompt ?? "",
    });
  }

  /** The confirmed half of `requestDeleteImage`: the body the X button used to run
   *  inline behind `window.confirm`. The modal closes on success AND on failure —
   *  a failed removal surfaces through the usual in-chat failure notice. */
  async function confirmDeleteImage() {
    const target = deleteImageTarget;
    if (!playthrough || !target || imageDeletingId) return;
    const targetPlaythroughId = playthrough.id;
    const ticket = beginSlotRequest(sessionRef.current, "image");
    setCancelledNotice(null);
    setFailedNotice(null);
    setImageDeletingId(target.messageId);
    const startTime = performance.now();
    try {
      const res = await deleteMessageImage(
        targetPlaythroughId,
        target.messageId,
        target.file,
      );
      if (!isRequestCurrent(sessionRef.current, ticket)) return;
      setPlaythrough(res.playthrough);
      setDeleteImageTarget(null);
    } catch (e) {
      if (!isRequestCurrent(sessionRef.current, ticket)) return;
      setDeleteImageTarget(null);
      reportImageFailure(
        e,
        startTime,
        "Removing the image failed — nothing was changed.",
      );
    } finally {
      if (
        isSessionCurrent(
          sessionRef.current,
          targetPlaythroughId,
          ticket.sessionEpoch,
        )
      ) {
        setImageDeletingId(null);
      }
    }
  }

  /** True while ANY image request is in flight for this playthrough — one
   *  generation, preview, delete, or save at a time. */
  function imageActionBusy(): boolean {
    return isImageActionBusy({
      imageGeneratingId,
      imagePreviewMessageId,
      imageDeletingId,
      imageSaving,
      hasImageAbort: Boolean(imageAbortRef.current),
    });
  }

  /**
   * Re-send one image's own request body, unchanged. Nothing is sent yet: this
   * queues the target and PlayView's ConfirmModal asks the question, because the
   * render REPLACES the image it came from. With "Always discard old image"
   * on (Settings → Chat → Image Generation) the question is skipped — that is
   * the whole point of the setting.
   */
  function requestImageRetry(message: ChatMessage, file: string) {
    if (!playthrough || imageActionBusy()) return;
    const image = (message.images ?? []).find((i) => i.file === file);
    // No stored body: an image generated before the field existed has nothing to
    // re-send (and the chat renders no Retry control for it either).
    if (!image?.request) return;
    if (alwaysDiscardOldImage) {
      void runImageRetry(message, image.file, image.request);
      return;
    }
    setRetryImageTarget({
      message,
      file: image.file,
      body: image.request,
      prompt: image.prompt ?? "",
    });
  }

  /** The confirmed half of `requestImageRetry`. `discardAlways` is the
   *  confirmation's own checkbox: ticking it turns the setting on for good,
   *  leaving it unticked leaves the setting exactly as it was. */
  async function confirmImageRetry(discardAlways: boolean) {
    const target = retryImageTarget;
    setRetryImageTarget(null);
    if (!target) return;
    if (discardAlways) setAlwaysDiscardOldImage(true);
    await runImageRetry(target.message, target.file, target.body);
  }

  /** Drop the queued re-send without rendering anything. */
  function cancelImageRetry() {
    setRetryImageTarget(null);
  }

  /**
   * Show the editor for one image's request body. The draft is the stored
   * `request`, pretty-printed (via `formatImageRequestBody`, which hands an
   * unparseable body back untouched rather than reformatting it away).
   *
   * The connection resolved here is the one the image was MADE with, not the
   * active one: the body was composed for that dialect and endpoint. It comes
   * back null when that connection has since been deleted, and the editor says
   * so — the server refuses that re-send rather than aiming the body at whatever
   * connection is active now.
   */
  async function openImageRequestEditor(message: ChatMessage, file: string) {
    if (!playthrough || imageActionBusy()) return;
    const image = (message.images ?? []).find((i) => i.file === file);
    if (!image?.request) return;
    const targetPlaythroughId = playthrough.id;
    const expectedEpoch = sessionRef.current.sessionEpoch;
    const connection = await resolveImageOwner(image.providerId);
    if (
      !isSessionCurrent(
        sessionRef.current,
        targetPlaythroughId,
        expectedEpoch,
      )
    )
      return;
    setImageRequestEditor({
      message,
      file: image.file,
      image,
      body: formatImageRequestBody(image.request),
      connection: connection
        ? {
            label: connection.label,
            model: connection.model,
            apiStyle: connection.apiStyle,
          }
        : null,
    });
  }

  function closeImageRequestEditor() {
    setImageRequestEditor(null);
  }

  /**
   * Send a body to the image provider, replacing the image it came from. The
   * render itself is the ORDINARY generate path (`handleGenerateImage` with the
   * raw override), so the in-flight status, the elapsed clock, the a1111
   * progress readout, Cancel and the failure notice all come from the code that
   * already owns them.
   */
  async function runImageRetry(
    message: ChatMessage,
    file: string,
    body: string,
  ) {
    const image = (message.images ?? []).find((i) => i.file === file);
    await handleGenerateImage(message, {
      rawRequest: body,
      replaceFile: file,
      // The image's OWN connection. A body carries a dialect's fields, so the
      // server reports a missing owner instead of re-aiming it.
      imageProviderId: image?.providerId || undefined,
    });
  }

  /**
   * The editor's Save. The body is checked HERE, with the same rule the server
   * enforces, so a hand-edit that breaks the JSON is caught without a round trip
   * — and the editor keeps the text either way.
   *
   * Nothing is rendered and nothing is replaced: the image, its bytes and the
   * message are all untouched, and `prompt` / `negativePrompt` keep describing
   * the image that is on screen. The saved body becomes what the next Retry
   * sends. On success the editor closes (the reason to be there is spent); on
   * failure it stays open with the text intact and the reason returned to it,
   * because the in-chat notice sits behind the modal where the user cannot see
   * it.
   */
  async function saveImageRequestBody(body: string): Promise<string | null> {
    const editor = imageRequestEditor;
    if (!editor || !playthrough || imageActionBusy()) return null;
    const check = checkImageRequestBody(body);
    if (!check.ok) return check.error;
    const targetPlaythroughId = playthrough.id;
    const ticket = beginSlotRequest(sessionRef.current, "image");
    setImageSaving(true);
    setCancelledNotice(null);
    setFailedNotice(null);
    try {
      const res = await saveMessageImageRequest(
        targetPlaythroughId,
        editor.message.id,
        editor.file,
        JSON.stringify(check.value),
      );
      if (!isRequestCurrent(sessionRef.current, ticket)) return null;
      setPlaythrough(res.playthrough);
      setImageRequestEditor(null);
      return null;
    } catch (error) {
      if (!isRequestCurrent(sessionRef.current, ticket)) return null;
      return error instanceof Error ? error.message : String(error);
    } finally {
      if (
        isSessionCurrent(
          sessionRef.current,
          targetPlaythroughId,
          ticket.sessionEpoch,
        )
      ) {
        setImageSaving(false);
      }
    }
  }

  /**
   * Save the edited request body AND immediately trigger the replace/re-send
   * workflow from inside the editor modal.
   */
  async function resendEditedImageRequest(
    body: string,
  ): Promise<string | null> {
    const editor = imageRequestEditor;
    if (!editor || !playthrough || imageActionBusy()) return null;
    const check = checkImageRequestBody(body);
    if (!check.ok) return check.error;
    const serialized = JSON.stringify(check.value);
    const targetPlaythroughId = playthrough.id;
    const ticket = beginSlotRequest(sessionRef.current, "image");
    setImageSaving(true);
    setCancelledNotice(null);
    setFailedNotice(null);
    let updatedMessage = editor.message;
    let savedOk = false;
    try {
      const res = await saveMessageImageRequest(
        targetPlaythroughId,
        editor.message.id,
        editor.file,
        serialized,
      );
      if (!isRequestCurrent(sessionRef.current, ticket)) return null;
      setPlaythrough(res.playthrough);
      updatedMessage =
        res.playthrough.messages.find((m) => m.id === editor.message.id) ??
        editor.message;
      setImageRequestEditor(null);
      savedOk = true;
    } catch (error) {
      if (!isRequestCurrent(sessionRef.current, ticket)) return null;
      return error instanceof Error ? error.message : String(error);
    } finally {
      if (
        isSessionCurrent(
          sessionRef.current,
          targetPlaythroughId,
          ticket.sessionEpoch,
        )
      ) {
        setImageSaving(false);
      }
    }
    if (!savedOk) return null;

    if (alwaysDiscardOldImage) {
      void runImageRetry(updatedMessage, editor.file, serialized);
      return null;
    }
    setRetryImageTarget({
      message: updatedMessage,
      file: editor.file,
      body: serialized,
      prompt:
        typeof check.value.prompt === "string"
          ? check.value.prompt
          : (editor.image?.prompt ?? ""),
    });
    return null;
  }

  /**
   * Send the edited request body to generate a NEW image variant alongside the
   * existing image (leaves the existing image and its stored request untouched).
   */
  async function generateNewFromImageRequest(
    body: string,
  ): Promise<string | null> {
    const editor = imageRequestEditor;
    if (!editor || !playthrough || imageActionBusy()) return null;
    const check = checkImageRequestBody(body);
    if (!check.ok) return check.error;
    const serialized = JSON.stringify(check.value);
    setImageRequestEditor(null);
    void handleGenerateImage(editor.message, {
      rawRequest: serialized,
      imageProviderId: editor.image?.providerId || undefined,
    });
    return null;
  }

  function startEdit(message: ChatMessage) {
    setEditingMessageId(message.id);
    setEditDraft(message.content);
  }

  function cancelEdit() {
    setEditingMessageId(null);
    setEditDraft("");
  }

  async function saveEdit() {
    if (!playthrough || !editingMessageId || actionLoading) return;
    const targetPlaythroughId = playthrough.id;
    const ticket = beginSlotRequest(sessionRef.current, "action");
    setActionLoading(true);
    setError(null);
    try {
      const updated = await editMessage(
        targetPlaythroughId,
        editingMessageId,
        editDraft,
      );
      if (!isRequestCurrent(sessionRef.current, ticket)) return;
      setPlaythrough(updated);
      cancelEdit();
      refreshContextUsage(updated.id);
    } catch (e) {
      if (!isRequestCurrent(sessionRef.current, ticket)) return;
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (isRequestCurrent(sessionRef.current, ticket)) {
        setActionLoading(false);
      }
    }
  }

  async function startRetry() {
    if (!playthrough || !retryTarget || loading) return;
    const target = retryTarget;
    const targetPlaythroughId = playthrough.id;
    const ticket = beginSlotRequest(sessionRef.current, "turn");
    setRetryTarget(null);
    setLoading(true);
    setRetryingTarget({ messageId: target.id });
    setError(null);
    setFailedNotice(null);
    setCancelledNotice(null);

    const controller = new AbortController();
    abortControllerRef.current = controller;
    const startTime = performance.now();
    try {
      const response = await retryTurn(
        targetPlaythroughId,
        target.id,
        choicesEnabled,
        controller.signal,
      );
      if (!isRequestCurrent(sessionRef.current, ticket)) return;
      setPlaythrough(response.state);
      setChoices(response.choices ?? []);
      setLastPatchInfo({
        applied: response.applied,
        rejected: response.rejected,
        warnings: response.warnings,
      });
      setTokenUsage(response.tokenUsage ?? null);
      setRawInput(response.rawInput ?? null);
      setRawOutput(response.rawOutput ?? null);
      cancelEdit();
      void maybeAutoGenerateImage(
        response.state.messages[response.state.messages.length - 1],
        targetPlaythroughId,
        ticket.sessionEpoch,
      );
    } catch (e) {
      if (!isRequestCurrent(sessionRef.current, ticket)) return;
      const durationMs = Math.round(performance.now() - startTime);
      if (e instanceof DOMException && e.name === "AbortError") {
        let latest: Playthrough | null = null;
        try {
          latest = await getPlaythrough(targetPlaythroughId);
        } catch {
          latest = null;
        }
        if (!isRequestCurrent(sessionRef.current, ticket)) return;
        if (
          latest &&
          !latest.messages.some((message) => message.id === target.id)
        ) {
          setPlaythrough(latest);
          setCancelledNotice(
            "The retry finished before the cancel landed — the story already has the new response.",
          );
        } else {
          setCancelledNotice("Retry cancelled — nothing was deleted.");
        }
        setFailedNotice(null);
      } else {
        setFailedNotice({
          message: "Retry failed — the response is unchanged.",
          rawError: toRawError(e),
          durationMs,
        });
      }
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      if (isRequestCurrent(sessionRef.current, ticket)) {
        setRetryingTarget(null);
        setLoading(false);
      }
    }
  }

  async function confirmTruncate() {
    if (!playthrough || !truncateTarget || actionLoading) return;
    const targetPlaythroughId = playthrough.id;
    const ticket = beginSlotRequest(sessionRef.current, "action");
    setActionLoading(true);
    setError(null);
    setFailedNotice(null);
    setCancelledNotice(null);
    try {
      const updated = await truncatePlaythrough(
        targetPlaythroughId,
        truncateTarget.id,
      );
      if (!isRequestCurrent(sessionRef.current, ticket)) return;
      setPlaythrough(updated);
      clearTransientViewState();
      setChoices([]);
      setLastPatchInfo({ applied: [], rejected: [], warnings: [] });
      refreshContextUsage(updated.id);
    } catch (e) {
      if (!isRequestCurrent(sessionRef.current, ticket)) return;
      const rawErr = toRawError(e);
      setTruncateTarget(null);
      setFailedNotice({
        message: "Delete up to here failed — nothing was changed.",
        rawError: rawErr,
      });
    } finally {
      if (isRequestCurrent(sessionRef.current, ticket)) {
        setActionLoading(false);
      }
    }
  }

  async function confirmRevert() {
    if (!playthrough || !revertTarget || actionLoading) return;
    const targetPlaythroughId = playthrough.id;
    const ticket = beginSlotRequest(sessionRef.current, "action");
    setActionLoading(true);
    setError(null);
    setFailedNotice(null);
    setCancelledNotice(null);
    try {
      const updated = await revertToAnchor(
        targetPlaythroughId,
        toRevertRequestAnchor(revertTarget),
      );
      if (!isRequestCurrent(sessionRef.current, ticket)) return;
      setPlaythrough(updated);
      clearTransientViewState();
      setChoices([]);
      setLastPatchInfo({ applied: [], rejected: [], warnings: [] });
      refreshContextUsage(updated.id);
    } catch (e) {
      if (!isRequestCurrent(sessionRef.current, ticket)) return;
      const rawErr = toRawError(e);
      setRevertTarget(null);
      setFailedNotice({
        message: "Revert failed — nothing was changed.",
        rawError: rawErr,
      });
    } finally {
      if (isRequestCurrent(sessionRef.current, ticket)) {
        setActionLoading(false);
      }
    }
  }

  async function confirmBranch(branchName?: string) {
    if (!playthrough || !branchTarget || actionLoading) return;
    const targetPlaythroughId = playthrough.id;
    const ticket = beginSlotRequest(sessionRef.current, "action");
    setActionLoading(true);
    setError(null);
    try {
      const branched = await branchPlaythrough(
        targetPlaythroughId,
        branchTarget.id,
        branchName,
      );
      if (!isRequestCurrent(sessionRef.current, ticket)) return;
      setBranchTarget(null);
      resetTurnState(branched);
    } catch (e) {
      if (!isRequestCurrent(sessionRef.current, ticket)) return;
      const rawErr = toRawError(e);
      setBranchTarget(null);
      setFailedNotice({
        message: "Branch failed — nothing was changed.",
        rawError: rawErr,
      });
    } finally {
      if (isRequestCurrent(sessionRef.current, ticket)) {
        setActionLoading(false);
      }
    }
  }

  async function handleResummarizeChapter(chapterId: string) {
    if (!playthrough || actionLoading) return;
    const targetPlaythroughId = playthrough.id;
    const ticket = beginSlotRequest(sessionRef.current, "action");
    setActionLoading(true);
    setError(null);
    setResummarizingChapterId(chapterId);
    try {
      const updated = await resummarizeChapter(targetPlaythroughId, chapterId);
      if (!isRequestCurrent(sessionRef.current, ticket)) return;
      setPlaythrough(updated);
      refreshContextUsage(updated.id);
    } catch (e) {
      if (!isRequestCurrent(sessionRef.current, ticket)) return;
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (isRequestCurrent(sessionRef.current, ticket)) {
        setActionLoading(false);
        setResummarizingChapterId(null);
      }
    }
  }

  async function handleWorldStateAction(
    worldStateId: string,
    action: WorldStateAction,
    name?: string,
    description?: string,
  ): Promise<string | null> {
    if (!playthrough || actionLoading) return "Another action is in progress.";
    const targetPlaythroughId = playthrough.id;
    const ticket = beginSlotRequest(sessionRef.current, "action");
    setActionLoading(true);
    setError(null);
    try {
      const updated = await worldStateAction(
        targetPlaythroughId,
        worldStateId,
        action,
        name,
        description,
      );
      if (!isRequestCurrent(sessionRef.current, ticket)) return null;
      setPlaythrough(updated);
      return null;
    } catch (e) {
      if (!isRequestCurrent(sessionRef.current, ticket)) return null;
      const msg = e instanceof Error ? e.message : String(e);
      setError(msg);
      return msg;
    } finally {
      if (isRequestCurrent(sessionRef.current, ticket)) {
        setActionLoading(false);
      }
    }
  }

  function resetTurnState(
    newPlaythrough: Playthrough | null,
    initialChoices: string[] = [],
    options?: { skipDraftFlush?: boolean },
  ) {
    // Flush the current playthrough's draft (preserving an in-flight `sendingMessage`)
    // before switching away, unless the playthrough was just deleted or a Continue turn is running.
    const oldId = sessionRef.current.activePlaythroughId;
    const nextId = newPlaythrough?.id ?? null;
    if (oldId && oldId !== nextId) {
      const draftToFlush = resolveDraftToFlushOnSwitch({
        input,
        sendingMessage,
        loading,
        skipDraftFlush: options?.skipDraftFlush,
      });
      if (draftToFlush !== null) {
        void persistDraft(oldId, draftToFlush);
      }
    }
    // Invalidate any pending loadPlaythrough and fence out all in-flight work.
    beginPlaythroughLoad(sessionRef.current);
    advancePlaythroughSession(sessionRef.current, nextId);
    abortAndClearInFlight();
    setPlaythrough(newPlaythrough);
    setChoices(initialChoices);
    const lastPatched = newPlaythrough
      ? [...(newPlaythrough.messages ?? [])]
          .reverse()
          .find((m) => m.role === "assistant" && m.patchInfo)
      : undefined;
    setLastPatchInfo(
      lastPatched?.patchInfo ?? { applied: [], rejected: [], warnings: [] },
    );
    clearTransientViewState({ clearTokenUsage: oldId !== nextId });
    if (newPlaythrough) {
      const { text, localWins } = resolveDraft(newPlaythrough);
      setInput(text);
      if (localWins && text && text !== newPlaythrough.draft)
        void persistDraft(newPlaythrough.id, text);
    } else {
      setInput("");
    }
  }

  return {
    playthrough,
    setPlaythrough: updateActivePlaythrough,
    resetTurnState,
    refreshContextUsage,
    input,
    setInput,
    canContinue,
    continueTooltip,
    choicesEnabled,
    setChoicesEnabled,
    showDebug,
    setShowDebug,
    showContextUsage,
    setShowContextUsage,
    showGenerationTime,
    setShowGenerationTime,
    showMessageTimestamps,
    setShowMessageTimestamps,
    showModelName,
    setShowModelName,
    showMessageNumbers,
    setShowMessageNumbers,
    imagePromptPreview,
    setImagePromptPreview,
    choices,
    setChoices,
    loading,
    error,
    setError,
    lastPatchInfo,
    setLastPatchInfo,
    sendingMessage,
    cancelledNotice,
    setCancelledNotice,
    failedNotice,
    setFailedNotice,
    tokenUsage,
    setTokenUsage,
    rawInput,
    setRawInput,
    rawOutput,
    setRawOutput,
    editingMessageId,
    editDraft,
    setEditDraft,
    retryTarget,
    setRetryTarget,
    retryingTarget,
    truncateTarget,
    setTruncateTarget,
    revertTarget,
    setRevertTarget,
    branchTarget,
    setBranchTarget,
    actionLoading,
    resummarizingChapterId,
    viewingChapterId,
    setViewingChapterId,
    loadPlaythrough,
    handleSend,
    handleCancel,
    imageGeneratingId,
    imagePreviewMessageId,
    imageDeletingId,
    imagePromptStartedAt,
    imageGeneratingStartedAt,
    autoImageAfterTurn,
    setAutoImageAfterTurn,
    alwaysDiscardOldImage,
    setAlwaysDiscardOldImage,
    autoScrollBehavior,
    setAutoScrollBehavior,
    messageFontSize,
    setMessageFontSize,
    imagePromptRequest,
    imagePromptError,
    setImagePromptError,
    imageProgress,
    handleGenerateImage,
    handleCancelImage,
    closeImagePrompt,
    rerunImagePrompt,
    requestDeleteImage,
    confirmDeleteImage,
    deleteImageTarget,
    setDeleteImageTarget,
    requestImageRetry,
    confirmImageRetry,
    cancelImageRetry,
    retryImageTarget,
    openImageRequestEditor,
    closeImageRequestEditor,
    saveImageRequestBody,
    resendEditedImageRequest,
    generateNewFromImageRequest,
    imageRequestEditor,
    imageSaving,
    startEdit,
    cancelEdit,
    saveEdit,
    startRetry,
    confirmTruncate,
    confirmRevert,
    confirmBranch,
    handleResummarizeChapter,
    handleWorldStateAction,
  };
}
