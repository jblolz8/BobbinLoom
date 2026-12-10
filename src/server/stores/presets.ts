import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { PromptPreset } from "../../schemas";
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
