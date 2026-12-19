import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type {
  ImageApiStyle,
  ProviderConnection,
  ProviderKind,
  ProviderRegistryFile,
  RegionDirection,
  TextJsonMode,
  TextProviderSource,
} from "../schemas";
import {
  ProviderConnectionSchema,
  ProviderRegistryFileSchema,
} from "../schemas";
import {
  AI_TASK_KEYS,
  type AiTaskKey,
  type TaskProviderOverrides,
} from "../schemas/settingsDefaults";
import { decryptApiKey, encryptApiKey, loadOrCreateVaultKey } from "./keyVault";
import { atomicWriteJson, backupFile, quarantineFile } from "./persistence";
import type { PublicProviderConnection } from "./providerConfig";
import { maskApiKey, normalizeImageBaseUrl } from "./providerConfig";

export type ProviderRegistry = {
  activeTextProviderId: string;
  activeImageProviderId: string;
  /** Unified per-task text-provider override map (ADR-0003). `null`/absent follows
   *  `activeTextProviderId`. */
  taskProviders: Partial<Record<AiTaskKey, string | null>>;
  /** Legacy top-level projections mirrored from `taskProviders` for API/test back-compat. */
  generationTextProviderId?: string | null;
  chapterTextProviderId?: string | null;
  characterTextProviderId?: string | null;
  tagTextProviderId?: string | null;
  /** Text connection used for `/embeddings`. `null` or absent explicitly means
   *  **Disabled — Keyword Only** (never falls back to `activeTextProviderId`). */
  embeddingTextProviderId?: string | null;
  /** Optional embedding model ID override sent to `/embeddings` when reusing a
   *  chat text connection. Blank/null uses the selected connection's own model. */
  embeddingModel?: string | null;
  /** Global prompt used by "Test response" across all text connections; null/absent uses DEFAULT_PROVIDER_TEST_PROMPT. */
  testPrompt?: string | null;
  connections: ProviderConnection[];
};

export type PublicProviderRegistry = Omit<ProviderRegistry, "connections"> & {
  connections: PublicProviderConnection[];
  warnings: string[];
};

export class ProviderRegistryError extends Error {
  readonly statusCode: 404 | 409;

  constructor(message: string, statusCode: 404 | 409) {
    super(message);
    this.name = "ProviderRegistryError";
    this.statusCode = statusCode;
  }
}

export function providerNotFoundError(id: string): ProviderRegistryError {
  return new ProviderRegistryError(`Provider not found: ${id}`, 404);
}

export function providerConflictError(id: string): ProviderRegistryError {
  return new ProviderRegistryError(`Provider id already exists: ${id}`, 409);
}

/** createConnection/updateConnection input: the shared connection fields plus
 *  the registry-v2 `kind` discriminator and the image-only fields.
 *  `apiKey` optional (blank keeps existing; null clears). `temperature`/
 *  `maxTokens`/`contextWindow` optional (the registry defaults them at runtime).
 *  `id` is derived from the label; `readonly` is server-owned. */
export type ProviderConnectionDraft = {
  id?: string;
  label: string;
  baseUrl: string;
  model: string;
  apiKey?: string | null;
  temperature?: number;
  maxTokens?: number;
  contextWindow?: number;
  timeoutMs?: number | null;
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
  kind?: ProviderKind;
  apiStyle?: ImageApiStyle;
  safeMode?: boolean;
  size?: string;
  aspectRatio?: string | null;
  promptProviderId?: string | null;
  stylePreset?: string | null;
  hideWatermark?: boolean;
  variants?: number;
  /** `null` clears the stored seed (the editor's empty field), the same
   *  convention `apiKey` uses — an absent key cannot overwrite a stored value. */
  seed?: number | null;
  // ── a1111-only sampling controls; absent = the WebUI's own defaults ──
  steps?: number | null;
  cfgScale?: number | null;
  sampler?: string | null;
  scheduler?: string | null;
  // ── a1111-only: Forge Couple regions (absent = on, Horizontal) ──
  regionsEnabled?: boolean;
  regionDirection?: RegionDirection;
};

/** Connections of one kind, and the active one among them. The kind filter is
 *  mandatory — the old `?? connections[0]` fallback would hand a text turn an
 *  image endpoint (and vice versa). */
export function activeConnectionOfKind(
  reg: ProviderRegistry,
  kind: ProviderKind,
): ProviderConnection | null {
  const of = reg.connections.filter((c) => c.kind === kind);
  const wanted =
    kind === "text" ? reg.activeTextProviderId : reg.activeImageProviderId;
  return of.find((c) => c.id === wanted) ?? of[0] ?? null;
}

function registryPath(dir: string): string {
  return join(dir, "providers.json");
}

/** Decrypt stored api keys into memory; unreadable keys are dropped. */
function decryptConnections(
  connections: ProviderConnection[],
  vaultKey: Buffer,
): ProviderConnection[] {
  return connections.map((c) => {
    if (!c.apiKey) return c;
    const decrypted = decryptApiKey(c.apiKey, vaultKey);
    return { ...c, apiKey: decrypted ?? undefined };
  });
}

type ReadResult = { registry: ProviderRegistry | null; warnings: string[] };

/** v1 (and bare v0) → v2: `activeProviderId` splits into activeTextProviderId
 *  plus an empty activeImageProviderId, and every connection is stamped
 *  `kind: "text"` (an explicit kind wins). Archived to .bak, like the v0 path. */
function migrateToV2(raw: Record<string, unknown>): Record<string, unknown> {
  const connections = Array.isArray(raw.connections) ? raw.connections : [];
  return {
    schemaVersion: 2,
    activeTextProviderId:
      typeof raw.activeTextProviderId === "string"
        ? raw.activeTextProviderId
        : typeof raw.activeProviderId === "string"
          ? raw.activeProviderId
          : "",
    activeImageProviderId:
      typeof raw.activeImageProviderId === "string"
        ? raw.activeImageProviderId
        : "",
    // A v1 file cannot carry this preference, but a hand-edited or downgraded file might:
    // pass it through rather than silently dropping the user's choice.
    ...(typeof raw.generationTextProviderId === "string" ||
    raw.generationTextProviderId === null
      ? { generationTextProviderId: raw.generationTextProviderId }
      : {}),
    ...(typeof raw.chapterTextProviderId === "string" ||
    raw.chapterTextProviderId === null
      ? { chapterTextProviderId: raw.chapterTextProviderId }
      : {}),
    ...(typeof raw.characterTextProviderId === "string" ||
    raw.characterTextProviderId === null
      ? { characterTextProviderId: raw.characterTextProviderId }
      : {}),
    ...(typeof raw.tagTextProviderId === "string" ||
    raw.tagTextProviderId === null
      ? { tagTextProviderId: raw.tagTextProviderId }
      : {}),
    ...(typeof raw.embeddingTextProviderId === "string" ||
    raw.embeddingTextProviderId === null
      ? { embeddingTextProviderId: raw.embeddingTextProviderId }
      : {}),
    ...(typeof raw.embeddingModel === "string" || raw.embeddingModel === null
      ? { embeddingModel: raw.embeddingModel }
      : {}),
    connections: connections.map((c) =>
      c && typeof c === "object" && !Array.isArray(c)
        ? { kind: "text", ...(c as Record<string, unknown>) }
        : c,
    ),
  };
}

function normalizeTaskProviders(source: {
  taskProviders?: Partial<Record<AiTaskKey, string | null>> | null;
  generationTextProviderId?: string | null;
  chapterTextProviderId?: string | null;
  characterTextProviderId?: string | null;
  tagTextProviderId?: string | null;
}): Partial<Record<AiTaskKey, string | null>> {
  const rawMap =
    source.taskProviders && typeof source.taskProviders === "object"
      ? source.taskProviders
      : {};
  const legacy: Partial<Record<AiTaskKey, string | null | undefined>> = {
    generation: source.generationTextProviderId,
    chapter: source.chapterTextProviderId,
    character: source.characterTextProviderId,
    tag: source.tagTextProviderId,
  };
  const out: Partial<Record<AiTaskKey, string | null>> = {};
  for (const key of AI_TASK_KEYS) {
    const val = rawMap[key] !== undefined ? rawMap[key] : legacy[key];
    if (typeof val === "string" && val.trim()) {
      out[key] = val.trim();
    } else if (val === null) {
      out[key] = null;
    }
  }
  return out;
}

function withTaskProviderMirrors(
  taskProviders: Partial<Record<AiTaskKey, string | null>>,
): Pick<
  ProviderRegistry,
  | "taskProviders"
  | "generationTextProviderId"
  | "chapterTextProviderId"
  | "characterTextProviderId"
  | "tagTextProviderId"
> {
  return {
    taskProviders,
    generationTextProviderId: taskProviders.generation ?? null,
    chapterTextProviderId: taskProviders.chapter ?? null,
    characterTextProviderId: taskProviders.character ?? null,
    tagTextProviderId: taskProviders.tag ?? null,
  };
}

/** Read + validate the registry file. Three-tier contract (same as the
 *  character store):
 *  - unparseable JSON  → quarantine to .bak, warn, treat as missing;
 *  - schema-invalid    → per-connection salvage (valid kept, invalid dropped),
 *                        archive original to .bak, write the cleaned file;
 *  - valid v0/v1       → migrate to the v2 shape (two active slots + per-row
 *                        kind), archive original to .bak.
 *  Keys are persisted still-sealed; the returned registry is decrypted. */
function readRegistry(dir: string): ReadResult {
  const path = registryPath(dir);
  const warnings: string[] = [];
  if (!existsSync(path)) return { registry: null, warnings };

  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    const backup = quarantineFile(path, "registry unreadable");
    const label = backup ? `quarantined to ${backup}` : "quarantine failed";
    warnings.push(
      `providers.json was unreadable (${label}) — starting with an empty registry.`,
    );
    console.warn(`[providers] unreadable — ${label}`);
    return { registry: null, warnings };
  }

  const file = ProviderRegistryFileSchema.safeParse(raw);
  if (file.success) {
    const rawObj = (raw ?? {}) as Record<string, unknown>;
    // v0 has no schemaVersion; v1 has schemaVersion 1 + activeProviderId. Both
    // parse "successfully" under the v2 schema (the unknown key is stripped and
    // activeTextProviderId defaults to ""), which would SILENTLY lose the active
    // id — so migrate from the RAW object, never from the parse output. A v2
    // file (schemaVersion 2 + the slot present) passes straight through.
    if (
      rawObj.schemaVersion !== 2 ||
      typeof rawObj.activeTextProviderId !== "string"
    ) {
      const backup = backupFile(path);
      const migrated = migrateToV2(rawObj);
      atomicWriteJson(path, migrated);
      warnings.push(
        `providers.json migrated to the versioned format (previous file archived to ${backup ?? "?"}).`,
      );
      console.warn(`[providers] → v2; archived ${backup ?? "?"}`);
      // Re-parse what we just wrote so the returned registry is validated + typed.
      const parsed = ProviderRegistryFileSchema.parse(migrated);
      const vaultKey = loadOrCreateVaultKey(dir);
      const taskProviders = normalizeTaskProviders(parsed);
      return {
        registry: {
          activeTextProviderId: parsed.activeTextProviderId,
          activeImageProviderId: parsed.activeImageProviderId,
          ...withTaskProviderMirrors(taskProviders),
          embeddingTextProviderId: parsed.embeddingTextProviderId ?? null,
          embeddingModel: parsed.embeddingModel ?? null,
          testPrompt: parsed.testPrompt ?? null,
          connections: decryptConnections(parsed.connections, vaultKey),
        },
        warnings,
      };
    }
    const vaultKey = loadOrCreateVaultKey(dir);
    const taskProviders = normalizeTaskProviders(file.data);
    return {
      registry: {
        activeTextProviderId: file.data.activeTextProviderId,
        activeImageProviderId: file.data.activeImageProviderId,
        ...withTaskProviderMirrors(taskProviders),
        embeddingTextProviderId: file.data.embeddingTextProviderId ?? null,
        embeddingModel: file.data.embeddingModel ?? null,
        testPrompt: file.data.testPrompt ?? null,
        connections: decryptConnections(file.data.connections, vaultKey),
      },
      warnings,
    };
  }

  // Schema-invalid but parseable — salvage valid connections.
  const rawObj = (raw ?? {}) as Record<string, unknown>;
  const rawConns = Array.isArray(rawObj.connections)
    ? (rawObj.connections as unknown[])
    : [];
  const kept: ProviderConnection[] = [];
  let dropped = 0;
  for (const c of rawConns) {
    const parsed = ProviderConnectionSchema.safeParse(c);
    if (parsed.success) kept.push(parsed.data);
    else dropped += 1;
  }
  const rawActive =
    typeof rawObj.activeTextProviderId === "string"
      ? rawObj.activeTextProviderId
      : typeof rawObj.activeProviderId === "string"
        ? rawObj.activeProviderId
        : "";
  const rawActiveImage =
    typeof rawObj.activeImageProviderId === "string"
      ? rawObj.activeImageProviderId
      : "";
  const keptText = kept.filter((c) => c.kind === "text");
  const keptImage = kept.filter((c) => c.kind === "image");
  const salvagedTaskProviders = normalizeTaskProviders({
    taskProviders:
      rawObj.taskProviders &&
      typeof rawObj.taskProviders === "object" &&
      !Array.isArray(rawObj.taskProviders)
        ? (rawObj.taskProviders as Partial<Record<AiTaskKey, string | null>>)
        : undefined,
    generationTextProviderId:
      typeof rawObj.generationTextProviderId === "string" ||
      rawObj.generationTextProviderId === null
        ? rawObj.generationTextProviderId
        : null,
    chapterTextProviderId:
      typeof rawObj.chapterTextProviderId === "string" ||
      rawObj.chapterTextProviderId === null
        ? rawObj.chapterTextProviderId
        : null,
    characterTextProviderId:
      typeof rawObj.characterTextProviderId === "string" ||
      rawObj.characterTextProviderId === null
        ? rawObj.characterTextProviderId
        : null,
    tagTextProviderId:
      typeof rawObj.tagTextProviderId === "string" ||
      rawObj.tagTextProviderId === null
        ? rawObj.tagTextProviderId
        : null,
  });
  const salvaged: ProviderRegistry = {
    activeTextProviderId: keptText.some((c) => c.id === rawActive)
      ? rawActive
      : (keptText[0]?.id ?? ""),
    activeImageProviderId: keptImage.some((c) => c.id === rawActiveImage)
      ? rawActiveImage
      : (keptImage[0]?.id ?? ""),
    ...withTaskProviderMirrors(salvagedTaskProviders),
    embeddingTextProviderId:
      typeof rawObj.embeddingTextProviderId === "string" ||
      rawObj.embeddingTextProviderId === null
        ? rawObj.embeddingTextProviderId
        : null,
    embeddingModel:
      typeof rawObj.embeddingModel === "string" ||
      rawObj.embeddingModel === null
        ? rawObj.embeddingModel
        : null,
    testPrompt:
      typeof rawObj.testPrompt === "string" || rawObj.testPrompt === null
        ? rawObj.testPrompt
        : null,
    connections: kept, // ProviderConnectionSchema now defaults every kept row to kind: "text"
  };
  const backup = backupFile(path);
  const sealed: ProviderRegistryFile = { schemaVersion: 2, ...salvaged };
  atomicWriteJson(path, sealed);
  warnings.push(
    dropped > 0
      ? `providers.json had ${dropped} invalid connection${dropped === 1 ? "" : "s"} — dropped; the ${kept.length} valid one${kept.length === 1 ? "" : "s"} were kept (original archived to ${backup ?? "?"}).`
      : `providers.json was invalid — the readable connections were recovered (original archived to ${backup ?? "?"}).`,
  );
  console.warn(
    `[providers] salvaged ${kept.length} connection(s), dropped ${dropped}; archived ${backup ?? "?"}`,
  );
  const vaultKey = loadOrCreateVaultKey(dir);
  return {
    registry: {
      activeTextProviderId: salvaged.activeTextProviderId,
      activeImageProviderId: salvaged.activeImageProviderId,
      ...withTaskProviderMirrors(salvaged.taskProviders),
      embeddingTextProviderId: salvaged.embeddingTextProviderId ?? null,
      embeddingModel: salvaged.embeddingModel ?? null,
      testPrompt: salvaged.testPrompt ?? null,
      connections: decryptConnections(salvaged.connections, vaultKey),
    },
    warnings,
  };
}

function writeRegistry(dir: string, reg: ProviderRegistry): void {
  mkdirSync(dir, { recursive: true });
  const vaultKey = loadOrCreateVaultKey(dir);
  const taskProviders = normalizeTaskProviders(reg);
  const sealed: ProviderRegistryFile = {
    schemaVersion: 2,
    activeTextProviderId: reg.activeTextProviderId,
    activeImageProviderId: reg.activeImageProviderId,
    taskProviders,
    generationTextProviderId: taskProviders.generation ?? null,
    chapterTextProviderId: taskProviders.chapter ?? null,
    characterTextProviderId: taskProviders.character ?? null,
    tagTextProviderId: taskProviders.tag ?? null,
    embeddingTextProviderId: reg.embeddingTextProviderId ?? null,
    embeddingModel: reg.embeddingModel ?? null,
    testPrompt: reg.testPrompt ?? null,
    connections: reg.connections.map((c) =>
      c.apiKey ? { ...c, apiKey: encryptApiKey(c.apiKey, vaultKey) } : c,
    ),
  };
  atomicWriteJson(registryPath(dir), sealed);
}

/** Fresh installs start with an EMPTY registry — no built-in connections are
 *  auto-seeded. Users add their own via the UI. (Only called when no
 *  providers.json exists yet, or after a quarantine.) */
export function seedRegistry(dir: string): ProviderRegistry {
  const reg: ProviderRegistry = {
    activeTextProviderId: "",
    activeImageProviderId: "",
    ...withTaskProviderMirrors({}),
    embeddingTextProviderId: null,
    embeddingModel: null,
    testPrompt: null,
    connections: [],
  };
  writeRegistry(dir, reg);
  return reg;
}

/** Read the persisted registry, or seed an empty one when missing/corrupt. */
export function getRegistry(dir: string): ProviderRegistry {
  return readRegistry(dir).registry ?? seedRegistry(dir);
}

export function toPublicConnection(
  c: ProviderConnection,
): PublicProviderConnection {
  const { apiKey, ...rest } = c;
  return {
    ...rest,
    hasApiKey: Boolean(apiKey),
    apiKeyMasked: maskApiKey(apiKey),
  };
}

function toPublicRegistry(
  reg: ProviderRegistry,
  warnings: string[] = [],
): PublicProviderRegistry {
  const taskProviders = normalizeTaskProviders(reg);
  return {
    activeTextProviderId: reg.activeTextProviderId,
    activeImageProviderId: reg.activeImageProviderId,
    ...withTaskProviderMirrors(taskProviders),
    embeddingTextProviderId: reg.embeddingTextProviderId ?? null,
    embeddingModel: reg.embeddingModel ?? null,
    testPrompt: reg.testPrompt ?? null,
    connections: reg.connections.map(toPublicConnection),
    warnings,
  };
}

export function listConnections(dir: string): PublicProviderRegistry {
  const { registry, warnings } = readRegistry(dir);
  const reg = registry ?? seedRegistry(dir);
  return toPublicRegistry(reg, warnings);
}

export function createConnection(
  dir: string,
  input: ProviderConnectionDraft,
): PublicProviderConnection {
  const reg = getRegistry(dir);
  const id =
    (input.id?.trim() || input.label)
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "_") || `conn_${Date.now()}`;
  if (reg.connections.some((c) => c.id === id))
    throw providerConflictError(id);
  const kind: ProviderKind = input.kind ?? "text";
  const now = new Date().toISOString();
  const conn: ProviderConnection = {
    id,
    label: input.label,
    // Style-aware: an a1111 connection is served from the WebUI ROOT, so it
    // must NOT gain the OpenAI-style /v1 segment at write time (every request
    // would then become /v1/sdapi/v1/...). Everything else is unchanged.
    baseUrl: normalizeImageBaseUrl(input.baseUrl, input.apiStyle),
    model: input.model,
    temperature: input.temperature ?? 0.8,
    maxTokens: input.maxTokens ?? 1200,
    contextWindow: input.contextWindow ?? 32768,
    textSource: input.textSource ?? undefined,
    topP: input.topP ?? undefined,
    minP: input.minP ?? undefined,
    topA: input.topA ?? undefined,
    topK: input.topK ?? undefined,
    frequencyPenalty: input.frequencyPenalty ?? undefined,
    presencePenalty: input.presencePenalty ?? undefined,
    repetitionPenalty: input.repetitionPenalty ?? undefined,
    stop: input.stop && input.stop.length > 0 ? input.stop : undefined,
    jsonMode: input.jsonMode ?? undefined,
    kind,
    // image-only fields — copied straight off the input when the caller sent them
    apiStyle: input.apiStyle,
    safeMode: input.safeMode,
    size: input.size,
    aspectRatio: input.aspectRatio ?? undefined,
    promptProviderId: input.promptProviderId,
    stylePreset: input.stylePreset ?? undefined,
    hideWatermark: input.hideWatermark,
    variants: input.variants,
    // Never a null on disk: null is only the write-side "clear" signal.
    seed: input.seed ?? undefined,
    // a1111-only; absent fields stay absent so the WebUI keeps its own defaults
    steps: input.steps ?? undefined,
    cfgScale: input.cfgScale ?? undefined,
    sampler: input.sampler ?? undefined,
    scheduler: input.scheduler ?? undefined,
    timeoutMs: input.timeoutMs ?? undefined,
    // Forge Couple regions. `undefined` is meaningful here: an absent
    // regionsEnabled means ON, and an absent direction means Horizontal — the
    // adapter (not this row) owns those defaults.
    regionsEnabled: input.regionsEnabled,
    regionDirection: input.regionDirection,
    createdAt: now,
    updatedAt: now,
  };
  if (typeof input.apiKey === "string" && input.apiKey.trim())
    conn.apiKey = input.apiKey.trim();
  reg.connections.push(conn);
  // Auto-activate only when THIS kind has no active connection yet — adding a
  // text connection must never steal (or be stolen by) the image slot.
  const activeKey =
    kind === "text" ? "activeTextProviderId" : "activeImageProviderId";
  if (
    !reg.connections.some((c) => c.kind === kind && c.id === reg[activeKey])
  ) {
    reg[activeKey] = id;
    conn.lastActiveAt = now;
  }
  writeRegistry(dir, reg);
  return toPublicConnection(conn);
}

export function updateConnection(
  dir: string,
  id: string,
  input: ProviderConnectionDraft,
): PublicProviderConnection {
  const reg = getRegistry(dir);
  const idx = reg.connections.findIndex((c) => c.id === id);
  if (idx === -1) throw providerNotFoundError(id);
  const cur = reg.connections[idx];
  // `seed`, `timeoutMs` and optional text sampling fields are pulled OUT of the
  // spread: null is the write-side "clear" signal and must never reach the
  // persisted row.
  const {
    apiKey,
    aspectRatio,
    stylePreset,
    steps,
    cfgScale,
    sampler,
    scheduler,
    seed,
    timeoutMs,
    textSource,
    topP,
    minP,
    topA,
    topK,
    frequencyPenalty,
    presencePenalty,
    repetitionPenalty,
    stop,
    jsonMode,
    ...rest
  } = input;
  const next: ProviderConnection = {
    ...cur,
    ...rest,
    id: cur.id, // id is server-owned (derived from the label at create time)
    // The style may be only STORED (an editor PUT that resends the base URL but
    // not the style), so the current row's style is the fallback — otherwise an
    // a1111 row would silently acquire a /v1 suffix on an unrelated edit.
    baseUrl:
      input.baseUrl !== undefined
        ? normalizeImageBaseUrl(input.baseUrl, input.apiStyle ?? cur.apiStyle)
        : cur.baseUrl,
  };
  if (apiKey === null) delete next.apiKey;
  else if (typeof apiKey === "string" && apiKey.trim().length > 0)
    next.apiKey = apiKey.trim();
  if (aspectRatio === null || aspectRatio === "") delete next.aspectRatio;
  else if (aspectRatio !== undefined) next.aspectRatio = aspectRatio;
  if (stylePreset === null || stylePreset === "") delete next.stylePreset;
  else if (stylePreset !== undefined) next.stylePreset = stylePreset;
  if (steps === null) delete next.steps;
  else if (steps !== undefined) next.steps = steps;
  if (cfgScale === null) delete next.cfgScale;
  else if (cfgScale !== undefined) next.cfgScale = cfgScale;
  if (sampler === null || sampler === "") delete next.sampler;
  else if (sampler !== undefined) next.sampler = sampler;
  if (scheduler === null || scheduler === "") delete next.scheduler;
  else if (scheduler !== undefined) next.scheduler = scheduler;
  // null clears a stored seed — an absent field cannot overwrite one, so the
  // editor's emptied Seed box has no other way to go back to a random seed.
  if (seed === null) delete next.seed;
  else if (seed !== undefined) next.seed = seed;
  if (timeoutMs === null) delete next.timeoutMs;
  else if (timeoutMs !== undefined) next.timeoutMs = timeoutMs;
  if (textSource === null) delete next.textSource;
  else if (textSource !== undefined) next.textSource = textSource;
  if (topP === null) delete next.topP;
  else if (topP !== undefined) next.topP = topP;
  if (minP === null) delete next.minP;
  else if (minP !== undefined) next.minP = minP;
  if (topA === null) delete next.topA;
  else if (topA !== undefined) next.topA = topA;
  if (topK === null) delete next.topK;
  else if (topK !== undefined) next.topK = topK;
  if (frequencyPenalty === null) delete next.frequencyPenalty;
  else if (frequencyPenalty !== undefined)
    next.frequencyPenalty = frequencyPenalty;
  if (presencePenalty === null) delete next.presencePenalty;
  else if (presencePenalty !== undefined)
    next.presencePenalty = presencePenalty;
  if (repetitionPenalty === null) delete next.repetitionPenalty;
  else if (repetitionPenalty !== undefined)
    next.repetitionPenalty = repetitionPenalty;
  if (stop === null || (Array.isArray(stop) && stop.length === 0))
    delete next.stop;
  else if (stop !== undefined) next.stop = stop;
  if (jsonMode === null) delete next.jsonMode;
  else if (jsonMode !== undefined) next.jsonMode = jsonMode;
  next.updatedAt = new Date().toISOString();
  reg.connections[idx] = next;
  if (next.kind !== "text" && reg.activeTextProviderId === id) {
    reg.activeTextProviderId = "";
  }
  if (next.kind !== "image" && reg.activeImageProviderId === id) {
    reg.activeImageProviderId = "";
  }
  writeRegistry(dir, reg);
  return toPublicConnection(next);
}

export function duplicateConnection(
  dir: string,
  id: string,
): PublicProviderConnection {
  const reg = getRegistry(dir);
  const source = reg.connections.find((c) => c.id === id);
  if (!source) throw providerNotFoundError(id);

  const baseId = `${source.id}_copy`;
  let newId = baseId;
  let n = 2;
  while (reg.connections.some((c) => c.id === newId)) {
    newId = `${baseId}_${n}`;
    n += 1;
  }

  const now = new Date().toISOString();
  const copy: ProviderConnection = {
    ...source, // carries apiKey + headers server-side
    id: newId,
    label: `${source.label} (copy)`,
    readonly: false, // the copy is always editable
    createdAt: now,
    updatedAt: now,
  };
  reg.connections.push(copy);
  writeRegistry(dir, reg);
  return toPublicConnection(copy);
}

export function deleteConnection(
  dir: string,
  id: string,
): PublicProviderRegistry {
  const reg = getRegistry(dir);
  if (!reg.connections.some((c) => c.id === id))
    throw providerNotFoundError(id);
  reg.connections = reg.connections.filter((c) => c.id !== id);
  // Deleting the active connection is allowed — the app falls back to the mock
  // provider until another connection is added (createConnection re-activates).
  // Only the slot this id occupied clears: never promote the other kind.
  if (reg.activeTextProviderId === id) reg.activeTextProviderId = "";
  if (reg.activeImageProviderId === id) reg.activeImageProviderId = "";
  const nextTaskProviders = normalizeTaskProviders(reg);
  for (const key of AI_TASK_KEYS) {
    if (nextTaskProviders[key] === id) {
      nextTaskProviders[key] = null;
    }
  }
  Object.assign(reg, withTaskProviderMirrors(nextTaskProviders));
  if (reg.embeddingTextProviderId === id) {
    reg.embeddingTextProviderId = null;
  }
  for (const conn of reg.connections) {
    if (conn.promptProviderId === id) {
      conn.promptProviderId = null;
    }
  }
  writeRegistry(dir, reg);
  return toPublicRegistry(reg);
}

/** Activate a connection in the slot matching its KIND (a text connection can
 *  never take the image slot). Returns the full public registry so the client
 *  can replace its state in one call instead of activate-then-reload. */
export function setActiveConnection(
  dir: string,
  id: string,
): PublicProviderRegistry {
  const reg = getRegistry(dir);
  const conn = reg.connections.find((c) => c.id === id);
  if (!conn) throw providerNotFoundError(id);
  if (conn.kind === "image") {
    reg.activeImageProviderId = id;
  } else {
    reg.activeTextProviderId = id;
  }
  conn.lastActiveAt = new Date().toISOString();
  writeRegistry(dir, reg);
  return toPublicRegistry(reg);
}

/** Unified setter for per-task text-provider overrides (ADR-0003). `null` or empty
 *  string clears an override ("follow whichever text connection is active"). */
export function setTaskProviderOverrides(
  dir: string,
  patch: TaskProviderOverrides,
): PublicProviderRegistry {
  const reg = getRegistry(dir);
  const next: Partial<Record<AiTaskKey, string | null>> = {
    ...normalizeTaskProviders(reg),
  };
  for (const key of AI_TASK_KEYS) {
    if (!(key in patch)) continue;
    const raw = patch[key];
    next[key] = typeof raw === "string" && raw.trim() ? raw.trim() : null;
  }
  Object.assign(reg, withTaskProviderMirrors(next));
  writeRegistry(dir, reg);
  return toPublicRegistry(reg);
}

export function setGenerationTextProvider(
  dir: string,
  id: string | null,
): PublicProviderRegistry {
  return setTaskProviderOverrides(dir, { generation: id });
}

export function setChapterTextProvider(
  dir: string,
  id: string | null,
): PublicProviderRegistry {
  return setTaskProviderOverrides(dir, { chapter: id });
}

export function setCharacterTextProvider(
  dir: string,
  id: string | null,
): PublicProviderRegistry {
  return setTaskProviderOverrides(dir, { character: id });
}

export function setTagTextProvider(
  dir: string,
  id: string | null,
): PublicProviderRegistry {
  return setTaskProviderOverrides(dir, { tag: id });
}

/** Remember which text connection (and optional model ID override) handles
 *  `/embeddings`. `null` explicitly means **Disabled — Keyword Only**. */
export function setEmbeddingTextProvider(
  dir: string,
  id: string | null,
  model?: string | null,
): PublicProviderRegistry {
  const reg = getRegistry(dir);
  reg.embeddingTextProviderId = id;
  if (model !== undefined) {
    const trimmed = model?.trim() ?? "";
    reg.embeddingModel = trimmed ? trimmed : null;
  }
  writeRegistry(dir, reg);
  return toPublicRegistry(reg);
}

/** Remember the global test prompt used by "Test response" across all text connections. */
export function setProviderTestPrompt(
  dir: string,
  testPrompt: string | null,
): PublicProviderRegistry {
  const reg = getRegistry(dir);
  const trimmed = testPrompt?.trim() ?? "";
  reg.testPrompt = trimmed ? trimmed : null;
  writeRegistry(dir, reg);
  return toPublicRegistry(reg);
}

// Zero-breakage barrel re-exports for stateless outbound HTTP probes (DEC-003).
export type {
  ModelCapabilities,
  ModelStepRange,
  ModelsProbeResult,
  ProviderModelCapabilities,
  StylesProbeResult,
  TestResponseProbeInput,
  TestResponseProbeResult,
} from "./providerProbes";
export {
  A1111_API_MISSING_HINT,
  fetchProviderImageStyles,
  fetchProviderModels,
  testProviderConnection,
  testProviderResponse,
} from "./providerProbes";
