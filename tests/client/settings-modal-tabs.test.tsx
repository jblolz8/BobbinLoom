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
import type { TaxonomyScope } from "../../src/engine/tagTaxonomy";
import type { ProviderKind } from "../../src/schemas";
import {
  Tabs,
  type TabItem,
  type TabsVariant,
} from "../../src/client/components/base/Tabs/Tabs";
import {
  preferencesStore,
  resetPreferencesStore,
} from "../../src/client/stores/preferencesStore";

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

vi.mock(
  "../../src/client/components/settings/ProviderOverridesPanel",
  () => ({
    ProviderOverridesPanel: ({ active }: { active: boolean }) => (
      <div
        data-testid="provider-overrides-panel"
        data-active={String(active)}
      />
    ),
  }),
);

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

vi.mock(
  "../../src/client/components/settings/InterfaceSettingsPanel",
  () => ({
    InterfaceSettingsPanel: () => (
      <div data-testid="interface-settings-panel" />
    ),
  }),
);

vi.mock(
  "../../src/client/components/settings/AppearanceSettingsPanel",
  () => ({
    AppearanceSettingsPanel: () => (
      <div data-testid="appearance-settings-panel" />
    ),
  }),
);

vi.mock(
  "../../src/client/components/settings/FilesStorageSettingsPanel",
  () => ({
    FilesStorageSettingsPanel: () => (
      <div data-testid="storage-settings-panel" />
    ),
  }),
);

import { SettingsModal } from "../../src/client/components/modals/SettingsModal";

class MockResizeObserver {
  static instances: MockResizeObserver[] = [];

  readonly callback: ResizeObserverCallback;
  readonly observed: Element[] = [];
  disconnected = false;

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    MockResizeObserver.instances.push(this);
  }

  observe(target: Element): void {
    this.observed.push(target);
  }

  unobserve(): void {}

  disconnect(): void {
    this.disconnected = true;
  }

  static reset(): void {
    MockResizeObserver.instances = [];
  }

  static triggerAll(): void {
    for (const instance of MockResizeObserver.instances) {
      if (!instance.disconnected && instance.observed.length > 0) {
        instance.callback([], instance as unknown as ResizeObserver);
      }
    }
  }
}

function mockScrollMetrics(
  el: HTMLElement,
  metrics: {
    scrollWidth: number;
    clientWidth: number;
    scrollLeft?: number;
  },
): {
  setMetrics: (next: {
    scrollWidth?: number;
    clientWidth?: number;
    scrollLeft?: number;
  }) => void;
} {
  let scrollWidth = metrics.scrollWidth;
  let clientWidth = metrics.clientWidth;
  let scrollLeft = metrics.scrollLeft ?? 0;

  Object.defineProperty(el, "scrollWidth", {
    configurable: true,
    get: () => scrollWidth,
  });
  Object.defineProperty(el, "clientWidth", {
    configurable: true,
    get: () => clientWidth,
  });
  Object.defineProperty(el, "scrollLeft", {
    configurable: true,
    get: () => scrollLeft,
    set: (value: number) => {
      scrollLeft = value;
    },
  });

  return {
    setMetrics: (next) => {
      if (next.scrollWidth !== undefined) scrollWidth = next.scrollWidth;
      if (next.clientWidth !== undefined) clientWidth = next.clientWidth;
      if (next.scrollLeft !== undefined) scrollLeft = next.scrollLeft;
    },
  };
}

function createDeferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
} {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const SAMPLE_TABS: TabItem<string>[] = [
  { id: "t1", label: "First" },
  { id: "t2", label: "Second", disabled: true },
  { id: "t3", label: "Third" },
  { id: "t4", label: "Fourth" },
  { id: "t5", label: "Fifth" },
];

describe("Tabs scrollArrows, autoScrollActive, wheel, and keyboard navigation", () => {
  beforeEach(() => {
    MockResizeObserver.reset();
    vi.stubGlobal("ResizeObserver", MockResizeObserver);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    MockResizeObserver.reset();
  });

  it("renders zero extra DOM wrapper when scrollArrows is omitted/false or variant is sidebar", () => {
    const defaultRender = render(
      <Tabs tabs={SAMPLE_TABS} activeTab="t1" onChange={vi.fn()} />,
    );
    expect(
      defaultRender.container.querySelector(".base-tabs-scroll-shell"),
    ).toBeNull();
    expect(
      defaultRender.container.querySelector('[aria-label="Scroll tabs left"]'),
    ).toBeNull();
    expect(
      defaultRender.container.querySelector('[aria-label="Scroll tabs right"]'),
    ).toBeNull();
    expect(defaultRender.container.firstElementChild).toHaveAttribute(
      "role",
      "tablist",
    );
    defaultRender.unmount();

    const sidebarRender = render(
      <Tabs
        tabs={SAMPLE_TABS}
        activeTab="t1"
        onChange={vi.fn()}
        variant="sidebar"
        scrollArrows
      />,
    );
    expect(
      sidebarRender.container.querySelector(".base-tabs-scroll-shell"),
    ).toBeNull();
    expect(sidebarRender.container.firstElementChild).toHaveAttribute(
      "role",
      "tablist",
    );
  });

  it("wraps horizontal variants in .base-tabs-scroll-shell and shows arrows strictly on overflowing edges", () => {
    const horizontalVariants: TabsVariant[] = [
      "underline",
      "pill",
      "enclosed",
      "segmented",
    ];
    for (const variant of horizontalVariants) {
      const view = render(
        <Tabs
          tabs={SAMPLE_TABS}
          activeTab="t1"
          onChange={vi.fn()}
          variant={variant}
          scrollArrows
        />,
      );
      expect(
        view.container.querySelector(".base-tabs-scroll-shell"),
      ).not.toBeNull();
      view.unmount();
    }

    const { container, rerender } = render(
      <Tabs
        tabs={SAMPLE_TABS}
        activeTab="t1"
        onChange={vi.fn()}
        scrollArrows
        autoScrollActive={false}
      />,
    );

    const tablist = screen.getByRole("tablist");
    const leftBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Scroll tabs left"]',
    );
    const rightBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Scroll tabs right"]',
    );
    expect(leftBtn).not.toBeNull();
    expect(rightBtn).not.toBeNull();
    expect(leftBtn).toHaveAttribute("type", "button");
    expect(leftBtn).toHaveAttribute("tabindex", "-1");
    expect(rightBtn).toHaveAttribute("type", "button");
    expect(rightBtn).toHaveAttribute("tabindex", "-1");

    // Non-overflowing desktop state: both hidden
    const metrics = mockScrollMetrics(tablist, {
      scrollWidth: 400,
      clientWidth: 400,
      scrollLeft: 0,
    });
    act(() => {
      MockResizeObserver.triggerAll();
    });
    expect(leftBtn).toHaveAttribute("data-visible", "false");
    expect(leftBtn).toHaveAttribute("aria-hidden", "true");
    expect(rightBtn).toHaveAttribute("data-visible", "false");
    expect(rightBtn).toHaveAttribute("aria-hidden", "true");

    // Overflow at left edge (scrollLeft = 0): right visible, left hidden
    metrics.setMetrics({ scrollWidth: 800, clientWidth: 300, scrollLeft: 0 });
    act(() => {
      MockResizeObserver.triggerAll();
    });
    expect(leftBtn).toHaveAttribute("data-visible", "false");
    expect(leftBtn).toHaveAttribute("aria-hidden", "true");
    expect(rightBtn).toHaveAttribute("data-visible", "true");
    expect(rightBtn).not.toHaveAttribute("aria-hidden", "true");

    // Boundary: scrollLeft = 2 still hides left arrow (> 2 required)
    metrics.setMetrics({ scrollLeft: 2 });
    fireEvent.scroll(tablist);
    expect(leftBtn).toHaveAttribute("data-visible", "false");
    expect(rightBtn).toHaveAttribute("data-visible", "true");

    // Mid-scroll: both arrows visible
    metrics.setMetrics({ scrollLeft: 200 });
    fireEvent.scroll(tablist);
    expect(leftBtn).toHaveAttribute("data-visible", "true");
    expect(leftBtn).not.toHaveAttribute("aria-hidden", "true");
    expect(rightBtn).toHaveAttribute("data-visible", "true");
    expect(rightBtn).not.toHaveAttribute("aria-hidden", "true");

    // Near right edge (scrollWidth - clientWidth - 2 = 498): scrollLeft = 498 hides right arrow
    metrics.setMetrics({ scrollLeft: 498 });
    fireEvent.scroll(tablist);
    expect(leftBtn).toHaveAttribute("data-visible", "true");
    expect(rightBtn).toHaveAttribute("data-visible", "false");
    expect(rightBtn).toHaveAttribute("aria-hidden", "true");

    // Reactively recalculates when tabs prop shrinks to fit
    metrics.setMetrics({ scrollWidth: 280, clientWidth: 300, scrollLeft: 0 });
    rerender(
      <Tabs
        tabs={SAMPLE_TABS.slice(0, 2)}
        activeTab="t1"
        onChange={vi.fn()}
        scrollArrows
        autoScrollActive={false}
      />,
    );
    expect(leftBtn).toHaveAttribute("data-visible", "false");
    expect(rightBtn).toHaveAttribute("data-visible", "false");
  });

  it("scrolls by Math.max(140, Math.round(clientWidth * 0.6)) via scrollBy and falls back to scrollLeft mutation", () => {
    const { container } = render(
      <Tabs
        tabs={SAMPLE_TABS}
        activeTab="t1"
        onChange={vi.fn()}
        scrollArrows
        autoScrollActive={false}
      />,
    );
    const tablist = screen.getByRole("tablist");
    const leftBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Scroll tabs left"]',
    )!;
    const rightBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Scroll tabs right"]',
    )!;

    // 1. With scrollBy present: clientWidth = 300 -> step = 180
    const metrics = mockScrollMetrics(tablist, {
      scrollWidth: 900,
      clientWidth: 300,
      scrollLeft: 200,
    });
    const scrollBySpy = vi.fn();
    Object.defineProperty(tablist, "scrollBy", {
      configurable: true,
      writable: true,
      value: scrollBySpy,
    });
    act(() => {
      MockResizeObserver.triggerAll();
    });

    fireEvent.click(rightBtn);
    expect(scrollBySpy).toHaveBeenCalledWith({ left: 180, behavior: "smooth" });
    fireEvent.click(leftBtn);
    expect(scrollBySpy).toHaveBeenCalledWith({
      left: -180,
      behavior: "smooth",
    });

    // 2. Narrow width clamps minimum step to 140 & falls back when scrollBy is undefined
    metrics.setMetrics({ scrollWidth: 600, clientWidth: 150, scrollLeft: 100 });
    Object.defineProperty(tablist, "scrollBy", {
      configurable: true,
      writable: true,
      value: undefined,
    });
    act(() => {
      MockResizeObserver.triggerAll();
    });

    fireEvent.click(rightBtn);
    expect(tablist.scrollLeft).toBe(240);
    fireEvent.click(leftBtn);
    expect(tablist.scrollLeft).toBe(100);
  });

  it("falls back safely to window.resize when ResizeObserver is unavailable", () => {
    vi.stubGlobal("ResizeObserver", undefined);

    const { container } = render(
      <Tabs
        tabs={SAMPLE_TABS}
        activeTab="t1"
        onChange={vi.fn()}
        scrollArrows
        autoScrollActive={false}
      />,
    );
    const tablist = screen.getByRole("tablist");
    const rightBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Scroll tabs right"]',
    )!;

    const metrics = mockScrollMetrics(tablist, {
      scrollWidth: 700,
      clientWidth: 250,
      scrollLeft: 0,
    });
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
    expect(rightBtn).toHaveAttribute("data-visible", "true");

    metrics.setMetrics({ scrollWidth: 250, clientWidth: 250, scrollLeft: 0 });
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
    expect(rightBtn).toHaveAttribute("data-visible", "false");
  });

  it("auto-centers the active tab when autoScrollActive is active (defaulting to scrollArrows) and skips when false", () => {
    const { rerender } = render(
      <Tabs tabs={SAMPLE_TABS} activeTab="t1" onChange={vi.fn()} scrollArrows />,
    );
    const tablist = screen.getByRole("tablist");
    mockScrollMetrics(tablist, {
      scrollWidth: 900,
      clientWidth: 300,
      scrollLeft: 0,
    });

    const scrollToSpy = vi.fn((opts: ScrollToOptions) => {
      if (typeof opts.left === "number") {
        tablist.scrollLeft = opts.left;
      }
    });
    Object.defineProperty(tablist, "scrollTo", {
      configurable: true,
      writable: true,
      value: scrollToSpy,
    });

    const fifthTab = screen.getByRole("tab", { name: "Fifth" });
    Object.defineProperty(fifthTab, "offsetLeft", {
      configurable: true,
      value: 520,
    });
    Object.defineProperty(fifthTab, "offsetWidth", {
      configurable: true,
      value: 100,
    });

    // Activating t5 centers 520 + 50 - 150 = 420
    rerender(
      <Tabs tabs={SAMPLE_TABS} activeTab="t5" onChange={vi.fn()} scrollArrows />,
    );
    expect(scrollToSpy).toHaveBeenCalledWith({ left: 420, behavior: "smooth" });

    // Explicitly disabling autoScrollActive prevents scrolling on change
    scrollToSpy.mockClear();
    rerender(
      <Tabs
        tabs={SAMPLE_TABS}
        activeTab="t3"
        onChange={vi.fn()}
        scrollArrows
        autoScrollActive={false}
      />,
    );
    expect(scrollToSpy).not.toHaveBeenCalled();
  });

  it("preserves wheel-to-horizontal scrolling only on overflowing strips and supports Arrow/Home/End keyboard navigation", () => {
    const onChange = vi.fn();
    render(
      <Tabs
        tabs={SAMPLE_TABS}
        activeTab="t1"
        onChange={onChange}
        scrollArrows
        autoScrollActive={false}
      />,
    );
    const tablist = screen.getByRole("tablist");

    // 1. Non-overflowing strip ignores vertical wheel
    const metrics = mockScrollMetrics(tablist, {
      scrollWidth: 300,
      clientWidth: 300,
      scrollLeft: 0,
    });
    const nonOverflowWheel = new WheelEvent("wheel", {
      deltaY: 50,
      deltaX: 0,
      cancelable: true,
    });
    tablist.dispatchEvent(nonOverflowWheel);
    expect(nonOverflowWheel.defaultPrevented).toBe(false);
    expect(tablist.scrollLeft).toBe(0);

    // 2. Overflowing strip translates deltaY -> scrollLeft
    metrics.setMetrics({ scrollWidth: 700, clientWidth: 300, scrollLeft: 10 });
    const overflowWheel = new WheelEvent("wheel", {
      deltaY: 80,
      deltaX: 0,
      cancelable: true,
    });
    tablist.dispatchEvent(overflowWheel);
    expect(overflowWheel.defaultPrevented).toBe(true);
    expect(tablist.scrollLeft).toBe(90);

    // 3. Keyboard navigation: ArrowRight skips disabled t2 -> activates & focuses t3
    const firstTab = screen.getByRole("tab", { name: "First" });
    const thirdTab = screen.getByRole("tab", { name: "Third" });
    const fifthTab = screen.getByRole("tab", { name: "Fifth" });

    firstTab.focus();
    fireEvent.keyDown(firstTab, { key: "ArrowRight" });
    expect(onChange).toHaveBeenLastCalledWith("t3");
    expect(document.activeElement).toBe(thirdTab);

    // ArrowLeft from firstTab wraps to last enabled tab (t5)
    firstTab.focus();
    fireEvent.keyDown(firstTab, { key: "ArrowLeft" });
    expect(onChange).toHaveBeenLastCalledWith("t5");
    expect(document.activeElement).toBe(fifthTab);

    // Home jumps to first enabled tab (t1); End jumps to last enabled tab (t5)
    fireEvent.keyDown(fifthTab, { key: "Home" });
    expect(document.activeElement).toBe(firstTab);
    fireEvent.keyDown(firstTab, { key: "End" });
    expect(onChange).toHaveBeenLastCalledWith("t5");
    expect(document.activeElement).toBe(fifthTab);
  });

  it("renders empty and adversarial tab labels cleanly without crashing", () => {
    const empty = render(<Tabs tabs={[]} activeTab={null} onChange={vi.fn()} scrollArrows />);
    expect(empty.getByRole("tablist")).toBeInTheDocument();
    empty.unmount();

    const adversarial: TabItem<string>[] = [
      { id: "adv1", label: "%s %n 100% <script>alert(1)</script>", title: '"quotes" & \'apostrophes\'' },
      { id: "adv2", label: "🚀 Emoji & 日本語" },
    ];
    render(<Tabs tabs={adversarial} activeTab="adv1" onChange={vi.fn()} scrollArrows />);
    expect(
      screen.getByRole("tab", { name: "%s %n 100% <script>alert(1)</script>" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("tab", { name: "🚀 Emoji & 日本語" }),
    ).toBeInTheDocument();
  });
});

describe("SettingsModal Direction A layout, dirty indicator, flush, and session tab memory", () => {
  beforeEach(() => {
    resetPreferencesStore();
    promptFlushMock.mockReset().mockResolvedValue(undefined);
    promptHasSubDraftMock.mockReset().mockReturnValue(false);
    regexFlushMock.mockReset().mockResolvedValue(undefined);
    regexHasSubDraftMock.mockReset().mockReturnValue(false);
  });

  afterEach(() => {
    cleanup();
    resetPreferencesStore();
    vi.restoreAllMocks();
  });

  function renderSettingsModal(
    props: Partial<React.ComponentProps<typeof SettingsModal>> = {},
  ) {
    return render(
      <TooltipProvider>
        <SettingsModal open={true} onClose={vi.fn()} {...props} />
      </TooltipProvider>,
    );
  }

  it("renders Direction A header-anchored horizontal underline tabs outside Modal.Content with zero SideNav and compact labels/tooltips", () => {
    const { container } = renderSettingsModal();

    // Zero SideNav markup or split body
    expect(container.querySelector(".side-nav")).toBeNull();
    expect(container.querySelector(".side-nav-toolbar")).toBeNull();
    expect(container.querySelector(".side-nav-trigger")).toBeNull();
    expect(container.querySelector("#settings-category-nav")).toBeNull();
    expect(container.querySelector(".base-modal__body--split")).toBeNull();
    expect(container.querySelector(".base-modal__body--stack")).not.toBeNull();

    // Header-anchored horizontal underline tablist sits outside the scrolling Modal.Content
    const categoryTablist = screen.getByRole("tablist", {
      name: "Settings categories",
    });
    expect(categoryTablist).toHaveClass("base-tabs--underline");
    expect(
      categoryTablist.closest(".base-tabs-scroll-shell"),
    ).not.toBeNull();
    const modalContent = container.querySelector(".base-modal__content");
    expect(modalContent).not.toBeNull();
    expect(modalContent!.contains(categoryTablist)).toBe(false);

    // All 8 tabs with compact labels and preserved full accessible tooltips
    const tabs = within(categoryTablist).getAllByRole("tab");
    expect(tabs.map((t) => t.textContent)).toEqual([
      "Providers",
      "Prompts",
      "Regex",
      "Tags",
      "Chat",
      "Interface",
      "Appearance",
      "Storage",
    ]);
    expect(within(categoryTablist).getByRole("tab", { name: "Tags" })).toHaveAttribute(
      "title",
      "Tags & Taxonomy",
    );
    expect(within(categoryTablist).getByRole("tab", { name: "Storage" })).toHaveAttribute(
      "title",
      "Files & Storage",
    );

    // Providers segmented sub-tabs remain intact inside the Providers panel
    const providerKindTablist = screen.getByRole("tablist", {
      name: "Provider kind",
    });
    expect(providerKindTablist).toHaveClass("base-tabs--segmented");
    expect(
      within(providerKindTablist)
        .getAllByRole("tab")
        .map((t) => t.textContent),
    ).toEqual(["Text Providers", "Image Providers", "Provider Overrides"]);
  });

  it("displays an accessible dirty-dot badge on Providers when text or image draft is dirty and guards close via ConfirmModal", async () => {
    const onClose = vi.fn();
    renderSettingsModal({ onClose });

    const categoryTablist = screen.getByRole("tablist", {
      name: "Settings categories",
    });
    const providersTab = within(categoryTablist).getByRole("tab", {
      name: /Providers/i,
    });
    expect(
      within(providersTab).queryByTitle("Unsaved provider changes"),
    ).toBeNull();

    // Mark text provider dirty -> dot appears
    fireEvent.click(screen.getByRole("button", { name: "Mark text dirty" }));
    const dirtyDot = within(providersTab).getByTitle(
      "Unsaved provider changes",
    );
    expect(dirtyDot).toHaveAttribute("aria-label", "Unsaved changes");

    // Switching away to Chat keeps the dirty dot visible on Providers
    fireEvent.click(
      within(categoryTablist).getByRole("tab", { name: "Chat" }),
    );
    expect(screen.getByTestId("chat-settings-panel")).toBeInTheDocument();
    expect(
      within(providersTab).getByTitle("Unsaved provider changes"),
    ).toBeInTheDocument();

    // Attempting to close triggers ConfirmModal discard guard
    fireEvent.click(screen.getByRole("button", { name: "Close Settings" }));
    expect(screen.getByText("Discard unsaved changes?")).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    // Keep editing closes ConfirmModal and preserves modal
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(screen.queryByText("Discard unsaved changes?")).toBeNull();

    // Switch back to Providers, clean text, mark image dirty -> dot remains
    fireEvent.click(providersTab);
    fireEvent.click(screen.getByRole("button", { name: "Mark text clean" }));
    expect(
      within(providersTab).queryByTitle("Unsaved provider changes"),
    ).toBeNull();

    const providerKindTablist = screen.getByRole("tablist", {
      name: "Provider kind",
    });
    fireEvent.click(
      within(providerKindTablist).getByRole("tab", { name: "Image Providers" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Mark image dirty" }));
    expect(
      within(providersTab).getByTitle("Unsaved provider changes"),
    ).toBeInTheDocument();

    // Discard changes flushes pending saves and closes
    fireEvent.click(screen.getByRole("button", { name: "Close Settings" }));
    fireEvent.click(screen.getByRole("button", { name: "Discard changes" }));
    await waitFor(() => {
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  it("awaits pending save flush when leaving Prompts or Regex tabs and preserves lazy-mounted panels", async () => {
    const promptFlush = createDeferred<void>();
    promptFlushMock.mockReturnValueOnce(promptFlush.promise);
    const regexFlush = createDeferred<void>();
    regexFlushMock.mockReturnValueOnce(regexFlush.promise);

    renderSettingsModal();
    const categoryTablist = screen.getByRole("tablist", {
      name: "Settings categories",
    });

    // Prompts and Regex are not mounted until visited
    expect(screen.queryByTestId("prompt-editor-panel")).toBeNull();
    expect(screen.queryByTestId("regex-scripts-panel")).toBeNull();

    // Visit Prompts
    fireEvent.click(
      within(categoryTablist).getByRole("tab", { name: "Prompts" }),
    );
    expect(screen.getByTestId("prompt-editor-panel")).toHaveAttribute(
      "data-active",
      "true",
    );

    // Click Regex while Prompts has pending flush -> stays on Prompts until flush settles
    fireEvent.click(
      within(categoryTablist).getByRole("tab", { name: "Regex" }),
    );
    expect(promptFlushMock).toHaveBeenCalledTimes(1);
    expect(
      within(categoryTablist).getByRole("tab", { name: "Prompts" }),
    ).toHaveAttribute("aria-selected", "true");

    await act(async () => {
      promptFlush.resolve(undefined);
      await promptFlush.promise;
    });

    expect(
      within(categoryTablist).getByRole("tab", { name: "Regex" }),
    ).toHaveAttribute("aria-selected", "true");
    // Prompt panel stays mounted (hidden) after first visit
    expect(screen.getByTestId("prompt-editor-panel")).toHaveAttribute(
      "data-active",
      "false",
    );
    expect(screen.getByTestId("regex-scripts-panel")).toHaveAttribute(
      "data-active",
      "true",
    );

    // Click Chat while Regex has pending flush -> awaits regex flush first
    fireEvent.click(
      within(categoryTablist).getByRole("tab", { name: "Chat" }),
    );
    expect(regexFlushMock).toHaveBeenCalledTimes(1);
    expect(
      within(categoryTablist).getByRole("tab", { name: "Regex" }),
    ).toHaveAttribute("aria-selected", "true");

    await act(async () => {
      regexFlush.resolve(undefined);
      await regexFlush.promise;
    });
    expect(
      within(categoryTablist).getByRole("tab", { name: "Chat" }),
    ).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("chat-settings-panel")).toBeInTheDocument();
  });

  it("remembers last visited settingsTab and providerKind in transient client memory across unmount/remount without writing to disk, while letting requestedTab take precedence", () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    // 1. Open modal, switch to Image Providers, then switch to Appearance
    const firstOpen = renderSettingsModal();
    const providerKindTablist = screen.getByRole("tablist", {
      name: "Provider kind",
    });
    fireEvent.click(
      within(providerKindTablist).getByRole("tab", { name: "Image Providers" }),
    );
    expect(preferencesStore.getState().lastSettingsProviderKind).toBe("image");

    const categoryTablist = screen.getByRole("tablist", {
      name: "Settings categories",
    });
    fireEvent.click(
      within(categoryTablist).getByRole("tab", { name: "Appearance" }),
    );
    expect(preferencesStore.getState().lastSettingsTab).toBe("appearance");

    // Close & unmount (matching App.tsx behavior)
    firstOpen.unmount();

    // 2. Reopen without requestedTab -> opens directly on Appearance with zero flash/mount of Providers
    const secondOpen = renderSettingsModal();
    const secondCategoryList = screen.getByRole("tablist", {
      name: "Settings categories",
    });
    expect(
      within(secondCategoryList).getByRole("tab", { name: "Appearance" }),
    ).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("appearance-settings-panel")).toBeInTheDocument();
    expect(screen.queryByTestId("provider-connections-text")).toBeNull();
    expect(screen.queryByTestId("provider-connections-image")).toBeNull();

    // Switch to Providers -> opens directly on remembered Image Providers without mounting Text Providers
    fireEvent.click(
      within(secondCategoryList).getByRole("tab", { name: "Providers" }),
    );
    expect(screen.getByTestId("provider-connections-image")).toHaveAttribute(
      "data-active",
      "true",
    );
    expect(screen.queryByTestId("provider-connections-text")).toBeNull();

    // Switch to Provider Overrides and verify that is remembered across unmount/remount too
    const secondKindList = screen.getByRole("tablist", {
      name: "Provider kind",
    });
    fireEvent.click(
      within(secondKindList).getByRole("tab", { name: "Provider Overrides" }),
    );
    expect(preferencesStore.getState().lastSettingsProviderKind).toBe(
      "overrides",
    );
    secondOpen.unmount();

    // 3. Reopen with requestedTab deep link -> takes precedence immediately AND updates remembered tab
    const thirdOpen = renderSettingsModal({
      requestedTab: {
        tab: "tags",
        taxonomyScope: "playthrough",
        nonce: 1,
      },
    });
    const thirdCategoryList = screen.getByRole("tablist", {
      name: "Settings categories",
    });
    expect(
      within(thirdCategoryList).getByRole("tab", { name: "Tags" }),
    ).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("tag-taxonomy-panel")).toHaveAttribute(
      "data-scope",
      "playthrough",
    );
    expect(preferencesStore.getState().lastSettingsTab).toBe("tags");
    // Provider panel wasn't flashed or mounted on deep link
    expect(screen.queryByTestId("provider-overrides-panel")).toBeNull();
    thirdOpen.unmount();

    // 4. Subsequent normal reopen opens on Tags (updated by deep link) and remembers Provider Overrides
    const fourthOpen = renderSettingsModal();
    const fourthCategoryList = screen.getByRole("tablist", {
      name: "Settings categories",
    });
    expect(
      within(fourthCategoryList).getByRole("tab", { name: "Tags" }),
    ).toHaveAttribute("aria-selected", "true");
    fireEvent.click(
      within(fourthCategoryList).getByRole("tab", { name: "Providers" }),
    );
    expect(screen.getByTestId("provider-overrides-panel")).toHaveAttribute(
      "data-active",
      "true",
    );
    fourthOpen.unmount();

    // ADR-0003: zero server persistence calls for transient modal tab memory
    expect(fetchSpy).not.toHaveBeenCalled();

    // resetPreferencesStore resets session memory back to defaults
    resetPreferencesStore();
    expect(preferencesStore.getState().lastSettingsTab).toBe("provider");
    expect(preferencesStore.getState().lastSettingsProviderKind).toBe("text");
  });
});
