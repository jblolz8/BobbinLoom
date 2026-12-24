import { TooltipProvider } from "@radix-ui/react-tooltip";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createInitialPlaythrough } from "../../src/engine/engine";
import type {
  CharacterTemplate,
  LorebookSummary,
  Playthrough,
  ScenarioCard,
} from "../../src/schemas";

const mockFetchScenarios = vi.fn<() => Promise<ScenarioCard[]>>();
const mockListLorebooks = vi.fn<() => Promise<LorebookSummary[]>>();
const mockUpdatePlaythroughContext = vi.fn();

vi.mock("../../src/client/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/client/api")>();
  return {
    ...actual,
    fetchScenarios: () => mockFetchScenarios(),
    listLorebooks: () => mockListLorebooks(),
    updatePlaythroughContext: (...args: unknown[]) =>
      mockUpdatePlaythroughContext(...args),
    getViewPreferences: vi.fn(async () => ({})),
    updateViewPreferences: vi.fn(async () => ({})),
    getTagTaxonomy: vi.fn(async () => ({
      tagTaxonomy: { customCategories: [], tagOverrides: {} },
    })),
  };
});

vi.mock("../../src/client/api/providers", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../src/client/api/providers")>();
  return {
    ...actual,
    listProviderConnections: vi.fn(async () => ({
      activeTextProviderId: "txt_1",
      activeImageProviderId: "",
      connections: [],
      warnings: [],
    })),
  };
});

import { buildSameScenarioSetupOptions } from "../../src/client/App";
import {
  createPlaythrough,
  generatePlaythrough,
  updatePlaythroughContext as rawUpdatePlaythroughContext,
} from "../../src/client/api/playthroughs";
import {
  CreateNewPlaythroughView,
  defaultSetupForm,
  ScenarioStepPanel,
  SettingStepPanel,
  type SetupFormState,
} from "../../src/client/components/views/CreateNewPlaythroughView";
import { JournalStoryContextCard } from "../../src/client/components/views/PlayView/InfoPanel/JournalStoryContextCard";
import { createPlaythroughStore } from "../../src/client/stores/playthroughStore";
import {
  preferencesStore,
  resetPreferencesStore,
} from "../../src/client/stores/preferencesStore";

const ORIGINAL_FETCH = globalThis.fetch;

function makeScenario(overrides: Partial<ScenarioCard> = {}): ScenarioCard {
  return {
    id: "scen_harbor",
    name: "Foggy Harbor Sandbox",
    summary: "Rain-slicked docks and crooked guilds.",
    content: "[World]\n{{char}} welcomes {{user}} to the foggy harbor.",
    tags: ["noir", "mystery"],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-02T00:00:00.000Z",
    firstMes: "Welcome to {{char}}, {{user}}.",
    alternateGreetings: ["Rain falls across {{char}} as {{user}} arrives."],
    linkedLorebookIds: ["lb_harbor"],
    customPortrait: "cover.webp",
    avatarUpdatedAt: 1700000000,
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
    content: "Sheet",
    summary: "Harbor informant",
    startingClothing: [],
    firstMes: "Seraphina greets {{user}} from {{char}}.",
    alternateGreetings: ["Second line from {{char}}."],
    linkedLorebookIds: ["lb_cast"],
    ...overrides,
  };
}

function StatefulSetupHarness({
  scenarios = [],
  castLibrary = [],
  lorebookLibrary = [],
  initialScenarioId = "",
  initialCastIds = [],
  initialLorebookIds = [],
  initialForm = defaultSetupForm,
  onStartFromCardGreeting = vi.fn(),
  onGenerate = vi.fn(),
  onStartBlank = vi.fn(),
}: {
  scenarios?: ScenarioCard[];
  castLibrary?: CharacterTemplate[];
  lorebookLibrary?: LorebookSummary[];
  initialScenarioId?: string;
  initialCastIds?: string[];
  initialLorebookIds?: string[];
  initialForm?: SetupFormState;
  onStartFromCardGreeting?: ReturnType<typeof vi.fn>;
  onGenerate?: ReturnType<typeof vi.fn>;
  onStartBlank?: ReturnType<typeof vi.fn>;
}) {
  const [selectedScenarioId, setSelectedScenarioId] =
    useState(initialScenarioId);
  const [selectedCastIds, setSelectedCastIds] =
    useState<string[]>(initialCastIds);
  const [selectedLorebookIds, setSelectedLorebookIds] =
    useState<string[]>(initialLorebookIds);
  const [setupForm, setSetupForm] = useState<SetupFormState>(initialForm);

  return (
    <TooltipProvider>
      <CreateNewPlaythroughView
        open
        onClose={vi.fn()}
        personas={[
          {
            id: "p_1",
            name: "Rowan",
            description: "Scout",
            bodyType: "average",
            appearance: "Cloak",
            initialClothing: [],
            isDefault: true,
          },
        ]}
        selectedPersonaId="p_1"
        onSelectPersona={vi.fn()}
        scenarioLibrary={scenarios}
        selectedScenarioId={selectedScenarioId}
        onSelectScenario={setSelectedScenarioId}
        castLibrary={castLibrary}
        selectedCastIds={selectedCastIds}
        onToggleCastId={(id) =>
          setSelectedCastIds((prev) =>
            prev.includes(id) ? prev.filter((c) => c !== id) : [...prev, id],
          )
        }
        setSelectedCastIds={setSelectedCastIds}
        lorebookLibrary={lorebookLibrary}
        selectedLorebookIds={selectedLorebookIds}
        onToggleLorebookId={(id) =>
          setSelectedLorebookIds((prev) =>
            prev.includes(id) ? prev.filter((l) => l !== id) : [...prev, id],
          )
        }
        setSelectedLorebookIds={setSelectedLorebookIds}
        cardSettings={[]}
        setupForm={setupForm}
        onSetupFormChange={setSetupForm}
        generating={false}
        genError={null}
        onGenerate={onGenerate}
        onCancelGenerate={vi.fn()}
        onStartBlank={onStartBlank}
        onStartFromCardGreeting={onStartFromCardGreeting}
        onBack={vi.fn()}
        onOpenPersonaManager={vi.fn()}
        onOpenLorebookManager={vi.fn()}
      />
      <output data-testid="harness-state">
        {JSON.stringify({
          selectedScenarioId,
          selectedCastIds,
          selectedLorebookIds,
          name: setupForm.name,
          tags: setupForm.tags,
        })}
      </output>
    </TooltipProvider>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  resetPreferencesStore();
  mockFetchScenarios.mockResolvedValue([]);
  mockListLorebooks.mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  resetPreferencesStore();
  globalThis.fetch = ORIGINAL_FETCH;
});

describe("Tranche 3.2: Playthrough API & Context Meter scenarioId wiring", () => {
  it("createPlaythrough, generatePlaythrough, and updatePlaythroughContext forward scenarioId, tags, and widened cardGreeting payloads", async () => {
    const fetchCalls: Array<{ url: string; method: string; body: unknown }> =
      [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      fetchCalls.push({ url, method, body });
      const pt = createInitialPlaythrough("API Payload Story");
      return {
        ok: true,
        status: 200,
        headers: new Headers({ "content-type": "application/json" }),
        json: async () => (url.endsWith("/generate") ? { state: pt } : pt),
        text: async () =>
          JSON.stringify(url.endsWith("/generate") ? { state: pt } : pt),
      } as Response;
    }) as unknown as typeof fetch;

    await createPlaythrough(
      "Scenario Greeting Run",
      "p_1",
      ["char_sera"],
      true,
      ["lb_harbor"],
      "Local hook",
      { source: "scenario", scenarioId: "scen_harbor", greetingIndex: 1 },
      { scenarioId: "scen_harbor", tags: ["noir", "mystery"] },
    );

    await generatePlaythrough(
      {
        name: "Generated Scenario Run",
        setting: "Local twist",
        scenarioId: "scen_harbor",
        tags: ["noir"],
        allowAdditionalCharacters: true,
      },
      "p_1",
      [],
      false,
      "quick",
      ["lb_harbor"],
    );

    await rawUpdatePlaythroughContext("pt_1", {
      scenarioId: "scen_harbor",
      scenarioDescription: "Updated hook",
    });

    await rawUpdatePlaythroughContext("pt_1", {
      scenarioId: null,
    });

    expect(fetchCalls[0]).toEqual({
      url: "/api/playthroughs",
      method: "POST",
      body: expect.objectContaining({
        name: "Scenario Greeting Run",
        scenarioId: "scen_harbor",
        tags: ["noir", "mystery"],
        cardGreeting: {
          source: "scenario",
          scenarioId: "scen_harbor",
          greetingIndex: 1,
        },
      }),
    });

    expect(fetchCalls[1]).toEqual({
      url: "/api/playthroughs/generate",
      method: "POST",
      body: expect.objectContaining({
        name: "Generated Scenario Run",
        scenarioId: "scen_harbor",
        tags: ["noir"],
      }),
    });

    expect(fetchCalls[2]).toEqual({
      url: "/api/playthroughs/pt_1/context",
      method: "PUT",
      body: {
        scenarioId: "scen_harbor",
        scenarioDescription: "Updated hook",
      },
    });

    expect(fetchCalls[3]).toEqual({
      url: "/api/playthroughs/pt_1/context",
      method: "PUT",
      body: {
        scenarioId: null,
      },
    });
  });

  it("playthroughStore refreshes Context Meter when scenarioId is attached, swapped, or detached", async () => {
    const base = createInitialPlaythrough("Scenario Meter Story");
    const refreshedUsage = {
      estimated: 777,
      contextWindow: 16384,
      breakdown: {
        modules: 100,
        outputFormat: 50,
        lorebook: 0,
        storySoFar: 0,
        stateSummary: 100,
        chatHistory: 200,
        memoryEvents: 0,
        lorebookDepth: 0,
        userInput: 50,
      },
    };
    const getContextUsageSpy = vi.fn(async () => refreshedUsage);

    const store = createPlaythroughStore({
      getContextUsage: getContextUsageSpy,
      saveDraft: vi.fn(async () => ({ ok: true, draftUpdatedAt: "" })),
    });

    store.getState().resetTurnState(base, [], { initialTokenUsage: refreshedUsage });
    getContextUsageSpy.mockClear();

    // Attach scenarioId -> triggers context refresh
    store.getState().setPlaythrough({ ...base, scenarioId: "scen_harbor" });
    await waitFor(() => {
      expect(getContextUsageSpy).toHaveBeenCalledTimes(1);
    });

    // Detach scenarioId (delete / undefined) -> triggers context refresh
    getContextUsageSpy.mockClear();
    const detached: Playthrough = { ...base };
    delete detached.scenarioId;
    store.getState().setPlaythrough(detached);
    await waitFor(() => {
      expect(getContextUsageSpy).toHaveBeenCalledTimes(1);
    });
  });
});

describe("Tranche 3.2: ScenarioStepPanel & 4-Step Setup (Persona -> Scenario -> Cast -> Setting)", () => {
  it("ScenarioStepPanel renders empty, populated, search-filtered, and adversarial-string states cleanly", () => {
    const onSelectScenario = vi.fn();

    // Empty state
    const { rerender } = render(
      <TooltipProvider>
        <ScenarioStepPanel
          scenarios={[]}
          selectedScenarioId=""
          onSelectScenario={onSelectScenario}
        />
      </TooltipProvider>,
    );
    expect(
      screen.getByRole("radio", { name: /None \/ Custom Setting/i }),
    ).toBeInTheDocument();
    expect(screen.getByText(/No scenarios in library/i)).toBeInTheDocument();

    // Populated + adversarial strings
    const scenA = makeScenario({
      id: "scen_adv",
      name: "Adversarial %s %n 100% Realm",
      summary: "Summary %s %n 100% test",
      tags: ["dark-fantasy", "sandbox"],
      linkedLorebookIds: ["lb_1", "lb_2"],
      firstMes: "First",
      alternateGreetings: ["Alt 1", "Alt 2"],
    });
    const scenB = makeScenario({
      id: "scen_cozy",
      name: "Cozy Bakery Town",
      summary: "Warm loaves and quiet mornings.",
      tags: ["slice-of-life"],
      linkedLorebookIds: [],
      firstMes: undefined,
      alternateGreetings: undefined,
      customPortrait: undefined,
      avatarUpdatedAt: undefined,
    });

    rerender(
      <TooltipProvider>
        <ScenarioStepPanel
          scenarios={[scenA, scenB]}
          selectedScenarioId="scen_adv"
          onSelectScenario={onSelectScenario}
        />
      </TooltipProvider>,
    );

    expect(
      screen.getByRole("radio", { name: "Adversarial %s %n 100% Realm" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Summary %s %n 100% test")).toBeInTheDocument();
    expect(screen.getByText("2 lorebooks")).toBeInTheDocument();
    expect(screen.getByText("3 greetings")).toBeInTheDocument();

    const coverImg = screen.getByRole("img", {
      name: "Adversarial %s %n 100% Realm",
    });
    expect(coverImg).toHaveAttribute(
      "src",
      "/api/scenarios/scen_adv/cover?t=1700000000",
    );

    // Search filters cleanly
    const searchInput = screen.getByLabelText(/Search scenarios/i);
    fireEvent.change(searchInput, { target: { value: "bakery" } });
    expect(screen.getByText("Cozy Bakery Town")).toBeInTheDocument();
    expect(
      screen.queryByRole("radio", { name: "Adversarial %s %n 100% Realm" }),
    ).toBeNull();

    // Selecting None / Custom Setting calls onSelectScenario("")
    fireEvent.click(screen.getByRole("radio", { name: /None \/ Custom Setting/i }));
    expect(onSelectScenario).toHaveBeenCalledWith("");
  });

  it("navigates 4-step Setup, auto-seeds linkedLorebookIds + tags + title without clobbering manual edits, and offers Scenario greetings before Cast greetings", async () => {
    const scenHarbor = makeScenario({
      id: "scen_harbor",
      name: "Foggy Harbor Sandbox",
      tags: ["noir", "mystery"],
      linkedLorebookIds: ["lb_harbor"],
      firstMes: "Scenario opening in {{char}} for {{user}}.",
      alternateGreetings: ["Scenario alt 2 in {{char}} for {{user}}."],
    });
    const scenOrbit = makeScenario({
      id: "scen_orbit",
      name: "Orbital Station Zero",
      tags: ["sci-fi"],
      linkedLorebookIds: ["lb_orbit"],
      firstMes: undefined,
      alternateGreetings: undefined,
    });
    const charSera = makeCharacter();
    const lorebooks: LorebookSummary[] = [
      { id: "lb_harbor", name: "Harbor Lore", entryCount: 4, scanDepth: 2 },
      { id: "lb_orbit", name: "Orbit Lore", entryCount: 5, scanDepth: 2 },
      { id: "lb_cast", name: "Cast Lore", entryCount: 2, scanDepth: 2 },
    ];
    const onStartFromCardGreeting = vi.fn();

    render(
      <StatefulSetupHarness
        scenarios={[scenHarbor, scenOrbit]}
        castLibrary={[charSera]}
        lorebookLibrary={lorebooks}
        initialCastIds={["char_sera"]}
        onStartFromCardGreeting={onStartFromCardGreeting}
      />,
    );

    // Verify 4 tabs in exact order: 1. Persona -> 2. Scenario -> 3. Cast -> 4. Setting
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((t) => t.textContent)).toEqual([
      expect.stringContaining("1. Persona"),
      expect.stringContaining("2. Scenario"),
      expect.stringContaining("3. Cast"),
      expect.stringContaining("4. Setting"),
    ]);

    // Step 1 -> Step 2 via footer Next button
    fireEvent.click(screen.getByRole("button", { name: /Next: Choose Scenario/i }));

    // Select Foggy Harbor Sandbox
    fireEvent.click(
      screen.getByRole("radio", { name: /Foggy Harbor Sandbox/i }),
    );

    await waitFor(() => {
      const state = JSON.parse(screen.getByTestId("harness-state").textContent!);
      expect(state.selectedScenarioId).toBe("scen_harbor");
      expect(state.selectedLorebookIds).toEqual(
        expect.arrayContaining(["lb_cast", "lb_harbor"]),
      );
      expect(state.tags).toEqual(["noir", "mystery"]);
      expect(state.name).toBe("Foggy Harbor Sandbox");
    });

    // Step 2 -> Step 3 -> Step 4
    fireEvent.click(screen.getByRole("button", { name: /Next: Choose Cast/i }));
    fireEvent.click(screen.getByRole("button", { name: /Next: Setting/i }));

    // Step 4 shows selected Scenario summary, Local Story Hook label, and updated text provider helper copy
    expect(screen.getByLabelText(/Local Story Hook/i)).toBeInTheDocument();
    expect(
      screen.queryByText(/Later turns follow the active connection\./i),
    ).toBeNull();
    expect(
      screen.getByText(/pinned text provider/i),
    ).toBeInTheDocument();

    // Greeting picker defaults to Scenario greeting FIRST with {{char}} = Scenario name, {{user}} = Rowan
    expect(
      screen.getByText("Scenario opening in Foggy Harbor Sandbox for Rowan."),
    ).toBeInTheDocument();

    const sourceSelect = screen.getByRole("combobox", {
      name: /Greeting Source/i,
    });
    fireEvent.click(sourceSelect);
    const sourceOptions = await screen.findAllByRole("option");
    expect(sourceOptions.map((o) => o.textContent)).toEqual([
      "Scenario: Foggy Harbor Sandbox (2)",
      "Seraphina (2)",
    ]);
    // Close source dropdown by clicking Scenario option
    fireEvent.click(sourceOptions[0]);

    // Pick Alternate 2 of Scenario greeting and click Start from Card Greeting
    fireEvent.click(screen.getByRole("combobox", { name: /Card Greeting/i }));
    fireEvent.click(await screen.findByRole("option", { name: /Alternate 2/i }));
    expect(
      screen.getByText("Scenario alt 2 in Foggy Harbor Sandbox for Rowan."),
    ).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", { name: /Start from Card Greeting/i }),
    );
    expect(onStartFromCardGreeting).toHaveBeenCalledWith({
      source: "scenario",
      scenarioId: "scen_harbor",
      greetingIndex: 1,
    });

    // Switch Greeting Source to Cast member Seraphina and click Start from Card Greeting
    fireEvent.click(screen.getByRole("combobox", { name: /Greeting Source/i }));
    fireEvent.click(
      await screen.findByRole("option", { name: /Seraphina \(2\)/i }),
    );
    expect(
      screen.getByText("Seraphina greets Rowan from Seraphina."),
    ).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", { name: /Start from Card Greeting/i }),
    );
    expect(onStartFromCardGreeting).toHaveBeenLastCalledWith({
      source: "character",
      characterTemplateId: "char_sera",
      greetingIndex: 0,
    });

    // Type a custom title and add a manual tag, then switch Scenario -> custom title & manual tag survive, old scenario's lorebook/tags swap cleanly while cast lorebook stays!
    fireEvent.change(screen.getByLabelText(/Playthrough Name/i), {
      target: { value: "My Custom Title" },
    });
    const tagInput = screen.getByPlaceholderText(/Add tag/i);
    fireEvent.change(tagInput, { target: { value: "cozy" } });
    fireEvent.keyDown(tagInput, { key: "Enter" });

    // Switch back to Step 2 and pick Orbital Station Zero
    fireEvent.click(screen.getByRole("tab", { name: /2\. Scenario/i }));
    fireEvent.click(
      screen.getByRole("radio", { name: /Orbital Station Zero/i }),
    );

    await waitFor(() => {
      const state = JSON.parse(screen.getByTestId("harness-state").textContent!);
      expect(state.selectedScenarioId).toBe("scen_orbit");
      expect(state.name).toBe("My Custom Title");
      expect(state.selectedLorebookIds).toEqual(
        expect.arrayContaining(["lb_cast", "lb_orbit"]),
      );
      expect(state.selectedLorebookIds).not.toContain("lb_harbor");
      expect(state.tags).toEqual(expect.arrayContaining(["cozy", "sci-fi"]));
      expect(state.tags).not.toContain("noir");
      expect(state.tags).not.toContain("mystery");
    });
  });

  it("SettingStepPanel fixes stale text provider helper copy", () => {
    render(
      <TooltipProvider>
        <SettingStepPanel
          lorebookLibrary={[]}
          selectedLorebookIds={[]}
          onToggleLorebookId={vi.fn()}
          cardSettings={[]}
          setupForm={defaultSetupForm}
          onSetupFormChange={vi.fn()}
          textProviderOptions={[]}
          onProviderChange={vi.fn()}
          characterProviderId=""
          characterProviderOptions={[]}
          onCharacterProviderChange={vi.fn()}
          providerChoiceError={null}
          genError={null}
          onGenerate={vi.fn()}
          onStartBlank={vi.fn()}
        />
      </TooltipProvider>,
    );

    expect(
      screen.queryByText(/Later turns follow the active connection\./i),
    ).toBeNull();
    expect(screen.getByText(/pinned text provider/i)).toBeInTheDocument();
  });

  it("merges both Cast and Scenario linked lorebooks on initial mount when both are already populated alongside loaded lorebookLibrary", async () => {
    const scenHarbor = makeScenario({
      id: "scen_harbor",
      name: "Foggy Harbor Sandbox",
      linkedLorebookIds: ["lb_harbor"],
    });
    const charSera = makeCharacter({
      id: "char_sera",
      linkedLorebookIds: ["lb_cast"],
    });
    const lorebooks: LorebookSummary[] = [
      { id: "lb_harbor", name: "Harbor Lore", entryCount: 4, scanDepth: 2 },
      { id: "lb_cast", name: "Cast Lore", entryCount: 2, scanDepth: 2 },
    ];

    render(
      <StatefulSetupHarness
        scenarios={[scenHarbor]}
        castLibrary={[charSera]}
        lorebookLibrary={lorebooks}
        initialScenarioId="scen_harbor"
        initialCastIds={["char_sera"]}
        initialLorebookIds={[]}
      />,
    );

    await waitFor(() => {
      const state = JSON.parse(screen.getByTestId("harness-state").textContent!);
      expect(state.selectedLorebookIds).toEqual(
        expect.arrayContaining(["lb_cast", "lb_harbor"]),
      );
      expect(state.selectedLorebookIds).toHaveLength(2);
    });
  });

  it("resets stale Scenario greeting index to Cast Greeting 1 when switching from a 2-greeting Scenario to None or a 0-greeting Scenario", async () => {
    const scenWithGreetings = makeScenario({
      id: "scen_greet",
      name: "Greeted Realm",
      firstMes: "Scenario first in {{char}} for {{user}}.",
      alternateGreetings: ["Scenario second in {{char}} for {{user}}."],
    });
    const scenNoGreetings = makeScenario({
      id: "scen_silent",
      name: "Silent Realm",
      firstMes: undefined,
      alternateGreetings: undefined,
    });
    const charSera = makeCharacter({
      id: "char_sera",
      name: "Seraphina",
      firstMes: "Cast first for {{user}}.",
      alternateGreetings: ["Cast second for {{user}}."],
    });
    const onStartFromCardGreeting = vi.fn();

    render(
      <StatefulSetupHarness
        scenarios={[scenWithGreetings, scenNoGreetings]}
        castLibrary={[charSera]}
        initialScenarioId="scen_greet"
        initialCastIds={["char_sera"]}
        onStartFromCardGreeting={onStartFromCardGreeting}
      />,
    );

    // Go to Step 4 and select Scenario Alternate 2 (index 1)
    fireEvent.click(screen.getByRole("tab", { name: /4\. Setting/i }));
    fireEvent.click(screen.getByRole("combobox", { name: /Card Greeting/i }));
    fireEvent.click(await screen.findByRole("option", { name: /Alternate 2/i }));
    expect(
      screen.getByText("Scenario second in Greeted Realm for Rowan."),
    ).toBeInTheDocument();

    // Switch Scenario to 0-greeting Scenario -> must reset to Cast Greeting 1 (index 0)
    fireEvent.click(screen.getByRole("tab", { name: /2\. Scenario/i }));
    fireEvent.click(screen.getByRole("radio", { name: /Silent Realm/i }));
    fireEvent.click(screen.getByRole("tab", { name: /4\. Setting/i }));

    expect(
      screen.getByRole("combobox", { name: /Card Greeting/i }),
    ).toHaveTextContent(/Greeting 1/i);
    expect(screen.getByText("Cast first for Rowan.")).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", { name: /Start from Card Greeting/i }),
    );
    expect(onStartFromCardGreeting).toHaveBeenLastCalledWith({
      source: "character",
      characterTemplateId: "char_sera",
      greetingIndex: 0,
    });

    // Re-select Greeted Realm, pick Alternate 2 again, then switch to None / Custom Setting -> also resets to Cast Greeting 1 (index 0)
    fireEvent.click(screen.getByRole("tab", { name: /2\. Scenario/i }));
    fireEvent.click(screen.getByRole("radio", { name: /Greeted Realm/i }));
    fireEvent.click(screen.getByRole("tab", { name: /4\. Setting/i }));
    fireEvent.click(screen.getByRole("combobox", { name: /Card Greeting/i }));
    fireEvent.click(await screen.findByRole("option", { name: /Alternate 2/i }));

    fireEvent.click(screen.getByRole("tab", { name: /2\. Scenario/i }));
    fireEvent.click(
      screen.getByRole("radio", { name: /None \/ Custom Setting/i }),
    );
    fireEvent.click(screen.getByRole("tab", { name: /4\. Setting/i }));

    expect(
      screen.getByRole("combobox", { name: /Card Greeting/i }),
    ).toHaveTextContent(/Greeting 1/i);
    expect(screen.getByText("Cast first for Rowan.")).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", { name: /Start from Card Greeting/i }),
    );
    expect(onStartFromCardGreeting).toHaveBeenLastCalledWith({
      source: "character",
      characterTemplateId: "char_sera",
      greetingIndex: 0,
    });
  });

  it("clears auto-seeded title, tags, and scenario lorebooks when switching back to None, while preserving manual title/tags and cast lorebooks", async () => {
    const scenHarbor = makeScenario({
      id: "scen_harbor",
      name: "Foggy Harbor Sandbox",
      tags: ["noir", "mystery"],
      linkedLorebookIds: ["lb_harbor"],
    });
    const charSera = makeCharacter({
      id: "char_sera",
      linkedLorebookIds: ["lb_cast"],
    });
    const lorebooks: LorebookSummary[] = [
      { id: "lb_harbor", name: "Harbor Lore", entryCount: 4, scanDepth: 2 },
      { id: "lb_cast", name: "Cast Lore", entryCount: 2, scanDepth: 2 },
    ];

    render(
      <StatefulSetupHarness
        scenarios={[scenHarbor]}
        castLibrary={[charSera]}
        lorebookLibrary={lorebooks}
        initialCastIds={["char_sera"]}
      />,
    );

    // Case 1: Select scen_harbor with untouched title/tags -> then clear to None -> title, tags, and lb_harbor clear cleanly while lb_cast stays
    fireEvent.click(screen.getByRole("tab", { name: /2\. Scenario/i }));
    fireEvent.click(
      screen.getByRole("radio", { name: /Foggy Harbor Sandbox/i }),
    );
    await waitFor(() => {
      const state = JSON.parse(screen.getByTestId("harness-state").textContent!);
      expect(state.name).toBe("Foggy Harbor Sandbox");
      expect(state.tags).toEqual(["noir", "mystery"]);
      expect(state.selectedLorebookIds).toEqual(
        expect.arrayContaining(["lb_cast", "lb_harbor"]),
      );
    });

    fireEvent.click(
      screen.getByRole("radio", { name: /None \/ Custom Setting/i }),
    );
    await waitFor(() => {
      const state = JSON.parse(screen.getByTestId("harness-state").textContent!);
      expect(state.selectedScenarioId).toBe("");
      expect(state.name).toBe("");
      expect(state.tags).toEqual([]);
      expect(state.selectedLorebookIds).toEqual(["lb_cast"]);
    });

    // Case 2: Re-select scen_harbor, manually edit title and add a manual tag, then clear to None -> manual title & tag survive, auto-seeded tags & lb_harbor are removed
    fireEvent.click(
      screen.getByRole("radio", { name: /Foggy Harbor Sandbox/i }),
    );
    await waitFor(() => {
      const state = JSON.parse(screen.getByTestId("harness-state").textContent!);
      expect(state.name).toBe("Foggy Harbor Sandbox");
      expect(state.tags).toEqual(["noir", "mystery"]);
    });

    fireEvent.click(screen.getByRole("tab", { name: /4\. Setting/i }));
    fireEvent.change(screen.getByLabelText(/Playthrough Name/i), {
      target: { value: "Handcrafted Run" },
    });
    const tagInput = screen.getByPlaceholderText(/Add tag/i);
    fireEvent.change(tagInput, { target: { value: "custom-tag" } });
    fireEvent.keyDown(tagInput, { key: "Enter" });

    fireEvent.click(screen.getByRole("tab", { name: /2\. Scenario/i }));
    fireEvent.click(
      screen.getByRole("radio", { name: /None \/ Custom Setting/i }),
    );
    await waitFor(() => {
      const state = JSON.parse(screen.getByTestId("harness-state").textContent!);
      expect(state.selectedScenarioId).toBe("");
      expect(state.name).toBe("Handcrafted Run");
      expect(state.tags).toEqual(["custom-tag"]);
      expect(state.selectedLorebookIds).toEqual(["lb_cast"]);
    });
  });

  it("buildSameScenarioSetupOptions forwards explicit scenarioId and falls back to active playthrough scenarioId/lorebookIds when omitted", () => {
    const activePt = {
      scenarioId: "scen_active_fallback",
      lorebookIds: ["lb_active"],
    };

    const withExplicit = buildSameScenarioSetupOptions(
      "Local hook text",
      "p_1",
      ["char_sera"],
      "Harbor Run",
      activePt,
      "scen_explicit",
      ["lb_override"],
    );
    expect(withExplicit).toEqual({
      form: {
        name: "Harbor Run (new)",
        setting: "Local hook text",
      },
      personaId: "p_1",
      scenarioId: "scen_explicit",
      castIds: ["char_sera"],
      lorebookIds: ["lb_override"],
    });

    const withFallback = buildSameScenarioSetupOptions(
      "",
      "p_1",
      [],
      "Harbor Run",
      activePt,
    );
    expect(withFallback).toEqual({
      form: {
        name: "Harbor Run (new)",
        setting: "",
      },
      personaId: "p_1",
      scenarioId: "scen_active_fallback",
      castIds: [],
      lorebookIds: ["lb_active"],
    });
  });
});

describe("Tranche 3.2: PlayView Journal Live-Link (JournalStoryContextCard)", () => {
  it("loads scenarios, live-syncs on scenariosRevision, attaches/swaps/detaches Scenario Card, and enforces DEC-010", async () => {
    const scenA = makeScenario({
      id: "scen_harbor",
      name: "Foggy Harbor Sandbox",
      summary: "Crooked docks and lantern light.",
    });
    const scenB = makeScenario({
      id: "scen_adv",
      name: "Cyber %s %n 100% Grid",
      summary: "Neon alleys.",
    });
    mockFetchScenarios.mockResolvedValue([scenA]);

    const initialPt = createInitialPlaythrough("Journal Live Link Story");
    const onPlaythroughChange = vi.fn();
    const onStartNewWithSameScenario = vi.fn();

    mockUpdatePlaythroughContext.mockImplementation(
      async (_id: string, patch: { scenarioId?: string | null; scenarioDescription?: string }) => ({
        ...initialPt,
        ...(patch.scenarioId !== undefined
          ? { scenarioId: patch.scenarioId ?? undefined }
          : {}),
        ...(patch.scenarioDescription !== undefined
          ? { scenarioDescription: patch.scenarioDescription }
          : {}),
      }),
    );

    const { rerender } = render(
      <JournalStoryContextCard
        playthrough={initialPt}
        onPlaythroughChange={onPlaythroughChange}
        onStartNewWithSameScenario={onStartNewWithSameScenario}
      />,
    );

    await waitFor(() => {
      expect(mockFetchScenarios).toHaveBeenCalledTimes(1);
    });

    // DEC-010: must NOT render an "Open in Scenario Library" shortcut inside JournalStoryContextCard
    expect(screen.queryByText(/Open in Scenario Library/i)).toBeNull();

    // Attach Foggy Harbor Sandbox via Scenario Card selector
    const scenarioSelect = screen.getByRole("combobox", {
      name: /Scenario Card/i,
    });
    expect(scenarioSelect).toHaveTextContent(/None \(Local Story Hook only\)/i);

    fireEvent.click(scenarioSelect);
    fireEvent.click(
      await screen.findByRole("option", { name: "Foggy Harbor Sandbox" }),
    );

    await waitFor(() => {
      expect(mockUpdatePlaythroughContext).toHaveBeenCalledWith(initialPt.id, {
        scenarioId: "scen_harbor",
      });
      expect(onPlaythroughChange).toHaveBeenCalledWith(
        expect.objectContaining({ scenarioId: "scen_harbor" }),
      );
    });

    // Simulate parent updating playthrough with linked scenarioId
    const linkedPt: Playthrough = { ...initialPt, scenarioId: "scen_harbor" };
    rerender(
      <JournalStoryContextCard
        playthrough={linkedPt}
        onPlaythroughChange={onPlaythroughChange}
        onStartNewWithSameScenario={onStartNewWithSameScenario}
      />,
    );

    // Clicking "Start New with Same Scenario" works with linked scenarioId even when scenarioDescription is blank
    fireEvent.click(
      screen.getByRole("button", { name: /Start New with Same Scenario/i }),
    );
    expect(onStartNewWithSameScenario).toHaveBeenCalledWith(
      "",
      linkedPt.personaId,
      linkedPt.initialCastIds,
      linkedPt.name,
      "scen_harbor",
    );

    // Bump scenariosRevision -> reloads scenario list and exposes new adversarial scenario
    mockFetchScenarios.mockResolvedValue([scenA, scenB]);
    act(() => {
      preferencesStore.getState().bumpScenariosRevision();
    });

    await waitFor(() => {
      expect(mockFetchScenarios).toHaveBeenCalledTimes(2);
    });

    // Swap to scen_adv
    fireEvent.click(screen.getByRole("combobox", { name: /Scenario Card/i }));
    fireEvent.click(
      await screen.findByRole("option", { name: "Cyber %s %n 100% Grid" }),
    );
    await waitFor(() => {
      expect(mockUpdatePlaythroughContext).toHaveBeenCalledWith(linkedPt.id, {
        scenarioId: "scen_adv",
      });
    });

    // Detach back to None -> sends scenarioId: null
    fireEvent.click(screen.getByRole("combobox", { name: /Scenario Card/i }));
    fireEvent.click(
      await screen.findByRole("option", {
        name: /None \(Local Story Hook only\)/i,
      }),
    );
    await waitFor(() => {
      expect(mockUpdatePlaythroughContext).toHaveBeenCalledWith(linkedPt.id, {
        scenarioId: null,
      });
    });
  });

  it("shows graceful Missing-Scenario Warning with missing ID & 1-click detach, and suppresses false warnings on transient fetch failures", async () => {
    const missingPt: Playthrough = {
      ...createInitialPlaythrough("Missing Scenario Story"),
      scenarioId: "scen_deleted_%s_99",
    };
    const onPlaythroughChange = vi.fn();
    mockUpdatePlaythroughContext.mockResolvedValue({
      ...missingPt,
      scenarioId: undefined,
    });

    // 1) Transient fetch failure -> must NOT show missing-scenario warning
    mockFetchScenarios.mockRejectedValueOnce(new Error("Network offline"));
    const { rerender } = render(
      <JournalStoryContextCard
        playthrough={missingPt}
        onPlaythroughChange={onPlaythroughChange}
        onStartNewWithSameScenario={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(mockFetchScenarios).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByText(/was not found/i)).toBeNull();
    expect(
      screen.queryByRole("button", { name: /Detach missing scenario/i }),
    ).toBeNull();
    await waitFor(() => {
      expect(
        screen.getByRole("combobox", { name: /Scenario Card/i }),
      ).toHaveTextContent("scen_deleted_%s_99 (unavailable)");
    });

    // 2) Scenarios load cleanly without the ID -> show warning with missing ID + Detach button
    mockFetchScenarios.mockResolvedValueOnce([
      makeScenario({ id: "scen_other", name: "Surviving Realm" }),
    ]);
    act(() => {
      preferencesStore.getState().bumpScenariosRevision();
    });

    await waitFor(() => {
      expect(mockFetchScenarios).toHaveBeenCalledTimes(2);
    });
    const warning = await screen.findByText(
      /not found in the Scenario Library/i,
    );
    expect(warning).toHaveTextContent("scen_deleted_%s_99");

    fireEvent.click(
      screen.getByRole("button", { name: /Detach missing scenario/i }),
    );
    await waitFor(() => {
      expect(mockUpdatePlaythroughContext).toHaveBeenCalledWith(missingPt.id, {
        scenarioId: null,
      });
    });

    // Ensure rerendering after detach clears warning
    rerender(
      <JournalStoryContextCard
        playthrough={{ ...missingPt, scenarioId: undefined }}
        onPlaythroughChange={onPlaythroughChange}
        onStartNewWithSameScenario={vi.fn()}
      />,
    );
    expect(
      screen.queryByText(/not found in the Scenario Library/i),
    ).toBeNull();
  });

  it("saves both Scenario Card selection and Local Story Hook in a single updatePlaythroughContext call when edited together", async () => {
    const scenA = makeScenario({
      id: "scen_harbor",
      name: "Foggy Harbor Sandbox",
    });
    const scenB = makeScenario({
      id: "scen_orbit",
      name: "Orbital Station Zero",
    });
    mockFetchScenarios.mockResolvedValue([scenA, scenB]);

    const pt: Playthrough = {
      ...createInitialPlaythrough("Combined Edit Story"),
      scenarioId: "scen_harbor",
      scenarioDescription: "Initial harbor hook",
    };
    const onPlaythroughChange = vi.fn();
    mockUpdatePlaythroughContext.mockResolvedValue({
      ...pt,
      scenarioId: "scen_orbit",
      scenarioDescription: "Updated orbital twist",
    });

    render(
      <JournalStoryContextCard
        playthrough={pt}
        onPlaythroughChange={onPlaythroughChange}
        onStartNewWithSameScenario={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(mockFetchScenarios).toHaveBeenCalledTimes(1);
    });

    // Open Edit mode on Local Story Hook
    fireEvent.click(screen.getByRole("button", { name: /^Edit$/i }));

    // Change Scenario Card dropdown while editingScenario is true -> must NOT immediately POST
    fireEvent.click(screen.getByRole("combobox", { name: /Scenario Card/i }));
    fireEvent.click(
      await screen.findByRole("option", { name: "Orbital Station Zero" }),
    );
    expect(mockUpdatePlaythroughContext).not.toHaveBeenCalled();

    // Edit Local Story Hook textarea
    fireEvent.change(screen.getByLabelText("Setting and Scenario"), {
      target: { value: "Updated orbital twist" },
    });

    // Click Save Scenario -> single combined updatePlaythroughContext call with both fields
    fireEvent.click(screen.getByRole("button", { name: /Save Scenario/i }));

    await waitFor(() => {
      expect(mockUpdatePlaythroughContext).toHaveBeenCalledTimes(1);
      expect(mockUpdatePlaythroughContext).toHaveBeenCalledWith(pt.id, {
        scenarioId: "scen_orbit",
        scenarioDescription: "Updated orbital twist",
      });
      expect(onPlaythroughChange).toHaveBeenCalledWith(
        expect.objectContaining({
          scenarioId: "scen_orbit",
          scenarioDescription: "Updated orbital twist",
        }),
      );
    });
  });
});
