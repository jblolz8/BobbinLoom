import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TokenBreakdown, TokenUsage } from "../../src/client/api";
import { ContextMeter } from "../../src/client/components/common/ContextMeter/ContextMeter";

const ALL_SEGMENT_KEYS: Array<keyof TokenBreakdown> = [
  "modules",
  "outputFormat",
  "lorebook",
  "storySoFar",
  "stateSummary",
  "chatHistory",
  "memoryEvents",
  "lorebookDepth",
  "userInput",
];

const originalInnerWidth = window.innerWidth;

afterEach(() => {
  window.innerWidth = originalInnerWidth;
  vi.restoreAllMocks();
});

function makeBreakdown(
  overrides: Partial<TokenBreakdown> = {},
): TokenBreakdown {
  return {
    modules: 0,
    outputFormat: 0,
    lorebook: 0,
    storySoFar: 0,
    stateSummary: 0,
    chatHistory: 0,
    memoryEvents: 0,
    lorebookDepth: 0,
    userInput: 0,
    ...overrides,
  };
}

function makeUsage(overrides: Partial<TokenUsage> = {}): TokenUsage {
  const breakdown =
    overrides.breakdown ?? makeBreakdown({ modules: 500, chatHistory: 500 });
  const estimated =
    overrides.estimated ??
    Object.values(breakdown).reduce((sum, value) => sum + value, 0);

  return {
    estimated,
    contextWindow: 10000,
    ...overrides,
    breakdown,
  };
}

function makeRect(
  left: number,
  width: number,
  top = 100,
  height = 6,
): DOMRect {
  return {
    x: left,
    y: top,
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    toJSON: () => ({}),
  } as DOMRect;
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function getPointerDownListeners(spy: {
  mock: { calls: unknown[][] };
}): unknown[] {
  return spy.mock.calls
    .filter((call) => call[0] === "pointerdown")
    .map((call) => call[1]);
}

function parseCssPercent(width: string): number {
  expect(width).toMatch(/^\d+(?:\.\d+)?(?:e[+-]?\d+)?%$/i);
  const value = Number.parseFloat(width);
  expect(Number.isFinite(value)).toBe(true);
  expect(value).toBeGreaterThanOrEqual(0);
  return value;
}

function getMeterParts(container: HTMLElement): {
  meterRoot: HTMLElement;
  bar: HTMLElement;
  segments: HTMLElement[];
  status: HTMLElement;
} {
  const meterRoot = container.firstElementChild as HTMLElement;
  const bar = meterRoot.firstElementChild as HTMLElement;
  const segments = Array.from(bar.children) as HTMLElement[];
  const status = meterRoot.querySelector("[data-status]") as HTMLElement;
  return { meterRoot, bar, segments, status };
}

describe("ContextMeter", () => {
  it("ContextMeter_NullFallbackStatusThresholdsOverfillDroppedAndMeasured", () => {
    const { container, rerender } = render(<ContextMeter tokenUsage={null} />);

    expect(screen.getByText("Context usage unavailable")).toBeInTheDocument();
    expect(container.querySelector("[data-status]")).toBeNull();

    // 84.9% -> normal
    rerender(
      <ContextMeter
        tokenUsage={makeUsage({
          contextWindow: 1000,
          breakdown: makeBreakdown({ modules: 849 }),
        })}
      />,
    );
    let { status, segments } = getMeterParts(container);
    expect(status).toHaveAttribute("data-status", "normal");
    expect(status).not.toHaveClass("text-warning", "text-danger");
    expect(status.textContent).toBe(
      "849/1.0k tokens (84.9% of context) · 151 remaining",
    );
    expect(segments).toHaveLength(2);

    // 85.0% -> warning
    rerender(
      <ContextMeter
        tokenUsage={makeUsage({
          contextWindow: 1000,
          breakdown: makeBreakdown({ modules: 850 }),
        })}
      />,
    );
    ({ status } = getMeterParts(container));
    expect(status).toHaveAttribute("data-status", "warning");
    expect(status).toHaveClass("text-warning");
    expect(status).not.toHaveClass("text-danger");
    expect(status.textContent).toContain("85.0% of context");

    // 94.9% -> warning
    rerender(
      <ContextMeter
        tokenUsage={makeUsage({
          contextWindow: 1000,
          breakdown: makeBreakdown({ modules: 949 }),
        })}
      />,
    );
    ({ status } = getMeterParts(container));
    expect(status).toHaveAttribute("data-status", "warning");
    expect(status).toHaveClass("text-warning");
    expect(status).not.toHaveClass("text-danger");
    expect(status.textContent).toContain("94.9% of context");

    // 95.0% -> danger
    rerender(
      <ContextMeter
        tokenUsage={makeUsage({
          contextWindow: 1000,
          breakdown: makeBreakdown({ modules: 950 }),
        })}
      />,
    );
    ({ status } = getMeterParts(container));
    expect(status).toHaveAttribute("data-status", "danger");
    expect(status).toHaveClass("text-danger");
    expect(status).not.toHaveClass("text-warning");
    expect(status.textContent).toContain("95.0% of context");

    // 120% overfill -> clamped to 100.0% & shows · full (no freeSpace segment)
    rerender(
      <ContextMeter
        tokenUsage={makeUsage({
          contextWindow: 1000,
          breakdown: makeBreakdown({ modules: 1200 }),
        })}
      />,
    );
    ({ status, segments } = getMeterParts(container));
    expect(status).toHaveAttribute("data-status", "danger");
    expect(status.textContent).toBe("1.2k/1.0k tokens (100.0% of context) · full");
    expect(status.textContent).not.toContain("remaining");
    expect(segments).toHaveLength(1);

    // droppedHistoryMessages: 0 (hidden)
    rerender(
      <ContextMeter
        tokenUsage={makeUsage({
          contextWindow: 1000,
          breakdown: makeBreakdown({ modules: 400 }),
          droppedHistoryMessages: 0,
          droppedHistoryChars: 400,
        })}
      />,
    );
    ({ status } = getMeterParts(container));
    expect(status.textContent).not.toContain("outside context");
    expect(status.textContent).not.toContain("tok)");

    // droppedHistoryMessages: 1 (singular, no chars)
    rerender(
      <ContextMeter
        tokenUsage={makeUsage({
          contextWindow: 1000,
          breakdown: makeBreakdown({ modules: 400 }),
          droppedHistoryMessages: 1,
        })}
      />,
    );
    ({ status } = getMeterParts(container));
    expect(status.textContent).toContain(" · 1 earlier msg outside context");
    expect(status.textContent).not.toContain("msgs");
    expect(status.textContent).not.toContain("tok)");

    // droppedHistoryMessages: 2 + droppedHistoryChars estimate
    rerender(
      <ContextMeter
        tokenUsage={makeUsage({
          contextWindow: 1000,
          breakdown: makeBreakdown({ modules: 400 }),
          droppedHistoryMessages: 2,
          droppedHistoryChars: 801,
        })}
      />,
    );
    ({ status } = getMeterParts(container));
    expect(status.textContent).toContain(
      " · 2 earlier msgs outside context (~201 tok)",
    );
    const droppedSpan = status.querySelector("span[title]");
    expect(droppedSpan).not.toBeNull();

    // droppedHistoryChars >= 4000 formats estimate in k
    rerender(
      <ContextMeter
        tokenUsage={makeUsage({
          contextWindow: 1000,
          breakdown: makeBreakdown({ modules: 400 }),
          droppedHistoryMessages: 3,
          droppedHistoryChars: 4001,
        })}
      />,
    );
    ({ status } = getMeterParts(container));
    expect(status.textContent).toContain(
      " · 3 earlier msgs outside context (~1.0k tok)",
    );

    // measured: promptTokens <= 0 stays unmeasured
    rerender(
      <ContextMeter
        tokenUsage={makeUsage({
          contextWindow: 2000,
          estimated: 1000,
          measured: { promptTokens: 0 },
          breakdown: makeBreakdown({ modules: 1000 }),
        })}
      />,
    );
    ({ status } = getMeterParts(container));
    expect(status.textContent).toBe(
      "1.0k/2.0k tokens (50.0% of context) · 1.0k remaining",
    );
    expect(status.textContent).not.toContain("measured");

    // measured: promptTokens > 0 uses measured total & appends · measured
    rerender(
      <ContextMeter
        tokenUsage={makeUsage({
          contextWindow: 2000,
          estimated: 1000,
          measured: { promptTokens: 1500, completionTokens: 120 },
          breakdown: makeBreakdown({ modules: 1000 }),
        })}
      />,
    );
    ({ status } = getMeterParts(container));
    expect(status.textContent).toBe(
      "1.5k/2.0k tokens (75.0% of context) · 500 remaining · measured",
    );
  });

  it("ContextMeter_PortalTooltipHoverPinSwitchOutsideDismissAndUnmount", () => {
    const addListenerSpy = vi.spyOn(document, "addEventListener");
    const removeListenerSpy = vi.spyOn(document, "removeEventListener");

    const usage = makeUsage({
      contextWindow: 10000,
      estimated: 5000,
      breakdown: makeBreakdown({
        modules: 2000,
        chatHistory: 3000,
      }),
    });

    const { unmount } = render(
      <div>
        <button type="button" data-testid="outside-target">
          Outside
        </button>
        <div data-testid="meter-host">
          <ContextMeter tokenUsage={usage} />
        </div>
      </div>,
    );

    const meterHost = screen.getByTestId("meter-host");
    const { meterRoot, bar, segments, status } = getMeterParts(meterHost);
    expect(segments).toHaveLength(3);
    const [modulesSeg, chatSeg] = segments;

    const modulesRectSpy = vi
      .spyOn(modulesSeg, "getBoundingClientRect")
      .mockReturnValue(makeRect(100, 80, 50, 6));
    const chatRectSpy = vi
      .spyOn(chatSeg, "getBoundingClientRect")
      .mockReturnValue(makeRect(200, 120, 50, 6));

    expect(document.body.querySelector(".base-tooltip-content")).toBeNull();
    expect(getPointerDownListeners(addListenerSpy)).toHaveLength(0);

    // Hover renders portal tooltip in document.body
    fireEvent.pointerEnter(modulesSeg);
    const hoverTooltip = document.body.querySelector<HTMLElement>(
      ".base-tooltip-content",
    );
    expect(hoverTooltip).not.toBeNull();
    expect(hoverTooltip?.parentElement).toBe(document.body);
    expect(hoverTooltip?.textContent).toContain(
      "Modules: 2.0k tokens (20.0% of context)",
    );
    expect(modulesRectSpy).toHaveBeenCalledTimes(1);

    // pointerMove on same segment skips redundant getBoundingClientRect()
    fireEvent.pointerMove(modulesSeg);
    expect(modulesRectSpy).toHaveBeenCalledTimes(1);

    // pointerLeave dismisses unpinned tooltip
    fireEvent.pointerLeave(bar);
    expect(document.body.querySelector(".base-tooltip-content")).toBeNull();

    // Click pins tooltip & applies brightness-135
    fireEvent.click(modulesSeg);
    expect(modulesSeg).toHaveClass("brightness-135");
    expect(document.body.querySelector(".base-tooltip-content")).not.toBeNull();
    expect(getPointerDownListeners(addListenerSpy)).toHaveLength(1);

    // Hovering another segment or leaving bar does not scrub while pinned
    fireEvent.pointerEnter(chatSeg);
    fireEvent.pointerMove(chatSeg);
    fireEvent.pointerLeave(bar);
    expect(chatRectSpy).not.toHaveBeenCalled();
    expect(modulesSeg).toHaveClass("brightness-135");
    expect(chatSeg).not.toHaveClass("brightness-135");
    expect(
      document.body.querySelector(".base-tooltip-content")?.textContent,
    ).toContain("Modules: 2.0k tokens (20.0% of context)");

    // Clicking another segment switches pin
    fireEvent.click(chatSeg);
    expect(chatSeg).toHaveClass("brightness-135");
    expect(modulesSeg).not.toHaveClass("brightness-135");
    expect(
      document.body.querySelector(".base-tooltip-content")?.textContent,
    ).toContain("Chat History: 3.0k tokens (30.0% of context)");

    // Clicking the same pinned segment toggles pin off
    fireEvent.click(chatSeg);
    expect(chatSeg).not.toHaveClass("brightness-135");
    expect(document.body.querySelector(".base-tooltip-content")).toBeNull();
    expect(getPointerDownListeners(removeListenerSpy)).toHaveLength(1);

    // Re-pin modules segment, then verify pointerDown inside meter or tooltip keeps pin open
    fireEvent.click(modulesSeg);
    expect(getPointerDownListeners(addListenerSpy)).toHaveLength(2);
    expect(meterRoot.contains(status)).toBe(true);

    fireEvent.pointerDown(status);
    expect(modulesSeg).toHaveClass("brightness-135");
    const pinnedTooltip = document.body.querySelector<HTMLElement>(
      ".base-tooltip-content",
    );
    expect(pinnedTooltip).not.toBeNull();

    fireEvent.pointerDown(pinnedTooltip!);
    expect(modulesSeg).toHaveClass("brightness-135");
    expect(document.body.querySelector(".base-tooltip-content")).not.toBeNull();
    expect(getPointerDownListeners(removeListenerSpy)).toHaveLength(1);

    // pointerDown outside dismisses pin & removes document pointerdown listener
    fireEvent.pointerDown(screen.getByTestId("outside-target"));
    expect(modulesSeg).not.toHaveClass("brightness-135");
    expect(document.body.querySelector(".base-tooltip-content")).toBeNull();
    expect(getPointerDownListeners(removeListenerSpy)).toEqual(
      getPointerDownListeners(addListenerSpy),
    );

    // Pin again, then unmount -> removes portal and listener
    fireEvent.click(chatSeg);
    expect(document.body.querySelector(".base-tooltip-content")).not.toBeNull();
    expect(getPointerDownListeners(addListenerSpy)).toHaveLength(3);

    unmount();
    expect(document.body.querySelector(".base-tooltip-content")).toBeNull();
    expect(getPointerDownListeners(removeListenerSpy)).toEqual(
      getPointerDownListeners(addListenerSpy),
    );
    expect(getPointerDownListeners(removeListenerSpy)).toHaveLength(3);
  });

  it("ContextMeter_ZeroAndNegativeContextWindowGuardProbe", () => {
    const assertFiniteStatusAndSegments = (container: HTMLElement) => {
      const { segments, status } = getMeterParts(container);
      const statusText = status.textContent ?? "";
      expect(statusText).not.toContain("NaN");
      expect(statusText).not.toContain("Infinity");

      const pctMatch = statusText.match(/\(([^)]+) of context\)/);
      expect(pctMatch).not.toBeNull();
      const pctText = pctMatch![1];
      expect(pctText).toMatch(/^(?:0%|<0\.1%|\d+(?:\.\d+)?%)$/);

      for (const seg of segments) {
        parseCssPercent(seg.style.width);
      }
      return { segments, statusText };
    };

    // Case 1: contextWindow = 0, total = 0
    const { container, rerender } = render(
      <ContextMeter
        tokenUsage={makeUsage({
          contextWindow: 0,
          estimated: 0,
          breakdown: makeBreakdown(),
        })}
      />,
    );
    assertFiniteStatusAndSegments(container);

    // Case 2: contextWindow = 0, total > 0
    rerender(
      <ContextMeter
        tokenUsage={makeUsage({
          contextWindow: 0,
          estimated: 500,
          breakdown: makeBreakdown({ modules: 300, chatHistory: 200 }),
        })}
      />,
    );
    const zeroNonEmpty = assertFiniteStatusAndSegments(container);
    expect(zeroNonEmpty.statusText).toContain(" · full");
    expect(zeroNonEmpty.segments.length).toBeGreaterThan(0);

    fireEvent.pointerEnter(zeroNonEmpty.segments[0]);
    const zeroTooltip = document.body.querySelector<HTMLElement>(
      ".base-tooltip-content",
    );
    expect(zeroTooltip).not.toBeNull();
    expect(zeroTooltip?.textContent).not.toContain("NaN");
    expect(zeroTooltip?.textContent).not.toContain("Infinity");
    expect(zeroTooltip?.textContent).toMatch(
      /\((?:0%|<0\.1%|\d+(?:\.\d+)?%) of context\)/,
    );

    // Case 3: negative contextWindow, total > 0
    rerender(
      <ContextMeter
        tokenUsage={makeUsage({
          contextWindow: -1000,
          estimated: 400,
          breakdown: makeBreakdown({ modules: 400 }),
        })}
      />,
    );
    assertFiniteStatusAndSegments(container);

    // Case 4: negative contextWindow, total = 0
    rerender(
      <ContextMeter
        tokenUsage={makeUsage({
          contextWindow: -1000,
          estimated: 0,
          breakdown: makeBreakdown(),
        })}
      />,
    );
    assertFiniteStatusAndSegments(container);
  });

  it("ContextMeter_TokenUsageNullWhilePinnedCleanupProbe", () => {
    const addListenerSpy = vi.spyOn(document, "addEventListener");
    const removeListenerSpy = vi.spyOn(document, "removeEventListener");

    const validUsage = makeUsage({
      contextWindow: 4000,
      breakdown: makeBreakdown({ modules: 1000, chatHistory: 1000 }),
    });

    const { container, rerender } = render(
      <ContextMeter tokenUsage={validUsage} />,
    );

    const { segments } = getMeterParts(container);
    fireEvent.click(segments[0]);
    expect(segments[0]).toHaveClass("brightness-135");
    expect(document.body.querySelector(".base-tooltip-content")).not.toBeNull();
    expect(getPointerDownListeners(addListenerSpy)).toHaveLength(1);

    // Transition to null while pinned must clean up document pointerdown listener
    rerender(<ContextMeter tokenUsage={null} />);
    expect(screen.getByText("Context usage unavailable")).toBeInTheDocument();
    expect(document.body.querySelector(".base-tooltip-content")).toBeNull();
    expect(getPointerDownListeners(removeListenerSpy)).toEqual(
      getPointerDownListeners(addListenerSpy),
    );

    // Restoring valid tokenUsage must NOT resurrect stale pinned tooltip or pin highlight
    rerender(<ContextMeter tokenUsage={validUsage} />);
    expect(document.body.querySelector(".base-tooltip-content")).toBeNull();
    const restored = getMeterParts(container);
    for (const seg of restored.segments) {
      expect(seg).not.toHaveClass("brightness-135");
    }
  });

  it("ContextMeter_200StepNineSegmentMeasuredScalingAndNarrowViewportSoak", () => {
    const rng = mulberry32(0x5eed2026);

    const initialUsage = makeUsage({
      contextWindow: 5000,
      breakdown: makeBreakdown({ modules: 500 }),
    });
    const { container, rerender } = render(
      <ContextMeter tokenUsage={initialUsage} />,
    );

    let sawMeasuredScaleUp = false;
    let sawMeasuredScaleDown = false;
    let sawOverfill = false;
    let sawAllNineSegments = false;

    for (let step = 0; step < 200; step++) {
      const contextWindow = 1000 + Math.floor(rng() * 14000);
      const breakdown = makeBreakdown();
      const sparseMode = step % 10 === 0;
      let positiveSegmentCount = 0;

      for (let i = 0; i < ALL_SEGMENT_KEYS.length; i++) {
        const key = ALL_SEGMENT_KEYS[i];
        const value =
          sparseMode && i % 3 === 0 ? 0 : 10 + Math.floor(rng() * 600);
        breakdown[key] = value;
        if (value > 0) positiveSegmentCount++;
      }

      const estimated = ALL_SEGMENT_KEYS.reduce(
        (sum, key) => sum + breakdown[key],
        0,
      );

      let measured: TokenUsage["measured"];
      if (step % 4 === 0) {
        // Overfill (measured or unmeasured)
        const overfillTotal = Math.max(
          estimated + 100,
          contextWindow + 50 + Math.floor(rng() * 2000),
        );
        measured = { promptTokens: overfillTotal };
        sawOverfill = true;
      } else if (step % 3 === 1) {
        // Measured scale up
        const factor = 1.1 + rng() * 0.9;
        measured = { promptTokens: Math.max(1, Math.round(estimated * factor)) };
        if (measured.promptTokens > estimated) sawMeasuredScaleUp = true;
      } else if (step % 3 === 2) {
        // Measured scale down
        const factor = 0.4 + rng() * 0.5;
        measured = { promptTokens: Math.max(1, Math.round(estimated * factor)) };
        if (measured.promptTokens < estimated) sawMeasuredScaleDown = true;
      }

      const usage: TokenUsage = {
        estimated,
        contextWindow,
        breakdown,
        ...(measured ? { measured } : {}),
      };

      const total =
        measured && measured.promptTokens > 0 ? measured.promptTokens : estimated;
      const remaining = Math.max(0, contextWindow - total);
      if (positiveSegmentCount === ALL_SEGMENT_KEYS.length) {
        sawAllNineSegments = true;
      }

      rerender(<ContextMeter tokenUsage={usage} />);

      const { segments, status } = getMeterParts(container);
      const expectedBarCount =
        positiveSegmentCount + (remaining > 0 ? 1 : 0);
      expect(segments).toHaveLength(expectedBarCount);

      const usedWidths = segments
        .slice(0, positiveSegmentCount)
        .map((seg) => parseCssPercent(seg.style.width));
      const usedSum = usedWidths.reduce((sum, w) => sum + w, 0);
      const expectedUsedPct = (total / contextWindow) * 100;
      expect(usedSum).toBeCloseTo(expectedUsedPct, 6);

      if (remaining > 0) {
        const freeWidth = parseCssPercent(
          segments[segments.length - 1].style.width,
        );
        expect(usedSum + freeWidth).toBeCloseTo(100, 6);
      } else {
        expect(status.textContent).toContain("100.0% of context");
        expect(status.textContent).toContain(" · full");
      }
    }

    expect(sawAllNineSegments).toBe(true);
    expect(sawMeasuredScaleUp).toBe(true);
    expect(sawMeasuredScaleDown).toBe(true);
    expect(sawOverfill).toBe(true);

    // Narrow viewport (window.innerWidth = 320) hover sweep across all 9 segments + freeSpace
    window.innerWidth = 320;
    const tooltipWidth = 160;
    const halfWidth = tooltipWidth / 2;
    const padding = 12;

    const fullBreakdown = makeBreakdown({
      modules: 100,
      outputFormat: 100,
      lorebook: 100,
      storySoFar: 100,
      stateSummary: 100,
      chatHistory: 100,
      memoryEvents: 100,
      lorebookDepth: 100,
      userInput: 100,
    });

    rerender(
      <ContextMeter
        tokenUsage={makeUsage({
          contextWindow: 1000,
          breakdown: fullBreakdown,
        })}
      />,
    );

    const { segments: sweepSegments } = getMeterParts(container);
    expect(sweepSegments).toHaveLength(10);

    const rectBySegment = new Map<HTMLElement, DOMRect>();
    sweepSegments.forEach((seg, index) => {
      rectBySegment.set(seg, makeRect(index * 32, 32, 80, 6));
    });

    vi.spyOn(
      HTMLElement.prototype,
      "getBoundingClientRect",
    ).mockImplementation(function (this: HTMLElement) {
      const segmentRect = rectBySegment.get(this);
      if (segmentRect) return segmentRect;
      if (this.classList.contains("base-tooltip-content")) {
        return makeRect(0, tooltipWidth, 0, 28);
      }
      return makeRect(0, 0, 0, 0);
    });

    const seenLefts: number[] = [];
    const seenArrowOffsets: number[] = [];

    for (const seg of sweepSegments) {
      fireEvent.pointerEnter(seg);

      const tooltip = document.body.querySelector<HTMLElement>(
        ".base-tooltip-content",
      );
      expect(tooltip).not.toBeNull();
      expect(tooltip?.style.visibility).toBe("visible");

      const left = Number.parseFloat(tooltip!.style.left);
      expect(Number.isFinite(left)).toBe(true);
      expect(left).toBeGreaterThanOrEqual(padding + halfWidth);
      expect(left).toBeLessThanOrEqual(320 - padding - halfWidth);
      seenLefts.push(left);

      const arrow = tooltip!.querySelector<SVGSVGElement>(
        ".base-tooltip-arrow",
      );
      expect(arrow).not.toBeNull();
      const arrowMatch = arrow!.style.left.match(
        /^calc\(50%\s*\+\s*(-?\d+(?:\.\d+)?)px\)$/,
      );
      expect(arrowMatch).not.toBeNull();
      const arrowOffset = Number.parseFloat(arrowMatch![1]);
      expect(Number.isFinite(arrowOffset)).toBe(true);
      expect(Math.abs(arrowOffset)).toBeLessThanOrEqual(halfWidth - 10 + 1e-6);
      seenArrowOffsets.push(arrowOffset);
    }

    // Far-left segment clamps to minCenterX with negative bounded arrow offset
    expect(seenLefts[0]).toBe(padding + halfWidth);
    expect(seenArrowOffsets[0]).toBe(-(halfWidth - 10));

    // Far-right segment clamps to maxCenterX with positive bounded arrow offset
    expect(seenLefts[seenLefts.length - 1]).toBe(320 - padding - halfWidth);
    expect(seenArrowOffsets[seenArrowOffsets.length - 1]).toBe(halfWidth - 10);
  });
});
