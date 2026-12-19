/**
 * Layer-0, zero-Zod image dialect descriptors shared by server and browser.
 * Mirrors `src/schemas/textProviderSources.ts` so Vite never pulls runtime `zod`
 * into the client bundle and image editors never render no-op dialect controls.
 */

export const IMAGE_API_STYLE_IDS = ["openai", "venice", "a1111"] as const;

export type ImageApiStyle = (typeof IMAGE_API_STYLE_IDS)[number];

export type ImageDialectFeature =
  | "aspectRatio"
  | "variants"
  | "seed"
  | "stylePreset"
  | "hideWatermark"
  | "safeMode"
  | "stepsCfg"
  | "samplerScheduler"
  | "timeout"
  | "regions";

export interface ImageDialectSpec {
  id: ImageApiStyle;
  label: string;
  shortLabel: string;
  badgeTitle: string;
  description: string;
  tooltip: string;
  defaultBaseUrl: string;
  baseUrlPlaceholder: string;
  baseUrlTooltip: string;
  namePlaceholder: string;
  modelLabel: string;
  modelPlaceholder: string;
  modelTooltip: string;
  supportedFeatures: readonly ImageDialectFeature[];
}

export const IMAGE_DIALECTS: Record<ImageApiStyle, ImageDialectSpec> = {
  openai: {
    id: "openai",
    label: "OpenAI-compatible",
    shortLabel: "OpenAI",
    badgeTitle: "OpenAI-compatible endpoint (/images/generations)",
    description: "Standard OpenAI-compatible /v1/images/generations endpoint.",
    tooltip:
      "Standard OpenAI-compatible /v1/images/generations endpoint. Sends prompt, size, and moderation controls without vendor-specific pass-throughs.",
    defaultBaseUrl: "",
    baseUrlPlaceholder: "https://api.openai.com/v1",
    baseUrlTooltip:
      "The OpenAI-compatible API root endpoint (usually ending in /v1).",
    namePlaceholder: "e.g. OpenAI Images",
    modelLabel: "Model ID",
    modelPlaceholder: "e.g. gpt-image-1",
    modelTooltip:
      "Enter a model identifier manually or click Fetch models to load available models from the provider.",
    supportedFeatures: ["safeMode"],
  },
  venice: {
    id: "venice",
    label: "Venice",
    shortLabel: "Venice",
    badgeTitle: "Venice endpoint (/image/generate)",
    description:
      "Venice image API with negative prompts, aspect ratios, seeds, variants, and style presets.",
    tooltip:
      "Venice native /image/generate endpoint with negative prompts, seeds, variants, style presets, and watermark controls.",
    defaultBaseUrl: "https://api.venice.ai/api/v1",
    baseUrlPlaceholder: "https://api.venice.ai/api/v1",
    baseUrlTooltip:
      "The Venice API root endpoint (default: https://api.venice.ai/api/v1).",
    namePlaceholder: "e.g. Venice Images",
    modelLabel: "Model ID",
    modelPlaceholder: "e.g. flux-dev",
    modelTooltip:
      "Enter a model identifier manually or click Fetch models to load available models from the provider.",
    supportedFeatures: [
      "aspectRatio",
      "variants",
      "seed",
      "stylePreset",
      "hideWatermark",
      "safeMode",
    ],
  },
  a1111: {
    id: "a1111",
    label: "Automatic1111 / Forge (local)",
    shortLabel: "Automatic1111",
    badgeTitle: "Local AUTOMATIC1111 / Forge WebUI (/sdapi/v1)",
    description:
      "Local AUTOMATIC1111 / Forge WebUI (/sdapi/v1 — requires --api).",
    tooltip:
      "Talks to a local AUTOMATIC1111 / Forge WebUI over its own /sdapi/v1 API — the WebUI must be started with --api. Steps, CFG scale, sampler, and scheduler go with every request.",
    defaultBaseUrl: "",
    baseUrlPlaceholder: "http://127.0.0.1:7860",
    baseUrlTooltip:
      "Root URL of your local AUTOMATIC1111 / Forge WebUI (started with --api), e.g. http://127.0.0.1:7860 (no /v1).",
    namePlaceholder: "e.g. Local Forge SDXL",
    modelLabel: "Checkpoint",
    modelPlaceholder: "e.g. sd_xl_base_1.0.safetensors",
    modelTooltip:
      "Leave the checkpoint empty to use whatever the WebUI already has loaded: the request then sends no override at all, and your WebUI's own state is never touched.",
    supportedFeatures: [
      "variants",
      "seed",
      "stepsCfg",
      "samplerScheduler",
      "timeout",
      "regions",
    ],
  },
};

export const IMAGE_DIALECT_LIST: readonly ImageDialectSpec[] =
  IMAGE_API_STYLE_IDS.map((id) => IMAGE_DIALECTS[id]);

export function resolveImageDialect(
  style?: ImageApiStyle | null,
): ImageApiStyle {
  if (style && Object.hasOwn(IMAGE_DIALECTS, style)) {
    return style;
  }
  return "openai";
}

export function isImageFeatureSupported(
  style: ImageApiStyle,
  feature: ImageDialectFeature,
): boolean {
  const resolved = resolveImageDialect(style);
  return IMAGE_DIALECTS[resolved].supportedFeatures.includes(feature);
}

/** Normalize an OpenAI-compatible base URL: trim trailing slashes and append `/v1` when absent. */
export function normalizeBaseUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, "");
  if (!trimmed) return trimmed;
  return trimmed.endsWith("/v1") ? trimmed : `${trimmed}/v1`;
}

/** Dialect-aware base URL normalization: A1111 is served from the WebUI root
 *  (`/sdapi/v1/...`), never under an OpenAI-style `/v1` prefix. */
export function normalizeImageBaseUrl(
  baseUrl: string,
  apiStyle: ImageApiStyle = "openai",
): string {
  return apiStyle === "a1111"
    ? baseUrl.trim().replace(/\/+$/, "")
    : normalizeBaseUrl(baseUrl);
}
