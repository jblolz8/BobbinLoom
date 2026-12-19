import { describe, expect, it } from "vitest";
import {
  deriveChapterCoverage,
  deriveChapterVerdict,
  deriveDroppedHistoryTokens,
  deriveMeterTotals,
  deriveSummarizerPreflight,
  formatTokens,
  resolveChapterSummarizerPreflight,
  willTriggerCompaction,
} from "../src/client/utils/meterTotals";
import type {
  ProviderConnection,
  ProviderRegistry,
  TokenUsage,
} from "../src/client/api";
import type { TokenBreakdown } from "../src/client/api/playthroughs";

const breakdown: TokenBreakdown = {
  modules: 100,
  outputFormat: 500,
  lorebook: 0,
  storySoFar: 0,
  stateSummary: 300,
  chatHistory: 200,
  memoryEvents: 0,
  lorebookDepth: 0,
  userInput: 50,
};

describe("deriveMeterTotals", () => {
  it("uses the estimate when no measured usage exists", () => {
    const t = deriveMeterTotals({
      estimated: 1150,
      contextWindow: 32000,
      breakdown,
    });
    expect(t.total).toBe(1150);
    expect(t.scale).toBe(1);
    expect(t.remaining).toBe(32000 - 1150);
    expect(t.measured).toBe(false);
  });

  it("prefers measured prompt tokens and scales the segments to match", () => {
    const t = deriveMeterTotals({
      estimated: 1150,
      contextWindow: 32000,
      breakdown,
      measured: { promptTokens: 1610 },
    });
    expect(t.total).toBe(1610);
    expect(t.scale).toBeCloseTo(1610 / 1150, 5);
    // segments must still add up to the displayed total
    expect(t.total).toBeCloseTo(1150 * t.scale, 5);
    expect(t.measured).toBe(true);
  });

  it("never reports negative remaining space", () => {
    const t = deriveMeterTotals({
      estimated: 1150,
      contextWindow: 1000,
      breakdown,
    });
    expect(t.remaining).toBe(0);
  });

  it("keeps the bar tiling: every breakdown segment scaled by `scale` sums to `total`", () => {
    const t = deriveMeterTotals({
      estimated: 1150,
      contextWindow: 32000,
      breakdown,
      measured: { promptTokens: 1610 },
    });
    const segmentSum = (Object.values(breakdown) as number[]).reduce(
      (sum, n) => sum + n * t.scale,
      0,
    );
    expect(segmentSum).toBeCloseTo(t.total, 5);
    expect(segmentSum).toBeCloseTo(1610, 5);
  });

  it("guards the scale when the estimate is zero", () => {
    const empty: TokenBreakdown = {
      modules: 0,
      outputFormat: 0,
      lorebook: 0,
      storySoFar: 0,
      stateSummary: 0,
      chatHistory: 0,
      memoryEvents: 0,
      lorebookDepth: 0,
      userInput: 0,
    };
    const t = deriveMeterTotals({
      estimated: 0,
      contextWindow: 32000,
      breakdown: empty,
      measured: { promptTokens: 1610 },
    });
    expect(t.scale).toBe(1);
    expect(Number.isFinite(t.scale)).toBe(true);
    expect(t.total).toBe(1610);
    const segmentSum = (Object.values(empty) as number[]).reduce(
      (sum, n) => sum + n * t.scale,
      0,
    );
    expect(segmentSum).toBe(0);
  });

  it("scales calibrated unmeasured estimates, tiles segments to total, and subtracts reserve + safety from remaining", () => {
    const t = deriveMeterTotals({
      estimated: 20000,
      contextWindow: 45056,
      reserveOutputTokens: 4096,
      calibration: 1.8,
      droppedHistoryMessages: 4,
      droppedHistoryChars: 5004,
      droppedHistoryTokens: 2268,
      breakdown: {
        ...breakdown,
        modules: 10000,
        chatHistory: 9000,
        outputFormat: 500,
        stateSummary: 300,
        userInput: 200,
      },
    });
    expect(t.provenance).toBe("calibrated");
    expect(t.measured).toBe(false);
    expect(t.total).toBe(36000);
    expect(t.scale).toBeCloseTo(1.8, 5);
    expect(t.reserveTokens).toBe(4096 + 512);
    expect(t.usableBudget).toBe(45056 - 4608);
    expect(t.remaining).toBe(45056 - 4608 - 36000);
    expect(t.droppedTokens).toBe(2268);
    expect(t.statusTone).toBe("danger");
    expect(t.preDropWarning).toBe(false);
  });

  it("handles usableBudget === 0 safely without NaN or Infinity", () => {
    const t = deriveMeterTotals({
      estimated: 1000,
      contextWindow: 2048,
      reserveOutputTokens: 4096,
      breakdown,
    });
    expect(t.usableBudget).toBe(0);
    expect(t.remaining).toBe(0);
    expect(t.runwayPct).toBe(100);
    expect(Number.isFinite(t.runwayPct)).toBe(true);
    expect(t.statusTone).toBe("danger");
  });

  it("fires preDropWarning before messages drop and suppresses it once drops start", () => {
    const preDrop = deriveMeterTotals({
      estimated: 8600,
      contextWindow: 14608,
      reserveOutputTokens: 4096,
      breakdown,
    });
    expect(preDrop.usableBudget).toBe(10000);
    expect(preDrop.preDropWarning).toBe(true);
    expect(preDrop.statusTone).toBe("warning");

    const alreadyDropping = deriveMeterTotals({
      estimated: 8600,
      contextWindow: 14608,
      reserveOutputTokens: 4096,
      droppedHistoryMessages: 2,
      breakdown,
    });
    expect(alreadyDropping.preDropWarning).toBe(false);
    expect(alreadyDropping.statusTone).toBe("danger");
  });

  it("derives dropped history tokens, clamped coverage, singular/plural verdicts, and compaction pre-flight", () => {
    expect(formatTokens(1251)).toBe("1.3k");
    expect(formatTokens(850)).toBe("850");

    expect(
      deriveDroppedHistoryTokens({
        estimated: 1000,
        contextWindow: 8000,
        droppedHistoryChars: 400,
        calibration: 2,
        breakdown,
      }),
    ).toBe(200);
    expect(
      deriveDroppedHistoryTokens({
        estimated: 1000,
        contextWindow: 8000,
        droppedHistoryChars: 400,
        droppedHistoryTokens: 216,
        calibration: 2,
        breakdown,
      }),
    ).toBe(216);

    expect(deriveChapterCoverage(10, 15)).toEqual({
      visible: 10,
      outside: 10,
      inside: 0,
      outsidePct: 100,
      insidePct: 0,
    });

    // Singular grammar check (1 message "is" outside)
    const singularVerdict = deriveChapterVerdict({
      visibleCount: 12,
      tokenUsage: {
        estimated: 7000,
        contextWindow: 12000,
        reserveOutputTokens: 1000,
        droppedHistoryMessages: 1,
        droppedHistoryTokens: 320,
        breakdown: { ...breakdown, chatHistory: 4000, modules: 2000 },
      },
    });
    expect(singularVerdict.kind).toBe("close_recommended");
    expect(singularVerdict.title).toContain("1 earlier message (~320 tok) is outside");

    // Bottleneck verdict when maxTokens >= 35% of window
    const bottleneck = deriveChapterVerdict({
      visibleCount: 10,
      tokenUsage: {
        estimated: 15000,
        contextWindow: 32768,
        reserveOutputTokens: 16384,
        droppedHistoryMessages: 4,
        droppedHistoryTokens: 1600,
        breakdown: { ...breakdown, chatHistory: 4000, modules: 10000 },
      },
    });
    expect(bottleneck.kind).toBe("bottleneck");
    expect(bottleneck.title).toContain("4 earlier messages (~1.6k tok) are outside");
    expect(bottleneck.body).toContain("Output Reserve");

    // < 6 messages gate suppresses unconditional close advice
    const underMin = deriveChapterVerdict({
      visibleCount: 4,
      tokenUsage: {
        estimated: 7500,
        contextWindow: 12000,
        reserveOutputTokens: 4096,
        droppedHistoryMessages: 2,
        droppedHistoryTokens: 600,
        breakdown,
      },
    });
    expect(underMin.kind).toBe("under_min");
    expect(underMin.body).toContain("unlocks at 6 messages");

    expect(willTriggerCompaction(2)).toBe(false);
    expect(willTriggerCompaction(3)).toBe(true);

    const preflight = deriveSummarizerPreflight({
      visibleChars: 40000,
      calibration: 1.5,
      summarizerContextWindow: 18000,
      summarizerMaxTokens: 2048,
    });
    expect(preflight?.tight).toBe(true);
  });
});

const EMPTY_BREAKDOWN: TokenBreakdown = {
  modules: 0,
  outputFormat: 0,
  lorebook: 0,
  storySoFar: 0,
  stateSummary: 0,
  chatHistory: 0,
  memoryEvents: 0,
  lorebookDepth: 0,
  userInput: 0,
};

const BREAKDOWN_KEYS: readonly (keyof TokenBreakdown)[] = [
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

describe("meterTotals contract, boundary, and soak suite", () => {
  it("deriveChapterVerdict_EnforcesReclaimCeilingZeroKeptSubcaseAndFixedPromptBottleneck", () => {
    // Arrange & Act: reclaim ceiling invariant (must quote scaled kept chatHistory, not dropped or sum)
    const closeRecommended = deriveChapterVerdict({
      visibleCount: 10,
      tokenUsage: {
        estimated: 5000,
        contextWindow: 20000,
        reserveOutputTokens: 2000,
        calibration: 2,
        droppedHistoryMessages: 5,
        droppedHistoryTokens: 15000,
        breakdown: {
          ...EMPTY_BREAKDOWN,
          modules: 3000,
          chatHistory: 2000,
        },
      },
    });

    // Assert
    expect(closeRecommended.kind).toBe("close_recommended");
    expect(closeRecommended.tone).toBe("warn");
    expect(closeRecommended.body).toContain("free ~4.0k tokens");
    expect(closeRecommended.body).not.toContain("15.0k");
    expect(closeRecommended.body).not.toContain("19.0k");

    // Arrange & Act: zero-kept chatHistory subcase
    const zeroKept = deriveChapterVerdict({
      visibleCount: 8,
      tokenUsage: {
        estimated: 3000,
        contextWindow: 10000,
        reserveOutputTokens: 1000,
        calibration: 2,
        droppedHistoryMessages: 2,
        droppedHistoryTokens: 500,
        breakdown: {
          ...EMPTY_BREAKDOWN,
          modules: 3000,
          chatHistory: 0,
        },
      },
    });

    // Assert
    expect(zeroKept.kind).toBe("close_recommended");
    expect(zeroKept.body).toBe(
      "Close this Chapter to preserve them in Story So Far.",
    );

    // Arrange & Act: exact 0.72 fixed prompt bottleneck boundary with droppedMessages > 0
    const atThreshold = deriveChapterVerdict({
      visibleCount: 10,
      tokenUsage: {
        estimated: 8000,
        contextWindow: 10512,
        reserveOutputTokens: 0,
        droppedHistoryMessages: 2,
        droppedHistoryTokens: 600,
        breakdown: {
          ...EMPTY_BREAKDOWN,
          modules: 7200,
          chatHistory: 800,
        },
      },
    });
    const belowThreshold = deriveChapterVerdict({
      visibleCount: 10,
      tokenUsage: {
        estimated: 8000,
        contextWindow: 10512,
        reserveOutputTokens: 0,
        droppedHistoryMessages: 2,
        droppedHistoryTokens: 600,
        breakdown: {
          ...EMPTY_BREAKDOWN,
          modules: 7199,
          chatHistory: 801,
        },
      },
    });

    // Assert
    expect(atThreshold.kind).toBe("bottleneck");
    expect(atThreshold.body).toContain(
      "Fixed Prompt blocks (~7.2k tok, 72% of usable budget)",
    );
    expect(atThreshold.body).not.toContain("Output Reserve");
    expect(belowThreshold.kind).toBe("close_recommended");
  });

  it("deriveChapterVerdict_FullWindowExhaustionWithZeroDrops_ClassifiesAllThreeSubBranches", () => {
    // 3a: pre_drop when fixed ratio is just below 0.72 and reserve ratio is below 0.35
    const preDrop = deriveChapterVerdict({
      visibleCount: 6,
      tokenUsage: {
        estimated: 10000,
        contextWindow: 10512,
        reserveOutputTokens: 0,
        droppedHistoryMessages: 0,
        breakdown: {
          ...EMPTY_BREAKDOWN,
          modules: 7199,
          chatHistory: 2801,
        },
      },
    });

    expect(preDrop.kind).toBe("pre_drop");
    expect(preDrop.tone).toBe("warn");
    expect(preDrop.title).toBe("Prompt window is full");
    expect(preDrop.body).toContain("All 6 messages still fit on the last check");
    expect(preDrop.body).toContain("no prompt runway remains");

    // 3b: Fixed Prompt blocks bottleneck at exact 0.72
    const fixedBottleneck = deriveChapterVerdict({
      visibleCount: 6,
      tokenUsage: {
        estimated: 10000,
        contextWindow: 10512,
        reserveOutputTokens: 0,
        droppedHistoryMessages: 0,
        breakdown: {
          ...EMPTY_BREAKDOWN,
          modules: 7200,
          chatHistory: 2800,
        },
      },
    });

    expect(fixedBottleneck.kind).toBe("bottleneck");
    expect(fixedBottleneck.title).toBe("Prompt window is full");
    expect(fixedBottleneck.body).toContain(
      "Fixed Prompt blocks (~7.2k tok, 72% of usable budget)",
    );

    // 3c: Output Reserve bottleneck when reserveRatio >= 0.35
    const reserveBottleneck = deriveChapterVerdict({
      visibleCount: 6,
      tokenUsage: {
        estimated: 5488,
        contextWindow: 10000,
        reserveOutputTokens: 4000,
        droppedHistoryMessages: 0,
        breakdown: {
          ...EMPTY_BREAKDOWN,
          modules: 2000,
          chatHistory: 3488,
        },
      },
    });

    expect(reserveBottleneck.kind).toBe("bottleneck");
    expect(reserveBottleneck.title).toBe("Prompt window is full");
    expect(reserveBottleneck.body).toContain(
      "Output Reserve (maxTokens = 4.0k, 40% of window)",
    );

    // Zero-window healthy edge
    const zeroWindowHealthy = deriveChapterVerdict({
      visibleCount: 0,
      tokenUsage: {
        estimated: 0,
        contextWindow: 0,
        breakdown: EMPTY_BREAKDOWN,
      },
    });

    expect(zeroWindowHealthy.kind).toBe("healthy");
  });

  it("deriveMeterTotals_And_SummarizerPreflight_ExactStepThresholdsAndCalibrationIsolation", () => {
    // preDropWarning step at usableBudget = 3999 vs 4000 with remaining = 2000 (runwayPct < 85)
    const belowBudgetStep = deriveMeterTotals({
      estimated: 1999,
      contextWindow: 4511,
      reserveOutputTokens: 0,
      droppedHistoryMessages: 0,
      breakdown: EMPTY_BREAKDOWN,
    });
    const atBudgetStep = deriveMeterTotals({
      estimated: 2000,
      contextWindow: 4512,
      reserveOutputTokens: 0,
      droppedHistoryMessages: 0,
      breakdown: EMPTY_BREAKDOWN,
    });

    expect(belowBudgetStep.usableBudget).toBe(3999);
    expect(belowBudgetStep.remaining).toBe(2000);
    expect(belowBudgetStep.runwayPct).toBeLessThan(85);
    expect(belowBudgetStep.preDropWarning).toBe(false);

    expect(atBudgetStep.usableBudget).toBe(4000);
    expect(atBudgetStep.remaining).toBe(2000);
    expect(atBudgetStep.runwayPct).toBeLessThan(85);
    expect(atBudgetStep.preDropWarning).toBe(true);

    // reserveOutputTokens: 0 still activates 512 safety reserve; negative/fractional drops floor to 0
    for (const droppedHistoryMessages of [-1, 0.9]) {
      const totals = deriveMeterTotals({
        estimated: 500,
        contextWindow: 2048,
        reserveOutputTokens: 0,
        droppedHistoryMessages,
        droppedHistoryTokens: 500,
        breakdown: EMPTY_BREAKDOWN,
      });
      expect(totals.safetyReserve).toBe(512);
      expect(totals.reserveTokens).toBe(512);
      expect(totals.usableBudget).toBe(1536);
      expect(totals.droppedMessages).toBe(0);
    }

    // willTriggerCompaction step boundaries
    expect(willTriggerCompaction(2)).toBe(false);
    expect(willTriggerCompaction(3)).toBe(true);
    expect(willTriggerCompaction(3.9)).toBe(true);
    expect(willTriggerCompaction(4)).toBe(true);
    expect(willTriggerCompaction(-1)).toBe(false);

    // deriveSummarizerPreflight output reserve floor: Math.max(2048, summarizerMaxTokens ?? 1200)
    const floor1200 = deriveSummarizerPreflight({
      visibleChars: 4000,
      summarizerContextWindow: 10000,
      summarizerMaxTokens: 1200,
    });
    const floor2048 = deriveSummarizerPreflight({
      visibleChars: 4000,
      summarizerContextWindow: 10000,
      summarizerMaxTokens: 2048,
    });
    const above2049 = deriveSummarizerPreflight({
      visibleChars: 4000,
      summarizerContextWindow: 10000,
      summarizerMaxTokens: 2049,
    });

    expect(floor1200?.ceiling).toBe(7440);
    expect(floor2048?.ceiling).toBe(7440);
    expect(above2049?.ceiling).toBe(7439);

    // ceiling === 0 with visibleChars > 0 is always tight
    const zeroCeiling = deriveSummarizerPreflight({
      visibleChars: 4,
      summarizerContextWindow: 2560,
      summarizerMaxTokens: 2048,
    });
    expect(zeroCeiling).toEqual({
      transcriptTokens: 1,
      ceiling: 0,
      tight: true,
    });

    // Straddling 0.85 * ceiling (8500 for ceiling = 10000) by -1, 0, and +1 token
    const belowTight = deriveSummarizerPreflight({
      visibleChars: 33996,
      summarizerContextWindow: 12560,
      summarizerMaxTokens: 2048,
    });
    const atTightBoundary = deriveSummarizerPreflight({
      visibleChars: 34000,
      summarizerContextWindow: 12560,
      summarizerMaxTokens: 2048,
    });
    const aboveTight = deriveSummarizerPreflight({
      visibleChars: 34004,
      summarizerContextWindow: 12560,
      summarizerMaxTokens: 2048,
    });

    expect(belowTight).toEqual({
      transcriptTokens: 8499,
      ceiling: 10000,
      tight: false,
    });
    expect(atTightBoundary).toEqual({
      transcriptTokens: 8500,
      ceiling: 10000,
      tight: false,
    });
    expect(aboveTight).toEqual({
      transcriptTokens: 8501,
      ceiling: 10000,
      tight: true,
    });

    // resolveChapterSummarizerPreflight (id, model) calibration isolation matrix
    const registry = makeIsolationRegistry({ chapter: null });

    expect(
      resolveChapterSummarizerPreflight({
        registry,
        selectedProviderId: "conn_story",
        playthroughTextProviderId: "conn_story",
        visibleChars: 16800,
        storyCalibration: 2.5,
      }),
    ).toEqual({
      transcriptTokens: 10500,
      ceiling: 28160,
      tight: false,
    });

    expect(
      resolveChapterSummarizerPreflight({
        registry,
        selectedProviderId: "conn_mirror",
        playthroughTextProviderId: "conn_story",
        visibleChars: 16800,
        storyCalibration: 2.5,
      }),
    ).toEqual({
      transcriptTokens: 4200,
      ceiling: 28160,
      tight: false,
    });

    expect(
      resolveChapterSummarizerPreflight({
        registry,
        selectedProviderId: "conn_chapter",
        playthroughTextProviderId: "conn_story",
        visibleChars: 16800,
        storyCalibration: 2.5,
      }),
    ).toEqual({
      transcriptTokens: 4200,
      ceiling: 62976,
      tight: false,
    });

    expect(
      resolveChapterSummarizerPreflight({
        registry,
        playthroughTextProviderId: "conn_story",
        visibleChars: 16800,
        storyCalibration: 2.5,
      }),
    ).toEqual({
      transcriptTokens: 10500,
      ceiling: 28160,
      tight: false,
    });
  });

  it("resolveChapterSummarizerPreflight_EmptySelectionWithPinnedPlaythrough_MatchesServerTaskFallbackContract", () => {
    // Submitting providerId === "" omits providerId on POST /close-chapter, so server
    // resolvePlaythroughTaskConn resolves playthroughTextProviderId > active.
    const registry = makeIsolationRegistry({ chapter: null });

    const result = resolveChapterSummarizerPreflight({
      registry,
      selectedProviderId: "",
      playthroughTextProviderId: "conn_story",
      visibleChars: 16800,
      storyCalibration: 2.5,
    });

    expect(result).toEqual({
      transcriptTokens: 10500,
      ceiling: 28160,
      tight: false,
    });
  });

  it("meterTotals_500StepDeterministicSoak_EnforcesFiniteBoundsCoverageAndReclaimInvariant", () => {
    const rng = mulberry32(0x57e11a01);

    for (let i = 0; i < 500; i++) {
      const generatedBreakdown: TokenBreakdown = { ...EMPTY_BREAKDOWN };
      let estimated = 0;
      for (const key of BREAKDOWN_KEYS) {
        const value = rng() < 0.2 ? 0 : Math.floor(rng() * 4000);
        generatedBreakdown[key] = value;
        estimated += value;
      }

      const contextWindow = rng() < 0.05 ? 0 : Math.floor(rng() * 65537);
      const reserveOutputTokens =
        rng() < 0.7 ? Math.floor(rng() * 16385) : undefined;
      const calibration = 0.5 + rng() * 3.5;
      const measured =
        rng() < 0.4
          ? { promptTokens: Math.floor(rng() * (2 * estimated + 1)) }
          : undefined;
      const droppedHistoryMessages = Math.floor(rng() * 31);
      const droppedHistoryTokens =
        droppedHistoryMessages > 0
          ? Math.floor(rng() * (10 * generatedBreakdown.chatHistory + 1))
          : 0;
      const visibleCount = Math.floor(rng() * 41);

      const tokenUsage: TokenUsage = {
        estimated,
        contextWindow,
        breakdown: generatedBreakdown,
        calibration,
        droppedHistoryMessages,
        droppedHistoryTokens,
        ...(reserveOutputTokens !== undefined ? { reserveOutputTokens } : {}),
        ...(measured !== undefined ? { measured } : {}),
      };

      const totals = deriveMeterTotals(tokenUsage);
      const coverage = deriveChapterCoverage(
        visibleCount,
        totals.droppedMessages,
      );
      const verdict = deriveChapterVerdict({
        visibleCount,
        tokenUsage,
        totals,
      });

      const step = `step ${i}`;
      expect(Number.isFinite(totals.total), step).toBe(true);
      expect(Number.isFinite(totals.scale), step).toBe(true);
      expect(Number.isFinite(totals.remaining), step).toBe(true);
      expect(Number.isFinite(totals.runwayPct), step).toBe(true);
      expect(Number.isFinite(totals.droppedTokens), step).toBe(true);
      expect(Number.isFinite(coverage.outsidePct), step).toBe(true);
      expect(Number.isFinite(coverage.insidePct), step).toBe(true);

      expect(totals.runwayPct, step).toBeGreaterThanOrEqual(0);
      expect(totals.runwayPct, step).toBeLessThanOrEqual(100);
      expect(totals.remaining, step).toBeGreaterThanOrEqual(0);
      expect(coverage.outside + coverage.inside, step).toBe(coverage.visible);

      const chatHistoryScaled = Math.round(
        generatedBreakdown.chatHistory * totals.scale,
      );
      if (verdict.kind === "close_recommended" && chatHistoryScaled > 0) {
        expect(verdict.body, step).toContain(
          `free ~${formatTokens(chatHistoryScaled)} tokens`,
        );
      }
    }
  });
});

function makeTextConn(params: {
  id: string;
  model: string;
  contextWindow: number;
  maxTokens: number;
}): ProviderConnection {
  return {
    id: params.id,
    kind: "text",
    label: params.id,
    baseUrl: "https://example.invalid/v1",
    model: params.model,
    temperature: 0.7,
    maxTokens: params.maxTokens,
    contextWindow: params.contextWindow,
    hasApiKey: true,
    apiKeyMasked: "sk-***",
  };
}

function makeIsolationRegistry(
  taskProviders?: ProviderRegistry["taskProviders"],
): ProviderRegistry {
  const base: ProviderRegistry = {
    activeTextProviderId: "conn_active",
    activeImageProviderId: "",
    connections: [
      makeTextConn({
        id: "conn_active",
        model: "active-v1",
        contextWindow: 8192,
        maxTokens: 1024,
      }),
      makeTextConn({
        id: "conn_story",
        model: "story-v1",
        contextWindow: 32768,
        maxTokens: 4096,
      }),
      makeTextConn({
        id: "conn_mirror",
        model: "story-v1",
        contextWindow: 32768,
        maxTokens: 4096,
      }),
      makeTextConn({
        id: "conn_chapter",
        model: "chapter-v1",
        contextWindow: 65536,
        maxTokens: 2048,
      }),
    ],
    warnings: [],
  };
  return taskProviders !== undefined ? { ...base, taskProviders } : base;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
