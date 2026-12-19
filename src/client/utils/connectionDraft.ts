import type { ProviderConnectionPayload } from "../api";

/**
 * Explicit API-key edit intent for the strict server-side secret vault:
 * - `"unchanged"`: preserve whatever key (if any) is stored server-side.
 * - `"clear"`: explicitly clear the stored key (`apiKey: null`) on Save.
 * - `{ replace: string }`: save a newly typed key (`apiKey: replace.trim()`).
 *
 * Opening Edit never hydrates the plaintext key from the server; dirty checks
 * combine non-key payload fields with this sentinel synchronously.
 */
export type ApiKeyIntent = "unchanged" | "clear" | { replace: string };

function normalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.length === 0 ? null : JSON.stringify(value);
  }
  return value === undefined || value === null || value === "" ? null : value;
}

/**
 * Whether a provider editor's form differs from the baseline it was seeded
 * with — flat and normalizing so `undefined`, `null`, and `""` compare equal
 * without collapsing a real `0`.
 */
export function isConnectionDirty(
  form: ProviderConnectionPayload,
  baseline: ProviderConnectionPayload,
): boolean {
  const left = form as Record<string, unknown>;
  const right = baseline as Record<string, unknown>;
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  for (const key of keys) {
    if (normalize(left[key]) !== normalize(right[key])) return true;
  }
  return false;
}

/** Whether the user's explicit API-key intent differs from the stored vault state. */
export function isApiKeyIntentDirty(
  intent: ApiKeyIntent,
  hasStoredKey: boolean,
): boolean {
  if (intent === "unchanged") return false;
  if (intent === "clear") return hasStoredKey;
  return intent.replace.trim().length > 0;
}

/** Translate key-intent state into the wire `apiKey` payload field (`undefined` keeps stored, `null` clears). */
export function apiKeyPayloadFromIntent(
  intent: ApiKeyIntent,
): string | null | undefined {
  if (intent === "unchanged") return undefined;
  if (intent === "clear") return null;
  const trimmed = intent.replace.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Combined dirty check for a connection draft using explicit key-intent sentinels.
 * Non-key fields are compared against `baseline`; `apiKey` is governed solely by
 * `keyIntent` + `hasStoredKey` so plaintext secrets never need to enter form state.
 */
export function isConnectionDraftDirty(
  form: ProviderConnectionPayload,
  baseline: ProviderConnectionPayload,
  keyIntent: ApiKeyIntent,
  hasStoredKey: boolean,
): boolean {
  if (isApiKeyIntentDirty(keyIntent, hasStoredKey)) return true;
  return isConnectionDirty(
    { ...form, apiKey: undefined },
    { ...baseline, apiKey: undefined },
  );
}
