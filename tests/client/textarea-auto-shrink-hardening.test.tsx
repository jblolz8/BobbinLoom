import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  TextArea,
  type TextAreaMinHeight,
} from "../../src/client/components/base/TextArea/TextArea";

interface MockResizeObserverTriggerOptions {
  width?: number;
  height: number;
  borderBoxSize?: ReadonlyArray<{ blockSize: number; inlineSize: number }>;
}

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

  static trigger(
    target: Element,
    options: MockResizeObserverTriggerOptions,
  ): void {
    const width = options.width ?? 600;
    const height = options.height;
    for (const instance of MockResizeObserver.instances) {
      if (!instance.disconnected && instance.observed.includes(target)) {
        const entry = {
          target,
          contentRect: {
            width,
            height,
            top: 0,
            left: 0,
            right: width,
            bottom: height,
            x: 0,
            y: 0,
            toJSON: () => ({}),
          },
          borderBoxSize: options.borderBoxSize,
          contentBoxSize: [{ blockSize: height, inlineSize: width }],
          devicePixelContentBoxSize: [{ blockSize: height, inlineSize: width }],
        } as unknown as ResizeObserverEntry;
        instance.callback([entry], instance as unknown as ResizeObserver);
      }
    }
  }
}

interface ElementDims {
  scrollHeight: number;
  clientHeight?: number;
  offsetHeight: number;
  offsetWidth: number;
}

function mockElementDims(el: HTMLTextAreaElement, dims: ElementDims): void {
  Object.defineProperty(el, "scrollHeight", {
    configurable: true,
    get: () => dims.scrollHeight,
  });
  Object.defineProperty(el, "offsetHeight", {
    configurable: true,
    get: () => dims.offsetHeight,
  });
  Object.defineProperty(el, "offsetWidth", {
    configurable: true,
    get: () => dims.offsetWidth,
  });
  if (dims.clientHeight !== undefined) {
    Object.defineProperty(el, "clientHeight", {
      configurable: true,
      get: () => dims.clientHeight,
    });
  }
}

function spyBorderBoxComputedStyle(
  borderTopWidth = "2px",
  borderBottomWidth = "2px",
  rootFontSize = "16px",
) {
  const original = window.getComputedStyle.bind(window);
  return vi
    .spyOn(window, "getComputedStyle")
    .mockImplementation((elt, pseudoElt) => {
      if (elt === document.documentElement) {
        return {
          fontSize: rootFontSize,
          getPropertyValue: (prop: string) =>
            prop === "font-size" ? rootFontSize : "",
        } as unknown as CSSStyleDeclaration;
      }
      if (elt instanceof HTMLTextAreaElement) {
        return {
          boxSizing: "border-box",
          borderTopWidth,
          borderBottomWidth,
          getPropertyValue: (prop: string) => {
            if (prop === "box-sizing") return "border-box";
            if (prop === "border-top-width") return borderTopWidth;
            if (prop === "border-bottom-width") return borderBottomWidth;
            return "";
          },
        } as unknown as CSSStyleDeclaration;
      }
      return pseudoElt === undefined
        ? original(elt)
        : original(elt, pseudoElt);
    });
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  MockResizeObserver.reset();
});

describe("TextArea shrinkToContent hardening", () => {
  it("avoids false manual-shrink lock when borderBoxSize is missing and falls back to contentRect.height only when offsetHeight is 0", () => {
    // Arrange
    vi.stubGlobal("ResizeObserver", MockResizeObserver);
    const { rerender } = render(
      <TextArea
        label="Fallback Box"
        shrinkToContent
        minHeight={64}
        value="Initial"
        onChange={() => {}}
      />,
    );
    const el = screen.getByLabelText("Fallback Box") as HTMLTextAreaElement;
    const dims: ElementDims = {
      scrollHeight: 160,
      offsetHeight: 160,
      offsetWidth: 600,
    };
    mockElementDims(el, dims);

    // Act & Assert: baseline growth
    rerender(
      <TextArea
        label="Fallback Box"
        shrinkToContent
        minHeight={64}
        value="Line 1"
        onChange={() => {}}
      />,
    );
    expect(el.style.height).toBe("160px");
    expect(el.style.overflowY).toBe("hidden");

    // borderBoxSize undefined with smaller contentRect (simulating 20px vertical padding+border)
    act(() => {
      MockResizeObserver.trigger(el, {
        width: 600,
        height: 140,
        borderBoxSize: undefined,
      });
    });
    expect(el.style.height).toBe("160px");
    expect(el.style.overflowY).toBe("hidden");

    // borderBoxSize empty array with smaller contentRect
    act(() => {
      MockResizeObserver.trigger(el, {
        width: 600,
        height: 140,
        borderBoxSize: [],
      });
    });
    expect(el.style.height).toBe("160px");
    expect(el.style.overflowY).toBe("hidden");

    // Content grows cleanly with no false manual lock
    dims.scrollHeight = 200;
    dims.offsetHeight = 200;
    rerender(
      <TextArea
        label="Fallback Box"
        shrinkToContent
        minHeight={64}
        value={"Line 1\nLine 2"}
        onChange={() => {}}
      />,
    );
    expect(el.style.height).toBe("200px");
    expect(el.style.overflowY).toBe("hidden");

    // Subcase: offsetHeight === 0 falls back to contentRect.height and latches manual shrink
    dims.offsetHeight = 0;
    act(() => {
      MockResizeObserver.trigger(el, {
        width: 600,
        height: 120,
        borderBoxSize: undefined,
      });
    });
    expect(el.style.height).toBe("120px");
    expect(el.style.overflowY).toBe("auto");
  });

  it("activates auto-grow with shrinkToContent alone, enforces exact border-box cap boundary, and clamps degenerate minHeight values", () => {
    // Arrange: spy before mount so cached border-box metrics are populated
    spyBorderBoxComputedStyle("2px", "2px", "16px");
    const { rerender } = render(
      <TextArea
        label="Shrink Only"
        shrinkToContent
        minHeight={96}
        autoGrowMax={200}
        rows={10}
        value="short"
        onChange={() => {}}
      />,
    );
    const el = screen.getByLabelText("Shrink Only") as HTMLTextAreaElement;
    const dims: ElementDims = {
      scrollHeight: 32,
      clientHeight: 240,
      offsetHeight: 240,
      offsetWidth: 600,
    };
    mockElementDims(el, dims);

    // Act & Assert: shrinks to minHeight despite rows={10} and clientHeight={240}
    rerender(
      <TextArea
        label="Shrink Only"
        shrinkToContent
        minHeight={96}
        autoGrowMax={200}
        rows={10}
        value="short updated"
        onChange={() => {}}
      />,
    );
    expect(el.style.height).toBe("96px");
    expect(el.style.overflowY).toBe("hidden");

    // Exact cap boundary: 196 + borderY(4) = 200 === autoGrowMax -> stays hidden
    dims.scrollHeight = 196;
    rerender(
      <TextArea
        label="Shrink Only"
        shrinkToContent
        minHeight={96}
        autoGrowMax={200}
        rows={10}
        value="at cap"
        onChange={() => {}}
      />,
    );
    expect(el.style.height).toBe("200px");
    expect(el.style.overflowY).toBe("hidden");

    // 197 + borderY(4) = 201 > autoGrowMax -> flips to auto while staying capped at 200px
    dims.scrollHeight = 197;
    rerender(
      <TextArea
        label="Shrink Only"
        shrinkToContent
        minHeight={96}
        autoGrowMax={200}
        rows={10}
        value="over cap"
        onChange={() => {}}
      />,
    );
    expect(el.style.height).toBe("200px");
    expect(el.style.overflowY).toBe("auto");

    // Degenerate minHeight inputs clamp floor to 0 -> 40 + borderY(4) = 44px
    const degenerateMinHeights: unknown[] = [
      0,
      -12,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      "-20px",
      "0rem",
    ];
    dims.scrollHeight = 40;
    for (let i = 0; i < degenerateMinHeights.length; i++) {
      const badMinHeight = degenerateMinHeights[i];
      rerender(
        <TextArea
          label="Shrink Only"
          shrinkToContent
          minHeight={badMinHeight as TextAreaMinHeight}
          autoGrowMax={200}
          rows={10}
          value={`degenerate-${i}`}
          onChange={() => {}}
        />,
      );
      expect(el.style.height).toBe("44px");
      expect(el.style.overflowY).toBe("hidden");
    }
  });

  it("applies width-only reflow hysteresis and handles manual shrink past autoGrowMax lifecycle", () => {
    // Arrange
    vi.stubGlobal("ResizeObserver", MockResizeObserver);
    spyBorderBoxComputedStyle("2px", "2px", "16px");
    const { rerender } = render(
      <TextArea
        label="Reflow Box"
        shrinkToContent
        minHeight={96}
        autoGrowMax={300}
        value="Body"
        onChange={() => {}}
      />,
    );
    const el = screen.getByLabelText("Reflow Box") as HTMLTextAreaElement;
    const dims: ElementDims = {
      scrollHeight: 200,
      offsetHeight: 204,
      offsetWidth: 600,
    };
    mockElementDims(el, dims);

    rerender(
      <TextArea
        label="Reflow Box"
        shrinkToContent
        minHeight={96}
        autoGrowMax={300}
        value="Body seed"
        onChange={() => {}}
      />,
    );
    expect(el.style.height).toBe("204px");
    expect(el.style.overflowY).toBe("hidden");

    // Seed initial observed width
    act(() => {
      MockResizeObserver.trigger(el, {
        width: 600,
        height: 204,
        borderBoxSize: undefined,
      });
    });

    // Delta 1px (600 -> 601) is ignored
    dims.scrollHeight = 260;
    dims.offsetWidth = 601;
    dims.offsetHeight = 204;
    act(() => {
      MockResizeObserver.trigger(el, {
        width: 601,
        height: 204,
        borderBoxSize: undefined,
      });
    });
    expect(el.style.height).toBe("204px");

    // Delta 3px (601 -> 598) triggers reflow adjustHeight() -> 260 + 4 = 264px
    dims.offsetWidth = 598;
    dims.offsetHeight = 204;
    act(() => {
      MockResizeObserver.trigger(el, {
        width: 598,
        height: 204,
        borderBoxSize: undefined,
      });
    });
    expect(el.style.height).toBe("264px");
    expect(el.style.overflowY).toBe("hidden");

    // Narrow further to 300px width with tall content (420 + 4 = 424 > 300) -> caps at 300px
    dims.offsetWidth = 300;
    dims.scrollHeight = 420;
    dims.offsetHeight = 264;
    act(() => {
      MockResizeObserver.trigger(el, {
        width: 300,
        height: 264,
        borderBoxSize: undefined,
      });
    });
    expect(el.style.height).toBe("300px");
    expect(el.style.overflowY).toBe("auto");

    // Manual vertical shrink at same width locks at 160px with scrollbar
    act(() => {
      el.style.height = "160px";
      dims.offsetHeight = 160;
      MockResizeObserver.trigger(el, {
        width: 300,
        height: 160,
        borderBoxSize: undefined,
      });
    });
    expect(el.style.height).toBe("160px");
    expect(el.style.overflowY).toBe("auto");

    // Dragging past autoGrowMax clears manual lock and clamps back to 300px with auto overflow
    act(() => {
      el.style.height = "380px";
      dims.offsetHeight = 380;
      MockResizeObserver.trigger(el, {
        width: 300,
        height: 380,
        borderBoxSize: undefined,
      });
    });
    expect(el.style.height).toBe("300px");
    expect(el.style.overflowY).toBe("auto");

    // Clearing content collapses cleanly to floor with hidden overflow
    dims.scrollHeight = 40;
    dims.offsetHeight = 300;
    rerender(
      <TextArea
        label="Reflow Box"
        shrinkToContent
        minHeight={96}
        autoGrowMax={300}
        value=""
        onChange={() => {}}
      />,
    );
    expect(el.style.height).toBe("96px");
    expect(el.style.overflowY).toBe("hidden");
  });

  it("caches computed style metrics across value changes and stays invariant through a 100-step deterministic PRNG soak", () => {
    // Arrange
    vi.stubGlobal("ResizeObserver", MockResizeObserver);
    const styleSpy = spyBorderBoxComputedStyle("2px", "2px", "16px");
    const { rerender } = render(
      <TextArea
        label="Soak Box"
        shrinkToContent
        minHeight={96}
        autoGrowMax={300}
        value="start"
        onChange={() => {}}
      />,
    );
    const el = screen.getByLabelText("Soak Box") as HTMLTextAreaElement;
    const dims: ElementDims = {
      scrollHeight: 40,
      offsetHeight: 96,
      offsetWidth: 600,
    };
    mockElementDims(el, dims);

    const callsAfterMount = styleSpy.mock.calls.length;
    expect(callsAfterMount).toBeGreaterThan(0);

    // Phase A: 40 pure value/scrollHeight rerenders must not call getComputedStyle
    const rand = mulberry32(1337);
    for (let step = 0; step < 40; step++) {
      dims.scrollHeight = 24 + Math.floor(rand() * (360 - 24 + 1));
      rerender(
        <TextArea
          label="Soak Box"
          shrinkToContent
          minHeight={96}
          autoGrowMax={300}
          value={`step-${step}`}
          onChange={() => {}}
        />,
      );
      const height = Number.parseFloat(el.style.height);
      expect(Number.isFinite(height)).toBe(true);
      expect(height).toBeGreaterThanOrEqual(96);
      expect(height).toBeLessThanOrEqual(300);
    }
    expect(styleSpy.mock.calls.length - callsAfterMount).toBe(0);

    // Window resize refreshes cached metrics
    const callsBeforeResize = styleSpy.mock.calls.length;
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
    expect(styleSpy.mock.calls.length).toBeGreaterThan(callsBeforeResize);

    // Changing minHeight refreshes cached metrics and updates floor to 120px
    const callsBeforeMinHeight = styleSpy.mock.calls.length;
    dims.scrollHeight = 30;
    rerender(
      <TextArea
        label="Soak Box"
        shrinkToContent
        minHeight={120}
        autoGrowMax={300}
        value="floor-bumped"
        onChange={() => {}}
      />,
    );
    expect(styleSpy.mock.calls.length).toBeGreaterThan(callsBeforeMinHeight);
    expect(el.style.height).toBe("120px");
    expect(el.style.overflowY).toBe("hidden");

    const callsBeforeSoak = styleSpy.mock.calls.length;

    // Exact unbounded <= manualHeight + 2 release tolerance check (borderY = 4)
    dims.scrollHeight = 260;
    dims.offsetHeight = 264;
    dims.offsetWidth = 600;
    rerender(
      <TextArea
        label="Soak Box"
        shrinkToContent
        minHeight={120}
        autoGrowMax={300}
        value="tall-seed"
        onChange={() => {}}
      />,
    );
    act(() => {
      el.style.height = "180px";
      dims.offsetHeight = 180;
      MockResizeObserver.trigger(el, {
        width: 600,
        height: 180,
        borderBoxSize: undefined,
      });
    });
    expect(el.style.height).toBe("180px");
    expect(el.style.overflowY).toBe("auto");

    // unbounded = 179 + 4 = 183 > 180 + 2 -> stays locked at 180px / auto
    dims.scrollHeight = 179;
    rerender(
      <TextArea
        label="Soak Box"
        shrinkToContent
        minHeight={120}
        autoGrowMax={300}
        value="tol-183"
        onChange={() => {}}
      />,
    );
    expect(el.style.height).toBe("180px");
    expect(el.style.overflowY).toBe("auto");

    // unbounded = 178 + 4 = 182 <= 180 + 2 -> releases to 182px / hidden
    dims.scrollHeight = 178;
    rerender(
      <TextArea
        label="Soak Box"
        shrinkToContent
        minHeight={120}
        autoGrowMax={300}
        value="tol-182"
        onChange={() => {}}
      />,
    );
    expect(el.style.height).toBe("182px");
    expect(el.style.overflowY).toBe("hidden");
    dims.offsetHeight = 182;

    // Phase B: 60 deterministic interleaved borderBoxSize-less RO + manual shrink/release steps
    for (let step = 0; step < 60; step++) {
      const action = Math.floor(rand() * 3);
      if (action === 0) {
        dims.scrollHeight = 24 + Math.floor(rand() * (360 - 24 + 1));
        rerender(
          <TextArea
            label="Soak Box"
            shrinkToContent
            minHeight={120}
            autoGrowMax={300}
            value={`soak-ro-${step}`}
            onChange={() => {}}
          />,
        );
      } else if (action === 1) {
        const delta = (rand() > 0.5 ? 1 : -1) * (rand() > 0.5 ? 1 : 12);
        const nextWidth = Math.min(720, Math.max(280, dims.offsetWidth + delta));
        act(() => {
          dims.offsetWidth = nextWidth;
          MockResizeObserver.trigger(el, {
            width: nextWidth,
            height: Math.max(0, dims.offsetHeight - 20),
            borderBoxSize: undefined,
          });
        });
      } else {
        const dragHeight = 80 + Math.floor(rand() * 280);
        act(() => {
          el.style.height = `${dragHeight}px`;
          dims.offsetHeight = dragHeight;
          MockResizeObserver.trigger(el, {
            width: dims.offsetWidth,
            height: Math.max(0, dragHeight - 16),
            borderBoxSize: undefined,
          });
        });
      }

      const height = Number.parseFloat(el.style.height);
      expect(Number.isFinite(height)).toBe(true);
      expect(height).toBeGreaterThanOrEqual(120);
      expect(height).toBeLessThanOrEqual(300);
      expect(["auto", "hidden"]).toContain(el.style.overflowY);
      dims.offsetHeight = height;
    }

    expect(styleSpy.mock.calls.length - callsBeforeSoak).toBe(0);
  });

  it("renders headerAction inside an outer div without nested labels while keeping default label wrapper", () => {
    // Arrange & Act
    const { container } = render(
      <>
        <TextArea
          id="sheet-box"
          label={<span>Content</span>}
          headerAction={<button type="button">+ Insert format template</button>}
          value=""
          onChange={() => {}}
        />
        <TextArea
          id="plain-box"
          label="Plain Notes"
          value=""
          onChange={() => {}}
        />
      </>,
    );

    // Assert: headerAction branch
    const actionButton = screen.getByRole("button", {
      name: "+ Insert format template",
    });
    expect(actionButton.closest("label")).toBeNull();

    const sheetField = container.querySelector(".base-form-field");
    expect(sheetField).not.toBeNull();
    expect(sheetField?.tagName).toBe("DIV");

    const sheetTextarea = screen.getByLabelText("Content");
    expect(sheetTextarea.tagName).toBe("TEXTAREA");
    expect(sheetTextarea.id).toBe("sheet-box");

    const innerLabel = sheetField?.querySelector("label");
    expect(innerLabel).not.toBeNull();
    expect(innerLabel?.htmlFor).toBe("sheet-box");

    // Assert: default branch without headerAction
    const plainTextarea = screen.getByLabelText("Plain Notes");
    const plainLabel = plainTextarea.closest("label");
    expect(plainLabel).not.toBeNull();
    expect(plainLabel?.classList.contains("base-form-field")).toBe(true);
    expect(plainLabel?.htmlFor).toBe("plain-box");
  });
});
