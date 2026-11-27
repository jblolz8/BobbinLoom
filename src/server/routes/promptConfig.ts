import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { PromptConfigSchema } from "../../schemas";
import { loadPresets, settingsDir as defaultSettingsDir } from "./helpers";
import {
  loadPromptConfig,
  mergePromptConfigPatch,
  persistPromptConfig,
  promptConfigFromPreset,
} from "../promptConfigStore";

const PatchPromptConfigBody = PromptConfigSchema.partial();

const ActivePresetBody = z.object({
  presetId: z.string().min(1),
});

export type PromptConfigRoutesOptions = {
  settingsDir?: string;
};

export async function promptConfigRoutes(
  app: FastifyInstance,
  options?: PromptConfigRoutesOptions,
): Promise<void> {
  const settingsDir = options?.settingsDir ?? defaultSettingsDir;

  app.get("/api/prompt-config", async () => loadPromptConfig(settingsDir));

  // Merge one or more sections into the global config. Everything else is left
  // untouched — a text edit to the image instruction must never clobber the turn
  // modules or the sheet format.
  app.patch("/api/prompt-config", async (request, reply) => {
    // safeParse, not parse: an invalid block must be a 400 WITH the reason rather
    // than the 500 a thrown ZodError would produce, and nothing may be written.
    const parsed = PatchPromptConfigBody.safeParse(request.body ?? {});
    if (!parsed.success) {
      const reason = parsed.error.issues
        .map((issue) => `${issue.path.join(".") || "body"} ${issue.message}`)
        .join("; ");
      return reply
        .code(400)
        .send({ error: `Invalid prompt config patch: ${reason}` });
    }
    const current = loadPromptConfig(settingsDir);
    const next = mergePromptConfigPatch(current.promptConfig, parsed.data);
    return persistPromptConfig(settingsDir, current.activePresetId, next);
  });

  // Switch to a preset (and, when called with the CURRENT preset id, reload it).
  // Both mean the same thing: copy the preset's config over the global one and
  // point `activePresetId` at it — discarding any unsaved edits.
  app.put("/api/prompt-config/active", async (request, reply) => {
    const parsed = ActivePresetBody.safeParse(request.body ?? {});
    if (!parsed.success)
      return reply.code(400).send({ error: "presetId is required" });
    const preset = loadPresets(settingsDir).find(
      (p) => p.id === parsed.data.presetId,
    );
    if (!preset) return reply.code(404).send({ error: "Preset not found" });
    const promptConfig = promptConfigFromPreset(preset);
    return persistPromptConfig(settingsDir, preset.id, promptConfig);
  });
}
