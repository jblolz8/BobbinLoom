import {
  COMPACT_TRIGGER_COUNT,
  MIN_CHAPTER_MESSAGES,
  VERBATIM_CHAPTER_LIMIT,
} from "../../engine/chapterLifecycle";
import { CONTEXT_SAFETY_RESERVE } from "../../engine/promptTimeline";
import type { ProviderRegistry, TokenUsage } from "../api";
import { getTaskOverrideId } from "../components/settings/providers/providerOverrideDescriptors";

export type MeterProvenance = "measured" | "calibrated" | "estimated";
export type MeterStatusTone = "normal" | "warning" | "danger";

export type MeterTotals = {
  /** Tokens shown in the label and used for prompt headroom calculation. */
  total: number;
  /** Multiplier applied to each breakdown segment so the bar tiles cleanly to `total`. */
  scale: number;
  /** Remaining prompt headroom (`usableBudget - total`) before chat history starts dropping. */
  remaining: number;
  /** True when `total` is the provider's real prompt count rather than an estimate. */
  measured: boolean;
  /** Measurement provenance: provider-reported, calibrated pre-turn estimate, or raw chars/4. */
  provenance: MeterProvenance;
  /** Effective self-calibration multiplier (`>= 1`). */
  calibration: number;
  /** Output tokens reserved for completion (`maxTokens`), or `0` on legacy payloads. */
  reserveOutputTokens: number;
  /** Safety reserve (`512`) when `reserveOutputTokens` is known, else `0` on legacy payloads. */
  safetyReserve: number;
  /** Total non-prompt reservation (`reserveOutputTokens + safetyReserve`). */
  reserveTokens: number;
  /** Effective prompt budget (`max(0, contextWindow - reserveTokens)`). */
  usableBudget: number;
  /** Percentage of `usableBudget` consumed (`[0, 100]`). */
  runwayPct: number;
  /** Number of visible current-chapter messages excluded by the token budget. */
  droppedMessages: number;
  /** Estimated calibrated + overhead tokens for excluded messages. */
  droppedTokens: number;
  /** True when no messages have dropped yet but prompt runway is nearly exhausted. */
  preDropWarning: boolean;
  /** Visual status tone derived from drops and prompt runway. */
  statusTone: MeterStatusTone;
};

export function formatTokens(n: number): string {
  const safe = Number.isFinite(n) && n > 0 ? n : 0;
  if (safe >= 1000) return `${(safe / 1000).toFixed(1)}k`;
  return String(Math.round(safe));
}

export function formatPct(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0%";
  if (n < 0.1) return "<0.1%";
  return `${n.toFixed(1)}%`;
}

/**
 * Derive dropped history token count from `TokenUsage`, preferring the exact
 * server-calculated calibrated + overhead `droppedHistoryTokens` and falling
 * back to `Math.ceil((droppedHistoryChars / 4) * calibration)` on legacy payloads.
 */
export function deriveDroppedHistoryTokens(tokenUsage: TokenUsage): number {
  if (
    typeof tokenUsage.droppedHistoryTokens === "number" &&
    Number.isFinite(tokenUsage.droppedHistoryTokens) &&
    tokenUsage.droppedHistoryTokens > 0
  ) {
    return Math.ceil(tokenUsage.droppedHistoryTokens);
  }
  const chars = tokenUsage.droppedHistoryChars ?? 0;
  if (!Number.isFinite(chars) || chars <= 0) return 0;
  const cal =
    typeof tokenUsage.calibration === "number" &&
    Number.isFinite(tokenUsage.calibration) &&
    tokenUsage.calibration > 1
      ? tokenUsage.calibration
      : 1;
  return Math.ceil((chars / 4) * cal);
}

/**
 * Hybrid A+B meter calculation:
 * - Bar width uses the full `contextWindow` (with `reserveTokens` locked on the right).
 * - Headroom (`remaining`), percentage (`runwayPct`), and warning tones track
 *   the **usable prompt budget** (`contextWindow - reserveOutputTokens - 512`),
 *   matching server eviction math in `assembleTurnPrompt`.
 * - Segments scale by `total / estimated` for BOTH `measured` and `calibrated`
 *   estimates so per-segment attribution always agrees with `total`.
 * - Backward compatible: when `reserveOutputTokens` and `calibration` are omitted,
 *   `reserveTokens = 0`, `usableBudget = contextWindow`, and `remaining = contextWindow - total`.
 */
export function deriveMeterTotals(tokenUsage: TokenUsage): MeterTotals {
  const safeWindow =
    Number.isFinite(tokenUsage.contextWindow) && tokenUsage.contextWindow > 0
      ? tokenUsage.contextWindow
      : 0;
  const hasReserve =
    typeof tokenUsage.reserveOutputTokens === "number" &&
    Number.isFinite(tokenUsage.reserveOutputTokens) &&
    tokenUsage.reserveOutputTokens >= 0;
  const reserveOutputTokens = hasReserve ? tokenUsage.reserveOutputTokens! : 0;
  const safetyReserve = hasReserve ? CONTEXT_SAFETY_RESERVE : 0;
  const reserveTokens = reserveOutputTokens + safetyReserve;
  const usableBudget = Math.max(0, safeWindow - reserveTokens);

  const measuredPrompt = tokenUsage.measured?.promptTokens;
  const measured =
    typeof measuredPrompt === "number" &&
    Number.isFinite(measuredPrompt) &&
    measuredPrompt > 0;
  const calibration =
    typeof tokenUsage.calibration === "number" &&
    Number.isFinite(tokenUsage.calibration) &&
    tokenUsage.calibration > 1
      ? tokenUsage.calibration
      : 1;

  const provenance: MeterProvenance = measured
    ? "measured"
    : calibration > 1
      ? "calibrated"
      : "estimated";

  const safeEstimated =
    Number.isFinite(tokenUsage.estimated) && tokenUsage.estimated > 0
      ? tokenUsage.estimated
      : 0;

  const total = measured
    ? measuredPrompt!
    : provenance === "calibrated"
      ? Math.ceil(safeEstimated * calibration)
      : safeEstimated;

  const scale =
    safeEstimated > 0 && total !== safeEstimated ? total / safeEstimated : 1;

  const remaining = Math.max(0, usableBudget - total);
  const runwayPct =
    usableBudget > 0
      ? Math.min(100, Math.max(0, (total / usableBudget) * 100))
      : total > 0
        ? 100
        : 0;

  const droppedMessages = Math.max(
    0,
    Math.floor(tokenUsage.droppedHistoryMessages ?? 0),
  );
  const droppedTokens =
    droppedMessages > 0 ? deriveDroppedHistoryTokens(tokenUsage) : 0;

  const preDropWarning =
    droppedMessages === 0 &&
    usableBudget > 0 &&
    (runwayPct >= 85 || (usableBudget >= 4000 && remaining <= 2000));

  const statusTone: MeterStatusTone =
    droppedMessages > 0 || runwayPct >= 95
      ? "danger"
      : preDropWarning
        ? "warning"
        : "normal";

  return {
    total,
    scale,
    remaining,
    measured,
    provenance,
    calibration,
    reserveOutputTokens,
    safetyReserve,
    reserveTokens,
    usableBudget,
    runwayPct,
    droppedMessages,
    droppedTokens,
    preDropWarning,
    statusTone,
  };
}

export type ChapterCoverage = {
  visible: number;
  outside: number;
  inside: number;
  outsidePct: number;
  insidePct: number;
};

export function deriveChapterCoverage(
  visibleCount: number,
  droppedCount: number,
): ChapterCoverage {
  const visible = Math.max(0, Math.floor(visibleCount));
  const outside = Math.min(Math.max(0, Math.floor(droppedCount)), visible);
  const inside = visible - outside;
  const outsidePct = visible > 0 ? (outside / visible) * 100 : 0;
  const insidePct = visible > 0 ? (inside / visible) * 100 : 100;
  return { visible, outside, inside, outsidePct, insidePct };
}

export type ChapterVerdict = {
  kind:
    | "under_min"
    | "bottleneck"
    | "close_recommended"
    | "pre_drop"
    | "healthy";
  tone: "neutral" | "warn";
  title: string;
  body: string;
};

export function deriveChapterVerdict(params: {
  visibleCount: number;
  tokenUsage: TokenUsage;
  totals?: MeterTotals;
}): ChapterVerdict {
  const { visibleCount, tokenUsage } = params;
  const totals = params.totals ?? deriveMeterTotals(tokenUsage);
  const {
    droppedMessages,
    droppedTokens,
    preDropWarning,
    remaining,
    reserveOutputTokens,
    usableBudget,
    total,
    scale,
  } = totals;

  const droppedVerb = droppedMessages === 1 ? "is" : "are";
  const droppedNoun = droppedMessages === 1 ? "message" : "messages";
  const droppedTokSuffix =
    droppedTokens > 0 ? ` (~${formatTokens(droppedTokens)} tok)` : "";

  const safeWindow =
    Number.isFinite(tokenUsage.contextWindow) && tokenUsage.contextWindow > 0
      ? tokenUsage.contextWindow
      : 0;
  const chatHistoryScaled = Math.round(
    (tokenUsage.breakdown.chatHistory ?? 0) * scale,
  );
  const nonHistoryTokens = Math.max(0, total - chatHistoryScaled);
  const reserveRatio = safeWindow > 0 ? reserveOutputTokens / safeWindow : 0;
  const fixedRatioOfUsable =
    usableBudget > 0 ? nonHistoryTokens / usableBudget : 1;

  if (visibleCount < MIN_CHAPTER_MESSAGES && (droppedMessages > 0 || preDropWarning)) {
    return {
      kind: "under_min",
      tone: "warn",
      title: `Tight prompt budget (${visibleCount} ${visibleCount === 1 ? "message" : "messages"} so far)`,
      body:
        droppedMessages > 0
          ? `${droppedMessages} earlier ${droppedNoun}${droppedTokSuffix} ${droppedVerb} outside the prompt window. Output reserve and fixed prompt blocks leave limited chat room — check Max Tokens or active Lorebooks/Cast. Closing unlocks at ${MIN_CHAPTER_MESSAGES} messages.`
          : `Only ${formatTokens(remaining)} prompt runway left. Output reserve and fixed prompt blocks leave limited chat room — closing unlocks at ${MIN_CHAPTER_MESSAGES} messages.`,
    };
  }

  if (
    droppedMessages > 0 &&
    (reserveRatio >= 0.35 || fixedRatioOfUsable >= 0.72)
  ) {
    const driver =
      reserveRatio >= 0.35
        ? `Output Reserve (maxTokens = ${formatTokens(reserveOutputTokens)}, ${Math.round(reserveRatio * 100)}% of window)`
        : `Fixed Prompt blocks (~${formatTokens(nonHistoryTokens)} tok, ${Math.round(fixedRatioOfUsable * 100)}% of usable budget)`;
    return {
      kind: "bottleneck",
      tone: "warn",
      title: `${droppedMessages} earlier ${droppedNoun}${droppedTokSuffix} ${droppedVerb} outside the prompt window`,
      body: `${driver} uses most of your capacity. Closing this Chapter preserves those beats in Story So Far, but lowering Max Tokens or trimming Lorebooks/Cast will reclaim much more runway.`,
    };
  }

  if (droppedMessages > 0) {
    // Only kept `chatHistory` sits inside the active prompt; already-dropped
    // messages occupy 0 active prompt tokens and are preserved into Story So Far.
    const chapterReclaimEst = chatHistoryScaled;
    return {
      kind: "close_recommended",
      tone: "warn",
      title: `${droppedMessages} earlier ${droppedNoun}${droppedTokSuffix} ${droppedVerb} outside the prompt window`,
      body:
        chapterReclaimEst > 0
          ? `Close this Chapter to preserve all ${visibleCount} messages in Story So Far and free ~${formatTokens(chapterReclaimEst)} tokens of active prompt runway.`
          : `Close this Chapter to preserve them in Story So Far.`,
    };
  }

  // Prompt runway is completely exhausted (`remaining === 0`) even though 0 messages
  // have dropped yet (e.g., first measured turn or MIN_HISTORY_MESSAGES = 2 floor).
  if (remaining === 0 && total > 0) {
    if (reserveRatio >= 0.35 || fixedRatioOfUsable >= 0.72) {
      const driver =
        reserveRatio >= 0.35
          ? `Output Reserve (maxTokens = ${formatTokens(reserveOutputTokens)}, ${Math.round(reserveRatio * 100)}% of window)`
          : `Fixed Prompt blocks (~${formatTokens(nonHistoryTokens)} tok, ${Math.round(fixedRatioOfUsable * 100)}% of usable budget)`;
      return {
        kind: "bottleneck",
        tone: "warn",
        title: "Prompt window is full",
        body: `${driver} leaves no remaining prompt runway — older turns will slip out on the next message. Lowering Max Tokens or trimming Lorebooks/Cast will reclaim the most room.`,
      };
    }
    return {
      kind: "pre_drop",
      tone: "warn",
      title: "Prompt window is full",
      body: `All ${visibleCount} messages still fit on the last check, but no prompt runway remains — older turns will slip out on the next message. Consider closing this Chapter now.`,
    };
  }

  if (preDropWarning) {
    return {
      kind: "pre_drop",
      tone: "warn",
      title: `Approaching prompt window limit (~${formatTokens(remaining)} left)`,
      body: `All ${visibleCount} messages still fit right now, but older turns will begin slipping outside the prompt window soon. Good moment to close this Chapter when the scene pauses.`,
    };
  }

  return {
    kind: "healthy",
    tone: "neutral",
    title: "All current-chapter messages fit in prompt",
    body:
      visibleCount > 0
        ? `All ${visibleCount} ${visibleCount === 1 ? "message fits" : "messages fit"} inside the active prompt window (${formatTokens(remaining)} prompt runway remaining).`
        : `No messages in this Chapter yet (${formatTokens(remaining)} prompt runway available).`,
  };
}

/** True when closing the current Chapter will exceed `VERBATIM_CHAPTER_LIMIT`
 *  and trigger an automatic `Earlier Story` compaction pass. */
export function willTriggerCompaction(uncompactedChapterCount: number): boolean {
  return (
    Math.max(0, Math.floor(uncompactedChapterCount)) + 1 >=
    COMPACT_TRIGGER_COUNT
  );
}

export { MIN_CHAPTER_MESSAGES, VERBATIM_CHAPTER_LIMIT };

/** Quiet pre-flight check estimating whether the raw chapter transcript is
 *  approaching the chapter summarizer connection's window. */
export function deriveSummarizerPreflight(params: {
  visibleChars: number;
  calibration?: number;
  summarizerContextWindow?: number;
  summarizerMaxTokens?: number;
}): {
  transcriptTokens: number;
  ceiling: number;
  tight: boolean;
} | null {
  const {
    visibleChars,
    calibration = 1,
    summarizerContextWindow,
    summarizerMaxTokens,
  } = params;
  if (
    !summarizerContextWindow ||
    !Number.isFinite(summarizerContextWindow) ||
    summarizerContextWindow <= 0
  ) {
    return null;
  }
  const safeCal = Number.isFinite(calibration) && calibration > 1 ? calibration : 1;
  const transcriptTokens = Math.ceil((Math.max(0, visibleChars) / 4) * safeCal);
  const outputReserve = Math.max(2048, summarizerMaxTokens ?? 1200);
  const ceiling = Math.max(
    0,
    summarizerContextWindow - outputReserve - CONTEXT_SAFETY_RESERVE,
  );
  return {
    transcriptTokens,
    ceiling,
    tight: ceiling > 0 ? transcriptTokens > ceiling * 0.85 : transcriptTokens > 0,
  };
}

/**
 * Resolve the effective chapter-summarizer connection and compute its pre-flight
 * transcript check, applying `storyCalibration` ONLY when the resolved summarizer
 * uses the exact same connection ID & model as the playthrough's story-turn provider.
 */
export function resolveChapterSummarizerPreflight(params: {
  registry: ProviderRegistry | null | undefined;
  selectedProviderId?: string;
  playthroughTextProviderId?: string | null;
  visibleChars: number;
  storyCalibration?: number;
}): {
  transcriptTokens: number;
  ceiling: number;
  tight: boolean;
} | null {
  const {
    registry,
    selectedProviderId,
    playthroughTextProviderId,
    visibleChars,
    storyCalibration = 1,
  } = params;
  if (!registry) return null;

  const textConnections = registry.connections.filter((c) => c.kind === "text");
  if (textConnections.length === 0) return null;

  const findConn = (id?: string | null) => {
    const trimmed = id?.trim();
    return trimmed ? textConnections.find((c) => c.id === trimmed) : undefined;
  };

  const activeConn =
    findConn(registry.activeTextProviderId) ?? textConnections[0];
  const storyConn = findConn(playthroughTextProviderId) ?? activeConn;
  const chapterOverrideId =
    selectedProviderId !== undefined
      ? selectedProviderId
      : getTaskOverrideId(registry, "chapter");
  const summarizerConn =
    findConn(chapterOverrideId) ??
    findConn(playthroughTextProviderId) ??
    activeConn;

  if (!summarizerConn) return null;

  const sameModelAsStory =
    Boolean(storyConn) &&
    summarizerConn.id === storyConn.id &&
    summarizerConn.model === storyConn.model;

  return deriveSummarizerPreflight({
    visibleChars,
    calibration: sameModelAsStory ? storyCalibration : 1,
    summarizerContextWindow: summarizerConn.contextWindow,
    summarizerMaxTokens: summarizerConn.maxTokens,
  });
}
