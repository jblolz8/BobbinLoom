/**
 * Pure SillyTavern Chat Completion Preset JSON importer.
 * Maps ST `prompts` + `prompt_order` (`character_id === 100001` fallback `100000` -> last),
 * preserves roles & in-chat depth/order, auto-imports `extensions.regex_scripts`,
 * ignores sampler parameters (Provider Connections keep ownership), and inherits
 * BobbinLoom's `characterFormat` and `imageGeneration` defaults.
 */
import type {
  CharacterFormat,
  ImageGenerationSettings,
  PromptEntryRole,
  PromptPreset,
  PromptPresetModule,
} from "../schemas";
import {
  ENGINE_MARKER_DEFAULTS,
  ENGINE_MARKER_IDS,
  ENGINE_MARKER_ID_SET,
} from "./promptTimeline";
import { parseStRegexArray } from "./regexEngine";

const ST_SAMPLER_KEYS = [
  "temperature",
  "top_p",
  "top_k",
  "top_a",
  "min_p",
  "frequency_penalty",
  "presence_penalty",
  "repetition_penalty",
  "openai_max_context",
  "openai_max_tokens",
  "reasoning_effort",
  "seed",
] as const;

export type StPresetImportReport = {
  presetName: string;
  importedEntries: number;
  enabledEntries: number;
  inChatEntries: number;
  importedRegexScripts: number;
  skippedRegexScripts: number;
  ignoredSamplers: string[];
  hasAssistantPrefill: boolean;
  selectedOrderCharacterId: number | null;
};

type RawStPrompt = {
  identifier?: unknown;
  name?: unknown;
  role?: unknown;
  content?: unknown;
  marker?: unknown;
  enabled?: unknown;
  injection_position?: unknown;
  injection_depth?: unknown;
  injection_order?: unknown;
};

type RawStPromptOrder = {
  character_id?: unknown;
  order?: Array<{ identifier?: unknown; enabled?: unknown }>;
};

function normalizeRole(raw: unknown): PromptEntryRole {
  if (raw === "user" || raw === "assistant" || raw === "system") return raw;
  return "system";
}

function selectPromptOrder(
  rawOrders: unknown,
): {
  characterId: number | null;
  order: Array<{ identifier: string; enabled: boolean }>;
} | null {
  if (!Array.isArray(rawOrders) || rawOrders.length === 0) return null;
  const parsed: Array<{
    characterId: number | null;
    order: Array<{ identifier: string; enabled: boolean }>;
  }> = [];

  for (const item of rawOrders) {
    if (!item || typeof item !== "object") continue;
    const po = item as RawStPromptOrder;
    if (!Array.isArray(po.order)) continue;
    const entries = po.order
      .filter(
        (e): e is { identifier: string; enabled?: unknown } =>
          Boolean(e && typeof e === "object" && typeof e.identifier === "string"),
      )
      .map((e) => ({
        identifier: e.identifier,
        enabled: e.enabled !== false,
      }));
    parsed.push({
      characterId:
        typeof po.character_id === "number" ? po.character_id : null,
      order: entries,
    });
  }

  if (parsed.length === 0) return null;

  // SillyTavern Chat Completion global default is `character_id: 100001` (`openai.js:L689`);
  // fall back to `100000` (PromptManager legacy dummy), then last non-empty entry.
  return (
    parsed.find((p) => p.characterId === 100001) ??
    parsed.find((p) => p.characterId === 100000) ??
    parsed[parsed.length - 1]
  );
}

/**
 * Convert a raw SillyTavern Chat Completion preset JSON object into a BobbinLoom `PromptPreset`.
 */
export function importSillyTavernPreset(
  rawJson: unknown,
  fallbackName: string,
  options?: {
    id?: string;
    characterFormat?: CharacterFormat;
    imageGeneration?: ImageGenerationSettings;
    regexIdGenerator?: () => string;
  },
): { preset: PromptPreset; report: StPresetImportReport } {
  if (!rawJson || typeof rawJson !== "object" || Array.isArray(rawJson)) {
    throw new Error("Invalid SillyTavern preset: expected a JSON object.");
  }

  const raw = rawJson as Record<string, unknown>;
  if (!Array.isArray(raw.prompts)) {
    throw new Error(
      'Invalid SillyTavern preset: missing "prompts" array. (If this is a Regex Suite JSON array, import it under Settings → Regex.)',
    );
  }

  const promptsById = new Map<string, RawStPrompt>();
  const rawPromptsList: RawStPrompt[] = [];
  for (const item of raw.prompts) {
    if (!item || typeof item !== "object") continue;
    const p = item as RawStPrompt;
    if (typeof p.identifier === "string" && p.identifier.trim().length > 0) {
      promptsById.set(p.identifier, p);
      rawPromptsList.push(p);
    }
  }

  const selectedOrder = selectPromptOrder(raw.prompt_order);
  const orderedModules: PromptPresetModule[] = [];
  const seenIds = new Set<string>();
  let orderCounter = 1;

  const pushPrompt = (p: RawStPrompt, enabled: boolean) => {
    const id = String(p.identifier);
    if (seenIds.has(id)) return;
    seenIds.add(id);

    const isMarker = Boolean(p.marker) || ENGINE_MARKER_ID_SET.has(id);
    const injectionPosition: 0 | 1 = p.injection_position === 1 ? 1 : 0;
    const injectionDepth =
      typeof p.injection_depth === "number" && Number.isFinite(p.injection_depth)
        ? Math.max(0, Math.trunc(p.injection_depth))
        : 4;
    const injectionOrder =
      typeof p.injection_order === "number" && Number.isFinite(p.injection_order)
        ? Math.trunc(p.injection_order)
        : 100;

    orderedModules.push({
      id,
      name:
        typeof p.name === "string" && p.name.trim().length > 0
          ? p.name.trim()
          : id,
      description: isMarker
        ? (ENGINE_MARKER_DEFAULTS[id as keyof typeof ENGINE_MARKER_DEFAULTS]
            ?.description ?? "SillyTavern marker slot.")
        : "",
      content: typeof p.content === "string" ? p.content : "",
      order: orderCounter++,
      enabled,
      role: normalizeRole(p.role),
      ...(isMarker ? { marker: true } : {}),
      injectionPosition,
      ...(injectionPosition === 1 ? { injectionDepth, injectionOrder } : {}),
    });
  };

  if (selectedOrder) {
    for (const item of selectedOrder.order) {
      const p = promptsById.get(item.identifier);
      if (!p) continue;
      pushPrompt(p, item.enabled);
    }
    // Preserve any prompts defined in `prompts[]` but omitted from `prompt_order` as disabled.
    for (const p of rawPromptsList) {
      if (typeof p.identifier === "string" && !seenIds.has(p.identifier)) {
        pushPrompt(p, false);
      }
    }
  } else {
    for (const p of rawPromptsList) {
      pushPrompt(p, p.enabled !== false);
    }
  }

  // Ensure BobbinLoom's required Engine Markers exist on the timeline.
  const ensureMarker = (id: keyof typeof ENGINE_MARKER_DEFAULTS) => {
    if (seenIds.has(id)) return;
    seenIds.add(id);
    orderedModules.push({
      id,
      name: ENGINE_MARKER_DEFAULTS[id].name,
      description: ENGINE_MARKER_DEFAULTS[id].description,
      content: "",
      order: orderCounter++,
      enabled: true,
      role: "system",
      marker: true,
      injectionPosition: 0,
    });
  };

  ensureMarker(ENGINE_MARKER_IDS.CHAT_HISTORY);
  ensureMarker(ENGINE_MARKER_IDS.WORLD_RUNTIME_STATE);
  ensureMarker(ENGINE_MARKER_IDS.OUTPUT_FORMAT);

  // Extract optional bundled `extensions.regex_scripts`
  const extensions =
    raw.extensions && typeof raw.extensions === "object"
      ? (raw.extensions as Record<string, unknown>)
      : undefined;
  const regexParsed = parseStRegexArray(
    extensions?.regex_scripts,
    options?.regexIdGenerator,
  );

  const ignoredSamplers = ST_SAMPLER_KEYS.filter(
    (key) => raw[key] !== undefined,
  );

  const assistantPrefill =
    typeof raw.assistant_prefill === "string" &&
    raw.assistant_prefill.trim().length > 0
      ? raw.assistant_prefill
      : undefined;

  const squashSystemMessages =
    typeof raw.squash_system_messages === "boolean"
      ? raw.squash_system_messages
      : undefined;

  const presetName = fallbackName.replace(/\.json$/i, "").trim() || "Imported ST Preset";
  const preset: PromptPreset = {
    id:
      options?.id ??
      `preset_${Math.random().toString(36).slice(2, 10)}_${Date.now()}`,
    name: presetName,
    readonly: false,
    modules: { turn: orderedModules },
    ...(options?.characterFormat
      ? { characterFormat: structuredClone(options.characterFormat) }
      : {}),
    ...(options?.imageGeneration
      ? { imageGeneration: structuredClone(options.imageGeneration) }
      : {}),
    ...(squashSystemMessages !== undefined ? { squashSystemMessages } : {}),
    ...(assistantPrefill !== undefined ? { assistantPrefill } : {}),
    ...(regexParsed.scripts.length > 0
      ? { regexScripts: regexParsed.scripts }
      : {}),
  };

  return {
    preset,
    report: {
      presetName,
      importedEntries: orderedModules.length,
      enabledEntries: orderedModules.filter((m) => m.enabled).length,
      inChatEntries: orderedModules.filter((m) => m.injectionPosition === 1)
        .length,
      importedRegexScripts: regexParsed.scripts.length,
      skippedRegexScripts: regexParsed.skipped,
      ignoredSamplers: [...ignoredSamplers],
      hasAssistantPrefill: Boolean(assistantPrefill),
      selectedOrderCharacterId: selectedOrder?.characterId ?? null,
    },
  };
}
