import React from "react";
import { cn } from "../../../utils/cn";

export type SeparatorOrientation = "horizontal" | "vertical";
export type SeparatorSpacing = "none" | "xs" | "sm" | "md";

export interface SeparatorProps extends React.HTMLAttributes<HTMLDivElement> {
  orientation?: SeparatorOrientation;
  spacing?: SeparatorSpacing;
  label?: React.ReactNode;
}

const HORIZONTAL_SPACING: Record<SeparatorSpacing, string> = {
  none: "my-0",
  xs: "my-1",
  sm: "my-[0.45rem]",
  md: "my-3",
};

const VERTICAL_SPACING: Record<SeparatorSpacing, string> = {
  none: "mx-0",
  xs: "mx-1",
  sm: "mx-[0.45rem]",
  md: "mx-3",
};

export const Separator = React.forwardRef<HTMLDivElement, SeparatorProps>(
  (
    {
      orientation = "horizontal",
      spacing = "sm",
      label,
      className,
      ...props
    },
    ref,
  ) => {
    return (
      <div
        ref={ref}
        role="separator"
        aria-orientation={orientation}
        data-orientation={orientation}
        data-spacing={spacing}
        className={cn(
          "base-separator box-border shrink-0",
          orientation === "horizontal"
            ? [
                "w-full",
                label
                  ? "flex items-center gap-2 border-t-0 before:content-[''] before:flex-auto before:border-t before:border-border-subtle after:content-[''] after:flex-auto after:border-t after:border-border-subtle"
                  : "border-t border-border-subtle",
                HORIZONTAL_SPACING[spacing],
              ]
            : ["self-stretch w-px bg-border-subtle", VERTICAL_SPACING[spacing]],
          className,
        )}
        {...props}
      >
        {label ? (
          <span className="text-[0.7rem] font-semibold uppercase tracking-[0.05em] text-muted whitespace-nowrap select-none">
            {label}
          </span>
        ) : null}
      </div>
    );
  },
);

Separator.displayName = "Separator";
