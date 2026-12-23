import { TooltipProvider } from "@radix-ui/react-tooltip";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { Profiler, type ProfilerOnRenderCallback } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_CHARACTER_FORMAT } from "../../src/engine/characterFormat";
import type { CharacterTemplate, LorebookSummary } from "../../src/schemas";

const mockUpdateCharacter = vi.fn();
const mockCreateCharacter = vi.fn();
const mockDownloadCharacterExport = vi.fn();
const mockDownloadCharacterCcv2Export = vi.fn();
const mockListLorebooks = vi.fn<() => Promise<LorebookSummary[]>>();
const mockGetBrainstormSession = vi.fn();
const mockSaveBrainstormSession = vi.fn();
const mockClearBrainstormSession = vi.fn();
const mockGetBrainstormSettings = vi.fn();
const mockSetBrainstormSettings = vi.fn();

vi.mock("../../src/client/api", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../src/client/api")>();
  return {
    ...actual,
    updateCharacter: (...args: unknown[]) => mockUpdateCharacter(...args),
    createCharacter: (...args: unknown[]) => mockCreateCharacter(...args),
    downloadCharacterExport: (...args: unknown[]) =>
      mockDownloadCharacterExport(...args),
    downloadCharacterCcv2Export: (...args: unknown[]) =>
      mockDownloadCharacterCcv2Export(...args),
    listLorebooks: () => mockListLorebooks(),
    getBrainstormSession: (...args: unknown[]) =>
      mockGetBrainstormSession(...args),
    saveBrainstormSession: (...args: unknown[]) =>
      mockSaveBrainstormSession(...args),
    clearBrainstormSession: (...args: unknown[]) =>
      mockClearBrainstormSession(...args),
    getBrainstormSettings: () => mockGetBrainstormSettings(),
    setBrainstormSettings: (...args: unknown[]) =>
      mockSetBrainstormSettings(...args),
    listProviderConnections: vi.fn(async () => ({
      activeTextProviderId: "txt_1",
      activeImageProviderId: "",
      connections: [],
      warnings: [],
    })),
  };
});

import { CharacterEditor } from "../../src/client/components/library/editor/character";

const EXPECTED_STICKY_ASIDE_TOP =
  "calc(var(--editor-header-h, 58px) + 0.95rem)";
const EXPECTED_STICKY_ASIDE_HEIGHT =
  "max(240px, calc(100dvh - var(--editor-header-h, 58px) - 5.25rem))";
const EXPECTED_STICKY_ASIDE_MODAL_HEIGHT =
  "max(240px, calc(max(80dvh, min(90dvh, 680px)) - var(--editor-header-h, 58px) - 7.5rem))";

const originalResizeObserverDescriptor = Object.getOwnPropertyDescriptor(
  globalThis,
  "ResizeObserver",
);
const originalRafDescriptor = Object.getOwnPropertyDescriptor(
  window,
  "requestAnimationFrame",
);
const originalScrollIntoViewDescriptor = Object.getOwnPropertyDescriptor(
  Element.prototype,
  "scrollIntoView",
);
const originalGetBoundingClientRectDescriptor = Object.getOwnPropertyDescriptor(
  Element.prototype,
  "getBoundingClientRect",
);

function restoreDescriptor(
  target: object,
  key: PropertyKey,
  descriptor: PropertyDescriptor | undefined,
) {
  if (descriptor) {
    Object.defineProperty(target, key, descriptor);
  } else {
    delete (target as Record<PropertyKey, unknown>)[key];
  }
}

type MockResizeObserverEntry = {
  borderBoxSize?: Array<{ blockSize: number }>;
  contentRect?: { height: number };
};

class MockResizeObserver {
  static instances: MockResizeObserver[] = [];

  readonly observed: Element[] = [];
  readonly disconnect = vi.fn();
  readonly unobserve = vi.fn();
  private readonly callback: (
    entries: MockResizeObserverEntry[],
    observer: ResizeObserver,
  ) => void;

  constructor(
    callback: (
      entries: MockResizeObserverEntry[],
      observer: ResizeObserver,
    ) => void,
  ) {
    this.callback = callback;
    MockResizeObserver.instances.push(this);
  }

  observe(target: Element) {
    this.observed.push(target);
  }

  trigger(entries: MockResizeObserverEntry[]) {
    this.callback(entries, this as unknown as ResizeObserver);
  }

  static reset() {
    MockResizeObserver.instances = [];
  }

  static forTarget(target: Element): MockResizeObserver[] {
    return MockResizeObserver.instances.filter((instance) =>
      instance.observed.includes(target),
    );
  }

  static activeCountFor(target: Element): number {
    return MockResizeObserver.forTarget(target).filter(
      (instance) => instance.disconnect.mock.calls.length === 0,
    ).length;
  }
}

function installMockResizeObserver() {
  MockResizeObserver.reset();
  Object.defineProperty(globalThis, "ResizeObserver", {
    configurable: true,
    writable: true,
    value: MockResizeObserver,
  });
}

function defineOffsetHeight(el: HTMLElement, getter: () => number) {
  Object.defineProperty(el, "offsetHeight", {
    configurable: true,
    get: getter,
  });
}

function makeTemplate(
  overrides: Partial<CharacterTemplate> = {},
): CharacterTemplate {
  return {
    id: "char_sticky",
    name: "Aria",
    version: 1,
    content: "[Species]: Elf\n\n[Body]\n- Height: 5'6\"",
    summary: "",
    startingClothing: [],
    ...overrides,
  };
}

function renderEditor(
  template: CharacterTemplate,
  onRender?: ProfilerOnRenderCallback,
) {
  const editor = (
    <CharacterEditor
      template={template}
      allLibraryTags={[]}
      taxonomyConfig={null}
      presetOptions={[]}
      targetFormatId={null}
      onTargetFormatChange={vi.fn()}
      targetFormat={DEFAULT_CHARACTER_FORMAT}
      convertLoading={false}
      onRequestConvert={vi.fn()}
      onRequestReformat={vi.fn()}
      onRequestDelete={vi.fn()}
      onTemplateUpdated={vi.fn()}
      onSaved={vi.fn(async () => {})}
      onClose={vi.fn()}
    />
  );

  return render(
    <TooltipProvider>
      {onRender ? (
        <Profiler id="char-editor" onRender={onRender}>
          {editor}
        </Profiler>
      ) : (
        editor
      )}
    </TooltipProvider>,
  );
}

async function flushMicrotasks() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function makeRect(top: number): DOMRect {
  return {
    x: 0,
    y: top,
    top,
    left: 0,
    right: 400,
    bottom: top + 100,
    width: 400,
    height: 100,
    toJSON: () => ({}),
  } as DOMRect;
}

type SoakFrame = {
  offsetHeight: number;
  entries: MockResizeObserverEntry[];
};

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function generateSoakFrames(seed: number): SoakFrame[] {
  const rng = mulberry32(seed);
  const invalidValues = [0, -5, Number.NaN, Number.POSITIVE_INFINITY];
  const frames: SoakFrame[] = [];
  let prevValidHeight = 64;

  for (let i = 0; i < 200; i++) {
    if (i === 150) {
      prevValidHeight = 10000;
      frames.push({
        offsetHeight: 10000,
        entries: [{ borderBoxSize: [{ blockSize: 10000 }] }],
      });
      continue;
    }
    if (i === 199) {
      prevValidHeight = 58.0;
      frames.push({
        offsetHeight: 58,
        entries: [{ borderBoxSize: [{ blockSize: 58.0 }] }],
      });
      continue;
    }

    const bucket = rng();
    const shapeRoll = rng();

    let candidate: number;
    let isInvalid = false;
    if (bucket < 0.1) {
      isInvalid = true;
      candidate = invalidValues[Math.floor(rng() * invalidValues.length)]!;
    } else if (bucket < 0.2) {
      candidate = 2400 + rng() * 7600;
    } else if (bucket < 0.35) {
      candidate = prevValidHeight;
    } else {
      candidate = 44 + rng() * 136;
    }

    if (!isInvalid && Number.isFinite(candidate) && candidate > 0) {
      prevValidHeight = candidate;
    }

    if (shapeRoll < 0.45) {
      frames.push({
        offsetHeight: isInvalid ? 0 : Math.max(0, Math.round(candidate * 0.8)),
        entries: [{ borderBoxSize: [{ blockSize: candidate }] }],
      });
    } else if (shapeRoll < 0.75) {
      frames.push({
        offsetHeight: isInvalid ? 0 : candidate,
        entries: [
          {
            borderBoxSize: undefined,
            contentRect: { height: isInvalid ? candidate : 60 },
          },
        ],
      });
    } else {
      frames.push({
        offsetHeight: 0,
        entries: [
          { borderBoxSize: undefined, contentRect: { height: candidate } },
        ],
      });
    }
  }

  return frames;
}

function oracleWrites(initialHeight: number, frames: SoakFrame[]): string[] {
  let lastWritten: number | null =
    Number.isFinite(initialHeight) && initialHeight > 0
      ? Math.ceil(initialHeight)
      : null;
  const writes: string[] = [];

  for (const frame of frames) {
    const entry = frame.entries[0];
    const borderBox = entry?.borderBoxSize?.[0];
    const observedHeight =
      borderBox?.blockSize ??
      (frame.offsetHeight > 0
        ? frame.offsetHeight
        : entry?.contentRect?.height);
    const raw =
      observedHeight !== undefined &&
      Number.isFinite(observedHeight) &&
      observedHeight > 0
        ? observedHeight
        : frame.offsetHeight;
    if (!Number.isFinite(raw) || raw <= 0) continue;
    const next = Math.ceil(raw);
    if (next !== lastWritten) {
      lastWritten = next;
      writes.push(`${next}px`);
    }
  }

  return writes;
}

function expectDialogOutsideCard(cardEl: HTMLElement, dialog: HTMLElement) {
  expect(cardEl.contains(dialog)).toBe(false);
  expect(dialog.closest(".base-card--full-width")).toBeNull();
}

beforeEach(() => {
  vi.clearAllMocks();
  MockResizeObserver.reset();
  mockListLorebooks.mockResolvedValue([]);
  mockUpdateCharacter.mockImplementation(async (id: string, patch: unknown) => ({
    id,
    name: "Aria",
    version: 1,
    content: "Sheet",
    summary: "",
    startingClothing: [],
    ...(patch as Record<string, unknown>),
  }));
  mockDownloadCharacterExport.mockResolvedValue("webp");
  mockDownloadCharacterCcv2Export.mockResolvedValue("png");
  mockGetBrainstormSession.mockResolvedValue(null);
  mockSaveBrainstormSession.mockResolvedValue({ messages: [] });
  mockClearBrainstormSession.mockResolvedValue(undefined);
  mockGetBrainstormSettings.mockResolvedValue({
    includeOriginalCard: false,
    textProviderId: null,
    allowNewSections: true,
    confirmReset: true,
  });
  mockSetBrainstormSettings.mockImplementation(
    async (patch: Record<string, unknown>) => ({
      includeOriginalCard: false,
      textProviderId: null,
      allowNewSections: true,
      confirmReset: true,
      ...patch,
    }),
  );
});

afterEach(() => {
  cleanup();
  restoreDescriptor(
    globalThis,
    "ResizeObserver",
    originalResizeObserverDescriptor,
  );
  restoreDescriptor(window, "requestAnimationFrame", originalRafDescriptor);
  restoreDescriptor(
    Element.prototype,
    "scrollIntoView",
    originalScrollIntoViewDescriptor,
  );
  restoreDescriptor(
    Element.prototype,
    "getBoundingClientRect",
    originalGetBoundingClientRectDescriptor,
  );
  MockResizeObserver.reset();
});

describe("CharacterEditor sticky layout, ResizeObserver & modal containment", () => {
  it("gates ResizeObserver on aiBrainstormOpen, writes --editor-header-h directly with fallback chain & dedup without re-rendering, guards invalid heights, and preserves max(240px, ...) floors", async () => {
    // Arrange
    installMockResizeObserver();
    const onRender = vi.fn<ProfilerOnRenderCallback>();
    const { container } = renderEditor(makeTemplate(), onRender);
    await flushMicrotasks();

    const headerEl = container.querySelector(
      "header.base-header--panel",
    ) as HTMLElement;
    const bodyEl = container.querySelector(
      ".base-card__body",
    ) as HTMLDivElement;
    expect(headerEl).not.toBeNull();
    expect(bodyEl).not.toBeNull();

    let mockOffsetHeight = 64;
    defineOffsetHeight(headerEl, () => mockOffsetHeight);

    // Closed assertions: no observer attached to header and static workspace CSS formulas are mounted.
    expect(MockResizeObserver.forTarget(headerEl)).toHaveLength(0);
    expect(bodyEl.style.getPropertyValue("--editor-header-h")).toBe("");
    expect(bodyEl.style.getPropertyValue("--sticky-aside-top")).toBe(
      EXPECTED_STICKY_ASIDE_TOP,
    );
    expect(bodyEl.style.getPropertyValue("--sticky-aside-height")).toBe(
      EXPECTED_STICKY_ASIDE_HEIGHT,
    );
    expect(bodyEl.style.getPropertyValue("--sticky-aside-height")).toContain(
      "max(240px,",
    );
    expect(bodyEl.style.getPropertyValue("--sticky-aside-modal-height")).toBe(
      EXPECTED_STICKY_ASIDE_MODAL_HEIGHT,
    );
    expect(
      bodyEl.style.getPropertyValue("--sticky-aside-modal-height"),
    ).toContain("max(240px,");

    // Act: open AI Assistant
    const aiToggle = screen.getByRole("button", { name: /AI Assistant/i });
    fireEvent.click(aiToggle);
    await flushMicrotasks();

    const headerObservers = MockResizeObserver.forTarget(headerEl);
    expect(headerObservers).toHaveLength(1);
    const observer = headerObservers[0]!;
    expect(observer.observed).toEqual([headerEl]);
    expect(bodyEl.style.getPropertyValue("--editor-header-h")).toBe("64px");

    const setPropertySpy = vi.spyOn(bodyEl.style, "setProperty");
    const commitsAfterOpen = onRender.mock.calls.length;

    try {
      // borderBoxSize takes precedence over contentRect and rounds up via Math.ceil.
      act(() => {
        observer.trigger([
          { borderBoxSize: [{ blockSize: 73.2 }], contentRect: { height: 60 } },
        ]);
      });
      expect(bodyEl.style.getPropertyValue("--editor-header-h")).toBe("74px");
      expect(setPropertySpy).toHaveBeenCalledTimes(1);

      // Same ceil bucket (73.9 -> 74) deduplicates with no extra DOM write.
      act(() => {
        observer.trigger([{ borderBoxSize: [{ blockSize: 73.9 }] }]);
      });
      expect(bodyEl.style.getPropertyValue("--editor-header-h")).toBe("74px");
      expect(setPropertySpy).toHaveBeenCalledTimes(1);

      // Absent borderBoxSize falls back to headerEl.offsetHeight before contentRect.
      mockOffsetHeight = 82;
      act(() => {
        observer.trigger([
          { borderBoxSize: undefined, contentRect: { height: 60 } },
        ]);
      });
      expect(bodyEl.style.getPropertyValue("--editor-header-h")).toBe("82px");
      expect(setPropertySpy).toHaveBeenCalledTimes(2);

      // Empty borderBoxSize + offsetHeight === 0 falls back to contentRect.height.
      mockOffsetHeight = 0;
      act(() => {
        observer.trigger([
          { borderBoxSize: [], contentRect: { height: 64.1 } },
        ]);
      });
      expect(bodyEl.style.getPropertyValue("--editor-header-h")).toBe("65px");
      expect(setPropertySpy).toHaveBeenCalledTimes(3);

      // measure(0) rejects non-positive observed height and falls back to offsetHeight.
      mockOffsetHeight = 91;
      act(() => {
        observer.trigger([
          { borderBoxSize: [{ blockSize: 0 }], contentRect: { height: 60 } },
        ]);
      });
      expect(bodyEl.style.getPropertyValue("--editor-header-h")).toBe("91px");
      expect(setPropertySpy).toHaveBeenCalledTimes(4);

      // Invalid heights with offsetHeight === 0 produce zero writes and preserve last valid value.
      mockOffsetHeight = 0;
      const invalidBatches: MockResizeObserverEntry[][] = [
        [],
        [{ borderBoxSize: [{ blockSize: 0 }] }],
        [{ borderBoxSize: [{ blockSize: -0 }] }],
        [{ borderBoxSize: [{ blockSize: -24 }] }],
        [{ borderBoxSize: [{ blockSize: Number.NaN }] }],
        [{ borderBoxSize: [{ blockSize: Number.POSITIVE_INFINITY }] }],
        [{ borderBoxSize: [{ blockSize: Number.NEGATIVE_INFINITY }] }],
      ];
      act(() => {
        for (const entries of invalidBatches) {
          observer.trigger(entries);
        }
      });
      expect(setPropertySpy).toHaveBeenCalledTimes(4);
      expect(bodyEl.style.getPropertyValue("--editor-header-h")).toBe("91px");

      // Huge header height writes cleanly while height formulas retain their max(240px, ...) floors.
      act(() => {
        observer.trigger([{ borderBoxSize: [{ blockSize: 10000 }] }]);
      });
      expect(bodyEl.style.getPropertyValue("--editor-header-h")).toBe(
        "10000px",
      );
      expect(setPropertySpy).toHaveBeenCalledTimes(5);
      expect(bodyEl.style.getPropertyValue("--sticky-aside-height")).toBe(
        EXPECTED_STICKY_ASIDE_HEIGHT,
      );
      expect(bodyEl.style.getPropertyValue("--sticky-aside-modal-height")).toBe(
        EXPECTED_STICKY_ASIDE_MODAL_HEIGHT,
      );

      // Zero React re-renders across every ResizeObserver notification.
      expect(onRender.mock.calls.length).toBe(commitsAfterOpen);
    } finally {
      setPropertySpy.mockRestore();
    }

    // Closing AI Assistant disconnects the observer cleanly.
    fireEvent.click(aiToggle);
    expect(observer.disconnect).toHaveBeenCalledTimes(1);
  });

  it("falls back gracefully when ResizeObserver is undefined and disconnects cleanly on unmount", async () => {
    // Sub-case A: missing ResizeObserver global
    Object.defineProperty(globalThis, "ResizeObserver", {
      configurable: true,
      writable: true,
      value: undefined,
    });

    const first = renderEditor(makeTemplate({ id: "char_no_ro" }));
    await flushMicrotasks();

    const headerEl = first.container.querySelector(
      "header.base-header--panel",
    ) as HTMLElement;
    const bodyEl = first.container.querySelector(
      ".base-card__body",
    ) as HTMLDivElement;

    let mockOffsetHeight = 68;
    defineOffsetHeight(headerEl, () => mockOffsetHeight);

    const toggleA = screen.getByRole("button", { name: /AI Assistant/i });
    expect(() => fireEvent.click(toggleA)).not.toThrow();
    expect(bodyEl.style.getPropertyValue("--editor-header-h")).toBe("68px");

    fireEvent.click(toggleA);
    mockOffsetHeight = 0;
    expect(() => fireEvent.click(toggleA)).not.toThrow();
    expect(bodyEl.style.getPropertyValue("--editor-header-h")).toBe("68px");

    first.unmount();

    // Sub-case B: active header observer disconnects when unmounted while open
    installMockResizeObserver();
    const second = renderEditor(makeTemplate({ id: "char_unmount" }));
    await flushMicrotasks();

    const secondHeaderEl = second.container.querySelector(
      "header.base-header--panel",
    ) as HTMLElement;
    expect(MockResizeObserver.forTarget(secondHeaderEl)).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: /AI Assistant/i }));
    const headerObservers = MockResizeObserver.forTarget(secondHeaderEl);
    expect(headerObservers).toHaveLength(1);
    const observer = headerObservers[0]!;
    expect(observer.disconnect).toHaveBeenCalledTimes(0);

    second.unmount();
    expect(observer.disconnect).toHaveBeenCalledTimes(1);
  });

  it("deterministic 200-step ResizeObserver soak & 4-cycle open/close churn leaks zero observers and preserves write invariants", async () => {
    installMockResizeObserver();
    const frames = generateSoakFrames(1337);
    const expectedWrites = oracleWrites(64, frames);

    const runSoak = async (): Promise<string[]> => {
      MockResizeObserver.reset();
      const onRender = vi.fn<ProfilerOnRenderCallback>();
      const rendered = renderEditor(makeTemplate(), onRender);
      await flushMicrotasks();

      const headerEl = rendered.container.querySelector(
        "header.base-header--panel",
      ) as HTMLElement;
      const bodyEl = rendered.container.querySelector(
        ".base-card__body",
      ) as HTMLDivElement;
      let mockOffsetHeight = 64;
      defineOffsetHeight(headerEl, () => mockOffsetHeight);

      fireEvent.click(screen.getByRole("button", { name: /AI Assistant/i }));
      await flushMicrotasks();

      const headerObservers = MockResizeObserver.forTarget(headerEl);
      expect(headerObservers).toHaveLength(1);
      const observer = headerObservers[0]!;
      const setPropertySpy = vi.spyOn(bodyEl.style, "setProperty");
      const commitsAfterOpen = onRender.mock.calls.length;

      try {
        act(() => {
          for (const frame of frames) {
            mockOffsetHeight = frame.offsetHeight;
            observer.trigger(frame.entries);
          }
        });

        expect(onRender.mock.calls.length).toBe(commitsAfterOpen);
        expect(bodyEl.style.getPropertyValue("--editor-header-h")).toBe("58px");

        return setPropertySpy.mock.calls
          .filter(([prop]) => prop === "--editor-header-h")
          .map(([, value]) => String(value));
      } finally {
        setPropertySpy.mockRestore();
        rendered.unmount();
      }
    };

    const firstRunWrites = await runSoak();
    expect(firstRunWrites).toEqual(expectedWrites);
    expect(firstRunWrites).toContain("10000px");
    expect(firstRunWrites[firstRunWrites.length - 1]).toBe("58px");
    for (const value of firstRunWrites) {
      expect(value).toMatch(/^[1-9]\d*px$/);
      const parsed = Number.parseInt(value, 10);
      expect(Number.isFinite(parsed) && parsed > 0).toBe(true);
    }

    const secondRunWrites = await runSoak();
    expect(secondRunWrites).toEqual(firstRunWrites);

    // 4-cycle open -> resize -> close churn + final 5th open -> unmount
    MockResizeObserver.reset();
    const churn = renderEditor(makeTemplate({ id: "char_churn" }));
    await flushMicrotasks();

    const headerEl = churn.container.querySelector(
      "header.base-header--panel",
    ) as HTMLElement;
    const bodyEl = churn.container.querySelector(
      ".base-card__body",
    ) as HTMLDivElement;
    let mockOffsetHeight = 58;
    defineOffsetHeight(headerEl, () => mockOffsetHeight);
    const aiToggle = screen.getByRole("button", { name: /AI Assistant/i });

    for (const cycleHeight of [58, 72, 86, 100]) {
      mockOffsetHeight = cycleHeight;
      fireEvent.click(aiToggle);
      expect(MockResizeObserver.activeCountFor(headerEl)).toBe(1);
      expect(bodyEl.style.getPropertyValue("--editor-header-h")).toBe(
        `${cycleHeight}px`,
      );

      const headerObservers = MockResizeObserver.forTarget(headerEl);
      const currentObserver = headerObservers[headerObservers.length - 1]!;
      act(() => {
        currentObserver.trigger([
          { borderBoxSize: [{ blockSize: cycleHeight + 10.4 }] },
        ]);
      });
      expect(bodyEl.style.getPropertyValue("--editor-header-h")).toBe(
        `${cycleHeight + 11}px`,
      );

      fireEvent.click(aiToggle);
      expect(MockResizeObserver.activeCountFor(headerEl)).toBe(0);
    }

    // Final 5th open followed by unmount while still open
    mockOffsetHeight = 112;
    fireEvent.click(aiToggle);
    expect(MockResizeObserver.activeCountFor(headerEl)).toBe(1);
    expect(bodyEl.style.getPropertyValue("--editor-header-h")).toBe("112px");

    churn.unmount();
    const allHeaderObservers = MockResizeObserver.forTarget(headerEl);
    expect(allHeaderObservers).toHaveLength(5);
    expect(MockResizeObserver.activeCountFor(headerEl)).toBe(0);
    for (const instance of allHeaderObservers) {
      expect(instance.disconnect).toHaveBeenCalledTimes(1);
    }
  });

  it("applies scrollMarginTop and triggers stacked scrollIntoView strictly past the +40px threshold while guarding pre-flush close", async () => {
    // Arrange
    const rafQueue: FrameRequestCallback[] = [];
    let nextRafId = 1;
    Object.defineProperty(window, "requestAnimationFrame", {
      configurable: true,
      writable: true,
      value: vi.fn((cb: FrameRequestCallback) => {
        rafQueue.push(cb);
        return nextRafId++;
      }),
    });
    const flushRaf = () => {
      const batch = rafQueue.splice(0, rafQueue.length);
      act(() => {
        for (const cb of batch) {
          cb(performance.now());
        }
      });
    };

    const scrollIntoViewMock = vi.fn();
    Object.defineProperty(Element.prototype, "scrollIntoView", {
      configurable: true,
      writable: true,
      value: scrollIntoViewMock,
    });

    let workspaceEl: HTMLElement | null = null;
    let mockPaneTop = 160;
    Object.defineProperty(Element.prototype, "getBoundingClientRect", {
      configurable: true,
      writable: true,
      value: function (this: Element): DOMRect {
        if (workspaceEl) {
          if (this === workspaceEl.children[0]) return makeRect(120);
          if (this === workspaceEl.children[1]) return makeRect(mockPaneTop);
        }
        return makeRect(0);
      },
    });

    renderEditor(
      makeTemplate({
        id: "char_conv",
        name: "Lyra",
        content: "[Species]: Human\n\n[Body]\n- Tall",
        ccv2Content: "Original card",
      }),
    );
    await flushMicrotasks();

    // Act: switch to Original Diff (defaults to Side-by-side Diff) and open AI Assistant
    fireEvent.click(screen.getByRole("tab", { name: /Original Diff/i }));
    const aiToggle = screen.getByRole("button", { name: /AI Assistant/i });
    fireEvent.click(aiToggle);

    workspaceEl = screen.getByTestId("character-editor-workspace");
    expect(workspaceEl.getAttribute("data-stacked-layout")).toBe("true");

    const brainstormPane = workspaceEl.children[1] as HTMLElement;
    expect(brainstormPane.style.getPropertyValue("scroll-margin-top")).toBe(
      "var(--sticky-aside-top)",
    );
    expect(brainstormPane.classList.contains("base-stack--sticky-aside")).toBe(
      false,
    );
    expect(brainstormPane.classList.contains("base-stack--full-width")).toBe(
      true,
    );

    // Exact +40px boundary does NOT trigger scrollIntoView.
    mockPaneTop = 160;
    flushRaf();
    expect(scrollIntoViewMock).toHaveBeenCalledTimes(0);

    // Close and reopen at +40.5px -> triggers smooth scroll once.
    fireEvent.click(aiToggle);
    mockPaneTop = 160.5;
    fireEvent.click(aiToggle);
    flushRaf();
    expect(scrollIntoViewMock).toHaveBeenCalledTimes(1);
    expect(scrollIntoViewMock).toHaveBeenCalledWith({
      behavior: "smooth",
      block: "start",
    });

    // Switching to Original Only unstacks to sticky aside without re-scrolling while already open.
    fireEvent.click(screen.getByRole("tab", { name: /Original Only/i }));
    expect(workspaceEl.getAttribute("data-stacked-layout")).toBe("false");
    const unstackedPane = workspaceEl.children[1] as HTMLElement;
    expect(unstackedPane.classList.contains("base-stack--sticky-aside")).toBe(
      true,
    );
    expect(unstackedPane.classList.contains("base-stack--full-width")).toBe(
      false,
    );
    expect(unstackedPane.style.getPropertyValue("scroll-margin-top")).toBe(
      "var(--sticky-aside-top)",
    );
    flushRaf();
    expect(scrollIntoViewMock).toHaveBeenCalledTimes(1);

    // Closing before the queued rAF flushes guards against scrolling an unmounted pane.
    fireEvent.click(aiToggle);
    mockPaneTop = 260;
    fireEvent.click(aiToggle);
    fireEvent.click(aiToggle);
    expect(() => flushRaf()).not.toThrow();
    expect(scrollIntoViewMock).toHaveBeenCalledTimes(1);
  });

  it("keeps CharacterEditorHeader as direct child of Card and renders all CharacterEditor modals outside <Card fullWidth> containment", async () => {
    // Arrange
    mockGetBrainstormSession.mockResolvedValue({
      v: 1,
      updatedAt: new Date().toISOString(),
      messages: [
        { id: "u1", role: "user", content: "Hello" },
        { id: "a1", role: "assistant", content: "Hi there!" },
      ],
    });

    const { container } = renderEditor(
      makeTemplate({ id: "char_modals", name: "Sera" }),
    );
    await flushMicrotasks();

    const cardEl = container.querySelector(
      ".base-card.base-card--elevated.base-card--full-width",
    ) as HTMLElement;
    expect(cardEl).not.toBeNull();
    const headerEl = cardEl.querySelector(
      "header.base-header--panel",
    ) as HTMLElement;
    expect(headerEl).not.toBeNull();
    expect(headerEl.parentElement).toBe(cardEl);

    // 1. CharacterTagAiModal
    fireEvent.click(screen.getByRole("button", { name: /Edit Tags by AI/i }));
    const tagDialog = await screen.findByRole("dialog");
    expectDialogOutsideCard(cardEl, tagDialog);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();

    // 2. BrainstormSettingsModal
    fireEvent.click(screen.getByRole("button", { name: /AI Assistant/i }));
    await screen.findByText("Hi there!");
    fireEvent.click(
      screen.getByRole("button", { name: /AI Brainstorm Assistant settings/i }),
    );
    const settingsDialog = await screen.findByRole("dialog");
    expectDialogOutsideCard(cardEl, settingsDialog);
    fireEvent.click(within(settingsDialog).getByRole("button", { name: /^Done$/i }));
    expect(screen.queryByRole("dialog")).toBeNull();

    // 3. Reset ConfirmModal
    fireEvent.click(
      screen.getByRole("button", { name: /Clear chat session/i }),
    );
    const resetDialog = await screen.findByRole("dialog");
    expect(resetDialog).toHaveTextContent(/Delete Brainstorm Session\?/i);
    expectDialogOutsideCard(cardEl, resetDialog);
    fireEvent.click(
      within(resetDialog).getByRole("button", { name: /^Cancel$/i }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();

    // 4. Discard ConfirmModal
    fireEvent.change(screen.getByLabelText(/Character Name \(In-Story \/ AI\)/i), {
      target: { value: "Sera Revised" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Back to List/i }));
    const discardDialog = await screen.findByRole("dialog");
    expect(discardDialog).toHaveTextContent(/Discard unsaved changes\?/i);
    expectDialogOutsideCard(cardEl, discardDialog);
    fireEvent.click(
      within(discardDialog).getByRole("button", { name: /^Keep Editing$/i }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
