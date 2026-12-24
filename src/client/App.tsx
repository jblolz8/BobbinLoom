import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { collectCardSettings } from "../engine/characterCards";
import type {
  CharacterTemplate,
  LorebookSummary,
  Playthrough,
  ScenarioCard,
} from "../schemas";
import {
  applyAvatarShapeTheme,
  applyCoverAspect,
  applyTheme,
  applyWorkspaceWidth,
  type CardGreetingOption,
  createPlaythrough,
  fetchScenarios,
  generatePlaythrough,
  getAppearanceSettings,
  getGenerationProgress,
  listCharacters,
  listLorebooks,
  listPersonas,
  type Persona,
  type ScenarioPreferences,
  type TokenUsage,
} from "./api";
import { Text } from "./components/base";
import { ErrorBoundary } from "./components/common/ErrorBoundary/ErrorBoundary";
import { AppHeader } from "./components/navigation/AppHeader";
import {
  defaultSetupForm,
  type SetupFormState,
} from "./components/views/CreateNewPlaythroughView/setupFormDefaults";
import { HomeView, type HomeTab } from "./components/views/HomeView";
import { isAbortError } from "./engine/playthroughSession";
import {
  type AppRoute,
  parseRouteFromSearch,
  routesEqual,
  routeToUrl,
} from "./engine/urlSync";
import { useModalState } from "./hooks/useModalState";
import { useResponsive } from "./hooks/useResponsive";
import {
  playthroughStore,
  usePlaythroughStore,
} from "./stores/playthroughStore";
import { preferencesStore } from "./stores/preferencesStore";

const PlayView = lazy(() =>
  import("./components/views/PlayView/PlayView").then((m) => ({
    default: m.PlayView,
  })),
);
const CreateNewPlaythroughView = lazy(() =>
  import(
    "./components/views/CreateNewPlaythroughView/CreateNewPlaythroughView"
  ).then((m) => ({ default: m.CreateNewPlaythroughView })),
);
const SettingsModal = lazy(() =>
  import("./components/modals/SettingsModal").then((m) => ({
    default: m.SettingsModal,
  })),
);
const ScenarioLibrary = lazy(() =>
  import("./components/library/ScenarioLibrary").then((m) => ({
    default: m.ScenarioLibrary,
  })),
);
const CharacterLibrary = lazy(() =>
  import("./components/library/CharacterLibrary").then((m) => ({
    default: m.CharacterLibrary,
  })),
);
const LorebookLibrary = lazy(() =>
  import("./components/library/LorebookLibrary").then((m) => ({
    default: m.LorebookLibrary,
  })),
);
const PersonaLibrary = lazy(() =>
  import("./components/library/PersonaLibrary").then((m) => ({
    default: m.PersonaLibrary,
  })),
);
const DocsView = lazy(() =>
  import("./components/views/DocsView").then((m) => ({
    default: m.DocsView,
  })),
);

function WorkspaceLoadingShell({ label }: { label: string }) {
  return (
    <div style={{ padding: "48px 16px", textAlign: "center" }}>
      <Text as="p" size="sm" tone="secondary">
        {label}
      </Text>
    </div>
  );
}

function getInitialRoute(): AppRoute {
  if (typeof window === "undefined") {
    return { view: "home", tab: "playthroughs" };
  }
  return parseRouteFromSearch(window.location.search);
}

function syncBrowserHistory(next: AppRoute, mode: "push" | "replace"): void {
  if (typeof window === "undefined") return;
  const targetUrl = routeToUrl(next);
  const currentUrl = `${window.location.pathname}${window.location.search}`;
  if (currentUrl === targetUrl) return;
  if (mode === "replace") {
    window.history.replaceState(null, "", targetUrl);
  } else {
    window.history.pushState(null, "", targetUrl);
  }
}

export function buildSameScenarioSetupOptions(
  scenarioDescription: string,
  personaId: string | undefined,
  initialCastIds: string[] | undefined,
  originalName: string,
  activePlaythrough: Pick<Playthrough, "scenarioId" | "lorebookIds"> | null,
  scenarioId?: string,
  lorebookIds?: string[],
): {
  form: Partial<SetupFormState>;
  personaId?: string;
  scenarioId?: string;
  castIds?: string[];
  lorebookIds?: string[];
} {
  return {
    form: {
      name: `${originalName} (new)`,
      setting: scenarioDescription,
    },
    personaId,
    scenarioId: scenarioId ?? activePlaythrough?.scenarioId,
    castIds: initialCastIds,
    lorebookIds: lorebookIds ?? activePlaythrough?.lorebookIds,
  };
}

export default function App() {
  const [route, setRoute] = useState<AppRoute>(getInitialRoute);
  const [lastHomeTab, setLastHomeTab] = useState<HomeTab>(() =>
    route.view === "home" ? route.tab : "playthroughs",
  );
  const [routeError, setRouteError] = useState<string | null>(null);
  const routeRef = useRef<AppRoute>(route);
  routeRef.current = route;

  /** Docs as a dialog, so they are reachable from inside a playthrough too. */
  const [docsOpen, setDocsOpen] = useState(false);
  const [saveLoadOpen, setSaveLoadOpen] = useState(false);

  // Store selectors (atomic — only what App shell needs)
  const activePlaythroughId = usePlaythroughStore(
    (s) => s.playthrough?.id ?? null,
  );
  const activePlaythroughName = usePlaythroughStore(
    (s) => s.playthrough?.name ?? null,
  );
  const loadingPlaythrough = usePlaythroughStore((s) => s.loadingPlaythrough);

  // Shell hooks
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

  // Scenario picker state (setup view)
  const [scenarioLibrary, setScenarioLibrary] = useState<ScenarioCard[]>([]);
  const [selectedScenarioId, setSelectedScenarioId] = useState<string>("");

  // Cast & Lorebook pickers (setup view)
  const [castLibrary, setCastLibrary] = useState<CharacterTemplate[]>([]);
  const [selectedCastIds, setSelectedCastIds] = useState<string[]>([]);
  const [lorebookLibrary, setLorebookLibrary] = useState<LorebookSummary[]>([]);
  const [selectedLorebookIds, setSelectedLorebookIds] = useState<string[]>([]);

  // Existing-setting selector fed by imported CCv2 card scenarios (D7/F6)
  const [cardSettings, setCardSettings] = useState<
    Array<{ title: string; scenario: string }>
  >([]);

  // Hydrate server-backed chat/view preferences once at boot.
  useEffect(() => {
    void preferencesStore.getState().hydratePreferences();
  }, []);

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

  // --- Imperative Navigation & URL Sync ---

  const navigateHome = useCallback(
    (options?: {
      tab?: HomeTab;
      replace?: boolean;
      fromPopstate?: boolean;
      skipDraftFlush?: boolean;
      errorMessage?: string | null;
    }) => {
      const targetTab = options?.tab ?? lastHomeTab;
      const nextRoute: AppRoute = { view: "home", tab: targetTab };
      playthroughStore
        .getState()
        .resetTurnState(null, [], { skipDraftFlush: options?.skipDraftFlush });
      setLastHomeTab(targetTab);
      setRoute(nextRoute);
      if (options?.errorMessage !== undefined) {
        setRouteError(options.errorMessage);
      } else {
        setRouteError(null);
      }
      if (!options?.fromPopstate) {
        syncBrowserHistory(nextRoute, options?.replace ? "replace" : "push");
      }
    },
    [lastHomeTab],
  );

  const selectHomeTab = useCallback((tab: HomeTab) => {
    const nextRoute: AppRoute = { view: "home", tab };
    setLastHomeTab(tab);
    setRouteError(null);
    setRoute((prev) => (routesEqual(prev, nextRoute) ? prev : nextRoute));
    syncBrowserHistory(nextRoute, "push");
  }, []);

  const openPlaythroughById = useCallback(
    async (
      playthroughId: string,
      options?: {
        replace?: boolean;
        fromPopstate?: boolean;
        skipDraftFlush?: boolean;
      },
    ) => {
      const nextRoute: AppRoute = { view: "play", playthroughId };
      setRouteError(null);
      setRoute(nextRoute);
      if (!options?.fromPopstate) {
        syncBrowserHistory(nextRoute, options?.replace ? "replace" : "push");
      }
      const loaded = await playthroughStore
        .getState()
        .loadPlaythrough(playthroughId, {
          skipDraftFlush: options?.skipDraftFlush,
        });
      if (!loaded) {
        // Only fall back to Home if this route is still the active navigation target
        // (an out-of-order stale load superseded by a newer click returns null too).
        const current = routeRef.current;
        if (
          current.view === "play" &&
          current.playthroughId === playthroughId &&
          playthroughStore.getState().playthrough?.id !== playthroughId
        ) {
          const loadErr =
            playthroughStore.getState().error ??
            "Could not load the requested playthrough.";
          navigateHome({
            tab: "playthroughs",
            replace: true,
            skipDraftFlush: options?.skipDraftFlush,
            errorMessage: loadErr,
          });
        }
      }
    },
    [navigateHome],
  );

  const activateLoadedPlaythrough = useCallback(
    (
      pt: Playthrough,
      initialChoices: string[] = [],
      options?: {
        replace?: boolean;
        initialTokenUsage?: TokenUsage | null;
        initialRawInput?: string | null;
        initialRawOutput?: string | null;
      },
    ) => {
      playthroughStore.getState().resetTurnState(pt, initialChoices, {
        initialTokenUsage: options?.initialTokenUsage,
        initialRawInput: options?.initialRawInput,
        initialRawOutput: options?.initialRawOutput,
      });
      const nextRoute: AppRoute = { view: "play", playthroughId: pt.id };
      setRouteError(null);
      setRoute(nextRoute);
      syncBrowserHistory(nextRoute, options?.replace ? "replace" : "push");
    },
    [],
  );

  const handlePlaythroughNavigated = useCallback(
    (playthroughId: string, options?: { replace?: boolean }) => {
      const nextRoute: AppRoute = { view: "play", playthroughId };
      setRouteError(null);
      setRoute(nextRoute);
      syncBrowserHistory(nextRoute, options?.replace ? "replace" : "push");
    },
    [],
  );

  // Restore `?play=<id>` on initial page load without flashing HomeView.
  useEffect(() => {
    const initial = routeRef.current;
    if (initial.view === "play") {
      void openPlaythroughById(initial.playthroughId, {
        replace: true,
        fromPopstate: true,
      });
    }
  }, [openPlaythroughById]);

  // Synchronize browser Back/Forward (`popstate`) through the fenced store actions.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onPopState = () => {
      const next = parseRouteFromSearch(window.location.search);
      if (next.view === "home") {
        navigateHome({ tab: next.tab, fromPopstate: true });
      } else {
        void openPlaythroughById(next.playthroughId, { fromPopstate: true });
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [navigateHome, openPlaythroughById]);

  // --- New Playthrough Setup ---

  const setupLoadSeqRef = useRef(0);

  function openSetup(initial?: {
    form?: Partial<SetupFormState>;
    personaId?: string;
    scenarioId?: string;
    castIds?: string[];
    lorebookIds?: string[];
  }) {
    const seq = ++setupLoadSeqRef.current;
    setSetupForm({ ...defaultSetupForm, ...initial?.form });
    setGenError(null);
    setSelectedScenarioId(initial?.scenarioId ?? "");
    setSelectedCastIds(initial?.castIds ?? []);
    setSelectedLorebookIds(initial?.lorebookIds ?? []);
    modalHook.openSetup();
    if (initial?.personaId) setSelectedPersonaId(initial.personaId);
    void loadPersonasForPicker(initial?.personaId, seq);
    void loadScenarioLibrary(seq);
    void loadCastLibrary(seq);
    void loadLorebookLibrary(seq);
  }

  async function loadScenarioLibrary(seq: number) {
    try {
      const library = await fetchScenarios();
      if (seq !== setupLoadSeqRef.current) return;
      setScenarioLibrary(library);
      setSelectedScenarioId((prev) =>
        prev && library.some((s) => s.id === prev) ? prev : "",
      );
    } catch {
      /* Preserve warm-cached scenarios and pre-selection on transient failure. */
    }
  }

  const refreshScenarioLibraryPreservingSelection = useCallback(async () => {
    try {
      const library = await fetchScenarios();
      setScenarioLibrary(library);
      setSelectedScenarioId((prev) =>
        prev && library.some((s) => s.id === prev) ? prev : "",
      );
    } catch {
      /* keep current list on transient failure */
    }
  }, []);

  async function loadPersonasForPicker(
    preSelectPersonaId: string | undefined,
    seq: number,
  ) {
    try {
      const all = await listPersonas();
      if (seq !== setupLoadSeqRef.current) return;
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

  async function loadCastLibrary(seq: number) {
    try {
      const library = await listCharacters();
      if (seq !== setupLoadSeqRef.current) return;
      setCastLibrary(library);
      setCardSettings(collectCardSettings(library));
      const validIds = new Set(library.map((t) => t.id));
      setSelectedCastIds((prev) => prev.filter((id) => validIds.has(id)));
    } catch {
      /* Preserve warm-cached cast library and pre-selections on transient failure. */
    }
  }

  function toggleCastId(id: string) {
    setSelectedCastIds((prev) =>
      prev.includes(id) ? prev.filter((c) => c !== id) : [...prev, id],
    );
  }

  async function loadLorebookLibrary(seq: number) {
    try {
      const library = await listLorebooks();
      if (seq !== setupLoadSeqRef.current) return;
      setLorebookLibrary(library);
      const validIds = new Set(library.map((lb) => lb.id));
      setSelectedLorebookIds((prev) => prev.filter((id) => validIds.has(id)));
    } catch {
      /* Preserve warm-cached lorebook library and pre-selections on transient failure. */
    }
  }

  const refreshLorebookLibraryPreservingSelection = useCallback(async () => {
    try {
      const library = await listLorebooks();
      setLorebookLibrary(library);
      setSelectedLorebookIds((prev) =>
        prev.filter((id) => library.some((lb) => lb.id === id)),
      );
    } catch {
      /* keep current list on transient failure */
    }
  }, []);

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
      } catch {
        /* ignore */
      }
    }, 500);

    try {
      const prefs: ScenarioPreferences = {
        name: setupForm.name || "New Adventure",
        setting: setupForm.setting || undefined,
        scenarioId: selectedScenarioId || undefined,
        tags: setupForm.tags.length > 0 ? setupForm.tags : undefined,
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
      activateLoadedPlaythrough(response.state, response.choices ?? [], {
        initialTokenUsage: response.tokenUsage ?? undefined,
        initialRawInput: response.rawInput ?? null,
        initialRawOutput: response.rawOutput ?? null,
      });
      modalHook.closeModal();
    } catch (e) {
      if (isAbortError(e)) {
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
        undefined,
        {
          scenarioId: selectedScenarioId || undefined,
          tags: setupForm.tags.length > 0 ? setupForm.tags : undefined,
        },
      );
      activateLoadedPlaythrough(created);
      modalHook.closeModal();
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setGenError(message);
      playthroughStore.getState().setError(message);
    }
  }

  async function handleStartFromCardGreeting(greeting: CardGreetingOption) {
    setGenError(null);
    try {
      const created = await createPlaythrough(
        setupForm.name || "New Story",
        selectedPersonaId || undefined,
        selectedCastIds,
        true,
        selectedLorebookIds,
        setupForm.setting || undefined,
        greeting,
        {
          scenarioId: selectedScenarioId || undefined,
          tags: setupForm.tags.length > 0 ? setupForm.tags : undefined,
        },
      );
      activateLoadedPlaythrough(created);
      modalHook.closeModal();
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setGenError(message);
      playthroughStore.getState().setError(message);
    }
  }

  function handleStartNewWithSameScenario(
    scenarioDescription: string,
    personaId: string | undefined,
    initialCastIds: string[] | undefined,
    originalName: string,
    scenarioId?: string,
    lorebookIds?: string[],
  ) {
    const activePt = playthroughStore.getState().playthrough;
    setSelectedPersonaId(personaId ?? "");
    openSetup(
      buildSameScenarioSetupOptions(
        scenarioDescription,
        personaId,
        initialCastIds,
        originalName,
        activePt,
        scenarioId,
        lorebookIds,
      ),
    );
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
  }, [
    modalHook.lorebookManagerOpen,
    refreshLorebookLibraryPreservingSelection,
  ]);

  const prevScenarioModalOpenRef = useRef(modalHook.scenarioManagerOpen);
  useEffect(() => {
    if (
      prevScenarioModalOpenRef.current &&
      !modalHook.scenarioManagerOpen &&
      modalHook.setupOpen
    ) {
      void refreshScenarioLibraryPreservingSelection();
    }
    prevScenarioModalOpenRef.current = modalHook.scenarioManagerOpen;
  }, [
    modalHook.scenarioManagerOpen,
    modalHook.setupOpen,
    refreshScenarioLibraryPreservingSelection,
  ]);

  // Signal PlayView when Settings closes so prompt config, regex scripts, pane swipe,
  // and context usage refresh without prop-drilling `settingsOpen`.
  const prevSettingsOpenRef = useRef(modalHook.settingsOpen);
  useEffect(() => {
    if (prevSettingsOpenRef.current && !modalHook.settingsOpen) {
      preferencesStore.getState().bumpSettingsSavedRevision();
    }
    prevSettingsOpenRef.current = modalHook.settingsOpen;
  }, [modalHook.settingsOpen]);

  function handleOpenModal(
    modal:
      | "playthroughs"
      | "scenarios"
      | "characters"
      | "lorebooks"
      | "personas"
      | "settings",
  ) {
    switch (modal) {
      case "playthroughs":
        setSaveLoadOpen(true);
        break;
      case "scenarios":
        modalHook.openScenario();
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

  const headerView = route.view === "play" ? "play" : "home";
  const activeHomeTab = route.view === "home" ? route.tab : lastHomeTab;
  const playViewReady =
    route.view === "play" &&
    !loadingPlaythrough &&
    activePlaythroughId === route.playthroughId;

  return (
    <div className="h-dvh flex flex-col overflow-hidden box-border bg-canvas text-primary">
      <AppHeader
        view={headerView}
        activeHomeTab={activeHomeTab}
        onSelectHomeTab={selectHomeTab}
        activePlaythroughName={activePlaythroughName}
        onOpenModal={handleOpenModal}
        onGoHome={() => navigateHome()}
        onNewPlaythrough={openSetup}
        onOpenSettings={() => modalHook.openSettings()}
        onOpenDocs={() => setDocsOpen(true)}
        isMobile={responsiveHook.isMobile}
      />

      <ErrorBoundary
        resetKeys={[
          route.view,
          route.view === "play" ? route.playthroughId : route.tab,
        ]}
        fallbackTitle="This view encountered a display error"
        onReturnHome={() => navigateHome({ replace: true })}
        showReload
      >
        {route.view === "home" ? (
          <HomeView
            activeTab={route.tab}
            externalError={routeError}
            onDismissExternalError={() => setRouteError(null)}
            onOpenPlaythrough={(id) => openPlaythroughById(id)}
            onNewPlaythrough={openSetup}
            onOpenSettings={modalHook.openSettings}
            onPersonasChanged={handlePersonasChanged}
          />
        ) : playViewReady ? (
          <Suspense
            fallback={<WorkspaceLoadingShell label="Loading workspace…" />}
          >
            <PlayView
              onGoHome={navigateHome}
              onOpenSetup={openSetup}
              onSwitchPlaythrough={openPlaythroughById}
              onPlaythroughNavigated={handlePlaythroughNavigated}
              openCharacterManager={modalHook.openCharacter}
              onOpenTagSettings={() =>
                modalHook.openSettings("tags", { taxonomyScope: "playthrough" })
              }
              handleStartNewWithSameScenario={handleStartNewWithSameScenario}
              isMobile={responsiveHook.isMobile}
              mobileTab={responsiveHook.mobileTab}
              setMobileTab={responsiveHook.setMobileTab}
              saveLoadOpen={saveLoadOpen}
              setSaveLoadOpen={setSaveLoadOpen}
            />
          </Suspense>
        ) : (
          <WorkspaceLoadingShell label="Loading story…" />
        )}
      </ErrorBoundary>

      <ErrorBoundary
        resetKeys={[modalHook.activeModal, docsOpen, generating]}
        fallbackTitle="This dialog encountered a display error"
        showReload
        onReset={() => {
          handleCancelGenerate();
          setGenerating(false);
          modalHook.closeModal();
          setDocsOpen(false);
        }}
      >
        {modalHook.setupOpen || generating ? (
          <Suspense fallback={null}>
            <CreateNewPlaythroughView
              open={modalHook.setupOpen}
              onClose={modalHook.closeModal}
              personas={personas}
              selectedPersonaId={selectedPersonaId}
              onSelectPersona={setSelectedPersonaId}
              scenarioLibrary={scenarioLibrary}
              selectedScenarioId={selectedScenarioId}
              onSelectScenario={setSelectedScenarioId}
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
              onStartFromCardGreeting={(greeting) => {
                void handleStartFromCardGreeting(greeting);
              }}
              onBack={modalHook.closeModal}
              onOpenPersonaManager={modalHook.openPersona}
              onOpenScenarioManager={modalHook.openScenario}
              onOpenLorebookManager={modalHook.openLorebook}
              onOpenTagSettings={() =>
                modalHook.openSettings("tags", { taxonomyScope: "character" })
              }
            />
          </Suspense>
        ) : null}

        {modalHook.settingsOpen ? (
          <Suspense fallback={null}>
            <SettingsModal
              open={modalHook.settingsOpen}
              onClose={modalHook.closeModal}
              requestedTab={modalHook.requestedSettingsTab}
            />
          </Suspense>
        ) : null}

        {modalHook.personaManagerOpen ? (
          <Suspense fallback={null}>
            <PersonaLibrary
              variant="dialog"
              open={modalHook.personaManagerOpen}
              onClose={modalHook.closeModal}
              onPersonasChanged={handlePersonasChanged}
            />
          </Suspense>
        ) : null}

        {modalHook.scenarioManagerOpen ? (
          <Suspense fallback={null}>
            <ScenarioLibrary
              variant="dialog"
              open={modalHook.scenarioManagerOpen}
              initialEditingId={modalHook.scenarioEditingId}
              onClose={modalHook.closeModal}
              onOpenTagSettings={() =>
                modalHook.openSettings("tags", { taxonomyScope: "playthrough" })
              }
            />
          </Suspense>
        ) : null}

        {modalHook.characterManagerOpen ? (
          <Suspense fallback={null}>
            <CharacterLibrary
              variant="dialog"
              open={modalHook.characterManagerOpen}
              initialEditingId={modalHook.characterEditingId}
              onClose={modalHook.closeModal}
              onOpenTagSettings={() =>
                modalHook.openSettings("tags", { taxonomyScope: "character" })
              }
            />
          </Suspense>
        ) : null}

        {modalHook.lorebookManagerOpen ? (
          <Suspense fallback={null}>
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
          </Suspense>
        ) : null}

        {docsOpen ? (
          <Suspense fallback={null}>
            <DocsView
              variant="dialog"
              open={docsOpen}
              onClose={() => setDocsOpen(false)}
            />
          </Suspense>
        ) : null}
      </ErrorBoundary>
    </div>
  );
}
