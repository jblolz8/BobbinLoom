import {
  forwardRef,
  type ButtonHTMLAttributes,
  type ElementType,
  type HTMLAttributes,
  type ReactNode,
} from "react";
import { Icon } from "../Icon/Icon";
import "./Card.css";

export type CardVariant = "elevated" | "panel" | "active";
export type CardPadding = "none" | "xs" | "sm" | "md" | "lg";
export type CardLayout = "column" | "row";

export interface CardProps extends HTMLAttributes<HTMLElement> {
  as?: ElementType;
  variant?: CardVariant;
  padding?: CardPadding;
  layout?: CardLayout;
  active?: boolean;
  hoverable?: boolean;
  dimmed?: boolean;
  dirty?: boolean;
  aiPulse?: boolean;
  dragging?: boolean;
  dropTarget?: boolean;
  fullWidth?: boolean;
  type?: "button" | "submit" | "reset";
  disabled?: boolean;
  children?: ReactNode;
}

const CardBase = forwardRef<HTMLElement, CardProps>(function Card(
  {
    as: Component = "div",
    variant = "elevated",
    padding = "md",
    layout,
    active = false,
    hoverable = false,
    dimmed = false,
    dirty = false,
    aiPulse = false,
    dragging = false,
    dropTarget = false,
    fullWidth = false,
    className = "",
    children,
    ...props
  },
  ref,
) {
  const classNames = [
    "base-card",
    `base-card--${variant}`,
    `base-card--pad-${padding}`,
    layout ? `base-card--layout-${layout}` : "",
    active ? "base-card--active" : "",
    hoverable ? "base-card--hoverable" : "",
    dimmed ? "base-card--dimmed" : "",
    dirty ? "base-card--dirty" : "",
    aiPulse ? "base-card--ai-pulse" : "",
    dragging ? "base-card--dragging" : "",
    dropTarget ? "base-card--drop-target" : "",
    fullWidth ? "base-card--full-width" : "",
    className,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <Component ref={ref} className={classNames} {...props}>
      {children}
    </Component>
  );
});

export interface CardCoverProps extends HTMLAttributes<HTMLDivElement> {
  position?: "top" | "row";
  aspect?: "portrait" | "square";
  /** Optional floating badge or selection indicator anchored to the top-right of the cover. */
  overlay?: ReactNode;
  children?: ReactNode;
}

/** Media cover slot for vertical cards (`position="top"`) or horizontal list rows (`position="row"`). */
export function CardCover({
  position = "top",
  aspect,
  overlay,
  className = "",
  children,
  ...props
}: CardCoverProps) {
  const classNames = [
    "base-card__cover",
    `base-card__cover--${position}`,
    aspect ? `base-card__cover--aspect-${aspect}` : "",
    className,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={classNames} {...props}>
      {children}
      {overlay ? (
        <div className="base-card__cover-overlay">{overlay}</div>
      ) : null}
    </div>
  );
}

export interface CardSelectIndicatorProps
  extends HTMLAttributes<HTMLSpanElement> {
  checked: boolean;
}

/** Circular selection indicator for selectable cards (Persona, Cast, Lorebook pickers). */
export function CardSelectIndicator({
  checked,
  className = "",
  ...props
}: CardSelectIndicatorProps) {
  const classes = [
    "base-card__select-indicator",
    checked ? "base-card__select-indicator--checked" : "",
    className,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <span className={classes} aria-hidden="true" {...props}>
      {checked ? <Icon name="Check" size={13} strokeWidth={3} /> : null}
    </span>
  );
}

export interface CardBodyProps extends HTMLAttributes<HTMLDivElement> {
  padding?: CardPadding;
  gap?: "2xs" | "xs" | "sm" | "md";
  children?: ReactNode;
}

/** Structured body container inside a Card (useful when the Card itself has `padding="none"` for full-bleed covers). */
export const CardBody = forwardRef<HTMLDivElement, CardBodyProps>(
  function CardBody(
    { padding = "sm", gap = "xs", className = "", children, ...props },
    ref,
  ) {
    const classNames = [
      "base-card__body",
      `base-card--pad-${padding}`,
      `base-card__body--gap-${gap}`,
      className,
    ]
      .filter(Boolean)
      .join(" ");

    return (
      <div ref={ref} className={classNames} {...props}>
        {children}
      </div>
    );
  },
);

export interface CardTitleButtonProps
  extends ButtonHTMLAttributes<HTMLButtonElement> {
  children?: ReactNode;
}

/**
 * Primary navigation button inside a Card whose `::after` pseudo-element stretches
 * the clickable area across the entire Card while keeping sibling `Card.Interactive`
 * controls (menus, tag strips) independently clickable above it.
 */
export const CardTitleButton = forwardRef<
  HTMLButtonElement,
  CardTitleButtonProps
>(function CardTitleButton({ className = "", children, ...props }, ref) {
  return (
    <button
      ref={ref}
      type="button"
      className={`base-card__title-btn ${className}`.trim()}
      {...props}
    >
      {children}
    </button>
  );
});

export interface CardInteractiveProps extends HTMLAttributes<HTMLDivElement> {
  children?: ReactNode;
}

/** Elevated z-index container for action menus, badges, or buttons inside a Card with a `Card.TitleButton`. */
export function CardInteractive({
  className = "",
  children,
  ...props
}: CardInteractiveProps) {
  return (
    <div className={`base-card__interactive ${className}`.trim()} {...props}>
      {children}
    </div>
  );
}

export type CardCompound = typeof CardBase & {
  Cover: typeof CardCover;
  Body: typeof CardBody;
  TitleButton: typeof CardTitleButton;
  Interactive: typeof CardInteractive;
  SelectIndicator: typeof CardSelectIndicator;
};

export const Card = Object.assign(CardBase, {
  Cover: CardCover,
  Body: CardBody,
  TitleButton: CardTitleButton,
  Interactive: CardInteractive,
  SelectIndicator: CardSelectIndicator,
}) as CardCompound;

export interface DragHandleProps extends HTMLAttributes<HTMLSpanElement> {
  title?: string;
}

/** Pointer-based drag grip affordance for reorderable Card rows (supports mouse & touch). */
export function DragHandle({
  title = "Drag to reorder",
  className = "",
  ...props
}: DragHandleProps) {
  return (
    <span
      className={`base-drag-handle ${className}`.trim()}
      title={title}
      {...props}
    >
      <Icon name="GripVertical" size={14} />
    </span>
  );
}

export interface DragGhostProps {
  x: number;
  y: number;
  name: string;
}

/** Floating pointer label rendered while dragging a reorderable Card row. */
export function DragGhost({ x, y, name }: DragGhostProps) {
  return (
    <div className="base-drag-ghost" style={{ left: x, top: y }}>
      <span className="base-drag-ghost__name">{name}</span>
    </div>
  );
}

export default Card;
