/**
 * Shared HTML rendering primitives used by both `docsMarkdown.ts` (Documentation
 * viewer) and `displayHtml.ts` (Option A story chat Display-Only HTML pipeline).
 *
 * Keeps the `.code-block` / `.inline-code` / `[data-copy-code]` DOM contract and
 * `SAFE_PROTOCOL` allowlist identical across Docs and Chat surfaces.
 */

export const SAFE_PROTOCOL = /^(https?:|mailto:)/i;

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

const COPY_ICON =
  '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"></rect><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"></path>';
const CHECK_ICON = '<path d="M20 6 9 17l-5-5"></path>';

function stateIcon(inner: string, state: "idle" | "copied"): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" data-state="${state}" aria-hidden="true">${inner}</svg>`;
}

export function renderCodeCopyButtonHtml(
  title = "Copy code to clipboard",
): string {
  return [
    `<button type="button" class="code-copy-btn" data-copy-code="true" title="${title}" aria-label="${title}">`,
    stateIcon(COPY_ICON, "idle"),
    stateIcon(CHECK_ICON, "copied"),
    '<span class="code-copy-label" data-state="idle">Copy</span>',
    '<span class="code-copy-label" data-state="copied">Copied</span>',
    "</button>",
  ].join("");
}

/**
 * Render the shared `.code-block` HTML contract from already-escaped (and
 * optionally search-highlighted) code inner HTML.
 */
export function renderCodeBlockHtml(
  escapedCodeHtml: string,
  lang?: string,
): string {
  const label = escapeHtml((lang ?? "").trim() || "text");
  return [
    '<div class="code-block tone-default">',
    '<div class="code-block-header">',
    `<span class="code-lang-label">${label}</span>`,
    '<div class="code-block-actions">',
    renderCodeCopyButtonHtml("Copy code to clipboard"),
    "</div>",
    "</div>",
    `<pre class="code-block-pre"><code>${escapedCodeHtml}</code></pre>`,
    "</div>",
  ].join("");
}

export function renderInlineCodeHtml(escapedCodeHtml: string): string {
  return `<code class="inline-code">${escapedCodeHtml}</code>`;
}
