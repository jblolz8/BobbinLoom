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
import type { Playthrough, PromptPreset, RegexScript } from "../../src/schemas";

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
    listProviderConnections: vi.fn(async () => ({
      activeTextProviderId: "conn_global",
      activeImageProviderId: "",
      connections: [
        {
          id: "conn_global",
          kind: "text" as const,
          label: "Global GPT",
          baseUrl: "http://127.0.0.1:8000/v1",
          model: "gpt-global",
          temperature: 0.7,
          maxTokens: 1200,
          contextWindow: 32768,
          hasApiKey: false,
          apiKeyMasked: null,
        },
        {
          id: "conn_noir",
          kind: "text" as const,
          label: "Noir Writer",
          baseUrl: "http://127.0.0.1:8001/v1",
          model: "noir-70b",
          temperature: 0.8,
          maxTokens: 1024,
          contextWindow: 16384,
          hasApiKey: false,
          apiKeyMasked: null,
        },
        {
          id: "conn_img",
          kind: "image" as const,
          label: "Image SDXL",
          baseUrl: "http://127.0.0.1:8002/v1",
          model: "sdxl",
          temperature: 0.7,
          maxTokens: 1200,
          contextWindow: 32768,
          hasApiKey: false,
          apiKeyMasked: null,
        },
      ],
      warnings: [],
    })),
    listPresets: vi.fn(async () => [
      { id: "default", name: "Default", readonly: true, moduleCount: 3 },
      { id: "preset_noir", name: "Noir Story", readonly: false, moduleCount: 4 },
    ]),
    getPromptConfig: vi.fn(async () => ({
      activePresetId: "default",
      promptConfig: {
        modules: { turn: [] },
        imageGeneration: {
          instruction: "",
          instructionMode: "scene" as const,
          positivePrefix: "",
          negativePrefix: "",
          promptCharacterLimit: 900,
          includeState: true,
          includeCast: true,
          historyMessages: 4,
          includePreviousAnswer: true,
        },
        regexScripts: [
          {
            id: "rx_global",
            scriptName: "Global Display Tag",
            findRegex: "\\[HUD\\]",
            replaceString: "GLOBAL_HUD_RENDERED",
            trimStrings: [],
            placement: [2],
            disabled: false,
            markdownOnly: true,
            promptOnly: false,
            runOnEdit: false,
            substituteRegex: 0,
            minDepth: null,
            maxDepth: null,
          } satisfies RegexScript,
        ],
      },
    })),
    getPreset: vi.fn(async (id: string): Promise<PromptPreset> => {
      if (id === "preset_noir") {
        return {
          id: "preset_noir",
          name: "Noir Story",
          readonly: false,
          modules: { turn: [] },
          imageGeneration: {
            instruction: "",
            instructionMode: "scene" as const,
            positivePrefix: "",
            negativePrefix: "",
            promptCharacterLimit: 420,
            includeState: true,
            includeCast: true,
            historyMessages: 4,
            includePreviousAnswer: true,
          },
          regexScripts: [
            {
              id: "rx_noir",
              scriptName: "Noir Display Tag",
              findRegex: "\\[HUD\\]",
              replaceString: "NOIR_HUD_RENDERED",
              trimStrings: [],
              placement: [2],
              disabled: false,
              markdownOnly: true,
              promptOnly: false,
              runOnEdit: false,
              substituteRegex: 0,
              minDepth: null,
              maxDepth: null,
            },
          ],
        };
      }
      throw new Error("Preset not found");
    }),
    getGlobalRegexScripts: vi.fn(async () => ({ scripts: [] })),
  };
});

vi.mock("../../src/client/api/playthroughs", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../src/client/api/playthroughs")>();
  return {
    ...actual,
    listPlaythroughTimelines: vi.fn(async () => ({ timelines: [] })),
    updatePlaythroughContext: vi.fn(),
    getContextUsage: vi.fn(async () => ({
      estimated: 500,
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
    })),
  };
});

vi.mock("../../src/client/api/settings", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../src/client/api/settings")>();
  return {
    ...actual,
    getAppearanceSettings: vi.fn(async () => ({
      avatarShape: "rounded" as const,
      coverAspect: "portrait" as const,
      workspaceWidthPercent: 100,
      themeMode: "dark" as const,
      themePreset: "default-dark",
      customThemeColors: {},
      adaptDisplayHtmlLightMode: true,
      paneSwipeEnabled: true,
    })),
    getViewPreferences: vi.fn(async () => ({})),
    getTagTaxonomy: vi.fn(async () => ({
      tagTaxonomy: { customCategories: [], tagOverrides: {} },
    })),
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

import {
  getContextUsage,
  resolveEffectivePlaythroughPromptConfig,
  updatePlaythroughContext,
} from "../../src/client/api/playthroughs";
import {
  getPreset,
  getPromptConfig,
  listPresets,
  listProviderConnections,
} from "../../src/client/api/providers";
import { notifyPresetsUpdated } from "../../src/client/api/settings";
import { CharacterPortraitModal } from "../../src/client/components/views/PlayView/InfoPanel/CharacterPortraitModal";
import { JournalStoryContextCard } from "../../src/client/components/views/PlayView/InfoPanel/JournalStoryContextCard";
import { PlayView } from "../../src/client/components/views/PlayView/PlayView";
import { didPromptContextChange } from "../../src/client/stores/playthroughLifecycleActions";
import {
  createPlaythroughStore,
  playthroughStore,
  resetPlaythroughStore,
} from "../../src/client/stores/playthroughStore";
import {
  preferencesStore,
  resetPreferencesStore,
} from "../../src/client/stores/preferencesStore";

const originalScrollIntoView = Element.prototype.scrollIntoView;
const originalScrollTo = Element.prototype.scrollTo;
const originalRequestAnimationFrame = window.requestAnimationFrame;

beforeEach(() => {
  resetPlaythroughStore();
  resetPreferencesStore();
  vi.clearAllMocks();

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

describe("Phase 10B UI — didPromptContextChange & ContextMeter sync", () => {
  it("detects textProviderId and presetId changes while ignoring undefined-vs-null unpinned equivalence", () => {
    const base = createInitialPlaythrough("Meter Story");
    expect(
      didPromptContextChange(base, {
        ...base,
        textProviderId: null,
        presetId: null,
      }),
    ).toBe(false);

    expect(
      didPromptContextChange(base, {
        ...base,
        textProviderId: "conn_noir",
      }),
    ).toBe(true);

    expect(
      didPromptContextChange(
        { ...base, presetId: "preset_noir" },
        { ...base, presetId: null },
      ),
    ).toBe(true);
  });

  it("refreshes ContextMeter after handleSend and runStreamingRetry when textProviderId/presetId changed mid-turn", async () => {
    const base = createInitialPlaythrough("Mid-Turn Override Story");
    base.textProviderId = "conn_global";
    base.messages.push(
      {
        id: "msg_u1",
        role: "user",
        content: "Knock",
        createdAt: "2026-01-01T00:00:00.000Z",
        turn: 1,
      },
      {
        id: "msg_a1",
        role: "assistant",
        content: "Answer",
        createdAt: "2026-01-01T00:00:01.000Z",
        turn: 1,
      },
    );

    const staleUsage = {
      estimated: 500,
      contextWindow: 65536,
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
    const refreshedUsage = { ...staleUsage, contextWindow: 16384 };

    const getContextUsageSpy = vi.fn(async () => refreshedUsage);
    const sendTurnSpy = vi.fn(async () => ({
      narrative: "Next scene",
      choices: [],
      state: { ...base, textProviderId: "conn_noir" },
      applied: [],
      rejected: [],
      warnings: [],
      tokenUsage: staleUsage,
    }));
    const retryTurnStreamSpy = vi.fn(async () => ({
      narrative: "Alt scene",
      choices: [],
      state: { ...base, textProviderId: "conn_noir", presetId: "preset_noir" },
      applied: [],
      rejected: [],
      warnings: [],
      tokenUsage: staleUsage,
    }));

    const store = createPlaythroughStore({
      getContextUsage: getContextUsageSpy,
      sendTurn: sendTurnSpy,
      retryTurnStream: retryTurnStreamSpy,
      saveDraft: vi.fn(async () => ({ ok: true, draftUpdatedAt: "" })),
    });

    store.getState().resetTurnState(base, [], { initialTokenUsage: staleUsage });
    getContextUsageSpy.mockClear();

    store.getState().setInput("Step inside");
    await store.getState().handleSend();

    await waitFor(() => {
      expect(getContextUsageSpy).toHaveBeenCalledWith(base.id, true);
      expect(store.getState().tokenUsage?.contextWindow).toBe(16384);
    });

    // Also verify runStreamingRetry triggers refreshContextUsage when presetId changed mid-retry
    getContextUsageSpy.mockClear();
    await store.getState().handleGenerateNextSwipe(base.messages[1]!);

    await waitFor(() => {
      expect(getContextUsageSpy).toHaveBeenCalledWith(base.id, true);
    });
  });
});

describe("Phase 10B UI — JournalStoryContextCard Story Model & Preset pickers", () => {
  it("renders Follow Global labels, lists only text connections + saved presets, saves selections, and live-syncs on providersRevision / presetsRevision", async () => {
    const pt = createInitialPlaythrough("Override Picker Story");
    const onPlaythroughChange = vi.fn();

    vi.mocked(updatePlaythroughContext).mockImplementation(
      async (_id, payload) => ({
        ...pt,
        ...(payload.textProviderId !== undefined
          ? { textProviderId: payload.textProviderId }
          : {}),
        ...(payload.presetId !== undefined
          ? { presetId: payload.presetId }
          : {}),
      }),
    );

    render(
      <JournalStoryContextCard
        playthrough={pt}
        onPlaythroughChange={onPlaythroughChange}
        onStartNewWithSameScenario={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(listProviderConnections).toHaveBeenCalledTimes(1);
      expect(listPresets).toHaveBeenCalledTimes(1);
      expect(getPromptConfig).toHaveBeenCalledTimes(1);
    });

    expect(screen.getByText(/Story Model & Preset/i)).toBeInTheDocument();

    const providerTrigger = screen.getByRole("combobox", {
      name: /Story Text Provider/i,
    });
    const presetTrigger = screen.getByRole("combobox", {
      name: /Story Prompt Preset/i,
    });

    await waitFor(() => {
      expect(providerTrigger).toHaveTextContent("Follow Global (Global GPT)");
      expect(presetTrigger).toHaveTextContent(
        "Follow Global (Working Config — Default)",
      );
    });

    // Open Text Provider dropdown -> includes text connections, excludes image connection
    fireEvent.click(providerTrigger);
    expect(
      await screen.findByRole("option", { name: /Noir Writer/i }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: /Image SDXL/i })).toBeNull();

    fireEvent.click(screen.getByRole("option", { name: /Noir Writer/i }));

    await waitFor(() => {
      expect(updatePlaythroughContext).toHaveBeenCalledWith(pt.id, {
        textProviderId: "conn_noir",
      });
      expect(onPlaythroughChange).toHaveBeenCalledWith(
        expect.objectContaining({ textProviderId: "conn_noir" }),
      );
    });

    // Open Prompt Preset dropdown and select Noir Story
    fireEvent.click(presetTrigger);
    fireEvent.click(await screen.findByRole("option", { name: "Noir Story" }));

    await waitFor(() => {
      expect(updatePlaythroughContext).toHaveBeenCalledWith(pt.id, {
        presetId: "preset_noir",
      });
      expect(onPlaythroughChange).toHaveBeenCalledWith(
        expect.objectContaining({ presetId: "preset_noir" }),
      );
    });

    // Live sync via notifyPresetsUpdated() and bumpProvidersRevision()
    vi.mocked(listPresets).mockResolvedValueOnce([
      { id: "default", name: "Default", readonly: true, moduleCount: 3 },
      { id: "preset_noir", name: "Noir Story", readonly: false, moduleCount: 4 },
      {
        id: "preset_cyber",
        name: "Cyberpunk %s %n 100%",
        readonly: false,
        moduleCount: 2,
      },
    ]);

    act(() => {
      notifyPresetsUpdated();
    });

    await waitFor(() => {
      expect(listPresets).toHaveBeenCalledTimes(2);
    });

    fireEvent.click(presetTrigger);
    expect(
      await screen.findByRole("option", { name: "Cyberpunk %s %n 100%" }),
    ).toBeInTheDocument();
  });

  it("shows deleted-pin warnings and 1-click Reset to Global buttons for deleted provider & preset", async () => {
    const pt: Playthrough = {
      ...createInitialPlaythrough("Deleted Pins Story"),
      textProviderId: "conn_deleted_99",
      presetId: "preset_deleted_99",
    };
    const onPlaythroughChange = vi.fn();

    vi.mocked(updatePlaythroughContext).mockImplementation(
      async (_id, payload) => ({
        ...pt,
        ...(payload.textProviderId !== undefined
          ? { textProviderId: payload.textProviderId }
          : {}),
        ...(payload.presetId !== undefined
          ? { presetId: payload.presetId }
          : {}),
      }),
    );

    render(
      <JournalStoryContextCard
        playthrough={pt}
        onPlaythroughChange={onPlaythroughChange}
        onStartNewWithSameScenario={vi.fn()}
      />,
    );

    expect(
      await screen.findByText(/Pinned provider deleted — using global/i),
    ).toBeInTheDocument();
    expect(
      await screen.findByText(/Pinned preset deleted — using global/i),
    ).toBeInTheDocument();

    const resetProviderBtn = screen.getByRole("button", {
      name: /Reset text provider to global/i,
    });
    fireEvent.click(resetProviderBtn);

    await waitFor(() => {
      expect(updatePlaythroughContext).toHaveBeenCalledWith(pt.id, {
        textProviderId: null,
      });
    });

    const resetPresetBtn = screen.getByRole("button", {
      name: /Reset prompt preset to global/i,
    });
    fireEvent.click(resetPresetBtn);

    await waitFor(() => {
      expect(updatePlaythroughContext).toHaveBeenCalledWith(pt.id, {
        presetId: null,
      });
    });
  });

  it("does NOT show Deleted Pin warnings or Reset to Global buttons on transient provider/preset fetch failures", async () => {
    const pt: Playthrough = {
      ...createInitialPlaythrough("Transient Failure Story"),
      textProviderId: "conn_noir",
      presetId: "preset_noir",
    };

    vi.mocked(listProviderConnections).mockRejectedValueOnce(
      new Error("HTTP 500"),
    );
    vi.mocked(listPresets).mockRejectedValueOnce(new Error("Network error"));

    render(
      <JournalStoryContextCard
        playthrough={pt}
        onPlaythroughChange={vi.fn()}
        onStartNewWithSameScenario={vi.fn()}
      />,
    );

    expect(
      await screen.findByText(/Could not load saved providers or presets/i),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/Pinned provider deleted — using global/i),
    ).toBeNull();
    expect(
      screen.queryByText(/Pinned preset deleted — using global/i),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: /Reset text provider to global/i }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: /Reset prompt preset to global/i }),
    ).toBeNull();
  });
});

describe("Phase 10B UI — PlayView Display-Only Regex Sync & presetsRevision ContextMeter refresh", () => {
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

  it("uses pinned preset display regexScripts in PlayView, falls back to global Working Config when unpinned or deleted, and refreshes ContextMeter on presetsRevision", async () => {
    const pt: Playthrough = {
      ...createInitialPlaythrough("Display Regex Story"),
      presetId: "preset_noir",
      messages: [
        {
          id: "msg_a1",
          role: "assistant",
          content: "Status: [HUD]",
          createdAt: "2026-01-01T00:00:00.000Z",
          turn: 1,
        },
      ],
    };

    renderPlayViewFor(pt);

    await waitFor(
      () => {
        expect(getPreset).toHaveBeenCalledWith("preset_noir");
        expect(screen.getByText(/NOIR_HUD_RENDERED/)).toBeInTheDocument();
      },
      { timeout: 5000 },
    );

    // Unpin -> switches immediately to global Working Prompt Config's display regex
    act(() => {
      playthroughStore.getState().setPlaythrough({
        ...pt,
        presetId: null,
      });
    });

    await waitFor(
      () => {
        expect(screen.getByText(/GLOBAL_HUD_RENDERED/)).toBeInTheDocument();
      },
      { timeout: 5000 },
    );

    // Pin to deleted preset -> falls back cleanly to global Working Prompt Config
    act(() => {
      playthroughStore.getState().setPlaythrough({
        ...pt,
        presetId: "preset_gone",
      });
    });

    await waitFor(
      () => {
        expect(getPreset).toHaveBeenCalledWith("preset_gone");
        expect(screen.getByText(/GLOBAL_HUD_RENDERED/)).toBeInTheDocument();
      },
      { timeout: 5000 },
    );

    // Bumping presetsRevision triggers ContextMeter refresh for active playthrough
    vi.mocked(getContextUsage).mockClear();
    act(() => {
      preferencesStore.getState().bumpPresetsRevision();
    });

    await waitFor(
      () => {
        expect(getContextUsage).toHaveBeenCalledWith(pt.id, true);
      },
      { timeout: 5000 },
    );

    // Switching to another playthrough after a prior revision bump must NOT fire a duplicate refreshContextUsage from PlayView
    vi.mocked(getContextUsage).mockClear();
    const ptOther = createInitialPlaythrough("Second Playthrough");
    act(() => {
      playthroughStore.getState().resetTurnState(ptOther, [], {
        initialTokenUsage: {
          estimated: 100,
          contextWindow: 32768,
          breakdown: {
            modules: 20,
            outputFormat: 10,
            lorebook: 0,
            storySoFar: 0,
            stateSummary: 20,
            chatHistory: 40,
            memoryEvents: 0,
            lorebookDepth: 0,
            userInput: 10,
          },
        },
      });
    });

    await waitFor(() => {
      expect(getPromptConfig).toHaveBeenCalled();
    });
    expect(getContextUsage).not.toHaveBeenCalled();
  }, 20_000);

  it("resolveEffectivePlaythroughPromptConfig & CharacterPortraitModal use pinned preset imageGeneration.promptCharacterLimit", async () => {
    const pinnedConfig =
      await resolveEffectivePlaythroughPromptConfig("preset_noir");
    expect(pinnedConfig?.imageGeneration?.promptCharacterLimit).toBe(420);

    const fallbackConfig =
      await resolveEffectivePlaythroughPromptConfig("preset_missing");
    expect(fallbackConfig?.imageGeneration?.promptCharacterLimit).toBe(900);

    const pt: Playthrough = {
      ...createInitialPlaythrough("Portrait Limit Story"),
      presetId: "preset_noir",
      characters: [
        {
          id: "char_1",
          templateId: "tpl_1",
          playthroughId: "pt_portrait",
          branchId: "br_1",
          name: "Mara",
          storyRole: "Detective",
          mood: "focused",
          towardPlayer: "neutral",
          memorySummary: "Case partner",
          conditions: [],
          flags: [],
          clothing: [],
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
      characterTemplates: [
        {
          id: "tpl_1",
          name: "Mara",
          version: 1,
          content: "[Identity]\nMara",
          summary: "Detective",
          startingClothing: [],
        },
      ],
    };

    vi.mocked(getPreset).mockClear();
    render(
      <CharacterPortraitModal
        character={pt.characters[0]!}
        localTemplate={pt.characterTemplates[0]}
        playthrough={pt}
        onPlaythroughChange={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(getPreset).toHaveBeenCalledWith("preset_noir");
    });
  });
});
