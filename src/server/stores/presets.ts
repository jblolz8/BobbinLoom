import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type {
  CharacterFormat,
  ImageGenerationSettings,
  PromptModuleSet,
  PromptPreset,
} from "../../schemas";
import { EMPTY_MODULE_SET } from "../../schemas";
import { loadAppSettings } from "../appSettingsStore";
import { atomicWriteJson } from "../persistence";

export function presetsPath(dir: string = join(process.cwd(), "data")): string {
  return join(dir, "prompt-presets.json");
}

export function userPresetsPath(
  dir: string = join(process.cwd(), "data"),
): string {
  return join(dir, "user-prompt-presets.json");
}

function readPresetFile(path: string): PromptPreset[] {
  if (!existsSync(path)) return [];
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    return Array.isArray(parsed) ? (parsed as PromptPreset[]) : [];
  } catch {
    return [];
  }
}

/**
 * Load all prompt presets: shipped read-only presets from `data/prompt-presets.json`
 * followed by user-created presets from `data/user-prompt-presets.json`.
 *
 * When `user-prompt-presets.json` does not exist yet on disk, any legacy
 * `readonly: false` presets stored inside `prompt-presets.json` are included so
 * pre-split user presets (and test fixtures) remain visible and migrate cleanly
 * into `user-prompt-presets.json` on the first write.
 */
export function loadPresets(dir?: string): PromptPreset[] {
  const shippedFile = readPresetFile(presetsPath(dir));
  const userPath = userPresetsPath(dir);
  if (!existsSync(userPath)) {
    return shippedFile;
  }
  const shippedReadonly = shippedFile.filter((p) => p.readonly);
  const userPresets = readPresetFile(userPath).map((p) => ({
    ...p,
    readonly: false,
  }));
  return [...shippedReadonly, ...userPresets];
}

/**
 * Persist user-created (`readonly: false`) presets to `data/user-prompt-presets.json`,
 * leaving the committed `data/prompt-presets.json` seed file untouched.
 */
export function savePresets(presets: PromptPreset[], dir?: string): void {
  const userPresets = presets
    .filter((p) => !p.readonly)
    .map((p) => ({ ...p, readonly: false }));
  atomicWriteJson(userPresetsPath(dir), userPresets);
}

export function loadDefaultPreset(
  settingsDir: string = join(process.cwd(), "data"),
): {
  id: string;
  name: string;
  modules: PromptModuleSet;
  characterFormat?: CharacterFormat;
} {
  // The single global prompt config is the source of truth, and it may carry
  // unsaved edits — so it wins. The named active preset's stored config is the
  // fallback for a fresh install whose config has not been seeded yet.
  const settings = loadAppSettings(settingsDir);
  const activePresetId = settings.activePresetId ?? "default";
  const presets = loadPresets(settingsDir);
  const named =
    presets.find((p) => p.id === activePresetId) ??
    presets.find((p) => p.id === "default");
  const live = settings.promptConfig;
  return {
    id: activePresetId,
    name: named?.name ?? "Default",
    modules: live?.modules ?? named?.modules ?? EMPTY_MODULE_SET,
    characterFormat: live?.characterFormat ?? named?.characterFormat,
  };
}


export function resolvePresetForGeneration(
  presetId: string | undefined,
  settingsDir?: string,
): {
  id: string;
  name: string;
  modules: PromptModuleSet;
  characterFormat?: CharacterFormat;
} | null {
  if (presetId) {
    const found = loadPresets(settingsDir).find((p) => p.id === presetId);
    return found
      ? {
          id: found.id,
          name: found.name,
          modules: found.modules,
          characterFormat: found.characterFormat,
        }
      : null;
  }
  return loadDefaultPreset(settingsDir);
}

// --- Persona CRUD (folder-per-entity: data/personas/<slug>/<slug>.json) ---
