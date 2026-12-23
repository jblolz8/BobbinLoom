import {
  forwardRef,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  type TextareaHTMLAttributes,
} from "react";
import { Badge } from "../Badge/Badge";
import { TooltipIcon } from "../Tooltip/Tooltip";
import "../TextInput/TextInput.css";
import "./TextArea.css";

const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

function resolveMinHeightPx(minHeight: number | string | undefined): number {
  if (typeof minHeight === "number") {
    return Number.isFinite(minHeight) && minHeight > 0 ? minHeight : 0;
  }
  if (typeof minHeight !== "string") return 0;
  const trimmed = minHeight.trim();
  if (!trimmed) return 0;
  if (trimmed.endsWith("px")) {
    const parsed = Number.parseFloat(trimmed);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  }
  if (trimmed.endsWith("rem")) {
    const parsed = Number.parseFloat(trimmed);
    if (!Number.isFinite(parsed) || parsed <= 0) return 0;
    const rootSize =
      typeof window !== "undefined" &&
      typeof document !== "undefined" &&
      typeof window.getComputedStyle === "function"
        ? Number.parseFloat(
            window.getComputedStyle(document.documentElement).fontSize,
          ) || 16
        : 16;
    return parsed * rootSize;
  }
  return 0;
}

function getBorderVerticalPx(el: HTMLTextAreaElement): number {
  if (
    typeof window === "undefined" ||
    typeof window.getComputedStyle !== "function"
  ) {
    return 0;
  }
  const computed = window.getComputedStyle(el);
  if (computed.boxSizing !== "border-box") return 0;
  const top = Number.parseFloat(computed.borderTopWidth) || 0;
  const bottom = Number.parseFloat(computed.borderBottomWidth) || 0;
  return top + bottom;
}

export type TextAreaVariant = "default" | "filled" | "ghost";
export type TextAreaSize = "sm" | "md" | "lg";
export type TextAreaMinHeight = number | `${number}px` | `${number}rem`;

export interface TextAreaProps extends Omit<
  TextareaHTMLAttributes<HTMLTextAreaElement>,
  "size"
> {
  label?: ReactNode;
  /** Optional interactive action rendered opposite the label (switches outer wrapper from `<label>` to `<div>`). */
  headerAction?: ReactNode;
  tooltip?: ReactNode;
  error?: string;
  dirty?: boolean;
  helperText?: string;
  size?: TextAreaSize;
  variant?: TextAreaVariant;
  fullWidth?: boolean;
  containerClassName?: string;
  characterCount?: number;
  maxCharacterCount?: number;
  /** Highlight the character counter in danger color when over the limit. */
  overLimit?: boolean;
  /** Render the textarea with monospace code styling (for JSON/code editors). */
  mono?: boolean;
  /** Render a borderless, transparent textarea (for embedded card composers). */
  borderless?: boolean;
  /** Opt-in: grow the field height to fit its content instead of a fixed `rows`. */
  autoGrow?: boolean;
  /** When `autoGrow`, hard cap the grown height (px). Past the cap the field scrolls internally. */
  autoGrowMax?: number;
  /** Opt-in: shrink down to `minHeight` (or content floor) instead of locking the initial `rows` baseline, and honor manual vertical resize overrides. Implies `autoGrow`. */
  shrinkToContent?: boolean;
  /** Compact minimum height floor when `shrinkToContent` is active (e.g. `"6rem"`, `"3.5rem"`, or `96`). */
  minHeight?: TextAreaMinHeight;
}

export const TextArea = forwardRef<HTMLTextAreaElement, TextAreaProps>(
  function TextArea(
    {
      label,
      headerAction,
      tooltip,
      error,
      dirty = false,
      helperText,
      size = "md",
      variant = "default",
      fullWidth = true,
      containerClassName = "",
      className = "",
      id,
      disabled,
      characterCount,
      maxCharacterCount,
      overLimit = false,
      mono = false,
      borderless = false,
      rows = 3,
      autoGrow = false,
      autoGrowMax,
      shrinkToContent = false,
      minHeight,
      style,
      onPointerUp,
      onMouseUp,
      value,
      ...textareaProps
    },
    forwardedRef,
  ) {
    const effectiveAutoGrow = autoGrow || shrinkToContent;
    const textareaId =
      id ||
      (typeof label === "string"
        ? `textarea-${label.toLowerCase().replace(/\s+/g, "-")}`
        : undefined);
    const errorId = textareaId && error ? `${textareaId}-error` : undefined;
    const helperId =
      textareaId && helperText && !error ? `${textareaId}-helper` : undefined;
    const describedBy = errorId || helperId || undefined;

    // Measure ref so auto-grow sizing never steals the parent's forwarded ref.
    const measureRef = useRef<HTMLTextAreaElement | null>(null);
    // Baseline height (the initial `rows` visual) captured before any inline sizing (legacy autoGrow).
    const baselineRef = useRef<number | null>(null);
    // Shrink-to-content manual resize tracking + style metric caches (avoid per-keystroke getComputedStyle).
    const isAdjustingRef = useRef(false);
    const lastAppliedHeightRef = useRef<number | null>(null);
    const manualHeightRef = useRef<number | null>(null);
    const lastObservedWidthRef = useRef<number>(0);
    const cachedFloorPxRef = useRef<number | null>(null);
    const cachedBorderYRef = useRef<number | null>(null);

    const setRef = (node: HTMLTextAreaElement | null) => {
      measureRef.current = node;
      if (typeof forwardedRef === "function") forwardedRef(node);
      else if (forwardedRef) forwardedRef.current = node;
    };

    const refreshStyleMetrics = useCallback(() => {
      cachedFloorPxRef.current = resolveMinHeightPx(minHeight);
      const el = measureRef.current;
      cachedBorderYRef.current = el ? getBorderVerticalPx(el) : null;
    }, [minHeight]);

    const getMetrics = useCallback(
      (el: HTMLTextAreaElement) => {
        if (cachedFloorPxRef.current === null) {
          cachedFloorPxRef.current = resolveMinHeightPx(minHeight);
        }
        if (cachedBorderYRef.current === null) {
          cachedBorderYRef.current = getBorderVerticalPx(el);
        }
        return {
          floorPx: cachedFloorPxRef.current,
          borderY: cachedBorderYRef.current,
        };
      },
      [minHeight],
    );

    const adjustHeight = useCallback(() => {
      if (!effectiveAutoGrow) return;
      const el = measureRef.current;
      if (!el) return;

      if (!shrinkToContent) {
        // Legacy autoGrow contract: remember the CSS `rows`-based height as the floor
        // once visible so an empty field doesn't collapse smaller than its baseline.
        if (
          (baselineRef.current === null || baselineRef.current <= 0) &&
          el.clientHeight > 0
        ) {
          baselineRef.current = el.clientHeight;
        }

        el.style.height = "auto";
        const content = el.scrollHeight;
        const grown = baselineRef.current
          ? Math.max(content, baselineRef.current)
          : content;
        const capped = autoGrowMax ? Math.min(grown, autoGrowMax) : grown;
        el.style.height = `${capped}px`;
        // Flip to scroll only once content passes the cap (keeps layout stable).
        el.style.overflowY =
          autoGrowMax && content > autoGrowMax ? "auto" : "hidden";
        return;
      }

      // Opt-in shrinkToContent mode: measure true content height and honor manual resize override.
      isAdjustingRef.current = true;
      try {
        const { floorPx, borderY } = getMetrics(el);
        el.style.height = "0px";
        const content = el.scrollHeight + borderY;
        const unbounded = Math.max(content, floorPx);

        if (manualHeightRef.current !== null) {
          if (unbounded <= manualHeightRef.current + 2) {
            // Content shrunk below or to the user's manual height -> resume unbounded auto-grow.
            manualHeightRef.current = null;
          } else {
            const boundedManual = autoGrowMax
              ? Math.min(manualHeightRef.current, autoGrowMax)
              : manualHeightRef.current;
            const preserved = Math.max(boundedManual, floorPx);
            el.style.height = `${preserved}px`;
            el.style.overflowY = "auto";
            lastAppliedHeightRef.current = preserved;
            return;
          }
        }

        const capped = autoGrowMax ? Math.min(unbounded, autoGrowMax) : unbounded;
        el.style.height = `${capped}px`;
        el.style.overflowY =
          autoGrowMax && content > autoGrowMax ? "auto" : "hidden";
        lastAppliedHeightRef.current = capped;
      } finally {
        isAdjustingRef.current = false;
      }
    }, [effectiveAutoGrow, autoGrowMax, shrinkToContent, getMetrics]);

    const syncManualResize = useCallback(
      (observedHeight?: number, observedWidth?: number) => {
        if (!shrinkToContent || isAdjustingRef.current) return;
        const el = measureRef.current;
        if (!el) return;

        if (
          observedWidth !== undefined &&
          observedWidth > 0 &&
          lastObservedWidthRef.current > 0 &&
          Math.abs(observedWidth - lastObservedWidthRef.current) > 1
        ) {
          lastObservedWidthRef.current = observedWidth;
          adjustHeight();
          return;
        }
        if (observedWidth !== undefined && observedWidth > 0) {
          lastObservedWidthRef.current = observedWidth;
        }

        const lastApplied = lastAppliedHeightRef.current;
        if (lastApplied === null) return;

        const inlinePx = el.style.height.endsWith("px")
          ? Number.parseFloat(el.style.height)
          : null;
        let candidateHeight: number | null = null;
        if (
          inlinePx !== null &&
          Number.isFinite(inlinePx) &&
          Math.abs(inlinePx - lastApplied) > 2
        ) {
          candidateHeight = inlinePx;
        } else if (
          observedHeight !== undefined &&
          observedHeight > 0 &&
          Math.abs(observedHeight - lastApplied) > 2
        ) {
          candidateHeight = observedHeight;
        }

        if (candidateHeight === null) return;

        const { floorPx, borderY } = getMetrics(el);
        isAdjustingRef.current = true;
        try {
          el.style.height = "0px";
          const content = el.scrollHeight + borderY;
          const contentHeight = Math.max(content, floorPx);
          const effectiveTarget = autoGrowMax
            ? Math.min(contentHeight, autoGrowMax)
            : contentHeight;

          if (candidateHeight < effectiveTarget - 2) {
            const clampedManual = Math.max(candidateHeight, floorPx);
            manualHeightRef.current = clampedManual;
            el.style.height = `${clampedManual}px`;
            el.style.overflowY = "auto";
            lastAppliedHeightRef.current = clampedManual;
          } else {
            manualHeightRef.current = null;
            el.style.height = `${effectiveTarget}px`;
            el.style.overflowY =
              autoGrowMax && content > autoGrowMax ? "auto" : "hidden";
            lastAppliedHeightRef.current = effectiveTarget;
          }
        } finally {
          isAdjustingRef.current = false;
        }
      },
      [shrinkToContent, autoGrowMax, getMetrics, adjustHeight],
    );

    // Refresh cached style metrics on mount / minHeight change.
    useIsomorphicLayoutEffect(() => {
      if (!shrinkToContent) return;
      refreshStyleMetrics();
    }, [shrinkToContent, refreshStyleMetrics]);

    // Resize on mount AND on every value change (handles paste, imports, clear).
    useIsomorphicLayoutEffect(() => {
      if (!effectiveAutoGrow) return;
      adjustHeight();
    }, [effectiveAutoGrow, adjustHeight, value]);

    // Register viewport resize listener once per autoGrow/cap config (never churned per keystroke).
    useEffect(() => {
      if (!effectiveAutoGrow) return;
      const handleWindowResize = () => {
        if (shrinkToContent) refreshStyleMetrics();
        adjustHeight();
      };
      window.addEventListener("resize", handleWindowResize);
      return () => window.removeEventListener("resize", handleWindowResize);
    }, [effectiveAutoGrow, shrinkToContent, refreshStyleMetrics, adjustHeight]);

    // Observe manual vertical drag / container reflow when shrinkToContent is enabled.
    useEffect(() => {
      if (!shrinkToContent) return;
      const el = measureRef.current;
      if (!el || typeof ResizeObserver === "undefined") return;
      const observer = new ResizeObserver((entries) => {
        const entry = entries[0];
        const borderBox = entry?.borderBoxSize?.[0];
        const height =
          borderBox?.blockSize ??
          (el.offsetHeight > 0 ? el.offsetHeight : entry?.contentRect?.height);
        const width =
          borderBox?.inlineSize ??
          (el.offsetWidth > 0 ? el.offsetWidth : entry?.contentRect?.width);
        syncManualResize(height, width);
      });
      observer.observe(el);
      return () => observer.disconnect();
    }, [shrinkToContent, syncManualResize]);

    const handlePointerUp = (e: PointerEvent<HTMLTextAreaElement>) => {
      if (shrinkToContent) {
        syncManualResize();
      }
      onPointerUp?.(e);
    };

    const handleMouseUp = (e: MouseEvent<HTMLTextAreaElement>) => {
      if (shrinkToContent) {
        syncManualResize();
      }
      onMouseUp?.(e);
    };

    const mergedStyle =
      shrinkToContent && minHeight !== undefined
        ? { minHeight, ...style }
        : style;

    const fieldClassName =
      `base-form-field form-field ${fullWidth ? "base-form-field--full" : ""} ${disabled ? "base-form-field--disabled" : ""} ${overLimit ? "base-form-field--over-limit" : ""} ${containerClassName}`.trim();

    const headerRow =
      label || headerAction || characterCount !== undefined ? (
        <div className="field-label-row flex items-center justify-between gap-2">
          {label ? (
            headerAction ? (
              <label htmlFor={textareaId} className="field-label-text">
                <span>{label}</span>
                {tooltip && <TooltipIcon content={tooltip} />}
                {dirty && (
                  <Badge variant="warning" size="xs">
                    Modified
                  </Badge>
                )}
              </label>
            ) : (
              <span className="field-label-text">
                <span>{label}</span>
                {tooltip && <TooltipIcon content={tooltip} />}
                {dirty && (
                  <Badge variant="warning" size="xs">
                    Modified
                  </Badge>
                )}
              </span>
            )
          ) : (
            <span />
          )}
          {headerAction || characterCount !== undefined ? (
            <div className="flex items-center gap-2">
              {characterCount !== undefined && (
                <span className="field-counter-text">
                  {characterCount}
                  {maxCharacterCount !== undefined
                    ? ` / ${maxCharacterCount}`
                    : ""}
                </span>
              )}
              {headerAction}
            </div>
          ) : null}
        </div>
      ) : null;

    const body = (
      <>
        {headerRow}
        <div className="base-form-input-wrapper">
          <textarea
            ref={setRef}
            id={textareaId}
            disabled={disabled}
            rows={rows}
            value={value}
            style={mergedStyle}
            onPointerUp={handlePointerUp}
            onMouseUp={handleMouseUp}
            aria-invalid={!!error}
            aria-describedby={describedBy}
            className={`base-form-input base-form-textarea form-input base-form-input--${variant} base-form-input--${size} ${shrinkToContent ? "base-form-textarea--shrink" : ""} ${mono ? "base-form-textarea--mono" : ""} ${borderless ? "base-form-textarea--borderless" : ""} ${dirty ? "base-form-input--dirty" : ""} ${error ? "base-form-input--error has-error" : ""} ${className}`.trim()}
            {...textareaProps}
          />
        </div>
        {error ? (
          <p id={errorId} className="field-error-text" role="alert">
            {error}
          </p>
        ) : helperText ? (
          <p id={helperId} className="field-helper-text">
            {helperText}
          </p>
        ) : null}
      </>
    );

    if (headerAction) {
      return <div className={fieldClassName}>{body}</div>;
    }

    return (
      <label className={fieldClassName} htmlFor={textareaId}>
        {body}
      </label>
    );
  },
);

export default TextArea;
