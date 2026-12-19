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
import type {
  ConnectionModelsResult,
  ConnectionStylesResult,
  ProviderConnection,
  ProviderRegistry,
} from "../../src/client/api";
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
  fetchProviderImageStyles: vi.fn<() => Promise<ConnectionStylesResult>>(),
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

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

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
    id: "venice_a",
    kind: "image",
    label: "Venice Alpha",
    baseUrl: "https://alpha.venice.test/api/v1",
    model: "flux-dev",
    apiStyle: "venice",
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
    activeImageProviderId: "venice_a",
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
    latencyMs: 25,
    models: ["anthropic/claude-3.7-sonnet"],
    modelSpecs: {},
  });
  apiMocks.fetchProviderImageStyles.mockResolvedValue({
    ok: true,
    styles: ["Anime", "Cinematic"],
  });
  apiMocks.getProviderApiKey.mockResolvedValue({ apiKey: "sk-vault-9999" });
  apiMocks.setProviderTestPrompt.mockImplementation(
    async (prompt: string | null) => makeRegistry({ testPrompt: prompt }),
  );
});

afterEach(() => {
  cleanup();
  resetPreferencesStore();
});

describe("Review Council Mechanical Hardening Regressions", () => {
  it("supersedes in-flight loadModels when Test connection is clicked without wedging Fetch models", async () => {
    const conn = makeTextConn();
    apiMocks.listProviderConnections.mockResolvedValue(
      makeRegistry({ connections: [conn] }),
    );

    const dInitial = createDeferred<ConnectionModelsResult>();
    const dTest = createDeferred<ConnectionModelsResult>();
    apiMocks.fetchProviderModels
      .mockReturnValueOnce(dInitial.promise)
      .mockReturnValueOnce(dTest.promise);

    renderWithTooltip(<ProviderConnectionsPanel kind="text" active />);
    await screen.findByText("Main Text");

    fireEvent.click(screen.getByRole("button", { name: /Edit connection/i }));
    await waitFor(() => {
      expect(apiMocks.fetchProviderModels).toHaveBeenCalledTimes(1);
    });

    const fetchBtn = screen.getByRole("button", { name: /Fetch models/i });
    expect(fetchBtn).toBeDisabled();

    // Click Test connection while initial loadModels is still pending
    fireEvent.click(screen.getByRole("button", { name: /Test connection/i }));
    await waitFor(() => {
      expect(apiMocks.fetchProviderModels).toHaveBeenCalledTimes(2);
    });
    // Fetch models stays disabled while testingConnection is active
    expect(
      screen.getByRole("button", { name: /Fetch models/i }),
    ).toBeDisabled();

    // Settle Test connection FIRST -> models & status update, Fetch models re-enables
    await act(async () => {
      dTest.resolve({
        ok: true,
        latencyMs: 31,
        models: ["fresh-test-model"],
        modelSpecs: {},
      });
      await dTest.promise;
    });

    await screen.findByText(/Connected \(31ms\)/i);
    expect(
      screen.getByRole("button", { name: /Fetch models/i }),
    ).toBeEnabled();

    // Settle stale initial loadModels SECOND -> must NOT overwrite fresh-test-model or re-wedge
    await act(async () => {
      dInitial.resolve({
        ok: true,
        latencyMs: 99,
        models: ["stale-initial-model"],
        modelSpecs: {},
      });
      await dInitial.promise;
    });

    expect(screen.queryByText("stale-initial-model")).toBeNull();
    expect(
      screen.getByRole("button", { name: /Fetch models/i }),
    ).toBeEnabled();
  });

  it("rebases state immediately on partial failure in Save & Activate (edit wipes secret & dirty; create leaves create mode without 409 trap)", async () => {
    // Part A: edit mode partial failure (update succeeds, activate fails)
    const activeConn = makeTextConn({ id: "text_main", label: "Main Text" });
    const inactiveConn = makeTextConn({
      id: "text_backup",
      label: "Backup Text",
    });
    const updatedBackup = {
      ...inactiveConn,
      label: "Backup Updated",
      apiKeyMasked: "••••new1",
    };

    apiMocks.listProviderConnections.mockResolvedValue(
      makeRegistry({
        activeTextProviderId: "text_main",
        connections: [activeConn, inactiveConn],
      }),
    );
    apiMocks.updateProviderConnection.mockResolvedValueOnce(updatedBackup);
    apiMocks.setActiveProviderConnection.mockRejectedValueOnce(
      new Error("Activate timeout"),
    );

    renderWithTooltip(<ProviderConnectionsPanel kind="text" active />);
    await screen.findByText("Backup Text");

    const editBtns = screen.getAllByRole("button", {
      name: /Edit connection/i,
    });
    fireEvent.click(editBtns[1]);

    // Edit label + replace API key + reveal it
    fireEvent.change(screen.getByLabelText(/Connection Name/i), {
      target: { value: "Backup Updated" },
    });
    const keyInput = screen.getByLabelText(/API Key/i, {
      selector: "input",
    }) as HTMLInputElement;
    fireEvent.change(keyInput, { target: { value: "sk-replaced-new1" } });
    fireEvent.click(screen.getByRole("button", { name: /^Show$/i }));
    expect(keyInput.type).toBe("text");
    expect(keyInput.value).toBe("sk-replaced-new1");

    fireEvent.click(
      screen.getByRole("button", { name: /^Save & Activate$/i }),
    );

    await screen.findByText(/Saved, but activation failed: Activate timeout/i);
    // Called with { notify: false } to avoid speculative intermediate GET
    expect(apiMocks.updateProviderConnection).toHaveBeenCalledWith(
      "text_backup",
      expect.objectContaining({
        label: "Backup Updated",
        apiKey: "sk-replaced-new1",
      }),
      { notify: false },
    );
    // Rebased cleanly: not dirty, Unsaved pill gone, revealed secret wiped!
    expect(screen.queryByText("Unsaved")).toBeNull();
    expect(screen.getByRole("button", { name: /^Save$/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /^Activate$/i })).toBeEnabled();
    expect(keyInput.type).toBe("password");
    expect(keyInput.value).toBe("");

    // Part B: create mode (2nd+ connection) partial failure (POST succeeds, activate fails)
    cleanup();
    apiMocks.listProviderConnections.mockResolvedValue(
      makeRegistry({
        activeTextProviderId: "text_main",
        connections: [activeConn],
      }),
    );
    const createdConn = makeTextConn({
      id: "second_conn",
      label: "Second Conn",
    });
    apiMocks.createProviderConnection.mockResolvedValueOnce(createdConn);
    apiMocks.setActiveProviderConnection.mockRejectedValueOnce(
      new Error("Activate failed"),
    );

    renderWithTooltip(<ProviderConnectionsPanel kind="text" active />);
    await screen.findByText("Main Text");
    fireEvent.click(screen.getByRole("button", { name: /New Connection/i }));

    fireEvent.change(screen.getByLabelText(/Connection Name/i), {
      target: { value: "Second Conn" },
    });
    fireEvent.change(
      screen.getByLabelText(/Base URL/i, { selector: "input" }),
      {
        target: { value: "https://api.openai.com/v1" },
      },
    );
    fireEvent.change(screen.getByRole("textbox", { name: /Model ID/i }), {
      target: { value: "gpt-4o" },
    });

    fireEvent.click(
      screen.getByRole("button", { name: /^Save & Activate$/i }),
    );

    await screen.findByText(/Created, but activation failed: Activate failed/i);
    expect(apiMocks.createProviderConnection).toHaveBeenCalledWith(
      expect.objectContaining({ label: "Second Conn" }),
      { notify: false },
    );
    // Editor transitioned out of create mode -> Activate button (not Save & Activate POST retry!)
    expect(screen.queryByText("New Connection")).toBeNull();
    expect(screen.getByRole("button", { name: /^Activate$/i })).toBeEnabled();
    expect(apiMocks.createProviderConnection).toHaveBeenCalledTimes(1);
  });

  it("isolates Venice styles across direct connection jumps and normalizes trailing-slash URLs to reuse saved id", async () => {
    const veniceA = makeImageConn({
      id: "venice_a",
      label: "Venice Alpha",
      baseUrl: "https://alpha-unique.venice.test/api/v1",
      stylePreset: "Anime",
    });
    const veniceB = makeImageConn({
      id: "venice_b",
      label: "Venice Beta",
      baseUrl: "https://beta-unique.venice.test/api/v1",
      stylePreset: "Oil Painting",
    });
    apiMocks.listProviderConnections.mockResolvedValue(
      makeRegistry({
        activeImageProviderId: "venice_a",
        connections: [makeTextConn(), veniceA, veniceB],
      }),
    );

    const dStylesA = createDeferred<ConnectionStylesResult>();
    const dStylesB = createDeferred<ConnectionStylesResult>();
    apiMocks.fetchProviderImageStyles
      .mockReturnValueOnce(dStylesA.promise)
      .mockReturnValueOnce(dStylesB.promise)
      .mockResolvedValue({ ok: true, styles: ["Oil Painting", "Watercolor"] });

    renderWithTooltip(<SettingsModal open onClose={vi.fn()} />);
    await screen.findByText("Main Text");

    const kindTabs = screen.getByRole("tablist", { name: "Provider kind" });
    fireEvent.click(
      within(kindTabs).getByRole("tab", { name: "Provider Overrides" }),
    );
    await screen.findByText("Image Prompt Writers");

    // Jump to Venice Alpha (starts dStylesA)
    fireEvent.click(screen.getByRole("button", { name: /Edit Venice Alpha/i }));
    await screen.findByDisplayValue("Venice Alpha");
    await waitFor(() => {
      expect(apiMocks.fetchProviderImageStyles).toHaveBeenCalledWith({
        id: "venice_a",
      });
    });

    // Jump directly to Venice Beta while dStylesA is still pending (via Overrides)
    fireEvent.click(
      within(kindTabs).getByRole("tab", { name: "Provider Overrides" }),
    );
    fireEvent.click(screen.getByRole("button", { name: /Edit Venice Beta/i }));
    await screen.findByDisplayValue("Venice Beta");
    await waitFor(() => {
      expect(apiMocks.fetchProviderImageStyles).toHaveBeenCalledWith({
        id: "venice_b",
      });
    });

    // Resolve stale dStylesA -> must NOT pollute Venice Beta with a false warning!
    await act(async () => {
      dStylesA.resolve({ ok: true, styles: ["Anime"] });
      await dStylesA.promise;
    });
    expect(
      screen.queryByText(/is not one of the styles this provider lists/i),
    ).toBeNull();

    // Resolve active dStylesB -> Venice Beta styles load cleanly
    await act(async () => {
      dStylesB.resolve({ ok: true, styles: ["Oil Painting", "Watercolor"] });
      await dStylesB.promise;
    });
    await screen.findByText("2 styles loaded.");

    // Edit Base URL by adding a trailing slash (same normalized host) -> Fetch styles still uses { id: "venice_b" }
    const baseUrlInput = screen.getByLabelText(/Base URL/i, {
      selector: "input",
    });
    fireEvent.change(baseUrlInput, {
      target: { value: "https://beta-unique.venice.test/api/v1/" },
    });
    apiMocks.fetchProviderImageStyles.mockClear();
    fireEvent.click(screen.getByRole("button", { name: /Fetch styles/i }));
    await waitFor(() => {
      expect(apiMocks.fetchProviderImageStyles).toHaveBeenCalledWith({
        id: "venice_b",
      });
    });
  });

  it("guards unsaved image drafts on Overrides Edit jump and stops Enter in Global test prompt from submitting the form", async () => {
    const textConn = makeTextConn();
    const imgA = makeImageConn({ id: "venice_a", label: "Venice Alpha" });
    const imgB = makeImageConn({
      id: "venice_b",
      label: "Venice Beta",
      baseUrl: "https://beta.venice.test/api/v1",
    });
    const fullReg = makeRegistry({
      activeTextProviderId: "text_main",
      activeImageProviderId: "venice_a",
      connections: [textConn, imgA, imgB],
    });
    apiMocks.listProviderConnections.mockResolvedValue(fullReg);
    apiMocks.setProviderTestPrompt.mockImplementation(
      async (prompt: string | null) => ({ ...fullReg, testPrompt: prompt }),
    );

    renderWithTooltip(<SettingsModal open onClose={vi.fn()} />);
    await screen.findByText("Main Text");

    // Part A: Enter inside Global test prompt must NOT submit the outer form
    fireEvent.click(screen.getByRole("button", { name: /Edit connection/i }));
    fireEvent.change(screen.getByLabelText(/Connection Name/i), {
      target: { value: "Dirty Text Name" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: /Custom test prompt/i }),
    );
    const promptInput = screen.getByLabelText("Global test prompt");
    fireEvent.change(promptInput, { target: { value: "Say hi briefly" } });
    fireEvent.keyDown(promptInput, { key: "Enter" });

    expect(apiMocks.updateProviderConnection).not.toHaveBeenCalled();
    expect(apiMocks.setProviderTestPrompt).toHaveBeenCalledWith(
      "Say hi briefly",
    );

    // Part B: Dirty image draft is guarded by ConfirmModal on Overrides Edit jump
    const kindTabs = screen.getByRole("tablist", { name: "Provider kind" });
    fireEvent.click(
      within(kindTabs).getByRole("tab", { name: "Image Providers" }),
    );
    await screen.findByText("Venice Alpha");

    const imagePanel = screen
      .getByText("Venice Alpha")
      .closest('[role="tabpanel"]') as HTMLElement;
    const imgEditBtns = within(imagePanel).getAllByRole("button", {
      name: /Edit connection/i,
    });
    fireEvent.click(imgEditBtns[0]);
    const imgNameInput = within(imagePanel).getByDisplayValue("Venice Alpha");
    fireEvent.change(imgNameInput, { target: { value: "Venice Unsaved" } });

    // Switch to Provider Overrides and click Edit on Venice Beta
    fireEvent.click(
      within(kindTabs).getByRole("tab", { name: "Provider Overrides" }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: /Edit Venice Beta/i }),
    );

    // ConfirmModal must guard the dirty draft!
    expect(screen.getByText("Discard unsaved changes?")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(
      within(imagePanel).getByDisplayValue("Venice Unsaved"),
    ).toBeInTheDocument();

    // Jump again and confirm discard -> opens Venice Beta
    fireEvent.click(
      within(kindTabs).getByRole("tab", { name: "Provider Overrides" }),
    );
    fireEvent.click(screen.getByRole("button", { name: /Edit Venice Beta/i }));
    fireEvent.click(screen.getByRole("button", { name: "Discard changes" }));
    await waitFor(() => {
      expect(
        within(imagePanel).getByDisplayValue("Venice Beta"),
      ).toBeInTheDocument();
    });
  });
});
