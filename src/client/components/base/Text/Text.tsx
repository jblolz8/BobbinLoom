import {
  type ElementType,
  forwardRef,
  type HTMLAttributes,
  type ReactNode,
} from "react";
import { cn } from "../../../utils/cn";

export type TextElement =
  | "span"
  | "p"
  | "div"
  | "label"
  | "strong"
  | "em"
  | "code"
  | "h1"
  | "h2"
  | "h3"
  | "h4"
  | "h5"
  | "h6";

export type TextVariant =
  | "body"
  | "caption"
  | "label"
  | "overline"
  | "subtitle"
  | "title"
  | "heading"
  | "display";

export type TextSize = "2xs" | "xs" | "sm" | "md" | "lg" | "xl" | "2xl";

export type TextTone =
  | "primary"
  | "secondary"
  | "muted"
  | "disabled"
  | "accent"
  | "danger"
  | "warning"
  | "success"
  | "info"
  | "inherit";

export type TextWeight = "normal" | "medium" | "semibold" | "bold";

export type TextLeading = "none" | "tight" | "snug" | "normal" | "relaxed";

export type TextAlign = "left" | "center" | "right";
export type TextLineClamp = 1 | 2 | 3;

export interface TextProps extends HTMLAttributes<HTMLElement> {
  as?: TextElement;
  htmlFor?: string;
  variant?: TextVariant;
  size?: TextSize;
  tone?: TextTone;
  weight?: TextWeight;
  leading?: TextLeading;
  align?: TextAlign;
  lineClamp?: TextLineClamp;
  /** When used with `lineClamp`, reserves the full vertical height of `lineClamp` lines even if content is shorter. */
  reserveLines?: boolean;
  truncate?: boolean;
  nowrap?: boolean;
  preWrap?: boolean;
  mono?: boolean;
  italic?: boolean;
  uppercase?: boolean;
  children?: ReactNode;
}

const DEFAULT_ELEMENT_BY_VARIANT: Partial<Record<TextVariant, TextElement>> = {
  body: "p",
  subtitle: "p",
  title: "h3",
  heading: "h2",
  display: "h1",
};

const TEXT_VARIANT_CLASSES: Record<TextVariant, string> = {
  body: "text-[0.9rem] leading-normal text-primary",
  caption: "text-[0.76rem] leading-[1.35] text-muted",
  label: "text-[0.78rem] leading-[1.25] font-medium text-secondary",
  overline:
    "text-[0.72rem] leading-[1.2] font-semibold uppercase tracking-[0.05em] text-secondary",
  subtitle: "text-[0.9rem] leading-[1.4] text-secondary",
  title: "font-heading text-[1.05rem] leading-[1.3] font-semibold text-primary",
  heading: "font-heading text-[1.4rem] leading-[1.25] font-bold text-primary",
  display: "font-heading text-[1.75rem] leading-[1.2] font-bold text-primary",
};

const TEXT_SIZE_CLASSES: Record<TextSize, string> = {
  "2xs": "text-2xs",
  xs: "text-xs",
  sm: "text-[0.82rem]",
  md: "text-[0.9rem]",
  lg: "text-[1.1rem]",
  xl: "text-[1.4rem]",
  "2xl": "text-[1.75rem]",
};

const TEXT_TONE_CLASSES: Record<TextTone, string> = {
  primary: "text-primary",
  secondary: "text-secondary",
  muted: "text-muted",
  disabled: "text-disabled",
  accent: "text-accent-highlight",
  danger: "text-danger",
  warning: "text-warning",
  success: "text-success",
  info: "text-info",
  inherit: "text-inherit",
};

const TEXT_WEIGHT_CLASSES: Record<TextWeight, string> = {
  normal: "font-normal",
  medium: "font-medium",
  semibold: "font-semibold",
  bold: "font-bold",
};

const TEXT_LEADING_CLASSES: Record<TextLeading, string> = {
  none: "leading-none",
  tight: "leading-[1.2]",
  snug: "leading-[1.35]",
  normal: "leading-normal",
  relaxed: "leading-[1.65]",
};

const TEXT_ALIGN_CLASSES: Record<TextAlign, string> = {
  left: "text-left",
  center: "text-center",
  right: "text-right",
};

const TEXT_CLAMP_CLASSES: Record<TextLineClamp, string> = {
  1: "line-clamp-1 [overflow-wrap:anywhere] break-words leading-[1.35]",
  2: "line-clamp-2 [overflow-wrap:anywhere] break-words leading-[1.35]",
  3: "line-clamp-3 [overflow-wrap:anywhere] break-words leading-[1.35]",
};

const TEXT_RESERVE_LINES_CLASSES: Record<TextLineClamp, string> = {
  1: "min-h-[1.35em]",
  2: "min-h-[calc(2*1.35em)]",
  3: "min-h-[calc(3*1.35em)]",
};

export const Text = forwardRef<HTMLElement, TextProps>(function Text(
  {
    as,
    variant,
    size,
    tone,
    weight,
    leading,
    align,
    lineClamp,
    reserveLines = false,
    truncate = false,
    nowrap = false,
    preWrap = false,
    mono = false,
    italic = false,
    uppercase = false,
    className,
    children,
    ...props
  },
  ref,
) {
  const Component = (as ??
    (variant ? DEFAULT_ELEMENT_BY_VARIANT[variant] : undefined) ??
    "span") as ElementType;

  return (
    <Component
      ref={ref}
      data-variant={variant}
      data-size={size}
      data-tone={tone}
      data-weight={weight}
      data-truncate={truncate ? "true" : undefined}
      data-line-clamp={lineClamp}
      className={cn(
        "base-text m-0",
        variant && TEXT_VARIANT_CLASSES[variant],
        size && TEXT_SIZE_CLASSES[size],
        tone && TEXT_TONE_CLASSES[tone],
        weight && TEXT_WEIGHT_CLASSES[weight],
        align && TEXT_ALIGN_CLASSES[align],
        lineClamp && TEXT_CLAMP_CLASSES[lineClamp],
        lineClamp && reserveLines && TEXT_RESERVE_LINES_CLASSES[lineClamp],
        leading && TEXT_LEADING_CLASSES[leading],
        truncate && "block max-w-full truncate min-w-0",
        nowrap && "whitespace-nowrap",
        preWrap && "whitespace-pre-wrap break-words",
        mono && "font-mono",
        italic && "italic",
        uppercase && "uppercase tracking-[0.05em]",
        className,
      )}
      {...props}
    >
      {children}
    </Component>
  );
});

export default Text;
