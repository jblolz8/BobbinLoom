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
import type { FormEvent, ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ConnectionModelsResult,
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
import {
  ConnectionEditorShell,
  type ConnectionEditorShellProps,
} from "../../src/client/components/settings/providers/ConnectionEditorShell";
import { useProviderRegistry } from "../../src/client/hooks/useProviderRegistry";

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

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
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

type RegistrySnapshot = ReturnType<typeof useProviderRegistry>;

function RegistryConsumer({
  testId,
  enabled = true,
  apiRef,
}: {
  testId: string;
  enabled?: boolean;
  apiRef?: { current: RegistrySnapshot | null };
}) {
  const state = useProviderRegistry(enabled);
  if (apiRef) {
    apiRef.current = state;
  }
  return (
    <div data-testid={testId}>
      <span data-testid={`${testId}-active`}>
        {state.registry?.activeTextProviderId ?? "none"}
      </span>
      <span data-testid={`${testId}-label`}>
        {state.registry?.connections[0]?.label ?? "empty"}
      </span>
      <span data-testid={`${testId}-error`}>{state.error ?? ""}</span>
    </div>
  );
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
    modelSpecs: {},
  });
  apiMocks.fetchProviderImageStyles.mockResolvedValue({
    ok: true,
    styles: ["Anime", "Cinematic"],
  });
  apiMocks.getProviderApiKey.mockResolvedValue({
    apiKey: "sk-live-secret-9999",
  });
});

afterEach(() => {
  cleanup();
  resetPreferencesStore();
});

describe("useProviderRegistry shared cache lifecycle & out-of-order revision races", () => {
  it("useProviderRegistry_EnabledInFlightDedupRevisionSyncAndUnmountReset_EnforcesCacheLifecycle", async () => {
    const d1 = createDeferred<ProviderRegistry>();
    const d2 = createDeferred<ProviderRegistry>();
    const d3 = createDeferred<ProviderRegistry>();
    const d4 = createDeferred<ProviderRegistry>();

    apiMocks.listProviderConnections
      .mockReturnValueOnce(d1.promise)
      .mockReturnValueOnce(d2.promise)
      .mockReturnValueOnce(d3.promise)
      .mockReturnValueOnce(d4.promise);

    const regV1 = makeRegistry({
      activeTextProviderId: "v1",
      connections: [makeTextConn({ id: "v1", label: "Reg V1" })],
    });
    const regV2 = makeRegistry({
      activeTextProviderId: "v2",
      connections: [makeTextConn({ id: "v2", label: "Reg V2" })],
    });
    const regV3 = makeRegistry({
      activeTextProviderId: "v3",
      connections: [makeTextConn({ id: "v3", label: "Reg V3" })],
    });
    const staleReg = makeRegistry({
      activeTextProviderId: "stale",
      connections: [makeTextConn({ id: "stale", label: "Stale Reg" })],
    });
    const freshReg = makeRegistry({
      activeTextProviderId: "fresh",
      connections: [makeTextConn({ id: "fresh", label: "Fresh Reg" })],
    });

    const aRef: { current: RegistrySnapshot | null } = { current: null };
    const bRef: { current: RegistrySnapshot | null } = { current: null };

    // 1. Disabled consumer does not fetch
    const viewA = render(
      <RegistryConsumer testId="a" enabled={false} apiRef={aRef} />,
    );
    expect(apiMocks.listProviderConnections).toHaveBeenCalledTimes(0);
    expect(aRef.current?.registry).toBeNull();
    expect(screen.getByTestId("a-active")).toHaveTextContent("none");

    // 2. Enabling A and simultaneously mounting B coalesces onto single in-flight GET
    viewA.rerender(<RegistryConsumer testId="a" enabled apiRef={aRef} />);
    const viewB = render(<RegistryConsumer testId="b" enabled apiRef={bRef} />);
    expect(apiMocks.listProviderConnections).toHaveBeenCalledTimes(1);

    await act(async () => {
      d1.resolve(regV1);
      await d1.promise;
      await flushMicrotasks();
    });

    expect(apiMocks.listProviderConnections).toHaveBeenCalledTimes(1);
    expect(aRef.current?.registry).toEqual(regV1);
    expect(bRef.current?.registry).toEqual(regV1);
    expect(screen.getByTestId("a-label")).toHaveTextContent("Reg V1");
    expect(screen.getByTestId("b-label")).toHaveTextContent("Reg V1");

    // 3. Revision bump paired with synchronous setRegistry avoids redundant GET
    act(() => {
      preferencesStore.getState().bumpProvidersRevision();
      aRef.current?.setRegistry(regV2);
    });

    expect(apiMocks.listProviderConnections).toHaveBeenCalledTimes(1);
    expect(aRef.current?.registry).toEqual(regV2);
    expect(bRef.current?.registry).toEqual(regV2);
    expect(screen.getByTestId("a-label")).toHaveTextContent("Reg V2");
    expect(screen.getByTestId("b-label")).toHaveTextContent("Reg V2");

    // 4. External revision bump without setRegistry triggers shared refetch #2
    act(() => {
      preferencesStore.getState().bumpProvidersRevision();
    });
    expect(apiMocks.listProviderConnections).toHaveBeenCalledTimes(2);

    await act(async () => {
      d2.resolve(regV3);
      await d2.promise;
      await flushMicrotasks();
    });

    expect(apiMocks.listProviderConnections).toHaveBeenCalledTimes(2);
    expect(aRef.current?.registry).toEqual(regV3);
    expect(bRef.current?.registry).toEqual(regV3);
    expect(screen.getByTestId("a-label")).toHaveTextContent("Reg V3");
    expect(screen.getByTestId("b-label")).toHaveTextContent("Reg V3");

    // 5. Unmount B, start A.refresh() (#3), unmount A (resets cache), resolve staleReg,
    //    then mount fresh consumer C -> fires #4 and renders freshReg (never regV3 or staleReg)
    viewB.unmount();

    let refreshPromise: Promise<ProviderRegistry> | undefined;
    act(() => {
      refreshPromise = aRef.current?.refresh();
    });
    expect(apiMocks.listProviderConnections).toHaveBeenCalledTimes(3);

    viewA.unmount();

    await act(async () => {
      d3.resolve(staleReg);
      await d3.promise;
      await refreshPromise;
      await flushMicrotasks();
    });

    const cRef: { current: RegistrySnapshot | null } = { current: null };
    render(<RegistryConsumer testId="c" enabled apiRef={cRef} />);
    expect(apiMocks.listProviderConnections).toHaveBeenCalledTimes(4);
    expect(cRef.current?.registry).toBeNull();
    expect(screen.getByTestId("c-label")).toHaveTextContent("empty");

    await act(async () => {
      d4.resolve(freshReg);
      await d4.promise;
      await flushMicrotasks();
    });

    expect(apiMocks.listProviderConnections).toHaveBeenCalledTimes(4);
    expect(cRef.current?.registry).toEqual(freshReg);
    expect(screen.getByTestId("c-label")).toHaveTextContent("Fresh Reg");
    expect(screen.getByTestId("c-active")).toHaveTextContent("fresh");
  });

  it("BUG-185: useProviderRegistry_OutOfOrderRevisionRaceAcrossThreeConsumers_NeverOverwritesWithStaleSnapshot", async () => {
    const staleDeferred = createDeferred<ProviderRegistry>();
    const freshDeferred = createDeferred<ProviderRegistry>();

    apiMocks.listProviderConnections
      .mockReturnValueOnce(staleDeferred.promise)
      .mockReturnValueOnce(freshDeferred.promise);

    const staleReg = makeRegistry({
      activeTextProviderId: "stale",
      connections: [makeTextConn({ id: "stale", label: "Stale Provider" })],
    });
    const freshReg = makeRegistry({
      activeTextProviderId: "fresh",
      connections: [makeTextConn({ id: "fresh", label: "Fresh Provider" })],
    });

    // Mount 3 concurrent consumers at providersRevision = 0 -> coalesces into Request #1
    render(
      <>
        <RegistryConsumer testId="a" enabled />
        <RegistryConsumer testId="b" enabled />
        <RegistryConsumer testId="c" enabled />
      </>,
    );
    expect(apiMocks.listProviderConnections).toHaveBeenCalledTimes(1);

    // Bump revision before Request #1 resolves -> triggers Request #2 (freshDeferred)
    act(() => {
      preferencesStore.getState().bumpProvidersRevision();
    });
    expect(apiMocks.listProviderConnections).toHaveBeenCalledTimes(2);

    // Resolve Request #2 (freshDeferred) FIRST -> all 3 consumers display Fresh Provider
    await act(async () => {
      freshDeferred.resolve(freshReg);
      await freshDeferred.promise;
      await flushMicrotasks();
    });
    await waitFor(() => {
      expect(screen.getByTestId("a-label")).toHaveTextContent(
        "Fresh Provider",
      );
      expect(screen.getByTestId("b-label")).toHaveTextContent(
        "Fresh Provider",
      );
      expect(screen.getByTestId("c-label")).toHaveTextContent(
        "Fresh Provider",
      );
    });

    // Resolve Request #1 (staleDeferred) SECOND -> must NEVER overwrite Fresh Provider
    await act(async () => {
      staleDeferred.resolve(staleReg);
      await staleDeferred.promise;
      await flushMicrotasks();
    });

    expect(screen.getByTestId("a-label")).toHaveTextContent("Fresh Provider");
    expect(screen.getByTestId("b-label")).toHaveTextContent("Fresh Provider");
    expect(screen.getByTestId("c-label")).toHaveTextContent("Fresh Provider");
    expect(screen.getByTestId("a-active")).toHaveTextContent("fresh");
    expect(screen.getByTestId("b-active")).toHaveTextContent("fresh");
    expect(screen.getByTestId("c-active")).toHaveTextContent("fresh");
  });
});

describe("ConnectionEditorShell_FormSubmitWhileCleanOrBusy_BlocksUnintendedSubmit", () => {
  type SubmitGuardCase = {
    label: string;
    mode: "create" | "edit";
    isActive: boolean;
    isFirstOfKind: boolean;
    dirty: boolean;
    busy: boolean;
    testingConnection: boolean;
    testingResponse: boolean;
  };

  function assertSubmitBlocked(testCase: SubmitGuardCase) {
    const onSubmit = vi.fn<(e: FormEvent) => void>();
    const onSaveAndActivate =
      vi.fn<ConnectionEditorShellProps["onSaveAndActivate"]>();

    const { container } = renderWithTooltip(
      <ConnectionEditorShell
        kind="text"
        mode={testCase.mode}
        title="Test Connection"
        isActive={testCase.isActive}
        isFirstOfKind={testCase.isFirstOfKind}
        dirty={testCase.dirty}
        busy={testCase.busy}
        testingConnection={testCase.testingConnection}
        testingResponse={testCase.testingResponse}
        sourceControl={<div data-testid="source-control" />}
        nameControl={<input aria-label="Connection Name" defaultValue="Test" />}
        baseUrlControl={<div data-testid="base-url-control" />}
        apiKeyControl={<div data-testid="api-key-control" />}
        modelControl={<div data-testid="model-control" />}
        onTestConnection={vi.fn()}
        onSubmit={onSubmit}
        onSaveAndActivate={onSaveAndActivate}
        onActivate={vi.fn()}
        onCancel={vi.fn()}
        onDelete={vi.fn()}
      >
        <div data-testid="editor-children" />
      </ConnectionEditorShell>,
    );

    const form = container.querySelector("form");
    expect(form).not.toBeNull();
    const event = new Event("submit", { bubbles: true, cancelable: true });
    fireEvent(form!, event);

    expect(event.defaultPrevented).toBe(true);
    expect(onSubmit).toHaveBeenCalledTimes(0);
    expect(onSaveAndActivate).toHaveBeenCalledTimes(0);
  }

  it("blocks unintended form submit when 1st create while testingConnection", () => {
    assertSubmitBlocked({
      label: "1st create while testingConnection",
      mode: "create",
      isActive: false,
      isFirstOfKind: true,
      dirty: true,
      busy: false,
      testingConnection: true,
      testingResponse: false,
    });
  });

  it.each<SubmitGuardCase>([
    {
      label: "clean active edit",
      mode: "edit",
      isActive: true,
      isFirstOfKind: false,
      dirty: false,
      busy: false,
      testingConnection: false,
      testingResponse: false,
    },
    {
      label: "clean inactive edit",
      mode: "edit",
      isActive: false,
      isFirstOfKind: false,
      dirty: false,
      busy: false,
      testingConnection: false,
      testingResponse: false,
    },
    {
      label: "dirty edit while testingConnection",
      mode: "edit",
      isActive: true,
      isFirstOfKind: false,
      dirty: true,
      busy: false,
      testingConnection: true,
      testingResponse: false,
    },
    {
      label: "2nd+ create while testingResponse",
      mode: "create",
      isActive: false,
      isFirstOfKind: false,
      dirty: true,
      busy: false,
      testingConnection: false,
      testingResponse: true,
    },
  ])(
    "BUG-187: blocks unintended form submit when $label",
    (testCase) => {
      assertSubmitBlocked(testCase);
    },
  );
});

describe("SettingsModal shared registry cache & cross-tab draft lifecycle", () => {
  it("SettingsModal_SharedRegistryCacheAndCrossTabDraftLifecycle_SyncsMutationsAndResetsOnUnmount", async () => {
    const textA = makeTextConn({ id: "text_a", label: "Main Text" });
    const textB = makeTextConn({ id: "text_b", label: "Backup Text" });
    const imgVenice = makeImageConn({
      id: "img_venice",
      label: "Venice Studio",
      apiStyle: "venice",
      promptProviderId: "text_b",
    });

    const initialRegistry = makeRegistry({
      activeTextProviderId: "text_a",
      activeImageProviderId: "img_venice",
      connections: [textA, textB, imgVenice],
    });
    apiMocks.listProviderConnections.mockResolvedValue(initialRegistry);

    const modalView = renderWithTooltip(
      <SettingsModal open onClose={vi.fn()} />,
    );

    // 1. Wait for initial registry load (1 call)
    await screen.findByText("Main Text");
    expect(apiMocks.listProviderConnections).toHaveBeenCalledTimes(1);

    const providerKindTablist = screen.getByRole("tablist", {
      name: "Provider kind",
    });
    const providerStack = providerKindTablist.parentElement;
    expect(providerStack).not.toBeNull();
    const subTabPanels = Array.from(providerStack!.children).filter(
      (el): el is HTMLElement => el.getAttribute("role") === "tabpanel",
    );
    expect(subTabPanels).toHaveLength(3);
    const [textPanel, imagePanel, overridesPanel] = subTabPanels;

    // 2. Start a draft in Text Providers -> Providers tab shows Unsaved changes dot
    fireEvent.click(
      within(textPanel).getByRole("button", { name: /New Connection/i }),
    );
    fireEvent.change(within(textPanel).getByLabelText(/Connection Name/i), {
      target: { value: "Draft Text" },
    });
    expect(
      screen.getByRole("img", { name: "Unsaved changes" }),
    ).toBeInTheDocument();

    // 3. Switch to Provider Overrides (no extra GET), jump to Edit Venice Studio
    fireEvent.click(
      within(providerKindTablist).getByRole("tab", {
        name: "Provider Overrides",
      }),
    );
    await within(overridesPanel).findByText("Text Workflow Overrides");
    expect(apiMocks.listProviderConnections).toHaveBeenCalledTimes(1);
    expect(
      within(overridesPanel).getByText("Prompt writer: Backup Text"),
    ).toBeInTheDocument();

    fireEvent.click(
      within(overridesPanel).getByRole("button", {
        name: /Edit Venice Studio/i,
      }),
    );
    await waitFor(() => {
      expect(
        within(providerKindTablist).getByRole("tab", {
          name: "Image Providers",
        }),
      ).toHaveAttribute("aria-selected", "true");
    });
    await within(imagePanel).findByDisplayValue("Venice Studio");
    expect(apiMocks.listProviderConnections).toHaveBeenCalledTimes(1);

    // 4. Edit Venice Studio and Save with promptProviderId updated to text_a ->
    //    Provider Overrides reflects "Prompt writer: Main Text" and Text Providers keeps "Draft Text"
    const updatedImgVenice = makeImageConn({
      id: "img_venice",
      label: "Venice Studio Pro",
      apiStyle: "venice",
      promptProviderId: "text_a",
    });
    const registryAfterImgSave = makeRegistry({
      activeTextProviderId: "text_a",
      activeImageProviderId: "img_venice",
      connections: [textA, textB, updatedImgVenice],
    });
    apiMocks.updateProviderConnection.mockResolvedValueOnce(updatedImgVenice);
    apiMocks.listProviderConnections.mockResolvedValue(registryAfterImgSave);

    fireEvent.change(within(imagePanel).getByDisplayValue("Venice Studio"), {
      target: { value: "Venice Studio Pro" },
    });
    fireEvent.click(
      within(imagePanel).getByRole("button", { name: /^Save$/i }),
    );

    await waitFor(() => {
      expect(apiMocks.updateProviderConnection).toHaveBeenCalledWith(
        "img_venice",
        expect.objectContaining({ label: "Venice Studio Pro" }),
      );
      expect(apiMocks.listProviderConnections).toHaveBeenCalledTimes(2);
    });
    await within(imagePanel).findByText("Saved.");
    expect(
      screen.getByRole("img", { name: "Unsaved changes" }),
    ).toBeInTheDocument();

    fireEvent.click(
      within(providerKindTablist).getByRole("tab", {
        name: "Provider Overrides",
      }),
    );
    expect(
      within(overridesPanel).getByText("Prompt writer: Main Text"),
    ).toBeInTheDocument();
    expect(apiMocks.listProviderConnections).toHaveBeenCalledTimes(2);

    fireEvent.click(
      within(providerKindTablist).getByRole("tab", { name: "Text Providers" }),
    );
    const preservedDraftInput = within(textPanel).getByDisplayValue(
      "Draft Text",
    ) as HTMLInputElement;
    expect(preservedDraftInput.value).toBe("Draft Text");

    // 5. Cancel draft -> confirm discard -> Unsaved changes dot clears
    fireEvent.click(
      within(textPanel).getByRole("button", { name: /^Cancel$/i }),
    );
    const discardDialog = screen.getByRole("dialog", {
      name: "Discard unsaved changes?",
    });
    fireEvent.click(
      within(discardDialog).getByRole("button", { name: /^Discard changes$/i }),
    );
    await waitFor(() => {
      expect(screen.queryByRole("img", { name: "Unsaved changes" })).toBeNull();
    });

    // 6. Edit text_b, re-dirty Connection Name, then Delete -> confirm Delete ->
    //    editor closes and Unsaved changes dot is gone
    const backupCard = within(textPanel)
      .getByText("Backup Text")
      .closest(".base-card") as HTMLElement | null;
    expect(backupCard).not.toBeNull();
    fireEvent.click(
      within(backupCard!).getByRole("button", { name: /Edit connection/i }),
    );

    const backupNameInput = within(textPanel).getByDisplayValue(
      "Backup Text",
    ) as HTMLInputElement;
    expect(backupNameInput.value).toBe("Backup Text");
    fireEvent.change(backupNameInput, {
      target: { value: "Backup Text Dirty" },
    });
    expect(
      screen.getByRole("img", { name: "Unsaved changes" }),
    ).toBeInTheDocument();

    const registryAfterDelete = makeRegistry({
      activeTextProviderId: "text_a",
      activeImageProviderId: "img_venice",
      connections: [textA, updatedImgVenice],
    });
    apiMocks.deleteProviderConnection.mockResolvedValueOnce(registryAfterDelete);

    fireEvent.click(
      within(textPanel).getByRole("button", { name: /^Delete$/i }),
    );
    const deleteDialog = screen.getByRole("dialog", {
      name: "Delete connection?",
    });
    fireEvent.click(
      within(deleteDialog).getByRole("button", { name: /^Delete$/i }),
    );

    await waitFor(() => {
      expect(apiMocks.deleteProviderConnection).toHaveBeenCalledWith("text_b");
      expect(
        within(textPanel).queryByLabelText(/Connection Name/i),
      ).toBeNull();
      expect(screen.queryByRole("img", { name: "Unsaved changes" })).toBeNull();
    });
    expect(within(textPanel).queryByText("Backup Text")).toBeNull();
    expect(within(textPanel).getByText("Main Text")).toBeInTheDocument();

    // 7. Unmount SettingsModal -> cache resets -> remount fetches fresh "Remote Text"
    modalView.unmount();

    const remoteText = makeTextConn({ id: "text_remote", label: "Remote Text" });
    const registryAfterRemount = makeRegistry({
      activeTextProviderId: "text_remote",
      activeImageProviderId: "img_venice",
      connections: [remoteText, updatedImgVenice],
    });
    apiMocks.listProviderConnections.mockResolvedValue(registryAfterRemount);

    renderWithTooltip(<SettingsModal open onClose={vi.fn()} />);

    await screen.findByText("Remote Text");
    expect(apiMocks.listProviderConnections).toHaveBeenCalledTimes(3);
  }, 20_000);
});
