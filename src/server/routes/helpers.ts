import type { FastifyReply } from "fastify";
import { join } from "node:path";
import type { z } from "zod";
import {
  loadAppSettings,
  patchAppSettings,
  saveAppSettings,
  saveViewPreferences,
} from "../appSettingsStore";
import { createProviderManager } from "../providerManager";
import { TimeoutError } from "../provider/openaiClient";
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
