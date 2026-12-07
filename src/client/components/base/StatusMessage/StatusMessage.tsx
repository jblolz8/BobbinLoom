import {
  forwardRef,
  type HTMLAttributes,
  type ReactNode,
  useEffect,
  useState,
} from "react";
import { cn } from "../../../utils/cn";
import { Button } from "../Button/Button";
import { Icon, type IconName } from "../Icon/Icon";

export type StatusMessageVariant = "inline" | "banner";
export type StatusMessageTone = "neutral" | "ok" | "warn" | "err";

export interface StatusMessageProps extends HTMLAttributes<HTMLDivElement> {
  variant?: StatusMessageVariant;
  tone?: StatusMessageTone;
  /** Override the default tone icon, or pass `false` to hide the icon. */
  icon?: IconName | ReactNode | false;
  /** Spinning loader icon for in-flight inline/banner statuses. */
  loading?: boolean;
  /** Optional expandable detail string (rendered in a `<pre>` disclosure). */
  detail?: string;
  /** When true and `children` is a multi-line or >96-char string, automatically truncates the summary and moves the full text into `detail`. */
  autoCollapseDetail?: boolean;
  /** Pins a banner to the top of the scrolling viewport (`position: sticky`). */
  sticky?: boolean;
  onDismiss?: () => void;
  children?: ReactNode;
}

const DEFAULT_ICON_BY_TONE: Record<StatusMessageTone, IconName> = {
  neutral: "Info",
  ok: "CheckCircle2",
  warn: "AlertTriangle",
  err: "AlertCircle",
};

const INLINE_TONE_CLASSES: Record<StatusMessageTone, string> = {
  neutral: "text-secondary",
  ok: "text-success",
  warn: "text-warning",
  err: "text-danger",
};

const BANNER_TONE_CLASSES: Record<StatusMessageTone, string> = {
  neutral: "border-border-main bg-elevated text-primary",
  ok: "text-success border-success-border bg-success-subtle",
  warn: "text-warning border-warning-border bg-warning-subtle",
  err: "text-danger border-danger-border bg-danger-subtle",
};

function resolveStatusSummary(
  children: ReactNode,
  detail: string | undefined,
  autoCollapseDetail: boolean,
): { summary: ReactNode; resolvedDetail?: string; isCompact: boolean } {
  if (detail) {
    return { summary: children, resolvedDetail: detail, isCompact: true };
  }
  if (autoCollapseDetail && typeof children === "string") {
    const trimmed = children.trim();
    if (trimmed.length <= 96 && !trimmed.includes("\n")) {
      return { summary: trimmed, isCompact: true };
    }
    const firstLine = trimmed.split("\n")[0].trim();
    const summary =
      firstLine.length > 96 ? `${firstLine.slice(0, 93)}…` : firstLine;
    return { summary, resolvedDetail: trimmed, isCompact: true };
  }
  return { summary: children, isCompact: false };
}

export const StatusMessage = forwardRef<HTMLDivElement, StatusMessageProps>(
  function StatusMessage(
    {
      variant = "banner",
      tone = "neutral",
      icon,
      loading = false,
      detail,
      autoCollapseDetail = false,
      sticky = false,
      onDismiss,
      className,
      children,
      ...props
    },
    ref,
  ) {
    const [expandedDetail, setExpandedDetail] = useState(false);

    useEffect(() => {
      setExpandedDetail(false);
    }, [children, detail, tone]);

    const { summary, resolvedDetail, isCompact } = resolveStatusSummary(
      children,
      detail,
      variant === "banner" && autoCollapseDetail,
    );

    const iconSize = variant === "inline" ? 12 : 13;
    const resolvedIconName: IconName | ReactNode | false =
      icon !== undefined
        ? icon
        : loading
          ? "Loader2"
          : DEFAULT_ICON_BY_TONE[tone];

    const iconElement =
      resolvedIconName === false ? null : typeof resolvedIconName ===
        "string" ? (
        <span
          className={cn(
            "shrink-0 inline-flex items-center",
            loading && "animate-spin",
          )}
        >
          <Icon name={resolvedIconName} size={iconSize} />
        </span>
      ) : (
        <span className="shrink-0 inline-flex items-center">
          {resolvedIconName}
        </span>
      );

    if (variant === "inline") {
      return (
        <div
          ref={ref}
          role="status"
          aria-live="polite"
          data-variant="inline"
          data-tone={tone}
          data-sticky={sticky ? "true" : undefined}
          data-compact={isCompact ? "true" : undefined}
          className={cn(
            "base-status inline-flex items-center gap-[0.3rem] text-[0.73rem] leading-[1.3] py-[0.1rem] px-[0.2rem]",
            INLINE_TONE_CLASSES[tone],
            sticky && "sticky top-[10px] z-[60] backdrop-blur-[8px]",
            className,
          )}
          {...props}
        >
          {iconElement}
          <span>{summary}</span>
        </div>
      );
    }

    return (
      <div
        ref={ref}
        role="status"
        aria-live="polite"
        data-variant="banner"
        data-tone={tone}
        data-sticky={sticky ? "true" : undefined}
        data-compact={isCompact ? "true" : undefined}
        className={cn(
          "base-status flex flex-col gap-1 py-[0.32rem] px-[0.6rem] rounded-control border text-[0.76rem] leading-[1.35] box-border",
          BANNER_TONE_CLASSES[tone],
          sticky && "sticky top-[10px] z-[60] backdrop-blur-[8px]",
          className,
        )}
        {...props}
      >
        <div className="flex items-center gap-[0.4rem] min-w-0">
          {iconElement}
          <div
            className={cn("flex-auto min-w-0 font-medium", isCompact && "truncate")}
          >
            {summary}
          </div>
          {resolvedDetail && (
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => setExpandedDetail((v) => !v)}
            >
              {expandedDetail ? "Hide" : "Details"}
            </Button>
          )}
          {onDismiss && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              iconOnly
              leftIcon="X"
              onClick={onDismiss}
              aria-label="Dismiss status"
              title="Dismiss"
            />
          )}
        </div>
        {resolvedDetail && expandedDetail && (
          <pre className="m-0 py-[0.35rem] px-2 rounded-chip bg-black/18 text-primary font-mono text-[0.7rem] leading-[1.35] whitespace-pre-wrap break-words max-h-[110px] overflow-y-auto">
            {resolvedDetail}
          </pre>
        )}
      </div>
    );
  },
);

export default StatusMessage;
