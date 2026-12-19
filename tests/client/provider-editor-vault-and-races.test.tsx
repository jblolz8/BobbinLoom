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
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ConnectionModelsResult,
  ConnectionTestResponseResult,
  fetchProviderModels as FetchProviderModelsFn,
  getProviderApiKey as GetProviderApiKeyFn,
  ProviderConnection,
  ProviderRegistry,
  setActiveProviderConnection as SetActiveProviderConnectionFn,
  testProviderResponse as TestProviderResponseFn,
  updateProviderConnection as UpdateProviderConnectionFn,
} from "../../src/client/api";
import { ProviderConnectionsPanel } from "../../src/client/components/settings/ProviderConnectionsPanel";
import type {
  ProviderSortBy,
  SortDirection,
} from "../../src/client/components/settings/providers/ProviderConnectionList";
import {
  preferencesStore,
  resetPreferencesStore,
} from "../../src/client/stores/preferencesStore";

const apiMocks = vi.hoisted(() => ({
  listProviderConnections: vi.fn<() => Promise<ProviderRegistry>>(),
  createProviderConnection: vi.fn(),
  updateProviderConnection: vi.fn<typeof UpdateProviderConnectionFn>(),
  deleteProviderConnection: vi.fn(),
  duplicateProviderConnection: vi.fn(),
  setActiveProviderConnection: vi.fn<typeof SetActiveProviderConnectionFn>(),
  setTaskProviderOverrides: vi.fn(),
  setEmbeddingTextProvider: vi.fn(),
  setProviderTestPrompt: vi.fn(),
  testProviderConnection: vi.fn(),
  testProviderResponse: vi.fn<typeof TestProviderResponseFn>(),
  fetchProviderModels: vi.fn<typeof FetchProviderModelsFn>(),
  fetchProviderImageStyles: vi.fn(),
  getProviderApiKey: vi.fn<typeof GetProviderApiKeyFn>(),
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

function renderWithTooltip(ui: ReactElement) {
  return render(<TooltipProvider>{ui}</TooltipProvider>);
}

function getCardByLabel(label: string): HTMLElement {
  const card = screen.getByText(label).closest(".base-card");
  if (!card) {
    throw new Error(`Expected card element for "${label}"`);
  }
  return card as HTMLElement;
}

function getRenderedCardLabels(): string[] {
  const editButtons = screen.getAllByRole("button", {
    name: /Edit connection/i,
  });
  return editButtons.map((btn) => {
    const card = btn.closest(".base-card");
    if (!card) {
      throw new Error("Expected Edit button inside .base-card");
    }
    const titleSpan =
      card.querySelector("span.font-semibold") ?? card.querySelector("span");
    return titleSpan?.textContent?.trim() ?? "";
  });
}

function createMulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffleWithRng<T>(items: readonly T[], nextRandom: () => number): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(nextRandom() * (i + 1));
    const tmp = copy[i];
    copy[i] = copy[j];
    copy[j] = tmp;
  }
  return copy;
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
  apiMocks.setProviderTestPrompt.mockImplementation(
    async (prompt: string | null) => makeRegistry({ testPrompt: prompt }),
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

describe("Probe Target Routing, Dialect Changes & Key-Intent Sentinels", () => {
  it("ProviderConnectionsPanel_ProbeTargetOnHostDialectAndKeyIntentChange_OmitsSavedIdAndForwardsSentinel", async () => {
    // Arrange
    const textConn = makeTextConn({
      id: "text_main",
      baseUrl: "https://openrouter.ai/api/v1",
      hasApiKey: true,
      apiKeyMasked: "••••9999",
    });
    apiMocks.listProviderConnections.mockResolvedValue(
      makeRegistry({
        activeTextProviderId: "text_main",
        connections: [textConn],
      }),
    );

    renderWithTooltip(<ProviderConnectionsPanel kind="text" active />);
    await screen.findByText("Main Text");

    fireEvent.click(screen.getByRole("button", { name: /Edit connection/i }));
    await waitFor(() => {
      expect(apiMocks.fetchProviderModels).toHaveBeenCalledTimes(1);
    });
    apiMocks.fetchProviderModels.mockClear();
    apiMocks.testProviderResponse.mockClear();

    // Act & Assert — Step 1: trailing-slash/missing-/v1 normalization resolves to same host -> id only
    fireEvent.change(screen.getByLabelText(/Base URL/i, { selector: "input" }), {
      target: { value: "https://openrouter.ai/api/" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Test connection/i }));
    await waitFor(() => {
      expect(apiMocks.fetchProviderModels).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /Test connection/i }),
      ).toBeEnabled();
    });
    const step1Arg = apiMocks.fetchProviderModels.mock.calls[0]?.[0];
    expect(step1Arg).toStrictEqual({ id: "text_main", apiStyle: undefined });
    expect(Boolean(step1Arg && "baseUrl" in step1Arg)).toBe(false);
    expect(Boolean(step1Arg && "apiKey" in step1Arg)).toBe(false);

    // Act & Assert — Step 2: changed host -> omit id on model probe, forward draft baseUrl
    apiMocks.fetchProviderModels.mockClear();
    fireEvent.change(screen.getByLabelText(/Base URL/i, { selector: "input" }), {
      target: { value: "https://different-host.example/v1" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Test connection/i }));
    await waitFor(() => {
      expect(apiMocks.fetchProviderModels).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /Test response/i }),
      ).toBeEnabled();
    });
    const step2Arg = apiMocks.fetchProviderModels.mock.calls[0]?.[0];
    expect(Boolean(step2Arg && "id" in step2Arg)).toBe(false);
    expect(step2Arg).toStrictEqual({
      baseUrl: "https://different-host.example/v1",
      apiKey: undefined,
      apiStyle: undefined,
    });

    fireEvent.click(screen.getByRole("button", { name: /Test response/i }));
    await waitFor(() => {
      expect(apiMocks.testProviderResponse).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /Test response/i }),
      ).toBeEnabled();
    });
    expect(apiMocks.testProviderResponse).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "text_main",
        baseUrl: "https://different-host.example/v1",
        apiKey: undefined,
      }),
    );

    // Act & Assert — Step 3: restored host + Clear stored key -> omit id, forward apiKey: null
    apiMocks.fetchProviderModels.mockClear();
    apiMocks.testProviderResponse.mockClear();
    fireEvent.change(screen.getByLabelText(/Base URL/i, { selector: "input" }), {
      target: { value: "https://openrouter.ai/api/v1" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Clear stored key/i }));
    fireEvent.click(screen.getByRole("button", { name: /Test connection/i }));
    await waitFor(() => {
      expect(apiMocks.fetchProviderModels).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /Test response/i }),
      ).toBeEnabled();
    });
    const step3Arg = apiMocks.fetchProviderModels.mock.calls[0]?.[0];
    expect(Boolean(step3Arg && "id" in step3Arg)).toBe(false);
    expect(step3Arg).toStrictEqual({
      baseUrl: "https://openrouter.ai/api/v1",
      apiKey: null,
      apiStyle: undefined,
    });

    fireEvent.click(screen.getByRole("button", { name: /Test response/i }));
    await waitFor(() => {
      expect(apiMocks.testProviderResponse).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /Test response/i }),
      ).toBeEnabled();
    });
    expect(apiMocks.testProviderResponse).toHaveBeenCalledWith(
      expect.objectContaining({ apiKey: null }),
    );

    // Act & Assert — Step 4: typed replacement key -> trimmed key forwarded, id omitted
    apiMocks.fetchProviderModels.mockClear();
    const keyInput = screen.getByLabelText(/API Key/i, {
      selector: "input",
    }) as HTMLInputElement;
    fireEvent.change(keyInput, { target: { value: "  sk-new-draft  " } });
    fireEvent.click(screen.getByRole("button", { name: /Test connection/i }));
    await waitFor(() => {
      expect(apiMocks.fetchProviderModels).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /Test connection/i }),
      ).toBeEnabled();
    });
    const step4Arg = apiMocks.fetchProviderModels.mock.calls[0]?.[0];
    expect(Boolean(step4Arg && "id" in step4Arg)).toBe(false);
    expect(step4Arg).toStrictEqual({
      baseUrl: "https://openrouter.ai/api/v1",
      apiKey: "sk-new-draft",
      apiStyle: undefined,
    });

    // Act & Assert — Image dialect switch from openai -> a1111 omits id & sends type: "image"
    cleanup();
    apiMocks.fetchProviderModels.mockClear();
    const imgConn = makeImageConn({
      id: "img_openai",
      label: "OpenAI Art",
      baseUrl: "https://api.openai.com/v1",
      apiStyle: "openai",
    });
    apiMocks.listProviderConnections.mockResolvedValue(
      makeRegistry({
        activeImageProviderId: "img_openai",
        connections: [textConn, imgConn],
      }),
    );

    renderWithTooltip(<ProviderConnectionsPanel kind="image" active />);
    await screen.findByText("OpenAI Art");
    fireEvent.click(screen.getByRole("button", { name: /Edit connection/i }));
    await waitFor(() => {
      expect(apiMocks.fetchProviderModels).toHaveBeenCalledTimes(1);
    });
    apiMocks.fetchProviderModels.mockClear();

    fireEvent.click(screen.getByRole("combobox", { name: /Image API style/i }));
    fireEvent.click(
      await screen.findByRole("option", {
        name: "Automatic1111 / Forge (local)",
      }),
    );
    fireEvent.change(screen.getByLabelText(/Base URL/i, { selector: "input" }), {
      target: { value: "http://127.0.0.1:7860" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Test connection/i }));
    await waitFor(() => {
      expect(apiMocks.fetchProviderModels).toHaveBeenCalledTimes(1);
    });

    const imgArg = apiMocks.fetchProviderModels.mock.calls[0]?.[0];
    expect(Boolean(imgArg && "id" in imgArg)).toBe(false);
    expect(imgArg).toStrictEqual({
      baseUrl: "http://127.0.0.1:7860",
      apiKey: undefined,
      apiStyle: "a1111",
      type: "image",
    });
  });
});

describe("In-Place Activation & Plain Save Vault Wipe", () => {
  it("ProviderConnectionsPanel_InPlaceActivateAndPlainSaveWithActiveShow_StaysInEditorAndPreservesVault", async () => {
    // Arrange
    const mainConn = makeTextConn({ id: "text_main", label: "Main Text" });
    const backupConn = makeTextConn({
      id: "text_backup",
      label: "Backup Text",
      hasApiKey: true,
      apiKeyMasked: "••••8888",
    });
    const renamedConn = { ...backupConn, label: "Backup Renamed" };

    const initialReg = makeRegistry({
      activeTextProviderId: "text_main",
      connections: [mainConn, backupConn],
    });
    const activatedReg = makeRegistry({
      activeTextProviderId: "text_backup",
      connections: [mainConn, backupConn],
    });
    const renamedReg = makeRegistry({
      activeTextProviderId: "text_backup",
      connections: [mainConn, renamedConn],
    });

    apiMocks.listProviderConnections
      .mockResolvedValueOnce(initialReg)
      .mockResolvedValueOnce(renamedReg);
    apiMocks.setActiveProviderConnection
      .mockRejectedValueOnce(new Error("Activate 500"))
      .mockResolvedValueOnce(activatedReg);
    apiMocks.getProviderApiKey.mockResolvedValue({ apiKey: "sk-backup-8888" });
    apiMocks.updateProviderConnection.mockResolvedValueOnce(renamedConn);

    renderWithTooltip(<ProviderConnectionsPanel kind="text" active />);
    await screen.findByText("Backup Text");

    fireEvent.click(
      within(getCardByLabel("Backup Text")).getByRole("button", {
        name: /Edit connection/i,
      }),
    );

    // Act & Assert — First Activate rejects -> error shown, editor stays open & Inactive
    fireEvent.click(screen.getByRole("button", { name: /^Activate$/i }));
    await screen.findByText("Activate 500");
    expect(screen.getByRole("button", { name: /← List/i })).toBeInTheDocument();
    expect(screen.getByText("Inactive")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Activate$/i })).toBeEnabled();
    expect(apiMocks.updateProviderConnection).not.toHaveBeenCalled();

    // Act & Assert — Second Activate succeeds -> flips Active in place, Save stays disabled
    fireEvent.click(screen.getByRole("button", { name: /^Activate$/i }));
    await screen.findByText("Activated.");
    expect(apiMocks.setActiveProviderConnection).toHaveBeenCalledWith(
      "text_backup",
    );
    expect(apiMocks.updateProviderConnection).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /← List/i })).toBeInTheDocument();
    expect(screen.getByText("Active")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Activate$/i })).toBeNull();
    expect(
      screen.queryByRole("button", { name: /^Save & Activate$/i }),
    ).toBeNull();
    expect(screen.getByRole("button", { name: /^Save$/i })).toBeDisabled();

    // Act & Assert — Show reveals stored vault secret ephemerally
    fireEvent.click(screen.getByRole("button", { name: /^Show$/i }));
    const keyInput = screen.getByLabelText(/API Key/i, {
      selector: "input",
    }) as HTMLInputElement;
    await waitFor(() => {
      expect(keyInput.type).toBe("text");
      expect(keyInput.value).toBe("sk-backup-8888");
    });
    expect(apiMocks.getProviderApiKey).toHaveBeenCalledWith("text_backup");

    // Act & Assert — Plain Save renames without touching apiKey and wipes active reveal
    fireEvent.change(screen.getByLabelText(/Connection Name/i), {
      target: { value: "Backup Renamed" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Save$/i }));

    await screen.findByText("Saved.");
    expect(apiMocks.updateProviderConnection).toHaveBeenCalledWith(
      "text_backup",
      expect.objectContaining({
        label: "Backup Renamed",
        apiKey: undefined,
      }),
    );
    expect(
      apiMocks.updateProviderConnection.mock.calls[0]?.[1]?.apiKey,
    ).toBeUndefined();
    expect(screen.getByRole("button", { name: /^Save$/i })).toBeDisabled();
    expect(keyInput.type).toBe("password");
    expect(keyInput.value).toBe("");
  });
});

describe("API Key Show Reveal Concurrency & Boundary Guards", () => {
  it("ApiKeyShowReveal_ConcurrentSwitchClearAndWhitespaceEdit_NeverLeaksStalePlaintext", async () => {
    // Arrange
    const connA = makeTextConn({
      id: "conn_a",
      label: "Conn A",
      hasApiKey: true,
      apiKeyMasked: "••••AAAA",
    });
    const connB = makeTextConn({
      id: "conn_b",
      label: "Conn B",
      hasApiKey: false,
      apiKeyMasked: null,
    });
    apiMocks.listProviderConnections.mockResolvedValue(
      makeRegistry({
        activeTextProviderId: "conn_a",
        connections: [connA, connB],
      }),
    );
    apiMocks.updateProviderConnection.mockResolvedValueOnce({
      ...connA,
      hasApiKey: false,
      apiKeyMasked: null,
    });

    renderWithTooltip(<ProviderConnectionsPanel kind="text" active />);
    await screen.findByText("Conn B");

    // Act & Assert — Stored-less conn_b: Show disabled, whitespace-only keeps Save disabled
    fireEvent.click(
      within(getCardByLabel("Conn B")).getByRole("button", {
        name: /Edit connection/i,
      }),
    );
    expect(screen.getByRole("button", { name: /^Show$/i })).toBeDisabled();
    expect(apiMocks.getProviderApiKey).not.toHaveBeenCalled();

    const keyInputB = screen.getByLabelText(/API Key/i, {
      selector: "input",
    }) as HTMLInputElement;
    fireEvent.change(keyInputB, { target: { value: "   " } });
    expect(screen.getByRole("button", { name: /^Save$/i })).toBeDisabled();

    // Act & Assert — Pending Show on conn_a cancelled when switching to conn_b
    fireEvent.click(screen.getByRole("button", { name: /← List/i }));
    fireEvent.click(
      within(getCardByLabel("Conn A")).getByRole("button", {
        name: /Edit connection/i,
      }),
    );

    const deferred1 = createDeferred<{ apiKey: string }>();
    apiMocks.getProviderApiKey.mockReturnValueOnce(deferred1.promise);
    fireEvent.click(screen.getByRole("button", { name: /^Show$/i }));
    expect(apiMocks.getProviderApiKey).toHaveBeenCalledWith("conn_a");

    fireEvent.click(screen.getByRole("button", { name: /← List/i }));
    fireEvent.click(
      within(getCardByLabel("Conn B")).getByRole("button", {
        name: /Edit connection/i,
      }),
    );

    await act(async () => {
      deferred1.resolve({ apiKey: "sk-secret-from-A" });
      await deferred1.promise;
    });

    const keyInputBAfter = screen.getByLabelText(/API Key/i, {
      selector: "input",
    }) as HTMLInputElement;
    expect(keyInputBAfter.type).toBe("password");
    expect(keyInputBAfter.value).toBe("");

    // Act & Assert — Pending Show on conn_a superseded by Clear stored key before resolve
    fireEvent.click(screen.getByRole("button", { name: /← List/i }));
    fireEvent.click(
      within(getCardByLabel("Conn A")).getByRole("button", {
        name: /Edit connection/i,
      }),
    );

    const deferred2 = createDeferred<{ apiKey: string }>();
    apiMocks.getProviderApiKey.mockReturnValueOnce(deferred2.promise);
    fireEvent.click(screen.getByRole("button", { name: /^Show$/i }));
    fireEvent.click(screen.getByRole("button", { name: /Clear stored key/i }));

    await act(async () => {
      deferred2.resolve({ apiKey: "sk-secret-from-A" });
      await deferred2.promise;
    });

    const keyInputA = screen.getByLabelText(/API Key/i, {
      selector: "input",
    }) as HTMLInputElement;
    expect(
      screen.getByText(/Key marked for removal on Save/i),
    ).toBeInTheDocument();
    expect(keyInputA.type).toBe("password");
    expect(keyInputA.value).toBe("");

    fireEvent.click(screen.getByRole("button", { name: /^Save$/i }));
    await waitFor(() => {
      expect(apiMocks.updateProviderConnection).toHaveBeenCalledWith(
        "conn_a",
        expect.objectContaining({ apiKey: null }),
      );
    });
  });

  it("BUG-189: ApiKeyField_ClearingTypedKeyBackToEmptyWhileShowActive_ResetsShowKeyToHidden", async () => {
    // Arrange
    const conn = makeTextConn({
      id: "text_main",
      label: "Main Text",
      hasApiKey: true,
      apiKeyMasked: "••••9999",
    });
    apiMocks.listProviderConnections.mockResolvedValue(
      makeRegistry({ activeTextProviderId: "text_main", connections: [conn] }),
    );
    apiMocks.getProviderApiKey.mockResolvedValueOnce({
      apiKey: "sk-live-secret-9999",
    });

    renderWithTooltip(<ProviderConnectionsPanel kind="text" active />);
    await screen.findByText("Main Text");
    fireEvent.click(screen.getByRole("button", { name: /Edit connection/i }));

    fireEvent.click(screen.getByRole("button", { name: /^Show$/i }));
    const keyInput = screen.getByLabelText(/API Key/i, {
      selector: "input",
    }) as HTMLInputElement;
    await waitFor(() => {
      expect(keyInput.type).toBe("text");
      expect(keyInput.value).toBe("sk-live-secret-9999");
    });

    // Act
    fireEvent.change(keyInput, { target: { value: "sk-temp" } });
    expect(keyInput.value).toBe("sk-temp");
    expect(screen.getByRole("button", { name: /^Save$/i })).toBeEnabled();

    fireEvent.change(keyInput, { target: { value: "" } });

    // Assert
    expect(keyInput.type).toBe("password");
    expect(keyInput.value).toBe("");
    expect(screen.getByRole("button", { name: /^Show$/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Hide$/i })).toBeNull();
    expect(screen.getByRole("button", { name: /^Save$/i })).toBeDisabled();
  });
});

describe("Concurrent Probe Isolation & Multi-Sort Order Independence", () => {
  it("BUG-186: ProviderConnectionsPanel_ConcurrentModelAndResponseProbesAcrossConnectionSwitches_NeverBleedAcrossEditors", async () => {
    // Arrange — Part A: Concurrent image model probes across connection switches
    const imgA1111 = makeImageConn({
      id: "img_a1111",
      label: "Local Forge",
      apiStyle: "a1111",
      baseUrl: "http://127.0.0.1:7860",
      model: "a1111-ckpt-stale",
    });
    const imgVenice = makeImageConn({
      id: "img_venice",
      label: "Venice Flux",
      apiStyle: "venice",
      baseUrl: "https://api.venice.ai/api/v1",
      model: "venice-flux-dev",
    });
    apiMocks.listProviderConnections.mockResolvedValue(
      makeRegistry({
        activeImageProviderId: "img_a1111",
        connections: [makeTextConn(), imgA1111, imgVenice],
      }),
    );

    const dA = createDeferred<ConnectionModelsResult>();
    const dB = createDeferred<ConnectionModelsResult>();
    apiMocks.fetchProviderModels
      .mockReturnValueOnce(dA.promise)
      .mockReturnValueOnce(dB.promise);

    renderWithTooltip(<ProviderConnectionsPanel kind="image" active />);
    await screen.findByText("Local Forge");

    // Act — Open img_a1111 (dA pending), switch immediately to img_venice
    fireEvent.click(
      within(getCardByLabel("Local Forge")).getByRole("button", {
        name: /Edit connection/i,
      }),
    );
    await waitFor(() => {
      expect(apiMocks.fetchProviderModels).toHaveBeenCalledTimes(1);
    });

    fireEvent.click(screen.getByRole("button", { name: /← List/i }));
    fireEvent.click(
      within(getCardByLabel("Venice Flux")).getByRole("button", {
        name: /Edit connection/i,
      }),
    );

    // Assert — img_venice must fire its own 2nd fetch (not dropped by stale fetchingModels)
    expect(apiMocks.fetchProviderModels).toHaveBeenCalledTimes(2);
    expect(apiMocks.fetchProviderModels).toHaveBeenNthCalledWith(2, {
      id: "img_venice",
      type: "image",
    });

    // Resolve stale dA first -> must NOT pollute img_venice
    await act(async () => {
      dA.resolve({
        ok: true,
        latencyMs: 12,
        models: ["a1111-ckpt-stale"],
        modelSpecs: {},
        dialectOptions: { samplers: ["Euler a"], forgeCouple: true },
      });
      await dA.promise;
    });

    expect(screen.queryByText("a1111-ckpt-stale")).toBeNull();
    expect(screen.queryByRole("combobox", { name: /Fetched models/i })).toBeNull();

    // Resolve active dB -> Venice models and specs render cleanly
    await act(async () => {
      dB.resolve({
        ok: true,
        latencyMs: 20,
        models: ["venice-flux-dev"],
        modelSpecs: {
          "venice-flux-dev": { promptCharacterLimit: 1500 },
        },
      });
      await dB.promise;
    });

    expect(screen.queryByText("a1111-ckpt-stale")).toBeNull();
    await screen.findByText("Prompt limit: 1500 characters.");
    expect(
      screen.getByRole("combobox", { name: /Fetched models/i }),
    ).toHaveTextContent("venice-flux-dev");

    // Arrange — Part B: Concurrent Live Response Test across text connection switch
    cleanup();
    apiMocks.fetchProviderModels.mockReset();
    apiMocks.fetchProviderModels.mockResolvedValue({
      ok: true,
      latencyMs: 42,
      models: ["anthropic/claude-3.7-sonnet"],
      modelSpecs: {},
    });

    const textA = makeTextConn({ id: "text_a", label: "Text Alpha" });
    const textB = makeTextConn({ id: "text_b", label: "Text Beta" });
    apiMocks.listProviderConnections.mockResolvedValue(
      makeRegistry({
        activeTextProviderId: "text_a",
        connections: [textA, textB],
      }),
    );

    const rA = createDeferred<ConnectionTestResponseResult>();
    apiMocks.testProviderResponse.mockReturnValueOnce(rA.promise);

    renderWithTooltip(<ProviderConnectionsPanel kind="text" active />);
    await screen.findByText("Text Alpha");

    // Act — Trigger Test response on text_a, switch to text_b, then resolve rA
    fireEvent.click(
      within(getCardByLabel("Text Alpha")).getByRole("button", {
        name: /Edit connection/i,
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: /Test response/i }));
    await waitFor(() => {
      expect(apiMocks.testProviderResponse).toHaveBeenCalledTimes(1);
    });

    fireEvent.click(screen.getByRole("button", { name: /← List/i }));
    fireEvent.click(
      within(getCardByLabel("Text Beta")).getByRole("button", {
        name: /Edit connection/i,
      }),
    );

    await act(async () => {
      rA.resolve({ ok: true, latencyMs: 50, reply: "Stale reply from A" });
      await rA.promise;
    });

    // Assert — Stale reply from text_a never bleeds into text_b
    expect(screen.queryByText("Stale reply from A")).toBeNull();
  });

  it("ProviderConnectionsPanel_Shuffled16ConnectionsMultiSortAnd8RoleFanout_OrderIndependent", async () => {
    // Arrange — 12 text + 4 image connections covering natural numeric, equal clusters,
    // active-without-lastActiveAt vs inactive-without-lastActiveAt, and updatedAt -> createdAt fallback
    const baseConnections: ProviderConnection[] = [
      makeTextConn({
        id: "text_hub",
        label: "Alpha Hub",
        createdAt: "2026-01-05T10:00:00.000Z",
        updatedAt: "2026-01-06T10:00:00.000Z",
        lastActiveAt: undefined,
      }),
      makeTextConn({
        id: "text_node_1",
        label: "Node 1",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-02T00:00:00.000Z",
        lastActiveAt: "2026-01-10T00:00:00.000Z",
      }),
      makeTextConn({
        id: "text_node_2",
        label: "Node 2",
        createdAt: "2026-01-02T00:00:00.000Z",
        updatedAt: "2026-01-03T00:00:00.000Z",
        lastActiveAt: "2026-01-08T00:00:00.000Z",
      }),
      makeTextConn({
        id: "text_node_10",
        label: "Node 10",
        createdAt: "2026-01-02T00:00:00.000Z",
        updatedAt: "2026-01-03T00:00:00.000Z",
        lastActiveAt: "2026-01-08T00:00:00.000Z",
      }),
      makeTextConn({
        id: "text_node_3",
        label: "Node 3",
        createdAt: "2026-01-04T00:00:00.000Z",
        updatedAt: undefined,
        lastActiveAt: undefined,
      }),
      makeTextConn({
        id: "text_node_11",
        label: "Node 11",
        createdAt: "2026-01-04T00:00:00.000Z",
        updatedAt: undefined,
        lastActiveAt: undefined,
      }),
      makeTextConn({
        id: "text_beta_a",
        label: "Beta Cluster A",
        createdAt: "2026-01-03T00:00:00.000Z",
        updatedAt: "2026-01-07T00:00:00.000Z",
        lastActiveAt: "2026-01-09T00:00:00.000Z",
      }),
      makeTextConn({
        id: "text_beta_b",
        label: "Beta Cluster B",
        createdAt: "2026-01-03T00:00:00.000Z",
        updatedAt: "2026-01-07T00:00:00.000Z",
        lastActiveAt: "2026-01-09T00:00:00.000Z",
      }),
      makeTextConn({
        id: "text_gamma",
        label: "Gamma Fallback",
        createdAt: "2026-01-06T00:00:00.000Z",
        updatedAt: undefined,
        lastActiveAt: undefined,
      }),
      makeTextConn({
        id: "text_delta",
        label: "Delta Missing",
        createdAt: undefined,
        updatedAt: undefined,
        lastActiveAt: undefined,
      }),
      makeTextConn({
        id: "text_epsilon",
        label: "Epsilon Recent",
        createdAt: "2026-01-07T00:00:00.000Z",
        updatedAt: "2026-01-12T00:00:00.000Z",
        lastActiveAt: "2026-01-12T00:00:00.000Z",
      }),
      makeTextConn({
        id: "text_zeta",
        label: "Zeta Anchor",
        createdAt: "2026-01-08T00:00:00.000Z",
        updatedAt: "2026-01-11T00:00:00.000Z",
        lastActiveAt: "2026-01-11T00:00:00.000Z",
      }),
      makeImageConn({
        id: "img_painter_1",
        label: "Painter One",
        promptProviderId: "text_hub",
      }),
      makeImageConn({
        id: "img_painter_2",
        label: "Painter Two",
        promptProviderId: "text_hub",
      }),
      makeImageConn({
        id: "img_painter_3",
        label: "Painter Three",
        promptProviderId: "text_hub",
      }),
      makeImageConn({
        id: "img_painter_other",
        label: "Painter Other",
        promptProviderId: "text_node_1",
      }),
    ];

    const rng = createMulberry32(1337);
    const shuffleA = shuffleWithRng(baseConnections, rng);
    const shuffleB = shuffleWithRng(baseConnections, rng);
    expect(shuffleA.map((c) => c.id)).not.toEqual(shuffleB.map((c) => c.id));

    const sharedRegistryFields: Omit<ProviderRegistry, "connections"> = {
      activeTextProviderId: "text_hub",
      activeImageProviderId: "img_painter_1",
      taskProviders: {
        generation: "text_hub",
        chapter: "text_hub",
        character: "text_hub",
        brainstorm: "text_hub",
        characterConvert: "text_hub",
        tag: "text_hub",
      },
      generationTextProviderId: "text_hub",
      chapterTextProviderId: "text_hub",
      characterTextProviderId: "text_hub",
      tagTextProviderId: "text_hub",
      embeddingTextProviderId: "text_hub",
      embeddingModel: null,
      testPrompt: null,
      warnings: [],
    };

    const sortKeys: readonly ProviderSortBy[] = [
      "lastActiveAt",
      "label",
      "updatedAt",
      "createdAt",
    ];
    const sortDirs: readonly SortDirection[] = ["asc", "desc"];

    const expectedHubBadges = [
      "New Story",
      "Close Chapter",
      "Character Creator",
      "AI Brainstorm",
      "Card Conversion",
      "AI Tagging",
      "Memory Embeddings",
      "Image Prompt Writer: Painter One",
      "Image Prompt Writer: Painter Two",
      "Image Prompt Writer: Painter Three",
    ];

    // Act — Pass 1 (Shuffle A): capture all 8 sort orders + assert natural numeric & role badges
    apiMocks.listProviderConnections.mockResolvedValue({
      ...sharedRegistryFields,
      connections: shuffleA,
    });
    renderWithTooltip(<ProviderConnectionsPanel kind="text" active />);
    await screen.findByText("Alpha Hub");

    const ordersA = new Map<string, string[]>();
    for (const sortBy of sortKeys) {
      for (const sortDir of sortDirs) {
        act(() => {
          preferencesStore.getState().applyViewPreferencesPatch({
            providers: { sortByText: sortBy, sortDirText: sortDir },
          });
        });
        const labels = getRenderedCardLabels();
        expect(labels).toHaveLength(12);
        ordersA.set(`${sortBy}:${sortDir}`, labels);
      }
    }

    const labelAscOrder = ordersA.get("label:asc") ?? [];
    expect(labelAscOrder.indexOf("Node 2")).toBeLessThan(
      labelAscOrder.indexOf("Node 10"),
    );

    const lastActiveDescOrder = ordersA.get("lastActiveAt:desc") ?? [];
    expect(lastActiveDescOrder.indexOf("Alpha Hub")).toBeLessThan(
      lastActiveDescOrder.indexOf("Node 3"),
    );

    const hubCard = getCardByLabel("Alpha Hub");
    for (const badge of expectedHubBadges) {
      expect(within(hubCard).getByText(badge)).toBeInTheDocument();
    }
    expect(
      within(hubCard).queryByText("Image Prompt Writer: Painter Other"),
    ).toBeNull();

    fireEvent.click(
      within(hubCard).getByRole("button", { name: /Edit connection/i }),
    );
    await waitFor(() => {
      expect(apiMocks.fetchProviderModels).toHaveBeenCalledWith({
        id: "text_hub",
      });
    });
    const stickyHeader = screen
      .getByRole("button", { name: /← List/i })
      .closest(".sticky") as HTMLElement | null;
    expect(stickyHeader).not.toBeNull();
    for (const badge of expectedHubBadges) {
      expect(
        within(stickyHeader as HTMLElement).getByText(badge),
      ).toBeInTheDocument();
    }

    // Act — Pass 2 (Shuffle B): verify identical sort orders across all 8 (sortBy, sortDir) combos
    cleanup();
    resetPreferencesStore();
    preferencesStore.setState({ hydrated: true });

    apiMocks.listProviderConnections.mockResolvedValue({
      ...sharedRegistryFields,
      connections: shuffleB,
    });
    renderWithTooltip(<ProviderConnectionsPanel kind="text" active />);
    await screen.findByText("Alpha Hub");

    for (const sortBy of sortKeys) {
      for (const sortDir of sortDirs) {
        act(() => {
          preferencesStore.getState().applyViewPreferencesPatch({
            providers: { sortByText: sortBy, sortDirText: sortDir },
          });
        });
        const labelsB = getRenderedCardLabels();
        expect(labelsB).toEqual(ordersA.get(`${sortBy}:${sortDir}`));
      }
    }
  });
});
