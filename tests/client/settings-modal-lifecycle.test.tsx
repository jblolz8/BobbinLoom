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
import type { RefObject } from "react";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SettingsProviderKind, SettingsTab } from "../../src/client/api";
import {
  preferencesStore,
  resetPreferencesStore,
} from "../../src/client/stores/preferencesStore";
import type { TaxonomyScope } from "../../src/engine/tagTaxonomy";
import type { ProviderKind } from "../../src/schemas";

const promptFlushMock = vi.fn<() => Promise<void>>();
const promptHasSubDraftMock = vi.fn<() => boolean>();
const regexFlushMock = vi.fn<() => Promise<void>>();
const regexHasSubDraftMock = vi.fn<() => boolean>();

vi.mock(
  "../../src/client/components/settings/ProviderConnectionsPanel",
  () => ({
    ProviderConnectionsPanel: ({
      kind,
      active,
      onDirtyChange,
    }: {
      kind: ProviderKind;
      active: boolean;
      onDirtyChange: (kind: ProviderKind, isDirty: boolean) => void;
    }) => (
      <div
        data-testid={`provider-connections-${kind}`}
        data-active={String(active)}
      >
        <button
          type="button"
          onClick={() => onDirtyChange(kind, true)}
        >{`Mark ${kind} dirty`}</button>
        <button
          type="button"
          onClick={() => onDirtyChange(kind, false)}
        >{`Mark ${kind} clean`}</button>
      </div>
    ),
  }),
);

vi.mock("../../src/client/components/settings/ProviderOverridesPanel", () => ({
  ProviderOverridesPanel: ({ active }: { active: boolean }) => (
    <div data-testid="provider-overrides-panel" data-active={String(active)} />
  ),
}));

vi.mock("../../src/client/components/settings/PromptEditorPanel", () => ({
  PromptEditorPanel: ({
    active,
    panelRef,
  }: {
    active: boolean;
    panelRef?: RefObject<{
      flushPendingSave: () => Promise<void>;
      hasOpenSubDraft: () => boolean;
    } | null>;
  }) => {
    useEffect(() => {
      if (!panelRef) return;
      panelRef.current = {
        flushPendingSave: promptFlushMock,
        hasOpenSubDraft: promptHasSubDraftMock,
      };
      return () => {
        panelRef.current = null;
      };
    }, [panelRef]);
    return (
      <div data-testid="prompt-editor-panel" data-active={String(active)} />
    );
  },
}));

vi.mock("../../src/client/components/settings/RegexScriptsPanel", () => ({
  RegexScriptsPanel: ({
    active,
    panelRef,
  }: {
    active: boolean;
    panelRef?: RefObject<{
      flushPendingSave: () => Promise<void>;
      hasOpenSubDraft: () => boolean;
    } | null>;
  }) => {
    useEffect(() => {
      if (!panelRef) return;
      panelRef.current = {
        flushPendingSave: regexFlushMock,
        hasOpenSubDraft: regexHasSubDraftMock,
      };
      return () => {
        panelRef.current = null;
      };
    }, [panelRef]);
    return (
      <div data-testid="regex-scripts-panel" data-active={String(active)} />
    );
  },
}));

vi.mock("../../src/client/components/settings/TagTaxonomyPanel", () => ({
  TagTaxonomyPanel: ({
    initialScope,
    scopeNonce,
  }: {
    initialScope?: TaxonomyScope;
    scopeNonce?: number;
  }) => (
    <div
      data-testid="tag-taxonomy-panel"
      data-scope={initialScope ?? ""}
      data-nonce={scopeNonce !== undefined ? String(scopeNonce) : ""}
    />
  ),
}));

vi.mock("../../src/client/components/settings/ChatSettingsPanel", () => ({
  ChatSettingsPanel: () => <div data-testid="chat-settings-panel" />,
}));

vi.mock("../../src/client/components/settings/InterfaceSettingsPanel", () => ({
  InterfaceSettingsPanel: () => <div data-testid="interface-settings-panel" />,
}));

vi.mock("../../src/client/components/settings/AppearanceSettingsPanel", () => ({
  AppearanceSettingsPanel: () => (
    <div data-testid="appearance-settings-panel" />
  ),
}));

vi.mock(
  "../../src/client/components/settings/FilesStorageSettingsPanel",
  () => ({
    FilesStorageSettingsPanel: () => (
      <div data-testid="storage-settings-panel" />
    ),
  }),
);

import {
  SettingsModal,
  type SettingsModalProps,
} from "../../src/client/components/modals/SettingsModal";

function createDeferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function resetPanelMocks(): void {
  promptFlushMock.mockReset().mockResolvedValue(undefined);
  promptHasSubDraftMock.mockReset().mockReturnValue(false);
  regexFlushMock.mockReset().mockResolvedValue(undefined);
  regexHasSubDraftMock.mockReset().mockReturnValue(false);
}

async function resolveDeferredInAct(deferred: {
  promise: Promise<void>;
  resolve: (value: void) => void;
}): Promise<void> {
  await act(async () => {
    deferred.resolve(undefined);
    await deferred.promise;
    for (let i = 0; i < 5; i += 1) {
      await Promise.resolve();
    }
  });
}

function renderSettingsModal(props: Partial<SettingsModalProps> = {}) {
  return render(
    <TooltipProvider>
      <SettingsModal open={true} onClose={vi.fn()} {...props} />
    </TooltipProvider>,
  );
}

describe("SettingsModal all-tab wiring, async flush races, close/discard re-entrancy, and lifecycle guards", () => {
  beforeEach(() => {
    resetPreferencesStore();
    resetPanelMocks();
  });

  afterEach(() => {
    cleanup();
    resetPreferencesStore();
    vi.restoreAllMocks();
  });

  it("binds all 8 SettingsTab panels, keeps visited panels mounted, and awaits flush on clean close (including rejection resilience)", async () => {
    // 1. All 8 category tabs bind accurately and retain visited panels in hidden tabpanels
    const onClose = vi.fn();
    const firstView = renderSettingsModal({ onClose });

    const tabSpecs: ReadonlyArray<readonly [string, SettingsTab, string]> = [
      ["Providers", "provider", "provider-connections-text"],
      ["Prompts", "prompts", "prompt-editor-panel"],
      ["Regex", "regex", "regex-scripts-panel"],
      ["Tags", "tags", "tag-taxonomy-panel"],
      ["Chat", "chat", "chat-settings-panel"],
      ["Interface", "interface", "interface-settings-panel"],
      ["Appearance", "appearance", "appearance-settings-panel"],
      ["Storage", "storage", "storage-settings-panel"],
    ];

    const categoryTablist = screen.getByRole("tablist", {
      name: "Settings categories",
    });
    const modalContent = firstView.container.querySelector(
      ".base-modal__content",
    );
    expect(modalContent).not.toBeNull();
    const topLevelPanels = Array.from(modalContent!.children).filter(
      (el): el is HTMLElement => el.getAttribute("role") === "tabpanel",
    );
    expect(topLevelPanels).toHaveLength(tabSpecs.length);

    const visitedTestIds: string[] = [];

    for (let i = 0; i < tabSpecs.length; i += 1) {
      const [label, id, testId] = tabSpecs[i];
      const tabButton = within(categoryTablist).getByRole("tab", {
        name: label,
      });
      fireEvent.click(tabButton);

      await waitFor(() => {
        expect(tabButton).toHaveAttribute("aria-selected", "true");
      });
      expect(preferencesStore.getState().lastSettingsTab).toBe(id);

      const panelContent = screen.getByTestId(testId);
      expect(panelContent).toBeInTheDocument();
      expect(panelContent.closest('[role="tabpanel"]')).not.toHaveAttribute(
        "hidden",
      );
      expect(topLevelPanels[i]).not.toHaveAttribute("hidden");
      expect(topLevelPanels[i]).toContainElement(panelContent);

      for (let j = 0; j < topLevelPanels.length; j += 1) {
        if (j !== i) {
          expect(topLevelPanels[j]).toHaveAttribute("hidden");
        }
      }

      visitedTestIds.push(testId);
      for (const visitedTestId of visitedTestIds) {
        expect(screen.getByTestId(visitedTestId)).toBeInTheDocument();
      }
    }

    firstView.unmount();
    resetPreferencesStore();
    resetPanelMocks();

    // 2. Clean close flush ordering: leaving Prompts keeps panel mounted; closing awaits pending flush
    const onCloseClean = vi.fn();
    const cleanView = renderSettingsModal({ onClose: onCloseClean });
    const cleanCategoryList = screen.getByRole("tablist", {
      name: "Settings categories",
    });

    fireEvent.click(
      within(cleanCategoryList).getByRole("tab", { name: "Prompts" }),
    );
    fireEvent.click(
      within(cleanCategoryList).getByRole("tab", { name: "Chat" }),
    );
    await waitFor(() => {
      expect(
        within(cleanCategoryList).getByRole("tab", { name: "Chat" }),
      ).toHaveAttribute("aria-selected", "true");
    });
    expect(screen.getByTestId("prompt-editor-panel")).toBeInTheDocument();

    const deferred = createDeferred<void>();
    promptFlushMock.mockClear();
    promptFlushMock.mockReturnValueOnce(deferred.promise);

    fireEvent.click(screen.getByRole("button", { name: "Close Settings" }));
    expect(promptFlushMock).toHaveBeenCalledTimes(1);
    expect(onCloseClean).not.toHaveBeenCalled();

    await resolveDeferredInAct(deferred);
    await waitFor(() => {
      expect(onCloseClean).toHaveBeenCalledTimes(1);
    });

    cleanView.unmount();
    resetPreferencesStore();
    resetPanelMocks();

    // 3. Rejection resilience: rejected flushes still complete tab switches and clean closes
    const onCloseReject = vi.fn();
    renderSettingsModal({ onClose: onCloseReject });
    const rejectCategoryList = screen.getByRole("tablist", {
      name: "Settings categories",
    });

    fireEvent.click(
      within(rejectCategoryList).getByRole("tab", { name: "Prompts" }),
    );
    promptFlushMock.mockRejectedValueOnce(new Error("disk full"));
    fireEvent.click(
      within(rejectCategoryList).getByRole("tab", { name: "Chat" }),
    );

    await waitFor(() => {
      expect(
        within(rejectCategoryList).getByRole("tab", { name: "Chat" }),
      ).toHaveAttribute("aria-selected", "true");
    });

    promptFlushMock.mockRejectedValueOnce(new Error("close write error"));
    fireEvent.click(screen.getByRole("button", { name: "Close Settings" }));
    await waitFor(() => {
      expect(onCloseReject).toHaveBeenCalledTimes(1);
    });
  });

  it("displays sub-draft guard message for hasOpenSubDraft, locks outer Escape dismissal, and honors Keep editing vs Discard changes", async () => {
    const onClose = vi.fn();
    renderSettingsModal({ onClose });

    const categoryTablist = screen.getByRole("tablist", {
      name: "Settings categories",
    });

    fireEvent.click(
      within(categoryTablist).getByRole("tab", { name: "Regex" }),
    );
    expect(screen.getByTestId("regex-scripts-panel")).toHaveAttribute(
      "data-active",
      "true",
    );

    regexHasSubDraftMock.mockReturnValue(true);

    fireEvent.click(within(categoryTablist).getByRole("tab", { name: "Chat" }));
    await waitFor(() => {
      expect(
        within(categoryTablist).getByRole("tab", { name: "Chat" }),
      ).toHaveAttribute("aria-selected", "true");
    });

    const regexFlushCountAfterSwitch = regexFlushMock.mock.calls.length;
    expect(regexFlushCountAfterSwitch).toBe(1);

    fireEvent.click(screen.getByRole("button", { name: "Close Settings" }));

    expect(screen.getByText("Discard unsaved changes?")).toBeInTheDocument();
    expect(
      screen.getByText(
        "You have an open prompt or regex edit dialog with unapplied changes.",
      ),
    ).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    expect(regexFlushMock).toHaveBeenCalledTimes(regexFlushCountAfterSwitch);

    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();

    if (screen.queryByText("Discard unsaved changes?") === null) {
      fireEvent.click(screen.getByRole("button", { name: "Close Settings" }));
    }
    expect(screen.getByText("Discard unsaved changes?")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(screen.queryByText("Discard unsaved changes?")).toBeNull();
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Close Settings" }));
    fireEvent.click(screen.getByRole("button", { name: "Discard changes" }));

    await waitFor(() => {
      expect(regexFlushMock).toHaveBeenCalledTimes(
        regexFlushCountAfterSwitch + 1,
      );
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  it("preserves latest tab intent across out-of-order async tab flushes and cancel-leave reselection (BUG-178)", async () => {
    renderSettingsModal();

    const categoryTablist = screen.getByRole("tablist", {
      name: "Settings categories",
    });

    fireEvent.click(
      within(categoryTablist).getByRole("tab", { name: "Prompts" }),
    );
    expect(
      within(categoryTablist).getByRole("tab", { name: "Prompts" }),
    ).toHaveAttribute("aria-selected", "true");

    const p1 = createDeferred<void>();
    const p2 = createDeferred<void>();
    promptFlushMock
      .mockReturnValueOnce(p1.promise)
      .mockReturnValueOnce(p2.promise);

    // Click Regex (p1 pending), then immediately click Chat before p1 resolves (p2 pending)
    fireEvent.click(
      within(categoryTablist).getByRole("tab", { name: "Regex" }),
    );
    expect(
      within(categoryTablist).getByRole("tab", { name: "Prompts" }),
    ).toHaveAttribute("aria-selected", "true");

    fireEvent.click(within(categoryTablist).getByRole("tab", { name: "Chat" }));

    // Resolve newer p2 first -> Chat becomes active
    await resolveDeferredInAct(p2);
    expect(
      within(categoryTablist).getByRole("tab", { name: "Chat" }),
    ).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("chat-settings-panel")).toBeInTheDocument();
    expect(preferencesStore.getState().lastSettingsTab).toBe("chat");

    // Resolve stale p1 -> Chat must remain selected and Regex must not mount
    await resolveDeferredInAct(p1);
    expect(
      within(categoryTablist).getByRole("tab", { name: "Chat" }),
    ).toHaveAttribute("aria-selected", "true");
    expect(preferencesStore.getState().lastSettingsTab).toBe("chat");
    expect(screen.queryByTestId("regex-scripts-panel")).toBeNull();

    // Cancel-leave reselection: return to Prompts, start leaving to Regex, then reselect Prompts
    fireEvent.click(
      within(categoryTablist).getByRole("tab", { name: "Prompts" }),
    );
    expect(
      within(categoryTablist).getByRole("tab", { name: "Prompts" }),
    ).toHaveAttribute("aria-selected", "true");

    const p3 = createDeferred<void>();
    promptFlushMock.mockReturnValueOnce(p3.promise);

    fireEvent.click(
      within(categoryTablist).getByRole("tab", { name: "Regex" }),
    );
    expect(
      within(categoryTablist).getByRole("tab", { name: "Prompts" }),
    ).toHaveAttribute("aria-selected", "true");

    fireEvent.click(
      within(categoryTablist).getByRole("tab", { name: "Prompts" }),
    );

    await resolveDeferredInAct(p3);
    expect(
      within(categoryTablist).getByRole("tab", { name: "Prompts" }),
    ).toHaveAttribute("aria-selected", "true");
    expect(preferencesStore.getState().lastSettingsTab).toBe("prompts");
    expect(screen.queryByTestId("regex-scripts-panel")).toBeNull();
  });

  it("calls onClose once and never reopens ConfirmModal across re-entrant double-close and discard-close during pending async flush (BUG-179)", async () => {
    // Part A: clean close re-entrancy
    const onClose1 = vi.fn();
    const view1 = renderSettingsModal({ onClose: onClose1 });
    const categoryTablist1 = screen.getByRole("tablist", {
      name: "Settings categories",
    });

    fireEvent.click(
      within(categoryTablist1).getByRole("tab", { name: "Prompts" }),
    );

    const p1 = createDeferred<void>();
    promptFlushMock.mockReturnValueOnce(p1.promise);

    fireEvent.click(screen.getByRole("button", { name: "Close Settings" }));
    fireEvent.click(screen.getByRole("button", { name: "Close Settings" }));
    fireEvent.keyDown(window, { key: "Escape" });

    expect(onClose1).not.toHaveBeenCalled();

    await resolveDeferredInAct(p1);
    expect(onClose1).toHaveBeenCalledTimes(1);

    view1.unmount();
    resetPreferencesStore();
    resetPanelMocks();

    // Part B: dirty discard-close re-entrancy
    const onClose2 = vi.fn();
    renderSettingsModal({ onClose: onClose2 });
    const categoryTablist2 = screen.getByRole("tablist", {
      name: "Settings categories",
    });

    fireEvent.click(screen.getByRole("button", { name: "Mark text dirty" }));
    fireEvent.click(
      within(categoryTablist2).getByRole("tab", { name: "Prompts" }),
    );

    const p2 = createDeferred<void>();
    promptFlushMock.mockReturnValueOnce(p2.promise);

    fireEvent.click(screen.getByRole("button", { name: "Close Settings" }));
    expect(screen.getByText("Discard unsaved changes?")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Discard changes" }));

    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "Close Settings" }));
    expect(screen.queryByText("Discard unsaved changes?")).toBeNull();

    await resolveDeferredInAct(p2);
    expect(onClose2).toHaveBeenCalledTimes(1);
  });

  it("ignores same-nonce requestedTab object rerenders, applies incremented nonce updates to TagTaxonomyPanel, and ignores invalid tab ids (BUG-180)", () => {
    const onClose = vi.fn();
    const buildModal = (overrides: Partial<SettingsModalProps> = {}) => (
      <TooltipProvider>
        <SettingsModal open={true} onClose={onClose} {...overrides} />
      </TooltipProvider>
    );

    const { rerender } = render(
      buildModal({
        requestedTab: { tab: "tags", taxonomyScope: "playthrough", nonce: 1 },
      }),
    );

    const categoryTablist = screen.getByRole("tablist", {
      name: "Settings categories",
    });
    expect(
      within(categoryTablist).getByRole("tab", { name: "Tags" }),
    ).toHaveAttribute("aria-selected", "true");
    const taxonomyPanel = screen.getByTestId("tag-taxonomy-panel");
    expect(taxonomyPanel).toHaveAttribute("data-scope", "playthrough");
    expect(taxonomyPanel).toHaveAttribute("data-nonce", "1");

    fireEvent.click(
      within(categoryTablist).getByRole("tab", { name: "Appearance" }),
    );
    expect(
      within(categoryTablist).getByRole("tab", { name: "Appearance" }),
    ).toHaveAttribute("aria-selected", "true");
    expect(preferencesStore.getState().lastSettingsTab).toBe("appearance");

    // Fresh object reference with identical nonce must not replay stale deep link
    rerender(
      buildModal({
        showDebug: true,
        requestedTab: { tab: "tags", taxonomyScope: "playthrough", nonce: 1 },
      }),
    );
    expect(
      within(categoryTablist).getByRole("tab", { name: "Appearance" }),
    ).toHaveAttribute("aria-selected", "true");
    expect(preferencesStore.getState().lastSettingsTab).toBe("appearance");

    // Incremented nonce jumps back to Tags and updates scope + nonce props
    rerender(
      buildModal({
        showDebug: true,
        requestedTab: { tab: "tags", taxonomyScope: "character", nonce: 2 },
      }),
    );
    expect(
      within(categoryTablist).getByRole("tab", { name: "Tags" }),
    ).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("tag-taxonomy-panel")).toHaveAttribute(
      "data-scope",
      "character",
    );
    expect(screen.getByTestId("tag-taxonomy-panel")).toHaveAttribute(
      "data-nonce",
      "2",
    );

    // Invalid requestedTab id is ignored cleanly
    rerender(
      buildModal({
        showDebug: true,
        requestedTab: { tab: "__bogus__" as SettingsTab, nonce: 3 },
      }),
    );
    expect(
      within(categoryTablist).getByRole("tab", { name: "Tags" }),
    ).toHaveAttribute("aria-selected", "true");
    expect(preferencesStore.getState().lastSettingsTab).toBe("tags");
  });

  it("sanitizes out-of-domain remembered store values to default Providers / Text Providers instead of rendering blank (BUG-183)", () => {
    preferencesStore.setState({
      lastSettingsTab: "__stale__" as SettingsTab,
      lastSettingsProviderKind: "__stale__" as SettingsProviderKind,
    });

    renderSettingsModal();

    const categoryTablist = screen.getByRole("tablist", {
      name: "Settings categories",
    });
    expect(
      within(categoryTablist).getByRole("tab", { name: "Providers" }),
    ).toHaveAttribute("aria-selected", "true");

    const providerKindTablist = screen.getByRole("tablist", {
      name: "Provider kind",
    });
    expect(
      within(providerKindTablist).getByRole("tab", { name: "Text Providers" }),
    ).toHaveAttribute("aria-selected", "true");

    const textPanel = screen.getByTestId("provider-connections-text");
    expect(textPanel).toBeInTheDocument();
    expect(textPanel).toHaveAttribute("data-active", "true");
  });

  it("avoids phantom provider mounts on initial open=false -> open=true deep link and resets ephemeral state across open toggles (BUG-184)", () => {
    const onClose = vi.fn();
    const buildModal = (overrides: Partial<SettingsModalProps> = {}) => (
      <TooltipProvider>
        <SettingsModal open={false} onClose={onClose} {...overrides} />
      </TooltipProvider>
    );

    // Part A: initial open={false} -> open={true} with deep link
    const { rerender } = render(buildModal());

    rerender(
      buildModal({
        open: true,
        requestedTab: { tab: "tags", taxonomyScope: "playthrough", nonce: 1 },
      }),
    );

    const categoryTablist = screen.getByRole("tablist", {
      name: "Settings categories",
    });
    expect(
      within(categoryTablist).getByRole("tab", { name: "Tags" }),
    ).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("tag-taxonomy-panel")).toHaveAttribute(
      "data-scope",
      "playthrough",
    );
    expect(screen.queryByTestId("provider-connections-text")).toBeNull();

    // Part B: open toggle true -> false -> true resets confirmClose, dirtyKinds, and visitedTabs
    fireEvent.click(
      within(categoryTablist).getByRole("tab", { name: "Providers" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Mark text dirty" }));
    fireEvent.click(within(categoryTablist).getByRole("tab", { name: "Chat" }));
    fireEvent.click(screen.getByRole("button", { name: "Close Settings" }));
    expect(screen.getByText("Discard unsaved changes?")).toBeInTheDocument();

    rerender(
      buildModal({
        open: false,
        requestedTab: undefined,
      }),
    );

    act(() => {
      preferencesStore.getState().setLastSettingsTab("appearance");
      preferencesStore.getState().setLastSettingsProviderKind("overrides");
    });

    rerender(
      buildModal({
        open: true,
        requestedTab: undefined,
      }),
    );

    expect(screen.queryByText("Discard unsaved changes?")).toBeNull();

    const reopenedTablist = screen.getByRole("tablist", {
      name: "Settings categories",
    });
    const reopenedProvidersTab = within(reopenedTablist).getByRole("tab", {
      name: /Providers/i,
    });
    expect(
      within(reopenedProvidersTab).queryByTitle("Unsaved provider changes"),
    ).toBeNull();

    expect(
      within(reopenedTablist).getByRole("tab", { name: "Appearance" }),
    ).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("appearance-settings-panel")).toBeInTheDocument();

    expect(screen.queryByTestId("chat-settings-panel")).toBeNull();
    expect(screen.queryByTestId("tag-taxonomy-panel")).toBeNull();
    expect(screen.queryByTestId("provider-connections-text")).toBeNull();

    fireEvent.click(reopenedProvidersTab);
    const reopenedKindList = screen.getByRole("tablist", {
      name: "Provider kind",
    });
    expect(
      within(reopenedKindList).getByRole("tab", { name: "Provider Overrides" }),
    ).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("provider-overrides-panel")).toHaveAttribute(
      "data-active",
      "true",
    );
    expect(screen.queryByTestId("provider-connections-text")).toBeNull();
  });

  it("honors repeat nonce=1 deep links after kept-mounted close and isolates TagTaxonomyPanel from non-tags or invalid requestedTab updates", () => {
    const onClose = vi.fn();
    const buildModal = (overrides: Partial<SettingsModalProps> = {}) => (
      <TooltipProvider>
        <SettingsModal open={true} onClose={onClose} {...overrides} />
      </TooltipProvider>
    );

    const { rerender } = render(
      buildModal({
        requestedTab: { tab: "tags", taxonomyScope: "playthrough", nonce: 1 },
      }),
    );

    const initialTablist = screen.getByRole("tablist", {
      name: "Settings categories",
    });
    expect(
      within(initialTablist).getByRole("tab", { name: "Tags" }),
    ).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("tag-taxonomy-panel")).toHaveAttribute(
      "data-scope",
      "playthrough",
    );
    expect(screen.getByTestId("tag-taxonomy-panel")).toHaveAttribute(
      "data-nonce",
      "1",
    );

    // Non-tags and invalid requestedTab updates while Tags is mounted must not clobber TagTaxonomyPanel scope/nonce
    rerender(
      buildModal({
        requestedTab: { tab: "chat", nonce: 2 },
      }),
    );
    expect(
      within(initialTablist).getByRole("tab", { name: "Chat" }),
    ).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("tag-taxonomy-panel")).toHaveAttribute(
      "data-scope",
      "playthrough",
    );
    expect(screen.getByTestId("tag-taxonomy-panel")).toHaveAttribute(
      "data-nonce",
      "1",
    );

    rerender(
      buildModal({
        requestedTab: { tab: "__bogus__" as SettingsTab, nonce: 3 },
      }),
    );
    expect(screen.getByTestId("tag-taxonomy-panel")).toHaveAttribute(
      "data-scope",
      "playthrough",
    );
    expect(screen.getByTestId("tag-taxonomy-panel")).toHaveAttribute(
      "data-nonce",
      "1",
    );

    // Switch to Appearance, close (clearing requestedTab as useModalState.closeModal does),
    // then reopen with a fresh nonce=1 deep link to Tags with scope="character"
    fireEvent.click(
      within(initialTablist).getByRole("tab", { name: "Appearance" }),
    );
    rerender(buildModal({ open: false, requestedTab: undefined }));
    rerender(
      buildModal({
        open: true,
        requestedTab: { tab: "tags", taxonomyScope: "character", nonce: 1 },
      }),
    );

    const reopenedTablist = screen.getByRole("tablist", {
      name: "Settings categories",
    });
    expect(
      within(reopenedTablist).getByRole("tab", { name: "Tags" }),
    ).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("tag-taxonomy-panel")).toHaveAttribute(
      "data-scope",
      "character",
    );
    expect(screen.getByTestId("tag-taxonomy-panel")).toHaveAttribute(
      "data-nonce",
      "1",
    );
  });
});
