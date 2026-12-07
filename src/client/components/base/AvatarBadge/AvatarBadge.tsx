import React, { useEffect, useState } from "react";
import type { AvatarShape } from "../../../../schemas";
import { cn } from "../../../utils/cn";
import { Icon, type IconName } from "../Icon/Icon";

export type AvatarBadgeSize = "xs" | "sm" | "md" | "lg" | "xl" | number;

export type AvatarBadgeProps = {
  src?: string;
  name?: string;
  icon?: IconName;
  size?: AvatarBadgeSize;
  shape?: AvatarShape | "global";
  className?: string;
  onClick?: (e: React.MouseEvent) => void;
  title?: string;
  alt?: string;
};

const AVATAR_SHAPE_CLASSES: Record<AvatarShape | "global", string> = {
  global: "rounded-avatar",
  square: "rounded-[2px]",
  rounded: "rounded-surface",
  circle: "rounded-full",
};

function resolveSizePx(size: AvatarBadgeSize = "md"): number {
  if (typeof size === "number") {
    return Number.isFinite(size) ? Math.max(16, size) : 36;
  }
  switch (size) {
    case "xs":
      return 24;
    case "sm":
      return 30;
    case "md":
      return 36;
    case "lg":
      return 44;
    case "xl":
      return 60;
    default:
      return 36;
  }
}

export function AvatarBadge({
  src,
  name,
  icon,
  size = "md",
  shape = "global",
  className,
  onClick,
  title,
  alt,
}: AvatarBadgeProps) {
  const [imgFailed, setImgFailed] = useState(false);
  const sizePx = resolveSizePx(size);

  useEffect(() => {
    setImgFailed(false);
  }, [src]);

  const initialLetter = name ? name.trim().charAt(0).toUpperCase() : null;
  const isInteractive = typeof onClick === "function";

  return (
    <div
      data-shape={shape}
      data-size={typeof size === "string" ? size : undefined}
      className={cn(
        "relative inline-flex items-center justify-center overflow-hidden bg-elevated border-[1.5px] border-border-subtle shadow-[0_2px_6px_rgba(0,0,0,0.25)] shrink-0 select-none transition-[border-radius,border-color,transform] duration-200 ease-out",
        AVATAR_SHAPE_CLASSES[shape],
        isInteractive &&
          "cursor-pointer hover:border-accent-highlight hover:scale-[1.04]",
        className,
      )}
      style={{
        width: `${sizePx}px`,
        height: `${sizePx}px`,
        minWidth: `${sizePx}px`,
        minHeight: `${sizePx}px`,
      }}
      onClick={onClick}
      onKeyDown={
        isInteractive
          ? (e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                e.currentTarget.click();
              }
            }
          : undefined
      }
      title={title ?? name}
      role={isInteractive ? "button" : undefined}
      tabIndex={isInteractive ? 0 : undefined}
    >
      {src && !imgFailed ? (
        <img
          src={src}
          alt={alt ?? name ?? "avatar"}
          className="w-full h-full object-cover block"
          onError={() => setImgFailed(true)}
        />
      ) : (
        <div
          className="w-full h-full flex items-center justify-center bg-accent-subtle text-accent-highlight font-bold"
          style={
            !icon && initialLetter
              ? { fontSize: `${Math.max(10, Math.round(sizePx * 0.44))}px` }
              : undefined
          }
        >
          {icon || !initialLetter ? (
            <Icon
              name={icon ?? "User"}
              size={Math.max(12, Math.round(sizePx * 0.52))}
            />
          ) : (
            initialLetter
          )}
        </div>
      )}
    </div>
  );
}
