import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ChatMessage, RegexScript } from "../../../../schemas";
import {
  buildImageUrl,
  getAppearanceSettings,
  getGlobalRegexScripts,
  listProviderConnections,
  resolveActiveImageConnection,
  resolveEffectivePlaythroughPromptConfig,
} from "../../../api";
import { resolveContinueTurn } from "../../../engine/playthroughSession";
import { usePlaythroughStore } from "../../../stores/playthroughStore";
import { usePreferencesStore } from "../../../stores/preferencesStore";
import {
  Card,
  CheckboxRow,
  Stack,
  StatusMessage,
  Text,
  TextInput,
} from "../../base";
import {
  ConfirmModal,
  ErrorBoundary,
  PlayWorkspace,
  RevertConfirmModal,
} from "../../common";
import { PlaythroughLibrary } from "../../library/PlaythroughLibrary";
import { ChatPanel } from "./ChatPanel";
import { ImageRequestBodyModal } from "./ImageRequestBodyModal";
import { InfoPanel } from "./InfoPanel/InfoPanel";
import { ScenePanel } from "./ScenePanel";

const TimelineModal = lazy(() =>
  import("../../modals/TimelineModal").then((m) => ({
    default: m.TimelineModal,
  })),
);

export type PlayViewProps = {
  onGoHome: (options?: { replace?: boolean; skipDraftFlush?: boolean }) => void;
  onOpenSetup: () => void;
  onSwitchPlaythrough: (
    id: string,
    options?: { replace?: boolean; skipDraftFlush?: boolean },
  ) => Promise<void>;
  onPlaythroughNavigated: (id: string, options?: { replace?: boolean }) => void;
  openCharacterManager: (editingId?: string) => void;
  onOpenTagSettings?: () => void;
  handleStartNewWithSameScenario: (
    scenarioDescription: string,
    personaId: string | undefined,
    initialCastIds: string[] | undefined,
    originalName: string,
    scenarioId?: string,
  ) => void;
  isMobile: boolean;
  mobileTab: "scene" | "chat" | "info";
  setMobileTab: (tab: "scene" | "chat" | "info") => void;
  saveLoadOpen: boolean;
  setSaveLoadOpen: (open: boolean) => void;
};

export function PlayView({
  onGoHome,
  onOpenSetup,
  onSwitchPlaythrough,
  onPlaythroughNavigated,
  openCharacterManager,
  onOpenTagSettings,
  handleStartNewWithSameScenario,
  isMobile,
  mobileTab,
  setMobileTab,
  saveLoadOpen,
  setSaveLoadOpen,
}: PlayViewProps) {
  // ── Playthrough store (atomic selectors; hot-frequency composer/progress state lives in ChatPanel) ──
  const playthrough = usePlaythroughStore((s) => s.playthrough);
  const setPlaythrough = usePlaythroughStore((s) => s.setPlaythrough);
  const setInput = usePlaythroughStore((s) => s.setInput);
  const choices = usePlaythroughStore((s) => s.choices);
  const loading = usePlaythroughStore((s) => s.loading);
  const impersonating = usePlaythroughStore((s) => s.impersonating);
  const error = usePlaythroughStore((s) => s.error);
  const setError = usePlaythroughStore((s) => s.setError);
  const lastPatchInfo = usePlaythroughStore((s) => s.lastPatchInfo);
  const sendingMessage = usePlaythroughStore((s) => s.sendingMessage);
  const cancelledNotice = usePlaythroughStore((s) => s.cancelledNotice);
  const setCancelledNotice = usePlaythroughStore((s) => s.setCancelledNotice);
  const failedNotice = usePlaythroughStore((s) => s.failedNotice);
  const setFailedNotice = usePlaythroughStore((s) => s.setFailedNotice);
  const tokenUsage = usePlaythroughStore((s) => s.tokenUsage);
  const setTokenUsage = usePlaythroughStore((s) => s.setTokenUsage);
  const refreshContextUsage = usePlaythroughStore((s) => s.refreshContextUsage);
  const rawInput = usePlaythroughStore((s) => s.rawInput);
  const rawOutput = usePlaythroughStore((s) => s.rawOutput);
  const editingMessageId = usePlaythroughStore((s) => s.editingMessageId);
  const setEditDraft = usePlaythroughStore((s) => s.setEditDraft);
  const retryTarget = usePlaythroughStore((s) => s.retryTarget);
  const setRetryTarget = usePlaythroughStore((s) => s.setRetryTarget);
  const retryingTarget = usePlaythroughStore((s) => s.retryingTarget);
  const truncateTarget = usePlaythroughStore((s) => s.truncateTarget);
  const setTruncateTarget = usePlaythroughStore((s) => s.setTruncateTarget);
  const revertTarget = usePlaythroughStore((s) => s.revertTarget);
  const setRevertTarget = usePlaythroughStore((s) => s.setRevertTarget);
  const branchTarget = usePlaythroughStore((s) => s.branchTarget);
  const setBranchTarget = usePlaythroughStore((s) => s.setBranchTarget);
  const actionLoading = usePlaythroughStore((s) => s.actionLoading);
  const resummarizingChapterId = usePlaythroughStore(
    (s) => s.resummarizingChapterId,
  );
  const viewingChapterId = usePlaythroughStore((s) => s.viewingChapterId);
  const setViewingChapterId = usePlaythroughStore((s) => s.setViewingChapterId);
  const handleSend = usePlaythroughStore((s) => s.handleSend);
  const handleCancel = usePlaythroughStore((s) => s.handleCancel);
  const startEdit = usePlaythroughStore((s) => s.startEdit);
  const cancelEdit = usePlaythroughStore((s) => s.cancelEdit);
  const saveEdit = usePlaythroughStore((s) => s.saveEdit);
  const startRetry = usePlaythroughStore((s) => s.startRetry);
  const handleRetryRequest = usePlaythroughStore((s) => s.handleRetryRequest);
  const handleGenerateNextSwipe = usePlaythroughStore(
    (s) => s.handleGenerateNextSwipe,
  );
  const handleSelectSwipe = usePlaythroughStore((s) => s.handleSelectSwipe);
  const confirmTruncate = usePlaythroughStore((s) => s.confirmTruncate);
  const confirmRevert = usePlaythroughStore((s) => s.confirmRevert);
  const confirmBranch = usePlaythroughStore((s) => s.confirmBranch);
  const handleResummarizeChapter = usePlaythroughStore(
    (s) => s.handleResummarizeChapter,
  );
  const handleWorldStateAction = usePlaythroughStore(
    (s) => s.handleWorldStateAction,
  );
  const imageGeneratingId = usePlaythroughStore((s) => s.imageGeneratingId);
  const imagePreviewMessageId = usePlaythroughStore(
    (s) => s.imagePreviewMessageId,
  );
  const imageDeletingId = usePlaythroughStore((s) => s.imageDeletingId);
  const imagePromptRequest = usePlaythroughStore((s) => s.imagePromptRequest);
  const imagePromptError = usePlaythroughStore((s) => s.imagePromptError);
  const setImagePromptError = usePlaythroughStore((s) => s.setImagePromptError);
  const handleGenerateImage = usePlaythroughStore((s) => s.handleGenerateImage);
  const handleCancelImage = usePlaythroughStore((s) => s.handleCancelImage);
  const closeImagePrompt = usePlaythroughStore((s) => s.closeImagePrompt);
  const rerunImagePrompt = usePlaythroughStore((s) => s.rerunImagePrompt);
  const requestDeleteImage = usePlaythroughStore((s) => s.requestDeleteImage);
  const confirmDeleteImage = usePlaythroughStore((s) => s.confirmDeleteImage);
  const deleteImageTarget = usePlaythroughStore((s) => s.deleteImageTarget);
  const setDeleteImageTarget = usePlaythroughStore(
    (s) => s.setDeleteImageTarget,
  );
  const retryImageTarget = usePlaythroughStore((s) => s.retryImageTarget);
  const requestImageRetry = usePlaythroughStore((s) => s.requestImageRetry);
  const confirmImageRetry = usePlaythroughStore((s) => s.confirmImageRetry);
  const cancelImageRetry = usePlaythroughStore((s) => s.cancelImageRetry);
  const imageRequestEditor = usePlaythroughStore((s) => s.imageRequestEditor);
  const openImageRequestEditor = usePlaythroughStore(
    (s) => s.openImageRequestEditor,
  );
  const closeImageRequestEditor = usePlaythroughStore(
    (s) => s.closeImageRequestEditor,
  );
  const saveImageRequestBody = usePlaythroughStore(
    (s) => s.saveImageRequestBody,
  );
  const resendEditedImageRequest = usePlaythroughStore(
    (s) => s.resendEditedImageRequest,
  );
  const generateNewFromImageRequest = usePlaythroughStore(
    (s) => s.generateNewFromImageRequest,
  );
  const imageSaving = usePlaythroughStore((s) => s.imageSaving);

  // ── Preferences store (atomic selectors) ──
  const chatPrefs = usePreferencesStore((s) => s.chat);
  const providersRevision = usePreferencesStore((s) => s.providersRevision);
  const presetsRevision = usePreferencesStore((s) => s.presetsRevision);
  const settingsSavedRevision = usePreferencesStore(
    (s) => s.settingsSavedRevision,
  );
  const lorebooksRevision = usePreferencesStore((s) => s.lorebooksRevision);
  const scenariosRevision = usePreferencesStore((s) => s.scenariosRevision);

  const continueTurn = useMemo(
    () => (playthrough ? resolveContinueTurn(playthrough.messages) : null),
    [playthrough],
  );
  const canContinue = continueTurn !== null;
  const continueTooltip = continueTurn?.tooltip;

  const [paneSwipeEnabled, setPaneSwipeEnabled] = useState(true);
  const refreshPaneSwipe = useCallback(() => {
    void getAppearanceSettings()
      .then((res) => setPaneSwipeEnabled(res.paneSwipeEnabled ?? true))
      .catch(() => {
        /* keep last known value */
      });
  }, []);

  const [retryDiscardAlways, setRetryDiscardAlways] = useState(false);
  const [timelinesOpen, setTimelinesOpen] = useState(false);
  const [branchNameInput, setBranchNameInput] = useState("");
  const [journalFocusNonce, setJournalFocusNonce] = useState(0);
  const handleJumpToCurrentChapter = useCallback(() => {
    setJournalFocusNonce((n) => n + 1);
    if (mobileTab !== "info") setMobileTab("info");
  }, [mobileTab, setMobileTab]);

  const [hasImageProvider, setHasImageProvider] = useState(false);
  const [imageConnection, setImageConnection] = useState<{
    label: string;
    model: string;
    seed?: number;
  } | null>(null);

  const refreshImageProvider = useCallback(async () => {
    try {
      const registry = await listProviderConnections();
      const active = resolveActiveImageConnection(registry);
      setHasImageProvider(active !== null);
      setImageConnection(
        active
          ? { label: active.label, model: active.model, seed: active.seed }
          : null,
      );
    } catch {
      /* keep last known state */
    }
  }, []);

  const [imageCharacterLimit, setImageCharacterLimit] = useState<
    number | undefined
  >(undefined);
  const [displayRegexScripts, setDisplayRegexScripts] = useState<RegexScript[]>(
    [],
  );

  const pinnedPresetId = playthrough?.presetId?.trim() || null;

  // Hydrate PlayView-scoped server metadata on mount and whenever providers or Settings change.
  useEffect(() => {
    if (providersRevision < 0 || settingsSavedRevision < 0) return;
    void refreshImageProvider();
  }, [refreshImageProvider, providersRevision, settingsSavedRevision]);

  useEffect(() => {
    if (settingsSavedRevision < 0) return;
    refreshPaneSwipe();
  }, [refreshPaneSwipe, settingsSavedRevision]);

  // Resolve effective Display-Only regex scripts & image character limit:
  // pinned preset wins when present on disk; unpinned or deleted pins fall back
  // cleanly to the live global Working Prompt Config (ADR-0003).
  useEffect(() => {
    if (settingsSavedRevision < 0 || presetsRevision < 0) return;
    let cancelled = false;
    void Promise.all([
      resolveEffectivePlaythroughPromptConfig(pinnedPresetId),
      getGlobalRegexScripts().catch(() => ({ scripts: [] as RegexScript[] })),
    ]).then(([effectiveConfig, globalRes]) => {
      if (cancelled) return;
      setImageCharacterLimit(
        effectiveConfig?.imageGeneration?.promptCharacterLimit,
      );
      setDisplayRegexScripts([
        ...globalRes.scripts,
        ...(effectiveConfig?.regexScripts ?? []),
      ]);
    });
    return () => {
      cancelled = true;
    };
  }, [pinnedPresetId, presetsRevision, settingsSavedRevision]);

  const activePlaythroughId = playthrough?.id ?? null;
  const attachedLorebookCount = playthrough?.lorebookIds?.length ?? 0;
  const linkedScenarioId = playthrough?.scenarioId?.trim() || null;
  const lastMeterRevisionsRef = useRef<{
    playthroughId: string | null;
    settingsSavedRevision: number;
    providersRevision: number;
    presetsRevision: number;
  }>({
    playthroughId: activePlaythroughId,
    settingsSavedRevision,
    providersRevision,
    presetsRevision,
  });

  useEffect(() => {
    const prev = lastMeterRevisionsRef.current;
    lastMeterRevisionsRef.current = {
      playthroughId: activePlaythroughId,
      settingsSavedRevision,
      providersRevision,
      presetsRevision,
    };
    if (!activePlaythroughId || prev.playthroughId !== activePlaythroughId) {
      return;
    }
    const revisionChanged =
      prev.settingsSavedRevision !== settingsSavedRevision ||
      prev.providersRevision !== providersRevision ||
      prev.presetsRevision !== presetsRevision;
    if (!revisionChanged) {
      return;
    }
    // Prompt presets, regex scripts, or active text connection contextWindow may have changed
    // while Settings was open — refresh the context meter through the fenced store action (BUG-003).
    refreshContextUsage(activePlaythroughId);
  }, [
    activePlaythroughId,
    settingsSavedRevision,
    providersRevision,
    presetsRevision,
    refreshContextUsage,
  ]);

  useEffect(() => {
    if (
      !activePlaythroughId ||
      lorebooksRevision === 0 ||
      attachedLorebookCount === 0
    ) {
      return;
    }
    // An attached lorebook's entries may have been edited or deleted in the Lorebooks modal.
    refreshContextUsage(activePlaythroughId);
  }, [
    activePlaythroughId,
    lorebooksRevision,
    attachedLorebookCount,
    refreshContextUsage,
  ]);

  useEffect(() => {
    if (
      !activePlaythroughId ||
      scenariosRevision === 0 ||
      !linkedScenarioId
    ) {
      return;
    }
    // A linked scenario card may have been edited or deleted in the Scenarios modal.
    refreshContextUsage(activePlaythroughId);
  }, [
    activePlaythroughId,
    scenariosRevision,
    linkedScenarioId,
    refreshContextUsage,
  ]);

  const handleRevertRequest = useCallback(
    (msg: ChatMessage) =>
      setRevertTarget({ kind: "message", id: msg.id, label: msg.content }),
    [setRevertTarget],
  );
  const handleSendAction = useCallback(() => {
    void handleSend();
  }, [handleSend]);
  const handleSaveEditAction = useCallback(() => {
    void saveEdit();
  }, [saveEdit]);
  const handleGenerateImageAction = useCallback(
    (msg: ChatMessage) => {
      void handleGenerateImage(msg);
    },
    [handleGenerateImage],
  );
  const handleDeleteImageAction = useCallback(
    (msg: ChatMessage, file: string) => requestDeleteImage(msg, file),
    [requestDeleteImage],
  );
  const handleRetryImageAction = useCallback(
    (msg: ChatMessage, file: string) => requestImageRetry(msg, file),
    [requestImageRetry],
  );
  const handleEditImageRequestAction = useCallback(
    (msg: ChatMessage, file: string) => {
      void openImageRequestEditor(msg, file);
    },
    [openImageRequestEditor],
  );
  const handleRetryRequestAction = useCallback(
    (msg: ChatMessage) => {
      void handleRetryRequest(msg);
    },
    [handleRetryRequest],
  );
  const handleGenerateNextSwipeAction = useCallback(
    (msg: ChatMessage) => {
      void handleGenerateNextSwipe(msg);
    },
    [handleGenerateNextSwipe],
  );
  const handleSelectSwipeAction = useCallback(
    (messageId: string, index: number) => {
      void handleSelectSwipe(messageId, index);
    },
    [handleSelectSwipe],
  );
  const handleReturnToCurrentChapter = useCallback(
    () => setViewingChapterId(null),
    [setViewingChapterId],
  );

  if (!playthrough) return null;

  function handleCurrentDeleted(remainingIds: string[]) {
    if (remainingIds.length > 0) {
      void onSwitchPlaythrough(remainingIds[0], {
        replace: true,
        skipDraftFlush: true,
      });
    } else {
      onGoHome({ replace: true, skipDraftFlush: true });
    }
  }

  return (
    <PlayWorkspace
      isMobile={isMobile}
      activePane={mobileTab}
      onSelectPane={setMobileTab}
      paneSwipeEnabled={paneSwipeEnabled}
      topBanner={
        error ? (
          <StatusMessage variant="banner" tone="err" className="error-box">
            {error}
          </StatusMessage>
        ) : null
      }
      renderScenePane={(paneProps) => (
        <ScenePanel
          playthrough={playthrough}
          onPlaythroughChange={setPlaythrough}
          onOpenTimelines={() => setTimelinesOpen(true)}
          actionLoading={actionLoading}
          onWorldStateAction={handleWorldStateAction}
          {...paneProps}
        />
      )}
      renderChatPane={(paneProps) => (
        <ChatPanel
          playthrough={playthrough}
          onPlaythroughChange={setPlaythrough}
          onInputChange={setInput}
          onSend={handleSendAction}
          loading={loading}
          actionLoading={actionLoading}
          choices={choices}
          choicesEnabled={chatPrefs.choicesEnabled}
          showDebug={chatPrefs.showDebug}
          showContextUsage={chatPrefs.showContextUsage}
          showGenerationTime={chatPrefs.showGenerationTime}
          showMessageTimestamps={chatPrefs.showMessageTimestamps}
          showModelName={chatPrefs.showModelName}
          showMessageNumbers={chatPrefs.showMessageNumbers}
          autoScrollBehavior={chatPrefs.autoScrollBehavior}
          messageFontSize={chatPrefs.messageFontSize}
          canContinue={canContinue}
          onChoiceSelect={setInput}
          editingMessageId={editingMessageId}
          onEditDraftChange={setEditDraft}
          onStartEdit={startEdit}
          onSaveEdit={handleSaveEditAction}
          onCancelEdit={cancelEdit}
          onRetryRequest={handleRetryRequestAction}
          retryingTargetId={retryingTarget?.messageId ?? null}
          onSelectSwipe={handleSelectSwipeAction}
          onGenerateNextSwipe={handleGenerateNextSwipeAction}
          onRequestTruncate={setTruncateTarget}
          onRevertRequest={handleRevertRequest}
          onBranchRequest={setBranchTarget}
          lastPatchInfo={lastPatchInfo}
          sendingMessage={sendingMessage}
          cancelledNotice={cancelledNotice}
          failedNotice={failedNotice}
          onDismissNotice={() => setCancelledNotice(null)}
          onDismissFailedNotice={() => setFailedNotice(null)}
          onCancel={handleCancel}
          tokenUsage={tokenUsage}
          rawInput={rawInput}
          rawOutput={rawOutput}
          viewingChapterId={viewingChapterId}
          onSelectChapter={setViewingChapterId}
          onReturnToCurrentChapter={handleReturnToCurrentChapter}
          onResummarizeChapter={handleResummarizeChapter}
          resummarizingChapterId={resummarizingChapterId}
          hasImageProvider={hasImageProvider}
          imageGeneratingId={imageGeneratingId}
          imagePreviewMessageId={imagePreviewMessageId}
          imageDeletingId={imageDeletingId}
          imagePromptRequest={imagePromptRequest}
          imagePromptError={imagePromptError}
          onDismissImagePromptError={() => setImagePromptError(null)}
          imageDefaultSeed={imageConnection?.seed}
          imageCharacterLimit={imageCharacterLimit}
          imageProviderLabel={imageConnection?.label}
          imageProviderModel={imageConnection?.model}
          continueTooltip={continueTooltip}
          onGenerateImage={handleGenerateImageAction}
          onCancelImage={handleCancelImage}
          onDeleteImage={handleDeleteImageAction}
          onRetryImage={handleRetryImageAction}
          onEditImageRequest={handleEditImageRequestAction}
          onImagePromptGenerate={(prompt, negativePrompt, seed) => {
            const request = imagePromptRequest;
            if (!request) return;
            void handleGenerateImage(request.message, {
              promptOverride: prompt,
              negativeOverride: negativePrompt,
              seed,
            });
          }}
          onImagePromptRerun={() => {
            void rerunImagePrompt();
          }}
          onImagePromptClose={closeImagePrompt}
          onJumpToCurrentChapter={handleJumpToCurrentChapter}
          displayRegexScripts={displayRegexScripts}
          {...paneProps}
        />
      )}
      renderInfoPane={(paneProps) => (
        <InfoPanel
          playthrough={playthrough}
          tokenUsage={tokenUsage}
          journalFocusNonce={journalFocusNonce}
          onPlaythroughChange={(updater, options) => {
            setPlaythrough((prev) => {
              if (!prev) return typeof updater === "function" ? null : updater;
              return typeof updater === "function" ? updater(prev) : updater;
            }, options);
          }}
          onViewChapter={(chapterId) => {
            setViewingChapterId(chapterId);
            if (mobileTab !== "chat") setMobileTab("chat");
          }}
          onCloseChapterComplete={(tu) => setTokenUsage(tu)}
          onRevertToChapter={(chapterId, name) =>
            setRevertTarget({ kind: "chapter", id: chapterId, label: name })
          }
          onResummarizeChapter={(chapterId) => {
            void handleResummarizeChapter(chapterId);
          }}
          resummarizingChapterId={resummarizingChapterId}
          onStartNewWithSameScenario={(sd, pid, cids, name, scenarioId) =>
            handleStartNewWithSameScenario(sd, pid, cids, name, scenarioId)
          }
          onOpenLibrary={(templateId) => openCharacterManager(templateId)}
          onOpenTimelines={() => setTimelinesOpen(true)}
          actionLoading={actionLoading}
          isBusy={loading || actionLoading || impersonating}
          imagePromptPreview={chatPrefs.imagePromptPreview}
          {...paneProps}
        />
      )}
    >
      {saveLoadOpen ? (
        <PlaythroughLibrary
          variant="dialog"
          open={saveLoadOpen}
          currentPlaythroughId={playthrough.id}
          onOpen={(id) => {
            setSaveLoadOpen(false);
            void onSwitchPlaythrough(id);
          }}
          onNewPlaythrough={() => {
            setSaveLoadOpen(false);
            onOpenSetup();
          }}
          onClose={() => setSaveLoadOpen(false)}
          onCurrentDeleted={handleCurrentDeleted}
          onCurrentRenamed={setPlaythrough}
          onOpenTagSettings={
            onOpenTagSettings
              ? () => {
                  setSaveLoadOpen(false);
                  onOpenTagSettings();
                }
              : undefined
          }
          onError={setError}
        />
      ) : null}

      {deleteImageTarget ? (
        <ConfirmModal
          title="Remove this image?"
          message={
            playthrough.cover?.file === deleteImageTarget.file
              ? "It is removed from this message. The file is deleted if nothing else uses it — and this image is your playthrough's cover, so the cover falls back to the latest remaining image."
              : "It is removed from this message. The file is deleted if nothing else uses it."
          }
          confirmLabel={
            imageDeletingId === deleteImageTarget.messageId
              ? "Removing…"
              : "Yes, remove"
          }
          danger
          maxWidth={420}
          isLoading={imageDeletingId === deleteImageTarget.messageId}
          onConfirm={() => {
            void confirmDeleteImage();
          }}
          onCancel={() => setDeleteImageTarget(null)}
        >
          <Card variant="panel" padding="xs" fullWidth>
            <Card.Cover aspect="square">
              <img
                src={buildImageUrl(deleteImageTarget.file, playthrough.id)}
                alt={deleteImageTarget.prompt.slice(0, 120)}
                title={deleteImageTarget.prompt}
              />
            </Card.Cover>
          </Card>
        </ConfirmModal>
      ) : null}

      {imageRequestEditor ? (
        <ImageRequestBodyModal
          body={imageRequestEditor.body}
          connection={imageRequestEditor.connection}
          image={imageRequestEditor.image}
          saving={imageSaving}
          onSave={async (body) => await saveImageRequestBody(body)}
          onResend={async (body) => await resendEditedImageRequest(body)}
          onGenerateNew={async (body) =>
            await generateNewFromImageRequest(body)
          }
          onClose={closeImageRequestEditor}
        />
      ) : null}

      {retryImageTarget ? (
        <ConfirmModal
          title="Re-send this request body?"
          message="The image provider receives this body — the text model is not called, and the seed, size and checkpoint it names are sent as they stand. The image above is replaced once the new one arrives, so nothing is lost if the render fails."
          confirmLabel={
            imageGeneratingId === retryImageTarget.message.id
              ? "Generating…"
              : "Replace image"
          }
          danger
          maxWidth={460}
          isLoading={imageGeneratingId === retryImageTarget.message.id}
          onConfirm={() => {
            void confirmImageRetry(retryDiscardAlways);
          }}
          onCancel={() => {
            setRetryDiscardAlways(false);
            cancelImageRetry();
          }}
        >
          <Stack direction="column" align="stretch" gap="sm" fullWidth>
            <Card variant="panel" padding="xs" fullWidth>
              <Card.Cover aspect="square">
                <img
                  src={buildImageUrl(retryImageTarget.file, playthrough.id)}
                  alt={retryImageTarget.prompt.slice(0, 120)}
                  title={retryImageTarget.prompt}
                />
              </Card.Cover>
            </Card>
            <CheckboxRow
              checked={retryDiscardAlways}
              onChange={(e) => setRetryDiscardAlways(e.target.checked)}
              disabled={imageGeneratingId === retryImageTarget.message.id}
              title="Always discard old image"
            />
          </Stack>
        </ConfirmModal>
      ) : null}

      {retryTarget ? (
        <RevertConfirmModal
          playthrough={playthrough}
          mode="retry"
          target={{
            kind: "message",
            id: retryTarget.id,
            label: retryTarget.content,
          }}
          onConfirm={() => {
            void startRetry();
          }}
          onCancel={() => setRetryTarget(null)}
        />
      ) : null}

      {revertTarget ? (
        <RevertConfirmModal
          playthrough={playthrough}
          target={revertTarget}
          isLoading={actionLoading}
          onConfirm={() => {
            void confirmRevert();
          }}
          onCancel={() => setRevertTarget(null)}
        />
      ) : null}

      {truncateTarget ? (
        <ConfirmModal
          title="Delete up to here?"
          message="This will permanently delete this message and everything after it, reverting the world state to this point. This cannot be undone."
          confirmLabel={actionLoading ? "Deleting…" : "Yes, delete"}
          danger
          isLoading={actionLoading}
          onConfirm={() => {
            void confirmTruncate();
          }}
          onCancel={() => setTruncateTarget(null)}
        >
          <Card variant="panel" padding="sm" fullWidth>
            <Text
              as="p"
              size="xs"
              tone="secondary"
              italic
              leading="relaxed"
              preWrap
            >
              {truncateTarget.content.slice(0, 200)}
              {truncateTarget.content.length > 200 ? "…" : ""}
            </Text>
          </Card>
        </ConfirmModal>
      ) : null}

      {branchTarget ? (
        <ConfirmModal
          title="Branch into New Timeline?"
          message="Create a new playthrough timeline branching off right after this message. The world state will be rolled back to this point, leaving your current playthrough untouched."
          confirmLabel={actionLoading ? "Branching…" : "Create Branch & Switch"}
          maxWidth={500}
          isLoading={actionLoading}
          onConfirm={async () => {
            const name = branchNameInput.trim();
            setBranchNameInput("");
            const branched = await confirmBranch(name || undefined);
            if (branched) {
              onPlaythroughNavigated(branched.id);
            }
          }}
          onCancel={() => {
            setBranchTarget(null);
            setBranchNameInput("");
          }}
        >
          <Stack direction="column" align="stretch" gap="sm" fullWidth>
            <Card variant="panel" padding="sm" fullWidth>
              <Text
                as="p"
                size="xs"
                tone="secondary"
                italic
                leading="relaxed"
                preWrap
              >
                {branchTarget.content.slice(0, 200)}
                {branchTarget.content.length > 200 ? "…" : ""}
              </Text>
            </Card>
            <TextInput
              label="Branch Name (optional)"
              value={branchNameInput}
              onChange={(e) => setBranchNameInput(e.target.value)}
              placeholder={`${playthrough.name} (Branch T${branchTarget.turn ?? playthrough.turn})`}
              disabled={actionLoading}
            />
          </Stack>
        </ConfirmModal>
      ) : null}

      {timelinesOpen ? (
        <ErrorBoundary
          resetKeys={[timelinesOpen]}
          fallbackTitle="Timelines dialog encountered a display error"
          onReset={() => setTimelinesOpen(false)}
          showReload
        >
          <Suspense fallback={null}>
            <TimelineModal
              open={timelinesOpen}
              onClose={() => setTimelinesOpen(false)}
              activePlaythrough={playthrough}
              onSwitchPlaythrough={onSwitchPlaythrough}
            />
          </Suspense>
        </ErrorBoundary>
      ) : null}
    </PlayWorkspace>
  );
}
