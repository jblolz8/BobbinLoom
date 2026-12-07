/**
 * Server/import-side validator for native BobbinLoom Prompt Preset JSON exports.
 * Kept separate from `promptEditorState.ts` so client bundles never pull runtime
 * Zod schemas (`PromptPresetSchema`) into the browser entry chunk.
 */
import {
  PromptPresetSchema,
  type CharacterFormat,
  type ImageGenerationSettings,
  type PromptPreset,
} from "../schemas";
import { DEFAULT_CHARACTER_FORMAT } from "./characterFormat";
import {
  cloneCharacterFormat,
  resolveImageSettings,
} from "./promptEditorState";
import { normalizeTimelineModules } from "./promptTimeline";
import type { StPresetImportReport } from "./stPresetImport";

export type NativePromptPresetImportOptions = {
  id: string;
  characterFormat?: CharacterFormat;
  imageGeneration?: ImageGenerationSettings;
  regexIdGenerator?: () => string;
};

/**
 * Detect and validate a native BobbinLoom `PromptPreset` JSON file (exported by
 * `buildExportablePromptPreset`). Returns `null` when `raw` does not look like
 * a native BobbinLoom preset so callers can fall back to `importSillyTavernPreset`.
 * Throws an actionable Error if the payload looks native (`modules.turn` present)
 * but fails schema validation.
 */
export function tryImportNativePromptPreset(
  raw: unknown,
  filename: string,
  options: NativePromptPresetImportOptions,
): { preset: PromptPreset; report: StPresetImportReport } | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const rawModules = rec.modules;
  if (
    !rawModules ||
    typeof rawModules !== "object" ||
    Array.isArray(rawModules) ||
    !Array.isArray((rawModules as Record<string, unknown>).turn)
  ) {
    return null;
  }

  const fallbackName =
    filename
      .replace(/\.prompt-preset\.json$/i, "")
      .replace(/\.json$/i, "")
      .trim() || "Imported Preset";
  const resolvedName =
    typeof rec.name === "string" && rec.name.trim()
      ? rec.name.trim()
      : fallbackName;

  const candidate = {
    ...rec,
    id: options.id,
    name: resolvedName,
    readonly: false,
    characterFormat:
      rec.characterFormat ??
      options.characterFormat ??
      cloneCharacterFormat(DEFAULT_CHARACTER_FORMAT),
    imageGeneration:
      rec.imageGeneration ??
      options.imageGeneration ??
      resolveImageSettings(undefined),
  };

  const parsed = PromptPresetSchema.safeParse(candidate);
  if (!parsed.success) {
    const reason = parsed.error.issues
      .map((i) => `${i.path.join(".") || "preset"}: ${i.message}`)
      .join("; ");
    throw new Error(`Invalid BobbinLoom Prompt Preset JSON: ${reason}`);
  }

  const normalizedTurn = normalizeTimelineModules(parsed.data.modules.turn);
  const regexScripts = (parsed.data.regexScripts ?? []).map((script) => ({
    ...script,
    id: options.regexIdGenerator ? options.regexIdGenerator() : script.id,
  }));

  const preset: PromptPreset = {
    ...parsed.data,
    id: options.id,
    name: resolvedName,
    readonly: false,
    modules: { turn: normalizedTurn },
    regexScripts,
  };

  const report: StPresetImportReport = {
    presetName: preset.name,
    importedEntries: normalizedTurn.length,
    enabledEntries: normalizedTurn.filter((e) => e.enabled).length,
    inChatEntries: normalizedTurn.filter((e) => e.injectionPosition === 1)
      .length,
    importedRegexScripts: regexScripts.length,
    skippedRegexScripts: 0,
    ignoredSamplers: [],
    hasAssistantPrefill: Boolean(preset.assistantPrefill?.trim()),
    selectedOrderCharacterId: null,
  };

  return { preset, report };
}
