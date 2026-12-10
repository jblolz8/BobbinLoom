import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  EMPTY_MODULE_SET,
  PromptConfigSchema,
  type PromptModuleSet,
  type PromptPreset,
} from "../../schemas";
import {
  loadAppSettings,
  loadPresets,
  parseRouteBody,
  savePresets,
  settingsDir as defaultSettingsDir,
} from "./helpers";
import { promptConfigFromPreset } from "../promptConfigStore";
import { importSillyTavernPreset } from "../../engine/stPresetImport";
import { tryImportNativePromptPreset } from "../../engine/nativePromptPresetImport";

const CreatePresetBody = z.object({
  name: z.string().min(1),
  cloneFromId: z.string().optional(),
});

const UpdatePresetBody = PromptConfigSchema.partial().extend({
  name: z.string().min(1).optional(),
});

export type PresetRoutesOptions = {
  settingsDir?: string;
};

export async function presetRoutes(
  app: FastifyInstance,
  options?: PresetRoutesOptions,
): Promise<void> {
  const settingsDir = options?.settingsDir ?? defaultSettingsDir;

  app.get("/api/prompt-presets", async () => {
    const presets = loadPresets(settingsDir);
    return presets.map(({ id, name, readonly, modules }) => ({
      id,
      name,
      readonly,
      moduleCount: modules.turn.length,
    }));
  });

  app.get("/api/prompt-presets/:id", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const preset = loadPresets(settingsDir).find((p) => p.id === params.id);
    if (!preset) return reply.code(404).send({ error: "Preset not found" });
    return preset;
  });

  app.post("/api/prompt-presets", async (request, reply) => {
    const body = parseRouteBody(
      CreatePresetBody,
      request.body ?? {},
      reply,
      "preset create request",
    );
    if (!body) return;
    const presets = loadPresets(settingsDir);

    let clonedConfig: ReturnType<typeof promptConfigFromPreset> = {
      modules: structuredClone(EMPTY_MODULE_SET),
    };
    if (body.cloneFromId) {
      const source = presets.find((p) => p.id === body.cloneFromId);
      if (!source)
        return reply.code(404).send({ error: "Source preset not found" });
      clonedConfig = promptConfigFromPreset(source);
    }

    const id = `preset_${randomUUID()}`;
    const preset: PromptPreset = {
      id,
      name: body.name,
      readonly: false,
      ...clonedConfig,
    };
    presets.push(preset);
    savePresets(presets, settingsDir);
    return reply.code(201).send(preset);
  });

  app.put("/api/prompt-presets/:id", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const body = parseRouteBody(
      UpdatePresetBody,
      request.body ?? {},
      reply,
      "preset update request",
    );
    if (!body) return;
    const presets = loadPresets(settingsDir);
    const index = presets.findIndex((p) => p.id === params.id);
    if (index === -1)
      return reply.code(404).send({ error: "Preset not found" });
    if (presets[index].readonly)
      return reply.code(403).send({ error: "Cannot modify read-only preset" });

    if (body.name !== undefined) presets[index].name = body.name;
    if (body.modules !== undefined)
      presets[index].modules = structuredClone(body.modules);
    if (body.characterFormat !== undefined)
      presets[index].characterFormat = structuredClone(body.characterFormat);
    if (body.imageGeneration !== undefined)
      presets[index].imageGeneration = structuredClone(body.imageGeneration);
    if (body.squashSystemMessages !== undefined)
      presets[index].squashSystemMessages = body.squashSystemMessages;
    if (body.assistantPrefill !== undefined)
      presets[index].assistantPrefill = body.assistantPrefill;
    if (body.regexScripts !== undefined)
      presets[index].regexScripts = structuredClone(body.regexScripts);
    savePresets(presets, settingsDir);
    return presets[index];
  });

  app.delete("/api/prompt-presets/:id", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const presets = loadPresets(settingsDir);
    const index = presets.findIndex((p) => p.id === params.id);
    if (index === -1)
      return reply.code(404).send({ error: "Preset not found" });
    if (presets[index].readonly)
      return reply.code(403).send({ error: "Cannot delete read-only preset" });

    presets.splice(index, 1);
    savePresets(presets, settingsDir);
    return { ok: true };
  });

  /** Import a SillyTavern Chat Completion preset JSON (`{ filename, contents }`),
   *  inheriting `characterFormat` and `imageGeneration` from the active/Default preset
   *  and keeping sampler parameters owned by Provider Connections. */
  app.post("/api/prompt-presets/import", async (request, reply) => {
    const parsed = z
      .object({
        filename: z.string().min(1),
        contents: z.unknown(),
      })
      .safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply
        .code(400)
        .send({ error: "Invalid import body: filename and contents required" });
    }
    const presets = loadPresets(settingsDir);
    const settings = loadAppSettings(settingsDir);
    const fallbackPreset =
      presets.find((p) => p.id === settings.activePresetId) ??
      presets.find((p) => p.id === "default");

    try {
      const importOptions = {
        id: `preset_${randomUUID()}`,
        characterFormat:
          settings.promptConfig?.characterFormat ??
          fallbackPreset?.characterFormat,
        imageGeneration:
          settings.promptConfig?.imageGeneration ??
          fallbackPreset?.imageGeneration,
        regexIdGenerator: () => `rx_${randomUUID()}`,
      };
      const { preset, report } =
        tryImportNativePromptPreset(
          parsed.data.contents,
          parsed.data.filename,
          importOptions,
        ) ??
        importSillyTavernPreset(
          parsed.data.contents,
          parsed.data.filename,
          importOptions,
        );
      presets.push(preset);
      savePresets(presets, settingsDir);
      return reply.code(201).send({ preset, report });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return reply.code(400).send({ error: message });
    }
  });
}
