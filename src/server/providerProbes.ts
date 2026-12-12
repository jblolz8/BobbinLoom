import type { ImageApiStyle, TextProviderSource } from "../schemas";
import {
  DEFAULT_PROVIDER_TEST_PROMPT,
  resolveTextProviderSource,
} from "../schemas";
import { authHeaders } from "./httpAuth";
import { detectForgeCouple } from "./imageProvider/shared";
import { extractMessageContent } from "./provider/patchParser";
import {
  buildTextSamplingParams,
  normalizeBaseUrl,
  normalizeImageBaseUrl,
} from "./providerConfig";

/** Steps one model publishes: its default and its ceiling. */
export type ModelStepRange = { default?: number; max?: number };

/** What a model's `model_spec.constraints` says it accepts. Deliberately a
 *  plain, tolerant shape: every field is optional, an omitted one simply says
 *  nothing, and a model whose spec publishes nothing useful maps to no entry at
 *  all rather than to an empty object. The UI reads this to show WHICH sizing
 *  parameter a model takes — `aspectRatios` is present when the model wants
 *  `aspect_ratio` (and rejects `width`/`height`), `widthHeightDivisor` when it
 *  wants `width`/`height`. */
export type ModelCapabilities = {
  promptCharacterLimit?: number;
  steps?: ModelStepRange;
  /** `width`/`height` must be multiples of this. */
  widthHeightDivisor?: number;
  aspectRatios?: string[];
  defaultAspectRatio?: string;
  /** Whatever the model's `resolution` field publishes, flattened to plain
   *  tier strings. */
  resolutions?: string[];
  /** Text models: maximum context window reported by the provider's `/models` endpoint
   *  (`context_length`, `max_model_len`, `n_ctx`, `top_provider.context_length`, or `model_spec.availableContextTokens`). */
  contextLength?: number;
  /** Text models: maximum output / completion tokens reported by the provider's `/models` endpoint
   *  (`top_provider.max_completion_tokens`, `max_completion_tokens`, `max_output_tokens`). */
  maxCompletionTokens?: number;
};

/** Per-model capabilities, keyed by the model id the same listing returned. */
export type ProviderModelCapabilities = Record<string, ModelCapabilities>;

export type ModelsProbeResult = {
  ok: boolean;
  status?: number;
  message?: string;
  latencyMs?: number;
  models: string[];
  /** Parsed from the SAME response as `models`. Always present (an empty map
   *  when the listing said nothing useful or the probe failed) so a caller can
   *  read it without a guard. */
  modelSpecs: ProviderModelCapabilities;
  /** A1111 only: the sampler and scheduler names the WebUI itself publishes,
   *  fetched best-effort from `/sdapi/v1/samplers` and `/sdapi/v1/schedulers`.
   *  Absent when neither answered (an older build may have no schedulers), and
   *  partially populated when only one did — a missing list is never an error:
   *  the editor falls back to a free-text field, which is how a fork's own
   *  sampler name gets typed anyway.
   *
   *  `forgeCouple` is the same pass' answer to "is the Forge Couple extension
   *  installed?" (`/sdapi/v1/script-info`, cached). Present-and-true only when
   *  the WebUI listed it; an absent key is "not detected" — which is what turns
   *  character regions on in the editor, so it must never be guessed. */
  dialectOptions?: {
    samplers?: string[];
    schedulers?: string[];
    forgeCouple?: boolean;
  };
};

/** A finite number, or nothing (a string, null, NaN and Infinity all mean the
 *  provider said nothing usable). */
function numberOrUndefined(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

/** A string, or an array of them, deduped and trimmed. Anything else — or an
 *  empty result — is absent. */
function stringsOrUndefined(value: unknown): string[] | undefined {
  const list =
    typeof value === "string" ? [value] : Array.isArray(value) ? value : null;
  if (!list) return undefined;
  const trimmed = list
    .map((entry) => (typeof entry === "string" ? entry.trim() : ""))
    .filter(Boolean);
  return trimmed.length ? [...new Set(trimmed)] : undefined;
}

/** Every string inside an arbitrary value, deduped. `resolution` is published
 *  in more than one shape (a flat list of tiers, or an object keyed by aspect
 *  ratio), so the tiers are collected structurally instead of guessing one
 *  shape. Depth-bounded: a pathological body must not recurse forever. */
function collectStrings(value: unknown, depth = 0): string[] {
  if (depth > 3) return [];
  if (typeof value === "string") return value.trim() ? [value.trim()] : [];
  if (Array.isArray(value))
    return value.flatMap((entry) => collectStrings(entry, depth + 1));
  if (value && typeof value === "object") {
    return Object.values(value as Record<string, unknown>).flatMap((entry) =>
      collectStrings(entry, depth + 1),
    );
  }
  return [];
}

/** `steps` as either a bare number (the default) or `{ default, max }`. */
function parseSteps(value: unknown): ModelStepRange | undefined {
  if (typeof value === "number") {
    const only = numberOrUndefined(value);
    return only === undefined ? undefined : { default: only };
  }
  if (!value || typeof value !== "object" || Array.isArray(value))
    return undefined;
  const raw = value as Record<string, unknown>;
  const steps: ModelStepRange = {
    default: numberOrUndefined(raw.default),
    max: numberOrUndefined(raw.max),
  };
  return steps.default === undefined && steps.max === undefined
    ? undefined
    : steps;
}

/** One model's `model_spec.constraints`, tolerant by construction: each field
 *  is carried only when the provider actually published a usable value, and a
 *  constraints object that says nothing usable maps to `null`. */
function parseCapabilities(constraints: unknown): ModelCapabilities | null {
  if (
    !constraints ||
    typeof constraints !== "object" ||
    Array.isArray(constraints)
  )
    return null;
  const raw = constraints as Record<string, unknown>;
  const caps: ModelCapabilities = {};

  const promptCharacterLimit = numberOrUndefined(raw.promptCharacterLimit);
  if (promptCharacterLimit !== undefined)
    caps.promptCharacterLimit = promptCharacterLimit;

  const steps = parseSteps(raw.steps);
  if (steps) caps.steps = steps;

  const widthHeightDivisor = numberOrUndefined(raw.widthHeightDivisor);
  if (widthHeightDivisor !== undefined)
    caps.widthHeightDivisor = widthHeightDivisor;

  const aspectRatios = stringsOrUndefined(raw.aspectRatios);
  if (aspectRatios) caps.aspectRatios = aspectRatios;

  const defaultAspectRatio = stringsOrUndefined(raw.defaultAspectRatio);
  if (defaultAspectRatio) caps.defaultAspectRatio = defaultAspectRatio[0];

  const resolutions = [...new Set(collectStrings(raw.resolution))];
  if (resolutions.length) caps.resolutions = resolutions;

  return Object.keys(caps).length ? caps : null;
}

/** Parse the model list out of the common OpenAI-compatible `/models` response
 *  shapes: `{ data: [{ id, model_spec }] }`, `{ models: [...] }`, or a bare
 *  array. Ids are deduped + sorted (and mean exactly what they always meant);
 *  `modelSpecs` is the per-model capability map read from the SAME response, so
 *  showing a model's constraints costs no second request. A model with no
 *  `model_spec` maps to nothing — never to an empty capability object. */
function parseModels(bodyText: string): {
  models: string[];
  modelSpecs: ProviderModelCapabilities;
} {
  try {
    const parsed = JSON.parse(bodyText) as unknown;
    let raw: unknown[] = [];
    if (Array.isArray(parsed)) {
      raw = parsed;
    } else if (parsed && typeof parsed === "object") {
      const obj = parsed as Record<string, unknown>;
      if (Array.isArray(obj.data)) raw = obj.data;
      else if (Array.isArray(obj.models)) raw = obj.models;
    }
    const ids: string[] = [];
    const modelSpecs: ProviderModelCapabilities = {};
    for (const entry of raw) {
      if (typeof entry === "string") {
        if (entry) ids.push(entry);
        continue;
      }
      if (!entry || typeof entry !== "object") continue;
      const row = entry as Record<string, unknown>;
      if (typeof row.id !== "string" || !row.id) continue;
      ids.push(row.id);
      const spec =
        row.model_spec && typeof row.model_spec === "object"
          ? (row.model_spec as Record<string, unknown>)
          : null;
      const topProvider =
        row.top_provider && typeof row.top_provider === "object"
          ? (row.top_provider as Record<string, unknown>)
          : null;
      const caps = parseCapabilities(spec?.constraints) ?? {};

      const contextLength =
        numberOrUndefined(row.context_length) ??
        numberOrUndefined(topProvider?.context_length) ??
        numberOrUndefined(row.max_model_len) ??
        numberOrUndefined(row.n_ctx) ??
        numberOrUndefined(row.context_window) ??
        numberOrUndefined(row.max_context_length) ??
        numberOrUndefined(spec?.availableContextTokens);
      if (contextLength !== undefined && contextLength > 0) {
        caps.contextLength = Math.round(contextLength);
      }

      const maxCompletionTokens =
        numberOrUndefined(topProvider?.max_completion_tokens) ??
        numberOrUndefined(row.max_completion_tokens) ??
        numberOrUndefined(row.max_output_tokens) ??
        numberOrUndefined(spec?.maxCompletionTokens);
      if (maxCompletionTokens !== undefined && maxCompletionTokens > 0) {
        caps.maxCompletionTokens = Math.round(maxCompletionTokens);
      }

      // First mention wins: a duplicate id is the same model twice.
      if (Object.keys(caps).length > 0 && !modelSpecs[row.id])
        modelSpecs[row.id] = caps;
    }
    return {
      models: [...new Set(ids)].sort((a, b) => a.localeCompare(b)),
      modelSpecs,
    };
  } catch {
    return { models: [], modelSpecs: {} };
  }
}

/** Shared /models probe: reachability + auth check, and the model list when the
 *  response is parseable. Used by both the test and fetch-models paths.
 *  `type` is forwarded as the `type` query parameter — image endpoints (Venice)
 *  list image checkpoints behind `GET /models?type=image` and return a text
 *  list without it.
 *
 *  The same pass also reads each model's `model_spec.constraints` into
 *  `modelSpecs` (prompt cap, steps, sizing rules), because that is the only
 *  place a provider publishes what a given model actually accepts — and asking
 *  for it twice would be two round trips for one body.
 *
 *  `apiStyle` picks the DIALECT, not a flavor of the same request: an a1111
 *  connection shares no path, no list shape and no auth rule with the
 *  OpenAI-compatible probe, so it is routed to its own implementation. */
async function probeProviderModels(
  input: {
    baseUrl: string;
    apiKey?: string;
    type?: string;
    apiStyle?: ImageApiStyle;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<ModelsProbeResult> {
  if ((input.apiStyle ?? "openai") === "a1111")
    return probeA1111Models(input, fetchImpl);
  const base = normalizeImageBaseUrl(input.baseUrl, input.apiStyle);
  const query = input.type ? `?type=${encodeURIComponent(input.type)}` : "";
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  const start = Date.now();
  try {
    const res = await fetchImpl(`${base}/models${query}`, {
      method: "GET",
      headers: authHeaders(input.apiKey, input.apiStyle),
      signal: controller.signal,
    });
    const latencyMs = Date.now() - start;
    if (res.ok) {
      // One parse serves both halves: the id list and the per-model
      // capabilities, so the UI never needs a second request for them.
      return {
        ok: true,
        status: res.status,
        latencyMs,
        ...parseModels(await res.text()),
      };
    }
    // A failed probe says nothing about any model: an EMPTY map, not an error.
    return {
      ok: false,
      status: res.status,
      message: (await res.text()).slice(0, 300),
      latencyMs,
      models: [],
      modelSpecs: {},
    };
  } catch (e) {
    return {
      ok: false,
      message: e instanceof Error ? e.message : String(e),
      latencyMs: Date.now() - start,
      models: [],
      modelSpecs: {},
    };
  } finally {
    clearTimeout(timeout);
  }
}

/** A1111's API only exists when the WebUI was started with `--api`; without
 *  that flag every `/sdapi/v1/*` route answers 404 and the user has no way to
 *  tell a missing flag from a wrong URL. Appended to the 404 message so the
 *  settings UI can show the fix instead of a bare "Not Found". */
export const A1111_API_MISSING_HINT =
  "the WebUI must be started with --api — without it every /sdapi/v1/* route answers 404";

/** Parse `GET /sdapi/v1/sd-models` → `[{title, model_name, hash, …}]` into
 *  checkpoint names. The server's ORDER is preserved and duplicates dropped:
 *  a WebUI lists recently-used checkpoints first, a curated order the UI must
 *  not silently rearrange (the same contract as the Venice style list, and the
 *  opposite of the alphabetical OpenAI id list). */
function parseA1111Checkpoints(bodyText: string): string[] {
  return parseA1111Names(bodyText, ["title", "model_name"]);
}

/** Parse `GET /sdapi/v1/samplers` and `/schedulers` → `[{name, aliases, …}]`.
 *  Tolerant of a bare string array too, so a fork that answers with names only
 *  still populates the list. */
function parseA1111Names(
  bodyText: string,
  keys: string[] = ["name"],
): string[] {
  try {
    const parsed = JSON.parse(bodyText) as unknown;
    if (!Array.isArray(parsed)) return [];
    const names = parsed
      .map((entry) => {
        if (typeof entry === "string") return entry.trim() || null;
        if (!entry || typeof entry !== "object") return null;
        const row = entry as Record<string, unknown>;
        for (const key of keys) {
          const value = row[key];
          if (typeof value === "string" && value.trim()) return value.trim();
        }
        return null;
      })
      .filter((n): n is string => Boolean(n));
    return [...new Set(names)];
  } catch {
    return [];
  }
}

/** One of A1111's optional lists, best effort: a missing, slow, failed or
 *  unparseable endpoint yields nothing and must NEVER fail the probe — the
 *  editor just falls back to a free-text field. */
async function fetchA1111Names(
  url: string,
  headers: Record<string, string>,
  fetchImpl: typeof fetch,
): Promise<string[] | undefined> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5_000);
  try {
    const res = await fetchImpl(url, {
      method: "GET",
      headers,
      signal: controller.signal,
    });
    if (!res.ok) return undefined;
    const names = parseA1111Names(await res.text());
    return names.length ? names : undefined;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timeout);
  }
}

/** The a1111 dialect's probe: `GET <WebUI ROOT>/sdapi/v1/sd-models` for the
 *  checkpoints, plus the sampler and scheduler lists in parallel.
 *
 *  The base URL is the WebUI ROOT — normalizeImageBaseUrl, never the /v1
 *  normalization: an OpenAI-style suffix turns every path into
 *  `/v1/sdapi/v1/...` and 404s. Auth follows the same dialect rule as the
 *  adapter (`user:pass` → Basic, anything else → Bearer). */
async function probeA1111Models(
  input: { baseUrl: string; apiKey?: string },
  fetchImpl: typeof fetch,
): Promise<ModelsProbeResult> {
  const base = normalizeImageBaseUrl(input.baseUrl, "a1111");
  const headers = authHeaders(input.apiKey, "a1111");
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  const start = Date.now();
  try {
    const res = await fetchImpl(`${base}/sdapi/v1/sd-models`, {
      method: "GET",
      headers,
      signal: controller.signal,
    });
    const latencyMs = Date.now() - start;
    if (!res.ok) {
      const body = (await res.text()).slice(0, 300);
      return {
        ok: false,
        status: res.status,
        message:
          res.status === 404 ? `${body} — ${A1111_API_MISSING_HINT}` : body,
        latencyMs,
        models: [],
        modelSpecs: {},
      };
    }
    const models = parseA1111Checkpoints(await res.text());
    // The optional lists at once — they are independent, and one failing must
    // not cost the others. `Promise.all` here can never reject: each fetcher
    // swallows, including the detection, which answers "not installed" instead
    // of throwing.
    const [samplers, schedulers, forgeCouple] = await Promise.all([
      fetchA1111Names(`${base}/sdapi/v1/samplers`, headers, fetchImpl),
      fetchA1111Names(`${base}/sdapi/v1/schedulers`, headers, fetchImpl),
      detectForgeCouple(base, { fetchImpl, headers }),
    ]);
    const dialectOptions: NonNullable<ModelsProbeResult["dialectOptions"]> = {};
    if (samplers) dialectOptions.samplers = samplers;
    if (schedulers) dialectOptions.schedulers = schedulers;
    // Reported only when it IS there. An absent key means "not detected" (or a
    // WebUI that would not say), never a claim about an extension nobody saw —
    // and `false` would be indistinguishable from a probe that never ran.
    if (forgeCouple.detected) dialectOptions.forgeCouple = true;
    return {
      ok: true,
      status: res.status,
      latencyMs,
      models,
      // An A1111 listing publishes no `model_spec` constraints, so the map is
      // empty — the same answer as a provider that publishes none.
      modelSpecs: {},
      ...(samplers || schedulers || dialectOptions.forgeCouple
        ? { dialectOptions }
        : {}),
    };
  } catch (e) {
    return {
      ok: false,
      message: e instanceof Error ? e.message : String(e),
      latencyMs: Date.now() - start,
      models: [],
      modelSpecs: {},
    };
  } finally {
    clearTimeout(timeout);
  }
}

/** Cheap reachability + auth check: GET <base>/models. No token-generating call. */
export async function testProviderConnection(
  input: { baseUrl: string; apiKey?: string; apiStyle?: ImageApiStyle },
  fetchImpl: typeof fetch = fetch,
): Promise<{
  ok: boolean;
  status?: number;
  message?: string;
  latencyMs?: number;
}> {
  // The probe answers {ok, models, modelSpecs, dialectOptions, status, message,
  // latencyMs}; a reachability check wants none of the listing, so all of it is
  // stripped — models, modelSpecs and the dialect's own option lists.
  const {
    models: _models,
    modelSpecs: _modelSpecs,
    dialectOptions: _dialectOptions,
    ...result
  } = await probeProviderModels(input, fetchImpl);
  return result;
}

export type TestResponseProbeInput = {
  baseUrl: string;
  apiKey?: string;
  model: string;
  textSource?: TextProviderSource | null;
  temperature?: number;
  maxTokens?: number;
  topP?: number | null;
  minP?: number | null;
  topA?: number | null;
  topK?: number | null;
  frequencyPenalty?: number | null;
  presencePenalty?: number | null;
  repetitionPenalty?: number | null;
  prompt?: string | null;
};

export type TestResponseProbeResult = {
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

/** Extract a concise human-readable error message from a failed HTTP body, while keeping raw detail if available. */
function summarizeErrorBody(rawBody: string): string {
  const trimmed = rawBody.trim();
  if (!trimmed) return "";
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    if (parsed.error && typeof parsed.error === "object") {
      const errObj = parsed.error as Record<string, unknown>;
      if (typeof errObj.message === "string" && errObj.message.trim()) {
        return errObj.message.trim();
      }
    }
    if (typeof parsed.error === "string" && parsed.error.trim()) {
      return parsed.error.trim();
    }
    if (typeof parsed.message === "string" && parsed.message.trim()) {
      return parsed.message.trim();
    }
    if (typeof parsed.detail === "string" && parsed.detail.trim()) {
      return parsed.detail.trim();
    }
  } catch {
    // Plain text error body
  }
  return trimmed.slice(0, 400);
}

/** Send a live chat completion test prompt using the connection's (or draft's) model and sampling parameters. */
export async function testProviderResponse(
  input: TestResponseProbeInput,
  fetchImpl: typeof fetch = fetch,
): Promise<TestResponseProbeResult> {
  const base = normalizeBaseUrl(input.baseUrl);
  const model = input.model.trim();
  if (!base) {
    return { ok: false, message: "Base URL is required." };
  }
  if (!model) {
    return { ok: false, message: "Model ID is required to test a response." };
  }

  const resolvedSource = resolveTextProviderSource(input.textSource, base);
  const samplingParams = buildTextSamplingParams(
    {
      providerId: "test",
      label: "Test",
      baseUrl: base,
      apiKey: input.apiKey ?? "",
      model,
      temperature: input.temperature ?? 0.8,
      maxTokens: input.maxTokens ?? 256,
      contextWindow: 32768,
      maxRetries: 0,
      timeoutMs: 30_000,
      textSource: resolvedSource,
      ...(input.topP != null ? { topP: input.topP } : {}),
      ...(input.minP != null ? { minP: input.minP } : {}),
      ...(input.topA != null ? { topA: input.topA } : {}),
      ...(input.topK != null ? { topK: input.topK } : {}),
      ...(input.frequencyPenalty != null
        ? { frequencyPenalty: input.frequencyPenalty }
        : {}),
      ...(input.presencePenalty != null
        ? { presencePenalty: input.presencePenalty }
        : {}),
      ...(input.repetitionPenalty != null
        ? { repetitionPenalty: input.repetitionPenalty }
        : {}),
    },
    { includeStop: false, jsonObject: false },
  );

  const promptText = input.prompt?.trim() || DEFAULT_PROVIDER_TEST_PROMPT;
  const body: Record<string, unknown> = {
    model,
    messages: [{ role: "user", content: promptText }],
    temperature: input.temperature ?? 0.8,
    max_tokens: Math.min(Math.max(input.maxTokens ?? 256, 16), 512),
    ...samplingParams,
  };

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30_000);
  const start = Date.now();
  try {
    const res = await fetchImpl(`${base}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...authHeaders(input.apiKey),
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const latencyMs = Date.now() - start;
    const rawText = await res.text();
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        latencyMs,
        message: summarizeErrorBody(rawText) || `HTTP ${res.status}`,
      };
    }

    let parsed: {
      model?: string;
      choices?: Array<{
        message?: {
          content?: unknown;
          reasoning_content?: unknown;
        };
      }>;
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        total_tokens?: number;
      };
    } = {};
    try {
      parsed = JSON.parse(rawText) as typeof parsed;
    } catch {
      return {
        ok: false,
        status: res.status,
        latencyMs,
        message: "Provider returned non-JSON response body.",
      };
    }

    const msg = parsed.choices?.[0]?.message;
    const reply = (
      extractMessageContent(msg?.content).trim() ||
      extractMessageContent(msg?.reasoning_content).trim() ||
      ""
    ).slice(0, 1200);
    const usage = parsed.usage
      ? {
          ...(typeof parsed.usage.prompt_tokens === "number"
            ? { promptTokens: parsed.usage.prompt_tokens }
            : {}),
          ...(typeof parsed.usage.completion_tokens === "number"
            ? { completionTokens: parsed.usage.completion_tokens }
            : {}),
          ...(typeof parsed.usage.total_tokens === "number"
            ? { totalTokens: parsed.usage.total_tokens }
            : {}),
        }
      : undefined;

    return {
      ok: true,
      status: res.status,
      latencyMs,
      reply: reply || "(Empty reply)",
      model: typeof parsed.model === "string" ? parsed.model : model,
      ...(usage && Object.keys(usage).length > 0 ? { usage } : {}),
    };
  } catch (e) {
    return {
      ok: false,
      latencyMs: Date.now() - start,
      message: e instanceof Error ? e.message : String(e),
    };
  } finally {
    clearTimeout(timeout);
  }
}

/** Fetch the model list from an OpenAI-compatible server: GET <base>/models
 *  (with `?type=<type>` when the caller asks for a typed list, e.g. image
 *  checkpoints), or from an A1111 WebUI's own `/sdapi/v1/sd-models` when
 *  `apiStyle` says so. */
export async function fetchProviderModels(
  input: {
    baseUrl: string;
    apiKey?: string;
    type?: string;
    apiStyle?: ImageApiStyle;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<ModelsProbeResult> {
  return probeProviderModels(input, fetchImpl);
}

/** Venice's documented API host, used as the base-URL fallback for the styles
 *  probe below. That endpoint is keyless and Venice is the only known
 *  implementation of it, so a probe with no base URL still has somewhere to go
 *  instead of failing on a missing field. A self-hosted implementation must
 *  supply its own base URL. */
const VENICE_DEFAULT_BASE_URL = "https://api.venice.ai/api/v1";

export type StylesProbeResult = {
  ok: boolean;
  status?: number;
  message?: string;
  latencyMs?: number;
  styles: string[];
};

/** Parse the image style list: `{ data: string[] }` (Venice's shape), with a
 *  `styles` array or a bare array tolerated as fallbacks. Deduped, and the
 *  provider's ORDER is preserved — unlike the model list (sorted, because an
 *  alphabetical id list is easier to scan), this is a curated presentation
 *  order that the UI must not silently rearrange. */
function parseStylePresets(bodyText: string): string[] {
  try {
    const parsed = JSON.parse(bodyText) as unknown;
    let raw: unknown[] = [];
    if (Array.isArray(parsed)) {
      raw = parsed;
    } else if (parsed && typeof parsed === "object") {
      const obj = parsed as Record<string, unknown>;
      if (Array.isArray(obj.data)) raw = obj.data;
      else if (Array.isArray(obj.styles)) raw = obj.styles;
    }
    const styles = raw
      .map((entry) => (typeof entry === "string" ? entry.trim() : null))
      .filter((s): s is string => Boolean(s));
    return [...new Set(styles)];
  } catch {
    return [];
  }
}

/** Probe the provider's image style list: GET <base>/image/styles.
 *
 *  The endpoint is PUBLIC — an unauthenticated call returns the same body as an
 *  authenticated one — so the Authorization header is optional here: it is sent
 *  only when a key is available (harmless upstream, and it keeps the call
 *  correct behind a proxy that requires one). */
export async function fetchProviderImageStyles(
  input: { baseUrl?: string; apiKey?: string },
  fetchImpl: typeof fetch = fetch,
): Promise<StylesProbeResult> {
  const base = normalizeBaseUrl(
    input.baseUrl?.trim() || VENICE_DEFAULT_BASE_URL,
  );
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  const start = Date.now();
  try {
    const res = await fetchImpl(`${base}/image/styles`, {
      method: "GET",
      headers: authHeaders(input.apiKey),
      signal: controller.signal,
    });
    const latencyMs = Date.now() - start;
    if (res.ok) {
      return {
        ok: true,
        status: res.status,
        latencyMs,
        styles: parseStylePresets(await res.text()),
      };
    }
    return {
      ok: false,
      status: res.status,
      message: (await res.text()).slice(0, 300),
      latencyMs,
      styles: [],
    };
  } catch (e) {
    return {
      ok: false,
      message: e instanceof Error ? e.message : String(e),
      latencyMs: Date.now() - start,
      styles: [],
    };
  } finally {
    clearTimeout(timeout);
  }
}
