import { useEffect, useRef, useState } from "react";
import {
  applyAvatarShapeTheme,
  applyCoverAspect,
  applyTheme,
  applyWorkspaceWidth,
  createPlaythrough,
  generatePlaythrough,
  getGenerationProgress,
  getAppearanceSettings,
  listCharacters,
  listLorebooks,
  listPersonas,
  type Persona,
  type ScenarioPreferences,
} from "./api";
import type { CharacterTemplate, LorebookSummary } from "../schemas";
import { collectCardSettings } from "../engine/characterCards";
import { usePlaythrough } from "./hooks/usePlaythrough";
import { useResponsive } from "./hooks/useResponsive";
import { useModalState } from "./hooks/useModalState";
import { HomeView, type HomeTab } from "./components/views/HomeView";
import { DocsView } from "./components/views/DocsView";
import {
  CreateNewPlaythroughView,
  defaultSetupForm,
  type SetupFormState,
} from "./components/views/CreateNewPlaythroughView";
import { PlayView } from "./components/views/PlayView/PlayView";
import { SettingsModal } from "./components/modals/SettingsModal";
import { CharacterLibrary } from "./components/library/CharacterLibrary";
import { LorebookLibrary } from "./components/library/LorebookLibrary";
import { PersonaLibrary } from "./components/library/PersonaLibrary";
import { AppHeader } from "./components/navigation/AppHeader";

type AppView = "play" | "setup" | "home";

export default function App() {
  const [view, setView] = useState<AppView>("home");
  const [homeTab, setHomeTab] = useState<HomeTab>("playthroughs");
  /** Docs as a dialog, so they are reachable from inside a playthrough too. */
  const [docsOpen, setDocsOpen] = useState(false);
  const [saveLoadOpen, setSaveLoadOpen] = useState(false);

  // Custom Hooks
  const playthroughHook = usePlaythrough();
  const responsiveHook = useResponsive();
  const modalHook = useModalState();

  // Setup state
  const [setupForm, setSetupForm] = useState<SetupFormState>(defaultSetupForm);
  const [generating, setGenerating] = useState(false);
  const [genProgressPhase, setGenProgressPhase] = useState<string | null>(null);
  const [genError, setGenError] = useState<string | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  // Persona picker state (setup view)
  const [personas, setPersonas] = useState<Persona[]>([]);
  const [selectedPersonaId, setSelectedPersonaId] = useState<string>("");

  // Cast & Lorebook pickers (setup view)
  const [castLibrary, setCastLibrary] = useState<CharacterTemplate[]>([]);
  const [selectedCastIds, setSelectedCastIds] = useState<string[]>([]);
  const [lorebookLibrary, setLorebookLibrary] = useState<LorebookSummary[]>([]);
  const [selectedLorebookIds, setSelectedLorebookIds] = useState<string[]>([]);

  // Existing-setting selector fed by imported CCv2 card scenarios (D7/F6)
  const [cardSettings, setCardSettings] = useState<
    Array<{ title: string; scenario: string }>
  >([]);

  // Live appearance re-apply only: the server paints these tokens into the first frame it serves,
  // so nothing is read from the device here. The GET covers a theme changed on another device.
  useEffect(() => {
    getAppearanceSettings()
      .then((res) => {
        if (res.avatarShape) applyAvatarShapeTheme(res.avatarShape);
        if (res.coverAspect) applyCoverAspect(res.coverAspect);
        if (typeof res.workspaceWidthPercent === "number")
          applyWorkspaceWidth(res.workspaceWidthPercent);
        applyTheme({
          themeMode: res.themeMode,
          themePreset: res.themePreset,
          customThemeColors: res.customThemeColors,
          adaptDisplayHtmlLightMode: res.adaptDisplayHtmlLightMode,
        });
      })
      .catch(() => {
        /* silent */
      });
  }, []);

  // --- New Playthrough Setup ---

  function openSetup(initial?: {
    form?: Partial<SetupFormState>;
    personaId?: string;
    castIds?: string[];
    lorebookIds?: string[];
  }) {
    setSetupForm({ ...defaultSetupForm, ...initial?.form });
    setGenError(null);
    modalHook.openSetup();
    if (initial?.personaId) setSelectedPersonaId(initial.personaId);
    void loadPersonasForPicker(initial?.personaId);
    void loadCastLibrary(initial?.castIds);
    void loadLorebookLibrary(initial?.lorebookIds);
    void loadCardSettings();
  }

  async function loadCardSettings() {
    try {
      setCardSettings(collectCardSettings(await listCharacters()));
    } catch {
      setCardSettings([]);
    }
  }

  async function loadPersonasForPicker(preSelectPersonaId?: string) {
    try {
      const all = await listPersonas();
      setPersonas(all);
      if (preSelectPersonaId && all.some((p) => p.id === preSelectPersonaId)) {
        setSelectedPersonaId(preSelectPersonaId);
        return;
      }
      const def = all.find((p) => p.isDefault) ?? all[0];
      if (def) setSelectedPersonaId(def.id);
    } catch {
      /* silent */
    }
  }

  async function loadCastLibrary(preSelectIds?: string[]) {
    try {
      const library = await listCharacters();
      setCastLibrary(library);
      if (preSelectIds && preSelectIds.length > 0) {
        const available = preSelectIds.filter((id) =>
          library.some((t) => t.id === id),
        );
        setSelectedCastIds(available);
      } else {
        setSelectedCastIds([]);
      }
    } catch {
      setCastLibrary([]);
      setSelectedCastIds([]);
    }
  }

  function toggleCastId(id: string) {
    setSelectedCastIds((prev) =>
      prev.includes(id) ? prev.filter((c) => c !== id) : [...prev, id],
    );
  }

  async function loadLorebookLibrary(preSelectIds?: string[]) {
    try {
      const library = await listLorebooks();
      setLorebookLibrary(library);
      if (preSelectIds && preSelectIds.length > 0) {
        const available = preSelectIds.filter((id) =>
          library.some((lb) => lb.id === id),
        );
        setSelectedLorebookIds(available);
      } else {
        setSelectedLorebookIds([]);
      }
    } catch {
      setLorebookLibrary([]);
      setSelectedLorebookIds([]);
    }
  }

  async function refreshLorebookLibraryPreservingSelection() {
    try {
      const library = await listLorebooks();
      setLorebookLibrary(library);
      setSelectedLorebookIds((prev) =>
        prev.filter((id) => library.some((lb) => lb.id === id)),
      );
    } catch {
      /* keep current list on transient failure */
    }
  }

  function toggleLorebookId(id: string) {
    setSelectedLorebookIds((prev) =>
      prev.includes(id) ? prev.filter((c) => c !== id) : [...prev, id],
    );
  }

  async function handleGenerate() {
    setGenerating(true);
    setGenError(null);
    const controller = new AbortController();
    abortControllerRef.current = controller;

    const sessionId = `gen_${Math.random().toString(36).substring(2)}`;

    const pollProgress = setInterval(async () => {
      try {
        const p = await getGenerationProgress(sessionId);
        if (p.active && p.phase) {
          setGenProgressPhase(p.phase);
        } else if (!p.active) {
          setGenProgressPhase(null);
        }
      } catch (e) {
        /* ignore */
      }
    }, 500);

    try {
      const prefs: ScenarioPreferences = {
        name: setupForm.name || "New Adventure",
        setting: setupForm.setting || undefined,
        allowAdditionalCharacters: setupForm.allowAdditionalCharacters,
      };
      const response = await generatePlaythrough(
        prefs,
        selectedPersonaId,
        selectedCastIds,
        setupForm.generateOpeningChoices,
        setupForm.openingMode,
        selectedLorebookIds,
        undefined,
        setupForm.providerId || undefined,
        controller.signal,
        sessionId,
      );
      playthroughHook.resetTurnState(response.state, response.choices ?? []);
      playthroughHook.setTokenUsage(response.tokenUsage ?? null);
      playthroughHook.setRawInput(response.rawInput ?? null);
      playthroughHook.setRawOutput(response.rawOutput ?? null);
      modalHook.closeModal();
      setView("play");
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") {
        setGenError("Scenario generation cancelled.");
      } else {
        setGenError(e instanceof Error ? e.message : String(e));
      }
    } finally {
      clearInterval(pollProgress);
      setGenerating(false);
      setGenProgressPhase(null);
      abortControllerRef.current = null;
    }
  }

  function handleCancelGenerate() {
    abortControllerRef.current?.abort();
  }

  async function handleStartBlank() {
    setGenError(null);
    try {
      const created = await createPlaythrough(
        setupForm.name || "New Story",
        selectedPersonaId || undefined,
        selectedCastIds,
        true,
        selectedLorebookIds,
        setupForm.setting || undefined,
      );
      playthroughHook.resetTurnState(created);
      modalHook.closeModal();
      setView("play");
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setGenError(message);
      playthroughHook.setError(message);
    }
  }

  function handleStartNewWithSameScenario(
    scenarioDescription: string,
    personaId: string | undefined,
    initialCastIds: string[] | undefined,
    originalName: string,
    lorebookIds?: string[],
  ) {
    setSelectedPersonaId(personaId ?? "");
    openSetup({
      form: {
        name: `${originalName} (new)`,
        setting: scenarioDescription,
      },
      personaId,
      castIds: initialCastIds,
      lorebookIds: lorebookIds ?? playthroughHook.playthrough?.lorebookIds,
    });
  }

  function handlePersonasChanged(refreshed: Persona[]) {
    const prevDef = personas.find((p) => p.isDefault);
    const nextDef = refreshed.find((p) => p.isDefault) ?? refreshed[0];
    setPersonas(refreshed);
    if (
      !selectedPersonaId ||
      !refreshed.some((p) => p.id === selectedPersonaId) ||
      (nextDef && prevDef?.id !== nextDef.id)
    ) {
      setSelectedPersonaId(nextDef?.id ?? "");
    }
  }

  const prevLorebookModalOpenRef = useRef(modalHook.lorebookManagerOpen);
  useEffect(() => {
    if (prevLorebookModalOpenRef.current && !modalHook.lorebookManagerOpen) {
      void refreshLorebookLibraryPreservingSelection();
    }
    prevLorebookModalOpenRef.current = modalHook.lorebookManagerOpen;
  }, [modalHook.lorebookManagerOpen]);

  function handleOpenModal(
    modal:
      | "playthroughs"
      | "characters"
      | "lorebooks"
      | "personas"
      | "settings",
  ) {
    switch (modal) {
      case "playthroughs":
        setSaveLoadOpen(true);
        break;
      case "characters":
        modalHook.openCharacter();
        break;
      case "lorebooks":
        modalHook.openLorebook();
        break;
      case "personas":
        modalHook.openPersona();
        break;
      case "settings":
        modalHook.openSettings();
        break;
    }
  }

  // --- RENDER ---

  const currentView =
    view === "home" || !playthroughHook.playthrough ? "home" : view;

  return (
    <div className="app-root">
      <AppHeader
        view={currentView}
        activeHomeTab={homeTab}
        onSelectHomeTab={setHomeTab}
        activePlaythroughName={playthroughHook.playthrough?.name ?? null}
        onOpenModal={handleOpenModal}
        onGoHome={() => setView("home")}
        onNewPlaythrough={openSetup}
        onOpenSettings={() => modalHook.openSettings()}
        onOpenDocs={() => setDocsOpen(true)}
        isMobile={responsiveHook.isMobile}
      />

      {currentView === "home" ? (
        <HomeView
          activeTab={homeTab}
          onOpenPlaythrough={(p) => {
            playthroughHook.resetTurnState(p);
            setView("play");
          }}
          onNewPlaythrough={openSetup}
          onOpenSettings={modalHook.openSettings}
          onPersonasChanged={handlePersonasChanged}
        />
      ) : (
        <PlayView
          playthrough={playthroughHook.playthrough!}
          setPlaythrough={playthroughHook.setPlaythrough}
          resetTurnState={playthroughHook.resetTurnState}
          onGoHome={() => setView("home")}
          onOpenSetup={openSetup}
          choicesEnabled={playthroughHook.choicesEnabled}
          setChoicesEnabled={playthroughHook.setChoicesEnabled}
          showDebug={playthroughHook.showDebug}
          setShowDebug={playthroughHook.setShowDebug}
          showContextUsage={playthroughHook.showContextUsage}
          setShowContextUsage={playthroughHook.setShowContextUsage}
          showGenerationTime={playthroughHook.showGenerationTime}
          setShowGenerationTime={playthroughHook.setShowGenerationTime}
          showMessageTimestamps={playthroughHook.showMessageTimestamps}
          setShowMessageTimestamps={playthroughHook.setShowMessageTimestamps}
          showModelName={playthroughHook.showModelName}
          setShowModelName={playthroughHook.setShowModelName}
          showMessageNumbers={playthroughHook.showMessageNumbers}
          setShowMessageNumbers={playthroughHook.setShowMessageNumbers}
          autoScrollBehavior={playthroughHook.autoScrollBehavior}
          setAutoScrollBehavior={playthroughHook.setAutoScrollBehavior}
          messageFontSize={playthroughHook.messageFontSize}
          setMessageFontSize={playthroughHook.setMessageFontSize}
          choices={playthroughHook.choices}
          input={playthroughHook.input}
          setInput={playthroughHook.setInput}
          loading={playthroughHook.loading}
          error={playthroughHook.error}
          setError={playthroughHook.setError}
          lastPatchInfo={playthroughHook.lastPatchInfo}
          sendingMessage={playthroughHook.sendingMessage}
          cancelledNotice={playthroughHook.cancelledNotice}
          failedNotice={playthroughHook.failedNotice}
          tokenUsage={playthroughHook.tokenUsage}
          setTokenUsage={playthroughHook.setTokenUsage}
          refreshContextUsage={playthroughHook.refreshContextUsage}
          rawInput={playthroughHook.rawInput}
          rawOutput={playthroughHook.rawOutput}
          editingMessageId={playthroughHook.editingMessageId}
          editDraft={playthroughHook.editDraft}
          setEditDraft={playthroughHook.setEditDraft}
          retryTarget={playthroughHook.retryTarget}
          setRetryTarget={playthroughHook.setRetryTarget}
          truncateTarget={playthroughHook.truncateTarget}
          setTruncateTarget={playthroughHook.setTruncateTarget}
          revertTarget={playthroughHook.revertTarget}
          setRevertTarget={playthroughHook.setRevertTarget}
          branchTarget={playthroughHook.branchTarget}
          setBranchTarget={playthroughHook.setBranchTarget}
          canContinue={playthroughHook.canContinue}
          continueTooltip={playthroughHook.continueTooltip}
          actionLoading={playthroughHook.actionLoading}
          resummarizingChapterId={playthroughHook.resummarizingChapterId}
          viewingChapterId={playthroughHook.viewingChapterId}
          setViewingChapterId={playthroughHook.setViewingChapterId}
          loadPlaythrough={playthroughHook.loadPlaythrough}
          handleSend={playthroughHook.handleSend}
          handleCancel={playthroughHook.handleCancel}
          imagePromptPreview={playthroughHook.imagePromptPreview}
          setImagePromptPreview={playthroughHook.setImagePromptPreview}
          autoImageAfterTurn={playthroughHook.autoImageAfterTurn}
          setAutoImageAfterTurn={playthroughHook.setAutoImageAfterTurn}
          imageGeneratingId={playthroughHook.imageGeneratingId}
          imagePreviewMessageId={playthroughHook.imagePreviewMessageId}
          imageDeletingId={playthroughHook.imageDeletingId}
          imagePromptStartedAt={playthroughHook.imagePromptStartedAt}
          imageGeneratingStartedAt={playthroughHook.imageGeneratingStartedAt}
          imageProgress={playthroughHook.imageProgress}
          imagePromptRequest={playthroughHook.imagePromptRequest}
          imagePromptError={playthroughHook.imagePromptError}
          setImagePromptError={playthroughHook.setImagePromptError}
          handleGenerateImage={playthroughHook.handleGenerateImage}
          handleCancelImage={playthroughHook.handleCancelImage}
          closeImagePrompt={playthroughHook.closeImagePrompt}
          rerunImagePrompt={playthroughHook.rerunImagePrompt}
          requestDeleteImage={playthroughHook.requestDeleteImage}
          confirmDeleteImage={playthroughHook.confirmDeleteImage}
          deleteImageTarget={playthroughHook.deleteImageTarget}
          setDeleteImageTarget={playthroughHook.setDeleteImageTarget}
          retryImageTarget={playthroughHook.retryImageTarget}
          requestImageRetry={playthroughHook.requestImageRetry}
          confirmImageRetry={playthroughHook.confirmImageRetry}
          cancelImageRetry={playthroughHook.cancelImageRetry}
          imageRequestEditor={playthroughHook.imageRequestEditor}
          openImageRequestEditor={playthroughHook.openImageRequestEditor}
          closeImageRequestEditor={playthroughHook.closeImageRequestEditor}
          saveImageRequestBody={playthroughHook.saveImageRequestBody}
          resendEditedImageRequest={playthroughHook.resendEditedImageRequest}
          generateNewFromImageRequest={
            playthroughHook.generateNewFromImageRequest
          }
          imageSaving={playthroughHook.imageSaving}
          alwaysDiscardOldImage={playthroughHook.alwaysDiscardOldImage}
          setAlwaysDiscardOldImage={playthroughHook.setAlwaysDiscardOldImage}
          startEdit={playthroughHook.startEdit}
          cancelEdit={playthroughHook.cancelEdit}
          saveEdit={playthroughHook.saveEdit}
          startRetry={playthroughHook.startRetry}
          retryingTarget={playthroughHook.retryingTarget}
          confirmTruncate={playthroughHook.confirmTruncate}
          confirmRevert={playthroughHook.confirmRevert}
          confirmBranch={playthroughHook.confirmBranch}
          handleResummarizeChapter={playthroughHook.handleResummarizeChapter}
          handleWorldStateAction={playthroughHook.handleWorldStateAction}
          handleDismissNotice={() => playthroughHook.setCancelledNotice(null)}
          handleDismissFailedNotice={() =>
            playthroughHook.setFailedNotice(null)
          }
          openPersonaManager={modalHook.openPersona}
          openCharacterManager={modalHook.openCharacter}
          onOpenTagSettings={() =>
            modalHook.openSettings("tags", { taxonomyScope: "playthrough" })
          }
          handlePersonasChanged={handlePersonasChanged}
          handleStartNewWithSameScenario={handleStartNewWithSameScenario}
          isMobile={responsiveHook.isMobile}
          mobileTab={responsiveHook.mobileTab}
          setMobileTab={responsiveHook.setMobileTab}
          moreMenuOpen={responsiveHook.moreMenuOpen}
          setMoreMenuOpen={responsiveHook.setMoreMenuOpen}
          moreMenuRef={responsiveHook.moreMenuRef}
          settingsOpen={modalHook.settingsOpen}
          saveLoadOpen={saveLoadOpen}
          setSaveLoadOpen={setSaveLoadOpen}
        />
      )}

      <CreateNewPlaythroughView
        open={modalHook.setupOpen}
        onClose={modalHook.closeModal}
        personas={personas}
        selectedPersonaId={selectedPersonaId}
        onSelectPersona={setSelectedPersonaId}
        castLibrary={castLibrary}
        selectedCastIds={selectedCastIds}
        onToggleCastId={toggleCastId}
        setSelectedCastIds={setSelectedCastIds}
        lorebookLibrary={lorebookLibrary}
        selectedLorebookIds={selectedLorebookIds}
        onToggleLorebookId={toggleLorebookId}
        setSelectedLorebookIds={setSelectedLorebookIds}
        cardSettings={cardSettings}
        setupForm={setupForm}
        onSetupFormChange={setSetupForm}
        generating={generating}
        genError={genError}
        genProgressPhase={genProgressPhase}
        onGenerate={() => {
          void handleGenerate();
        }}
        onCancelGenerate={handleCancelGenerate}
        onStartBlank={() => {
          void handleStartBlank();
        }}
        onBack={modalHook.closeModal}
        onOpenPersonaManager={modalHook.openPersona}
        onOpenLorebookManager={modalHook.openLorebook}
        onOpenTagSettings={() =>
          modalHook.openSettings("tags", { taxonomyScope: "character" })
        }
      />

      <SettingsModal
        open={modalHook.settingsOpen}
        onClose={modalHook.closeModal}
        requestedTab={modalHook.requestedSettingsTab}
        choicesEnabled={playthroughHook.choicesEnabled}
        setChoicesEnabled={playthroughHook.setChoicesEnabled}
        showDebug={playthroughHook.showDebug}
        setShowDebug={playthroughHook.setShowDebug}
        showContextUsage={playthroughHook.showContextUsage}
        setShowContextUsage={playthroughHook.setShowContextUsage}
        showGenerationTime={playthroughHook.showGenerationTime}
        setShowGenerationTime={playthroughHook.setShowGenerationTime}
        showMessageTimestamps={playthroughHook.showMessageTimestamps}
        setShowMessageTimestamps={playthroughHook.setShowMessageTimestamps}
        showModelName={playthroughHook.showModelName}
        setShowModelName={playthroughHook.setShowModelName}
        showMessageNumbers={playthroughHook.showMessageNumbers}
        setShowMessageNumbers={playthroughHook.setShowMessageNumbers}
        imagePromptPreview={playthroughHook.imagePromptPreview}
        autoImageAfterTurn={playthroughHook.autoImageAfterTurn}
        setAutoImageAfterTurn={playthroughHook.setAutoImageAfterTurn}
        alwaysDiscardOldImage={playthroughHook.alwaysDiscardOldImage}
        setAlwaysDiscardOldImage={playthroughHook.setAlwaysDiscardOldImage}
        setImagePromptPreview={playthroughHook.setImagePromptPreview}
        autoScrollBehavior={playthroughHook.autoScrollBehavior}
        setAutoScrollBehavior={playthroughHook.setAutoScrollBehavior}
        messageFontSize={playthroughHook.messageFontSize}
        setMessageFontSize={playthroughHook.setMessageFontSize}
      />

      <PersonaLibrary
        variant="dialog"
        open={modalHook.personaManagerOpen}
        onClose={modalHook.closeModal}
        onPersonasChanged={handlePersonasChanged}
      />

      <CharacterLibrary
        variant="dialog"
        open={modalHook.characterManagerOpen}
        initialEditingId={modalHook.characterEditingId}
        onClose={modalHook.closeModal}
        onOpenTagSettings={() =>
          modalHook.openSettings("tags", { taxonomyScope: "character" })
        }
      />

      <LorebookLibrary
        variant="dialog"
        open={modalHook.lorebookManagerOpen}
        onClose={() => {
          void refreshLorebookLibraryPreservingSelection();
          modalHook.closeModal();
        }}
        onLorebooksChanged={() => {
          void refreshLorebookLibraryPreservingSelection();
        }}
      />

      {/* Docs are reachable in every view: a workspace tab on Home, this dialog
          from inside a playthrough (mirroring how the nav tabs open their
          managers there). */}
      <DocsView
        variant="dialog"
        open={docsOpen}
        onClose={() => setDocsOpen(false)}
      />
    </div>
  );
}
