/**
 * Pure state, dirty-diff, filtering, marker-hydration, and sticky-header-safe
 * drag-index helpers for `PromptEditorPanel` and `RegexScriptsPanel` — testable
 * in pure Node Vitest.
 */
import {
  PromptPresetSchema,
  type CharacterFormat,
  type CharacterFormatSection,
  type ImageGenerationSettings,
  type PromptConfig,
  type PromptEntryRole,
  type PromptModuleSet,
  type PromptPreset,
  type PromptPresetModule,
  type RegexScript,
} from "../schemas";
import { DEFAULT_CHARACTER_FORMAT } from "./characterFormat";
import { DEFAULT_IMAGE_GENERATION_SETTINGS } from "./imageDefaults";
import { isEngineMarker, normalizeTimelineModules } from "./promptTimeline";
import type { StPresetImportReport } from "./stPresetImport";

function stringArraysEqual(
  a: readonly string[] | undefined,
  b: readonly string[] | undefined,
): boolean {
  const la = a?.length ?? 0;
  const lb = b?.length ?? 0;
  if (la !== lb) return false;
  for (let i = 0; i < la; i += 1) {
    if (a![i] !== b![i]) return false;
  }
  return true;
}

function numberArraysEqual(
  a: readonly number[] | undefined,
  b: readonly number[] | undefined,
): boolean {
  const la = a?.length ?? 0;
  const lb = b?.length ?? 0;
  if (la !== lb) return false;
  for (let i = 0; i < la; i += 1) {
    if (a![i] !== b![i]) return false;
  }
  return true;
}

export function canonicalModuleTuple(m: PromptPresetModule) {
  return [
    m.id,
    m.name,
    m.description,
    m.content,
    m.order,
    m.enabled,
    m.role ?? "system",
    Boolean(m.marker),
    m.injectionPosition ?? 0,
    m.injectionPosition === 1 ? (m.injectionDepth ?? 4) : null,
    m.injectionPosition === 1 ? (m.injectionOrder ?? 100) : null,
  ] as const;
}

function moduleFieldsEqual(
  a: PromptPresetModule,
  b: PromptPresetModule,
): boolean {
  const aPos = a.injectionPosition ?? 0;
  const bPos = b.injectionPosition ?? 0;
  if (
    a.id !== b.id ||
    a.name !== b.name ||
    a.description !== b.description ||
    a.content !== b.content ||
    a.order !== b.order ||
    a.enabled !== b.enabled ||
    (a.role ?? "system") !== (b.role ?? "system") ||
    Boolean(a.marker) !== Boolean(b.marker) ||
    aPos !== bPos
  ) {
    return false;
  }
  if (aPos === 1) {
    return (
      (a.injectionDepth ?? 4) === (b.injectionDepth ?? 4) &&
      (a.injectionOrder ?? 100) === (b.injectionOrder ?? 100)
    );
  }
  return true;
}

/**
 * Symmetrically materialize built-in Engine Markers (`worldInfoBefore`,
 * `chatHistory`, `worldRuntimeState`, `worldInfoAfter`, `outputFormat`) on
 * both the live Working Prompt Config and its backing preset when hydrating
 * `PromptEditorPanel` (ADR-0001).
 */
export function normalizePromptConfigForEditor(
  config: PromptConfig,
): PromptConfig {
  return {
    ...config,
    modules: {
      turn: normalizeTimelineModules(config.modules.turn),
    },
  };
}

export function normalizePresetForEditor<T extends Pick<PromptPreset, "modules">>(
  preset: T,
): T {
  return {
    ...preset,
    modules: {
      turn: normalizeTimelineModules(preset.modules.turn),
    },
  };
}

/** Order-insensitive module comparison covering all ST timeline fields (short-circuiting). */
export function modulesEqual(
  a: PromptModuleSet | undefined,
  b: PromptModuleSet | undefined,
): boolean {
  const aList = a?.turn ?? [];
  const bList = b?.turn ?? [];
  if (aList.length !== bList.length) return false;
  if (aList.length === 0) return true;
  const aSorted = [...aList].sort((x, y) => x.order - y.order);
  const bSorted = [...bList].sort((x, y) => x.order - y.order);
  for (let i = 0; i < aSorted.length; i += 1) {
    if (!moduleFieldsEqual(aSorted[i], bSorted[i])) return false;
  }
  return true;
}

/** Whether a single module's editable fields (ignoring position/order) differ from its baseline. */
export function moduleContentDiffers(
  mod: PromptPresetModule,
  base: PromptPresetModule | undefined,
): boolean {
  if (!base) return true;
  return (
    mod.name !== base.name ||
    mod.description !== base.description ||
    mod.content !== base.content ||
    mod.enabled !== base.enabled ||
    (mod.role ?? "system") !== (base.role ?? "system") ||
    (mod.injectionPosition ?? 0) !== (base.injectionPosition ?? 0) ||
    (mod.injectionPosition === 1 &&
      ((mod.injectionDepth ?? 4) !== (base.injectionDepth ?? 4) ||
        (mod.injectionOrder ?? 100) !== (base.injectionOrder ?? 100)))
  );
}

export function cloneCharacterFormat(format?: CharacterFormat): CharacterFormat {
  if (!format || format.sections.length === 0) {
    return structuredClone(DEFAULT_CHARACTER_FORMAT);
  }
  return structuredClone(format);
}

function sectionFieldsEqual(
  a: CharacterFormatSection,
  b: CharacterFormatSection,
): boolean {
  return (
    a.name === b.name &&
    a.order === b.order &&
    (a.instruction ?? "") === (b.instruction ?? "") &&
    (a.exampleBody ?? "") === (b.exampleBody ?? "") &&
    Boolean(a.inline) === Boolean(b.inline) &&
    stringArraysEqual(a.examples, b.examples)
  );
}

export function formatEqual(
  a: CharacterFormat | undefined,
  b: CharacterFormat | undefined,
): boolean {
  if (!a?.sections?.length && !b?.sections?.length) return true;
  const aSections = a?.sections?.length
    ? a.sections
    : DEFAULT_CHARACTER_FORMAT.sections;
  const bSections = b?.sections?.length
    ? b.sections
    : DEFAULT_CHARACTER_FORMAT.sections;
  if (aSections.length !== bSections.length) return false;
  for (let i = 0; i < aSections.length; i += 1) {
    if (!sectionFieldsEqual(aSections[i], bSections[i])) return false;
  }
  return true;
}

export function resolveImageSettings(
  block?: ImageGenerationSettings,
): ImageGenerationSettings {
  return { ...DEFAULT_IMAGE_GENERATION_SETTINGS, ...(block ?? {}) };
}

export function imageEqual(
  a: ImageGenerationSettings | undefined,
  b: ImageGenerationSettings | undefined,
): boolean {
  const ma = resolveImageSettings(a);
  const mb = resolveImageSettings(b);
  return (
    ma.instruction === mb.instruction &&
    ma.instructionMode === mb.instructionMode &&
    ma.positivePrefix === mb.positivePrefix &&
    ma.negativePrefix === mb.negativePrefix &&
    ma.promptCharacterLimit === mb.promptCharacterLimit &&
    ma.includeState === mb.includeState &&
    ma.includeCast === mb.includeCast &&
    ma.historyMessages === mb.historyMessages &&
    ma.includePreviousAnswer === mb.includePreviousAnswer
  );
}

export function regexScriptsEqual(
  a: readonly RegexScript[] | undefined,
  b: readonly RegexScript[] | undefined,
): boolean {
  const aList = a ?? [];
  const bList = b ?? [];
  if (aList.length !== bList.length) return false;
  for (let i = 0; i < aList.length; i += 1) {
    const x = aList[i];
    const y = bList[i];
    if (
      x.id !== y.id ||
      x.scriptName !== y.scriptName ||
      x.findRegex !== y.findRegex ||
      x.replaceString !== y.replaceString ||
      Boolean(x.disabled) !== Boolean(y.disabled) ||
      Boolean(x.markdownOnly) !== Boolean(y.markdownOnly) ||
      Boolean(x.promptOnly) !== Boolean(y.promptOnly) ||
      Boolean(x.runOnEdit) !== Boolean(y.runOnEdit) ||
      (x.substituteRegex ?? 0) !== (y.substituteRegex ?? 0) ||
      (x.minDepth ?? null) !== (y.minDepth ?? null) ||
      (x.maxDepth ?? null) !== (y.maxDepth ?? null) ||
      !stringArraysEqual(x.trimStrings, y.trimStrings) ||
      !numberArraysEqual(x.placement, y.placement)
    ) {
      return false;
    }
  }
  return true;
}

/** Whether the live Working Prompt Config differs from its backing Prompt Preset. */
export function promptConfigDiffers(
  config: PromptConfig,
  preset:
    | PromptPreset
    | Pick<
        PromptPreset,
        | "modules"
        | "characterFormat"
        | "imageGeneration"
        | "squashSystemMessages"
        | "assistantPrefill"
        | "regexScripts"
      >,
): boolean {
  if (!modulesEqual(config.modules, preset.modules)) return true;
  if (!formatEqual(config.characterFormat, preset.characterFormat)) return true;
  if (!imageEqual(config.imageGeneration, preset.imageGeneration)) return true;
  if (
    Boolean(config.squashSystemMessages ?? true) !==
    Boolean(preset.squashSystemMessages ?? true)
  ) {
    return true;
  }
  if ((config.assistantPrefill ?? "") !== (preset.assistantPrefill ?? "")) {
    return true;
  }
  if (!regexScriptsEqual(config.regexScripts, preset.regexScripts)) return true;
  return false;
}

export type PromptEntryFilter = {
  query: string;
  enabledOnly: boolean;
  role: "all" | PromptEntryRole | "marker";
  position: "all" | "relative" | "inChat";
};

export function filterPromptEntries(
  entries: readonly PromptPresetModule[],
  filter: PromptEntryFilter,
): PromptPresetModule[] {
  const needle = filter.query.trim().toLowerCase();
  return entries.filter((entry) => {
    if (filter.enabledOnly && !entry.enabled) return false;
    const marker = isEngineMarker(entry);
    if (filter.role === "marker" && !marker) return false;
    if (
      filter.role !== "all" &&
      filter.role !== "marker" &&
      (marker || (entry.role ?? "system") !== filter.role)
    ) {
      return false;
    }
    if (filter.position === "relative" && entry.injectionPosition === 1) {
      return false;
    }
    if (filter.position === "inChat" && entry.injectionPosition !== 1) {
      return false;
    }
    if (!needle) return true;
    return (
      entry.name.toLowerCase().includes(needle) ||
      entry.id.toLowerCase().includes(needle) ||
      entry.description.toLowerCase().includes(needle) ||
      entry.content.toLowerCase().includes(needle)
    );
  });
}

/**
 * Sticky-header-safe drag drop-index calculation using measured row Y-bounds
 * instead of `document.elementFromPoint` (which falsely hits `.base-stack--sticky`).
 */
export function resolveDropIndexByPointerY(
  pointerY: number,
  rowRects: ReadonlyArray<{ top: number; bottom: number } | null>,
): number | null {
  let firstValid: number | null = null;
  let lastValid: number | null = null;

  for (let i = 0; i < rowRects.length; i += 1) {
    const rect = rowRects[i];
    if (!rect) continue;
    if (firstValid === null) firstValid = i;
    lastValid = i;
    const midY = (rect.top + rect.bottom) / 2;
    if (pointerY <= midY) {
      return i;
    }
  }
  return lastValid ?? firstValid;
}

/** Sanitize an arbitrary label into a lowercase ASCII filename slug. */
export function sanitizeFilenameSlug(name: string, fallback: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || fallback
  );
}

/**
 * Build a shareable, non-readonly BobbinLoom `PromptPreset` JSON payload from
 * the current Working Prompt Config and active preset metadata.
 */
export function buildExportablePromptPreset(
  activePreset: Pick<PromptPreset, "id" | "name"> | null,
  config: PromptConfig,
): { filename: string; preset: PromptPreset } {
  const name = activePreset?.name?.trim() || "Custom Prompt Preset";
  const normalized = normalizePromptConfigForEditor(config);
  const preset: PromptPreset = {
    id: activePreset?.id || "exported_preset",
    name,
    readonly: false,
    modules: {
      turn: normalized.modules.turn.map((m) => ({ ...m })),
    },
    characterFormat: cloneCharacterFormat(normalized.characterFormat),
    imageGeneration: resolveImageSettings(normalized.imageGeneration),
    squashSystemMessages: normalized.squashSystemMessages ?? true,
    ...(normalized.assistantPrefill !== undefined
      ? { assistantPrefill: normalized.assistantPrefill }
      : {}),
    regexScripts: (normalized.regexScripts ?? []).map((s) => ({
      ...s,
      trimStrings: [...(s.trimStrings ?? [])],
      placement: [...(s.placement ?? [])],
    })),
  };
  return {
    filename: `${sanitizeFilenameSlug(name, "prompt-preset")}.prompt-preset.json`,
    preset,
  };
}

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
