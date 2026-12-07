import { loadAppSettings, saveAppSettings } from "./appSettingsStore";
import { loadPresets } from "./stores/presets";
import type { PromptConfig } from "../schemas";

/**
 * The single global prompt configuration every playthrough reads at generation
 * time. It is a full, always-persisted copy of a preset's `modules` /
 * `characterFormat` / `imageGeneration` that may carry UNSAVED edits — it *is*
 * the draft, so an unsaved change survives a restart and still counts as
 * "dirty" against its backing preset. There is no separate dirty object.
 *
 * Stored in app settings (`user-settings.json`), so it is gitignored runtime
 * state alongside the other per-user overrides — never the committed seed file.
 */
export interface PromptConfigState {
  activePresetId: string;
  promptConfig: PromptConfig;
}

/** Deep-copy a preset's configuration sections into a fresh `PromptConfig`.
 *  Optional fields stay absent when omitted rather than being half-filled, and
 *  stdlib `structuredClone` guarantees nested arrays (modules, regexScripts,
 *  characterFormat, imageGeneration) never share references. */
export function promptConfigFromPreset(
  preset: Pick<
    PromptConfig,
    | "modules"
    | "characterFormat"
    | "imageGeneration"
    | "squashSystemMessages"
    | "assistantPrefill"
    | "regexScripts"
  >,
): PromptConfig {
  return {
    modules: structuredClone(preset.modules),
    ...(preset.characterFormat !== undefined
      ? { characterFormat: structuredClone(preset.characterFormat) }
      : {}),
    ...(preset.imageGeneration !== undefined
      ? { imageGeneration: structuredClone(preset.imageGeneration) }
      : {}),
    ...(preset.squashSystemMessages !== undefined
      ? { squashSystemMessages: preset.squashSystemMessages }
      : {}),
    ...(preset.assistantPrefill !== undefined
      ? { assistantPrefill: preset.assistantPrefill }
      : {}),
    ...(preset.regexScripts !== undefined
      ? { regexScripts: structuredClone(preset.regexScripts) }
      : {}),
  };
}

/** Merge a partial patch into an existing `PromptConfig` without clobbering
 *  untouched fields or sharing nested array/object references. */
export function mergePromptConfigPatch(
  current: PromptConfig,
  patch: Partial<PromptConfig>,
): PromptConfig {
  const next: PromptConfig = promptConfigFromPreset(current);
  if (patch.modules !== undefined) next.modules = structuredClone(patch.modules);
  if (patch.characterFormat !== undefined)
    next.characterFormat = structuredClone(patch.characterFormat);
  if (patch.imageGeneration !== undefined)
    next.imageGeneration = structuredClone(patch.imageGeneration);
  if (patch.squashSystemMessages !== undefined)
    next.squashSystemMessages = patch.squashSystemMessages;
  if (patch.assistantPrefill !== undefined)
    next.assistantPrefill = patch.assistantPrefill;
  if (patch.regexScripts !== undefined)
    next.regexScripts = structuredClone(patch.regexScripts);
  return next;
}

/**
 * Load the global config, seeding it from the active preset when absent (fresh
 * install or a pre-change `user-settings.json` that predates `promptConfig`).
 * Falls back to the shipped "default" preset when `activePresetId` names a
 * preset that no longer exists.
 */
export function loadPromptConfig(dataDir: string): PromptConfigState {
  const settings = loadAppSettings(dataDir);
  const activePresetId = settings.activePresetId ?? "default";
  if (settings.promptConfig) {
    return { activePresetId, promptConfig: settings.promptConfig };
  }
  const presets = loadPresets(dataDir);
  const preset =
    presets.find((p) => p.id === activePresetId) ??
    presets.find((p) => p.id === "default");
  const promptConfig: PromptConfig = preset
    ? promptConfigFromPreset(preset)
    : { modules: { turn: [] } };
  saveAppSettings(dataDir, { activePresetId, promptConfig });
  return { activePresetId, promptConfig };
}

export function persistPromptConfig(
  dataDir: string,
  activePresetId: string,
  promptConfig: PromptConfig,
): PromptConfigState {
  saveAppSettings(dataDir, { activePresetId, promptConfig });
  return { activePresetId, promptConfig };
}
