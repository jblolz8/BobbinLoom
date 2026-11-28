/**
 * Pure leaf color-space and WCAG 2.1 contrast utilities shared across the engine,
 * tag taxonomy, theme compiler, and Display-Only Light-Mode HTML adaptation.
 *
 * Intentionally zero domain imports (no schemas, no DOM, no React).
 */

export interface RgbaColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

export interface HslColor {
  h: number;
  s: number;
  l: number;
}

/** Standard CSS Color Level 4 named colors (lowercase -> 6-digit hex). */
const CSS_NAMED_COLORS: Record<string, string> = {
  aliceblue: "#f0f8ff",
  antiquewhite: "#faebd7",
  aqua: "#00ffff",
  aquamarine: "#7fffd4",
  azure: "#f0ffff",
  beige: "#f5f5dc",
  bisque: "#ffe4c4",
  black: "#000000",
  blanchedalmond: "#ffebcd",
  blue: "#0000ff",
  blueviolet: "#8a2be2",
  brown: "#a52a2a",
  burlywood: "#deb887",
  cadetblue: "#5f9ea0",
  chartreuse: "#7fff00",
  chocolate: "#d2691e",
  coral: "#ff7f50",
  cornflowerblue: "#6495ed",
  cornsilk: "#fff8dc",
  crimson: "#dc143c",
  cyan: "#00ffff",
  darkblue: "#00008b",
  darkcyan: "#008b8b",
  darkgoldenrod: "#b8860b",
  darkgray: "#a9a9a9",
  darkgreen: "#006400",
  darkgrey: "#a9a9a9",
  darkkhaki: "#bdb76b",
  darkmagenta: "#8b008b",
  darkolivegreen: "#556b2f",
  darkorange: "#ff8c00",
  darkorchid: "#9932cc",
  darkred: "#8b0000",
  darksalmon: "#e9967a",
  darkseagreen: "#8fbc8f",
  darkslateblue: "#483d8b",
  darkslategray: "#2f4f4f",
  darkslategrey: "#2f4f4f",
  darkturquoise: "#00ced1",
  darkviolet: "#9400d3",
  deeppink: "#ff1493",
  deepskyblue: "#00bfff",
  dimgray: "#696969",
  dimgrey: "#696969",
  dodgerblue: "#1e90ff",
  firebrick: "#b22222",
  floralwhite: "#fffaf0",
  forestgreen: "#228b22",
  fuchsia: "#ff00ff",
  gainsboro: "#dcdcdc",
  ghostwhite: "#f8f8ff",
  gold: "#ffd700",
  goldenrod: "#daa520",
  gray: "#808080",
  green: "#008000",
  greenyellow: "#adff2f",
  grey: "#808080",
  honeydew: "#f0fff0",
  hotpink: "#ff69b4",
  indianred: "#cd5c5c",
  indigo: "#4b0082",
  ivory: "#fffff0",
  khaki: "#f0e68c",
  lavender: "#e6e6fa",
  lavenderblush: "#fff0f5",
  lawngreen: "#7cfc00",
  lemonchiffon: "#fffacd",
  lightblue: "#add8e6",
  lightcoral: "#f08080",
  lightcyan: "#e0ffff",
  lightgoldenrodyellow: "#fafad2",
  lightgray: "#d3d3d3",
  lightgreen: "#90ee90",
  lightgrey: "#d3d3d3",
  lightpink: "#ffb6c1",
  lightsalmon: "#ffa07a",
  lightseagreen: "#20b2aa",
  lightskyblue: "#87cefa",
  lightslategray: "#778899",
  lightslategrey: "#778899",
  lightsteelblue: "#b0c4de",
  lightyellow: "#ffffe0",
  lime: "#00ff00",
  limegreen: "#32cd32",
  linen: "#faf0e6",
  magenta: "#ff00ff",
  maroon: "#800000",
  mediumaquamarine: "#66cdaa",
  mediumblue: "#0000cd",
  mediumorchid: "#ba55d3",
  mediumpurple: "#9370db",
  mediumseagreen: "#3cb371",
  mediumslateblue: "#7b68ee",
  mediumspringgreen: "#00fa9a",
  mediumturquoise: "#48d1cc",
  mediumvioletred: "#c71585",
  midnightblue: "#191970",
  mintcream: "#f5fffa",
  mistyrose: "#ffe4e1",
  moccasin: "#ffe4b5",
  navajowhite: "#ffdead",
  navy: "#000080",
  oldlace: "#fdf5e6",
  olive: "#808000",
  olivedrab: "#6b8e23",
  orange: "#ffa500",
  orangered: "#ff4500",
  orchid: "#da70d6",
  palegoldenrod: "#eee8aa",
  palegreen: "#98fb98",
  paleturquoise: "#afeeee",
  palevioletred: "#db7093",
  papayawhip: "#ffefd5",
  peachpuff: "#ffdab9",
  peru: "#cd853f",
  pink: "#ffc0cb",
  plum: "#dda0dd",
  powderblue: "#b0e0e6",
  purple: "#800080",
  rebeccapurple: "#663399",
  red: "#ff0000",
  rosybrown: "#bc8f8f",
  royalblue: "#4169e1",
  saddlebrown: "#8b4513",
  salmon: "#fa8072",
  sandybrown: "#f4a460",
  seagreen: "#2e8b57",
  seashell: "#fff5ee",
  sienna: "#a0522d",
  silver: "#c0c0c0",
  skyblue: "#87ceeb",
  slateblue: "#6a5acd",
  slategray: "#708090",
  slategrey: "#708090",
  snow: "#fffafa",
  springgreen: "#00ff7f",
  steelblue: "#4682b4",
  tan: "#d2b48c",
  teal: "#008080",
  thistle: "#d8bfd8",
  tomato: "#ff6347",
  turquoise: "#40e0d0",
  violet: "#ee82ee",
  wheat: "#f5deb3",
  white: "#ffffff",
  whitesmoke: "#f5f5f5",
  yellow: "#ffff00",
  yellowgreen: "#9acd32",
};

const WHITE_RGB: RgbaColor = { r: 255, g: 255, b: 255, a: 1 };

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

const CSS_NUMBER_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;

function parseFiniteNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed || !CSS_NUMBER_RE.test(trimmed)) return null;
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : null;
}

function parseRgbChannel(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed.endsWith("%")) {
    const pct = parseFiniteNumber(trimmed.slice(0, -1));
    if (pct === null) return null;
    return clamp(Math.round((pct / 100) * 255), 0, 255);
  }
  const num = parseFiniteNumber(trimmed);
  if (num === null) return null;
  return clamp(Math.round(num), 0, 255);
}

function parseAlphaChannel(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed.endsWith("%")) {
    const pct = parseFiniteNumber(trimmed.slice(0, -1));
    if (pct === null) return null;
    return clamp(pct / 100, 0, 1);
  }
  const num = parseFiniteNumber(trimmed);
  if (num === null) return null;
  return clamp(num, 0, 1);
}

/** Shared parser for `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa` (with optional leading `#`). */
function parseHexChannels(hex: string, allowAlpha: boolean): RgbaColor | null {
  const clean = hex.trim().replace(/^#/, "").toLowerCase();
  if (!/^[0-9a-f]+$/.test(clean)) return null;
  if (clean.length === 3 || (allowAlpha && clean.length === 4)) {
    const r = parseInt(clean[0] + clean[0], 16);
    const g = parseInt(clean[1] + clean[1], 16);
    const b = parseInt(clean[2] + clean[2], 16);
    const a = clean.length === 4 ? parseInt(clean[3] + clean[3], 16) / 255 : 1;
    return { r, g, b, a };
  }
  if (clean.length === 6 || (allowAlpha && clean.length === 8)) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    const a = clean.length === 8 ? parseInt(clean.slice(6, 8), 16) / 255 : 1;
    return { r, g, b, a };
  }
  return null;
}

/** Convert RGB (`0..255`) to HSL (`h: 0-360`, `s: 0-100`, `l: 0-100`). */
export function rgbToHsl(r: number, g: number, b: number): HslColor {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;

  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  let h = 0;
  let s = 0;
  const l = (max + min) / 2;

  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case rn:
        h = (gn - bn) / d + (gn < bn ? 6 : 0);
        break;
      case gn:
        h = (bn - rn) / d + 2;
        break;
      case bn:
        h = (rn - gn) / d + 4;
        break;
    }
    h /= 6;
  }

  return {
    h: Math.round(h * 360),
    s: Math.round(s * 100),
    l: Math.round(l * 100),
  };
}

/** Convert HSL (`h: 0-360`, `s: 0-100`, `l: 0-100`) directly to integer RGB (`0..255`). */
export function hslToRgb(
  h: number,
  s: number,
  l: number,
): { r: number; g: number; b: number } {
  const normH = ((h % 360) + 360) % 360;
  const sn = clamp(s, 0, 100) / 100;
  const ln = clamp(l, 0, 100) / 100;
  const a = sn * Math.min(ln, 1 - ln);
  const f = (n: number) => {
    const k = (n + normH / 30) % 12;
    const color = ln - a * Math.max(Math.min(k - 3, 9 - k, 1), -1);
    return Math.round(255 * color);
  };
  return { r: f(0), g: f(8), b: f(4) };
}

/** Alpha-composite `fg` over opaque `bg` in numeric RGB space. */
export function compositeRgb(
  fg: RgbaColor,
  bg: { r: number; g: number; b: number },
): { r: number; g: number; b: number } {
  const alpha = clamp(fg.a, 0, 1);
  if (alpha >= 1) return { r: fg.r, g: fg.g, b: fg.b };
  if (alpha <= 0) return { r: bg.r, g: bg.g, b: bg.b };
  return {
    r: fg.r * alpha + bg.r * (1 - alpha),
    g: fg.g * alpha + bg.g * (1 - alpha),
    b: fg.b * alpha + bg.b * (1 - alpha),
  };
}

/** WCAG 2.1 relative luminance (`0`..`1`) directly from numeric RGB (`0..255`). */
export function relativeLuminanceRgb(r: number, g: number, b: number): number {
  const linearize = (channel: number) => {
    const c = channel / 255;
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b);
}

function contrastRatioFromLuminance(lumA: number, lumB: number): number {
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  return (lighter + 0.05) / (darker + 0.05);
}

/** Format integer RGB channels (0..255) as lowercase `#rrggbb`. */
export function rgbToHex(r: number, g: number, b: number): string {
  const toHex = (n: number) =>
    clamp(Math.round(n), 0, 255).toString(16).padStart(2, "0");
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

/**
 * Parse a CSS color string (`#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`, `rgb()`,
 * `rgba()`, `hsl()`, `hsla()`, `transparent`, or standard CSS named colors)
 * into `{ r, g, b, a }`. Returns `null` for dynamic/unparseable values such as
 * `inherit`, `currentColor`, or `var(...)`.
 */
export function parseCssColor(input: string): RgbaColor | null {
  const trimmed = input.trim().toLowerCase();
  if (!trimmed) return null;
  if (trimmed === "transparent") return { r: 0, g: 0, b: 0, a: 0 };

  const named = CSS_NAMED_COLORS[trimmed];
  if (named) return parseHexChannels(named, false);

  if (trimmed.startsWith("#")) {
    return parseHexChannels(trimmed, true);
  }

  const rgbMatch = /^rgba?\(\s*([^)]+)\s*\)$/.exec(trimmed);
  if (rgbMatch) {
    const body = rgbMatch[1].trim();
    const parts = body.includes(",")
      ? body.split(/\s*[,/]\s*/)
      : body.replace(/\s*\/\s*/, " ").split(/\s+/).filter(Boolean);
    if (parts.length !== 3 && parts.length !== 4) return null;
    const r = parseRgbChannel(parts[0]);
    const g = parseRgbChannel(parts[1]);
    const b = parseRgbChannel(parts[2]);
    const a = parts.length === 4 ? parseAlphaChannel(parts[3]) : 1;
    if (r === null || g === null || b === null || a === null) return null;
    return { r, g, b, a };
  }

  const hslMatch = /^hsla?\(\s*([^)]+)\s*\)$/.exec(trimmed);
  if (hslMatch) {
    const body = hslMatch[1].trim();
    const parts = body.includes(",")
      ? body.split(/\s*[,/]\s*/)
      : body.replace(/\s*\/\s*/, " ").split(/\s+/).filter(Boolean);
    if (parts.length !== 3 && parts.length !== 4) return null;
    const hRaw = parts[0].trim().replace(/deg$/, "");
    const hNum = parseFiniteNumber(hRaw);
    const sNum = parseFiniteNumber(parts[1].trim().replace(/%$/, ""));
    const lNum = parseFiniteNumber(parts[2].trim().replace(/%$/, ""));
    const a = parts.length === 4 ? parseAlphaChannel(parts[3]) : 1;
    if (hNum === null || sNum === null || lNum === null || a === null) {
      return null;
    }
    const { r, g, b } = hslToRgb(
      hNum,
      clamp(sNum, 0, 100),
      clamp(lNum, 0, 100),
    );
    return { r, g, b, a };
  }

  return null;
}

/** Convert a hex color (`#rrggbb` or `#rgb`) to an `rgba(r, g, b, alpha)` CSS string. */
export function hexToRgba(hex: string, alpha: number): string {
  const parsed = parseHexChannels(hex, false);
  if (!parsed) {
    return `rgba(148, 163, 184, ${alpha})`;
  }
  return `rgba(${parsed.r}, ${parsed.g}, ${parsed.b}, ${alpha})`;
}

/** Convert a hex color string to HSL `{ h: 0-360, s: 0-100, l: 0-100 }`. */
export function hexToHsl(hex: string): HslColor {
  const parsed = parseHexChannels(hex, false);
  if (!parsed) {
    return { h: 215, s: 16, l: 47 };
  }
  return rgbToHsl(parsed.r, parsed.g, parsed.b);
}

/** Convert HSL (`h: 0-360`, `s: 0-100`, `l: 0-100`) to `#rrggbb`. */
export function hslToHex(h: number, s: number, l: number): string {
  const { r, g, b } = hslToRgb(h, s, l);
  return rgbToHex(r, g, b);
}

/** Alpha-composite `fg` over an opaque `bgHex` surface, returning `#rrggbb`. */
export function compositeOver(fg: RgbaColor, bgHex: string): string {
  const bg = parseCssColor(bgHex) ?? WHITE_RGB;
  const effectiveBg = bg.a < 1 ? compositeRgb(bg, WHITE_RGB) : bg;
  const { r, g, b } = compositeRgb(fg, effectiveBg);
  return rgbToHex(r, g, b);
}

/** WCAG 2.1 relative luminance (`0` = pure black, `1` = pure white). */
export function relativeLuminance(color: string): number {
  const parsed = parseCssColor(color);
  if (!parsed) return 0;
  return relativeLuminanceRgb(parsed.r, parsed.g, parsed.b);
}

/** WCAG 2.1 contrast ratio (`1`..`21`) between two CSS colors. */
export function contrastRatio(colorA: string, colorB: string): number {
  const parsedA = parseCssColor(colorA);
  const parsedB = parseCssColor(colorB);
  if (!parsedA || !parsedB) return 1;
  return contrastRatioFromLuminance(
    relativeLuminanceRgb(parsedA.r, parsedA.g, parsedA.b),
    relativeLuminanceRgb(parsedB.r, parsedB.g, parsedB.b),
  );
}

/** True when a parseable color's relative luminance sits below the dark-surface threshold. */
export function isDarkColor(color: string, threshold = 0.22): boolean {
  const parsed = parseCssColor(color);
  if (!parsed) return false;
  return relativeLuminanceRgb(parsed.r, parsed.g, parsed.b) < threshold;
}

/**
 * Recalibrate a foreground CSS color so it achieves at least `minRatio` WCAG
 * contrast against `surfaceBgHex` on a light surface while preserving hue.
 *
 * Returns `null` when the input is unparseable (e.g., `inherit`, `var(...)`) or
 * already satisfies `minRatio`, signaling callers to keep the original value.
 */
export function adaptForegroundForLightSurface(
  fgColor: string,
  surfaceBgHex = "#ffffff",
  minRatio = 4.5,
): string | null {
  const parsed = parseCssColor(fgColor);
  if (!parsed || parsed.a <= 0) return null;

  const surfaceParsed = parseCssColor(surfaceBgHex);
  // Composite translucent light-surface backgrounds over white rather than dropping alpha.
  const bgRgb = surfaceParsed
    ? surfaceParsed.a < 1
      ? compositeRgb(surfaceParsed, WHITE_RGB)
      : { r: surfaceParsed.r, g: surfaceParsed.g, b: surfaceParsed.b }
    : WHITE_RGB;
  const bgLum = relativeLuminanceRgb(bgRgb.r, bgRgb.g, bgRgb.b);

  const effectiveFg =
    parsed.a < 1 ? compositeRgb(parsed, bgRgb) : { r: parsed.r, g: parsed.g, b: parsed.b };
  const initialLum = relativeLuminanceRgb(
    effectiveFg.r,
    effectiveFg.g,
    effectiveFg.b,
  );
  if (contrastRatioFromLuminance(initialLum, bgLum) >= minRatio) {
    return null;
  }

  const { h, s, l } = rgbToHsl(parsed.r, parsed.g, parsed.b);
  // Boost saturation modestly for chromatic pastels so darkened inks stay vivid
  // (e.g., `pink` -> rich rose, `yellow` -> deep amber/ochre, `cyan` -> deep teal).
  const targetS = s < 12 ? s : clamp(Math.max(s, 62), 0, 88);

  // Quantize translucent alpha BEFORE binary search so the emitted `rgba(..., a)`
  // string meets `minRatio` and stays strictly fixed-point idempotent on pass 2.
  const effectiveAlpha =
    parsed.a < 1 ? Math.round(parsed.a * 1000) / 1000 : 1;
  if (effectiveAlpha <= 0) return null;

  // Binary search lightness downwards in numeric RGB/luminance space.
  let low = 0;
  let high = Math.min(l, 70);
  let bestRgb = hslToRgb(h, targetS, 0);

  for (let i = 0; i < 14; i++) {
    const mid = (low + high) / 2;
    const candidateRgb = hslToRgb(h, targetS, mid);
    const composited =
      effectiveAlpha < 1
        ? compositeRgb({ ...candidateRgb, a: effectiveAlpha }, bgRgb)
        : candidateRgb;
    const candidateLum = relativeLuminanceRgb(
      composited.r,
      composited.g,
      composited.b,
    );
    if (contrastRatioFromLuminance(candidateLum, bgLum) >= minRatio) {
      bestRgb = candidateRgb;
      low = mid;
    } else {
      high = mid;
    }
  }

  if (effectiveAlpha < 1) {
    return `rgba(${bestRgb.r}, ${bestRgb.g}, ${bestRgb.b}, ${effectiveAlpha})`;
  }
  return rgbToHex(bestRgb.r, bestRgb.g, bestRgb.b);
}
