import { existsSync } from "node:fs";
import { join } from "node:path";
import type { TaskProviderOverrides } from "../schemas/settingsDefaults";
import { atomicWriteJson, readJsonFile } from "./persistence";
import { getRegistry, setTaskProviderOverrides } from "./providerRegistry";

/**
 * Startup one-shot migration (called from `buildApp()`, never from `providerRegistry.ts`
 * so the two stores stay decoupled): folds legacy `brainstormTextProviderId` and
 * `viewPreferences.library.characterConvertProviderId` from `user-settings.json` into
 * `providers.json`'s unified `taskProviders` map without clobbering any newer override
 * already present in `providers.json`.
 */
export function migrateLegacySettingsTaskOverrides(settingsDir: string): boolean {
  const settingsPath = join(settingsDir, "user-settings.json");
  if (!existsSync(settingsPath)) return false;

  const rawRead = readJsonFile(settingsPath);
  if (!rawRead.ok || !rawRead.data || typeof rawRead.data !== "object") {
    return false;
  }
  const raw = rawRead.data as Record<string, unknown>;
  const rawViewPrefs =
    raw.viewPreferences &&
    typeof raw.viewPreferences === "object" &&
    !Array.isArray(raw.viewPreferences)
      ? (raw.viewPreferences as Record<string, unknown>)
      : null;
  const rawLibrary =
    rawViewPrefs?.library &&
    typeof rawViewPrefs.library === "object" &&
    !Array.isArray(rawViewPrefs.library)
      ? (rawViewPrefs.library as Record<string, unknown>)
      : null;

  const hasLegacyBrainstorm =
    "brainstormTextProviderId" in raw &&
    typeof raw.brainstormTextProviderId === "string" &&
    raw.brainstormTextProviderId.trim().length > 0;
  const hasLegacyConvert =
    rawLibrary !== null &&
    "characterConvertProviderId" in rawLibrary &&
    typeof rawLibrary.characterConvertProviderId === "string" &&
    rawLibrary.characterConvertProviderId.trim().length > 0;

  const hadStaleKeys =
    "brainstormTextProviderId" in raw ||
    (rawLibrary !== null && "characterConvertProviderId" in rawLibrary);
  if (!hadStaleKeys) return false;

  const patch: TaskProviderOverrides = {};
  if (hasLegacyBrainstorm || hasLegacyConvert) {
    const reg = getRegistry(settingsDir);
    if (hasLegacyBrainstorm && reg.taskProviders?.brainstorm === undefined) {
      patch.brainstorm = (raw.brainstormTextProviderId as string).trim();
    }
    if (
      hasLegacyConvert &&
      reg.taskProviders?.characterConvert === undefined
    ) {
      patch.characterConvert = (
        rawLibrary!.characterConvertProviderId as string
      ).trim();
    }
    if (Object.keys(patch).length > 0) {
      setTaskProviderOverrides(settingsDir, patch);
    }
  }

  // Strip migrated legacy keys from user-settings.json so migration never re-runs.
  const cleaned: Record<string, unknown> = { ...raw };
  delete cleaned.brainstormTextProviderId;
  if (rawViewPrefs && rawLibrary && "characterConvertProviderId" in rawLibrary) {
    const cleanedLibrary: Record<string, unknown> = { ...rawLibrary };
    delete cleanedLibrary.characterConvertProviderId;
    cleaned.viewPreferences = {
      ...rawViewPrefs,
      library: cleanedLibrary,
    };
  }
  atomicWriteJson(settingsPath, cleaned);
  return Object.keys(patch).length > 0 || hadStaleKeys;
}
