import type { CSSProperties, ReactNode } from "react";
import { cn } from "../../../utils/cn";

export interface ColorSwatchPairProps {
  darkColor: string;
  lightColor?: string;
  title?: string;
}

export function ColorSwatchPair({
  darkColor,
  lightColor,
  title,
}: ColorSwatchPairProps) {
  const resolvedLight = lightColor || darkColor;
  return (
    <span
      className="inline-flex items-center gap-1 shrink-0"
      title={title ?? `Dark: ${darkColor} | Light: ${resolvedLight}`}
    >
      <span
        className="inline-block size-2 rounded-full bg-[var(--swatch-color)] shrink-0 border border-black/28"
        style={{ "--swatch-color": darkColor } as CSSProperties}
      />
      <span
        className="inline-block size-2 rounded-full bg-[var(--swatch-color)] shrink-0 border border-white/38"
        style={{ "--swatch-color": resolvedLight } as CSSProperties}
      />
    </span>
  );
}

export interface ColorSwatchPickerProps {
  value: string;
  onChange: (hex: string) => void;
  presets: readonly string[];
  inputTitle?: string;
  presetAriaPrefix?: string;
}

export function ColorSwatchPicker({
  value,
  onChange,
  presets,
  inputTitle,
  presetAriaPrefix = "Select color",
}: ColorSwatchPickerProps) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <input
        type="color"
        className="size-7 p-0 border border-border-light rounded-control cursor-pointer bg-transparent shrink-0"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        title={inputTitle}
      />
      <div className="flex flex-wrap items-center gap-1">
        {presets.map((swatch) => {
          const isActive = value.toLowerCase() === swatch.toLowerCase();
          return (
            <button
              key={swatch}
              type="button"
              data-active={isActive ? "true" : undefined}
              className={cn(
                "size-[1.125rem] min-h-[1.125rem] p-0 rounded-full bg-[var(--swatch-color)] border border-border-light cursor-pointer transition-[transform,box-shadow] duration-120 hover:scale-110",
                isActive && "ring-2 ring-primary",
              )}
              style={{ "--swatch-color": swatch } as CSSProperties}
              onClick={() => onChange(swatch)}
              title={swatch}
              aria-label={`${presetAriaPrefix} ${swatch}`}
            />
          );
        })}
      </div>
    </div>
  );
}

export interface SwatchBadgeProps {
  color: string;
  children: ReactNode;
}

export function SwatchBadge({ color, children }: SwatchBadgeProps) {
  return (
    <span
      className="inline-flex items-center py-[0.1rem] px-[0.4rem] rounded-control border border-[color-mix(in_srgb,var(--swatch-color)_42%,transparent)] text-[var(--swatch-color)] font-mono text-[0.7rem] leading-[1.3]"
      style={{ "--swatch-color": color } as CSSProperties}
    >
      {children}
    </span>
  );
}

const THEME_PREVIEW_CLASSES: Record<
  "dark" | "light",
  { container: string; label: string }
> = {
  dark: {
    container: "bg-[#0b0f19] border-[#1e293b]",
    label: "text-[#94a3b8]",
  },
  light: {
    container: "bg-[#f8fafc] border-[#cbd5e1]",
    label: "text-[#475569]",
  },
};

export interface ThemePreviewSurfaceProps {
  theme: "dark" | "light";
  label: string;
  children: ReactNode;
}

export function ThemePreviewSurface({
  theme,
  label,
  children,
}: ThemePreviewSurfaceProps) {
  const styles = THEME_PREVIEW_CLASSES[theme];
  return (
    <div
      className={cn(
        "flex flex-col gap-1.5 py-2 px-2.5 rounded-surface border",
        styles.container,
      )}
      data-theme={theme}
      data-theme-preview={theme === "light" ? "light" : undefined}
    >
      <span
        className={cn(
          "text-[0.65rem] font-semibold tracking-[0.06em] uppercase",
          styles.label,
        )}
      >
        {label}
      </span>
      {children}
    </div>
  );
}
