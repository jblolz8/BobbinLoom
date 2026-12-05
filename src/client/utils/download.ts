/**
 * Pure filename helpers (Node-testable) + browser download triggers shared
 * across export surfaces (Prompt Presets, Regex Scripts, Lorebooks, Characters,
 * Personas, Playthrough Archives).
 */

import { sanitizeFilenameSlug } from "../../engine/promptEditorState";

export { sanitizeFilenameSlug };

/**
 * Extract the downloadable filename from an HTTP `Content-Disposition` header,
 * falling back cleanly when absent or malformed. Strips directory separators to
 * avoid path traversal artifacts in browser download prompts.
 */
export function parseContentDispositionFilename(
  header: string | null | undefined,
  fallback: string,
): string {
  if (!header) return fallback;

  // RFC 5987 extended filename*=UTF-8''...
  const extMatch = header.match(/filename\*\s*=\s*UTF-8''([^;]+)/i);
  if (extMatch?.[1]) {
    try {
      const decoded = decodeURIComponent(extMatch[1].trim());
      const safe = stripPathSeparators(decoded);
      if (safe) return safe;
    } catch {
      // Fall through to standard filename="..." match
    }
  }

  // Quoted filename="..."
  const quotedMatch = header.match(/filename\s*=\s*"([^"]+)"/i);
  if (quotedMatch?.[1]) {
    const safe = stripPathSeparators(quotedMatch[1].trim());
    if (safe) return safe;
  }

  // Unquoted filename=...
  const bareMatch = header.match(/filename\s*=\s*([^;\s]+)/i);
  if (bareMatch?.[1]) {
    const safe = stripPathSeparators(bareMatch[1].trim().replace(/^"|"$/g, ""));
    if (safe) return safe;
  }

  return fallback;
}

function stripPathSeparators(name: string): string {
  const leaf = name.split(/[/\\]/).pop() ?? "";
  return leaf.replace(/[\r\n\0]/g, "").trim();
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function downloadJson(filename: string, payload: unknown): void {
  const blob = new Blob([JSON.stringify(payload, null, 2)], {
    type: "application/json",
  });
  downloadBlob(blob, filename);
}
