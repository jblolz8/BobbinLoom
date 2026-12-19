import { memo } from "react";
import { TooltipProvider } from "@radix-ui/react-tooltip";
import type { TokenUsage } from "../../../api";
import { cn } from "../../../utils/cn";
import {
  deriveMeterTotals,
  formatPct,
  formatTokens,
} from "../../../utils/meterTotals";
import { Tooltip } from "../../base";

const SEGMENTS: Array<{
  key: keyof TokenUsage["breakdown"];
  label: string;
  color: string;
}> = [
  { key: "modules", label: "Modules", color: "#4a90d9" },
  { key: "outputFormat", label: "Output Format", color: "#6b7280" },
  { key: "lorebook", label: "Lorebook", color: "#8b5cf6" },
  { key: "storySoFar", label: "Story So Far", color: "#2dd4bf" },
  { key: "stateSummary", label: "State Summary", color: "#10b981" },
  { key: "chatHistory", label: "Chat History", color: "#f59e0b" },
  { key: "memoryEvents", label: "Memory Events", color: "#ef4444" },
  { key: "lorebookDepth", label: "Lorebook Depth", color: "#a78bfa" },
  { key: "userInput", label: "User Input", color: "#06b6d4" },
];

const RESERVE_HATCH_STYLE = {
  backgroundImage:
    "repeating-linear-gradient(-45deg, rgba(148, 163, 184, 0.34), rgba(148, 163, 184, 0.34) 4px, rgba(148, 163, 184, 0.12) 4px, rgba(148, 163, 184, 0.12) 8px)",
};

export interface ContextMeterProps {
  tokenUsage: TokenUsage | null;
  /** Routes the user to Journal -> Current Chapter when clicking the overflow/pre-drop warning pill. */
  onJumpToCurrentChapter?: () => void;
}

export const ContextMeter = memo(function ContextMeter({
  tokenUsage,
  onJumpToCurrentChapter,
}: ContextMeterProps) {
  if (!tokenUsage) {
    return (
      <div className="relative p-0 m-0 text-xs text-secondary opacity-50">
        <span className="whitespace-nowrap">Context usage unavailable</span>
      </div>
    );
  }

  const { contextWindow, breakdown } = tokenUsage;
  const safeWindow =
    Number.isFinite(contextWindow) && contextWindow > 0 ? contextWindow : 0;
  const totals = deriveMeterTotals(tokenUsage);
  const {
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
  } = totals;

  const safeRemaining = safeWindow > 0 ? Math.max(0, remaining) : 0;
  const approxPrefix = measured ? "" : "~";
  const provTag =
    provenance === "measured"
      ? "measured"
      : provenance === "calibrated"
        ? `~cal ×${calibration.toFixed(1)}`
        : "~est";
  const promptPctBase = usableBudget > 0 ? usableBudget : safeWindow;

  const positiveSegments = SEGMENTS.flatMap((seg) => {
    const rawValue = breakdown[seg.key] ?? 0;
    if (rawValue <= 0) return [];
    const scaledValue = rawValue * scale;
    const widthPct =
      safeWindow > 0 ? Math.max(0, (scaledValue / safeWindow) * 100) : 0;
    const promptSharePct =
      promptPctBase > 0 ? (scaledValue / promptPctBase) * 100 : 0;
    return [{ ...seg, scaledValue, widthPct, promptSharePct }];
  });

  const popoverContent = (
    <div className="w-[260px] sm:w-[290px] space-y-2 text-xs font-normal">
      <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-border-subtle">
        <span className="font-semibold text-primary">
          Prompt Window Breakdown
        </span>
        <span className="px-1.5 py-0.5 rounded bg-surface-base border border-border-subtle font-mono text-[11px] text-secondary">
          {provTag}
        </span>
      </div>

      {positiveSegments.length > 0 ? (
        <div className="space-y-1">
          {positiveSegments.map((seg) => (
            <div
              key={seg.key}
              className="flex items-center justify-between gap-2"
            >
              <span className="flex items-center gap-1.5 text-secondary min-w-0">
                <span
                  className="w-2 h-2 rounded-xs shrink-0"
                  style={{ backgroundColor: seg.color }}
                />
                <span className="truncate">{seg.label}</span>
              </span>
              <span className="font-mono tabular-nums text-primary shrink-0">
                {approxPrefix}
                {formatTokens(seg.scaledValue)} ({formatPct(seg.promptSharePct)}
                )
              </span>
            </div>
          ))}
        </div>
      ) : null}

      <div className="pt-1.5 border-t border-border-subtle space-y-1">
        <div className="flex items-center justify-between gap-2 text-secondary">
          <span>Prompt used</span>
          <span className="font-mono tabular-nums text-primary font-medium">
            {approxPrefix}
            {Math.round(total).toLocaleString()} tok
          </span>
        </div>
        <div className="flex items-center justify-between gap-2 text-secondary">
          <span>Prompt runway left</span>
          <span
            className={cn(
              "font-mono tabular-nums font-medium",
              safeRemaining === 0
                ? "text-danger"
                : preDropWarning
                  ? "text-warning"
                  : "text-primary",
            )}
          >
            {Math.round(safeRemaining).toLocaleString()} tok
          </span>
        </div>
        {reserveTokens > 0 ? (
          <>
            <div className="flex items-center justify-between gap-2 text-secondary">
              <span>Output reserve (maxTokens)</span>
              <span className="font-mono tabular-nums">
                {Math.round(reserveOutputTokens).toLocaleString()} tok
              </span>
            </div>
            <div className="flex items-center justify-between gap-2 text-secondary">
              <span>Safety reserve</span>
              <span className="font-mono tabular-nums">
                {safetyReserve.toLocaleString()} tok
              </span>
            </div>
          </>
        ) : null}
        <div className="flex items-center justify-between gap-2 pt-1 border-t border-border-subtle text-secondary">
          <span>Model context window</span>
          <span className="font-mono tabular-nums text-primary">
            {safeWindow.toLocaleString()} tok
          </span>
        </div>
      </div>

      <p className="text-[11px] leading-snug text-muted pt-1 border-t border-border-subtle">
        {provenance === "measured"
          ? "Provider-reported prompt tokens from the last turn. Output and safety reserves are excluded from prompt runway."
          : provenance === "calibrated"
            ? `Pre-turn estimate scaled by ×${calibration.toFixed(1)} from prior measured turns (raw chars/4 = ${formatTokens(tokenUsage.estimated)}). Matches server history budgeting.`
            : "Uncalibrated chars/4 estimate. Self-calibrates automatically after a measured turn."}
      </p>
    </div>
  );

  const pillLabel =
    droppedMessages > 0
      ? `${droppedMessages} outside${droppedTokens > 0 ? ` (~${formatTokens(droppedTokens)} tok)` : ""}${onJumpToCurrentChapter ? " → Journal" : ""}`
      : preDropWarning
        ? `Low runway · Consider closing chapter${onJumpToCurrentChapter ? " →" : ""}`
        : null;

  const pillTitle =
    droppedMessages > 0
      ? "Earlier messages in the current Chapter are outside the prompt window — open Journal → Current Chapter to review or close."
      : "Prompt runway is running low — older messages will begin slipping outside the prompt window soon.";

  return (
    <div className="relative p-0 m-0 text-xs text-secondary">
      <TooltipProvider delayDuration={150}>
        <Tooltip
          interactive
          delayDuration={150}
          side="top"
          align="start"
          className="max-w-none p-2.5"
          content={popoverContent}
        >
        <div
          role="button"
          tabIndex={0}
          aria-label="Show context token breakdown"
          className="py-1 -my-1 cursor-pointer group focus-visible:outline-none"
        >
          <div
            data-testid="context-meter-bar"
            className="flex h-[7px] rounded-full overflow-hidden bg-border-subtle transition-[filter] duration-150 group-hover:brightness-110 group-focus-visible:ring-1 group-focus-visible:ring-accent"
          >
            {positiveSegments.map((seg) => (
              <div
                key={seg.key}
                data-segment={seg.key}
                className="h-full min-w-[2px] transition-[width] duration-300 ease-out"
                style={{ width: `${seg.widthPct}%`, backgroundColor: seg.color }}
              />
            ))}
            {safeRemaining > 0 && safeWindow > 0 ? (
              <div
                data-segment="freeSpace"
                className="h-full min-w-[2px] transition-[width] duration-300 ease-out bg-border-subtle"
                style={{ width: `${(safeRemaining / safeWindow) * 100}%` }}
              />
            ) : null}
            {reserveTokens > 0 && safeWindow > 0 ? (
              <div
                data-segment="reserve"
                className="h-full shrink-0 border-l border-border-main transition-[width] duration-300 ease-out"
                style={{
                  width: `${Math.min(100, (reserveTokens / safeWindow) * 100)}%`,
                  ...RESERVE_HATCH_STYLE,
                }}
              />
            ) : null}
          </div>
        </div>
        </Tooltip>
      </TooltipProvider>

      <div className="mt-1 flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <span
          data-status={statusTone}
          className={cn(
            "leading-snug",
            statusTone === "danger"
              ? "text-danger"
              : statusTone === "warning"
                ? "text-warning"
                : "",
          )}
        >
          {approxPrefix}
          {formatTokens(total)}/{formatTokens(safeWindow)} (
          {formatPct(runwayPct)} prompt)
          {safeRemaining > 0
            ? ` · ${formatTokens(safeRemaining)} prompt left`
            : " · prompt full"}
          {` · ${provTag}`}
        </span>

        {pillLabel ? (
          onJumpToCurrentChapter ? (
            <button
              type="button"
              data-testid="context-meter-warning-pill"
              title={pillTitle}
              onClick={onJumpToCurrentChapter}
              className="px-2 py-0.5 rounded-full border border-warning/40 bg-warning/10 text-warning font-medium hover:bg-warning/20 transition-colors cursor-pointer leading-tight"
            >
              {pillLabel}
            </button>
          ) : (
            <span
              data-testid="context-meter-warning-pill"
              title={pillTitle}
              className="px-2 py-0.5 rounded-full border border-warning/40 bg-warning/10 text-warning font-medium leading-tight"
            >
              {pillLabel}
            </span>
          )
        ) : null}
      </div>
    </div>
  );
});

export default ContextMeter;
