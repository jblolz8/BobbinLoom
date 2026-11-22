import {
  forwardRef,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  type ReactNode,
  type TextareaHTMLAttributes,
} from "react";
import { Badge } from "../Badge/Badge";
import { TooltipIcon } from "../Tooltip/Tooltip";
import "../TextInput/TextInput.css";
import "./TextArea.css";

const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

export type TextAreaVariant = "default" | "filled" | "ghost";
export type TextAreaSize = "sm" | "md" | "lg";

export interface TextAreaProps extends Omit<
  TextareaHTMLAttributes<HTMLTextAreaElement>,
  "size"
> {
  label?: ReactNode;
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
}

export const TextArea = forwardRef<HTMLTextAreaElement, TextAreaProps>(
  function TextArea(
    {
      label,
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
      value,
      ...textareaProps
    },
    forwardedRef,
  ) {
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
    // Baseline height (the initial `rows` visual) captured before any inline sizing.
    const baselineRef = useRef<number | null>(null);

    const setRef = (node: HTMLTextAreaElement | null) => {
      measureRef.current = node;
      if (typeof forwardedRef === "function") forwardedRef(node);
      else if (forwardedRef) forwardedRef.current = node;
    };

    const adjustHeight = useCallback(() => {
      if (!autoGrow) return;
      const el = measureRef.current;
      if (!el) return;

      // Remember the CSS `rows`-based height as the floor once visible so an empty
      // field doesn't collapse smaller than its baseline.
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
    }, [autoGrow, autoGrowMax]);

    // Resize on mount AND on every value change (handles paste, imports, clear).
    useIsomorphicLayoutEffect(() => {
      if (!autoGrow) return;
      adjustHeight();
    }, [autoGrow, adjustHeight, value]);

    // Register viewport resize listener once per autoGrow/cap config (never churned per keystroke).
    useEffect(() => {
      if (!autoGrow) return;
      window.addEventListener("resize", adjustHeight);
      return () => window.removeEventListener("resize", adjustHeight);
    }, [autoGrow, adjustHeight]);

    return (
      <label
        className={`base-form-field form-field ${fullWidth ? "base-form-field--full" : ""} ${disabled ? "base-form-field--disabled" : ""} ${overLimit ? "base-form-field--over-limit" : ""} ${containerClassName}`.trim()}
        htmlFor={textareaId}
      >
        {label && (
          <div className="field-label-row flex items-center justify-between">
            <span className="field-label-text">
              <span>{label}</span>
              {tooltip && <TooltipIcon content={tooltip} />}
              {dirty && (
                <Badge variant="warning" size="xs">
                  Modified
                </Badge>
              )}
            </span>
            {characterCount !== undefined && (
              <span className="field-counter-text">
                {characterCount}
                {maxCharacterCount !== undefined
                  ? ` / ${maxCharacterCount}`
                  : ""}
              </span>
            )}
          </div>
        )}
        <div className="base-form-input-wrapper">
          <textarea
            ref={setRef}
            id={textareaId}
            disabled={disabled}
            rows={rows}
            value={value}
            aria-invalid={!!error}
            aria-describedby={describedBy}
            className={`base-form-input base-form-textarea form-input base-form-input--${variant} base-form-input--${size} ${mono ? "base-form-textarea--mono" : ""} ${borderless ? "base-form-textarea--borderless" : ""} ${dirty ? "base-form-input--dirty" : ""} ${error ? "base-form-input--error has-error" : ""} ${className}`.trim()}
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
      </label>
    );
  },
);

export default TextArea;
