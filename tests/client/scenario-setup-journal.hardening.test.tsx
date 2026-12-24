import { TooltipProvider } from "@radix-ui/react-tooltip";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../../src/client/App";
import type {
  AppearanceSettings,
  CardGreetingOption,
  Persona,
  PromptConfigState,
  ProviderRegistry,
} from "../../src/client/api";
import {
  CreateNewPlaythroughView,
  defaultSetupForm,
} from "../../src/client/components/views/CreateNewPlaythroughView";
import { JournalStoryContextCard } from "../../src/client/components/views/PlayView/InfoPanel/JournalStoryContextCard";
import { resetPlaythroughStore } from "../../src/client/stores/playthroughStore";
import {
  preferencesStore,
  resetPreferencesStore,
} from "../../src/client/stores/preferencesStore";
import { createInitialPlaythrough } from "../../src/engine/engine";
import type {
  CharacterTemplate,
  LorebookSummary,
  Playthrough,
  PlaythroughListResponse,
  ScenarioCard,
  TokenUsage,
} from "../../src/schemas";

const ORIGINAL_FETCH = globalThis.fetch;
const ISO = "2026-01-01T00:00:00.000Z";

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
};

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

type TrackedJsonResponse = {
  response: Response;
  bodyRead: Promise<void>;
};

function createTrackedJsonResponse(
  body: unknown,
  status = 200,
): TrackedJsonResponse {
  const response = new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
  const bodyReadDeferred = createDeferred<void>();
  const originalText = response.text.bind(response);
  response.text = () =>
    originalText().then(
      (text) => {
        bodyReadDeferred.resolve();
        return text;
      },
      (err: unknown) => {
        bodyReadDeferred.resolve();
        throw err;
      },
    );
  return { response, bodyRead: bodyReadDeferred.promise };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function flushClientRequestCycle(
  bodyRead?: Promise<void>,
): Promise<void> {
  await act(async () => {
    if (bodyRead) {
      await bodyRead;
    }
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

function makePersona(): Persona {
  return {
    id: "p_1",
    name: "Rowan",
    description: "Traveler",
    bodyType: "average",
    appearance: "Travel-worn cloak.",
    initialClothing: [],
    isDefault: true,
  };
}

function makeScenario(overrides: Partial<ScenarioCard> = {}): ScenarioCard {
  return {
    id: "scen_harbor",
    name: "Harbor Mystery",
    summary: "Fog rolls over the harbor piers.",
    content: "A quiet foggy harbor filled with rumors.",
    tags: [],
    linkedLorebookIds: ["lb_scen"],
    createdAt: ISO,
    updatedAt: ISO,
    ...overrides,
  };
}

function makeCharacter(
  overrides: Partial<CharacterTemplate> = {},
): CharacterTemplate {
  return {
    id: "char_sera",
    name: "Seraphina",
    version: 1,
    content: "An archivist guarding old harbor charts.",
    summary: "Harbor archivist",
    startingClothing: [],
    linkedLorebookIds: ["lb_cast"],
    ...overrides,
  };
}

function makeLorebook(
  id: string,
  name: string,
  entryCount = 2,
  scanDepth = 2,
): LorebookSummary {
  return { id, name, entryCount, scanDepth };
}

function makePlaythrough(overrides: Partial<Playthrough> = {}): Playthrough {
  const persona = makePersona();
  const character = makeCharacter();
  const base = createInitialPlaythrough("Harbor Run", persona, [character]);
  return {
    ...base,
    id: "pt_1",
    personaId: persona.id,
    scenarioId: "scen_harbor",
    scenarioDescription: "Fog over the docks.",
    initialCastIds: [character.id],
    lorebookIds: [],
    createdAt: ISO,
    updatedAt: ISO,
    ...overrides,
  };
}

function makeAppearanceSettings(): AppearanceSettings {
  return {
    avatarShape: "rounded",
    coverAspect: "portrait",
    workspaceWidthPercent: 80,
    themeMode: "dark",
    themePreset: "default",
    customThemeColors: {},
    adaptDisplayHtmlLightMode: true,
    paneSwipeEnabled: true,
  };
}

function makeProviderRegistry(): ProviderRegistry {
  return {
    activeTextProviderId: "txt_1",
    activeImageProviderId: "",
    connections: [],
    warnings: [],
  };
}

function makePromptConfigState(): PromptConfigState {
  return {
    activePresetId: "default",
    promptConfig: {
      modules: { turn: [] },
      regexScripts: [],
    },
  };
}

function makeTokenUsage(): TokenUsage {
  return {
    estimated: 100,
    contextWindow: 8192,
    breakdown: {
      modules: 20,
      outputFormat: 10,
      lorebook: 10,
      storySoFar: 10,
      stateSummary: 10,
      chatHistory: 20,
      memoryEvents: 10,
      lorebookDepth: 5,
      userInput: 5,
    },
  };
}

function makeEmptyPlaythroughList(): PlaythroughListResponse {
  return { playthroughs: [], failures: [], total: 0 };
}

function resolveRequestMeta(
  input: RequestInfo | URL,
  init?: RequestInit,
): { pathname: string; method: string } {
  const rawUrl =
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.toString()
        : input.url;
  const parsed = new URL(rawUrl, "http://localhost");
  return {
    pathname: parsed.pathname,
    method: (init?.method ?? "GET").toUpperCase(),
  };
}

function handleStandardReadEndpoint(
  pathname: string,
  method: string,
): Response | null {
  if (method !== "GET") return null;
  switch (pathname) {
    case "/api/settings/preferences":
      return jsonResponse({ preferences: {} });
    case "/api/settings/appearance":
      return jsonResponse(makeAppearanceSettings());
    case "/api/settings/tag-taxonomy":
      return jsonResponse({
        tagTaxonomy: { customCategories: [], tagOverrides: {} },
      });
    case "/api/settings/providers":
      return jsonResponse(makeProviderRegistry());
    case "/api/settings/regex-scripts":
      return jsonResponse({ scripts: [] });
    case "/api/prompt-config":
      return jsonResponse(makePromptConfigState());
    case "/api/prompt-presets":
      return jsonResponse([]);
    case "/api/personas":
      return jsonResponse([makePersona()]);
    case "/api/playthroughs":
      return jsonResponse(makeEmptyPlaythroughList());
    default:
      return null;
  }
}

async function selectRadixOption(
  trigger: HTMLElement,
  optionName: string | RegExp,
): Promise<void> {
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  const listbox = await screen.findByRole("listbox");
  const option = within(listbox).getByRole("option", { name: optionName });
  fireEvent.click(option);
}

function buildSetupViewElement(options: {
  scenario: ScenarioCard;
  character: CharacterTemplate;
  onStartFromCardGreeting: (greeting: CardGreetingOption) => void;
}) {
  return (
    <TooltipProvider>
      <CreateNewPlaythroughView
        open
        onClose={vi.fn()}
        personas={[makePersona()]}
        selectedPersonaId="p_1"
        onSelectPersona={vi.fn()}
        scenarioLibrary={[options.scenario]}
        selectedScenarioId={options.scenario.id}
        onSelectScenario={vi.fn()}
        castLibrary={[options.character]}
        selectedCastIds={[options.character.id]}
        onToggleCastId={vi.fn()}
        setSelectedCastIds={vi.fn()}
        lorebookLibrary={[]}
        selectedLorebookIds={[]}
        onToggleLorebookId={vi.fn()}
        setSelectedLorebookIds={vi.fn()}
        cardSettings={[]}
        setupForm={defaultSetupForm}
        onSetupFormChange={vi.fn()}
        generating={false}
        genError={null}
        onGenerate={vi.fn()}
        onCancelGenerate={vi.fn()}
        onStartBlank={vi.fn()}
        onStartFromCardGreeting={options.onStartFromCardGreeting}
        onBack={vi.fn()}
        onOpenPersonaManager={vi.fn()}
        onOpenScenarioManager={vi.fn()}
        onOpenLorebookManager={vi.fn()}
      />
    </TooltipProvider>
  );
}

describe("Scenario, Setup Wizard, and Journal Story Context hardening", () => {
  beforeEach(() => {
    resetPlaythroughStore();
    resetPreferencesStore();
    window.localStorage.clear();
    window.history.replaceState(null, "", "/");

    globalThis.fetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const { pathname, method } = resolveRequestMeta(input, init);
        const standard = handleStandardReadEndpoint(pathname, method);
        if (standard) return standard;
        if (method === "GET" && pathname === "/api/scenarios") {
          return jsonResponse([]);
        }
        if (method === "GET" && pathname === "/api/characters") {
          return jsonResponse([]);
        }
        if (method === "GET" && pathname === "/api/lorebooks") {
          return jsonResponse([]);
        }
        return jsonResponse({}, 404);
      },
    ) as typeof fetch;
  });

  afterEach(() => {
    cleanup();
    globalThis.fetch = ORIGINAL_FETCH;
    resetPlaythroughStore();
    resetPreferencesStore();
    window.localStorage.clear();
    window.history.replaceState(null, "", "/");
  });

  it.each([
    {
      label: "empty playthrough lorebooks",
      ptLorebooks: [] as string[],
      freshLorebookIds: ["lb_manual", "lb_scen", "lb_cast"],
      expectedIds: ["lb_cast", "lb_scen"],
    },
    {
      label: "explicit manual + auto-seeded",
      ptLorebooks: ["lb_manual"],
      freshLorebookIds: ["lb_manual", "lb_scen", "lb_cast"],
      expectedIds: ["lb_manual", "lb_cast", "lb_scen"],
    },
    {
      label: "prunes server-deleted lorebook while keeping valid auto-seeds",
      ptLorebooks: ["lb_manual", "lb_deleted"],
      freshLorebookIds: ["lb_manual", "lb_cast"],
      expectedIds: ["lb_manual", "lb_cast"],
    },
  ])(
    "BUG-207: App_WarmCacheStartNewWithSameScenario_AsyncLorebookRefreshPreservesAutoSeededAndPrunesDeleted ($label)",
    async ({ ptLorebooks, freshLorebookIds, expectedIds }) => {
      // Arrange
      const scenHarbor = makeScenario({ linkedLorebookIds: ["lb_scen"] });
      const charSera = makeCharacter({ linkedLorebookIds: ["lb_cast"] });
      const lorebookById: Record<string, LorebookSummary> = {
        lb_manual: makeLorebook("lb_manual", "Manual Codex", 1, 2),
        lb_scen: makeLorebook("lb_scen", "Harbor Atlas", 2, 2),
        lb_cast: makeLorebook("lb_cast", "Sera Notes", 3, 2),
        lb_deleted: makeLorebook("lb_deleted", "Deleted Tome", 1, 2),
      };
      const warmLorebooks: LorebookSummary[] = [
        lorebookById.lb_manual,
        lorebookById.lb_scen,
        lorebookById.lb_cast,
        lorebookById.lb_deleted,
      ];
      const freshLorebooks: LorebookSummary[] = freshLorebookIds.map(
        (id) => lorebookById[id],
      );
      const pt1 = makePlaythrough({
        id: "pt_1",
        lorebookIds: [...ptLorebooks],
      });
      const preRefreshCount = new Set([
        ...ptLorebooks,
        "lb_scen",
        "lb_cast",
      ]).size;

      let lorebookFetchCount = 0;
      let pendingDeferred: Deferred<Response> | null = null;
      let pendingBodyRead: Promise<void> | undefined;
      const captured: {
        createBody: { lorebookIds?: string[]; scenarioId?: string } | null;
      } = { createBody: null };

      globalThis.fetch = vi.fn(
        async (input: RequestInfo | URL, init?: RequestInit) => {
          const { pathname, method } = resolveRequestMeta(input, init);
          if (method === "POST" && pathname === "/api/playthroughs") {
            const parsed = JSON.parse(String(init?.body ?? "{}")) as {
              lorebookIds?: string[];
              scenarioId?: string;
            };
            captured.createBody = parsed;
            return jsonResponse({
              ...pt1,
              id: "pt_created",
              lorebookIds: parsed.lorebookIds ?? [],
            });
          }
          const standard = handleStandardReadEndpoint(pathname, method);
          if (standard) return standard;
          if (method === "GET" && pathname === "/api/playthroughs/pt_1") {
            return jsonResponse(pt1);
          }
          if (
            method === "GET" &&
            /^\/api\/playthroughs\/[^/]+\/context-usage$/.test(pathname)
          ) {
            return jsonResponse(makeTokenUsage());
          }
          if (method === "GET" && pathname === "/api/playthroughs/pt_1/messages") {
            return jsonResponse([]);
          }
          if (method === "GET" && pathname === "/api/scenarios") {
            return jsonResponse([scenHarbor]);
          }
          if (method === "GET" && pathname === "/api/characters") {
            return jsonResponse([charSera]);
          }
          if (method === "GET" && pathname === "/api/lorebooks") {
            lorebookFetchCount += 1;
            if (pendingDeferred) {
              return pendingDeferred.promise;
            }
            return jsonResponse(warmLorebooks);
          }
          return jsonResponse({}, 404);
        },
      ) as typeof fetch;

      window.history.replaceState(null, "", "/?play=pt_1");
      render(
        <TooltipProvider>
          <App />
        </TooltipProvider>,
      );

      // Step 1: Open Journal -> Setup and warm App's Setup library cache via first open
      const journalTab = await screen.findByRole(
        "tab",
        { name: /Journal/ },
        { timeout: 5000 },
      );
      fireEvent.click(journalTab);
      const setupSubTab = await screen.findByRole("tab", { name: /Setup/ });
      fireEvent.click(setupSubTab);

      const startSameScenarioBtn = await screen.findByRole("button", {
        name: "Start New with Same Scenario",
      });
      fireEvent.click(startSameScenarioBtn);

      const warmDialog = await screen.findByRole("dialog", {
        name: "Create New Playthrough",
      });
      fireEvent.click(within(warmDialog).getByRole("tab", { name: /4\. Setting/ }));
      expect(
        await within(warmDialog).findByText(`${preRefreshCount} selected`),
      ).toBeInTheDocument();

      fireEvent.click(
        within(warmDialog).getByRole("button", { name: "Close setup" }),
      );
      await waitFor(() => {
        expect(
          screen.queryByRole("dialog", { name: "Create New Playthrough" }),
        ).not.toBeInTheDocument();
      });

      // Step 2: Arm deferred promise for the next GET /api/lorebooks and reopen Setup
      const deferred = createDeferred<Response>();
      pendingDeferred = deferred;
      const callsBeforeSecondOpen = lorebookFetchCount;

      fireEvent.click(startSameScenarioBtn);
      const dialog = await screen.findByRole("dialog", {
        name: "Create New Playthrough",
      });
      await waitFor(() => {
        expect(lorebookFetchCount).toBe(callsBeforeSecondOpen + 1);
      });

      // Step 3: Verify warm-cache auto-seeding BEFORE resolving deferred GET /api/lorebooks
      fireEvent.click(within(dialog).getByRole("tab", { name: /4\. Setting/ }));
      expect(
        await within(dialog).findByText(`${preRefreshCount} selected`),
      ).toBeInTheDocument();

      // Step 4: Resolve deferred GET /api/lorebooks with freshLorebooks and flush
      pendingDeferred = null;
      const trackedFresh = createTrackedJsonResponse(freshLorebooks);
      pendingBodyRead = trackedFresh.bodyRead;
      await act(async () => {
        deferred.resolve(trackedFresh.response);
        await deferred.promise;
      });
      await flushClientRequestCycle(pendingBodyRead);

      // Assert badge BEFORE clicking Start Blank
      expect(
        within(dialog).getByText(`${expectedIds.length} selected`),
      ).toBeInTheDocument();

      // Step 5: Submit via Start Blank and inspect POST /api/playthroughs body
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Start Blank" }),
      );
      await waitFor(() => {
        expect(captured.createBody).not.toBeNull();
      });

      const submittedIds = [...(captured.createBody?.lorebookIds ?? [])].sort();
      expect(submittedIds).toEqual([...expectedIds].sort());
    },
  );

  it.each([
    {
      label: "explicit scenario source cleared to undefined/empty",
      pickExplicitSource: true,
      nextFirstMes: undefined as string | undefined,
      nextAlts: [] as string[],
    },
    {
      label: "implicit default source cleared to whitespace-only",
      pickExplicitSource: false,
      nextFirstMes: "   \t " as string | undefined,
      nextAlts: ["\n  "] as string[],
    },
  ])(
    "BUG-208: CreateNewPlaythroughView_SelectedScenarioLosesAllGreetingsWithSameId_ResetsFallbackCastToGreetingOne ($label)",
    async ({ pickExplicitSource, nextFirstMes, nextAlts }) => {
      // Arrange
      const scenWith2Greetings = makeScenario({
        id: "scen_greet",
        name: "Harbor Mystery",
        linkedLorebookIds: [],
        firstMes: "Scenario 1 for {{user}}.",
        alternateGreetings: ["Scenario 2 for {{user}}."],
      });
      const charWith2Greetings = makeCharacter({
        id: "char_sera",
        name: "Seraphina",
        linkedLorebookIds: [],
        firstMes: "Cast 1 for {{user}}.",
        alternateGreetings: ["Cast 2 for {{user}}."],
      });
      const onStartFromCardGreeting = vi.fn();

      const { rerender } = render(
        buildSetupViewElement({
          scenario: scenWith2Greetings,
          character: charWith2Greetings,
          onStartFromCardGreeting,
        }),
      );

      // Act
      fireEvent.click(screen.getByRole("tab", { name: /4\. Setting/ }));
      if (pickExplicitSource) {
        await selectRadixOption(
          screen.getByRole("combobox", { name: "Greeting Source" }),
          /^Seraphina/,
        );
        await selectRadixOption(
          screen.getByRole("combobox", { name: "Greeting Source" }),
          /^Scenario:/,
        );
      }

      await selectRadixOption(
        screen.getByRole("combobox", { name: "Card Greeting" }),
        /^Alternate 2/,
      );
      expect(screen.getByText("Scenario 2 for Rowan.")).toBeInTheDocument();

      rerender(
        buildSetupViewElement({
          scenario: {
            ...scenWith2Greetings,
            firstMes: nextFirstMes,
            alternateGreetings: nextAlts,
          },
          character: charWith2Greetings,
          onStartFromCardGreeting,
        }),
      );

      // Assert
      const greetingSelect = screen.getByRole("combobox", {
        name: "Card Greeting",
      });
      expect(greetingSelect).toHaveTextContent(/Greeting 1/);
      expect(greetingSelect).not.toHaveTextContent(/Alternate 2/);
      expect(screen.getByText("Cast 1 for Rowan.")).toBeInTheDocument();
      expect(screen.queryByText("Cast 2 for Rowan.")).not.toBeInTheDocument();

      fireEvent.click(
        screen.getByRole("button", { name: "Start from Card Greeting" }),
      );
      expect(onStartFromCardGreeting).toHaveBeenCalledTimes(1);
      expect(onStartFromCardGreeting).toHaveBeenCalledWith({
        source: "character",
        characterTemplateId: "char_sera",
        greetingIndex: 0,
      });
    },
  );

  it("BUG-208: CreateNewPlaythroughView_SameIdScenarioGreetingShrinkAndRegainCycle_NeverLeaksStaleIndex", async () => {
    const baseScenario = makeScenario({
      id: "scen_greet",
      name: "Harbor Mystery",
      linkedLorebookIds: [],
    });
    const charWith2Greetings = makeCharacter({
      id: "char_sera",
      name: "Seraphina",
      linkedLorebookIds: [],
      firstMes: "Cast 1 for {{user}}.",
      alternateGreetings: ["Cast 2 for {{user}}."],
    });

    // Part A: Partial shrink 2 -> 1 -> 0 with same scenario ID
    const partACallback = vi.fn();
    const partA = render(
      buildSetupViewElement({
        scenario: {
          ...baseScenario,
          firstMes: "Scenario 1",
          alternateGreetings: ["Scenario 2"],
        },
        character: charWith2Greetings,
        onStartFromCardGreeting: partACallback,
      }),
    );

    fireEvent.click(screen.getByRole("tab", { name: /4\. Setting/ }));
    await selectRadixOption(
      screen.getByRole("combobox", { name: "Card Greeting" }),
      /^Alternate 2/,
    );
    expect(screen.getByText("Scenario 2")).toBeInTheDocument();

    partA.rerender(
      buildSetupViewElement({
        scenario: {
          ...baseScenario,
          firstMes: "Only 1",
          alternateGreetings: [],
        },
        character: charWith2Greetings,
        onStartFromCardGreeting: partACallback,
      }),
    );
    expect(
      screen.getByRole("combobox", { name: "Card Greeting" }),
    ).toHaveTextContent(/Greeting 1/);
    expect(screen.getByText("Only 1")).toBeInTheDocument();

    partA.rerender(
      buildSetupViewElement({
        scenario: {
          ...baseScenario,
          firstMes: undefined,
          alternateGreetings: [],
        },
        character: charWith2Greetings,
        onStartFromCardGreeting: partACallback,
      }),
    );
    expect(
      screen.getByRole("combobox", { name: "Card Greeting" }),
    ).toHaveTextContent(/Greeting 1/);
    expect(screen.getByText("Cast 1 for Rowan.")).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "Start from Card Greeting" }),
    );
    expect(partACallback).toHaveBeenCalledWith({
      source: "character",
      characterTemplateId: "char_sera",
      greetingIndex: 0,
    });
    partA.unmount();

    // Part B: Inverse 0 -> 2 regain with implicit default greeting source
    const partBCallback = vi.fn();
    const partB = render(
      buildSetupViewElement({
        scenario: {
          ...baseScenario,
          firstMes: undefined,
          alternateGreetings: [],
        },
        character: charWith2Greetings,
        onStartFromCardGreeting: partBCallback,
      }),
    );

    fireEvent.click(screen.getByRole("tab", { name: /4\. Setting/ }));
    await selectRadixOption(
      screen.getByRole("combobox", { name: "Card Greeting" }),
      /^Alternate 2/,
    );
    expect(screen.getByText("Cast 2 for Rowan.")).toBeInTheDocument();

    partB.rerender(
      buildSetupViewElement({
        scenario: {
          ...baseScenario,
          firstMes: "Fresh Scen 1",
          alternateGreetings: ["Fresh Scen 2"],
        },
        character: charWith2Greetings,
        onStartFromCardGreeting: partBCallback,
      }),
    );
    expect(
      screen.getByRole("combobox", { name: "Card Greeting" }),
    ).toHaveTextContent(/Greeting 1/);
    expect(screen.getByText("Fresh Scen 1")).toBeInTheDocument();
    expect(screen.queryByText("Fresh Scen 2")).not.toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "Start from Card Greeting" }),
    );
    expect(partBCallback).toHaveBeenCalledWith({
      source: "scenario",
      scenarioId: "scen_greet",
      greetingIndex: 0,
    });
    partB.unmount();

    // Part C: Deterministic 10-step cycle (5 restore / pick Alt 2 / strip pairs)
    const cycleCallback = vi.fn();
    const cycleView = render(
      buildSetupViewElement({
        scenario: {
          ...baseScenario,
          firstMes: undefined,
          alternateGreetings: [],
        },
        character: charWith2Greetings,
        onStartFromCardGreeting: cycleCallback,
      }),
    );
    fireEvent.click(screen.getByRole("tab", { name: /4\. Setting/ }));

    for (let step = 1; step <= 5; step += 1) {
      const firstText = `Cycle ${step} First`;
      const altText = `Cycle ${step} Second`;

      cycleView.rerender(
        buildSetupViewElement({
          scenario: {
            ...baseScenario,
            firstMes: firstText,
            alternateGreetings: [altText],
          },
          character: charWith2Greetings,
          onStartFromCardGreeting: cycleCallback,
        }),
      );
      expect(
        screen.getByRole("combobox", { name: "Card Greeting" }),
      ).toHaveTextContent(/Greeting 1/);
      expect(screen.getByText(firstText)).toBeInTheDocument();

      await selectRadixOption(
        screen.getByRole("combobox", { name: "Card Greeting" }),
        /^Alternate 2/,
      );
      expect(screen.getByText(altText)).toBeInTheDocument();

      cycleCallback.mockClear();
      cycleView.rerender(
        buildSetupViewElement({
          scenario: {
            ...baseScenario,
            firstMes: undefined,
            alternateGreetings: [],
          },
          character: charWith2Greetings,
          onStartFromCardGreeting: cycleCallback,
        }),
      );
      expect(
        screen.getByRole("combobox", { name: "Card Greeting" }),
      ).toHaveTextContent(/Greeting 1/);
      expect(screen.getByText("Cast 1 for Rowan.")).toBeInTheDocument();

      fireEvent.click(
        screen.getByRole("button", { name: "Start from Card Greeting" }),
      );
      expect(cycleCallback).toHaveBeenCalledTimes(1);
      expect(cycleCallback).toHaveBeenCalledWith({
        source: "character",
        characterTemplateId: "char_sera",
        greetingIndex: 0,
      });
    }
  });

  it("BUG-210: JournalStoryContextCard_TransientLorebookRefreshFailure_PreservesLoadedLorebookChecklist", async () => {
    // Arrange
    const lbHarbor = makeLorebook("lb_harbor", "Harbor Atlas", 2, 2);
    const lbGuild = makeLorebook("lb_guild", "Guild Ledger", 1, 2);
    const scenHarbor = makeScenario({ linkedLorebookIds: ["lb_harbor"] });
    const ptWithLorebook = makePlaythrough({ lorebookIds: ["lb_harbor"] });

    let shouldFailLorebooks = false;
    let lorebookCallCount = 0;
    const failureTracker: { bodyRead?: Promise<void> } = {};

    globalThis.fetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const { pathname, method } = resolveRequestMeta(input, init);
        const standard = handleStandardReadEndpoint(pathname, method);
        if (standard) return standard;
        if (method === "GET" && pathname === "/api/scenarios") {
          return jsonResponse([scenHarbor]);
        }
        if (method === "GET" && pathname === "/api/lorebooks") {
          lorebookCallCount += 1;
          if (shouldFailLorebooks) {
            const trackedErr = createTrackedJsonResponse(
              { error: "Temporary failure" },
              500,
            );
            failureTracker.bodyRead = trackedErr.bodyRead;
            return trackedErr.response;
          }
          return jsonResponse([lbHarbor, lbGuild]);
        }
        return jsonResponse({}, 404);
      },
    ) as typeof fetch;

    render(
      <TooltipProvider>
        <JournalStoryContextCard
          playthrough={ptWithLorebook}
          isPanelActive
          onPlaythroughChange={vi.fn()}
          onStartNewWithSameScenario={vi.fn()}
        />
      </TooltipProvider>,
    );

    expect(await screen.findByText("Harbor Atlas")).toBeInTheDocument();
    // NOTE: JournalStoryContextCard's Lorebooks button is labeled "Manage" (Scenario uses "Edit").
    fireEvent.click(screen.getByRole("button", { name: "Manage" }));
    expect(
      screen.getByRole("checkbox", { name: /Harbor Atlas/ }),
    ).toBeChecked();
    expect(
      screen.getByRole("checkbox", { name: /Guild Ledger/ }),
    ).not.toBeChecked();

    // Act: transient HTTP 500 on lorebook refresh
    shouldFailLorebooks = true;
    const callsBeforeRefresh = lorebookCallCount;
    act(() => {
      preferencesStore.getState().bumpLorebooksRevision();
    });

    await waitFor(() => {
      expect(lorebookCallCount).toBe(callsBeforeRefresh + 1);
    });
    await flushClientRequestCycle(failureTracker.bodyRead);

    // Assert: previously loaded checklist survives transient refresh error
    expect(
      screen.getByRole("checkbox", { name: /Harbor Atlas/ }),
    ).toBeChecked();
    expect(
      screen.getByRole("checkbox", { name: /Guild Ledger/ }),
    ).not.toBeChecked();
    expect(
      screen.queryByText(/No lorebooks in your library yet/),
    ).not.toBeInTheDocument();
  });

  it("App_WarmCacheSetup_PicksUpNewlyArrivedLinkedLorebooksAndPreservesStateOnTransientFailure", async () => {
    // Arrange
    const lbOld = makeLorebook("lb_old", "Old Atlas", 1, 2);
    const lbNewScen = makeLorebook("lb_new_scen", "New Scenario Lore", 2, 2);
    const lbNewCast = makeLorebook("lb_new_cast", "New Cast Lore", 2, 2);
    const scenHarbor = makeScenario({
      linkedLorebookIds: ["lb_old", "lb_new_scen"],
    });
    const charSera = makeCharacter({
      linkedLorebookIds: ["lb_old", "lb_new_cast"],
    });
    const pt1 = makePlaythrough({ id: "pt_1", lorebookIds: [] });

    let pendingLorebooks: Deferred<Response> | null = null;
    let failScenariosOnRefresh = false;
    let failLorebooksOnRefresh = false;
    let lorebookCalls = 0;
    const capturedBodies: Array<{ lorebookIds?: string[]; scenarioId?: string }> =
      [];

    globalThis.fetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const { pathname, method } = resolveRequestMeta(input, init);
        if (method === "POST" && pathname === "/api/playthroughs") {
          const parsed = JSON.parse(String(init?.body ?? "{}")) as {
            lorebookIds?: string[];
            scenarioId?: string;
          };
          capturedBodies.push(parsed);
          return jsonResponse({ ...pt1, id: `pt_new_${capturedBodies.length}` });
        }
        const standard = handleStandardReadEndpoint(pathname, method);
        if (standard) return standard;
        if (method === "GET" && pathname === "/api/playthroughs/pt_1") {
          return jsonResponse(pt1);
        }
        if (
          method === "GET" &&
          /^\/api\/playthroughs\/[^/]+\/context-usage$/.test(pathname)
        ) {
          return jsonResponse(makeTokenUsage());
        }
        if (method === "GET" && pathname === "/api/playthroughs/pt_1/messages") {
          return jsonResponse([]);
        }
        if (method === "GET" && pathname === "/api/scenarios") {
          if (failScenariosOnRefresh) {
            return jsonResponse({ error: "Scenarios outage" }, 500);
          }
          return jsonResponse([scenHarbor]);
        }
        if (method === "GET" && pathname === "/api/characters") {
          return jsonResponse([charSera]);
        }
        if (method === "GET" && pathname === "/api/lorebooks") {
          lorebookCalls += 1;
          if (pendingLorebooks) return pendingLorebooks.promise;
          if (failLorebooksOnRefresh) {
            return jsonResponse({ error: "Lorebooks outage" }, 500);
          }
          return jsonResponse([lbOld]);
        }
        return jsonResponse({}, 404);
      },
    ) as typeof fetch;

    window.history.replaceState(null, "", "/?play=pt_1");
    render(
      <TooltipProvider>
        <App />
      </TooltipProvider>,
    );

    // Step 1: Warm App's cache with only [lbOld]
    fireEvent.click(
      await screen.findByRole("tab", { name: /Journal/ }, { timeout: 5000 }),
    );
    fireEvent.click(await screen.findByRole("tab", { name: /Setup/ }));
    const startSameBtn = await screen.findByRole("button", {
      name: "Start New with Same Scenario",
    });
    fireEvent.click(startSameBtn);

    const warmDialog = await screen.findByRole("dialog", {
      name: "Create New Playthrough",
    });
    fireEvent.click(within(warmDialog).getByRole("tab", { name: /4\. Setting/ }));
    expect(await within(warmDialog).findByText("1 selected")).toBeInTheDocument();
    fireEvent.click(
      within(warmDialog).getByRole("button", { name: "Close setup" }),
    );
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Create New Playthrough" }),
      ).not.toBeInTheDocument();
    });

    // Step 2: Reopen Setup with deferred lorebooks that deliver newly arrived lbNewScen & lbNewCast
    const freshDeferred = createDeferred<Response>();
    pendingLorebooks = freshDeferred;
    const callsBeforeSecond = lorebookCalls;
    fireEvent.click(startSameBtn);

    const secondDialog = await screen.findByRole("dialog", {
      name: "Create New Playthrough",
    });
    await waitFor(() => {
      expect(lorebookCalls).toBe(callsBeforeSecond + 1);
    });
    fireEvent.click(
      within(secondDialog).getByRole("tab", { name: /4\. Setting/ }),
    );
    expect(
      await within(secondDialog).findByText("1 selected"),
    ).toBeInTheDocument();

    pendingLorebooks = null;
    const trackedAll = createTrackedJsonResponse([lbOld, lbNewScen, lbNewCast]);
    await act(async () => {
      freshDeferred.resolve(trackedAll.response);
      await freshDeferred.promise;
    });
    await flushClientRequestCycle(trackedAll.bodyRead);

    // Assert Part A: all 3 linked lorebooks (warm + newly arrived Scenario & Cast) are selected
    expect(
      await within(secondDialog).findByText("3 selected"),
    ).toBeInTheDocument();

    // Close and Step 3: Reopen while BOTH scenarios and lorebooks fail transiently -> warm cache survives!
    fireEvent.click(
      within(secondDialog).getByRole("button", { name: "Close setup" }),
    );
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Create New Playthrough" }),
      ).not.toBeInTheDocument();
    });

    failScenariosOnRefresh = true;
    failLorebooksOnRefresh = true;
    const callsBeforeThird = lorebookCalls;
    fireEvent.click(startSameBtn);

    const thirdDialog = await screen.findByRole("dialog", {
      name: "Create New Playthrough",
    });
    await waitFor(() => {
      expect(lorebookCalls).toBe(callsBeforeThird + 1);
    });
    await flushClientRequestCycle();

    fireEvent.click(
      within(thirdDialog).getByRole("tab", { name: /4\. Setting/ }),
    );
    expect(
      await within(thirdDialog).findByText("3 selected"),
    ).toBeInTheDocument();

    fireEvent.click(
      within(thirdDialog).getByRole("button", { name: "Start Blank" }),
    );
    await waitFor(() => {
      expect(capturedBodies).toHaveLength(1);
    });
    expect(capturedBodies[0]?.scenarioId).toBe("scen_harbor");
    expect([...(capturedBodies[0]?.lorebookIds ?? [])].sort()).toEqual([
      "lb_new_cast",
      "lb_new_scen",
      "lb_old",
    ]);
  });

  it("JournalStoryContextCard_InFlightContextSaveAcrossPlaythroughSwitch_NeverClobbersTargetPlaythrough", async () => {
    // Arrange
    const scenHarbor = makeScenario({ id: "scen_harbor", name: "Harbor Mystery" });
    const pt1 = makePlaythrough({
      id: "pt_1",
      scenarioDescription: "Playthrough 1 hook",
    });
    const pt2 = makePlaythrough({
      id: "pt_2",
      scenarioDescription: "Playthrough 2 hook",
    });
    const onPlaythroughChange = vi.fn();

    const savePt1ResolveDeferred = createDeferred<Response>();
    const savePt1RejectDeferred = createDeferred<Response>();
    let putCallCount = 0;

    globalThis.fetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const { pathname, method } = resolveRequestMeta(input, init);
        const standard = handleStandardReadEndpoint(pathname, method);
        if (standard) return standard;
        if (method === "GET" && pathname === "/api/scenarios") {
          return jsonResponse([scenHarbor]);
        }
        if (method === "GET" && pathname === "/api/lorebooks") {
          return jsonResponse([makeLorebook("lb_harbor", "Harbor Atlas")]);
        }
        if (method === "PUT" && pathname === "/api/playthroughs/pt_1/context") {
          putCallCount += 1;
          return putCallCount === 1
            ? savePt1ResolveDeferred.promise
            : savePt1RejectDeferred.promise;
        }
        return jsonResponse({}, 404);
      },
    ) as typeof fetch;

    const { rerender } = render(
      <TooltipProvider>
        <JournalStoryContextCard
          playthrough={pt1}
          isPanelActive
          onPlaythroughChange={onPlaythroughChange}
          onStartNewWithSameScenario={vi.fn()}
        />
      </TooltipProvider>,
    );

    expect(await screen.findByText("Playthrough 1 hook")).toBeInTheDocument();

    // Part A: Start scenario save on pt_1, switch to pt_2, enter edit mode on pt_2, then resolve pt_1
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByDisplayValue("Playthrough 1 hook"), {
      target: { value: "Edited pt_1 hook" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Save Scenario$/i }));
    expect(putCallCount).toBe(1);

    rerender(
      <TooltipProvider>
        <JournalStoryContextCard
          playthrough={pt2}
          isPanelActive
          onPlaythroughChange={onPlaythroughChange}
          onStartNewWithSameScenario={vi.fn()}
        />
      </TooltipProvider>,
    );
    expect(screen.getByText("Playthrough 2 hook")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByDisplayValue("Playthrough 2 hook"), {
      target: { value: "Unsaved pt_2 draft" },
    });

    const trackedResolved = createTrackedJsonResponse({
      ...pt1,
      scenarioDescription: "Edited pt_1 hook",
    });
    await act(async () => {
      savePt1ResolveDeferred.resolve(trackedResolved.response);
      await savePt1ResolveDeferred.promise;
    });
    await flushClientRequestCycle(trackedResolved.bodyRead);

    // Assert Part A: pt_1 resolve did not fire onPlaythroughChange or exit pt_2's edit mode
    expect(onPlaythroughChange).not.toHaveBeenCalled();
    expect(screen.getByDisplayValue("Unsaved pt_2 draft")).toBeInTheDocument();

    // Part B: Switch back to pt_1, trigger a save that will reject, switch to pt_2, reject pt_1
    rerender(
      <TooltipProvider>
        <JournalStoryContextCard
          playthrough={pt1}
          isPanelActive
          onPlaythroughChange={onPlaythroughChange}
          onStartNewWithSameScenario={vi.fn()}
        />
      </TooltipProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Manage" }));
    fireEvent.click(screen.getByRole("button", { name: /^Save Lorebooks$/i }));
    expect(putCallCount).toBe(2);

    rerender(
      <TooltipProvider>
        <JournalStoryContextCard
          playthrough={pt2}
          isPanelActive
          onPlaythroughChange={onPlaythroughChange}
          onStartNewWithSameScenario={vi.fn()}
        />
      </TooltipProvider>,
    );

    const trackedErr = createTrackedJsonResponse(
      { error: "Stale pt_1 save failed" },
      500,
    );
    await act(async () => {
      savePt1RejectDeferred.resolve(trackedErr.response);
      await savePt1RejectDeferred.promise;
    });
    await flushClientRequestCycle(trackedErr.bodyRead);

    // Assert Part B: pt_1 rejection never shows an error banner on pt_2
    expect(onPlaythroughChange).not.toHaveBeenCalled();
    expect(screen.queryByText(/Stale pt_1 save failed/i)).toBeNull();
  });
});
