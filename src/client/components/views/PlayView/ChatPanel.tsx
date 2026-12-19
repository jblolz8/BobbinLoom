import type { CSSProperties } from "react";
import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  AutoScrollBehavior,
  ChatMessage,
  MessageFontSize,
  Playthrough,
  RegexScript,
} from "../../../../schemas";
import {
  attachMessageImage,
  type AttachMessageImagePayload,
  type ImageGenerationProgress,
  type TokenUsage,
} from "../../../api";
import { useElapsed } from "../../../hooks/useElapsed";
import type {
  FailedResponseNotice,
  ImagePromptRequest,
} from "../../../stores/playthroughTypes";
import { usePlaythroughStore } from "../../../stores/playthroughStore";
import { findPreviousChapterForOpening } from "../../../../engine/chapterLifecycle";
import {
  isHeadAssistantMessage,
  retryAnchorMessageId,
} from "../../../../engine/chapterRevert";
import { isVisibleStoryMessage } from "../../../../engine/storyExport";
import { triggerHaptic } from "../../../utils/haptics";
import { Button, Icon, Stack, StatusMessage } from "../../base";
import {
  CancelledTurnNotice,
  ChatDebugAccordion,
  ChatMessageCard,
  ContextMeter,
  FailedTurnNotice,
  GeneratingResponse,
  ImageViewer,
  imageProgressDisplay,
  type ImageViewerImage,
  OptimisticUserMessage,
  PromptComposer,
} from "../../common";
import { AttachImageModal } from "./AttachImageModal";
import { ImagePromptModal } from "./ImagePromptModal";
import { StorySearchBar } from "./StorySearchBar";

export type ChatPanelProps = {
  playthrough: Playthrough;
  onPlaythroughChange?: (updated: Playthrough) => void;
  input?: string;
  onInputChange?: (value: string) => void;
  onSend: () => void;
  loading: boolean;
  actionLoading: boolean;
  choices: string[];
  choicesEnabled: boolean;
  showDebug: boolean;
  showContextUsage: boolean;
  showGenerationTime?: boolean;
  showMessageTimestamps?: boolean;
  showModelName?: boolean;
  showMessageNumbers?: boolean;
  autoScrollBehavior?: AutoScrollBehavior;
  messageFontSize?: MessageFontSize;
  canContinue: boolean;
  onChoiceSelect: (choice: string) => void;
  editingMessageId: string | null;
  editDraft?: string;
  onEditDraftChange?: (value: string) => void;
  onStartEdit: (msg: ChatMessage) => void;
  onSaveEdit: () => void;
  onCancelEdit: () => void;
  onRetryRequest: (msg: ChatMessage) => void;
  /** The response a retry is replacing while the turn runs inline, so its bubble can dim. */
  retryingTargetId?: string | null;
  onSelectSwipe?: (messageId: string, index: number) => void;
  onGenerateNextSwipe?: (msg: ChatMessage) => void;
  onRequestTruncate: (msg: ChatMessage) => void;
  onRevertRequest: (msg: ChatMessage) => void;
  onBranchRequest?: (msg: ChatMessage) => void;
  lastPatchInfo: { applied: string[]; rejected: string[]; warnings: string[] };
  sendingMessage: string | null;
  cancelledNotice: string | null;
  failedNotice?: FailedResponseNotice | null;
  onDismissNotice: () => void;
  onDismissFailedNotice?: () => void;
  onCancel: () => void;
  tokenUsage: TokenUsage | null;
  viewingChapterId: string | null;
  onSelectChapter?: (chapterId: string | null) => void;
  onReturnToCurrentChapter: () => void;
  onResummarizeChapter: (chapterId: string) => void;
  resummarizingChapterId: string | null;
  rawInput: string | null;
  rawOutput: string | null;
  className?: string;
  style?: CSSProperties;
  // ── Generated images ──
  /** True when the global provider registry has at least one `kind: "image"` connection. */
  hasImageProvider?: boolean;
  imageGeneratingId?: string | null;
  imagePreviewMessageId?: string | null;
  imagePromptStartedAt?: number | null;
  imageGeneratingStartedAt?: number | null;
  imageDeletingId?: string | null;
  /** Live a1111 sampling progress while `imageGeneratingId` is running. */
  imageProgress?: ImageGenerationProgress | null;
  imagePromptRequest?: ImagePromptRequest | null;
  imagePromptError?: string | null;
  onDismissImagePromptError?: () => void;
  imageDefaultSeed?: number;
  /** Soft character limit from the active playthrough's image settings (for the counter). */
  imageCharacterLimit?: number;
  imageProviderLabel?: string;
  imageProviderModel?: string;
  continueTooltip?: string;
  onGenerateImage?: (msg: ChatMessage) => void;
  onCancelImage?: () => void;
  onDeleteImage?: (msg: ChatMessage, file: string) => void;
  /** Re-send one image's stored request body (after the confirmation). */
  onRetryImage?: (msg: ChatMessage, file: string) => void;
  /** Open the JSON request-body editor for one image. */
  onEditImageRequest?: (msg: ChatMessage, file: string) => void;
  onImagePromptGenerate?: (
    prompt: string,
    negativePrompt: string,
    seed?: number,
  ) => void;
  onImagePromptRerun?: () => void;
  onImagePromptClose?: () => void;
  /** Active Global + Preset Display-Only regex scripts (applied at display time only). */
  displayRegexScripts?: readonly RegexScript[];
  // ── Optional Phase 9B Authoring Primitives (defaults to playthroughStore) ──
  oocDirective?: string;
  onOocDirectiveChange?: (value: string) => void;
  impersonating?: boolean;
  onImpersonate?: () => void;
  onCancelImpersonate?: () => void;
  onInsertManualMessage?: (role: "user" | "assistant") => void;
  /** Jump InfoPanel straight to Journal -> Current Chapter (from ContextMeter or Memory Horizon). */
  onJumpToCurrentChapter?: () => void;
};

const STREAM_FOLLOW_THRESHOLD_PX = 160;

/**
 * Leaf-only subscriber for `streamingTurn` so incremental SSE deltas re-render
 * ONLY the generating bubble without re-rendering `ChatPanel` message cards or
 * `PlayView`.
 */
function LiveGeneratingResponse({
  playthroughId,
  showGenerationTime,
  autoScrollBehavior,
  scrollContainerRef,
}: {
  playthroughId: string;
  showGenerationTime: boolean;
  autoScrollBehavior: AutoScrollBehavior;
  scrollContainerRef: React.RefObject<HTMLDivElement | null>;
}) {
  const streamingTurn = usePlaythroughStore((s) => s.streamingTurn);
  const activeStream =
    streamingTurn && streamingTurn.targetPlaythroughId === playthroughId
      ? streamingTurn
      : null;

  useEffect(() => {
    if (autoScrollBehavior !== "bottom" || !activeStream?.narrative) return;
    const el = scrollContainerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (distanceFromBottom <= STREAM_FOLLOW_THRESHOLD_PX) {
      el.scrollTop = el.scrollHeight;
    }
  }, [activeStream?.narrative, autoScrollBehavior, scrollContainerRef]);

  return (
    <GeneratingResponse
      showGenerationTime={showGenerationTime}
      streamingNarrative={activeStream?.narrative}
      isThinking={activeStream?.thinking}
    />
  );
}

export function ChatPanel(props: ChatPanelProps) {
  const storeInput = usePlaythroughStore((s) => s.input);
  const storeSetInput = usePlaythroughStore((s) => s.setInput);
  const storeOocDirective = usePlaythroughStore((s) => s.oocDirective);
  const storeSetOocDirective = usePlaythroughStore((s) => s.setOocDirective);
  const storeImpersonating = usePlaythroughStore((s) => s.impersonating);
  const storeHandleImpersonate = usePlaythroughStore((s) => s.handleImpersonate);
  const storeHandleCancelImpersonate = usePlaythroughStore(
    (s) => s.handleCancelImpersonate,
  );
  const storeHandleInsertManualMessage = usePlaythroughStore(
    (s) => s.handleInsertManualMessage,
  );
  const storeEditDraft = usePlaythroughStore((s) => s.editDraft);
  const storeSetEditDraft = usePlaythroughStore((s) => s.setEditDraft);
  const storeImagePromptStartedAt = usePlaythroughStore(
    (s) => s.imagePromptStartedAt,
  );
  const storeImageGeneratingStartedAt = usePlaythroughStore(
    (s) => s.imageGeneratingStartedAt,
  );
  const storeImageProgress = usePlaythroughStore((s) => s.imageProgress);

  const {
    playthrough,
    onPlaythroughChange,
    input: propInput,
    onInputChange: propOnInputChange,
    onSend,
    loading,
    actionLoading,
    choices,
    choicesEnabled,
    showDebug,
    showContextUsage,
    showGenerationTime = true,
    showMessageTimestamps = true,
    showModelName = true,
    showMessageNumbers = true,
    autoScrollBehavior = "start",
    messageFontSize = "standard",
    canContinue,
    continueTooltip,
    onChoiceSelect,
    editingMessageId,
    editDraft: propEditDraft,
    onEditDraftChange: propOnEditDraftChange,
    onStartEdit,
    onSaveEdit,
    onCancelEdit,
    onRetryRequest,
    retryingTargetId = null,
    onSelectSwipe,
    onGenerateNextSwipe,
    onRequestTruncate,
    onRevertRequest,
    onBranchRequest,
    lastPatchInfo,
    sendingMessage,
    cancelledNotice,
    failedNotice,
    onDismissNotice,
    onDismissFailedNotice,
    onCancel,
    tokenUsage,
    viewingChapterId,
    onSelectChapter,
    onReturnToCurrentChapter,
    onResummarizeChapter,
    resummarizingChapterId,
    rawInput,
    rawOutput,
    className,
    hasImageProvider = false,
    imageGeneratingId = null,
    imagePreviewMessageId = null,
    imagePromptStartedAt: propImagePromptStartedAt,
    imageGeneratingStartedAt: propImageGeneratingStartedAt,
    imageDeletingId = null,
    imageProgress: propImageProgress,
    imagePromptRequest = null,
    imagePromptError = null,
    onDismissImagePromptError,
    imageDefaultSeed,
    imageCharacterLimit,
    imageProviderLabel,
    imageProviderModel,
    onGenerateImage,
    onCancelImage,
    onDeleteImage,
    onRetryImage,
    onEditImageRequest,
    onImagePromptGenerate,
    onImagePromptRerun,
    onImagePromptClose,
    displayRegexScripts,
    oocDirective: propOocDirective,
    onOocDirectiveChange: propOnOocDirectiveChange,
    impersonating: propImpersonating,
    onImpersonate: propOnImpersonate,
    onCancelImpersonate: propOnCancelImpersonate,
    onInsertManualMessage: propOnInsertManualMessage,
  } = props;

  const input = propInput ?? storeInput;
  const onInputChange = propOnInputChange ?? storeSetInput;
  const oocDirective = propOocDirective ?? storeOocDirective;
  const onOocDirectiveChange = propOnOocDirectiveChange ?? storeSetOocDirective;
  const impersonating = propImpersonating ?? storeImpersonating;
  const onImpersonate = propOnImpersonate ?? storeHandleImpersonate;
  const onCancelImpersonate =
    propOnCancelImpersonate ?? storeHandleCancelImpersonate;
  const onInsertManualMessage =
    propOnInsertManualMessage ?? storeHandleInsertManualMessage;
  const editDraft = propEditDraft ?? storeEditDraft;
  const onEditDraftChange = propOnEditDraftChange ?? storeSetEditDraft;
  const imagePromptStartedAt =
    propImagePromptStartedAt !== undefined
      ? propImagePromptStartedAt
      : storeImagePromptStartedAt;
  const imageGeneratingStartedAt =
    propImageGeneratingStartedAt !== undefined
      ? propImageGeneratingStartedAt
      : storeImageGeneratingStartedAt;
  const imageProgress =
    propImageProgress !== undefined ? propImageProgress : storeImageProgress;

  const activeDisplayScripts = useMemo(
    () =>
      (displayRegexScripts ?? []).filter(
        (s) => !s.disabled && s.markdownOnly && s.findRegex.trim().length > 0,
      ),
    [displayRegexScripts],
  );
  const displayScriptsHaveDepthBounds = useMemo(
    () =>
      activeDisplayScripts.some(
        (s) => s.minDepth != null || s.maxDepth != null,
      ),
    [activeDisplayScripts],
  );

  const activeCharNamesKey = useMemo(() => {
    const activeSet = new Set(playthrough.activeCharacters ?? []);
    const activeNames = playthrough.characters
      .filter((c) => activeSet.has(c.id))
      .map((c) => c.name);
    return activeNames.length === 1
      ? activeNames[0]
      : activeNames.length > 1
        ? activeNames.join(", ")
        : "";
  }, [playthrough.characters, playthrough.activeCharacters]);

  const regexMacroContext = useMemo(
    () => ({
      userName: playthrough.playerCharacter.name,
      charName: activeCharNamesKey || undefined,
    }),
    [playthrough.playerCharacter.name, activeCharNamesKey],
  );

  const [viewerImage, setViewerImage] = useState<ImageViewerImage | null>(null);
  const [attachTarget, setAttachTarget] = useState<ChatMessage | null>(null);
  const [attachingImage, setAttachingImage] = useState(false);
  const [attachError, setAttachError] = useState<string | null>(null);

  const handleAttachImage = useCallback(
    async (payload: AttachMessageImagePayload) => {
      if (!attachTarget) return;
      const capturedPlaythroughId = playthrough.id;
      setAttachingImage(true);
      setAttachError(null);
      try {
        const res = await attachMessageImage(
          capturedPlaythroughId,
          attachTarget.id,
          payload,
        );
        if (lastPlaythroughIdRef.current !== capturedPlaythroughId) return;
        onPlaythroughChange?.(res.playthrough);
        setAttachTarget(null);
      } catch (e) {
        if (lastPlaythroughIdRef.current !== capturedPlaythroughId) return;
        setAttachError(e instanceof Error ? e.message : String(e));
      } finally {
        if (lastPlaythroughIdRef.current === capturedPlaythroughId) {
          setAttachingImage(false);
        }
      }
    },
    [attachTarget, playthrough.id, onPlaythroughChange],
  );

  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const messagesStartRef = useRef<HTMLDivElement>(null);
  const [showScrollBottom, setShowScrollBottom] = useState(false);

  const lastPlaythroughIdRef = useRef<string | null>(null);
  const prevLoadingRef = useRef(loading);
  const prevSendingRef = useRef(sendingMessage);
  const prevMessagesLengthRef = useRef(playthrough.messages.length);

  const progressDisplay = imageGeneratingId
    ? imageProgressDisplay(imageProgress)
    : null;
  const promptElapsedMs = useElapsed(
    imagePromptStartedAt,
    imagePreviewMessageId !== null && imagePreviewMessageId !== undefined,
  );
  const renderElapsedMs = useElapsed(
    imageGeneratingStartedAt,
    imageGeneratingId !== null && imageGeneratingId !== undefined,
  );

  const handleScroll = useCallback(() => {
    const el = messagesContainerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setShowScrollBottom(distanceFromBottom > STREAM_FOLLOW_THRESHOLD_PX);
  }, []);

  const scrollToBottom = useCallback(() => {
    triggerHaptic(8);
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, []);

  const scrollToFirstPartOfMessage = useCallback((msgId: string) => {
    const performScroll = () => {
      const container = messagesContainerRef.current;
      const messageEl = document.getElementById(`message-${msgId}`);
      if (container && messageEl) {
        const containerRect = container.getBoundingClientRect();
        const messageRect = messageEl.getBoundingClientRect();
        const targetScrollTop =
          container.scrollTop + (messageRect.top - containerRect.top) - 12;
        container.scrollTo({
          top: Math.max(0, targetScrollTop),
          behavior: "smooth",
        });
        setShowScrollBottom(false);
        return true;
      }
      return false;
    };

    if (!performScroll()) {
      requestAnimationFrame(() => {
        if (!performScroll()) {
          messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
          setShowScrollBottom(false);
        }
      });
    }
  }, []);

  useEffect(() => {
    if (lastPlaythroughIdRef.current !== playthrough.id) {
      lastPlaythroughIdRef.current = playthrough.id;
      prevLoadingRef.current = loading;
      prevSendingRef.current = sendingMessage;
      prevMessagesLengthRef.current = playthrough.messages.length;
      pendingJumpMsgIdRef.current = null;
      setViewerImage(null);
      setAttachTarget(null);
      setAttachingImage(false);
      setAttachError(null);
      messagesEndRef.current?.scrollIntoView({ behavior: "auto" });
      setShowScrollBottom(false);
      return;
    }

    const wasLoading = prevLoadingRef.current;
    const wasSending = prevSendingRef.current;
    const prevCount = prevMessagesLengthRef.current;

    prevLoadingRef.current = loading;
    prevSendingRef.current = sendingMessage;
    prevMessagesLengthRef.current = playthrough.messages.length;

    if ((!wasSending && sendingMessage) || (!wasLoading && loading)) {
      messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
      setShowScrollBottom(false);
      return;
    }

    const isNowSettled =
      (wasLoading && !loading) || (wasSending && !sendingMessage);
    const lastMessage = playthrough.messages[playthrough.messages.length - 1];
    const isNewAssistantMessage =
      isNowSettled &&
      lastMessage &&
      lastMessage.role === "assistant" &&
      !lastMessage.hidden;

    if (isNewAssistantMessage) {
      if (autoScrollBehavior === "start") {
        scrollToFirstPartOfMessage(lastMessage.id);
        return;
      } else if (autoScrollBehavior === "none") {
        return;
      } else {
        messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
        setShowScrollBottom(false);
        return;
      }
    }

    if (cancelledNotice || failedNotice) {
      messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
      setShowScrollBottom(false);
      return;
    }

    if (playthrough.messages.length > prevCount) {
      if (lastMessage?.role === "assistant") {
        if (autoScrollBehavior === "start") {
          scrollToFirstPartOfMessage(lastMessage.id);
          return;
        } else if (autoScrollBehavior === "none") {
          return;
        }
      }
      messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
      setShowScrollBottom(false);
    }
  }, [
    playthrough.id,
    playthrough.messages,
    loading,
    sendingMessage,
    cancelledNotice,
    failedNotice,
    autoScrollBehavior,
    scrollToFirstPartOfMessage,
  ]);

  const pendingJumpMsgIdRef = useRef<string | null>(null);

  const handleOpenAttachImage = useCallback((targetMsg: ChatMessage) => {
    setAttachError(null);
    setAttachTarget(targetMsg);
  }, []);

  const handleJumpToMessage = useCallback(
    (messageId: string, chapterId: string | null) => {
      if (chapterId !== viewingChapterId) {
        pendingJumpMsgIdRef.current = messageId;
        if (onSelectChapter) {
          onSelectChapter(chapterId);
        } else if (chapterId === null) {
          onReturnToCurrentChapter();
        }
        return;
      }
      scrollToFirstPartOfMessage(messageId);
    },
    [
      viewingChapterId,
      onSelectChapter,
      onReturnToCurrentChapter,
      scrollToFirstPartOfMessage,
    ],
  );

  useEffect(() => {
    if (viewingChapterId === null) return;
    if (pendingJumpMsgIdRef.current) return;
    messagesStartRef.current?.scrollIntoView({ block: "start" });
  }, [viewingChapterId]);

  useEffect(() => {
    if (typeof window === "undefined" || !window.visualViewport) return;
    const vv = window.visualViewport;
    const handleViewportResize = () => {
      if (document.activeElement?.tagName === "TEXTAREA") {
        messagesEndRef.current?.scrollIntoView({
          behavior: "smooth",
          block: "end",
        });
      }
    };
    vv.addEventListener("resize", handleViewportResize);
    return () => {
      vv.removeEventListener("resize", handleViewportResize);
    };
  }, []);

  const handleInputFocus = useCallback(() => {
    setTimeout(() => {
      messagesEndRef.current?.scrollIntoView({
        behavior: "smooth",
        block: "end",
      });
    }, 250);
  }, []);

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (!loading && !impersonating && !actionLoading && (input.trim() || canContinue)) {
        triggerHaptic(10);
        onSend();
      }
    }
  }

  const handleSendClick = useCallback(() => {
    triggerHaptic(10);
    onSend();
  }, [onSend]);

  const handleChoiceClick = useCallback(
    (c: string) => {
      triggerHaptic(8);
      onChoiceSelect(c);
    },
    [onChoiceSelect],
  );

  const isViewingArchive = viewingChapterId !== null;
  const chapterName = isViewingArchive
    ? ((playthrough.chapters ?? [])[
        (playthrough.chapters ?? []).findIndex(
          (ch) => ch.id === viewingChapterId,
        )
      ]?.name ?? "Archived Chapter")
    : "";

  const showRealMessages = useMemo(
    () =>
      isViewingArchive
        ? playthrough.messages.filter((m) => m.chapterId === viewingChapterId)
        : playthrough.messages.filter((m) => !m.hidden),
    [isViewingArchive, playthrough.messages, viewingChapterId],
  );

  useEffect(() => {
    const pendingId = pendingJumpMsgIdRef.current;
    if (!pendingId) return;
    if (!showRealMessages.some((m) => m.id === pendingId)) return;
    pendingJumpMsgIdRef.current = null;
    scrollToFirstPartOfMessage(pendingId);
  }, [viewingChapterId, showRealMessages, scrollToFirstPartOfMessage]);

  const { messageIndexMap, totalStoryMessagesCount } = useMemo(() => {
    const map = new Map<string, number>();
    const allStoryMessages = playthrough.messages.filter(isVisibleStoryMessage);
    allStoryMessages.forEach((msg, idx) => {
      map.set(msg.id, idx);
    });
    return {
      messageIndexMap: map,
      totalStoryMessagesCount: allStoryMessages.length,
    };
  }, [playthrough.messages]);

  const retriableAssistantIds = useMemo(() => {
    const ids = new Set<string>();
    let sawUserSinceAssistant = false;
    for (const m of playthrough.messages) {
      if (m.role === "user") {
        sawUserSinceAssistant = true;
      } else if (m.role === "assistant") {
        if (sawUserSinceAssistant && !m.chapterId) {
          ids.add(m.id);
        }
        sawUserSinceAssistant = false;
      }
    }
    return ids;
  }, [playthrough.messages]);

  const { headAssistantId, headSwipeIndex, headSwipeCount, canGenerateHeadSwipe } =
    useMemo(() => {
      if (isViewingArchive) {
        return {
          headAssistantId: null as string | null,
          headSwipeIndex: 0,
          headSwipeCount: 1,
          canGenerateHeadSwipe: false,
        };
      }
      const last = playthrough.messages[playthrough.messages.length - 1];
      if (!last || last.hidden || !isHeadAssistantMessage(playthrough, last.id)) {
        return {
          headAssistantId: null as string | null,
          headSwipeIndex: 0,
          headSwipeCount: 1,
          canGenerateHeadSwipe: false,
        };
      }
      const swipeState =
        playthrough.headSwipeState?.messageId === last.id
          ? playthrough.headSwipeState
          : undefined;
      return {
        headAssistantId: last.id,
        headSwipeIndex: swipeState?.activeIndex ?? 0,
        headSwipeCount: swipeState?.candidates.length ?? 1,
        canGenerateHeadSwipe: retryAnchorMessageId(playthrough, last.id) !== null,
      };
    }, [isViewingArchive, playthrough]);

  const { doomedIds, firstDoomedId } = useMemo(() => {
    if (!retryingTargetId)
      return {
        doomedIds: null as Set<string> | null,
        firstDoomedId: null as string | null,
      };
    const index = playthrough.messages.findIndex(
      (message) => message.id === retryingTargetId,
    );
    if (index === -1)
      return {
        doomedIds: null as Set<string> | null,
        firstDoomedId: null as string | null,
      };
    const ids = playthrough.messages.slice(index + 1);
    return {
      doomedIds: new Set(ids.map((message) => message.id)),
      firstDoomedId: ids[0]?.id ?? null,
    };
  }, [playthrough.messages, retryingTargetId]);

  return (
    <section
      className={`chat-panel${className ? ` ${className}` : ""}`}
      data-message-font-size={messageFontSize}
      style={props.style}
    >
      <StorySearchBar
        playthrough={playthrough}
        onJumpToMessage={handleJumpToMessage}
      />
      <div className="messages-wrap">
        <div
          className="messages"
          ref={messagesContainerRef}
          onScroll={handleScroll}
        >
          {isViewingArchive ? <div ref={messagesStartRef} /> : null}
          {isViewingArchive ? (
            <StatusMessage variant="banner" tone="neutral" icon="BookOpen">
              <Stack
                direction="row"
                align="center"
                justify="between"
                gap="sm"
                wrap
              >
                <span>
                  Viewing archived chapter: <strong>{chapterName}</strong> —
                  history only. The running story is in the current chapter.
                </span>
                <Button
                  size="xs"
                  variant="secondary"
                  onClick={onReturnToCurrentChapter}
                >
                  Return to current chapter
                </Button>
              </Stack>
            </StatusMessage>
          ) : null}

          {showRealMessages.length === 0 && !sendingMessage ? (
            <p className="empty-chat">No messages yet.</p>
          ) : null}

          {(() => {
            const rawDropped = tokenUsage?.droppedHistoryMessages ?? 0;
            const horizonIndex =
              !isViewingArchive && rawDropped > 0
                ? Math.min(Math.max(0, Math.floor(rawDropped)), showRealMessages.length)
                : 0;
            const showHorizon =
              horizonIndex > 0 && horizonIndex < showRealMessages.length;

            return showRealMessages.map((msg, index) => {
              const messageIndex = messageIndexMap.get(msg.id) ?? index;
              const previousChapter = msg.chapterOpening
                ? findPreviousChapterForOpening(
                    playthrough.chapters ?? [],
                    viewingChapterId,
                  )
                : undefined;
              const isResummarizing = previousChapter
                ? resummarizingChapterId === previousChapter.id
                : false;
              const isHead = headAssistantId === msg.id;
              const isOutsideContext = showHorizon && index < horizonIndex;
              return (
                <Fragment key={msg.id}>
                  {showHorizon && index === horizonIndex ? (
                    <div
                      className="messages-horizon-divider"
                      data-testid="memory-horizon-divider"
                    >
                      <span className="messages-horizon-line" aria-hidden="true" />
                      {props.onJumpToCurrentChapter ? (
                        <button
                          type="button"
                          className="messages-horizon-pill"
                          onClick={props.onJumpToCurrentChapter}
                          title="Estimated cutoff for the next turn — open Journal → Current Chapter to summarize"
                        >
                          Above: outside next prompt (est.) · {horizonIndex}{" "}
                          {horizonIndex === 1 ? "msg" : "msgs"}
                        </button>
                      ) : (
                        <span className="messages-horizon-pill">
                          Above: outside next prompt (est.) · {horizonIndex}{" "}
                          {horizonIndex === 1 ? "msg" : "msgs"}
                        </span>
                      )}
                      <span className="messages-horizon-line" aria-hidden="true" />
                    </div>
                  ) : null}
                  {msg.id === firstDoomedId && doomedIds ? (
                    <div className="messages-doomed-note">
                      <Icon name="Trash2" size={11} />
                      <span>
                        {doomedIds.size} message{doomedIds.size === 1 ? "" : "s"}{" "}
                        after this will be discarded when the new response lands
                      </span>
                    </div>
                  ) : null}
                  <ChatMessageCard
                    message={msg}
                    messageIndex={messageIndex}
                    isRetrying={retryingTargetId === msg.id}
                    isDoomed={Boolean(doomedIds?.has(msg.id))}
                    isOutsideContext={isOutsideContext}
                    isViewingArchive={isViewingArchive}
                  previousChapterId={previousChapter?.id}
                  isResummarizing={isResummarizing}
                  showMessageNumbers={showMessageNumbers}
                  showModelName={showModelName}
                  showMessageTimestamps={showMessageTimestamps}
                  showGenerationTime={showGenerationTime}
                  actionLoading={actionLoading}
                  loading={loading}
                  isEditing={editingMessageId === msg.id}
                  editDraft={editingMessageId === msg.id ? editDraft : ""}
                  onEditDraftChange={onEditDraftChange}
                  onStartEdit={onStartEdit}
                  onSaveEdit={onSaveEdit}
                  onCancelEdit={onCancelEdit}
                  onRequestTruncate={onRequestTruncate}
                  onRetryRequest={onRetryRequest}
                  onRevertRequest={onRevertRequest}
                  onBranchRequest={onBranchRequest}
                  onResummarizeChapter={onResummarizeChapter}
                  hasImageProvider={hasImageProvider}
                  isGeneratingImage={imageGeneratingId === msg.id}
                  isPreviewingImagePrompt={imagePreviewMessageId === msg.id}
                  isDeletingImage={imageDeletingId === msg.id}
                  renderElapsedMs={
                    imageGeneratingId === msg.id ? renderElapsedMs : null
                  }
                  promptElapsedMs={
                    imagePreviewMessageId === msg.id ? promptElapsedMs : null
                  }
                  imageProgress={
                    imageGeneratingId === msg.id ? imageProgress : null
                  }
                  progressDisplay={
                    imageGeneratingId === msg.id ? progressDisplay : null
                  }
                  onGenerateImage={onGenerateImage}
                  onAttachImage={handleOpenAttachImage}
                  onCancelImage={onCancelImage}
                  onDeleteImage={onDeleteImage}
                  onRetryImage={onRetryImage}
                  onEditImageRequest={onEditImageRequest}
                  onOpenViewer={setViewerImage}
                  displayRegexScripts={activeDisplayScripts}
                  messageDepth={
                    displayScriptsHaveDepthBounds
                      ? showRealMessages.length - 1 - index
                      : 0
                  }
                  regexMacroContext={regexMacroContext}
                  canRetry={
                    msg.role !== "assistant" ||
                    retriableAssistantIds.has(msg.id)
                  }
                  isHeadAssistant={isHead}
                  swipeIndex={isHead ? headSwipeIndex : 0}
                  swipeCount={isHead ? headSwipeCount : 1}
                  canGenerateSwipe={isHead ? canGenerateHeadSwipe : false}
                  onSelectSwipe={onSelectSwipe}
                  onGenerateNextSwipe={onGenerateNextSwipe}
                />
              </Fragment>
            );
          });
          })()}

          {sendingMessage ? (
            <>
              <OptimisticUserMessage
                content={sendingMessage}
                messageNumber={totalStoryMessagesCount}
                showMessageNumbers={showMessageNumbers}
                showMessageTimestamps={showMessageTimestamps}
              />
              <LiveGeneratingResponse
                playthroughId={playthrough.id}
                showGenerationTime={showGenerationTime}
                autoScrollBehavior={autoScrollBehavior}
                scrollContainerRef={messagesContainerRef}
              />
            </>
          ) : null}

          {!sendingMessage && loading ? (
            <LiveGeneratingResponse
              playthroughId={playthrough.id}
              showGenerationTime={showGenerationTime}
              autoScrollBehavior={autoScrollBehavior}
              scrollContainerRef={messagesContainerRef}
            />
          ) : null}

          {cancelledNotice ? (
            <CancelledTurnNotice
              notice={cancelledNotice}
              onDismiss={onDismissNotice}
            />
          ) : null}

          {failedNotice ? (
            <FailedTurnNotice
              notice={failedNotice}
              onDismiss={onDismissFailedNotice ?? onDismissNotice}
            />
          ) : null}

          <div ref={messagesEndRef} />
        </div>

        {showScrollBottom ? (
          <button
            type="button"
            className="scroll-to-bottom-floating-btn"
            onClick={scrollToBottom}
            title="Scroll to bottom"
            aria-label="Scroll to bottom"
          >
            <Icon name="ArrowDown" size={16} />
          </button>
        ) : null}
      </div>

      {imagePromptRequest ? (
        <ImagePromptModal
          prompt={imagePromptRequest.prompt}
          negativePrompt={imagePromptRequest.negativePrompt}
          warnings={imagePromptRequest.warnings}
          providerLabel={imageProviderLabel}
          model={imageProviderModel}
          characterLimit={imageCharacterLimit}
          apiStyle={imagePromptRequest.apiStyle}
          defaultSeed={imageDefaultSeed}
          error={imagePromptError}
          onDismissError={onDismissImagePromptError}
          context={imagePromptRequest.context}
          generating={imageGeneratingId === imagePromptRequest.message.id}
          rerunning={imagePreviewMessageId === imagePromptRequest.message.id}
          onGenerate={(prompt, negativePrompt, seed) =>
            onImagePromptGenerate?.(prompt, negativePrompt, seed)
          }
          onRerun={() => onImagePromptRerun?.()}
          onClose={() => onImagePromptClose?.()}
          promptElapsedMs={promptElapsedMs}
          promptDurationMs={imagePromptRequest.promptDurationMs}
        />
      ) : null}

      {attachTarget ? (
        <AttachImageModal
          playthrough={playthrough}
          message={attachTarget}
          attaching={attachingImage}
          errorMessage={attachError}
          onAttach={(payload) => {
            void handleAttachImage(payload);
          }}
          onClose={() => {
            if (!attachingImage) {
              setAttachTarget(null);
              setAttachError(null);
            }
          }}
        />
      ) : null}

      <ImageViewer image={viewerImage} onClose={() => setViewerImage(null)} />

      <PromptComposer
        value={input}
        onChange={onInputChange}
        onSend={handleSendClick}
        onKeyDown={handleKeyDown}
        onFocus={handleInputFocus}
        loading={loading}
        busy={actionLoading}
        impersonating={impersonating}
        onImpersonate={onImpersonate}
        onCancelImpersonate={onCancelImpersonate}
        onInsertManualMessage={onInsertManualMessage}
        insertDisabled={Boolean(
          imageGeneratingId || imagePreviewMessageId || imageDeletingId,
        )}
        oocDirective={oocDirective}
        onOocDirectiveChange={onOocDirectiveChange}
        canContinue={canContinue}
        sendTitle={continueTooltip}
        onCancel={onCancel}
        choicesEnabled={choicesEnabled}
        choices={choices}
        onChoiceClick={handleChoiceClick}
        showComposer={!isViewingArchive}
      />

      {showContextUsage ? (
        <ContextMeter
          tokenUsage={tokenUsage}
          onJumpToCurrentChapter={props.onJumpToCurrentChapter}
        />
      ) : null}

      {showDebug ? (
        <ChatDebugAccordion
          lastPatchInfo={lastPatchInfo}
          tokenUsage={tokenUsage}
          playthrough={playthrough}
          rawInput={rawInput}
          rawOutput={rawOutput}
        />
      ) : null}
    </section>
  );
}
