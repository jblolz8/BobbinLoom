import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import type { TokenUsage } from "../../../api";
import { cn } from "../../../utils/cn";
import { deriveMeterTotals } from "../../../utils/meterTotals";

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

function formatTokens(n: number): string {
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

function formatPct(n: number): string {
  if (n <= 0) return "0%";
  if (n < 0.1) return "<0.1%";
  return `${n.toFixed(1)}%`;
}

interface ActiveSegment {
  key: string;
  label: string;
  value: number;
  segPct: string;
  centerX: number;
  topY: number;
}

export function ContextMeter({
  tokenUsage,
}: {
  tokenUsage: TokenUsage | null;
}) {
  const meterRef = useRef<HTMLDivElement>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);
  const [activeSegment, setActiveSegment] = useState<ActiveSegment | null>(
    null,
  );
  const [isPinned, setIsPinned] = useState(false);
  const [clampedPos, setClampedPos] = useState<{
    left: number;
    arrowOffset: number;
  } | null>(null);

  // Synchronously clamp tooltip position to prevent viewport bleeding (especially on far-left)
  useLayoutEffect(() => {
    if (!activeSegment) {
      setClampedPos(null);
      return;
    }

    const width = tooltipRef.current?.getBoundingClientRect().width || 170;
    const halfWidth = width / 2;
    const padding = 12; // Minimum distance from screen edges

    const minCenterX = padding + halfWidth;
    const maxCenterX = window.innerWidth - padding - halfWidth;
    const clampedCenterX = Math.max(
      minCenterX,
      Math.min(activeSegment.centerX, maxCenterX),
    );

    // Calculate how much the arrow needs to shift from the tooltip center to align with the segment center
    const rawArrowOffset = activeSegment.centerX - clampedCenterX;
    const maxArrowOffset = halfWidth - 10;
    const arrowOffset = Math.max(
      -maxArrowOffset,
      Math.min(rawArrowOffset, maxArrowOffset),
    );

    setClampedPos({
      left: clampedCenterX,
      arrowOffset,
    });
  }, [activeSegment]);

  // Reset pinned/hovered tooltip state if tokenUsage disappears so document listeners don't leak
  useEffect(() => {
    if (!tokenUsage) {
      setIsPinned(false);
      setActiveSegment(null);
    }
  }, [tokenUsage]);

  // Handle outside pointerdown/tap to dismiss when pinned
  useEffect(() => {
    if (!isPinned || !tokenUsage) return;

    function handlePointerDownOutside(e: PointerEvent | MouseEvent) {
      if (
        meterRef.current &&
        !meterRef.current.contains(e.target as Node) &&
        tooltipRef.current &&
        !tooltipRef.current.contains(e.target as Node)
      ) {
        setIsPinned(false);
        setActiveSegment(null);
      }
    }

    document.addEventListener("pointerdown", handlePointerDownOutside);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDownOutside);
    };
  }, [isPinned]);

  const handleSegmentHover = useCallback(
    (
      e: React.MouseEvent<HTMLDivElement>,
      key: string,
      label: string,
      value: number,
      segPct: string,
    ) => {
      // Only scrub on hover if not actively pinned, and skip redundant per-pixel layout reads
      if (isPinned || activeSegment?.key === key) return;
      const rect = e.currentTarget.getBoundingClientRect();
      const centerX = rect.left + rect.width / 2;
      const topY = rect.top - 7;
      setActiveSegment({ key, label, value, segPct, centerX, topY });
    },
    [isPinned, activeSegment?.key],
  );

  const handleSegmentClick = useCallback(
    (
      e: React.MouseEvent<HTMLDivElement>,
      key: string,
      label: string,
      value: number,
      segPct: string,
    ) => {
      e.stopPropagation();
      const rect = e.currentTarget.getBoundingClientRect();
      const centerX = rect.left + rect.width / 2;
      const topY = rect.top - 7;

      // If already pinned on this exact segment, tap/click toggles it closed
      if (isPinned && activeSegment?.key === key) {
        setIsPinned(false);
        setActiveSegment(null);
      } else {
        setActiveSegment({ key, label, value, segPct, centerX, topY });
        setIsPinned(true);
      }
    },
    [isPinned, activeSegment],
  );

  const handleBarLeave = useCallback(() => {
    // Desktop: dismiss when hovering away, unless pinned
    if (!isPinned) {
      setActiveSegment(null);
    }
  }, [isPinned]);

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
  const { total, scale, remaining, measured } = deriveMeterTotals(tokenUsage);
  const safeRemaining = safeWindow > 0 ? Math.max(0, remaining) : 0;
  const pct =
    safeWindow > 0 ? Math.min(100, Math.max(0, (total / safeWindow) * 100)) : 0;
  const remainingPct = Math.max(0, 100 - pct);

  const statusTone =
    pct >= 95 ? "danger" : pct >= 85 ? "warning" : "normal";

  return (
    <div className="relative p-0 m-0 text-xs text-secondary" ref={meterRef}>
      <div
        className="flex h-[6px] rounded-[3px] overflow-hidden bg-border-subtle mb-1"
        onPointerLeave={handleBarLeave}
      >
        {SEGMENTS.map(({ key, label, color }) => {
          const value = breakdown[key] ?? 0;
          if (value <= 0) return null;
          // Scale so the bar's per-segment attribution still tiles to `total`
          // even when `total` is the provider's real (measured) count.
          const scaledValue = value * scale;
          const widthPct =
            safeWindow > 0 ? Math.max(0, (scaledValue / safeWindow) * 100) : 0;
          const segPct = formatPct(widthPct);
          const isSelected = activeSegment?.key === key;

          return (
            <div
              key={key}
              className={cn(
                "h-full min-w-[2px] transition-[width,filter] duration-300 ease-out cursor-pointer hover:brightness-125",
                isSelected && "brightness-125",
                isPinned &&
                  isSelected &&
                  "brightness-135 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.6)]",
              )}
              style={{ width: `${widthPct}%`, backgroundColor: color }}
              onPointerEnter={(e) =>
                handleSegmentHover(e, key, label, scaledValue, segPct)
              }
              onPointerMove={(e) =>
                handleSegmentHover(e, key, label, scaledValue, segPct)
              }
              onClick={(e) =>
                handleSegmentClick(e, key, label, scaledValue, segPct)
              }
            />
          );
        })}
        {safeRemaining > 0 ? (
          <div
            className={cn(
              "h-full min-w-[2px] transition-[width,filter] duration-300 ease-out cursor-pointer bg-border-subtle hover:bg-hover hover:brightness-125",
              activeSegment?.key === "freeSpace" && "brightness-125",
              isPinned &&
                activeSegment?.key === "freeSpace" &&
                "brightness-135 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.6)]",
            )}
            style={{ width: `${(safeRemaining / safeWindow) * 100}%` }}
            onPointerEnter={(e) =>
              handleSegmentHover(
                e,
                "freeSpace",
                "Free Space",
                safeRemaining,
                formatPct(remainingPct),
              )
            }
            onPointerMove={(e) =>
              handleSegmentHover(
                e,
                "freeSpace",
                "Free Space",
                safeRemaining,
                formatPct(remainingPct),
              )
            }
            onClick={(e) =>
              handleSegmentClick(
                e,
                "freeSpace",
                "Free Space",
                safeRemaining,
                formatPct(remainingPct),
              )
            }
          />
        ) : null}
      </div>

      {typeof document !== "undefined" &&
        activeSegment &&
        createPortal(
          <div
            ref={tooltipRef}
            className="base-tooltip-content"
            style={{
              position: "fixed",
              left: `${clampedPos?.left ?? activeSegment.centerX}px`,
              top: `${activeSegment.topY}px`,
              transform: "translate(-50%, -100%)",
              visibility: clampedPos ? "visible" : "hidden",
              pointerEvents: "none",
              zIndex: 99999,
            }}
          >
            {activeSegment.label}: {formatTokens(activeSegment.value)} tokens (
            {activeSegment.segPct} of context)
            <svg
              className="base-tooltip-arrow"
              width={8}
              height={4}
              viewBox="0 0 8 4"
              style={{
                position: "absolute",
                top: "100%",
                left: `calc(50% + ${clampedPos?.arrowOffset ?? 0}px)`,
                transform: "translateX(-50%)",
              }}
            >
              <polygon points="0,0 4,4 8,0" />
            </svg>
          </div>,
          document.body,
        )}

      <span
        data-status={statusTone}
        className={cn(
          "whitespace-nowrap",
          statusTone === "danger"
            ? "text-danger"
            : statusTone === "warning"
              ? "text-warning"
              : "",
        )}
      >
        {formatTokens(total)}/{formatTokens(safeWindow)} tokens (
        {formatPct(pct)} of context)
        {safeRemaining > 0
          ? ` · ${formatTokens(safeRemaining)} remaining`
          : " · full"}
        {measured ? " · measured" : ""}
        {tokenUsage.droppedHistoryMessages &&
        tokenUsage.droppedHistoryMessages > 0 ? (
          <span
            title="Earlier messages in the current chapter do not fit in the prompt window — close a chapter in the Journal tab to summarize them."
          >
            {` · ${tokenUsage.droppedHistoryMessages} earlier ${tokenUsage.droppedHistoryMessages === 1 ? "msg" : "msgs"} outside context`}
            {tokenUsage.droppedHistoryChars &&
            tokenUsage.droppedHistoryChars > 0
              ? ` (~${formatTokens(Math.ceil(tokenUsage.droppedHistoryChars / 4))} tok)`
              : ""}
          </span>
        ) : null}
      </span>
    </div>
  );
}

export default ContextMeter;
