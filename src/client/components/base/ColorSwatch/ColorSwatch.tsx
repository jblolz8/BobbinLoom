import type { CSSProperties, ReactNode } from "react";
import "./ColorSwatch.css";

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
      className="base-swatch-pair"
      title={title ?? `Dark: ${darkColor} | Light: ${resolvedLight}`}
    >
      <span
        className="base-swatch-dot base-swatch-dot--dark"
        style={{ "--swatch-color": darkColor } as CSSProperties}
      />
      <span
        className="base-swatch-dot base-swatch-dot--light"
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
    <div className="base-swatch-picker">
      <input
        type="color"
        className="base-swatch-picker__native"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        title={inputTitle}
      />
      <div className="base-swatch-picker__presets">
        {presets.map((swatch) => (
          <button
            key={swatch}
            type="button"
            className={`base-swatch-picker__preset${value.toLowerCase() === swatch.toLowerCase() ? " is-active" : ""}`}
            style={{ "--swatch-color": swatch } as CSSProperties}
            onClick={() => onChange(swatch)}
            title={swatch}
            aria-label={`${presetAriaPrefix} ${swatch}`}
          />
        ))}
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
      className="base-swatch-badge"
      style={{ "--swatch-color": color } as CSSProperties}
    >
      {children}
    </span>
  );
}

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
  return (
    <div
      className={`base-theme-preview base-theme-preview--${theme}`}
      data-theme={theme}
      data-theme-preview={theme === "light" ? "light" : undefined}
    >
      <span className="base-theme-preview__label">{label}</span>
      {children}
    </div>
  );
}
