import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { compile } from "tailwindcss";
import { describe, expect, it } from "vitest";
import {
  ModelBadge,
  resolveModelInfo,
} from "../src/client/components/base/ModelIcon/ModelIcon";
import {
  Text,
  type TextElement,
  type TextVariant,
} from "../src/client/components/base/Text/Text";
import { cn } from "../src/client/utils/cn";
import {
  THEME_PRESETS,
  themeShapeTokens,
  themeTokens,
} from "../src/engine/theme";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const CLIENT_DIR = path.join(ROOT, "src", "client");

function walkFiles(dir: string, exts: Set<string>): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full, exts));
    } else if (entry.isFile() && exts.has(path.extname(entry.name))) {
      out.push(full);
    }
  }
  return out;
}

function toPosixRelative(baseDir: string, filePath: string): string {
  return path.relative(baseDir, filePath).split(path.sep).join("/");
}

function normalizeWs(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function stripCssComments(css: string): string {
  let out = "";
  let quote: string | null = null;

  for (let i = 0; i < css.length; i++) {
    const ch = css[i];
    if (quote) {
      out += ch;
      if (ch === "\\") {
        if (i + 1 < css.length) {
          out += css[++i];
        }
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      out += ch;
      continue;
    }

    if (ch === "/" && css[i + 1] === "*") {
      const closeIdx = css.indexOf("*/", i + 2);
      if (closeIdx === -1) {
        break;
      }
      out += " ";
      i = closeIdx + 1;
      continue;
    }

    out += ch;
  }

  return out;
}

interface TopLevelCssItem {
  kind: "statement" | "block";
  prelude: string;
  body: string;
}

function parseTopLevelCss(cssWithoutComments: string): {
  items: TopLevelCssItem[];
  dangling: string;
  unclosedDepth: number;
} {
  const items: TopLevelCssItem[] = [];
  let acc = "";
  let depth = 0;
  let blockPrelude = "";
  let blockStart = -1;
  let quote: string | null = null;

  for (let i = 0; i < cssWithoutComments.length; i++) {
    const ch = cssWithoutComments[i];
    if (quote) {
      if (depth === 0) acc += ch;
      if (ch === "\\") {
        if (i + 1 < cssWithoutComments.length) {
          const next = cssWithoutComments[++i];
          if (depth === 0) acc += next;
        }
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      if (depth === 0) acc += ch;
      continue;
    }

    if (depth === 0) {
      if (ch === ";") {
        const stmt = acc.trim();
        if (stmt.length > 0) {
          items.push({ kind: "statement", prelude: stmt, body: "" });
        }
        acc = "";
      } else if (ch === "{") {
        blockPrelude = acc.trim();
        acc = "";
        depth = 1;
        blockStart = i + 1;
      } else {
        acc += ch;
      }
    } else {
      if (ch === "{") {
        depth++;
      } else if (ch === "}") {
        depth--;
        if (depth === 0) {
          items.push({
            kind: "block",
            prelude: blockPrelude,
            body: cssWithoutComments.slice(blockStart, i),
          });
          blockPrelude = "";
          blockStart = -1;
        }
      }
    }
  }

  return {
    items,
    dangling: acc.trim(),
    unclosedDepth: depth,
  };
}

function extractCssCustomPropertyDeclarations(
  cssWithoutComments: string,
): Array<{ name: string; value: string }> {
  const declarations: Array<{ name: string; value: string }> = [];
  let quote: string | null = null;
  let parenDepth = 0;
  let bracketDepth = 0;

  for (let i = 0; i < cssWithoutComments.length; i++) {
    const ch = cssWithoutComments[i];
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === "(") {
      parenDepth++;
      continue;
    }
    if (ch === ")") {
      if (parenDepth > 0) parenDepth--;
      continue;
    }
    if (ch === "[") {
      bracketDepth++;
      continue;
    }
    if (ch === "]") {
      if (bracketDepth > 0) bracketDepth--;
      continue;
    }

    if (
      parenDepth === 0 &&
      bracketDepth === 0 &&
      ch === "-" &&
      cssWithoutComments[i + 1] === "-"
    ) {
      const prev = i > 0 ? cssWithoutComments[i - 1] : "{";
      if (prev && !/[\s{;]/.test(prev)) {
        continue;
      }
      const rest = cssWithoutComments.slice(i);
      const match = /^(--[a-zA-Z0-9_-]+)\s*:/.exec(rest);
      if (!match) continue;

      const name = match[1];
      let j = i + match[0].length;
      let valQuote: string | null = null;
      let valParen = 0;
      let valBracket = 0;
      const valStart = j;

      for (; j < cssWithoutComments.length; j++) {
        const vc = cssWithoutComments[j];
        if (valQuote) {
          if (vc === "\\") j++;
          else if (vc === valQuote) valQuote = null;
          continue;
        }
        if (vc === '"' || vc === "'") {
          valQuote = vc;
          continue;
        }
        if (vc === "(") valParen++;
        else if (vc === ")" && valParen > 0) valParen--;
        else if (vc === "[") valBracket++;
        else if (vc === "]" && valBracket > 0) valBracket--;
        else if (
          valParen === 0 &&
          valBracket === 0 &&
          (vc === ";" || vc === "}")
        ) {
          break;
        }
      }

      const value = normalizeWs(cssWithoutComments.slice(valStart, j));
      declarations.push({ name, value });
      i = vcOffset(j, cssWithoutComments[j]);
    }
  }

  return declarations;
}

function vcOffset(index: number, ch: string | undefined): number {
  return ch === "}" ? index - 1 : index;
}

function extractCssVarUsages(
  cssWithoutComments: string,
): Array<{ name: string; hasFallback: boolean }> {
  const usages: Array<{ name: string; hasFallback: boolean }> = [];
  let quote: string | null = null;

  for (let i = 0; i < cssWithoutComments.length; i++) {
    const ch = cssWithoutComments[i];
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }

    if (
      (ch === "v" || ch === "V") &&
      cssWithoutComments.slice(i, i + 4).toLowerCase() === "var(" &&
      (i === 0 || !/[a-zA-Z0-9_-]/.test(cssWithoutComments[i - 1]))
    ) {
      const openIdx = i + 3;
      let depth = 1;
      let firstComma = -1;
      let innerQuote: string | null = null;
      let j = openIdx + 1;

      for (; j < cssWithoutComments.length && depth > 0; j++) {
        const ic = cssWithoutComments[j];
        if (innerQuote) {
          if (ic === "\\") j++;
          else if (ic === innerQuote) innerQuote = null;
          continue;
        }
        if (ic === '"' || ic === "'") {
          innerQuote = ic;
          continue;
        }
        if (ic === "(") {
          depth++;
        } else if (ic === ")") {
          depth--;
          if (depth === 0) break;
        } else if (ic === "," && depth === 1 && firstComma === -1) {
          firstComma = j;
        }
      }

      if (depth === 0) {
        const end = firstComma !== -1 ? firstComma : j;
        const rawName = cssWithoutComments.slice(openIdx + 1, end).trim();
        if (/^--[a-zA-Z0-9_-]+$/.test(rawName)) {
          usages.push({ name: rawName, hasFallback: firstComma !== -1 });
        }
      }

      i = openIdx;
    }
  }

  return usages;
}

function extractTsxStringChunks(source: string): string[] {
  const chunks: string[] = [];

  function scanRange(
    start: number,
    end: number,
    stopAtCloseBrace: boolean,
  ): number {
    let braceDepth = 0;
    let prevNonWs = "";
    let prevWord = "";

    for (let i = start; i < end; i++) {
      const ch = source[i];
      const next = source[i + 1];

      if (ch === "/" && next === "/") {
        const nl = source.indexOf("\n", i + 2);
        i = nl === -1 ? end : nl;
        prevNonWs = "";
        prevWord = "";
        continue;
      }
      if (ch === "/" && next === "*") {
        const close = source.indexOf("*/", i + 2);
        i = close === -1 ? end : close + 1;
        continue;
      }

      if (
        ch === "/" &&
        next !== ">" &&
        (prevNonWs === "" ||
          "=(,[{:;!&|?~+-*%^<".includes(prevNonWs) ||
          new Set([
            "return",
            "case",
            "throw",
            "delete",
            "void",
            "typeof",
            "in",
            "instanceof",
            "await",
            "yield",
            "new",
            "else",
            "do",
          ]).has(prevWord))
      ) {
        let inClass = false;
        let closed = false;
        let j = i + 1;
        for (; j < end; j++) {
          const rc = source[j];
          if (rc === "\n" || rc === "\r") break;
          if (rc === "\\") {
            j++;
            continue;
          }
          if (rc === "[") inClass = true;
          else if (rc === "]") inClass = false;
          else if (rc === "/" && !inClass) {
            closed = true;
            break;
          }
        }
        if (closed) {
          i = j;
          prevNonWs = "/";
          prevWord = "";
          continue;
        }
      }

      if (ch === "'" && i > 0 && /[a-zA-Z0-9_]/.test(source[i - 1])) {
        continue;
      }

      if (ch === '"' || ch === "'") {
        const quote = ch;
        let val = "";
        let closed = false;
        i++;
        for (; i < end; i++) {
          const sc = source[i];
          if ((sc === "\n" || sc === "\r") && (quote === "'" || prevNonWs !== "=")) {
            break;
          }
          if (sc === "\\") {
            const escaped = source[i + 1];
            if (escaped === "\\") {
              val += "\\";
              i++;
            } else if (escaped === quote) {
              val += quote;
              i++;
            } else if (escaped === "n" || escaped === "r" || escaped === "t") {
              val += " ";
              i++;
            } else if (escaped !== undefined) {
              val += `\\${escaped}`;
              i++;
            }
          } else if (sc === quote) {
            closed = true;
            break;
          } else {
            val += sc;
          }
        }
        if (closed && val.length > 0) chunks.push(val);
        prevNonWs = quote;
        prevWord = "";
        continue;
      }

      if (ch === "`") {
        let val = "";
        i++;
        for (; i < end; i++) {
          const tc = source[i];
          if (tc === "\\") {
            const escaped = source[i + 1];
            if (escaped === "\\") {
              val += "\\";
              i++;
            } else if (escaped === "`") {
              val += "`";
              i++;
            } else if (escaped === "n" || escaped === "r" || escaped === "t") {
              val += " ";
              i++;
            } else if (escaped !== undefined) {
              val += `\\${escaped}`;
              i++;
            }
          } else if (tc === "$" && source[i + 1] === "{") {
            if (val.trim().length > 0) chunks.push(val);
            val = "";
            i = scanRange(i + 2, end, true);
          } else if (tc === "`") {
            break;
          } else {
            val += tc;
          }
        }
        if (val.trim().length > 0) chunks.push(val);
        prevNonWs = "`";
        prevWord = "";
        continue;
      }

      if (stopAtCloseBrace) {
        if (ch === "{") {
          braceDepth++;
        } else if (ch === "}") {
          if (braceDepth === 0) return i;
          braceDepth--;
        }
      }

      if (!/\s/.test(ch)) {
        prevNonWs = ch;
        if (/[a-zA-Z0-9_$]/.test(ch)) {
          let wordEnd = i + 1;
          while (wordEnd < end && /[a-zA-Z0-9_$]/.test(source[wordEnd])) {
            wordEnd++;
          }
          prevWord = source.slice(i, wordEnd);
          prevNonWs = source[wordEnd - 1];
          i = wordEnd - 1;
        } else {
          prevWord = "";
        }
      }
    }

    return end;
  }

  scanRange(0, source.length, false);
  return chunks;
}

function collectCssRuleSelectors(cssBody: string): string[] {
  const selectors: string[] = [];
  const parsed = parseTopLevelCss(cssBody);
  for (const item of parsed.items) {
    if (item.kind !== "block") continue;
    if (item.prelude.startsWith("@")) {
      selectors.push(...collectCssRuleSelectors(item.body));
    } else {
      selectors.push(item.prelude);
      if (item.body.includes("{")) {
        selectors.push(...collectCssRuleSelectors(item.body));
      }
    }
  }
  return selectors;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function createMulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("Phase 6D CSS bridge and design tokens", () => {
  it("cssArchitectureAndThemeBridge_EnforcesImportOrderLayersVarsAndOpacity", () => {
    const mainTsxPath = path.join(CLIENT_DIR, "main.tsx");
    const mainTsx = fs.readFileSync(mainTsxPath, "utf8");
    const stylesImportMatch = /import\s+["']\.\/styles\.css["']/.exec(mainTsx);
    const appImportMatch = /import\s+App\s+from\s+["']\.\/App["']/.exec(
      mainTsx,
    );
    expect(stylesImportMatch).not.toBeNull();
    expect(appImportMatch).not.toBeNull();
    expect(stylesImportMatch!.index).toBeLessThan(appImportMatch!.index);

    const cssFiles = walkFiles(CLIENT_DIR, new Set([".css"]));
    const relativeCssFiles = cssFiles.map((file) =>
      toPosixRelative(CLIENT_DIR, file),
    );
    expect(relativeCssFiles).toContain("styles.css");
    expect(relativeCssFiles).toContain("styles/variables.css");

    for (const rel of relativeCssFiles) {
      const allowed =
        rel === "styles.css" ||
        rel === "styles/variables.css" ||
        rel.startsWith("components/base/") ||
        rel.startsWith("components/common/");
      expect(
        allowed,
        `Unexpected CSS file outside allowed architecture locations: src/client/${rel}`,
      ).toBe(true);
    }

    const stylesPath = path.join(CLIENT_DIR, "styles.css");
    const stylesRaw = fs.readFileSync(stylesPath, "utf8");
    const stylesParsed = parseTopLevelCss(stripCssComments(stylesRaw));
    expect(stylesParsed.unclosedDepth).toBe(0);
    expect(stylesParsed.dangling).toBe("");

    expect(stylesParsed.items.length).toBeGreaterThanOrEqual(3);
    expect(stylesParsed.items[0].kind).toBe("statement");
    expect(normalizeWs(stylesParsed.items[0].prelude)).toBe(
      '@import "tailwindcss"',
    );
    expect(stylesParsed.items[1].kind).toBe("statement");
    expect(normalizeWs(stylesParsed.items[1].prelude)).toBe(
      '@import "./styles/variables.css"',
    );
    for (const item of stylesParsed.items.slice(2)) {
      expect(
        item.prelude.startsWith("@import"),
        `Non-contiguous @import found in styles.css: ${item.prelude}`,
      ).toBe(false);
    }

    const themeBlocks = stylesParsed.items.filter(
      (item) =>
        item.kind === "block" && normalizeWs(item.prelude).startsWith("@theme"),
    );
    expect(themeBlocks.length).toBe(1);
    expect(normalizeWs(themeBlocks[0].prelude)).toBe("@theme inline");

    const themeDeclarations = extractCssCustomPropertyDeclarations(
      themeBlocks[0].body,
    );
    for (const decl of themeDeclarations) {
      const selfRefPattern = new RegExp(
        `var\\(\\s*${escapeRegex(decl.name)}(?:\\s*,|\\s*\\))`,
      );
      expect(
        selfRefPattern.test(decl.value),
        `Self-referential variable cycle in @theme inline: ${decl.name}: ${decl.value}`,
      ).toBe(false);
    }

    const variablesPath = path.join(CLIENT_DIR, "styles", "variables.css");
    const variablesRaw = fs.readFileSync(variablesPath, "utf8");
    const variablesParsed = parseTopLevelCss(stripCssComments(variablesRaw));
    expect(variablesParsed.unclosedDepth).toBe(0);
    expect(variablesParsed.dangling).toBe("");
    expect(
      variablesParsed.items.filter((item) => item.kind === "statement"),
    ).toHaveLength(0);
    expect(variablesParsed.items.length).toBeGreaterThan(0);
    for (const item of variablesParsed.items) {
      const prelude = normalizeWs(item.prelude);
      expect(
        prelude === "@layer base" || prelude.startsWith("@keyframes "),
        `variables.css rule outside @layer base: ${prelude}`,
      ).toBe(true);
    }
    expect(
      variablesParsed.items.some(
        (item) => normalizeWs(item.prelude) === "@layer base",
      ),
    ).toBe(true);

    for (const cssFile of cssFiles) {
      const rel = toPosixRelative(CLIENT_DIR, cssFile);
      if (rel === "styles.css" || rel === "styles/variables.css") continue;
      const raw = fs.readFileSync(cssFile, "utf8");
      const parsed = parseTopLevelCss(stripCssComments(raw));
      expect(parsed.unclosedDepth, `Unclosed brace in ${rel}`).toBe(0);
      expect(parsed.dangling, `Dangling CSS in ${rel}`).toBe("");
      expect(
        parsed.items.filter((item) => item.kind === "statement"),
        `Top-level statement outside @layer components in ${rel}`,
      ).toHaveLength(0);
      for (const item of parsed.items) {
        const prelude = normalizeWs(item.prelude);
        expect(
          prelude === "@layer components" || prelude.startsWith("@keyframes "),
          `Rule outside @layer components in ${rel}: ${prelude}`,
        ).toBe(true);
      }
    }

    const definedVars = new Set<string>();
    const rgbaBackedVars = new Set<string>();

    for (const decl of extractCssCustomPropertyDeclarations(
      stripCssComments(variablesRaw),
    )) {
      definedVars.add(decl.name);
      if (/rgba\(/i.test(decl.value)) {
        rgbaBackedVars.add(decl.name);
      }
    }

    for (const decl of extractCssCustomPropertyDeclarations(
      stripCssComments(stylesRaw),
    )) {
      definedVars.add(decl.name);
    }

    for (const mode of ["dark", "light"] as const) {
      for (const key of Object.keys(themeTokens({}, mode))) {
        definedVars.add(key);
      }
    }
    for (const preset of THEME_PRESETS) {
      for (const [key, value] of Object.entries(preset.colors)) {
        definedVars.add(key);
        if (/rgba\(/i.test(value)) {
          rgbaBackedVars.add(key);
        }
      }
      const mode = preset.mode === "light" ? "light" : "dark";
      for (const key of Object.keys(
        themeTokens({ themePreset: preset.id }, mode),
      )) {
        definedVars.add(key);
      }
    }
    for (const key of Object.keys(themeShapeTokens({}))) {
      definedVars.add(key);
    }

    for (const cssFile of cssFiles) {
      const stripped = stripCssComments(fs.readFileSync(cssFile, "utf8"));
      for (const decl of extractCssCustomPropertyDeclarations(stripped)) {
        definedVars.add(decl.name);
      }
    }

    const tsFiles = walkFiles(CLIENT_DIR, new Set([".ts", ".tsx"]));
    const inlineVarPropRegex =
      /["'](--[a-zA-Z0-9_-]+)["']\s*(?:\]|\s+as\s+[^:\]]+\s*\]?)?\s*:/g;
    const setPropRegex = /\.setProperty\(\s*["'](--[a-zA-Z0-9_-]+)["']/g;

    for (const tsFile of tsFiles) {
      const content = fs.readFileSync(tsFile, "utf8");
      for (const m of content.matchAll(inlineVarPropRegex)) {
        definedVars.add(m[1]);
      }
      for (const m of content.matchAll(setPropRegex)) {
        definedVars.add(m[1]);
      }
    }

    for (const cssFile of cssFiles) {
      const rel = toPosixRelative(CLIENT_DIR, cssFile);
      const stripped = stripCssComments(fs.readFileSync(cssFile, "utf8"));
      const usages = extractCssVarUsages(stripped);
      for (const usage of usages) {
        if (usage.hasFallback || usage.name.startsWith("--radix-")) continue;
        expect(
          definedVars.has(usage.name),
          `Undefined CSS variable var(${usage.name}) without fallback in src/client/${rel}`,
        ).toBe(true);
      }
    }

    const rgbaSemanticTokens: string[] = [];
    for (const decl of themeDeclarations) {
      if (!decl.name.startsWith("--color-")) continue;
      const varMatch = /^var\(\s*(--[a-zA-Z0-9_-]+)\s*\)$/.exec(decl.value);
      if (varMatch && rgbaBackedVars.has(varMatch[1])) {
        rgbaSemanticTokens.push(decl.name.slice("--color-".length));
      }
    }
    expect(rgbaSemanticTokens.length).toBeGreaterThan(0);

    const utilityPrefixGroup =
      "(?:bg|text|border(?:-[trblxyse])?|ring|outline|fill|stroke|divide(?:-[xy])?|from|via|to|decoration|caret|accent|placeholder|shadow)";
    const tokenPattern = rgbaSemanticTokens.map(escapeRegex).join("|");
    const opacityModifierRegex = new RegExp(
      `(?:^|[\\s"'\`:])${utilityPrefixGroup}-(?:${tokenPattern})\\/(?:\\d+(?:\\.\\d+)?|\\[[^\\]]+\\])!?(?=$|[\\s"'\`])`,
      "g",
    );

    for (const tsFile of tsFiles) {
      const rel = toPosixRelative(CLIENT_DIR, tsFile);
      const source = fs.readFileSync(tsFile, "utf8");
      for (const chunk of extractTsxStringChunks(source)) {
        const matches = chunk.match(opacityModifierRegex);
        expect(
          matches,
          `Disallowed /opacity modifier on rgba-backed semantic token in src/client/${rel}: ${matches?.join(", ")}`,
        ).toBeNull();
      }
    }
  });

  it("tailwindV4Compile_VerifiesCascadeOrderThemeLivenessAndArbitrarySelectors", async () => {
    const stylesPath = path.join(CLIENT_DIR, "styles.css");
    const stylesCss = fs.readFileSync(stylesPath, "utf8");

    const compiler = await compile(stylesCss, {
      base: CLIENT_DIR,
      from: stylesPath,
      loadStylesheet: async (id, base) => {
        let resolved: string;
        if (id === "tailwindcss") {
          resolved = path.join(
            ROOT,
            "node_modules",
            "tailwindcss",
            "index.css",
          );
        } else if (id.startsWith("tailwindcss/")) {
          const sub = id.slice("tailwindcss/".length);
          const direct = path.join(ROOT, "node_modules", "tailwindcss", sub);
          resolved = fs.existsSync(direct) ? direct : `${direct}.css`;
        } else if (id.startsWith(".") || path.isAbsolute(id)) {
          resolved = path.resolve(base, id);
        } else {
          resolved = path.join(ROOT, "node_modules", id);
        }
        return {
          path: resolved,
          base: path.dirname(resolved),
          content: fs.readFileSync(resolved, "utf8"),
        };
      },
    });

    const bridgedTokens = [
      "bg-canvas",
      "text-primary",
      "rounded-surface",
      "shadow-surface",
      "text-2xs",
      "font-heading",
    ];
    let compiledCss = compiler.build(bridgedTokens);

    const layerOrderIdx = compiledCss.indexOf(
      "@layer theme, base, components, utilities;",
    );
    const layerBaseMatch = /@layer\s+base\s*\{/.exec(compiledCss);
    const layerUtilitiesMatch = /@layer\s+utilities\s*\{/.exec(compiledCss);

    expect(layerOrderIdx).toBeGreaterThanOrEqual(0);
    expect(layerBaseMatch).not.toBeNull();
    expect(layerUtilitiesMatch).not.toBeNull();
    expect(layerBaseMatch!.index).toBeGreaterThan(layerOrderIdx);
    expect(layerUtilitiesMatch!.index).toBeGreaterThan(layerBaseMatch!.index);

    const parsedCss = parseTopLevelCss(stripCssComments(compiledCss));
    const utilitiesLayer = parsedCss.items.find(
      (item) =>
        item.kind === "block" && normalizeWs(item.prelude) === "@layer utilities",
    );
    expect(utilitiesLayer).toBeDefined();

    const utilityRules = parseTopLevelCss(utilitiesLayer!.body).items.filter(
      (item) => item.kind === "block",
    );
    const ruleBySelector = new Map(
      utilityRules.map((rule) => [normalizeWs(rule.prelude), rule.body]),
    );

    expect(ruleBySelector.get(".bg-canvas")).toContain("var(--bg-app)");
    expect(ruleBySelector.get(".text-primary")).toContain("var(--text-primary)");
    expect(ruleBySelector.get(".rounded-surface")).toContain(
      "var(--radius-md)",
    );
    expect(ruleBySelector.get(".shadow-surface")).toContain(
      "var(--shadow-card)",
    );
    expect(ruleBySelector.get(".font-heading")).toContain(
      "var(--font-display)",
    );
    expect(ruleBySelector.get(".text-2xs")).toContain("0.6875rem");
    expect(ruleBySelector.get(".text-2xs")).toContain(
      "var(--tw-leading, 1.35)",
    );

    const tsFiles = walkFiles(CLIENT_DIR, new Set([".ts", ".tsx"]));
    const arbitraryTokenSet = new Set<string>();
    const arbitrarySelectorPattern =
      /(?:^|:)(?:\[&[^\]\s]*(?:\[[^\]]*\][^\]\s]*)*\]:\S+|(?:[a-z-]+-)*has-\[[^\]\s]*(?:\[[^\]]*\][^\]\s]*)*\]:\S+)/;

    for (const tsFile of tsFiles) {
      const source = fs.readFileSync(tsFile, "utf8");
      for (const chunk of extractTsxStringChunks(source)) {
        for (const token of chunk.split(/\s+/)) {
          if (token && arbitrarySelectorPattern.test(token)) {
            arbitraryTokenSet.add(token);
          }
        }
      }
    }

    const arbitraryTokens = Array.from(arbitraryTokenSet);
    expect(arbitraryTokens.length).toBeGreaterThan(0);

    const getUtilitySelectors = (css: string): string[] => {
      const parsed = parseTopLevelCss(stripCssComments(css));
      const layer = parsed.items.find(
        (item) =>
          item.kind === "block" &&
          normalizeWs(item.prelude) === "@layer utilities",
      );
      return layer ? collectCssRuleSelectors(layer.body) : [];
    };

    const seenSelectors = new Set<string>(getUtilitySelectors(compiledCss));

    for (const token of arbitraryTokens) {
      const nextCss = compiler.build([token]);
      expect(
        nextCss === compiledCss,
        `Arbitrary selector token failed to compile to valid Tailwind CSS: ${token}`,
      ).toBe(false);

      const nextSelectors = getUtilitySelectors(nextCss);
      for (const selector of nextSelectors) {
        if (!seenSelectors.has(selector)) {
          seenSelectors.add(selector);
          const singleLineSelector = selector.replace(/\s*\n\s*/g, " ").trim();
          expect(
            singleLineSelector.includes("  "),
            `Double-space corruption detected in compiled selector for token "${token}": ${singleLineSelector}`,
          ).toBe(false);
        }
      }

      compiledCss = nextCss;
    }
  });

  it("cn_CustomScalesSyncDegenerateInputsAndLruCacheFuzz", () => {
    const stylesRaw = fs.readFileSync(
      path.join(CLIENT_DIR, "styles.css"),
      "utf8",
    );
    const stylesParsed = parseTopLevelCss(stripCssComments(stylesRaw));
    const themeBlock = stylesParsed.items.find(
      (item) =>
        item.kind === "block" && normalizeWs(item.prelude) === "@theme inline",
    );
    expect(themeBlock).toBeDefined();

    const decls = extractCssCustomPropertyDeclarations(themeBlock!.body);
    const fontNames = decls
      .filter((d) => d.name.startsWith("--font-") && !/--.*--/.test(d.name))
      .map((d) => d.name.slice("--font-".length));
    const textNames = decls
      .filter((d) => d.name.startsWith("--text-") && !/--.*--/.test(d.name))
      .map((d) => d.name.slice("--text-".length));
    const shadowNames = decls
      .filter((d) => d.name.startsWith("--shadow-") && !/--.*--/.test(d.name))
      .map((d) => d.name.slice("--shadow-".length));
    const radiusNames = decls
      .filter((d) => d.name.startsWith("--radius-") && !/--.*--/.test(d.name))
      .map((d) => d.name.slice("--radius-".length));

    expect(fontNames.length).toBeGreaterThan(0);
    expect(textNames.length).toBeGreaterThan(0);
    expect(shadowNames.length).toBeGreaterThan(0);
    expect(radiusNames.length).toBeGreaterThan(0);

    for (const fontName of fontNames) {
      expect(cn("font-sans", `font-${fontName}`)).toBe(`font-${fontName}`);
      expect(cn(`font-${fontName}`, "font-mono")).toBe("font-mono");
      expect(cn("font-semibold", "text-primary", `font-${fontName}`)).toBe(
        `font-semibold text-primary font-${fontName}`,
      );
    }

    for (const textName of textNames) {
      expect(cn("text-sm", `text-${textName}`)).toBe(`text-${textName}`);
      expect(cn(`text-${textName}`, "text-lg")).toBe("text-lg");
      expect(cn("text-primary", `text-${textName}`)).toBe(
        `text-primary text-${textName}`,
      );
      expect(cn(`text-${textName}`, "text-muted")).toBe(
        `text-${textName} text-muted`,
      );
    }

    for (const shadowName of shadowNames) {
      expect(cn("shadow-sm", `shadow-${shadowName}`)).toBe(
        `shadow-${shadowName}`,
      );
      expect(cn(`shadow-${shadowName}`, "shadow-md")).toBe("shadow-md");
      expect(cn("shadow-black/20", `shadow-${shadowName}`)).toBe(
        `shadow-black/20 shadow-${shadowName}`,
      );
      expect(cn("bg-panel", "text-primary", `shadow-${shadowName}`)).toBe(
        `bg-panel text-primary shadow-${shadowName}`,
      );
    }

    for (const radiusName of radiusNames) {
      expect(cn("rounded-md", `rounded-${radiusName}`)).toBe(
        `rounded-${radiusName}`,
      );
      expect(cn(`rounded-${radiusName}`, "rounded-none")).toBe("rounded-none");
      expect(
        cn("bg-panel", "border-border-main", `rounded-${radiusName}`),
      ).toBe(`bg-panel border-border-main rounded-${radiusName}`);
    }

    expect(cn()).toBe("");
    expect(cn(undefined, null, false, "", "   ")).toBe("");
    expect(
      cn(
        ["bg-canvas", [null, false, "text-primary"]],
        undefined,
        ["bg-panel", ["rounded-surface"]],
      ),
    ).toBe("text-primary bg-panel rounded-surface");
    expect(
      cn(
        {
          "bg-canvas": true,
          "text-danger": false,
          "text-2xs": 1,
          "shadow-surface": 0,
        },
        { "bg-panel": true },
      ),
    ).toBe("text-2xs bg-panel");

    expect(cn("text-sm", "text-2xs!")).toBe("text-sm text-2xs!");
    expect(cn("text-sm!", "text-2xs!")).toBe("text-2xs!");
    expect(cn("!text-sm", "!text-2xs")).toBe("!text-2xs");
    expect(cn("text-primary!", "text-2xs!")).toBe("text-primary! text-2xs!");
    expect(cn("shadow-sm!", "shadow-surface!")).toBe("shadow-surface!");
    expect(cn("rounded-md!", "rounded-surface!")).toBe("rounded-surface!");

    const pools = [
      ["text-primary", "text-secondary", "text-muted", "text-danger"],
      ["text-2xs", "text-xs", "text-sm", "text-[0.9rem]"],
      ["font-heading", "font-sans", "font-mono"],
      ["font-normal", "font-medium", "font-semibold", "font-bold"],
      [
        "shadow-surface",
        "shadow-popover",
        "shadow-popover-hover",
        "shadow-segmented",
        "shadow-sm",
      ],
      ["shadow-black/20", "shadow-accent/30", "shadow-danger/25"],
      [
        "rounded-chip",
        "rounded-control",
        "rounded-surface",
        "rounded-card",
        "rounded-pill",
        "rounded-avatar",
      ],
      ["bg-canvas", "bg-panel", "bg-elevated", "bg-hover"],
    ];

    const rng = createMulberry32(42);
    const fuzzInputs: string[][] = [];
    const firstPassOutputs: string[] = [];

    for (let i = 0; i < 600; i++) {
      const tokens: string[] = [];
      const expectedWinners: string[] = [];

      for (const pool of pools) {
        const first = pool[Math.floor(rng() * pool.length)];
        const second = pool[Math.floor(rng() * pool.length)];
        tokens.push(first);
        expectedWinners.push(second);
      }
      for (const winner of expectedWinners) {
        tokens.push(winner);
      }

      const uniquePadding = `px-[${i}px]`;
      tokens.push("px-2", uniquePadding);

      const out = cn(tokens);
      const outParts = out.split(" ");

      expect(outParts).toHaveLength(pools.length + 1);
      for (const winner of expectedWinners) {
        expect(outParts).toContain(winner);
      }
      expect(outParts).toContain(uniquePadding);
      expect(outParts).not.toContain("px-2");
      expect(cn(out)).toBe(out);

      fuzzInputs.push(tokens);
      firstPassOutputs.push(out);
    }

    for (let i = 0; i < fuzzInputs.length; i++) {
      expect(cn(fuzzInputs[i])).toBe(firstPassOutputs[i]);
    }
  });

  it("Text_PolymorphicVariantsAndConflictResolution", () => {
    const defaultTagCases: Array<[TextVariant | undefined, TextElement]> = [
      ["body", "p"],
      ["subtitle", "p"],
      ["title", "h3"],
      ["heading", "h2"],
      ["display", "h1"],
      ["caption", "span"],
      ["label", "span"],
      ["overline", "span"],
      [undefined, "span"],
    ];

    for (const [variant, expectedTag] of defaultTagCases) {
      const markup = renderToStaticMarkup(
        React.createElement(Text, { variant }, "Sample"),
      );
      expect(markup.startsWith(`<${expectedTag} `)).toBe(true);
      expect(markup.endsWith(`</${expectedTag}>`)).toBe(true);
    }

    const labelMarkup = renderToStaticMarkup(
      React.createElement(Text, { as: "label", htmlFor: "x" }, "Input Label"),
    );
    expect(labelMarkup.startsWith("<label ")).toBe(true);
    expect(labelMarkup).toContain('for="x"');
    expect(labelMarkup.endsWith("</label>")).toBe(true);

    const extractClasses = (markup: string): string[] => {
      const classMatch = /\bclass="([^"]*)"/.exec(markup);
      expect(classMatch).not.toBeNull();
      return classMatch![1].split(/\s+/).filter(Boolean);
    };

    const monoTitleClasses = extractClasses(
      renderToStaticMarkup(
        React.createElement(Text, { variant: "title", mono: true }, "Code"),
      ),
    );
    expect(monoTitleClasses).toContain("font-mono");
    expect(monoTitleClasses).not.toContain("font-heading");

    const sizedTitleClasses = extractClasses(
      renderToStaticMarkup(
        React.createElement(Text, { variant: "title", size: "2xs" }, "Tiny"),
      ),
    );
    expect(sizedTitleClasses).toContain("text-2xs");
    expect(sizedTitleClasses).not.toContain("text-[1.05rem]");
    expect(sizedTitleClasses).toContain("text-primary");

    const clampedRelaxedClasses = extractClasses(
      renderToStaticMarkup(
        React.createElement(
          Text,
          { lineClamp: 2, leading: "relaxed" },
          "Clamped text",
        ),
      ),
    );
    expect(clampedRelaxedClasses).toContain("line-clamp-2");
    expect(clampedRelaxedClasses).toContain("leading-[1.65]");
    expect(clampedRelaxedClasses).not.toContain("leading-[1.35]");

    const reservedWithClampClasses = extractClasses(
      renderToStaticMarkup(
        React.createElement(
          Text,
          { lineClamp: 2, reserveLines: true },
          "Reserved",
        ),
      ),
    );
    expect(reservedWithClampClasses).toContain("min-h-[calc(2*1.35em)]");

    const reserveWithoutClampMarkup = renderToStaticMarkup(
      React.createElement(Text, { reserveLines: true }, "No clamp"),
    );
    expect(reserveWithoutClampMarkup).not.toContain("min-h-[");
    expect(reserveWithoutClampMarkup).not.toContain("line-clamp-");
  });

  it("resolveModelInfoAndModelBadge_ValidEmptyAndNullContracts", () => {
    expect(
      renderToStaticMarkup(React.createElement(ModelBadge, { model: "" })),
    ).toBe("");
    expect(
      renderToStaticMarkup(React.createElement(ModelBadge, { model: null })),
    ).toBe("");

    const validBadge = renderToStaticMarkup(
      React.createElement(ModelBadge, { model: "openai/gpt-4o" }),
    );
    expect(validBadge).toContain('data-model-family="openai"');
    expect(validBadge).toContain("gpt-4o");

    expect(resolveModelInfo("   ")).toEqual({
      family: "generic",
      displayName: "AI Model",
      rawModel: "",
    });
    expect(resolveModelInfo("anthropic/claude-3.5-sonnet")).toEqual({
      family: "anthropic",
      displayName: "claude-3.5-sonnet",
      rawModel: "anthropic/claude-3.5-sonnet",
    });
  });

  it("ModelBadge_WhitespaceOnlyModelRendersNull_BugProbe", () => {
    expect(
      renderToStaticMarkup(React.createElement(ModelBadge, { model: "   " })),
    ).toBe("");
  });

  it("resolveModelInfo_TrailingSlashReturnsNonEmptyDisplayName_BugProbe", () => {
    const trailingSlash = resolveModelInfo("openai/");
    expect(trailingSlash.displayName.trim().length).toBeGreaterThan(0);

    const bareSlash = resolveModelInfo("/");
    expect(bareSlash.displayName.trim().length).toBeGreaterThan(0);
    expect(bareSlash.family).toBe("generic");
  });

  it("resolveModelInfo_ProviderPrefixPreservesOllamaAndOpenRouterFamily_BugProbe", () => {
    const ollama = resolveModelInfo("ollama/custom-model");
    expect(ollama.family).toBe("ollama");
    expect(ollama.displayName).toBe("custom-model");

    const openrouter = resolveModelInfo("openrouter/auto");
    expect(openrouter.family).toBe("openrouter");
    expect(openrouter.displayName).toBe("auto");
  });
});
