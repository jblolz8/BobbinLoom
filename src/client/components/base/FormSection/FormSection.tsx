import { type HTMLAttributes, type ReactNode } from "react";
import { cn } from "../../../utils/cn";
import { Icon } from "../Icon/Icon";
import { TooltipIcon } from "../Tooltip/Tooltip";

const SECTION_TITLE_CLASS =
  "base-form-section-title m-0 text-xs font-semibold uppercase tracking-[0.05em] text-secondary flex items-center gap-[0.35rem] select-none [&_svg]:text-accent-highlight [&_svg]:shrink-0";

export interface SectionHeaderProps {
  icon?: string;
  title: ReactNode;
  tooltip?: ReactNode;
  description?: ReactNode;
  badge?: ReactNode;
  action?: ReactNode;
  className?: string;
}

export function SectionHeader({
  icon,
  title,
  tooltip,
  description,
  badge,
  action,
  className,
}: SectionHeaderProps) {
  return (
    <div
      className={cn(
        "base-section-header flex flex-col gap-[0.15rem]",
        className,
      )}
    >
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <h5 className={SECTION_TITLE_CLASS}>
          {icon && <Icon name={icon} size={13} />}
          <span>{title}</span>
          {tooltip && <TooltipIcon content={tooltip} />}
          {badge}
        </h5>
        {action && (
          <div className="flex items-center gap-[0.35rem]">{action}</div>
        )}
      </div>
      {description && (
        <p className="m-0 text-[0.72rem] leading-[1.25] text-muted">
          {description}
        </p>
      )}
    </div>
  );
}

export interface FormSectionProps extends Omit<
  HTMLAttributes<HTMLElement>,
  "title"
> {
  icon?: string;
  title: ReactNode;
  tooltip?: ReactNode;
  description?: ReactNode;
  badge?: ReactNode;
  action?: ReactNode;
  collapsible?: boolean;
  defaultOpen?: boolean;
  /** Fired when a collapsible section is toggled open or closed. */
  onToggleOpen?: (open: boolean) => void;
  children?: ReactNode;
}

export function FormSection({
  icon,
  title,
  tooltip,
  description,
  badge,
  action,
  collapsible = false,
  defaultOpen = false,
  onToggleOpen,
  className,
  children,
  ...props
}: FormSectionProps) {
  if (collapsible) {
    return (
      <details
        data-collapsible="true"
        className={cn(
          "group base-form-section flex flex-col gap-[0.35rem] border border-border-subtle rounded-[7px] bg-panel py-[0.35rem] px-[0.55rem]",
          className,
        )}
        open={defaultOpen || undefined}
        onToggle={(e) =>
          onToggleOpen?.((e.currentTarget as HTMLDetailsElement).open)
        }
      >
        <summary className="list-none [&::-webkit-details-marker]:hidden flex items-center justify-between gap-2 cursor-pointer select-none">
          <span className={SECTION_TITLE_CLASS}>
            {icon && <Icon name={icon} size={13} />}
            <span>{title}</span>
            {tooltip && <TooltipIcon content={tooltip} />}
            {badge}
          </span>
          <Icon
            name="ChevronDown"
            size={13}
            className="text-muted transition-transform duration-150 shrink-0 group-open:rotate-180"
          />
        </summary>
        <div className="flex flex-col gap-[0.45rem] mt-[0.45rem] pt-[0.45rem] border-t border-border-subtle">
          {description && (
        <p className="m-0 text-[0.72rem] leading-[1.25] text-muted">
          {description}
        </p>
      )}
          {children}
        </div>
      </details>
    );
  }

  return (
    <section
      className={cn(
        "base-form-section flex flex-col gap-[0.35rem]",
        className,
      )}
      {...props}
    >
      <SectionHeader
        icon={icon}
        title={title}
        tooltip={tooltip}
        description={description}
        badge={badge}
        action={action}
      />
      <div className="flex flex-col gap-[0.45rem]">{children}</div>
    </section>
  );
}

export default FormSection;
