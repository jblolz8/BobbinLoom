import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { atomicWriteJson, quarantineFile, readJsonFile } from "./persistence";
import { AppSettingsSchema, ViewPreferencesSchema } from "../schemas";
import { DEFAULT_APP_SETTINGS } from "../schemas/settingsDefaults";
import type { AppSettings, ViewPreferences } from "../schemas";

export { DEFAULT_APP_SETTINGS };

/**
 * Runtime overrides file (gitignored). Holds only what the user has actually
 * changed; everything not present falls through to DEFAULT_APP_SETTINGS. This
 * separation keeps the shipped default (data/settings.json, committed) clean of
 * per-user runtime state.
 */
function userSettingsPath(dataDir: string): string {
  return join(dataDir, "user-settings.json");
}

/**
 * Load app settings: shipped defaults merged with the user's runtime overrides
 * from user-settings.json. Missing runtime file → defaults. An unparseable or
 * future-version runtime file is quarantined to `.bak` and defaults are used.
 */
export function loadAppSettings(dataDir: string): AppSettings {
  const path = userSettingsPath(dataDir);
  if (!existsSync(path)) return { ...DEFAULT_APP_SETTINGS };

  const result = readJsonFile(path);
  if (!result.ok) {
    const backup = quarantineFile(path, "settings unreadable");
    console.warn(
      `[settings] user-settings.json unreadable — quarantined to ${backup ?? "?"}; using defaults.`,
    );
    return { ...DEFAULT_APP_SETTINGS };
  }

  const parsed = AppSettingsSchema.safeParse(result.data);
  if (!parsed.success || parsed.data.schemaVersion > 1) {
    const backup = quarantineFile(path, "settings invalid");
    console.warn(
      `[settings] user-settings.json invalid — quarantined to ${backup ?? "?"}; using defaults.`,
    );
    return { ...DEFAULT_APP_SETTINGS };
  }
  const merged: AppSettings = { ...DEFAULT_APP_SETTINGS, ...parsed.data };
  // Legacy migration: before the global prompt config, the chosen preset lived in
  // `defaultPresetId`. Zod strips that unknown key, so read it off the RAW object.
  // Adopting it once keeps a user whose preset was e.g. Default (NSFW) from
  // silently reverting to the vanilla Default on the first read after the change.
  const legacy = result.data as { defaultPresetId?: unknown };
  if (
    parsed.data.activePresetId === undefined &&
    typeof legacy.defaultPresetId === "string" &&
    legacy.defaultPresetId
  ) {
    merged.activePresetId = legacy.defaultPresetId;
  }
  return merged;
}

/** Pure group-by-group merge for partial `viewPreferences` patches. */
export function mergeViewPreferences(
  stored: ViewPreferences | undefined,
  patch: ViewPreferences,
): ViewPreferences {
  const base = stored ?? {};
  // One level deep, keyed by the SCHEMA's own groups: this list used to be spelled out by hand, and a
  // group added to the schema was then silently dropped on the way to disk (the page-size group was).
  const merged: Record<string, unknown> = {};
  for (const key of Object.keys(
    ViewPreferencesSchema.shape,
  ) as (keyof ViewPreferences)[]) {
    const patchValue = patch[key];
    const storedValue = base[key];
    // A group the patch does not mention is carried forward untouched — a write for one group must never
    // be the reason another one disappears.
    const next =
      patchValue === undefined
        ? storedValue
        : storedValue === undefined
          ? patchValue
          : Object.assign({}, storedValue, patchValue);
    if (next !== undefined) merged[key] = next;
  }
  return merged as ViewPreferences;
}

/**
 * Single-pass atomic settings patch (1 read + 1 atomic write): merges top-level
 * fields and optional partial `viewPreferences` together without clobbering
 * sibling view-preference groups.
 */
export function patchAppSettings(
  dataDir: string,
  input: {
    topLevel?: Partial<
      Omit<AppSettings, "schemaVersion" | "updatedAt" | "viewPreferences">
    >;
    viewPreferences?: ViewPreferences;
  },
): AppSettings {
  mkdirSync(dataDir, { recursive: true });
  const current = loadAppSettings(dataDir);
  const nextViewPreferences =
    input.viewPreferences !== undefined
      ? mergeViewPreferences(current.viewPreferences, input.viewPreferences)
      : current.viewPreferences;
  const next: AppSettings = {
    ...current,
    ...(input.topLevel ?? {}),
    ...(nextViewPreferences !== undefined
      ? { viewPreferences: nextViewPreferences }
      : {}),
    updatedAt: new Date().toISOString(),
  };
  atomicWriteJson(userSettingsPath(dataDir), next);
  return next;
}

/**
 * Merge a PARTIAL preferences patch into what is stored, group by group and leaf by leaf.
 */
export function saveViewPreferences(
  dataDir: string,
  patch: ViewPreferences,
): AppSettings {
  return patchAppSettings(dataDir, { viewPreferences: patch });
}

export function saveAppSettings(
  dataDir: string,
  input: Partial<Omit<AppSettings, "schemaVersion" | "updatedAt">>,
): AppSettings {
  mkdirSync(dataDir, { recursive: true });
  const current = loadAppSettings(dataDir);
  const next: AppSettings = {
    ...current,
    ...input,
    updatedAt: new Date().toISOString(),
  };
  atomicWriteJson(userSettingsPath(dataDir), next);
  return next;
}
