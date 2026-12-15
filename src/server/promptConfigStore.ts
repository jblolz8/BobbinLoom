import { join } from "node:path";
import { loadAppSettings, saveAppSettings } from "./appSettingsStore";
import { loadPresets } from "./stores/presets";
import type {
  CharacterFormat,
  PromptConfig,
  PromptModuleSet,
  PromptPreset,
} from "../schemas";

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

export interface ResolvedEffectivePromptConfig {
  id: string;
  name: string;
  promptConfig: PromptConfig;
}

export interface ResolvedPlaythroughPromptConfig
  extends ResolvedEffectivePromptConfig {
  /** True when `presetId` matched an existing saved preset. */
  pinned: boolean;
  /** True when `presetId` named a deleted/unknown preset and gracefully fell back
   *  to the live global Working Prompt Config. */
  missingPin: boolean;
}

function resolveWorkingPromptConfigFromPresets(
  settingsDir: string,
  presets: PromptPreset[],
): ResolvedEffectivePromptConfig {
  const settings = loadAppSettings(settingsDir);
  const activePresetId = settings.activePresetId ?? "default";
  const named =
    presets.find((p) => p.id === activePresetId) ??
    presets.find((p) => p.id === "default");
  const promptConfig: PromptConfig = settings.promptConfig
    ? promptConfigFromPreset(settings.promptConfig)
    : named
      ? promptConfigFromPreset(named)
      : { modules: { turn: [] } };
  return {
    id: activePresetId,
    name: named?.name ?? "Default",
    promptConfig,
  };
}

/**
 * Resolve the full `PromptConfig` (preserving `modules`, `characterFormat`,
 * `imageGeneration`, `squashSystemMessages`, `assistantPrefill`, and
 * `regexScripts`) according to ADR-0003:
 * - When `presetId` is absent or `null` (unpinned), return the live global
 *   **Working Prompt Config** (falling back to the active/default saved preset
 *   without mutating disk if not yet seeded).
 * - When `presetId` is pinned to a named preset, return the saved preset's full
 *   `PromptConfig`, or `null` if no preset matches `presetId`.
 */
export function resolveEffectivePromptConfig(
  settingsDir: string = join(process.cwd(), "data"),
  presetId?: string | null,
): ResolvedEffectivePromptConfig | null {
  const presets = loadPresets(settingsDir);
  if (presetId) {
    const found = presets.find((p) => p.id === presetId);
    if (!found) return null;
    return {
      id: found.id,
      name: found.name,
      promptConfig: promptConfigFromPreset(found),
    };
  }
  return resolveWorkingPromptConfigFromPresets(settingsDir, presets);
}

/**
 * Resolve the effective `PromptConfig` for a specific playthrough (ADR-0003):
 * - When `presetId` is absent, `null`, or blank: returns live global Working Prompt
 *   Config (`pinned: false`, `missingPin: false`).
 * - When `presetId` names an existing saved preset: returns that saved preset's full
 *   `PromptConfig` (`pinned: true`, `missingPin: false`) so global scratchpad edits
 *   never leak into pinned stories.
 * - When `presetId` names a deleted/unknown preset: gracefully falls back to global
 *   Working Prompt Config (`pinned: false`, `missingPin: true`) in a single preset-file pass.
 */
export function resolvePlaythroughPromptConfig(
  settingsDir: string = join(process.cwd(), "data"),
  presetId?: string | null,
): ResolvedPlaythroughPromptConfig {
  const presets = loadPresets(settingsDir);
  const trimmed = presetId?.trim() || null;
  if (trimmed) {
    const found = presets.find((p) => p.id === trimmed);
    if (found) {
      return {
        id: found.id,
        name: found.name,
        promptConfig: promptConfigFromPreset(found),
        pinned: true,
        missingPin: false,
      };
    }
    const fallback = resolveWorkingPromptConfigFromPresets(
      settingsDir,
      presets,
    );
    return { ...fallback, pinned: false, missingPin: true };
  }
  const working = resolveWorkingPromptConfigFromPresets(settingsDir, presets);
  return { ...working, pinned: false, missingPin: false };
}

/** Back-compatible wrapper over `resolveEffectivePromptConfig` preserving the
 *  flattened `{ id, name, modules, characterFormat }` projection alongside the
 *  full `promptConfig`. */
export function resolvePresetForGeneration(
  presetId: string | undefined,
  settingsDir?: string,
): {
  id: string;
  name: string;
  modules: PromptModuleSet;
  characterFormat?: CharacterFormat;
  promptConfig: PromptConfig;
} | null {
  const resolved = resolveEffectivePromptConfig(settingsDir, presetId);
  if (!resolved) return null;
  return {
    id: resolved.id,
    name: resolved.name,
    modules: resolved.promptConfig.modules,
    characterFormat: resolved.promptConfig.characterFormat,
    promptConfig: resolved.promptConfig,
  };
}
