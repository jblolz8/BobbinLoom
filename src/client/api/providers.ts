import { request } from "./client";
import { notifyPresetsUpdated } from "./settings";
import type {
  ImageApiStyle,
  PromptConfig,
  PromptPreset,
  PromptPresetModule,
  ProviderConnection as ProviderConnectionRow,
  ProviderKind,
  RegexScript,
  RegionDirection,
  TextJsonMode,
  TextProviderSource,
} from "../../schemas";
import type {
  AiTaskKey,
  TaskProviderOverrides,
} from "../../schemas/settingsDefaults";
import type { StPresetImportReport } from "../../engine/stPresetImport";
// Type-only, so it is erased at build time and the client bundle never reaches
// `src/server` at runtime. The capability shape is PRODUCED there; hand-copying
// it here is the drift this file already warns about for the connection row.
import type { ProviderModelCapabilities } from "../../server/providerProbes";

/** Re-exported so a consumer can name one model's capability shape without
 *  reaching into the server module itself. */
export type {
  ModelCapabilities,
  ModelStepRange,
  ProviderModelCapabilities,
} from "../../server/providerProbes";

/**
 * A connection as the API returns it: the persisted row with the secret
 * replaced by `hasApiKey` + `apiKeyMasked`.
 *
 * Derived from the schema (`src/schemas`) rather than hand-copied, on purpose.
 * This used to be a second, independent declaration of the same shape and it
 * silently drifted behind the registry — it still declared `activeProviderId`
 * and had no `kind` — which the compiler could not catch, because the server is
 * typed from the schema and the client from this copy. Deriving it means the
 * two can never disagree again. The import is type-only, so it is erased at
 * build time and the client bundle never reaches `src/schemas` at runtime.
 */
export type ProviderConnection = Omit<ProviderConnectionRow, "apiKey"> & {
  hasApiKey: boolean;
  apiKeyMasked: string | null;
};

/**
 * Write shape for create/update. `kind` is required here (the server defaults
 * it, but) the discriminator decides which endpoint the connection may be used
 * for, so it has to be stated at every call site instead of defaulting to text
 * by omission.
 */
export type ProviderConnectionPayload = {
  id?: string;
  kind: ProviderKind;
  label: string;
  baseUrl: string;
  apiKey?: string | null;
  model: string;
  temperature?: number;
  maxTokens?: number;
  contextWindow?: number;
  // ── optional text sampling & response format controls ──
  textSource?: TextProviderSource | null;
  topP?: number | null;
  minP?: number | null;
  topA?: number | null;
  topK?: number | null;
  frequencyPenalty?: number | null;
  presencePenalty?: number | null;
  repetitionPenalty?: number | null;
  stop?: string[] | null;
  jsonMode?: TextJsonMode | null;
  // ── image-only; absent on text rows ──
  /** Dialect for an image connection: `openai` | `venice` | `a1111`
   *  (AUTOMATIC1111 / Forge). The union comes from the schema, so it cannot
   *  drift behind the server. */
  apiStyle?: ImageApiStyle;
  safeMode?: boolean;
  size?: string;
  aspectRatio?: string | null;
  promptProviderId?: string | null;
  stylePreset?: string | null;
  hideWatermark?: boolean;
  variants?: number;
  /** Venice `seed`, sent with every generation. Empty = let the provider pick;
   *  `null` clears a stored seed (the editor's emptied field). */
  seed?: number | null;
  // ── a1111-only sampling controls; absent = the WebUI's own defaults ──
  /** 1–150. Absent means the field is omitted and the WebUI's own default
   *  applies, which is what a user who tuned the WebUI expects. */
  steps?: number | null;
  /** 0–30. */
  cfgScale?: number | null;
  /** Free text: a fork may ship samplers we do not know. The UI offers the
   *  server's own list (`dialectOptions.samplers`) as suggestions only. */
  sampler?: string | null;
  scheduler?: string | null;
  /** Per-connection request timeout in ms (≥1000). Absent = the dialect
   *  default — 10 minutes for a1111, 180 s otherwise. */
  timeoutMs?: number | null;
  // ── a1111-only: Forge Couple regions ──
  /** Give each character in frame its own attention region. Absent = ON; the
   *  regions engage when the extension is installed AND the prompt has 2+
   *  ` | ` groups. `false` turns them off for this connection. */
  regionsEnabled?: boolean;
  /** Which way the regions split. Absent = Horizontal (blocks map left to
   *  right). Case-sensitive: it goes on the wire verbatim. */
  regionDirection?: RegionDirection;
};

/** Registry v2: one active slot per kind, plus the read warnings. */
export type ProviderRegistry = {
  activeTextProviderId: string;
  activeImageProviderId: string;
  /** Unified per-task text-provider override map (ADR-0003). `null`/absent follows active. */
  taskProviders?: Partial<Record<AiTaskKey, string | null>>;
  /** The connection new playthroughs are generated with; null = follow the active one. */
  generationTextProviderId?: string | null;
  chapterTextProviderId?: string | null;
  characterTextProviderId?: string | null;
  tagTextProviderId?: string | null;
  /** Text connection used for `/embeddings`; null/absent = Disabled — Keyword Only. */
  embeddingTextProviderId?: string | null;
  /** Optional embedding model ID override when reusing a chat text connection. */
  embeddingModel?: string | null;
  testPrompt?: string | null;
  connections: ProviderConnection[];
  warnings: string[];
};

export type ConnectionTestResponseResult = {
  ok: boolean;
  status?: number;
  latencyMs?: number;
  reply?: string;
  model?: string;
  usage?: {
    promptTokens?: number;
    completionTokens?: number;
    totalTokens?: number;
  };
  message?: string;
};

export type ConnectionTestResult = {
  ok: boolean;
  status?: number;
  message?: string;
  latencyMs?: number;
};

export type ConnectionModelsResult = {
  ok: boolean;
  models: string[];
  /** Per-model capabilities from the same response (`model_spec.constraints`),
   *  keyed by model id. Always present; an empty map = the listing said nothing
   *  usable, which is never an error. */
  modelSpecs: ProviderModelCapabilities;
  /** a1111 only: the WebUI's own sampler and scheduler names, for the
   *  editor's suggestion lists. Absent when the WebUI did not publish them —
   *  an older build may have no `/sdapi/v1/schedulers` at all — and possibly
   *  partially populated. Never an error.
   *
   *  `forgeCouple` is true only when the WebUI listed the Forge Couple
   *  extension in `/sdapi/v1/script-info`; an absent key means "not detected",
   *  which is what the editor turns into "regions are off". */
  dialectOptions?: {
    samplers?: string[];
    schedulers?: string[];
    forgeCouple?: boolean;
  };
  status?: number;
  message?: string;
  latencyMs?: number;
};

export type PresetModule = PromptPresetModule;

export type PromptModuleSet = {
  turn: PresetModule[];
};

export type PresetSummary = {
  id: string;
  name: string;
  readonly: boolean;
  moduleCount: number;
};

/** Preset-owned image-prompt configuration. Optional on BOTH payloads with no
 *  default: presets and playthrough snapshots written before the image feature
 *  have no block, so read sites fall back to `DEFAULT_IMAGE_GENERATION_SETTINGS`
 *  explicitly (same contract as the server). Declared here — rather than as an
 *  intersection type at the call site — so every consumer of `getPreset` /
 *  `updatePreset` / the prompt-settings snapshot sees the field with no cast. */
export type Preset = PromptPreset;

/** The single global prompt config plus the preset it is backing. `promptConfig`
 *  may carry unsaved edits; "dirty" is computed by comparing it to the backing
 *  preset, never stored. */
export type PromptConfigState = {
  activePresetId: string;
  promptConfig: PromptConfig;
};

const providersUpdatedListeners = new Set<() => void>();

/** Subscribe to provider-registry mutations without window custom events. */
export function onProvidersUpdated(listener: () => void): () => void {
  providersUpdatedListeners.add(listener);
  return () => {
    providersUpdatedListeners.delete(listener);
  };
}

function notifyProvidersUpdated(): void {
  for (const listener of providersUpdatedListeners) {
    listener();
  }
}

export function listProviderConnections(): Promise<ProviderRegistry> {
  return request<ProviderRegistry>("/api/settings/providers");
}

/** Resolve which image connection a request uses: explicit override -> active image slot -> first image connection. */
export function resolveActiveImageConnection(
  registry: ProviderRegistry,
  overrideId?: string,
): ProviderConnection | null {
  const imageConnections = registry.connections.filter(
    (c) => c.kind === "image",
  );
  return (
    (overrideId
      ? imageConnections.find((c) => c.id === overrideId)
      : undefined) ??
    imageConnections.find((c) => c.id === registry.activeImageProviderId) ??
    imageConnections[0] ??
    null
  );
}
export async function createProviderConnection(
  p: ProviderConnectionPayload,
  options?: { notify?: boolean },
): Promise<ProviderConnection> {
  const res = await request<ProviderConnection>("/api/settings/providers", {
    method: "POST",
    body: JSON.stringify(p),
  });
  if (options?.notify !== false) notifyProvidersUpdated();
  return res;
}
export async function updateProviderConnection(
  id: string,
  p: ProviderConnectionPayload,
  options?: { notify?: boolean },
): Promise<ProviderConnection> {
  const res = await request<ProviderConnection>(`/api/settings/providers/${id}`, {
    method: "PUT",
    body: JSON.stringify(p),
  });
  if (options?.notify !== false) notifyProvidersUpdated();
  return res;
}
export async function deleteProviderConnection(
  id: string,
): Promise<ProviderRegistry> {
  const res = await request<ProviderRegistry>(`/api/settings/providers/${id}`, {
    method: "DELETE",
  });
  notifyProvidersUpdated();
  return res;
}
export async function duplicateProviderConnection(
  id: string,
): Promise<ProviderConnection> {
  const res = await request<ProviderConnection>(
    `/api/settings/providers/${id}/duplicate`,
    { method: "POST", body: JSON.stringify({}) },
  );
  notifyProvidersUpdated();
  return res;
}
/** Activating returns the whole registry (registry v2), so the caller can
 *  replace its state in one call instead of activate-then-reload. */
export async function setActiveProviderConnection(
  id: string,
): Promise<ProviderRegistry> {
  const res = await request<ProviderRegistry>(
    `/api/settings/providers/${id}/active`,
    {
      method: "PUT",
      body: JSON.stringify({}),
    },
  );
  notifyProvidersUpdated();
  return res;
}
/** Unified per-task text-provider override writer (ADR-0003). */
export async function setTaskProviderOverrides(
  patch: TaskProviderOverrides,
): Promise<ProviderRegistry> {
  const res = await request<ProviderRegistry>(
    "/api/settings/providers/task-overrides",
    {
      method: "PUT",
      body: JSON.stringify(patch),
    },
  );
  notifyProvidersUpdated();
  return res;
}

export function setChapterTextProvider(
  providerId: string | null,
): Promise<ProviderRegistry> {
  return setTaskProviderOverrides({ chapter: providerId });
}

export function setGenerationTextProvider(
  providerId: string | null,
): Promise<ProviderRegistry> {
  return setTaskProviderOverrides({ generation: providerId });
}

export function setCharacterTextProvider(
  providerId: string | null,
): Promise<ProviderRegistry> {
  return setTaskProviderOverrides({ character: providerId });
}

export function setTagTextProvider(
  providerId: string | null,
): Promise<ProviderRegistry> {
  return setTaskProviderOverrides({ tag: providerId });
}

export async function setEmbeddingTextProvider(
  providerId: string | null,
  model?: string | null,
): Promise<ProviderRegistry> {
  const res = await request<ProviderRegistry>(
    "/api/settings/providers/embedding-provider",
    {
      method: "PUT",
      body: JSON.stringify({
        providerId,
        ...(model !== undefined ? { model } : {}),
      }),
    },
  );
  notifyProvidersUpdated();
  return res;
}

export function testProviderConnection(p: {
  id?: string;
  baseUrl?: string;
  apiKey?: string | null;
  /** Saved `id` wins unless a draft states its own dialect so an unsaved a1111
   *  connection is not tested against `/v1/models`. */
  apiStyle?: ImageApiStyle;
}): Promise<ConnectionTestResult> {
  return request<ConnectionTestResult>("/api/settings/providers/test", {
    method: "POST",
    body: JSON.stringify(p),
  });
}

export function setProviderTestPrompt(
  testPrompt: string | null,
): Promise<ProviderRegistry> {
  return request<ProviderRegistry>("/api/settings/providers/test-prompt", {
    method: "PUT",
    body: JSON.stringify({ testPrompt }),
  });
}

export function testProviderResponse(p: {
  id?: string;
  baseUrl?: string;
  apiKey?: string | null;
  model: string;
  textSource?: TextProviderSource | null;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number | null;
  topP?: number | null;
  minP?: number | null;
  topA?: number | null;
  topK?: number | null;
  frequencyPenalty?: number | null;
  presencePenalty?: number | null;
  repetitionPenalty?: number | null;
  prompt?: string | null;
}): Promise<ConnectionTestResponseResult> {
  return request<ConnectionTestResponseResult>(
    "/api/settings/providers/test-response",
    {
      method: "POST",
      body: JSON.stringify(p),
    },
  );
}
/**
 * Probe `<baseUrl>/models`. `type` narrows the listing on servers that expose
 * more than one model family (`"image"` for image endpoints); it is optional
 * because most OpenAI-compatible text servers ignore it.
 *
 * `apiStyle: "a1111"` switches the probe to the WebUI's own
 * `/sdapi/v1/sd-models` (see `dialectOptions` on the result). A saved `id`
 * uses the STORED style, which always wins.
 */
export function fetchProviderModels(p: {
  id?: string;
  baseUrl?: string;
  apiKey?: string | null;
  type?: "text" | "image";
  apiStyle?: ImageApiStyle;
}): Promise<ConnectionModelsResult> {
  return request<ConnectionModelsResult>("/api/settings/providers/models", {
    method: "POST",
    body: JSON.stringify(p),
  });
}

export type ConnectionStylesResult = {
  ok: boolean;
  styles: string[];
  status?: number;
  message?: string;
  latencyMs?: number;
};

/**
 * Probe `<baseUrl>/image/styles` — the image style list a Venice connection's
 * Style Preset must be chosen from.
 *
 * The endpoint is PUBLIC, so the call needs no key: `baseUrl` may be omitted
 * entirely and the server falls back to the documented host. `id` (a saved
 * connection) wins over `baseUrl` and uses the stored key, which is never sent
 * to the client.
 *
 * The values are CASE-SENSITIVE and title-cased upstream (`Anime`, not
 * `anime`) — a lowercase value is exactly the 400 this control exists to
 * prevent.
 */
export function fetchProviderImageStyles(p: {
  id?: string;
  baseUrl?: string;
  apiKey?: string;
}): Promise<ConnectionStylesResult> {
  return request<ConnectionStylesResult>(
    "/api/settings/providers/image-styles",
    {
      method: "POST",
      body: JSON.stringify(p),
    },
  );
}
export function getProviderApiKey(id: string): Promise<{ apiKey: string }> {
  return request<{ apiKey: string }>(`/api/settings/providers/${id}/key`);
}

export function getPromptConfig(): Promise<PromptConfigState> {
  return request<PromptConfigState>("/api/prompt-config");
}
/** Merge one or more sections into the global config — the other sections are
 *  left untouched. */
export async function patchPromptConfig(
  patch: Partial<PromptConfig>,
): Promise<PromptConfigState> {
  const res = await request<PromptConfigState>("/api/prompt-config", {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
  notifyPresetsUpdated();
  return res;
}
/** Switch to a preset — or reload the CURRENT one — by copying its config over
 *  the global config. The two are one operation: both discard unsaved edits. */
export async function setActivePreset(
  presetId: string,
): Promise<PromptConfigState> {
  const res = await request<PromptConfigState>("/api/prompt-config/active", {
    method: "PUT",
    body: JSON.stringify({ presetId }),
  });
  notifyPresetsUpdated();
  return res;
}

/** Write shape for `updatePreset`. Derived directly from `PromptPreset` so it
 *  cannot drift behind `src/schemas`. */
export type PresetUpdatePayload = Partial<Omit<PromptPreset, "id" | "readonly">>;

export function listPresets(): Promise<PresetSummary[]> {
  return request<PresetSummary[]>("/api/prompt-presets");
}

export function getPreset(id: string): Promise<Preset> {
  return request<Preset>(`/api/prompt-presets/${id}`);
}

export async function createPreset(
  name: string,
  cloneFromId?: string,
): Promise<Preset> {
  const res = await request<Preset>("/api/prompt-presets", {
    method: "POST",
    body: JSON.stringify({ name, cloneFromId }),
  });
  notifyPresetsUpdated();
  return res;
}

export async function updatePreset(
  id: string,
  payload: PresetUpdatePayload,
): Promise<Preset> {
  const res = await request<Preset>(`/api/prompt-presets/${id}`, {
    method: "PUT",
    body: JSON.stringify(payload),
  });
  notifyPresetsUpdated();
  return res;
}

export async function deletePreset(id: string): Promise<void> {
  await request<void>(`/api/prompt-presets/${id}`, { method: "DELETE" });
  notifyPresetsUpdated();
}

export type { StPresetImportReport };

export async function importPromptPreset(
  filename: string,
  contents: unknown,
): Promise<{ preset: Preset; report: StPresetImportReport }> {
  const res = await request<{ preset: Preset; report: StPresetImportReport }>(
    "/api/prompt-presets/import",
    {
      method: "POST",
      body: JSON.stringify({ filename, contents }),
    },
  );
  notifyPresetsUpdated();
  return res;
}

export function getGlobalRegexScripts(): Promise<{ scripts: RegexScript[] }> {
  return request<{ scripts: RegexScript[] }>("/api/settings/regex-scripts");
}

export function saveGlobalRegexScripts(
  scripts: RegexScript[],
): Promise<{ scripts: RegexScript[] }> {
  return request<{ scripts: RegexScript[] }>("/api/settings/regex-scripts", {
    method: "PUT",
    body: JSON.stringify({ scripts }),
  });
}

export function importGlobalRegexScripts(
  contents: unknown,
  replace = false,
): Promise<{
  scripts: RegexScript[];
  importedCount: number;
  skippedCount: number;
}> {
  return request<{
    scripts: RegexScript[];
    importedCount: number;
    skippedCount: number;
  }>("/api/settings/regex-scripts/import", {
    method: "POST",
    body: JSON.stringify({ contents, replace }),
  });
}
