import { TooltipProvider } from "@radix-ui/react-tooltip";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ConnectionModelsResult,
  ProviderConnection,
  ProviderRegistry,
} from "../../src/client/api";
import { DEFAULT_PROVIDER_TEST_PROMPT } from "../../src/schemas/textProviderSources";
import {
  preferencesStore,
  resetPreferencesStore,
} from "../../src/client/stores/preferencesStore";

const apiMocks = vi.hoisted(() => ({
  listProviderConnections: vi.fn<() => Promise<ProviderRegistry>>(),
  createProviderConnection: vi.fn(),
  updateProviderConnection: vi.fn(),
  deleteProviderConnection: vi.fn(),
  duplicateProviderConnection: vi.fn(),
  setActiveProviderConnection: vi.fn(),
  setTaskProviderOverrides: vi.fn(),
  setEmbeddingTextProvider: vi.fn(),
  setProviderTestPrompt: vi.fn(),
  testProviderConnection: vi.fn(),
  testProviderResponse: vi.fn(),
  fetchProviderModels: vi.fn<() => Promise<ConnectionModelsResult>>(),
  fetchProviderImageStyles: vi.fn(),
  getProviderApiKey: vi.fn(),
  getViewPreferences: vi.fn(),
  updateViewPreferences: vi.fn(),
}));

vi.mock("../../src/client/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/client/api")>();
  return {
    ...actual,
    listProviderConnections: apiMocks.listProviderConnections,
    createProviderConnection: apiMocks.createProviderConnection,
    updateProviderConnection: apiMocks.updateProviderConnection,
    deleteProviderConnection: apiMocks.deleteProviderConnection,
    duplicateProviderConnection: apiMocks.duplicateProviderConnection,
    setActiveProviderConnection: apiMocks.setActiveProviderConnection,
    setTaskProviderOverrides: apiMocks.setTaskProviderOverrides,
    setEmbeddingTextProvider: apiMocks.setEmbeddingTextProvider,
    setProviderTestPrompt: apiMocks.setProviderTestPrompt,
    testProviderConnection: apiMocks.testProviderConnection,
    testProviderResponse: apiMocks.testProviderResponse,
    fetchProviderModels: apiMocks.fetchProviderModels,
    fetchProviderImageStyles: apiMocks.fetchProviderImageStyles,
    getProviderApiKey: apiMocks.getProviderApiKey,
    getViewPreferences: apiMocks.getViewPreferences,
    updateViewPreferences: apiMocks.updateViewPreferences,
  };
});

import { SettingsModal } from "../../src/client/components/modals/SettingsModal";
import { ProviderConnectionsPanel } from "../../src/client/components/settings/ProviderConnectionsPanel";
import { ProviderOverridesPanel } from "../../src/client/components/settings/ProviderOverridesPanel";

function makeTextConn(
  overrides: Partial<ProviderConnection> = {},
): ProviderConnection {
  return {
    id: "text_main",
    kind: "text",
    label: "Main Text",
    baseUrl: "https://openrouter.ai/api/v1",
    model: "anthropic/claude-3.7-sonnet",
    textSource: "openrouter",
    temperature: 0.8,
    maxTokens: 2048,
    contextWindow: 65536,
    hasApiKey: true,
    apiKeyMasked: "••••9999",
    ...overrides,
  };
}

function makeImageConn(
  overrides: Partial<ProviderConnection> = {},
): ProviderConnection {
  return {
    id: "img_openai",
    kind: "image",
    label: "OpenAI Art",
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-image-1",
    apiStyle: "openai",
    size: "1024x1024",
    safeMode: false,
    promptProviderId: null,
    temperature: 0.8,
    maxTokens: 1200,
    contextWindow: 32768,
    hasApiKey: true,
    apiKeyMasked: "••••1111",
    ...overrides,
  };
}

function makeRegistry(
  overrides: Partial<ProviderRegistry> = {},
): ProviderRegistry {
  return {
    activeTextProviderId: "text_main",
    activeImageProviderId: "img_openai",
    taskProviders: {},
    generationTextProviderId: null,
    chapterTextProviderId: null,
    characterTextProviderId: null,
    tagTextProviderId: null,
    embeddingTextProviderId: null,
    embeddingModel: null,
    testPrompt: null,
    connections: [makeTextConn(), makeImageConn()],
    warnings: [],
    ...overrides,
  };
}

function renderWithTooltip(ui: React.ReactElement) {
  return render(<TooltipProvider>{ui}</TooltipProvider>);
}

beforeEach(() => {
  resetPreferencesStore();
  preferencesStore.setState({ hydrated: true });
  vi.resetAllMocks();
  apiMocks.getViewPreferences.mockResolvedValue({});
  apiMocks.updateViewPreferences.mockResolvedValue({});
  apiMocks.fetchProviderModels.mockResolvedValue({
    ok: true,
    latencyMs: 42,
    models: ["anthropic/claude-3.7-sonnet", "openai/gpt-4o"],
    modelSpecs: {
      "anthropic/claude-3.7-sonnet": {
        contextLength: 200000,
        maxCompletionTokens: 16384,
      },
    },
  });
  apiMocks.fetchProviderImageStyles.mockResolvedValue({
    ok: true,
    styles: ["Anime", "Cinematic"],
  });
  apiMocks.getProviderApiKey.mockResolvedValue({ apiKey: "sk-live-secret-9999" });
  apiMocks.setProviderTestPrompt.mockImplementation(async (prompt: string | null) =>
    makeRegistry({ testPrompt: prompt }),
  );
  apiMocks.testProviderResponse.mockResolvedValue({
    ok: true,
    latencyMs: 120,
    reply: "Online!",
    model: "anthropic/claude-3.7-sonnet",
    usage: { promptTokens: 10, completionTokens: 4, totalTokens: 14 },
  });
});

afterEach(() => {
  cleanup();
  resetPreferencesStore();
});

describe("Direction A Edit Provider Form: Commit Footer Matrix & Post-Click Behavior", () => {
  it("shows single Save & Activate + Cancel on first connection of a kind (no plain Save) and returns to list", async () => {
    const emptyReg = makeRegistry({
      activeTextProviderId: "",
      connections: [],
    });
    const created = makeTextConn({ id: "first_conn", label: "First Conn" });
    apiMocks.listProviderConnections
      .mockResolvedValueOnce(emptyReg)
      .mockResolvedValueOnce(
        makeRegistry({
          activeTextProviderId: "first_conn",
          connections: [created],
        }),
      );
    apiMocks.createProviderConnection.mockResolvedValue(created);

    renderWithTooltip(<ProviderConnectionsPanel kind="text" active />);

    await screen.findByText(/No connections yet/i);
    fireEvent.click(screen.getByRole("button", { name: /New Connection/i }));

    expect(
      screen.getByRole("button", { name: /^Save & Activate$/i }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Save$/i })).toBeNull();
    expect(screen.getByRole("button", { name: /^Cancel$/i })).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/Connection Name/i), {
      target: { value: "First Conn" },
    });
    fireEvent.change(screen.getByLabelText(/Base URL/i), {
      target: { value: "https://openrouter.ai/api/v1" },
    });
    fireEvent.change(screen.getByRole("textbox", { name: /Model ID/i }), {
      target: { value: "anthropic/claude-3.7-sonnet" },
    });

    fireEvent.click(screen.getByRole("button", { name: /^Save & Activate$/i }));

    await waitFor(() => {
      expect(apiMocks.createProviderConnection).toHaveBeenCalledTimes(1);
    });
    // Returns to list view after creating
    await screen.findByText("First Conn");
    expect(screen.queryByRole("button", { name: /← List/i })).toBeNull();
  });

  it("shows Save & Activate + Save + Cancel on 2nd+ connection create, and does not activate if create fails", async () => {
    const reg = makeRegistry({
      activeTextProviderId: "text_main",
      connections: [makeTextConn()],
    });
    const created = makeTextConn({ id: "second_conn", label: "Second Conn" });
    apiMocks.listProviderConnections
      .mockResolvedValueOnce(reg)
      .mockResolvedValueOnce(
        makeRegistry({
          activeTextProviderId: "second_conn",
          connections: [makeTextConn(), created],
        }),
      );
    apiMocks.createProviderConnection
      .mockRejectedValueOnce(new Error("Create failed 409"))
      .mockResolvedValueOnce(created);
    apiMocks.setActiveProviderConnection.mockResolvedValue(
      makeRegistry({
        activeTextProviderId: "second_conn",
        connections: [makeTextConn(), created],
      }),
    );

    renderWithTooltip(<ProviderConnectionsPanel kind="text" active />);
    await screen.findByText("Main Text");

    fireEvent.click(screen.getByRole("button", { name: /New Connection/i }));

    expect(
      screen.getByRole("button", { name: /^Save & Activate$/i }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Save$/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Cancel$/i })).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/Connection Name/i), {
      target: { value: "Second Conn" },
    });
    fireEvent.change(screen.getByLabelText(/Base URL/i), {
      target: { value: "https://api.openai.com/v1" },
    });
    fireEvent.change(screen.getByRole("textbox", { name: /Model ID/i }), {
      target: { value: "gpt-4o" },
    });

    // First attempt fails -> must NOT call setActiveProviderConnection
    fireEvent.click(screen.getByRole("button", { name: /^Save & Activate$/i }));
    await screen.findByText("Create failed 409");
    expect(apiMocks.setActiveProviderConnection).not.toHaveBeenCalled();

    // Second attempt succeeds -> creates, activates, returns to list
    fireEvent.click(screen.getByRole("button", { name: /^Save & Activate$/i }));
    await waitFor(() => {
      expect(apiMocks.setActiveProviderConnection).toHaveBeenCalledWith(
        "second_conn",
      );
    });
    await screen.findByText("Second Conn");
  });

  it("handles edit mode Activate -> Save & Activate -> Save transitions and stays in editor", async () => {
    const activeConn = makeTextConn({ id: "text_main", label: "Main Text" });
    const inactiveConn = makeTextConn({
      id: "text_backup",
      label: "Backup Text",
    });
    const initialReg = makeRegistry({
      activeTextProviderId: "text_main",
      taskProviders: { chapter: "text_backup" },
      chapterTextProviderId: "text_backup",
      connections: [activeConn, inactiveConn],
    });
    apiMocks.listProviderConnections.mockResolvedValue(initialReg);
    apiMocks.setActiveProviderConnection.mockResolvedValue(
      makeRegistry({
        activeTextProviderId: "text_backup",
        taskProviders: { chapter: "text_backup" },
        chapterTextProviderId: "text_backup",
        connections: [activeConn, { ...inactiveConn, label: "Backup Renamed" }],
      }),
    );
    apiMocks.updateProviderConnection
      .mockRejectedValueOnce(new Error("Save rejected"))
      .mockResolvedValueOnce({ ...inactiveConn, label: "Backup Renamed" });

    renderWithTooltip(<ProviderConnectionsPanel kind="text" active />);
    await screen.findByText("Backup Text");

    // Open Edit on the INACTIVE connection
    const editButtons = screen.getAllByRole("button", {
      name: /Edit connection/i,
    });
    fireEvent.click(editButtons[1]);

    // Inactive & clean -> Activate enabled, Save disabled, Cancel last, override cue visible
    expect(screen.getByText("Inactive")).toBeInTheDocument();
    expect(
      screen.getByText(/Used by overrides — Save keeps Active slot unchanged/i),
    ).toBeInTheDocument();
    const activateBtn = screen.getByRole("button", { name: /^Activate$/i });
    const saveBtn = screen.getByRole("button", { name: /^Save$/i });
    expect(activateBtn).toBeEnabled();
    expect(saveBtn).toBeDisabled();

    // Dirtying switches Activate -> Save & Activate and enables Save
    fireEvent.change(screen.getByLabelText(/Connection Name/i), {
      target: { value: "Backup Renamed" },
    });
    expect(screen.getByText("Unsaved")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Activate$/i })).toBeNull();
    const saveAndActivateBtn = screen.getByRole("button", {
      name: /^Save & Activate$/i,
    });
    expect(saveAndActivateBtn).toBeEnabled();
    expect(screen.getByRole("button", { name: /^Save$/i })).toBeEnabled();

    // If Save fails during Save & Activate, Activate must NOT be called
    fireEvent.click(saveAndActivateBtn);
    await screen.findByText("Save rejected");
    expect(apiMocks.setActiveProviderConnection).not.toHaveBeenCalled();

    // Retry Save & Activate -> stays in editor, flips to Active, hides Activate, clears dirty
    fireEvent.click(
      screen.getByRole("button", { name: /^Save & Activate$/i }),
    );
    await waitFor(() => {
      expect(apiMocks.setActiveProviderConnection).toHaveBeenCalledWith(
        "text_backup",
      );
    });
    // Stayed in editor (Back button still visible)
    expect(screen.getByRole("button", { name: /List/i })).toBeInTheDocument();
    expect(screen.getByText("Active")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /^Save & Activate$/i }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: /^Activate$/i })).toBeNull();
    expect(screen.getByRole("button", { name: /^Save$/i })).toBeDisabled();
  });
});

describe("Strict Server Secret Vault & Key-Intent Sentinels", () => {
  it("never calls getProviderApiKey on openEdit, fetches only on Show, clears on Hide, and handles Clear/Undo without refetch", async () => {
    const conn = makeTextConn();
    apiMocks.listProviderConnections.mockResolvedValue(
      makeRegistry({ connections: [conn] }),
    );
    apiMocks.updateProviderConnection.mockResolvedValue({
      ...conn,
      hasApiKey: false,
      apiKeyMasked: null,
    });

    renderWithTooltip(<ProviderConnectionsPanel kind="text" active />);
    await screen.findByText("Main Text");

    fireEvent.click(screen.getByRole("button", { name: /Edit connection/i }));

    // Zero eager plaintext key fetch!
    expect(apiMocks.getProviderApiKey).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /^Save$/i })).toBeDisabled();

    // Clicking Show fetches on demand into ephemeral reveal state
    fireEvent.click(screen.getByRole("button", { name: /^Show$/i }));
    await waitFor(() => {
      expect(apiMocks.getProviderApiKey).toHaveBeenCalledTimes(1);
    });
    const keyInput = screen.getByLabelText(/API Key/i, {
      selector: "input",
    }) as HTMLInputElement;
    expect(keyInput.type).toBe("text");
    expect(keyInput.value).toBe("sk-live-secret-9999");
    // Merely revealing must NOT mark the form dirty
    expect(screen.getByRole("button", { name: /^Save$/i })).toBeDisabled();

    // Clicking Hide immediately wipes ephemeral plaintext
    fireEvent.click(screen.getByRole("button", { name: /^Hide$/i }));
    expect(keyInput.type).toBe("password");
    expect(keyInput.value).toBe("");

    // Clear stored key marks dirty; Undo restores unchanged with ZERO network call
    fireEvent.click(screen.getByRole("button", { name: /Clear stored key/i }));
    expect(screen.getByRole("button", { name: /^Save$/i })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: /^Undo$/i }));
    expect(apiMocks.getProviderApiKey).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: /^Save$/i })).toBeDisabled();

    // Re-clear and Save -> sends apiKey: null
    fireEvent.click(screen.getByRole("button", { name: /Clear stored key/i }));
    fireEvent.click(screen.getByRole("button", { name: /^Save$/i }));
    await waitFor(() => {
      expect(apiMocks.updateProviderConnection).toHaveBeenCalledWith(
        "text_main",
        expect.objectContaining({ apiKey: null }),
      );
    });
  });
});

describe("Single-Probe Test Connection & Inline Live Response Test", () => {
  it("runs a single probe on Test connection (zero duplicate testProviderConnection + loadModels) and provides Reset test prompt", async () => {
    const conn = makeTextConn();
    apiMocks.listProviderConnections.mockResolvedValue(
      makeRegistry({ testPrompt: "Custom ping", connections: [conn] }),
    );

    renderWithTooltip(<ProviderConnectionsPanel kind="text" active />);
    await screen.findByText("Main Text");

    fireEvent.click(screen.getByRole("button", { name: /Edit connection/i }));
    await waitFor(() => {
      expect(apiMocks.fetchProviderModels).toHaveBeenCalledTimes(1);
    });

    apiMocks.fetchProviderModels.mockClear();
    apiMocks.testProviderConnection.mockClear();

    fireEvent.click(screen.getByRole("button", { name: /Test connection/i }));
    await waitFor(() => {
      expect(apiMocks.fetchProviderModels).toHaveBeenCalledTimes(1);
    });
    expect(apiMocks.testProviderConnection).not.toHaveBeenCalled();

    // Live Response Test card & Reset test prompt
    expect(screen.getByText(/Live Response Test/i)).toBeInTheDocument();
    const resetPromptBtn = screen.getByRole("button", {
      name: /Reset test prompt/i,
    });
    expect(resetPromptBtn).toBeEnabled();
    fireEvent.click(resetPromptBtn);

    await waitFor(() => {
      expect(apiMocks.setProviderTestPrompt).toHaveBeenCalledWith(null);
    });

    // Run Test response -> does not send stripped `stop` field
    fireEvent.click(screen.getByRole("button", { name: /Test response/i }));
    await waitFor(() => {
      expect(apiMocks.testProviderResponse).toHaveBeenCalledTimes(1);
    });
    const respPayload = apiMocks.testProviderResponse.mock.calls[0]?.[0] as Record<
      string,
      unknown
    >;
    expect(respPayload.prompt).toBe(DEFAULT_PROVIDER_TEST_PROMPT);
    expect("stop" in respPayload).toBe(false);
    await screen.findByText("Online!");
  });
});

describe("IMAGE_DIALECTS Gating, Collapsed Accordions & Neutral Forge Couple", () => {
  it("hides Aspect Ratio, Variants, and Seed on openai image connections and collapses A1111 Forge Couple neutrally", async () => {
    const openaiImg = makeImageConn({
      id: "img_openai",
      label: "OpenAI Art",
      apiStyle: "openai",
    });
    const a1111Img = makeImageConn({
      id: "img_a1111",
      label: "Local Forge",
      apiStyle: "a1111",
      baseUrl: "http://127.0.0.1:7860",
      model: "sdxl.safetensors",
    });
    apiMocks.listProviderConnections.mockResolvedValue(
      makeRegistry({
        activeImageProviderId: "img_openai",
        connections: [makeTextConn(), openaiImg, a1111Img],
      }),
    );
    apiMocks.fetchProviderModels.mockResolvedValue({
      ok: true,
      latencyMs: 18,
      models: ["sdxl.safetensors"],
      modelSpecs: {},
      dialectOptions: { samplers: ["Euler a"], schedulers: ["Karras"] },
    });

    renderWithTooltip(<ProviderConnectionsPanel kind="image" active />);
    await screen.findByText("OpenAI Art");

    // Edit OpenAI image connection -> Aspect Ratio, Variants, Seed must NOT render
    const editButtons = screen.getAllByRole("button", {
      name: /Edit connection/i,
    });
    fireEvent.click(editButtons[0]);

    expect(screen.queryByLabelText(/Aspect Ratio/i)).toBeNull();
    expect(screen.queryByLabelText(/Image variants/i)).toBeNull();
    expect(screen.queryByLabelText(/^Seed$/i)).toBeNull();
    expect(screen.queryByLabelText(/Style preset/i)).toBeNull();

    // Return to list and open A1111 connection
    fireEvent.click(screen.getByRole("button", { name: /List/i }));
    const editButtons2 = await screen.findAllByRole("button", {
      name: /Edit connection/i,
    });
    fireEvent.click(editButtons2[1]);

    // Redundant "What this WebUI offers" 3-paragraph card must be deleted
    expect(screen.queryByText(/What this WebUI offers/i)).toBeNull();

    // Character Regions (Forge Couple) is collapsed with calm neutral chip, not expanded warn banner
    await waitFor(() => {
      expect(
        screen.getByText(/Forge Couple: Not detected/i),
      ).toBeInTheDocument();
    });
    expect(screen.queryByText(/Forge Couple is/i)).toBeNull();
  });
});

describe("Complete 8 Override Role Badges, Single-Owner Prompt Writer & Shared Registry Cache", () => {
  it("renders all 8 override role badges on list card and editor header", async () => {
    const omni = makeTextConn({ id: "omni", label: "Omni Model" });
    const painter = makeImageConn({
      id: "painter",
      label: "Venice Painter",
      promptProviderId: "omni",
    });
    apiMocks.listProviderConnections.mockResolvedValue(
      makeRegistry({
        activeTextProviderId: "omni",
        taskProviders: {
          generation: "omni",
          chapter: "omni",
          character: "omni",
          brainstorm: "omni",
          characterConvert: "omni",
          tag: "omni",
        },
        generationTextProviderId: "omni",
        chapterTextProviderId: "omni",
        characterTextProviderId: "omni",
        tagTextProviderId: "omni",
        embeddingTextProviderId: "omni",
        connections: [omni, painter],
      }),
    );

    renderWithTooltip(<ProviderConnectionsPanel kind="text" active />);
    await screen.findByText("Omni Model");

    const expectedBadges = [
      "New Story",
      "Close Chapter",
      "Character Creator",
      "AI Brainstorm",
      "Card Conversion",
      "AI Tagging",
      "Memory Embeddings",
      "Image Prompt Writer: Venice Painter",
    ];

    for (const label of expectedBadges) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }

    // Open Edit -> all 8 override badges appear in the editor header too
    fireEvent.click(screen.getByRole("button", { name: /Edit connection/i }));
    for (const label of expectedBadges) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
  });

  it("uses shared registry cache across Provider sub-tabs and jumps from Overrides Edit button to Image Providers editor", async () => {
    const textConn = makeTextConn();
    const imgConn = makeImageConn({
      id: "img_venice",
      label: "Venice Studio",
      apiStyle: "venice",
      promptProviderId: "text_main",
    });
    apiMocks.listProviderConnections.mockResolvedValue(
      makeRegistry({
        activeTextProviderId: "text_main",
        activeImageProviderId: "img_venice",
        connections: [textConn, imgConn],
      }),
    );

    renderWithTooltip(<SettingsModal open onClose={vi.fn()} />);

    // Initial load on Text Providers fetches registry ONCE
    await screen.findByText("Main Text");
    expect(apiMocks.listProviderConnections).toHaveBeenCalledTimes(1);

    const providerKindTabs = screen.getByRole("tablist", {
      name: "Provider kind",
    });

    // Switch to Image Providers -> reuses shared cache (still 1 fetch!)
    fireEvent.click(
      within(providerKindTabs).getByRole("tab", { name: "Image Providers" }),
    );
    await screen.findByText("Venice Studio");
    expect(apiMocks.listProviderConnections).toHaveBeenCalledTimes(1);

    // Switch to Provider Overrides -> reuses shared cache (still 1 fetch!)
    fireEvent.click(
      within(providerKindTabs).getByRole("tab", { name: "Provider Overrides" }),
    );
    await screen.findByText("Text Workflow Overrides");
    expect(apiMocks.listProviderConnections).toHaveBeenCalledTimes(1);

    // Prompt writer row is read-only (no combobox for Image Prompt Writer) + 1-click Edit jump
    expect(
      screen.queryByRole("combobox", { name: /Image Prompt Writer for Venice Studio/i }),
    ).toBeNull();
    const editJumpBtn = screen.getByRole("button", {
      name: /Edit Venice Studio/i,
    });
    fireEvent.click(editJumpBtn);

    // Switches to Image Providers sub-tab and opens Venice Studio in edit mode!
    await waitFor(() => {
      expect(
        within(providerKindTabs).getByRole("tab", { name: "Image Providers" }),
      ).toHaveAttribute("aria-selected", "true");
    });
    await screen.findByDisplayValue("Venice Studio");
  });

  it("renders empty and adversarial connection labels cleanly without crashing", async () => {
    const adversarialLabel = "%s %n 100% <script>alert(1)</script>";
    apiMocks.listProviderConnections.mockResolvedValue(
      makeRegistry({
        activeTextProviderId: "adv_1",
        connections: [makeTextConn({ id: "adv_1", label: adversarialLabel })],
      }),
    );

    renderWithTooltip(<ProviderOverridesPanel active />);
    await screen.findByText(/Text Workflow Overrides/i);

    cleanup();
    renderWithTooltip(<ProviderConnectionsPanel kind="text" active />);
    await screen.findByText(adversarialLabel);
    fireEvent.click(screen.getByRole("button", { name: /Edit connection/i }));
    expect(screen.getByDisplayValue(adversarialLabel)).toBeInTheDocument();
  });
});
