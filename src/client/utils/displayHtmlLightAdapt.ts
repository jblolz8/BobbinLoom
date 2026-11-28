/**
 * Pure-Node Smart Light-Mode Adaptation for Display-Only HTML.
 *
 * Runs as a linear tag-stack pass over sanitized HTML strings (zero DOM/jsdom
 * dependencies) when a Light Theme Preset is active:
 * - Tracks nested self-painted dark surfaces (`background` / `background-color`,
 *   including `linear-gradient(...)` stops and `rgba(...)` alpha composited over
 *   the parent surface) so dark HUD cards (e.g., FF5 Relationship Bars or Menu
 *   Master headers) retain their intended light-on-dark palette.
 * - Uses quote-aware sequential tag attribute scanning and offset splicing (never
 *   `String.prototype.replace` replacement strings) so `$` patterns, `data-*`
 *   attributes, and quoted attribute text can never break out or collide.
 * - Outside dark cards, recalibrates low-contrast foreground inline `color` and
 *   `<font color="...">` values to WCAG AA contrast against the active light
 *   bubble surface, and removes oppressive dark `#000` `text-shadow` halos
 *   (softening pastel colored glows into subtle light-mode halos).
 */
import {
  adaptForegroundForLightSurface,
  compositeRgb,
  hexToRgba,
  parseCssColor,
  relativeLuminanceRgb,
  rgbToHex,
  type RgbaColor,
} from "../../engine/colorContrast";

export interface LightModeAdaptOptions {
  /** Effective light chat bubble surface background CSS color (defaults to `#ffffff`). */
  surfaceBgHex?: string;
  /** Minimum WCAG 2.1 contrast ratio for adapted foreground colors (defaults to `4.5`). */
  minContrast?: number;
}

interface RgbTriple {
  r: number;
  g: number;
  b: number;
}

interface SurfaceFrame {
  tag: string;
  bgRgb: RgbTriple;
  bgHex: string;
  isDarkCard: boolean;
}

interface StyleDecl {
  prop: string;
  value: string;
  important: boolean;
}

interface ParsedTagAttr {
  name: string;
  attrStart: number;
  attrEnd: number;
  quote: '"' | "'" | "";
  value: string;
}

const WHITE_RGB: RgbTriple = { r: 255, g: 255, b: 255 };

const VOID_TAGS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

const DARK_SURFACE_LUMINANCE_THRESHOLD = 0.22;

/** Split a CSS list by top-level commas (ignoring commas inside `rgba(...)` / `linear-gradient(...)`). */
function splitTopLevelCommas(value: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    else if (ch === "," && depth === 0) {
      parts.push(value.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = value.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

/** Split an inline `style="..."` string into `[property, value]` pairs safely. */
function parseStyleDeclarations(styleText: string): StyleDecl[] {
  const result: StyleDecl[] = [];
  let depth = 0;
  let start = 0;
  const pushSlice = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    const colonIdx = trimmed.indexOf(":");
    if (colonIdx <= 0) return;
    const prop = trimmed.slice(0, colonIdx).trim().toLowerCase();
    let value = trimmed.slice(colonIdx + 1).trim();
    if (!prop || !value) return;
    let important = false;
    if (/!important\s*$/i.test(value)) {
      important = true;
      value = value.replace(/\s*!important\s*$/i, "").trim();
    }
    result.push({ prop, value, important });
  };

  for (let i = 0; i < styleText.length; i++) {
    const ch = styleText[i];
    if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    else if (ch === ";" && depth === 0) {
      pushSlice(styleText.slice(start, i));
      start = i + 1;
    }
  }
  pushSlice(styleText.slice(start));
  return result;
}

/**
 * Quote-aware sequential attribute scanner over an opening HTML tag token
 * (`<tag attr="val" ...>`). Matches exact attribute names outside quoted values
 * and returns exact slice offsets so edits never touch `data-*` or attribute
 * text and never interpret `$` replacement sequences.
 */
function scanTagAttributes(tagToken: string): ParsedTagAttr[] {
  const attrs: ParsedTagAttr[] = [];
  const len = tagToken.length;
  let i = 1; // skip '<'
  // Skip tag name
  while (i < len && !/[\s/>]/.test(tagToken[i])) i++;

  while (i < len) {
    while (i < len && /\s/.test(tagToken[i])) i++;
    if (i >= len || tagToken[i] === ">" || tagToken[i] === "/") break;

    const attrStart = i;
    while (i < len && !/[\s=/>]/.test(tagToken[i])) i++;
    const name = tagToken.slice(attrStart, i).toLowerCase();
    if (!name) {
      i++;
      continue;
    }

    while (i < len && /\s/.test(tagToken[i])) i++;
    if (tagToken[i] !== "=") {
      // Boolean attribute without value
      attrs.push({ name, attrStart, attrEnd: i, quote: "", value: "" });
      continue;
    }

    i++; // skip '='
    while (i < len && /\s/.test(tagToken[i])) i++;

    let quote: '"' | "'" | "" = "";
    let value = "";
    if (tagToken[i] === '"' || tagToken[i] === "'") {
      quote = tagToken[i] as '"' | "'";
      i++;
      const valStart = i;
      while (i < len && tagToken[i] !== quote) i++;
      value = tagToken.slice(valStart, i);
      if (i < len && tagToken[i] === quote) i++;
    } else {
      const valStart = i;
      while (i < len && !/[\s>]/.test(tagToken[i])) i++;
      value = tagToken.slice(valStart, i);
    }

    attrs.push({ name, attrStart, attrEnd: i, quote, value });
  }

  return attrs;
}

/**
 * Mask `url(...)`, `var(...)`, and `--custom-prop` identifiers with same-length
 * spaces so keyword/hex scanners never misread color names inside URLs or CSS
 * variable names (e.g., `var(--card-black)`, `var(--glow-gold)`, `url(/black.png)`).
 */
function maskNonColorCssIdentifiers(cssValue: string): string {
  const chars = cssValue.split("");

  const maskBalancedFunc = (funcName: string) => {
    const re = new RegExp(`\\b${funcName}\\(`, "gi");
    let match: RegExpExecArray | null;
    while ((match = re.exec(cssValue)) !== null) {
      let depth = 1;
      let idx = match.index + match[0].length;
      while (idx < cssValue.length && depth > 0) {
        if (cssValue[idx] === "(") depth++;
        else if (cssValue[idx] === ")") depth--;
        idx++;
      }
      for (let k = match.index; k < idx; k++) chars[k] = " ";
    }
  };

  maskBalancedFunc("url");
  maskBalancedFunc("var");

  // Also mask standalone custom-property identifiers (`--foo-black`).
  const customPropRe = /--[a-z0-9_-]+/gi;
  let propMatch: RegExpExecArray | null;
  while ((propMatch = customPropRe.exec(cssValue)) !== null) {
    for (
      let k = propMatch.index;
      k < propMatch.index + propMatch[0].length;
      k++
    ) {
      chars[k] = " ";
    }
  }

  return chars.join("");
}

/** Extract all parseable CSS color tokens from a `background` / `background-color` value. */
function extractBackgroundColors(bgValue: string): RgbaColor[] {
  const direct = parseCssColor(bgValue);
  if (direct) return [direct];

  const masked = maskNonColorCssIdentifiers(bgValue);
  const colors: RgbaColor[] = [];

  // Extract functional colors (`rgb(...)`, `rgba(...)`, `hsl(...)`, `hsla(...)`) first.
  const funcRe = /\b(?:rgba?|hsla?)\([^)]*\)/gi;
  let match: RegExpExecArray | null;
  while ((match = funcRe.exec(masked)) !== null) {
    const parsed = parseCssColor(match[0]);
    if (parsed) colors.push(parsed);
  }
  const stripped = masked.replace(funcRe, " ");

  // Extract `#hex` and standalone color keywords (including inside `linear-gradient(...)`).
  const tokenRe = /#[0-9a-f]{3,8}\b|\b[a-z]+\b/gi;
  while ((match = tokenRe.exec(stripped)) !== null) {
    const parsed = parseCssColor(match[0]);
    if (parsed) colors.push(parsed);
  }
  return colors;
}

/**
 * Evaluate the effective painted surface of an element's `background` /
 * `background-color` declarations composited over `parentBgRgb` in numeric RGB space.
 */
function resolveElementBackground(
  decls: StyleDecl[],
  parentBgRgb: RgbTriple,
): { bgRgb: RgbTriple; bgHex: string; isDark: boolean } | null {
  let bgValue: string | null = null;
  for (const d of decls) {
    if (d.prop === "background-color" || d.prop === "background") {
      bgValue = d.value;
    }
  }
  if (!bgValue) return null;

  const parsedColors = extractBackgroundColors(bgValue);
  if (parsedColors.length === 0) return null;

  // Composite every color stop over the parent backdrop and average RGB to represent
  // gradients cleanly (e.g., `linear-gradient(90deg, #313244, #1e1e2e)` stays dark,
  // while `linear-gradient(90deg, rgba(203,166,247,0.25), transparent)` stays light).
  let rSum = 0;
  let gSum = 0;
  let bSum = 0;
  let hasVisiblePaint = false;
  for (const c of parsedColors) {
    if (c.a > 0) hasVisiblePaint = true;
    const comp = compositeRgb(c, parentBgRgb);
    rSum += comp.r;
    gSum += comp.g;
    bSum += comp.b;
  }
  if (!hasVisiblePaint) return null;

  const count = parsedColors.length;
  const effectiveRgb: RgbTriple = {
    r: rSum / count,
    g: gSum / count,
    b: bSum / count,
  };
  return {
    bgRgb: effectiveRgb,
    bgHex: rgbToHex(effectiveRgb.r, effectiveRgb.g, effectiveRgb.b),
    isDark:
      relativeLuminanceRgb(effectiveRgb.r, effectiveRgb.g, effectiveRgb.b) <
      DARK_SURFACE_LUMINANCE_THRESHOLD,
  };
}

/**
 * Locate a concrete color token (with exact `[start, end]` offsets) inside a
 * single CSS `text-shadow` layer, ignoring `var(--...)` / `url(...)` substrings.
 */
function findShadowColorToken(
  shadowLayer: string,
): { start: number; end: number; parsed: RgbaColor } | null {
  const masked = maskNonColorCssIdentifiers(shadowLayer);

  const funcMatch = /\b(?:rgba?|hsla?)\([^)]*\)/i.exec(masked);
  if (funcMatch) {
    const parsed = parseCssColor(funcMatch[0]);
    if (parsed) {
      return {
        start: funcMatch.index,
        end: funcMatch.index + funcMatch[0].length,
        parsed,
      };
    }
  }

  const hexMatch = /#[0-9a-f]{3,8}\b/i.exec(masked);
  if (hexMatch) {
    const parsed = parseCssColor(hexMatch[0]);
    if (parsed) {
      return {
        start: hexMatch.index,
        end: hexMatch.index + hexMatch[0].length,
        parsed,
      };
    }
  }

  const wordRe = /\b[a-z]+\b/gi;
  let wordMatch: RegExpExecArray | null;
  while ((wordMatch = wordRe.exec(masked)) !== null) {
    const word = wordMatch[0].toLowerCase();
    if (word === "none" || word === "inherit") continue;
    const parsed = parseCssColor(word);
    if (parsed) {
      return {
        start: wordMatch.index,
        end: wordMatch.index + wordMatch[0].length,
        parsed,
      };
    }
  }
  return null;
}

/**
 * Adapt a `text-shadow` declaration for a light surface:
 * - Drops oppressive dark/black halos (`#000`, `rgba(0,0,0,...)` with dark luminance).
 * - Softens bright/colored glows (like Shout's `0 0 6px yellow`) into subtle,
 *   light-mode-calibrated translucent halos so text stays crisp.
 */
function adaptTextShadowForLightSurface(
  shadowValue: string,
  surfaceBgHex: string,
  minContrast: number,
): string | null {
  if (/^\s*(?:none|inherit|initial|unset)\s*$/i.test(shadowValue)) {
    return shadowValue;
  }
  const layers = splitTopLevelCommas(shadowValue);
  const kept: string[] = [];

  for (const layer of layers) {
    const found = findShadowColorToken(layer);
    if (!found) {
      // Shadow without concrete color (e.g., `currentColor` or `var(--glow-gold)`) — keep verbatim.
      kept.push(layer);
      continue;
    }
    const baseLum = relativeLuminanceRgb(
      found.parsed.r,
      found.parsed.g,
      found.parsed.b,
    );
    // Drop opaque/heavy dark halos (`#000`, dark gray/black shadows) that create muddy smears on light paper.
    if (baseLum < 0.16 && found.parsed.a >= 0.25) {
      continue;
    }
    // Soften colored/pastel glows strictly below the 0.25 dark-halo drop threshold
    // so adapted glows remain byte-identical across repeated adaptation passes.
    const baseHex = rgbToHex(found.parsed.r, found.parsed.g, found.parsed.b);
    const adaptedHex =
      adaptForegroundForLightSurface(baseHex, surfaceBgHex, minContrast) ??
      baseHex;
    const softAlpha = Math.round(Math.min(found.parsed.a, 0.24) * 100) / 100;
    const softColor = hexToRgba(adaptedHex, softAlpha);
    kept.push(
      layer.slice(0, found.start) + softColor + layer.slice(found.end),
    );
  }

  return kept.length > 0 ? kept.join(", ") : null;
}

/** Rewrite an inline `style` attribute's pre-parsed declarations for a light surface. */
function adaptStyleAttribute(
  styleText: string,
  decls: StyleDecl[],
  surfaceBgHex: string,
  minContrast: number,
): string {
  // Fast exit for layout-only tags (`display:flex;gap:8px;`) with neither color nor text-shadow.
  let hasTargetProp = false;
  for (const d of decls) {
    if (d.prop === "color" || d.prop === "text-shadow") {
      hasTargetProp = true;
      break;
    }
  }
  if (!hasTargetProp) return styleText;

  const out: string[] = [];
  let changed = false;

  for (const decl of decls) {
    const suffix = decl.important ? " !important" : "";
    if (decl.prop === "color") {
      const adapted = adaptForegroundForLightSurface(
        decl.value,
        surfaceBgHex,
        minContrast,
      );
      if (adapted) {
        out.push(`color:${adapted}${suffix}`);
        changed = true;
      } else {
        out.push(`${decl.prop}:${decl.value}${suffix}`);
      }
      continue;
    }
    if (decl.prop === "text-shadow") {
      const adaptedShadow = adaptTextShadowForLightSurface(
        decl.value,
        surfaceBgHex,
        minContrast,
      );
      if (adaptedShadow !== decl.value) {
        changed = true;
      }
      if (adaptedShadow !== null) {
        out.push(`text-shadow:${adaptedShadow}${suffix}`);
      }
      continue;
    }
    out.push(`${decl.prop}:${decl.value}${suffix}`);
  }

  return changed ? out.join(";") : styleText;
}

const HTML_TOKEN_RE =
  /<!--[\s\S]*?-->|<\/?[a-z][a-z0-9-]*(?:\s+(?:"[^"]*"|'[^']*'|[^>"'])*)?\s*\/?>/gi;

/**
 * Adapt sanitized Display-Only HTML for readability on a Light Theme Preset
 * surface while sparing self-painted dark HUD cards.
 */
export function adaptDisplayHtmlForLightMode(
  html: string,
  options: LightModeAdaptOptions = {},
): string {
  if (!html || !html.includes("<")) return html;

  const parsedSurface = parseCssColor(options.surfaceBgHex ?? "#ffffff");
  const rootBgRgb: RgbTriple = parsedSurface
    ? parsedSurface.a < 1
      ? compositeRgb(parsedSurface, WHITE_RGB)
      : { r: parsedSurface.r, g: parsedSurface.g, b: parsedSurface.b }
    : WHITE_RGB;
  const rootBgHex = rgbToHex(rootBgRgb.r, rootBgRgb.g, rootBgRgb.b);
  const minContrast = options.minContrast ?? 4.5;

  const surfaceStack: SurfaceFrame[] = [
    {
      tag: "__root__",
      bgRgb: rootBgRgb,
      bgHex: rootBgHex,
      isDarkCard: false,
    },
  ];

  return html.replace(HTML_TOKEN_RE, (token) => {
    if (token.startsWith("<!--")) return token;

    // Closing tag: unwind stack to the nearest matching open tag (never pop root).
    if (token.startsWith("</")) {
      const closeName = token.slice(2).replace(/[\s>].*$/, "").toLowerCase();
      for (let i = surfaceStack.length - 1; i >= 1; i--) {
        if (surfaceStack[i].tag === closeName) {
          surfaceStack.length = i;
          break;
        }
      }
      return token;
    }

    const nameMatch = /^<([a-z][a-z0-9-]*)/i.exec(token);
    if (!nameMatch) return token;
    const tagName = nameMatch[1].toLowerCase();
    const isSelfClosing = token.endsWith("/>") || VOID_TAGS.has(tagName);
    const parentFrame = surfaceStack[surfaceStack.length - 1];

    const attrs = scanTagAttributes(token);
    const styleAttr = attrs.find((a) => a.name === "style");
    const fontColorAttr =
      tagName === "font" ? attrs.find((a) => a.name === "color") : undefined;

    const styleDecls = styleAttr ? parseStyleDeclarations(styleAttr.value) : null;

    let currentBgRgb = parentFrame.bgRgb;
    let currentBgHex = parentFrame.bgHex;
    let currentIsDark = parentFrame.isDarkCard;

    if (styleDecls) {
      const paintedBg = resolveElementBackground(styleDecls, parentFrame.bgRgb);
      if (paintedBg) {
        currentBgRgb = paintedBg.bgRgb;
        currentBgHex = paintedBg.bgHex;
        currentIsDark = paintedBg.isDark;
      }
    }

    if (!isSelfClosing) {
      surfaceStack.push({
        tag: tagName,
        bgRgb: currentBgRgb,
        bgHex: currentBgHex,
        isDarkCard: currentIsDark,
      });
    }

    // Spare self-painted dark cards (e.g., Relationship Bars, Menu Master summary header).
    if (currentIsDark) {
      return token;
    }

    // Collect offset-based splices (applied right-to-left so indices never shift and `$` never expands).
    const edits: Array<{ start: number; end: number; replacement: string }> =
      [];

    if (styleAttr && styleDecls) {
      const adaptedStyle = adaptStyleAttribute(
        styleAttr.value,
        styleDecls,
        currentBgHex,
        minContrast,
      );
      if (adaptedStyle !== styleAttr.value) {
        const quote = styleAttr.quote || '"';
        edits.push({
          start: styleAttr.attrStart,
          end: styleAttr.attrEnd,
          replacement: `style=${quote}${adaptedStyle}${quote}`,
        });
      }
    }

    if (fontColorAttr && fontColorAttr.value) {
      const adapted = adaptForegroundForLightSurface(
        fontColorAttr.value,
        currentBgHex,
        minContrast,
      );
      if (adapted) {
        const quote = fontColorAttr.quote || '"';
        edits.push({
          start: fontColorAttr.attrStart,
          end: fontColorAttr.attrEnd,
          replacement: `color=${quote}${adapted}${quote}`,
        });
      }
    }

    if (edits.length === 0) return token;

    edits.sort((a, b) => b.start - a.start);
    let updated = token;
    for (const edit of edits) {
      updated =
        updated.slice(0, edit.start) +
        edit.replacement +
        updated.slice(edit.end);
    }
    return updated;
  });
}
