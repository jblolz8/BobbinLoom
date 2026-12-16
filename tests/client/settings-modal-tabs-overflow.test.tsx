import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type TabItem,
  Tabs,
  type TabsVariant,
} from "../../src/client/components/base/Tabs/Tabs";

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

function createPrng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function getScrollArrows(container: HTMLElement): {
  leftBtn: HTMLButtonElement;
  rightBtn: HTMLButtonElement;
} {
  const leftBtn = container.querySelector<HTMLButtonElement>(
    'button[aria-label="Scroll tabs left"]',
  );
  const rightBtn = container.querySelector<HTMLButtonElement>(
    'button[aria-label="Scroll tabs right"]',
  );
  if (!leftBtn || !rightBtn) {
    throw new Error("Expected both overflow scroll arrow buttons to exist");
  }
  return { leftBtn, rightBtn };
}

function assertArrowVisibility(
  btn: HTMLButtonElement,
  expectedVisible: boolean,
): void {
  expect(btn).toHaveAttribute(
    "data-visible",
    expectedVisible ? "true" : "false",
  );
  if (expectedVisible) {
    expect(btn).not.toHaveAttribute("aria-hidden");
  } else {
    expect(btn).toHaveAttribute("aria-hidden", "true");
  }
}

function spyOnAutoScrollMountGeometry(config: {
  scrollWidth: number;
  clientWidth: number;
  scrollLeft: number;
  containerLeft: number;
  containerWidth: number;
  activeTabLeft: number;
  activeTabWidth: number;
}) {
  const scrollWidthSpy = vi
    .spyOn(HTMLDivElement.prototype, "scrollWidth", "get")
    .mockImplementation(function (this: unknown) {
      return this instanceof HTMLDivElement &&
        this.getAttribute("role") === "tablist"
        ? config.scrollWidth
        : 0;
    });
  const clientWidthSpy = vi
    .spyOn(HTMLDivElement.prototype, "clientWidth", "get")
    .mockImplementation(function (this: unknown) {
      return this instanceof HTMLDivElement &&
        this.getAttribute("role") === "tablist"
        ? config.clientWidth
        : 0;
    });
  const scrollLeftSpy = vi
    .spyOn(HTMLDivElement.prototype, "scrollLeft", "get")
    .mockImplementation(function (this: unknown) {
      return this instanceof HTMLDivElement &&
        this.getAttribute("role") === "tablist"
        ? config.scrollLeft
        : 0;
    });
  const divRectSpy = vi
    .spyOn(HTMLDivElement.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: unknown) {
      return this instanceof HTMLDivElement &&
        this.getAttribute("role") === "tablist"
        ? new DOMRect(config.containerLeft, 0, config.containerWidth, 40)
        : new DOMRect(0, 0, 0, 0);
    });
  const btnRectSpy = vi
    .spyOn(HTMLButtonElement.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: unknown) {
      if (
        this instanceof HTMLButtonElement &&
        this.getAttribute("role") === "tab" &&
        this.getAttribute("aria-selected") === "true"
      ) {
        return new DOMRect(config.activeTabLeft, 0, config.activeTabWidth, 40);
      }
      return new DOMRect(0, 0, 0, 0);
    });
  const scrollToSpy = vi
    .spyOn(HTMLDivElement.prototype, "scrollTo")
    .mockImplementation(() => {});

  return {
    scrollToSpy,
    restore: () => {
      scrollWidthSpy.mockRestore();
      clientWidthSpy.mockRestore();
      scrollLeftSpy.mockRestore();
      divRectSpy.mockRestore();
      btnRectSpy.mockRestore();
      scrollToSpy.mockRestore();
    },
  };
}

function ControlledTabsHarness({
  tabs,
  initialActiveTab,
  onChangeSpy,
}: {
  tabs: TabItem<string>[];
  initialActiveTab: string;
  onChangeSpy: (tabId: string) => void;
}) {
  const [activeTab, setActiveTab] = useState<string>(initialActiveTab);
  return (
    <Tabs
      tabs={tabs}
      activeTab={activeTab}
      onChange={(nextId) => {
        onChangeSpy(nextId);
        setActiveTab(nextId);
      }}
    />
  );
}

const SAMPLE_TABS: TabItem<string>[] = [
  { id: "t1", label: "First" },
  { id: "t2", label: "Second", disabled: true },
  { id: "t3", label: "Third" },
  { id: "t4", label: "Fourth" },
  { id: "t5", label: "Fifth" },
];

describe("Tabs overflow geometry, auto-centering, wheel micro-soak, and keyboard bounds", () => {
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

  it.each<[number, number, number, boolean, boolean]>([
    [0, 0, 0, false, false],
    [302, 300, 0, false, false],
    [303, 300, 0, false, true],
    [800, 300, -10, false, true],
    [800, 300, 497.9, true, true],
  ])(
    "applies 2px overflow thresholds cleanly for scrollWidth=%i clientWidth=%i scrollLeft=%s",
    (scrollWidth, clientWidth, scrollLeft, expectedLeft, expectedRight) => {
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
      const { leftBtn, rightBtn } = getScrollArrows(container);

      mockScrollMetrics(tablist, { scrollWidth, clientWidth, scrollLeft });
      act(() => {
        MockResizeObserver.triggerAll();
      });

      assertArrowVisibility(leftBtn, expectedLeft);
      assertArrowVisibility(rightBtn, expectedRight);
    },
  );

  it("treats programmatic clicks on hidden overflow arrows as no-ops", () => {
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
    const { leftBtn, rightBtn } = getScrollArrows(container);

    mockScrollMetrics(tablist, {
      scrollWidth: 800,
      clientWidth: 300,
      scrollLeft: 0,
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

    assertArrowVisibility(leftBtn, false);
    assertArrowVisibility(rightBtn, true);

    fireEvent.click(leftBtn);
    expect(scrollBySpy).not.toHaveBeenCalled();
    expect(tablist.scrollLeft).toBe(0);
  });

  it("clears stale left overflow arrow when container shrinks to non-overflowing with residual scrollLeft > 2 (BUG-182)", () => {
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
    const { leftBtn, rightBtn } = getScrollArrows(container);

    const metrics = mockScrollMetrics(tablist, {
      scrollWidth: 900,
      clientWidth: 300,
      scrollLeft: 200,
    });
    act(() => {
      MockResizeObserver.triggerAll();
    });

    assertArrowVisibility(leftBtn, true);
    assertArrowVisibility(rightBtn, true);

    // Container widens / fractional-DPR shrinks so scrollWidth - clientWidth === 2 <= OVERFLOW_THRESHOLD_PX,
    // while residual scrollLeft remains > 2 before browser clamping settles.
    metrics.setMetrics({
      scrollWidth: 322,
      clientWidth: 320,
      scrollLeft: 2.5,
    });
    act(() => {
      MockResizeObserver.triggerAll();
    });

    assertArrowVisibility(leftBtn, false);
    assertArrowVisibility(rightBtn, false);
  });

  it("enforces wheel boundary clamping, deltaMode line scaling, horizontal pass-through, and a 600-step deterministic micro-soak", () => {
    // Part A: Exact wheel boundary cases on scrollWidth = 700, clientWidth = 300 (maxScroll = 400)
    const partAView = render(
      <Tabs
        tabs={SAMPLE_TABS}
        activeTab="t1"
        onChange={vi.fn()}
        scrollArrows
        autoScrollActive={false}
      />,
    );
    const tablistA = screen.getByRole("tablist");
    const { leftBtn: leftBtnA } = getScrollArrows(partAView.container);
    const metricsA = mockScrollMetrics(tablistA, {
      scrollWidth: 700,
      clientWidth: 300,
      scrollLeft: 0,
    });
    act(() => {
      MockResizeObserver.triggerAll();
    });
    assertArrowVisibility(leftBtnA, false);

    const boundaryCases: Array<{
      scrollLeft: number;
      deltaMode: number;
      deltaY: number;
      deltaX: number;
      expectedDefaultPrevented: boolean;
      expectedScrollLeft: number;
      expectedLeftVisibleAfter?: boolean;
    }> = [
      {
        scrollLeft: 10,
        deltaMode: 1,
        deltaY: 3,
        deltaX: 0,
        expectedDefaultPrevented: true,
        expectedScrollLeft: 100,
        expectedLeftVisibleAfter: true,
      },
      {
        scrollLeft: 50,
        deltaMode: 0,
        deltaY: -500,
        deltaX: 0,
        expectedDefaultPrevented: true,
        expectedScrollLeft: 0,
      },
      {
        scrollLeft: 350,
        deltaMode: 0,
        deltaY: 500,
        deltaX: 0,
        expectedDefaultPrevented: true,
        expectedScrollLeft: 400,
      },
      {
        scrollLeft: 100,
        deltaMode: 0,
        deltaY: 20,
        deltaX: 60,
        expectedDefaultPrevented: false,
        expectedScrollLeft: 100,
      },
      {
        scrollLeft: 100,
        deltaMode: 0,
        deltaY: 30,
        deltaX: -30,
        expectedDefaultPrevented: false,
        expectedScrollLeft: 100,
      },
      {
        scrollLeft: 100,
        deltaMode: 0,
        deltaY: 0,
        deltaX: 0,
        expectedDefaultPrevented: false,
        expectedScrollLeft: 100,
      },
    ];

    for (const c of boundaryCases) {
      metricsA.setMetrics({ scrollLeft: c.scrollLeft });
      const wheelEvent = new WheelEvent("wheel", {
        deltaMode: c.deltaMode,
        deltaY: c.deltaY,
        deltaX: c.deltaX,
        cancelable: true,
      });
      act(() => {
        tablistA.dispatchEvent(wheelEvent);
      });
      expect(wheelEvent.defaultPrevented).toBe(c.expectedDefaultPrevented);
      expect(tablistA.scrollLeft).toBe(c.expectedScrollLeft);
      if (c.expectedLeftVisibleAfter !== undefined) {
        assertArrowVisibility(leftBtnA, c.expectedLeftVisibleAfter);
      }
    }
    partAView.unmount();

    // Part B: 600-step deterministic micro-soak (seed = 1337, maxScroll = 900)
    const runSoak = (
      seed: number,
    ): {
      scrollLeft: number;
      leftVisible: string | null;
      rightVisible: string | null;
    } => {
      const rand = createPrng(seed);
      const view = render(
        <Tabs
          tabs={SAMPLE_TABS}
          activeTab="t1"
          onChange={vi.fn()}
          scrollArrows
          autoScrollActive={false}
        />,
      );
      try {
        const tablist = screen.getByRole("tablist");
        const { leftBtn, rightBtn } = getScrollArrows(view.container);
        mockScrollMetrics(tablist, {
          scrollWidth: 1200,
          clientWidth: 300,
          scrollLeft: 0,
        });
        act(() => {
          MockResizeObserver.triggerAll();
        });

        let expectedScrollLeft = 0;
        const lineSteps = [-2, -1, -0.5, 0.5, 1, 2];

        for (let step = 0; step < 600; step += 1) {
          const roll = rand();
          let deltaMode = 0;
          let deltaY = 0;
          let deltaX = 0;

          if (roll < 0.15) {
            // Horizontal-dominant or equal-magnitude pass-through (~15%)
            deltaMode = rand() < 0.35 ? 1 : 0;
            if (rand() < 0.35) {
              const mag =
                rand() < 0.2 ? 0 : Math.round((1 + rand() * 40) * 4) / 4;
              deltaY = mag === 0 ? 0 : rand() < 0.5 ? mag : -mag;
              deltaX = mag === 0 ? 0 : rand() < 0.5 ? mag : -mag;
            } else {
              deltaY = (rand() - 0.5) * 30;
              deltaX =
                (rand() < 0.5 ? 1 : -1) *
                (Math.abs(deltaY) + 0.5 + rand() * 40);
            }
          } else if (step < 140) {
            // Left-edge threshold oscillations near scrollLeft = 2
            deltaMode = rand() < 0.15 ? 1 : 0;
            if (deltaMode === 1) {
              deltaY = rand() < 0.5 ? -0.5 : 0.5;
            } else if (expectedScrollLeft > 6) {
              deltaY = -(1 + rand() * 5);
            } else {
              deltaY =
                (rand() < 0.5 ? -1 : 1) *
                (0.25 + Math.floor(rand() * 10) * 0.25);
            }
            deltaX = (rand() - 0.5) * Math.abs(deltaY) * 0.9;
          } else if (step < 280) {
            // Drive toward right edge and oscillate near scrollLeft = 898
            if (expectedScrollLeft < 890) {
              deltaMode = 1;
              deltaY = lineSteps[3 + Math.floor(rand() * 3)];
              deltaX = 0;
            } else {
              deltaMode = 0;
              if (expectedScrollLeft < 894) {
                deltaY = 1 + rand() * 5;
              } else {
                deltaY =
                  (rand() < 0.5 ? -1 : 1) *
                  (0.25 + Math.floor(rand() * 10) * 0.25);
              }
              deltaX = (rand() - 0.5) * Math.abs(deltaY) * 0.9;
            }
          } else {
            // Mixed fractional pixel deltas and line-mode deltas
            deltaMode = rand() < 0.35 ? 1 : 0;
            if (deltaMode === 1) {
              deltaY = lineSteps[Math.floor(rand() * lineSteps.length)];
            } else {
              const sign = rand() < 0.5 ? -1 : 1;
              deltaY = sign * (0.25 + rand() * 120);
            }
            deltaX = (rand() - 0.5) * Math.abs(deltaY) * 0.8;
          }

          const expectedIntercept = Math.abs(deltaY) > Math.abs(deltaX);
          if (expectedIntercept) {
            const scaledDelta = deltaMode === 1 ? deltaY * 30 : deltaY;
            expectedScrollLeft = Math.max(
              0,
              Math.min(900, expectedScrollLeft + scaledDelta),
            );
          }

          const wheelEvent = new WheelEvent("wheel", {
            deltaMode,
            deltaY,
            deltaX,
            cancelable: true,
          });
          act(() => {
            tablist.dispatchEvent(wheelEvent);
          });

          expect(wheelEvent.defaultPrevented).toBe(expectedIntercept);
          expect(Number.isFinite(tablist.scrollLeft)).toBe(true);
          expect(tablist.scrollLeft).toBeGreaterThanOrEqual(0);
          expect(tablist.scrollLeft).toBeLessThanOrEqual(900);
          expect(
            Math.abs(tablist.scrollLeft - expectedScrollLeft),
          ).toBeLessThan(1e-9);

          assertArrowVisibility(leftBtn, tablist.scrollLeft > 2);
          assertArrowVisibility(rightBtn, tablist.scrollLeft < 898);
        }

        return {
          scrollLeft: tablist.scrollLeft,
          leftVisible: leftBtn.getAttribute("data-visible"),
          rightVisible: rightBtn.getAttribute("data-visible"),
        };
      } finally {
        view.unmount();
      }
    };

    const firstRun = runSoak(1337);
    const secondRun = runSoak(1337);
    expect(firstRun).toStrictEqual(secondRun);
  });

  it("verifies scrollByDirection step crossover, throwing scrollBy clamping fallback, and sticky/fullWidth shell class delegation", () => {
    // Part A: clientWidth step crossover [120, 233, 234, 235, 480] -> [140, 140, 140, 141, 288]
    const viewAB = render(
      <Tabs
        tabs={SAMPLE_TABS}
        activeTab="t1"
        onChange={vi.fn()}
        scrollArrows
        autoScrollActive={false}
      />,
    );
    const tablistAB = screen.getByRole("tablist");
    const { leftBtn, rightBtn } = getScrollArrows(viewAB.container);
    const metrics = mockScrollMetrics(tablistAB, {
      scrollWidth: 1920,
      clientWidth: 120,
      scrollLeft: 200,
    });
    const scrollBySpy = vi.fn();
    Object.defineProperty(tablistAB, "scrollBy", {
      configurable: true,
      writable: true,
      value: scrollBySpy,
    });

    const widths = [120, 233, 234, 235, 480];
    const observedSteps: number[] = [];
    for (const width of widths) {
      scrollBySpy.mockClear();
      metrics.setMetrics({
        scrollWidth: 1920,
        clientWidth: width,
        scrollLeft: 200,
      });
      act(() => {
        MockResizeObserver.triggerAll();
      });
      fireEvent.click(rightBtn);
      expect(scrollBySpy).toHaveBeenCalledTimes(1);
      const callArg = scrollBySpy.mock.calls[0]?.[0] as
        | ScrollToOptions
        | undefined;
      expect(callArg?.behavior).toBe("smooth");
      observedSteps.push(callArg?.left ?? Number.NaN);
    }
    expect(observedSteps).toEqual([140, 140, 140, 141, 288]);

    // Part B: Throwing scrollBy fallback clamps strictly within [0, maxScroll]
    metrics.setMetrics({ scrollWidth: 500, clientWidth: 300, scrollLeft: 180 });
    Object.defineProperty(tablistAB, "scrollBy", {
      configurable: true,
      writable: true,
      value: () => {
        throw new Error("NotSupported");
      },
    });
    act(() => {
      MockResizeObserver.triggerAll();
    });

    expect(() => fireEvent.click(rightBtn)).not.toThrow();
    expect(tablistAB.scrollLeft).toBe(200);

    metrics.setMetrics({ scrollLeft: 50 });
    fireEvent.scroll(tablistAB);
    expect(() => fireEvent.click(leftBtn)).not.toThrow();
    expect(tablistAB.scrollLeft).toBe(0);
    viewAB.unmount();

    // Part C: sticky & fullWidth class delegation across shell and tablist
    const { container: shellContainer, rerender } = render(
      <Tabs
        tabs={SAMPLE_TABS}
        activeTab="t1"
        onChange={vi.fn()}
        scrollArrows
        sticky
        fullWidth
        className="custom-strip"
      />,
    );
    const shell = shellContainer.querySelector(".base-tabs-scroll-shell");
    expect(shell).not.toBeNull();
    expect(shell).toHaveClass(
      "base-tabs-scroll-shell--sticky",
      "base-tabs-scroll-shell--full-width",
    );
    const tablistC = screen.getByRole("tablist");
    expect(tablistC).toHaveClass("base-tabs--full-width", "custom-strip");
    expect(tablistC).not.toHaveClass("base-tabs--sticky");

    rerender(
      <Tabs
        tabs={SAMPLE_TABS}
        activeTab="t1"
        onChange={vi.fn()}
        scrollArrows={false}
        sticky
        fullWidth
        className="custom-strip"
      />,
    );
    expect(shellContainer.querySelector(".base-tabs-scroll-shell")).toBeNull();
    expect(screen.getByRole("tablist")).toHaveClass(
      "base-tabs--sticky",
      "base-tabs--full-width",
      "custom-strip",
    );

    const sidebarVariant: TabsVariant = "sidebar";
    rerender(
      <Tabs
        tabs={SAMPLE_TABS}
        activeTab="t1"
        onChange={vi.fn()}
        variant={sidebarVariant}
        scrollArrows
        sticky
      />,
    );
    expect(shellContainer.querySelector(".base-tabs-scroll-shell")).toBeNull();
    expect(screen.getByRole("tablist")).toHaveClass(
      "base-tabs--sticky",
      "base-tabs--sidebar",
    );
  });

  it("handles autoScrollActive initial-mount getBoundingClientRect centering, scrollArrows=false mode, clamping, throw fallback, sidebar isolation, and fixed-point stability", () => {
    // Part A: Initial mount getBoundingClientRect centering with prototype spies
    const mountSpies = spyOnAutoScrollMountGeometry({
      scrollWidth: 900,
      clientWidth: 300,
      scrollLeft: 100,
      containerLeft: 50,
      containerWidth: 300,
      activeTabLeft: 470,
      activeTabWidth: 100,
    });
    const partAView = render(
      <Tabs
        tabs={SAMPLE_TABS}
        activeTab="t5"
        onChange={vi.fn()}
        scrollArrows
      />,
    );
    try {
      expect(mountSpies.scrollToSpy).toHaveBeenCalledWith({
        left: 420,
        behavior: "smooth",
      });
    } finally {
      mountSpies.restore();
      partAView.unmount();
    }

    // Part B1: autoScrollActive without scrollArrows renders zero shell wrapper yet still centers t5
    const noArrowMountSpies = spyOnAutoScrollMountGeometry({
      scrollWidth: 900,
      clientWidth: 300,
      scrollLeft: 100,
      containerLeft: 50,
      containerWidth: 300,
      activeTabLeft: 470,
      activeTabWidth: 100,
    });
    const noArrowMountView = render(
      <Tabs
        tabs={SAMPLE_TABS}
        activeTab="t5"
        onChange={vi.fn()}
        autoScrollActive
        scrollArrows={false}
      />,
    );
    try {
      expect(
        noArrowMountView.container.querySelector(".base-tabs-scroll-shell"),
      ).toBeNull();
      expect(noArrowMountSpies.scrollToSpy).toHaveBeenCalledWith({
        left: 420,
        behavior: "smooth",
      });
    } finally {
      noArrowMountSpies.restore();
      noArrowMountView.unmount();
    }

    // Part B2-B3: Negative clamp to 0 and throwing scrollTo fallback clamping to maxScroll (600)
    const partBView = render(
      <Tabs
        tabs={SAMPLE_TABS}
        activeTab="t3"
        onChange={vi.fn()}
        autoScrollActive
        scrollArrows={false}
      />,
    );
    expect(
      partBView.container.querySelector(".base-tabs-scroll-shell"),
    ).toBeNull();
    const tablistB = screen.getByRole("tablist");
    const metricsB = mockScrollMetrics(tablistB, {
      scrollWidth: 900,
      clientWidth: 300,
      scrollLeft: 0,
    });
    const scrollToSpyB = vi.fn((opts: ScrollToOptions) => {
      if (typeof opts.left === "number") {
        tablistB.scrollLeft = opts.left;
      }
    });
    Object.defineProperty(tablistB, "scrollTo", {
      configurable: true,
      writable: true,
      value: scrollToSpyB,
    });
    Object.defineProperty(tablistB, "getBoundingClientRect", {
      configurable: true,
      value: () => new DOMRect(100, 0, 300, 40),
    });

    const firstTabB = screen.getByRole("tab", { name: "First" });
    Object.defineProperty(firstTabB, "getBoundingClientRect", {
      configurable: true,
      value: () => new DOMRect(110, 0, 60, 40),
    });
    const fifthTabB = screen.getByRole("tab", { name: "Fifth" });
    Object.defineProperty(fifthTabB, "getBoundingClientRect", {
      configurable: true,
      value: () => new DOMRect(720, 0, 120, 40),
    });

    // t1: 0 + (110 - 100) + 30 - 150 = -110 -> clamped strictly to 0
    partBView.rerender(
      <Tabs
        tabs={SAMPLE_TABS}
        activeTab="t1"
        onChange={vi.fn()}
        autoScrollActive
        scrollArrows={false}
      />,
    );
    expect(scrollToSpyB).toHaveBeenCalledWith({
      left: 0,
      behavior: "smooth",
    });

    // Throwing scrollTo fallback on t5: 100 + (720 - 100) + 60 - 150 = 630 -> clamped to 600
    metricsB.setMetrics({ scrollLeft: 100 });
    Object.defineProperty(tablistB, "scrollTo", {
      configurable: true,
      writable: true,
      value: () => {
        throw new Error("smooth unsupported");
      },
    });
    expect(() =>
      partBView.rerender(
        <Tabs
          tabs={SAMPLE_TABS}
          activeTab="t5"
          onChange={vi.fn()}
          autoScrollActive
          scrollArrows={false}
        />,
      ),
    ).not.toThrow();
    expect(tablistB.scrollLeft).toBe(600);
    partBView.unmount();

    // Part B4: sidebar variant never calls scrollTo even with autoScrollActive
    const sidebarSpies = spyOnAutoScrollMountGeometry({
      scrollWidth: 900,
      clientWidth: 300,
      scrollLeft: 0,
      containerLeft: 50,
      containerWidth: 300,
      activeTabLeft: 470,
      activeTabWidth: 100,
    });
    const sidebarView = render(
      <Tabs
        tabs={SAMPLE_TABS}
        activeTab="t5"
        onChange={vi.fn()}
        variant="sidebar"
        autoScrollActive
      />,
    );
    try {
      expect(sidebarSpies.scrollToSpy).not.toHaveBeenCalled();
    } finally {
      sidebarSpies.restore();
      sidebarView.unmount();
    }

    // Part C: 24-tab dynamic getBoundingClientRect jumps & 10-rerender fixed-point stability
    const twentyFourTabs: TabItem<string>[] = Array.from(
      { length: 24 },
      (_, idx) => ({
        id: `tab-${idx}`,
        label: `Tab ${idx}`,
      }),
    );
    const partCView = render(
      <Tabs
        tabs={twentyFourTabs}
        activeTab="tab-0"
        onChange={vi.fn()}
        scrollArrows
      />,
    );
    const tablistC = screen.getByRole("tablist");
    mockScrollMetrics(tablistC, {
      scrollWidth: 1920,
      clientWidth: 320,
      scrollLeft: 0,
    });
    Object.defineProperty(tablistC, "scrollTo", {
      configurable: true,
      writable: true,
      value: (opts: ScrollToOptions) => {
        if (typeof opts.left === "number") {
          tablistC.scrollLeft = opts.left;
        }
      },
    });
    Object.defineProperty(tablistC, "getBoundingClientRect", {
      configurable: true,
      value: () => new DOMRect(24.25, 0, 320, 40),
    });
    const tabButtonsC = screen.getAllByRole("tab");
    tabButtonsC.forEach((btn, index) => {
      Object.defineProperty(btn, "getBoundingClientRect", {
        configurable: true,
        value: () =>
          new DOMRect(24.25 + index * 80 - tablistC.scrollLeft, 0, 79, 40),
      });
    });

    const rand = createPrng(2026);
    let currentActiveTab = "tab-0";
    for (let jump = 0; jump < 20; jump += 1) {
      const idx = Math.floor(rand() * 24);
      currentActiveTab = `tab-${idx}`;
      partCView.rerender(
        <Tabs
          tabs={twentyFourTabs}
          activeTab={currentActiveTab}
          onChange={vi.fn()}
          scrollArrows
        />,
      );
      expect(Number.isFinite(tablistC.scrollLeft)).toBe(true);
      expect(Number.isInteger(tablistC.scrollLeft)).toBe(true);
      expect(tablistC.scrollLeft).toBeGreaterThanOrEqual(0);
      expect(tablistC.scrollLeft).toBeLessThanOrEqual(1600);
    }

    const fixedPointScrollLeft = tablistC.scrollLeft;
    for (let pass = 0; pass < 10; pass += 1) {
      partCView.rerender(
        <Tabs
          tabs={twentyFourTabs.map((t) => ({ ...t }))}
          activeTab={currentActiveTab}
          onChange={vi.fn()}
          scrollArrows
        />,
      );
      expect(tablistC.scrollLeft).toBe(fixedPointScrollLeft);
    }
    partCView.unmount();
  });

  it("auto-centers remembered active tab once when late-layout ResizeObserver settles without overriding subsequent manual scroll (BUG-181)", () => {
    const { container } = render(
      <Tabs
        tabs={SAMPLE_TABS}
        activeTab="t5"
        onChange={vi.fn()}
        scrollArrows
      />,
    );
    const tablist = screen.getByRole("tablist");
    const { leftBtn, rightBtn } = getScrollArrows(container);

    const metrics = mockScrollMetrics(tablist, {
      scrollWidth: 0,
      clientWidth: 0,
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

    expect(scrollToSpy).not.toHaveBeenCalled();
    assertArrowVisibility(leftBtn, false);
    assertArrowVisibility(rightBtn, false);

    // Late layout settles -> ResizeObserver reveals overflow and should center t5 once
    metrics.setMetrics({ scrollWidth: 900, clientWidth: 300, scrollLeft: 0 });
    act(() => {
      MockResizeObserver.triggerAll();
    });

    expect(scrollToSpy).toHaveBeenCalledWith({
      left: 420,
      behavior: "smooth",
    });
    expect(tablist.scrollLeft).toBe(420);
    assertArrowVisibility(leftBtn, true);
    assertArrowVisibility(rightBtn, true);

    // Subsequent manual scroll + resize must preserve user's manual scrollLeft
    metrics.setMetrics({ scrollLeft: 240 });
    fireEvent.scroll(tablist);
    metrics.setMetrics({ scrollWidth: 900, clientWidth: 320 });
    act(() => {
      MockResizeObserver.triggerAll();
    });

    expect(tablist.scrollLeft).toBe(240);
  });

  it("enforces keyboard navigation degenerate bounds, 24-tab disabled-hole wrap symmetry, allowReselect, and sidebar vertical isolation", () => {
    // 1. All-disabled 3-tab list
    const disabledChange = vi.fn();
    const allDisabledTabs: TabItem<string>[] = [
      { id: "a", label: "A", disabled: true },
      { id: "b", label: "B", disabled: true },
      { id: "c", label: "C", disabled: true },
    ];
    const allDisabledView = render(
      <Tabs
        tabs={allDisabledTabs}
        activeTab={null}
        onChange={disabledChange}
      />,
    );
    const firstDisabled = screen.getByRole("tab", { name: "A" });
    for (const key of ["ArrowRight", "ArrowLeft", "Home", "End"]) {
      const ev = new KeyboardEvent("keydown", {
        key,
        bubbles: true,
        cancelable: true,
      });
      act(() => {
        firstDisabled.dispatchEvent(ev);
      });
      expect(ev.defaultPrevented).toBe(false);
    }
    expect(disabledChange).not.toHaveBeenCalled();
    allDisabledView.unmount();

    // 2. Single-enabled list under allowReselect={false} and allowReselect={true}
    const singleTabs: TabItem<string>[] = [
      { id: "d1", label: "Disabled One", disabled: true },
      { id: "only", label: "Only Enabled" },
      { id: "d2", label: "Disabled Two", disabled: true },
    ];
    const singleChange = vi.fn();
    const singleView = render(
      <Tabs
        tabs={singleTabs}
        activeTab="only"
        onChange={singleChange}
        allowReselect={false}
      />,
    );
    const onlyBtn = screen.getByRole("tab", { name: "Only Enabled" });
    const d1Btn = screen.getByRole("tab", { name: "Disabled One" });

    fireEvent.click(onlyBtn);
    fireEvent.click(d1Btn);
    onlyBtn.focus();
    for (const key of ["ArrowRight", "ArrowLeft", "Home", "End"]) {
      fireEvent.keyDown(onlyBtn, { key });
    }
    for (const key of ["ArrowDown", "Enter"]) {
      const ev = new KeyboardEvent("keydown", {
        key,
        bubbles: true,
        cancelable: true,
      });
      act(() => {
        onlyBtn.dispatchEvent(ev);
      });
      expect(ev.defaultPrevented).toBe(false);
    }
    expect(singleChange).not.toHaveBeenCalled();

    singleView.rerender(
      <Tabs
        tabs={singleTabs}
        activeTab="only"
        onChange={singleChange}
        allowReselect
      />,
    );
    fireEvent.click(onlyBtn);
    expect(singleChange).toHaveBeenCalledTimes(1);
    expect(singleChange).toHaveBeenLastCalledWith("only");
    fireEvent.keyDown(onlyBtn, { key: "Home" });
    expect(singleChange).toHaveBeenCalledTimes(2);
    expect(singleChange).toHaveBeenLastCalledWith("only");
    fireEvent.keyDown(onlyBtn, { key: "ArrowRight" });
    expect(singleChange).toHaveBeenCalledTimes(3);
    expect(singleChange).toHaveBeenLastCalledWith("only");
    singleView.unmount();

    // 3. 24-tab controlled harness with disabled holes at tab-0, tab-5..7, tab-23 (19 enabled tabs)
    const disabledIndices = new Set([0, 5, 6, 7, 23]);
    const holeTabs: TabItem<string>[] = Array.from({ length: 24 }, (_, i) => ({
      id: `tab-${i}`,
      label: `Tab ${i}`,
      disabled: disabledIndices.has(i),
    }));
    const disabledIds = new Set(
      holeTabs.filter((t) => t.disabled).map((t) => t.id),
    );
    const enabledIds = holeTabs.filter((t) => !t.disabled).map((t) => t.id);

    const holeOnChange = vi.fn<(tabId: string) => void>();
    const holeView = render(
      <ControlledTabsHarness
        tabs={holeTabs}
        initialActiveTab="tab-1"
        onChangeSpy={holeOnChange}
      />,
    );

    const tabOneBtn = screen.getByRole("tab", { name: "Tab 1" });
    tabOneBtn.focus();

    const forwardVisited: string[] = [];
    for (let step = 0; step < enabledIds.length; step += 1) {
      const focused = document.activeElement;
      if (!(focused instanceof HTMLElement)) {
        throw new Error("Expected activeElement to be an HTMLElement");
      }
      fireEvent.keyDown(focused, { key: "ArrowRight" });
      const lastCall = holeOnChange.mock.calls.at(-1)?.[0];
      if (!lastCall) {
        throw new Error("Expected onChange to be called on ArrowRight");
      }
      expect(disabledIds.has(lastCall)).toBe(false);
      forwardVisited.push(lastCall);
      expect(document.activeElement).toBe(
        screen.getByRole("tab", {
          name: `Tab ${lastCall.replace("tab-", "")}`,
        }),
      );
    }
    expect(forwardVisited).toEqual([...enabledIds.slice(1), enabledIds[0]]);
    expect(document.activeElement).toBe(tabOneBtn);

    holeOnChange.mockClear();
    const backwardVisited: string[] = [];
    for (let step = 0; step < enabledIds.length; step += 1) {
      const focused = document.activeElement;
      if (!(focused instanceof HTMLElement)) {
        throw new Error("Expected activeElement to be an HTMLElement");
      }
      fireEvent.keyDown(focused, { key: "ArrowLeft" });
      const lastCall = holeOnChange.mock.calls.at(-1)?.[0];
      if (!lastCall) {
        throw new Error("Expected onChange to be called on ArrowLeft");
      }
      expect(disabledIds.has(lastCall)).toBe(false);
      backwardVisited.push(lastCall);
      expect(document.activeElement).toBe(
        screen.getByRole("tab", {
          name: `Tab ${lastCall.replace("tab-", "")}`,
        }),
      );
    }
    expect(backwardVisited).toEqual([
      ...enabledIds.slice(1).reverse(),
      enabledIds[0],
    ]);
    expect(document.activeElement).toBe(tabOneBtn);
    holeView.unmount();

    // 4. Sidebar aria-orientation="vertical" & horizontal key isolation
    const horizontalVariant: TabsVariant = "underline";
    const sidebarVariant: TabsVariant = "sidebar";
    const orientationChange = vi.fn();
    const orientationView = render(
      <Tabs
        tabs={SAMPLE_TABS}
        activeTab="t1"
        onChange={orientationChange}
        variant={horizontalVariant}
      />,
    );
    expect(screen.getByRole("tablist")).not.toHaveAttribute("aria-orientation");

    orientationView.rerender(
      <Tabs
        tabs={SAMPLE_TABS}
        activeTab="t1"
        onChange={orientationChange}
        variant={sidebarVariant}
      />,
    );
    expect(screen.getByRole("tablist")).toHaveAttribute(
      "aria-orientation",
      "vertical",
    );

    const sidebarFirstTab = screen.getByRole("tab", { name: "First" });
    sidebarFirstTab.focus();
    for (const key of ["ArrowRight", "ArrowLeft", "Home", "End"]) {
      const ev = new KeyboardEvent("keydown", {
        key,
        bubbles: true,
        cancelable: true,
      });
      act(() => {
        sidebarFirstTab.dispatchEvent(ev);
      });
      expect(ev.defaultPrevented).toBe(false);
    }
    expect(orientationChange).not.toHaveBeenCalled();
  });

  it("preserves manual horizontal scroll offset across tabs array identity and badge updates until activeTab changes", () => {
    const { rerender } = render(
      <Tabs tabs={SAMPLE_TABS} activeTab="t1" onChange={vi.fn()} scrollArrows />,
    );
    const tablist = screen.getByRole("tablist");
    const metrics = mockScrollMetrics(tablist, {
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

    // User manually scrolls to 240
    metrics.setMetrics({ scrollLeft: 240 });
    fireEvent.scroll(tablist);
    scrollToSpy.mockClear();

    // Parent rerenders with fresh tabs array (e.g., adding a dirty badge) while activeTab stays "t1"
    const badgedTabs: TabItem<string>[] = SAMPLE_TABS.map((t) =>
      t.id === "t1" ? { ...t, badge: <span>*</span> } : { ...t },
    );
    rerender(
      <Tabs tabs={badgedTabs} activeTab="t1" onChange={vi.fn()} scrollArrows />,
    );

    expect(scrollToSpy).not.toHaveBeenCalled();
    expect(tablist.scrollLeft).toBe(240);

    // Switching activeTab to "t5" still auto-centers "t5"
    rerender(
      <Tabs tabs={badgedTabs} activeTab="t5" onChange={vi.fn()} scrollArrows />,
    );
    expect(scrollToSpy).toHaveBeenCalledWith({
      left: 420,
      behavior: "smooth",
    });
    expect(tablist.scrollLeft).toBe(420);
  });

  it("passes through vertical wheel events on <=2px subpixel overflow and variant='sidebar'", () => {
    // 1. Horizontal strip with <= 2px subpixel rounding (302 - 300 === 2)
    const subpixelView = render(
      <Tabs
        tabs={SAMPLE_TABS}
        activeTab="t1"
        onChange={vi.fn()}
        scrollArrows
        autoScrollActive={false}
      />,
    );
    const subpixelTablist = screen.getByRole("tablist");
    mockScrollMetrics(subpixelTablist, {
      scrollWidth: 302,
      clientWidth: 300,
      scrollLeft: 0,
    });
    const subpixelWheel = new WheelEvent("wheel", {
      deltaY: 60,
      deltaX: 0,
      cancelable: true,
    });
    act(() => {
      subpixelTablist.dispatchEvent(subpixelWheel);
    });
    expect(subpixelWheel.defaultPrevented).toBe(false);
    expect(subpixelTablist.scrollLeft).toBe(0);
    subpixelView.unmount();

    // 2. Vertical sidebar variant never intercepts vertical wheel scrolling
    const sidebarView = render(
      <Tabs
        tabs={SAMPLE_TABS}
        activeTab="t1"
        onChange={vi.fn()}
        variant="sidebar"
      />,
    );
    const sidebarTablist = screen.getByRole("tablist");
    mockScrollMetrics(sidebarTablist, {
      scrollWidth: 220,
      clientWidth: 168,
      scrollLeft: 0,
    });
    const sidebarWheel = new WheelEvent("wheel", {
      deltaY: 60,
      deltaX: 0,
      cancelable: true,
    });
    act(() => {
      sidebarTablist.dispatchEvent(sidebarWheel);
    });
    expect(sidebarWheel.defaultPrevented).toBe(false);
    expect(sidebarTablist.scrollLeft).toBe(0);
    sidebarView.unmount();
  });

  it("prevents scroll arrow buttons from trapping focus under aria-hidden='true' at scroll edges", () => {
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
    const { rightBtn } = getScrollArrows(container);

    mockScrollMetrics(tablist, {
      scrollWidth: 500,
      clientWidth: 300,
      scrollLeft: 0,
    });
    Object.defineProperty(tablist, "scrollBy", {
      configurable: true,
      writable: true,
      value: (opts: ScrollToOptions) => {
        if (typeof opts.left === "number") {
          tablist.scrollLeft = Math.max(
            0,
            Math.min(200, tablist.scrollLeft + opts.left),
          );
        }
      },
    });
    act(() => {
      MockResizeObserver.triggerAll();
    });
    assertArrowVisibility(rightBtn, true);

    const firstTab = screen.getByRole("tab", { name: "First" });
    firstTab.focus();

    // Pointer mouseDown must preventDefault so clicking arrows never steals focus
    const mouseDownEvent = new MouseEvent("mousedown", {
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      rightBtn.dispatchEvent(mouseDownEvent);
    });
    expect(mouseDownEvent.defaultPrevented).toBe(true);

    // Even if rightBtn was programmatically focused before reaching the right edge,
    // transitioning to aria-hidden="true" blurs it cleanly.
    rightBtn.focus();
    fireEvent.click(rightBtn);
    fireEvent.click(rightBtn);

    assertArrowVisibility(rightBtn, false);
    expect(document.activeElement).not.toBe(rightBtn);
  });
});
