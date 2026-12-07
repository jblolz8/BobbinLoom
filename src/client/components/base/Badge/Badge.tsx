import React from "react";
import { cn } from "../../../utils/cn";
import { Icon, type IconName } from "../Icon/Icon";

export type BadgeVariant =
  | "neutral"
  | "accent"
  | "success"
  | "warning"
  | "danger"
  | "info"
  | "outline";

export type BadgeSize = "xs" | "sm" | "md";

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  variant?: BadgeVariant;
  size?: BadgeSize;
  pill?: boolean;
  /** Truncate overflowing text with an ellipsis inside flex/grid layouts. */
  truncate?: boolean;
  /** Maximum inline width before text truncates (e.g. `240` or `"240px"`). */
  maxWidth?: number | string;
  leftIcon?: IconName | React.ReactNode;
  rightIcon?: IconName | React.ReactNode;
  children?: React.ReactNode;
  className?: string;
  title?: string;
}

const SIZE_ICON_MAP: Record<BadgeSize, number> = {
  xs: 12,
  sm: 14,
  md: 15,
};

const BADGE_VARIANT_CLASSES: Record<BadgeVariant, string> = {
  neutral: "bg-elevated text-secondary border border-border-subtle",
  accent: "bg-accent-subtle text-accent-highlight border border-border-subtle",
  success: "bg-success-subtle text-success border border-success-border",
  warning: "bg-warning-subtle text-warning border border-warning-border",
  danger: "bg-danger-subtle text-danger border border-danger-border",
  info: "bg-info-subtle text-info border border-info-border",
  outline: "bg-transparent text-secondary border border-border-light",
};

const BADGE_SIZE_CLASSES: Record<BadgeSize, string> = {
  xs: "text-[0.68rem] py-[0.12rem] px-[0.4rem]",
  sm: "text-xs py-[0.18rem] px-[0.5rem]",
  md: "text-[0.82rem] py-[0.25rem] px-[0.65rem]",
};

function renderBadgeIcon(
  icon: IconName | React.ReactNode | undefined,
  size: number,
): React.ReactNode {
  if (!icon) return null;
  if (typeof icon === "string") {
    return <Icon name={icon} size={size} />;
  }
  return icon;
}

export const Badge = React.forwardRef<HTMLSpanElement, BadgeProps>(
  (
    {
      variant = "neutral",
      size = "sm",
      pill = false,
      truncate = false,
      maxWidth,
      leftIcon,
      rightIcon,
      children,
      className,
      title,
      style,
      ...props
    },
    ref,
  ) => {
    const iconSize = SIZE_ICON_MAP[size];
    const mergedStyle = maxWidth !== undefined ? { maxWidth, ...style } : style;

    return (
      <span
        ref={ref}
        data-variant={variant}
        data-size={size}
        data-pill={pill ? "true" : undefined}
        data-truncate={truncate ? "true" : undefined}
        className={cn(
          "base-badge inline-flex items-center justify-start gap-[0.3rem] shrink-0 min-w-0 max-w-full font-[inherit] font-semibold leading-[1.35] whitespace-normal [overflow-wrap:anywhere] break-words text-left align-middle rounded-control box-border transition-[background-color,border-color,color] duration-150 [&[role=button]]:cursor-pointer [&[role=button]:hover]:border-accent-highlight [&[role=button]:hover]:text-primary",
          BADGE_VARIANT_CLASSES[variant],
          BADGE_SIZE_CLASSES[size],
          pill &&
            "rounded-pill has-[.selected-cast-avatar]:py-[0.18rem] has-[.selected-cast-avatar]:pr-[0.35rem] has-[.selected-cast-avatar]:pl-[0.22rem] has-[.selected-cast-avatar]:gap-[0.4rem]",
          className,
        )}
        title={title}
        style={mergedStyle}
        {...props}
      >
        {leftIcon ? (
          <span className="inline-flex items-center justify-center leading-none shrink-0">
            {renderBadgeIcon(leftIcon, iconSize)}
          </span>
        ) : null}
        {children !== undefined && children !== null ? (
          <span
            className={cn(
              "min-w-0 text-left",
              truncate
                ? "block overflow-hidden text-ellipsis whitespace-nowrap flex-auto"
                : "inline [&>:not(:last-child)]:mr-1 has-[.selected-cast-avatar]:inline-flex has-[.selected-cast-avatar]:items-center has-[.selected-cast-avatar]:gap-[0.35rem] has-[.selected-cast-avatar]:[&>:not(:last-child)]:mr-0",
            )}
          >
            {children}
          </span>
        ) : null}
        {rightIcon ? (
          <span className="inline-flex items-center justify-center leading-none shrink-0">
            {renderBadgeIcon(rightIcon, iconSize)}
          </span>
        ) : null}
      </span>
    );
  },
);

Badge.displayName = "Badge";
