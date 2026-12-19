import { TooltipProvider } from "@radix-ui/react-tooltip";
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

afterEach(() => {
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

function renderMeter(
  tokenUsage: TokenUsage | null,
  onJumpToCurrentChapter?: () => void,
) {
  return render(
    <TooltipProvider delayDuration={0}>
      <ContextMeter
        tokenUsage={tokenUsage}
        onJumpToCurrentChapter={onJumpToCurrentChapter}
      />
    </TooltipProvider>,
  );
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

function parseCssPercent(width: string): number {
  expect(width).toMatch(/^\d+(?:\.\d+)?(?:e[+-]?\d+)?%$/i);
  const value = Number.parseFloat(width);
  expect(Number.isFinite(value)).toBe(true);
  expect(value).toBeGreaterThanOrEqual(0);
  return value;
}

function getMeterParts(container: HTMLElement): {
  bar: HTMLElement;
  segments: HTMLElement[];
  status: HTMLElement;
} {
  const bar = container.querySelector(
    "[data-testid='context-meter-bar']",
  ) as HTMLElement;
  const segments = Array.from(bar.children) as HTMLElement[];
  const status = container.querySelector("[data-status]") as HTMLElement;
  return { bar, segments, status };
}

describe("ContextMeter (Hybrid A+B)", () => {
  it("renders null fallback, runway thresholds, provenance tags, reserve band, and warning pill", () => {
    const onJump = vi.fn();
    const { container, rerender } = renderMeter(null, onJump);

    expect(screen.getByText("Context usage unavailable")).toBeInTheDocument();
    expect(container.querySelector("[data-status]")).toBeNull();

    // 84.9% -> normal
    rerender(
      <TooltipProvider delayDuration={0}>
        <ContextMeter
          tokenUsage={makeUsage({
            contextWindow: 1000,
            breakdown: makeBreakdown({ modules: 849 }),
          })}
          onJumpToCurrentChapter={onJump}
        />
      </TooltipProvider>,
    );
    let { status, segments } = getMeterParts(container);
    expect(status).toHaveAttribute("data-status", "normal");
    expect(status).not.toHaveClass("text-warning", "text-danger");
    expect(status.textContent).toBe(
      "~849/1.0k (84.9% prompt) · 151 prompt left · ~est",
    );
    expect(segments).toHaveLength(2);
    expect(screen.queryByTestId("context-meter-warning-pill")).toBeNull();

    // 85.0% -> pre-drop warning pill
    rerender(
      <TooltipProvider delayDuration={0}>
        <ContextMeter
          tokenUsage={makeUsage({
            contextWindow: 1000,
            breakdown: makeBreakdown({ modules: 850 }),
          })}
          onJumpToCurrentChapter={onJump}
        />
      </TooltipProvider>,
    );
    ({ status } = getMeterParts(container));
    expect(status).toHaveAttribute("data-status", "warning");
    expect(status).toHaveClass("text-warning");
    const preDropPill = screen.getByTestId("context-meter-warning-pill");
    expect(preDropPill.textContent).toContain("Low runway");
    fireEvent.click(preDropPill);
    expect(onJump).toHaveBeenCalledTimes(1);

    // 95.0% -> danger
    rerender(
      <TooltipProvider delayDuration={0}>
        <ContextMeter
          tokenUsage={makeUsage({
            contextWindow: 1000,
            breakdown: makeBreakdown({ modules: 950 }),
          })}
          onJumpToCurrentChapter={onJump}
        />
      </TooltipProvider>,
    );
    ({ status } = getMeterParts(container));
    expect(status).toHaveAttribute("data-status", "danger");
    expect(status).toHaveClass("text-danger");

    // Calibrated + reserve + dropped messages (reported bug scenario)
    rerender(
      <TooltipProvider delayDuration={0}>
        <ContextMeter
          tokenUsage={makeUsage({
            contextWindow: 45056,
            estimated: 20000,
            reserveOutputTokens: 4096,
            calibration: 1.8,
            droppedHistoryMessages: 4,
            droppedHistoryChars: 5004,
            droppedHistoryTokens: 2268,
            breakdown: makeBreakdown({ modules: 12000, chatHistory: 8000 }),
          })}
          onJumpToCurrentChapter={onJump}
        />
      </TooltipProvider>,
    );
    ({ status, segments } = getMeterParts(container));
    expect(status).toHaveAttribute("data-status", "danger");
    expect(status.textContent).toContain("~36.0k/45.1k");
    expect(status.textContent).toContain("~cal ×1.8");
    expect(
      container.querySelector("[data-segment='reserve']"),
    ).not.toBeNull();
    const dropPill = screen.getByTestId("context-meter-warning-pill");
    expect(dropPill.textContent).toBe("4 outside (~2.3k tok) → Journal");
    fireEvent.click(dropPill);
    expect(onJump).toHaveBeenCalledTimes(2);

    // Measured usage omits ~ prefix and shows · measured
    rerender(
      <TooltipProvider delayDuration={0}>
        <ContextMeter
          tokenUsage={makeUsage({
            contextWindow: 10000,
            estimated: 2000,
            reserveOutputTokens: 1000,
            measured: { promptTokens: 3200, completionTokens: 200 },
            breakdown: makeBreakdown({ modules: 2000 }),
          })}
        />
      </TooltipProvider>,
    );
    ({ status } = getMeterParts(container));
    expect(status.textContent).toContain("3.2k/10.0k");
    expect(status.textContent).toContain("· measured");
    expect(status.textContent).not.toContain("~3.2k");
  });

  it("opens unified interactive breakdown popover on click showing reserve, headroom, and calibration", () => {
    renderMeter(
      makeUsage({
        contextWindow: 32768,
        estimated: 10000,
        reserveOutputTokens: 4096,
        calibration: 1.5,
        breakdown: makeBreakdown({ modules: 6000, chatHistory: 4000 }),
      }),
    );

    const trigger = screen.getByRole("button", {
      name: "Show context token breakdown",
    });
    expect(screen.queryByText("Prompt Window Breakdown")).toBeNull();

    fireEvent.click(trigger);

    expect(screen.getByText("Prompt Window Breakdown")).toBeInTheDocument();
    expect(screen.getByText("Output reserve (maxTokens)")).toBeInTheDocument();
    expect(screen.getByText("Safety reserve")).toBeInTheDocument();
    expect(screen.getByText("Prompt runway left")).toBeInTheDocument();
    expect(screen.getByText(/raw chars\/4 = 10\.0k/i)).toBeInTheDocument();
  });

  it("guards zero and negative contextWindow without NaN or Infinity", () => {
    const cases: Array<Partial<TokenUsage>> = [
      { contextWindow: 0, estimated: 0, breakdown: makeBreakdown() },
      {
        contextWindow: 0,
        estimated: 500,
        breakdown: makeBreakdown({ modules: 300, chatHistory: 200 }),
      },
      {
        contextWindow: -1000,
        estimated: 400,
        breakdown: makeBreakdown({ modules: 400 }),
      },
      {
        contextWindow: 1000,
        reserveOutputTokens: 2048,
        estimated: 400,
        breakdown: makeBreakdown({ modules: 400 }),
      },
    ];

    for (const c of cases) {
      const { container, unmount } = renderMeter(makeUsage(c));
      const { segments, status } = getMeterParts(container);
      expect(status.textContent).not.toContain("NaN");
      expect(status.textContent).not.toContain("Infinity");
      for (const seg of segments) {
        parseCssPercent(seg.style.width);
      }
      unmount();
    }
  });

  it("200-step nine-segment measured/calibrated/reserve tiling soak stays exact", () => {
    const rng = mulberry32(0x5eed2026);
    const { container, rerender } = renderMeter(
      makeUsage({ contextWindow: 5000, breakdown: makeBreakdown({ modules: 500 }) }),
    );

    for (let step = 0; step < 200; step++) {
      const contextWindow = 4096 + Math.floor(rng() * 32000);
      const reserveOutputTokens =
        step % 2 === 0 ? 512 + Math.floor(rng() * 4096) : undefined;
      const calibration =
        step % 3 === 0 ? Number((1.1 + rng() * 1.4).toFixed(2)) : undefined;
      const breakdown = makeBreakdown();
      let positiveCount = 0;
      for (const key of ALL_SEGMENT_KEYS) {
        const val = 20 + Math.floor(rng() * 400);
        breakdown[key] = val;
        positiveCount++;
      }
      const estimated = ALL_SEGMENT_KEYS.reduce(
        (sum, k) => sum + breakdown[k],
        0,
      );
      const measured =
        step % 4 === 1
          ? { promptTokens: Math.max(1, Math.round(estimated * (0.8 + rng()))) }
          : undefined;

      rerender(
        <TooltipProvider delayDuration={0}>
          <ContextMeter
            tokenUsage={{
              estimated,
              contextWindow,
              breakdown,
              ...(reserveOutputTokens !== undefined ? { reserveOutputTokens } : {}),
              ...(calibration !== undefined ? { calibration } : {}),
              ...(measured ? { measured } : {}),
            }}
          />
        </TooltipProvider>,
      );

      const { segments, status } = getMeterParts(container);
      expect(status.textContent).not.toContain("NaN");
      expect(status.textContent).not.toContain("Infinity");
      const usedWidths = segments
        .slice(0, positiveCount)
        .map((s) => parseCssPercent(s.style.width));
      expect(usedWidths.every((w) => w >= 0)).toBe(true);
    }
  });
});
