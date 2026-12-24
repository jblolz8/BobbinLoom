import type { FastifyReply } from "fastify";
import { join } from "node:path";
import type { z } from "zod";
import {
  loadAppSettings,
  patchAppSettings,
  saveAppSettings,
  saveViewPreferences,
} from "../appSettingsStore";
import {
  createProviderManager,
  type ProviderManager,
} from "../providerManager";
import { TimeoutError } from "../provider/openaiClient";
import { formatCalibrationKey } from "../provider/promptBuilder";
import type { ResolvedProviderConfig } from "../providerConfig";
import {
  loadPresets,
  presetsPath,
  savePresets,
  userPresetsPath,
} from "../stores/presets";

export {
  loadAppSettings,
  loadPresets,
  patchAppSettings,
  presetsPath,
  saveAppSettings,
  savePresets,
  saveViewPreferences,
  userPresetsPath,
};

export const dataDir = join(process.cwd(), "data", "playthroughs");
export const settingsDir = join(process.cwd(), "data");
/** Generated image bytes live in their own content-addressed directory (see
 *  imageStore.ts) — re-exported here as the route-level default. */
export { IMAGES_DIR as imagesDir } from "../imageStore";
export const providerManager = createProviderManager(settingsDir);

/**
 * Wires an AbortController to the client connection: it aborts when the client
 * disconnects before we've replied, so long-running AI calls stop burning
 * tokens and cancelled results aren't persisted. Listeners fire once per
 * request (on response close) and are dropped with the response object.
 */
export function abortOnClientDisconnect(reply: FastifyReply): AbortController {
  const controller = new AbortController();
  reply.raw.on("close", () => {
    if (!reply.raw.writableEnded) controller.abort();
  });
  return controller;
}

/**
 * Unified error reply mapper for AI routes: distinguishes true client disconnects
 * (`controller.signal.aborted` → 499) from upstream LLM timeouts (`TimeoutError` → 504)
 * and general provider failures (502).
 */
export function sendAiRouteError(
  reply: FastifyReply,
  controller: AbortController,
  actionLabel: string,
  error: unknown,
) {
  if (controller.signal.aborted) {
    return reply.code(499).send({ error: "Request aborted" });
  }
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof TimeoutError) {
    return reply.code(504).send({ error: `${actionLabel} timed out: ${message}` });
  }
  return reply.code(502).send({ error: `${actionLabel} failed: ${message}` });
}

/**
 * Validates a route request payload via Zod `.safeParse()`, sending a formatted
 * HTTP 400 reply and returning `null` on failure so handlers never leak raw
 * `ZodError` stack traces as HTTP 500s.
 */
export function parseRouteBody<S extends z.ZodType>(
  schema: S,
  raw: unknown,
  reply: FastifyReply,
  label: string = "request body",
): z.output<S> | null {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const reason = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`)
      .join("; ");
    reply.code(400).send({ error: `Invalid ${label}: ${reason}` });
    return null;
  }
  return parsed.data;
}

export type BrainstormProviderLookup = Partial<
  Pick<ProviderManager, "hasExplicitTaskProvider" | "taskProviderId">
>;

/**
 * Shared brainstorm text-provider override resolver for both Character and Scenario
 * brainstorm routes: explicit request `providerId` > `taskProviders.brainstorm`
 * (including explicit `null` = follow active) > legacy `brainstormTextProviderId`
 * in `user-settings.json` > active text provider.
 */
export function resolveBrainstormProviderOverride(
  manager: BrainstormProviderLookup,
  settingsDirPath: string,
  requestProviderId?: string | null,
): string | undefined {
  const explicitOverride = requestProviderId?.trim() || undefined;
  if (explicitOverride) return explicitOverride;

  const hasTaskEntry = manager.hasExplicitTaskProvider
    ? manager.hasExplicitTaskProvider("brainstorm")
    : manager.taskProviderId?.("brainstorm") != null;
  if (hasTaskEntry) return undefined;

  return (
    loadAppSettings(settingsDirPath).brainstormTextProviderId?.trim() ||
    undefined
  );
}

export type StoryMeteringConfig = {
  contextWindow: number;
  reserveOutputTokens: number;
  jsonMode: ResolvedProviderConfig["jsonMode"] | undefined;
  calibrationKey: string | undefined;
  providerId: string | undefined;
  model: string | undefined;
};

/**
 * Shared story-turn metering config resolver (`playthrough.textProviderId > active`)
 * used uniformly across `/generate`, `/context-usage`, `/close-chapter`, `/turn`, and `/retry`.
 * Accepts an optional pre-resolved `ResolvedProviderConfig` to avoid duplicate registry reads.
 */
export function resolveStoryMeteringConfig(
  manager: ProviderManager,
  playthroughTextProviderId?: string | null,
  preResolvedConfig?: ResolvedProviderConfig | null,
): StoryMeteringConfig {
  const resolvedConfig =
    preResolvedConfig !== undefined
      ? preResolvedConfig
      : typeof manager.getPlaythroughProviderConfig === "function"
        ? manager.getPlaythroughProviderConfig(playthroughTextProviderId)
        : null;
  const contextWindow =
    resolvedConfig?.contextWindow ??
    (typeof manager.getPlaythroughContextWindow === "function"
      ? manager.getPlaythroughContextWindow(playthroughTextProviderId)
      : manager.getContextWindow(playthroughTextProviderId ?? undefined));
  const reserveOutputTokens =
    resolvedConfig?.maxTokens ??
    (typeof manager.getPlaythroughMaxTokens === "function"
      ? manager.getPlaythroughMaxTokens(playthroughTextProviderId)
      : typeof manager.getMaxTokens === "function"
        ? manager.getMaxTokens(playthroughTextProviderId ?? undefined)
        : 1200);
  const calibrationKey = resolvedConfig
    ? formatCalibrationKey(resolvedConfig.providerId, resolvedConfig.model)
    : undefined;
  return {
    contextWindow,
    reserveOutputTokens,
    jsonMode: resolvedConfig?.jsonMode,
    calibrationKey,
    providerId: resolvedConfig?.providerId,
    model: resolvedConfig?.model,
  };
}
