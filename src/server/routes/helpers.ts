import type { FastifyReply } from "fastify";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { z } from "zod";
import type { PromptPreset } from "../../schemas";
import {
  loadAppSettings,
  saveAppSettings,
  saveViewPreferences,
} from "../appSettingsStore";
import { createProviderManager } from "../providerManager";
import { atomicWriteJson } from "../persistence";
import { TimeoutError } from "../provider/openaiClient";

export { loadAppSettings, saveAppSettings, saveViewPreferences };

export const dataDir = join(process.cwd(), "data", "playthroughs");
export const settingsDir = join(process.cwd(), "data");
/** Generated image bytes live in their own content-addressed directory (see
 *  imageStore.ts) — re-exported here as the route-level default. */
export { IMAGES_DIR as imagesDir } from "../imageStore";
export const providerManager = createProviderManager(settingsDir);

export function presetsPath(dir: string = join(process.cwd(), "data")): string {
  return join(dir, "prompt-presets.json");
}

export function userPresetsPath(
  dir: string = join(process.cwd(), "data"),
): string {
  return join(dir, "user-prompt-presets.json");
}

function readPresetFile(path: string): PromptPreset[] {
  if (!existsSync(path)) return [];
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    return Array.isArray(parsed) ? (parsed as PromptPreset[]) : [];
  } catch {
    return [];
  }
}

/**
 * Load all prompt presets: shipped read-only presets from `data/prompt-presets.json`
 * followed by user-created presets from `data/user-prompt-presets.json`.
 *
 * When `user-prompt-presets.json` does not exist yet on disk, any legacy
 * `readonly: false` presets stored inside `prompt-presets.json` are included so
 * pre-split user presets (and test fixtures) remain visible and migrate cleanly
 * into `user-prompt-presets.json` on the first write.
 */
export function loadPresets(dir?: string): PromptPreset[] {
  const shippedFile = readPresetFile(presetsPath(dir));
  const userPath = userPresetsPath(dir);
  if (!existsSync(userPath)) {
    return shippedFile;
  }
  const shippedReadonly = shippedFile.filter((p) => p.readonly);
  const userPresets = readPresetFile(userPath).map((p) => ({
    ...p,
    readonly: false,
  }));
  return [...shippedReadonly, ...userPresets];
}

/**
 * Persist user-created (`readonly: false`) presets to `data/user-prompt-presets.json`,
 * leaving the committed `data/prompt-presets.json` seed file untouched.
 */
export function savePresets(presets: PromptPreset[], dir?: string): void {
  const userPresets = presets
    .filter((p) => !p.readonly)
    .map((p) => ({ ...p, readonly: false }));
  atomicWriteJson(userPresetsPath(dir), userPresets);
}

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
export function parseRouteBody<S extends z.ZodTypeAny>(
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
