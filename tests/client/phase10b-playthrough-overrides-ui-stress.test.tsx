import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createInitialPlaythrough } from "../../src/engine/engine";
import type {
  Chapter,
  ChatMessage,
  MemoryEvent,
  Playthrough,
  PromptPreset,
  RegexScript,
  WorldStateEntry,
} from "../../src/schemas";

vi.mock("../../src/client/api/lorebooks", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../src/client/api/lorebooks")>();
  return {
    ...actual,
    listLorebooks: vi.fn(async () => []),
  };
});

vi.mock("../../src/client/api/providers", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../src/client/api/providers")>();
  return {
    ...actual,
    listProviderConnections: vi.fn(),
    listPresets: vi.fn(),
    getPromptConfig: vi.fn(),
    getPreset: vi.fn(),
    getGlobalRegexScripts: vi.fn(),
  };
});

vi.mock("../../src/client/api/playthroughs", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../src/client/api/playthroughs")>();
  return {
    ...actual,
    listPlaythroughTimelines: vi.fn(async () => ({ timelines: [] })),
    updatePlaythroughContext: vi.fn(),
    getContextUsage: vi.fn(),
  };
});

vi.mock("../../src/client/api/settings", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../src/client/api/settings")>();
  return {
    ...actual,
    getAppearanceSettings: vi.fn(),
    getViewPreferences: vi.fn(),
    getTagTaxonomy: vi.fn(),
  };
});

vi.mock("../../src/client/api/characters", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../src/client/api/characters")>();
  return {
    ...actual,
    listCharacters: vi.fn(async () => []),
  };
});

import { listCharacters } from "../../src/client/api/characters";
import { listLorebooks } from "../../src/client/api/lorebooks";
import {
  getContextUsage,
  listPlaythroughTimelines,
  updatePlaythroughContext,
  type TokenUsage,
} from "../../src/client/api/playthroughs";
import {
  getGlobalRegexScripts,
  getPreset,
  getPromptConfig,
  listPresets,
  listProviderConnections,
  type PresetSummary,
  type ProviderConnection,
  type ProviderRegistry,
} from "../../src/client/api/providers";
import {
  getAppearanceSettings,
  getTagTaxonomy,
  getViewPreferences,
  notifyPresetsUpdated,
} from "../../src/client/api/settings";
import { JournalStoryOverridesCard } from "../../src/client/components/views/PlayView/InfoPanel/JournalStoryOverridesCard";
import { PlayView } from "../../src/client/components/views/PlayView/PlayView";
import { didPromptContextChange } from "../../src/client/stores/playthroughLifecycleActions";
import {
  playthroughStore,
  resetPlaythroughStore,
} from "../../src/client/stores/playthroughStore";
import {
  preferencesStore,
  resetPreferencesStore,
} from "../../src/client/stores/preferencesStore";

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeDisplayRegexScript(
  id: string,
  findRegex: string,
  replaceString: string,
): RegexScript {
  return {
    id,
    scriptName: `Display Script ${id}`,
    findRegex,
    replaceString,
    trimStrings: [],
    placement: [2],
    disabled: false,
    markdownOnly: true,
    promptOnly: false,
    runOnEdit: false,
    substituteRegex: 0,
    minDepth: null,
    maxDepth: null,
  };
}

function makeConnection(
  id: string,
  kind: "text" | "image",
  label: string,
  model: string,
): ProviderConnection {
  return {
    id,
    kind,
    label,
    baseUrl: `http://127.0.0.1:8000/${id}/v1`,
    model,
    temperature: 0.7,
    maxTokens: 1200,
    contextWindow: 16384,
    hasApiKey: false,
    apiKeyMasked: null,
  };
}

function makeStandardRegistry(): ProviderRegistry {
  return {
    activeTextProviderId: "conn_global",
    activeImageProviderId: "",
    connections: [
      makeConnection("conn_global", "text", "Global GPT", "gpt-global"),
      makeConnection("conn_noir", "text", "Noir Writer", "noir-70b"),
      makeConnection("conn_img", "image", "Image SDXL", "sdxl"),
    ],
    warnings: [],
  };
}

function makeStandardPresets(): PresetSummary[] {
  return [
    { id: "default", name: "Default", readonly: true, moduleCount: 3 },
    { id: "preset_noir", name: "Noir Story", readonly: false, moduleCount: 4 },
  ];
}

function makeUsage(estimated: number, contextWindow = 16384): TokenUsage {
  return {
    estimated,
    contextWindow,
    breakdown: {
      modules: 100,
      outputFormat: 50,
      lorebook: 0,
      storySoFar: 0,
      stateSummary: 100,
      chatHistory: Math.max(0, estimated - 300),
      memoryEvents: 0,
      lorebookDepth: 0,
      userInput: 50,
    },
  };
}

function resetDefaultApiMocks(): void {
  vi.mocked(listLorebooks).mockReset().mockResolvedValue([]);
  vi.mocked(listCharacters).mockReset().mockResolvedValue([]);
  vi.mocked(listPlaythroughTimelines)
    .mockReset()
    .mockResolvedValue({ timelines: [] });
  vi.mocked(updatePlaythroughContext).mockReset();
  vi.mocked(getContextUsage)
    .mockReset()
    .mockResolvedValue(makeUsage(500, 16384));

  vi.mocked(listProviderConnections)
    .mockReset()
    .mockResolvedValue(makeStandardRegistry());
  vi.mocked(listPresets)
    .mockReset()
    .mockResolvedValue(makeStandardPresets());
  vi.mocked(getPromptConfig)
    .mockReset()
    .mockResolvedValue({
      activePresetId: "default",
      promptConfig: {
        modules: { turn: [] },
        regexScripts: [
          makeDisplayRegexScript("rx_global_hud", "\\[HUD\\]", "GLOBAL_HUD"),
        ],
      },
    });
  vi.mocked(getPreset)
    .mockReset()
    .mockImplementation(async (id: string): Promise<PromptPreset> => {
      if (id === "preset_noir") {
        return {
          id: "preset_noir",
          name: "Noir Story",
          readonly: false,
          modules: { turn: [] },
          regexScripts: [
            makeDisplayRegexScript("rx_noir_hud", "\\[HUD\\]", "NOIR_HUD"),
          ],
        };
      }
      throw new Error(`Preset not found: ${id}`);
    });

  vi.mocked(getAppearanceSettings).mockReset().mockResolvedValue({
    avatarShape: "rounded",
    coverAspect: "portrait",
    workspaceWidthPercent: 100,
    themeMode: "dark",
    themePreset: "default-dark",
    customThemeColors: {},
    adaptDisplayHtmlLightMode: true,
    paneSwipeEnabled: true,
  });
  vi.mocked(getViewPreferences).mockReset().mockResolvedValue({});
  vi.mocked(getGlobalRegexScripts).mockReset().mockResolvedValue({ scripts: [] });
  vi.mocked(getTagTaxonomy)
    .mockReset()
    .mockResolvedValue({
      tagTaxonomy: { customCategories: [], tagOverrides: {} },
    });
}

function renderPlayViewFor(pt: Playthrough) {
  playthroughStore.getState().resetTurnState(pt);
  return render(
    <PlayView
      onGoHome={vi.fn()}
      onOpenSetup={vi.fn()}
      onSwitchPlaythrough={vi.fn(async () => {})}
      onPlaythroughNavigated={vi.fn()}
      openCharacterManager={vi.fn()}
      handleStartNewWithSameScenario={vi.fn()}
      isMobile={false}
      mobileTab="chat"
      setMobileTab={vi.fn()}
      saveLoadOpen={false}
      setSaveLoadOpen={vi.fn()}
    />,
  );
}

const originalScrollIntoView = Element.prototype.scrollIntoView;
const originalScrollTo = Element.prototype.scrollTo;
const originalRequestAnimationFrame = window.requestAnimationFrame;

beforeEach(() => {
  resetPlaythroughStore();
  resetPreferencesStore();
  vi.clearAllMocks();
  resetDefaultApiMocks();

  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.scrollTo =
    vi.fn() as unknown as typeof Element.prototype.scrollTo;
  window.requestAnimationFrame = vi.fn((cb: FrameRequestCallback) => {
    cb(0);
    return 1;
  }) as unknown as typeof window.requestAnimationFrame;
});

afterEach(() => {
  cleanup();
  resetPlaythroughStore();
  resetPreferencesStore();
  Element.prototype.scrollIntoView = originalScrollIntoView;
  Element.prototype.scrollTo = originalScrollTo;
  window.requestAnimationFrame = originalRequestAnimationFrame;
});

describe("Phase 10B Stress — Client UI Integration, Boundary & Async Race", () => {
  it("PlayView_FullJournalTabIntegration_MergesGlobalAndPinnedRegex_LiveSyncsRevisions_IsolatesErrors_AndRefreshesContextMeter", async () => {
    // 1. Setup global regex, Working Config regex, and pinned preset regex
    vi.mocked(getGlobalRegexScripts).mockResolvedValue({
      scripts: [
        makeDisplayRegexScript("rx_global", "\\[GLOBAL\\]", "GLOBAL_BADGE"),
      ],
    });
    vi.mocked(getPromptConfig).mockResolvedValue({
      activePresetId: "default",
      promptConfig: {
        modules: { turn: [] },
        regexScripts: [
          makeDisplayRegexScript("rx_working", "\\[HUD\\]", "WORKING_HUD_LEAK"),
        ],
      },
    });
    vi.mocked(getPreset).mockImplementation(async (id: string) => {
      if (id === "preset_noir") {
        return {
          id: "preset_noir",
          name: "Noir Story",
          readonly: false,
          modules: { turn: [] },
          regexScripts: [
            makeDisplayRegexScript("rx_noir_v1", "\\[HUD\\]", "NOIR_HUD_V1"),
          ],
        };
      }
      throw new Error(`Preset not found: ${id}`);
    });

    const pt1: Playthrough = {
      ...createInitialPlaythrough("Noir Integration Story"),
      textProviderId: "conn_noir",
      presetId: "preset_noir",
      messages: [
        {
          id: "msg_pt1_a1",
          role: "assistant",
          content: "Status: [GLOBAL] [HUD]",
          createdAt: "2026-01-01T00:00:00.000Z",
          turn: 1,
        },
      ],
    };
    const pt2: Playthrough = {
      ...createInitialPlaythrough("Unpinned Integration Story"),
      textProviderId: null,
      presetId: null,
      messages: [
        {
          id: "msg_pt2_a1",
          role: "assistant",
          content: "Status: [GLOBAL] [HUD]",
          createdAt: "2026-01-02T00:00:00.000Z",
          turn: 1,
        },
      ],
    };

    // 2. Render PlayView and switch InfoPanel to Journal tab
    renderPlayViewFor(pt1);

    const journalTab = screen.getByRole("tab", { name: /Journal/i });
    fireEvent.click(journalTab);
    expect(journalTab).toHaveAttribute("aria-selected", "true");

    const setupSubTab = screen.getByRole("tab", { name: /^Setup$/i });
    fireEvent.click(setupSubTab);
    expect(setupSubTab).toHaveAttribute("aria-selected", "true");

    await waitFor(() => {
      expect(screen.getByText(/GLOBAL_BADGE/)).toBeInTheDocument();
      expect(screen.getByText(/NOIR_HUD_V1/)).toBeInTheDocument();
      expect(screen.getByText("Pinned")).toBeInTheDocument();
    });
    expect(screen.queryByText(/WORKING_HUD_LEAK/)).toBeNull();
    // PlayView (refreshImageProvider) + CharsTab + JournalTab = 3 shared fetches;
    // JournalStoryContextCard & JournalEventLogCard issue 0 duplicate fetches.
    expect(listProviderConnections).toHaveBeenCalledTimes(3);

    // 3. Edit global Working Config -> must NOT leak into pinned story
    vi.mocked(getPromptConfig).mockClear();
    vi.mocked(getPreset).mockClear();
    vi.mocked(getPromptConfig).mockResolvedValue({
      activePresetId: "default",
      promptConfig: {
        modules: { turn: [] },
        regexScripts: [
          makeDisplayRegexScript("rx_working_v2", "\\[HUD\\]", "WORKING_HUD_V2"),
        ],
      },
    });

    act(() => {
      notifyPresetsUpdated();
    });

    await waitFor(() => {
      expect(getPreset).toHaveBeenCalledWith("preset_noir");
      expect(getPromptConfig).toHaveBeenCalledTimes(2);
    });
    expect(screen.getByText(/GLOBAL_BADGE/)).toBeInTheDocument();
    expect(screen.getByText(/NOIR_HUD_V1/)).toBeInTheDocument();
    expect(screen.queryByText(/WORKING_HUD_V2/)).toBeNull();

    // 4. Edit pinned preset itself -> live-syncs to NOIR_HUD_V2
    vi.mocked(getPreset).mockImplementation(async (id: string) => {
      if (id === "preset_noir") {
        return {
          id: "preset_noir",
          name: "Noir Story",
          readonly: false,
          modules: { turn: [] },
          regexScripts: [
            makeDisplayRegexScript("rx_noir_v2", "\\[HUD\\]", "NOIR_HUD_V2"),
          ],
        };
      }
      throw new Error(`Preset not found: ${id}`);
    });

    act(() => {
      notifyPresetsUpdated();
    });

    await waitFor(() => {
      expect(screen.getByText(/NOIR_HUD_V2/)).toBeInTheDocument();
    });
    expect(screen.getByText(/GLOBAL_BADGE/)).toBeInTheDocument();
    expect(screen.queryByText(/NOIR_HUD_V1/)).toBeNull();
    expect(screen.queryByText(/WORKING_HUD_V2/)).toBeNull();

    // 5. Omit pinned provider and bumpProvidersRevision -> live Journal transitions to Deleted Pin
    vi.mocked(listProviderConnections).mockClear();
    vi.mocked(listProviderConnections).mockResolvedValue({
      activeTextProviderId: "conn_global",
      activeImageProviderId: "",
      connections: [
        makeConnection("conn_global", "text", "Global GPT", "gpt-global"),
        makeConnection("conn_img", "image", "Image SDXL", "sdxl"),
      ],
      warnings: [],
    });

    act(() => {
      preferencesStore.getState().bumpProvidersRevision();
    });

    await waitFor(() => {
      expect(screen.getByTestId("journal-setup-warning-dot")).toBeInTheDocument();
      expect(screen.getByText("Deleted Pin")).toBeInTheDocument();
      expect(
        screen.getByText(/Pinned provider deleted — using global/i),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: /Reset text provider to global/i }),
      ).toBeInTheDocument();
    });
    expect(screen.queryByText("Pinned")).toBeNull();
    // Only PlayView + JournalTab re-fetch on providersRevision (JournalStoryContextCard issues 0).
    expect(listProviderConnections).toHaveBeenCalledTimes(2);

    // 6. Reject reset mutation -> shows error banner, keeps store pin, does NOT call getContextUsage
    vi.mocked(getContextUsage).mockClear();
    vi.mocked(updatePlaythroughContext).mockRejectedValueOnce(
      new Error("Connection missing"),
    );

    fireEvent.click(
      screen.getByRole("button", { name: /Reset text provider to global/i }),
    );

    await waitFor(() => {
      expect(screen.getByText("Connection missing")).toBeInTheDocument();
    });
    expect(playthroughStore.getState().playthrough?.textProviderId).toBe(
      "conn_noir",
    );
    expect(getContextUsage).not.toHaveBeenCalled();

    // 7. Switch to unpinned pt2 -> clears stale error & warning, renders WORKING_HUD_V2 + GLOBAL_BADGE
    act(() => {
      playthroughStore.getState().resetTurnState(pt2);
    });

    await waitFor(() => {
      expect(screen.getByText(/WORKING_HUD_V2/)).toBeInTheDocument();
      expect(screen.getByText(/GLOBAL_BADGE/)).toBeInTheDocument();
    });
    expect(screen.queryByText("Connection missing")).toBeNull();
    expect(
      screen.queryByText(/Pinned provider deleted — using global/i),
    ).toBeNull();
    expect(screen.queryByText("Deleted Pin")).toBeNull();
    expect(screen.queryByText("Pinned")).toBeNull();

    // 8. Switch back to pt1 and successfully reset text provider -> clears pin & refreshes context meter
    vi.mocked(getContextUsage).mockClear();
    act(() => {
      playthroughStore.getState().resetTurnState(pt1);
    });

    fireEvent.click(screen.getByRole("tab", { name: /Setup/i }));

    const resetBtn = await screen.findByRole("button", {
      name: /Reset text provider to global/i,
    });
    await waitFor(() => {
      expect(screen.getByText(/NOIR_HUD_V2/)).toBeInTheDocument();
      expect(getContextUsage).toHaveBeenCalledWith(pt1.id, true);
    });

    vi.mocked(updatePlaythroughContext).mockResolvedValueOnce({
      ...pt1,
      textProviderId: null,
    });
    vi.mocked(getContextUsage).mockClear();

    fireEvent.click(resetBtn);

    await waitFor(() => {
      expect(updatePlaythroughContext).toHaveBeenCalledWith(pt1.id, {
        textProviderId: null,
      });
      expect(playthroughStore.getState().playthrough?.textProviderId).toBeNull();
      expect(getContextUsage).toHaveBeenCalledWith(pt1.id, true);
    });
    expect(
      screen.queryByText(/Pinned provider deleted — using global/i),
    ).toBeNull();
    expect(screen.getByText("Pinned")).toBeInTheDocument();
  }, 15_000);

  it("JournalStoryContextCard_DegenerateRegistryImageKindPinFailedUpdateAndLargeRegistry_HandlesBoundariesSafely", async () => {
    // Case 1: Empty registry + whitespace pins
    vi.mocked(listProviderConnections).mockResolvedValue({
      activeTextProviderId: "",
      activeImageProviderId: "",
      connections: [],
      warnings: [],
    });

    const ptWhitespace: Playthrough = {
      ...createInitialPlaythrough("Whitespace Pin Story"),
      textProviderId: "   ",
      presetId: "\t ",
    };

    render(
      <JournalStoryOverridesCard
        playthrough={ptWhitespace}
        onPlaythroughChange={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(listProviderConnections).toHaveBeenCalledTimes(1);
      expect(listPresets).toHaveBeenCalledTimes(1);
      expect(getPromptConfig).toHaveBeenCalledTimes(1);
    });

    expect(
      screen.getByRole("combobox", { name: /Story Text Provider/i }),
    ).toHaveTextContent("Follow Global (None)");
    expect(screen.queryByText(/Pinned provider deleted/i)).toBeNull();
    expect(screen.queryByText(/Pinned preset deleted/i)).toBeNull();
    expect(screen.queryByText("Deleted Pin")).toBeNull();
    expect(screen.queryByText("Pinned")).toBeNull();

    // Case 2: Image-kind ID pinned as textProviderId + failed preset update
    cleanup();
    vi.clearAllMocks();
    resetDefaultApiMocks();

    const ptImagePin: Playthrough = {
      ...createInitialPlaythrough("Image Pin Story"),
      textProviderId: "conn_img",
      presetId: null,
    };
    const onPlaythroughChange = vi.fn();

    vi.mocked(updatePlaythroughContext).mockRejectedValueOnce(
      new Error("Unknown prompt preset"),
    );

    render(
      <JournalStoryOverridesCard
        playthrough={ptImagePin}
        onPlaythroughChange={onPlaythroughChange}
      />,
    );

    await waitFor(() => {
      expect(
        screen.getByText(/Pinned provider deleted — using global/i),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: /Reset text provider to global/i }),
      ).toBeInTheDocument();
    });

    const presetTrigger = screen.getByRole("combobox", {
      name: /Story Prompt Preset/i,
    });
    fireEvent.click(presetTrigger);
    fireEvent.click(await screen.findByRole("option", { name: "Noir Story" }));

    await waitFor(() => {
      expect(updatePlaythroughContext).toHaveBeenCalledWith(ptImagePin.id, {
        presetId: "preset_noir",
      });
      expect(screen.getByText("Unknown prompt preset")).toBeInTheDocument();
    });
    expect(onPlaythroughChange).not.toHaveBeenCalled();

    // Case 3: Large registry scale (30 text + 10 image connections, 30 presets)
    cleanup();
    vi.clearAllMocks();
    resetDefaultApiMocks();

    const largeConnections: ProviderConnection[] = [
      ...Array.from({ length: 30 }, (_, i) =>
        makeConnection(
          `conn_text_${i}`,
          "text",
          `Text Model ${i}`,
          `text-llm-${i}`,
        ),
      ),
      ...Array.from({ length: 10 }, (_, i) =>
        makeConnection(
          `conn_img_${i}`,
          "image",
          `Image Endpoint ${i}`,
          `sdxl-image-${i}`,
        ),
      ),
    ];
    const largePresets: PresetSummary[] = Array.from({ length: 30 }, (_, i) => ({
      id: i === 0 ? "default" : `preset_${i}`,
      name: i === 0 ? "Default" : `Preset ${i}`,
      readonly: i === 0,
      moduleCount: 3,
    }));

    vi.mocked(listProviderConnections).mockResolvedValue({
      activeTextProviderId: "conn_text_0",
      activeImageProviderId: "conn_img_0",
      connections: largeConnections,
      warnings: [],
    });
    vi.mocked(listPresets).mockResolvedValue(largePresets);

    const ptLarge: Playthrough = {
      ...createInitialPlaythrough("Large Registry Story"),
      textProviderId: null,
      presetId: null,
    };

    render(
      <JournalStoryOverridesCard
        playthrough={ptLarge}
        onPlaythroughChange={vi.fn()}
      />,
    );

    const largeProviderTrigger = screen.getByRole("combobox", {
      name: /Story Text Provider/i,
    });
    await waitFor(() => {
      expect(largeProviderTrigger).toHaveTextContent(
        "Follow Global (Text Model 0)",
      );
    });

    fireEvent.click(largeProviderTrigger);
    await screen.findByRole("option", { name: /Text Model 29/i });

    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(31);
    expect(options[0]).toHaveTextContent("Follow Global (Text Model 0)");
    expect(
      options.filter((opt) => /Image Endpoint/i.test(opt.textContent ?? "")),
    ).toHaveLength(0);
    expect(screen.queryByRole("option", { name: /Image Endpoint/i })).toBeNull();
  });

  it("PlayView_EmptyPinnedRegexWhitespacePinAndOutOfOrderGetPresetFence_PreventsLeakAndStaleOverwrite", async () => {
    // 1. Global script + Working Config script
    vi.mocked(getGlobalRegexScripts).mockResolvedValue({
      scripts: [makeDisplayRegexScript("rx_sys", "\\[SYS\\]", "SYS_OK")],
    });
    vi.mocked(getPromptConfig).mockResolvedValue({
      activePresetId: "default",
      promptConfig: {
        modules: { turn: [] },
        regexScripts: [
          makeDisplayRegexScript("rx_working", "\\[HUD\\]", "WORKING_HUD_LEAK"),
        ],
      },
    });
    vi.mocked(getPreset).mockImplementation(async (id: string) => {
      if (id === "preset_clean") {
        return {
          id: "preset_clean",
          name: "Clean",
          readonly: false,
          modules: { turn: [] },
          regexScripts: [],
        };
      }
      throw new Error(`Preset not found: ${id}`);
    });

    const pt: Playthrough = {
      ...createInitialPlaythrough("Empty Pin & Fence Story"),
      presetId: "preset_clean",
      messages: [
        {
          id: "msg_fence_a1",
          role: "assistant",
          content: "Sys:[SYS] Hud:[HUD]",
          createdAt: "2026-01-01T00:00:00.000Z",
          turn: 1,
        },
      ],
    };

    // 2. Empty pinned regexScripts: [] applies global script and suppresses Working Config
    renderPlayViewFor(pt);

    await waitFor(() => {
      expect(getPreset).toHaveBeenCalledWith("preset_clean");
      expect(screen.getByText("Sys:SYS_OK Hud:[HUD]")).toBeInTheDocument();
    });
    expect(screen.queryByText(/WORKING_HUD_LEAK/)).toBeNull();

    // 3. Whitespace-only pin treats presetId as unpinned without calling getPreset
    vi.mocked(getPreset).mockClear();
    act(() => {
      playthroughStore.getState().setPlaythrough({
        ...pt,
        presetId: "   ",
      });
    });

    await waitFor(() => {
      expect(
        screen.getByText("Sys:SYS_OK Hud:WORKING_HUD_LEAK"),
      ).toBeInTheDocument();
    });
    expect(getPreset).not.toHaveBeenCalled();

    // 4. Out-of-order async getPreset resolution fence (cancelled === true)
    const slowPreset = createDeferred<PromptPreset>();
    const fastPreset = createDeferred<PromptPreset>();

    vi.mocked(getPreset).mockImplementation((id: string) => {
      if (id === "preset_slow") return slowPreset.promise;
      if (id === "preset_fast") return fastPreset.promise;
      return Promise.reject(new Error(`Unexpected preset: ${id}`));
    });

    act(() => {
      playthroughStore.getState().setPlaythrough({
        ...pt,
        presetId: "preset_slow",
      });
    });
    act(() => {
      playthroughStore.getState().setPlaythrough({
        ...pt,
        presetId: "preset_fast",
      });
    });

    await waitFor(() => {
      expect(getPreset).toHaveBeenCalledWith("preset_slow");
      expect(getPreset).toHaveBeenCalledWith("preset_fast");
    });

    await act(async () => {
      fastPreset.resolve({
        id: "preset_fast",
        name: "Fast Preset",
        readonly: false,
        modules: { turn: [] },
        regexScripts: [
          makeDisplayRegexScript("rx_fast", "\\[HUD\\]", "FAST_HUD"),
        ],
      });
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(screen.getByText("Sys:SYS_OK Hud:FAST_HUD")).toBeInTheDocument();
    });

    await act(async () => {
      slowPreset.resolve({
        id: "preset_slow",
        name: "Slow Preset",
        readonly: false,
        modules: { turn: [] },
        regexScripts: [
          makeDisplayRegexScript("rx_slow", "\\[HUD\\]", "STALE_SLOW_HUD"),
        ],
      });
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.getByText("Sys:SYS_OK Hud:FAST_HUD")).toBeInTheDocument();
    expect(screen.queryByText(/STALE_SLOW_HUD/)).toBeNull();
  });

  it("playthroughStore_HeavyPlaythroughContextEquivalenceAndOutOfOrderContextUsageSeq_ConvergesDeterministically", async () => {
    // 1. Build heavy Playthrough: 300 memoryEvents (64-float embeddings), 300 messages (images),
    // 50 worldState entries, 20 chapters
    const base = createInitialPlaythrough("Heavy Equivalence Stress");
    const embedding64 = Array.from(
      { length: 64 },
      (_, k) => (k + 1) * 0.015625,
    );

    const memoryEvents: MemoryEvent[] = Array.from({ length: 300 }, (_, i) => ({
      id: `mem_${i}`,
      playthroughId: base.id,
      branchId: base.branchId,
      turn: i + 1,
      type: "event",
      summary: `Memory event summary #${i}`,
      importance: (i % 5) + 1,
      tags: [`tag_${i % 7}`],
      chapterId: `chap_${i % 20}`,
      embedding: [...embedding64],
      embeddingModel: "text-embedding-3-small",
      createdAt: "2026-01-01T00:00:00.000Z",
    }));

    const messages: ChatMessage[] = Array.from({ length: 300 }, (_, i) => ({
      id: `msg_${i}`,
      role: i % 2 === 0 ? "user" : "assistant",
      content: `Turn message content #${i}`,
      createdAt: "2026-01-01T00:00:00.000Z",
      turn: Math.floor(i / 2) + 1,
      images: [
        {
          file: `img_${i}.png`,
          prompt: `Prompt for image #${i}`,
          providerId: "conn_img",
          model: "sdxl",
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    }));

    const worldState: WorldStateEntry[] = Array.from({ length: 50 }, (_, i) => ({
      id: `ws_${i}`,
      name: `World Entry ${i}`,
      description: `State description ${i}`,
    }));

    const chapters: Chapter[] = Array.from({ length: 20 }, (_, i) => ({
      id: `chap_${i}`,
      name: `Chapter ${i + 1}`,
      shortDescription: `Short ${i + 1}`,
      fullSummary: `Full summary for chapter ${i + 1}`,
      turnRange: { start: i * 5 + 1, end: (i + 1) * 5 },
      messageIds: [`msg_${i * 2}`],
      memoryEventIds: [`mem_${i * 2}`],
      createdAt: "2026-01-01T00:00:00.000Z",
    }));

    const heavyPt: Playthrough = {
      ...base,
      textProviderId: undefined,
      presetId: undefined,
      memoryEvents,
      messages,
      worldState,
      chapters,
    };

    // 2. Seed playthroughStore and await initial resolved getContextUsage
    vi.mocked(getContextUsage).mockResolvedValueOnce(makeUsage(500, 16384));
    act(() => {
      playthroughStore.getState().resetTurnState(heavyPt);
    });

    await waitFor(() => {
      expect(getContextUsage).toHaveBeenCalledTimes(1);
      expect(playthroughStore.getState().tokenUsage?.estimated).toBe(500);
    });
    vi.mocked(getContextUsage).mockClear();

    // 3. Drive 10 non-prompt / unpinned-equivalent setPlaythrough updates
    const nonPromptUpdates: Array<(prev: Playthrough) => Playthrough> = [
      (prev) => ({ ...prev, textProviderId: null, presetId: null }),
      (prev) => ({ ...prev, textProviderId: undefined, presetId: undefined }),
      (prev) => ({
        ...prev,
        cover: { file: "cover_1.png", updatedAt: "2026-01-02T00:00:00.000Z" },
      }),
      (prev) => ({ ...prev, tags: ["noir", "mystery"] }),
      (prev) => ({
        ...prev,
        galleryImages: [
          {
            file: "gal_1.png",
            label: "Ref 1",
            createdAt: "2026-01-02T00:00:00.000Z",
          },
        ],
      }),
      (prev) => ({
        ...prev,
        textProviderId: null,
        tags: ["noir", "mystery", "rain"],
      }),
      (prev) => ({
        ...prev,
        presetId: null,
        cover: { file: "cover_2.png", updatedAt: "2026-01-03T00:00:00.000Z" },
      }),
      (prev) => ({
        ...prev,
        memoryEvents: prev.memoryEvents.map((ev, idx) =>
          idx === 0
            ? {
                ...ev,
                embedding: ev.embedding?.map((v) => v + 0.5),
                embeddingModel: "other-embed-model",
              }
            : ev,
        ),
      }),
      (prev) => ({
        ...prev,
        messages: prev.messages.map((msg, idx) =>
          idx === 0
            ? {
                ...msg,
                images: [
                  {
                    file: "new_img.png",
                    prompt: "changed prompt",
                    providerId: "conn_img",
                    model: "sdxl",
                    createdAt: "2026-01-03T00:00:00.000Z",
                  },
                ],
              }
            : msg,
        ),
      }),
      (prev) => ({
        ...prev,
        textProviderId: undefined,
        presetId: undefined,
        galleryImages: [],
      }),
    ];

    expect(nonPromptUpdates).toHaveLength(10);
    for (const transform of nonPromptUpdates) {
      const prev = playthroughStore.getState().playthrough!;
      const next = transform(prev);
      expect(didPromptContextChange(prev, next)).toBe(false);
      act(() => {
        playthroughStore.getState().setPlaythrough(next);
      });
    }
    expect(getContextUsage).not.toHaveBeenCalled();

    // 4. Drive 20 rapid pin transitions with deferred out-of-order responses
    const deferredResponses: Array<{
      deferred: ReturnType<typeof createDeferred<TokenUsage>>;
      payload: TokenUsage;
    }> = [];

    vi.mocked(getContextUsage).mockImplementation(() => {
      const index = deferredResponses.length;
      const deferred = createDeferred<TokenUsage>();
      const payload = makeUsage(1000 + index, 8000 + index * 512);
      deferredResponses.push({ deferred, payload });
      return deferred.promise;
    });

    for (let i = 0; i < 20; i += 1) {
      act(() => {
        playthroughStore.getState().setPlaythrough((prev) => {
          if (!prev) return prev;
          return i % 2 === 0
            ? { ...prev, textProviderId: `conn_pin_${i}` }
            : { ...prev, presetId: `preset_pin_${i}` };
        });
      });
    }

    expect(getContextUsage).toHaveBeenCalledTimes(20);
    expect(deferredResponses).toHaveLength(20);

    // 5. Resolve all 20 promises in reverse order (call #20 first, call #1 last)
    for (let i = deferredResponses.length - 1; i >= 0; i -= 1) {
      const { deferred, payload } = deferredResponses[i];
      await act(async () => {
        deferred.resolve(payload);
        await Promise.resolve();
      });
    }

    expect(playthroughStore.getState().tokenUsage?.estimated).toBe(1019);
    expect(playthroughStore.getState().tokenUsage?.contextWindow).toBe(
      8000 + 19 * 512,
    );
  });
});
