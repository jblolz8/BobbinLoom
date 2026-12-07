import {
  type HTMLAttributes,
  type ReactNode,
  useId,
  useState,
} from "react";
import { cn } from "../../../utils/cn";
import { Icon, type IconName } from "../Icon/Icon";
import { TooltipIcon } from "../Tooltip/Tooltip";

export type AccordionVariant = "default" | "elevated" | "panel" | "ghost";
export type AccordionSize = "sm" | "md";
export type AccordionTitleTone = "default" | "subtle";

export interface AccordionProps extends Omit<
  HTMLAttributes<HTMLDivElement>,
  "title"
> {
  /** Controlled open state. */
  open?: boolean;
  /** Initial open state when uncontrolled (defaults to `false`). */
  defaultOpen?: boolean;
  /** Called when the user toggles the accordion header. */
  onOpenChange?: (open: boolean) => void;
  /** Leading icon name or custom node in the header. */
  icon?: IconName | ReactNode;
  /** Header title. */
  title: ReactNode;
  /** Render the title in monospace without uppercase transformation (useful for technical disclosures). */
  monoTitle?: boolean;
  /** Visual prominence of the header title (`"subtle"` dims technical disclosures until hovered or open). */
  titleTone?: AccordionTitleTone;
  /** Optional tooltip icon next to the title. */
  tooltip?: ReactNode;
  /** Optional helper description shown below the header row. */
  description?: ReactNode;
  /** Optional badge rendered inline next to the title. */
  badge?: ReactNode;
  /** Optional interactive action(s) on the right side of the header (does not toggle the accordion). */
  action?: ReactNode;
  /** Optional summary content shown even when the accordion is collapsed (e.g. selected chips). */
  summary?: ReactNode;
  /** Visual surface style. */
  variant?: AccordionVariant;
  /** Size density (`"sm"` for compact single-line bars like Debug or provenance disclosures). */
  size?: AccordionSize;
  children?: ReactNode;
}

const ACCORDION_VARIANT_CLASSES: Record<AccordionVariant, string> = {
  default: "border border-border-subtle bg-panel py-[0.55rem] px-3",
  elevated: "border border-border-subtle bg-elevated py-[0.6rem] px-[0.8rem]",
  panel: "border border-border-subtle bg-panel py-[0.45rem] px-[0.65rem]",
  ghost: "bg-transparent border-0 rounded-none p-0",
};

function renderAccordionIcon(
  icon: IconName | ReactNode | undefined,
  size: AccordionSize,
): ReactNode {
  if (!icon) return null;
  if (typeof icon === "string") {
    return <Icon name={icon} size={size === "sm" ? 13 : 14} />;
  }
  return icon;
}

export function Accordion({
  open: controlledOpen,
  defaultOpen = false,
  onOpenChange,
  icon,
  title,
  monoTitle = false,
  titleTone = "default",
  tooltip,
  description,
  badge,
  action,
  summary,
  variant = "default",
  size = "md",
  className,
  children,
  ...props
}: AccordionProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
  const isControlled = controlledOpen !== undefined;
  const isOpen = isControlled ? controlledOpen : uncontrolledOpen;
  const panelId = useId();
  const triggerId = useId();

  function handleToggle() {
    const next = !isOpen;
    if (!isControlled) {
      setUncontrolledOpen(next);
    }
    onOpenChange?.(next);
  }

  return (
    <div
      data-variant={variant}
      data-size={size}
      data-open={isOpen ? "true" : undefined}
      className={cn(
        "base-accordion flex flex-col w-full min-w-0 rounded-card box-border transition-[border-color,background-color] duration-150",
        ACCORDION_VARIANT_CLASSES[variant],
        size === "sm" &&
          (variant === "ghost"
            ? "rounded-none p-0"
            : "rounded-[7px] py-1 px-[0.55rem]"),
        isOpen && "base-accordion--open",
        className,
      )}
      {...props}
    >
      <div className="flex flex-col gap-1 min-w-0">
        <div className="flex items-center justify-between flex-wrap gap-y-[0.4rem] gap-x-2 min-w-0">
          <button
            type="button"
            id={triggerId}
            className={cn(
              "base-accordion__trigger group/trigger flex-[1_1_180px] min-w-0 flex items-center justify-between m-0 border-0 bg-transparent text-primary font-[inherit] text-left cursor-pointer select-none focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2 focus-visible:rounded-chip",
              size === "sm"
                ? "py-[0.1rem] px-0 gap-[0.35rem]"
                : "py-[0.15rem] px-0 gap-2",
            )}
            aria-expanded={isOpen}
            aria-controls={panelId}
            onClick={handleToggle}
          >
            <span
              className={cn(
                "inline-flex items-center flex-wrap min-w-0",
                size === "sm" ? "gap-[0.35rem]" : "gap-[0.4rem]",
              )}
            >
              {icon ? (
                <span className="inline-flex items-center text-accent-highlight shrink-0">
                  {renderAccordionIcon(icon, size)}
                </span>
              ) : null}
              <span
                className={cn(
                  "base-accordion__title transition-[color,opacity] duration-150",
                  titleTone === "subtle" && size === "sm"
                    ? "text-[0.68rem]"
                    : size === "sm"
                      ? "text-[0.72rem]"
                      : "text-[0.78rem]",
                  monoTitle
                    ? "font-mono font-medium normal-case tracking-normal"
                    : "font-semibold uppercase tracking-[0.05em]",
                  titleTone === "subtle"
                    ? isOpen
                      ? "text-primary opacity-100"
                      : "text-muted opacity-75 group-hover/trigger:opacity-100 group-hover/trigger:text-primary"
                    : isOpen
                      ? "text-primary"
                      : "text-secondary group-hover/trigger:text-primary",
                )}
              >
                {title}
              </span>
              {tooltip ? <TooltipIcon content={tooltip} /> : null}
              {badge ? (
                <span className="inline-flex items-center">{badge}</span>
              ) : null}
            </span>
            <Icon
              name="ChevronDown"
              size={size === "sm" ? 13 : 15}
              className={cn(
                "transition-[transform,color] duration-180 shrink-0",
                isOpen
                  ? "rotate-180 text-accent-highlight"
                  : "text-muted group-hover/trigger:text-primary",
              )}
            />
          </button>

          {action ? (
            <div
              className="flex items-center gap-[0.35rem] shrink-0"
              onClick={(e) => e.stopPropagation()}
            >
              {action}
            </div>
          ) : null}
        </div>

        {description ? (
          <p className="m-0 text-[0.72rem] leading-[1.25] text-muted">
            {description}
          </p>
        ) : null}

        {summary ? <div className="pt-[0.2rem]">{summary}</div> : null}
      </div>

      {isOpen ? (
        <div
          id={panelId}
          role="region"
          aria-labelledby={triggerId}
          className={cn(
            "flex flex-col min-w-0",
            variant === "ghost"
              ? "border-t-0 mt-1 pt-0"
              : "border-t border-border-subtle",
            size === "sm"
              ? variant === "ghost"
                ? "gap-[0.4rem]"
                : "gap-[0.4rem] mt-[0.35rem] pt-[0.35rem]"
              : variant === "ghost"
                ? "gap-2"
                : "gap-2 mt-[0.55rem] pt-[0.55rem]",
          )}
        >
          {children}
        </div>
      ) : null}
    </div>
  );
}

export default Accordion;
