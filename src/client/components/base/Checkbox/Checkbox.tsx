import { forwardRef, type InputHTMLAttributes, type ReactNode } from "react";
import { cn } from "../../../utils/cn";
import { Badge } from "../Badge/Badge";
import { TooltipIcon } from "../Tooltip/Tooltip";

export interface CheckboxProps extends Omit<
  InputHTMLAttributes<HTMLInputElement>,
  "type"
> {
  label?: ReactNode;
  tooltip?: ReactNode;
  description?: ReactNode;
  dirty?: boolean;
  containerClassName?: string;
}

export const Checkbox = forwardRef<HTMLInputElement, CheckboxProps>(
  function Checkbox(
    {
      label,
      tooltip,
      description,
      dirty = false,
      containerClassName,
      className,
      id,
      disabled,
      ...inputProps
    },
    ref,
  ) {
    const inputId =
      id ||
      (typeof label === "string"
        ? `checkbox-${label.toLowerCase().replace(/\s+/g, "-")}`
        : undefined);

    return (
      <label
        className={cn(
          "inline-flex items-center gap-2 text-sm text-primary cursor-pointer select-none",
          disabled && "opacity-50 cursor-not-allowed",
          containerClassName,
        )}
        htmlFor={inputId}
      >
        <input
          type="checkbox"
          id={inputId}
          ref={ref}
          disabled={disabled}
          className={cn(
            "m-0 size-4 accent-accent cursor-pointer disabled:cursor-not-allowed",
            className,
          )}
          {...inputProps}
        />
        {label && <span>{label}</span>}
        {tooltip && <TooltipIcon content={tooltip} />}
        {dirty && (
          <Badge variant="warning" size="xs">
            Modified
          </Badge>
        )}
        {description && (
          <span className="block text-[0.78rem] text-muted">{description}</span>
        )}
      </label>
    );
  },
);
