/**
 * Option A unified Display-Only HTML + Markdown pipeline for story chat messages.
 *
 * Reuses `marked` v18 (already installed for `docsMarkdown.ts`) with:
 * - Tag-safe `.quote-text` dialogue styling inside `renderer.text` (never corrupting HTML attributes)
 * - Shared `.code-block` (with copy button), `.inline-code`, and `SAFE_PROTOCOL` link handling
 * - Browser `DOMPurify.sanitize` default permitting safe inline `style="..."` attributes while
 *   stripping `<script>`, event handlers, and `<style>` blocks (ADR-0001)
 * - Injectable `sanitizeHtml` seam so pure-Node Vitest suites test without `jsdom`.
 */
import DOMPurify, { type Config as DOMPurifyConfig } from "dompurify";
import { Marked, Renderer } from "marked";
import { adaptDisplayHtmlForLightMode } from "./displayHtmlLightAdapt";
import {
  SAFE_PROTOCOL,
  escapeHtml,
  renderCodeBlockHtml,
  renderInlineCodeHtml,
} from "./markdownHtmlPrimitives";

const HTML_TAG_RE = /<\/?[a-z][a-z0-9-]*(?:\s[^>]*)?\s*\/?>/i;

/**
 * Highlight straight (`"..."`) and curly (`“...”`) dialogue quotes inside plain
 * escaped text tokens (never touching HTML tag attributes).
 */
export function highlightDialogueQuotesInEscapedText(escapedText: string): string {
  // Straight double quotes are already `&quot;` only if escaped; `escapeHtml` leaves `"` intact.
  return escapedText
    .replace(/"([^"\n]+)"/g, '<span class="quote-text">"$1"</span>')
    .replace(/“([^”\n]+)”/g, '<span class="quote-text">“$1”</span>');
}

function createChatDisplayRenderer(): Renderer {
  const renderer = new Renderer();

  renderer.heading = function ({ tokens, depth }) {
    const tag = depth <= 2 ? "h3" : depth <= 4 ? "h4" : "h5";
    return `<${tag} class="message-heading message-heading--${depth}">${this.parser.parseInline(tokens)}</${tag}>`;
  };

  renderer.text = function (token) {
    if ("tokens" in token && token.tokens) {
      return this.parser.parseInline(token.tokens);
    }
    return highlightDialogueQuotesInEscapedText(escapeHtml(token.text));
  };

  renderer.code = function ({ text, lang }) {
    return renderCodeBlockHtml(escapeHtml(text), lang);
  };

  renderer.codespan = function ({ text }) {
    return renderInlineCodeHtml(escapeHtml(text));
  };

  renderer.link = function ({ href, title, tokens }) {
    const text = this.parser.parseInline(tokens);
    const label = title ? ` title="${escapeHtml(title)}"` : "";
    if (SAFE_PROTOCOL.test(href)) {
      return `<a href="${escapeHtml(href)}" target="_blank" rel="noreferrer" class="message-link"${label}>${text}</a>`;
    }
    return `<span>${text}</span>`;
  };

  return renderer;
}

const chatDisplayMarked = new Marked({
  gfm: true,
  breaks: true,
  renderer: createChatDisplayRenderer(),
});

/** True when a string contains HTML markup that requires Option A HTML rendering. */
export function containsHtmlMarkup(text: string): boolean {
  return HTML_TAG_RE.test(text);
}

/**
 * Canonical DOMPurify allowlist/forbidlist for Option A Display-Only HTML:
 * permits safe formatting & ST display widget tags (`details`, `summary`, `mark`,
 * `div`, `span`, `b`, `i`, `ul`, `ol`, `li`, `table`, `button[data-copy-code]`,
 * SVG copy icons, inline `style`) while stripping `<script>`, `<iframe>`,
 * `<style>`, `<object>`, `<embed>`, `<form>`, and all `on*` event handlers.
 */
export const DISPLAY_PURIFY_CONFIG: DOMPurifyConfig = {
  USE_PROFILES: { html: true, svg: true },
  ADD_TAGS: ["details", "summary", "mark"],
  ADD_ATTR: [
    "style",
    "class",
    "open",
    "title",
    "target",
    "rel",
    "data-copy-code",
    "data-state",
    "aria-label",
    "aria-hidden",
  ],
  FORBID_TAGS: ["script", "style", "iframe", "object", "embed", "form"],
};

/**
 * Create a Display-Only HTML sanitizer bound to an injected DOM window
 * (usable both in the browser and in headless tests with a DOM window adapter).
 */
export function createDisplaySanitizer(
  domWindow: Parameters<typeof DOMPurify>[0],
): (html: string) => string {
  const purify = DOMPurify(domWindow);
  return (html: string) => purify.sanitize(html, DISPLAY_PURIFY_CONFIG);
}

/**
 * Default browser sanitizer using DOMPurify (`DISPLAY_PURIFY_CONFIG`).
 */
export function defaultSanitizeHtml(html: string): string {
  if (typeof window === "undefined") {
    return html;
  }
  return DOMPurify.sanitize(html, DISPLAY_PURIFY_CONFIG);
}

export type RenderDisplayHtmlOptions = {
  /** Injectable sanitizer seam for pure-Node Vitest suites (defaults to browser DOMPurify). */
  sanitizeHtml?: (html: string) => string;
  /** When `true`, runs Smart Light-Mode Adaptation after sanitization (defaults to `false`). */
  adaptLightMode?: boolean;
  /** Light surface background hex used as contrast reference when `adaptLightMode` is `true`. */
  lightSurfaceBgHex?: string;
};

/**
 * Convert mixed Markdown + Display-Only regex HTML into sanitized HTML ready for
 * `MarkdownView`'s opt-in `allowHtml` render path.
 */
export function renderDisplayMarkdownHtml(
  content: string,
  options: RenderDisplayHtmlOptions = {},
): string {
  const rawHtml = chatDisplayMarked.parse(content) as string;
  const wrapped = rawHtml
    .replace(/<table(\s[^>]*)?>/gi, (_match, attrs?: string) =>
      attrs
        ? `<div class="message-table-wrap"><table${attrs}>`
        : '<div class="message-table-wrap"><table class="message-table">',
    )
    .replace(/<\/table>/gi, "</table></div>");
  const sanitize = options.sanitizeHtml ?? defaultSanitizeHtml;
  const sanitized = sanitize(wrapped);
  if (options.adaptLightMode) {
    return adaptDisplayHtmlForLightMode(sanitized, {
      surfaceBgHex: options.lightSurfaceBgHex,
    });
  }
  return sanitized;
}
