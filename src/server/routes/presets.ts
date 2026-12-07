import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  AvatarShapeSchema,
  CoverAspectSchema,
  ChapterOpeningModeSchema,
  CustomThemeColorsSchema,
  EMPTY_MODULE_SET,
  PromptConfigSchema,
  RegexScriptSchema,
  TagTaxonomyConfigSchema,
  ThemeModeSchema,
  WorkspaceWidthPercentSchema,
  type PromptModuleSet,
  type PromptPreset,
  ViewPreferencesSchema,
} from "../../schemas";
import {
  loadPresets,
  parseRouteBody,
  savePresets,
  loadAppSettings,
  saveAppSettings,
  saveViewPreferences,
  settingsDir as defaultSettingsDir,
} from "./helpers";
import { DEFAULT_APP_SETTINGS } from "../appSettingsStore";
import { promptConfigFromPreset } from "../promptConfigStore";
import { importSillyTavernPreset } from "../../engine/stPresetImport";
import { tryImportNativePromptPreset } from "../../engine/nativePromptPresetImport";
import { parseStRegexArray } from "../../engine/regexEngine";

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

/** The appearance panel's writable fields. Declared once so the route can `safeParse` it and
 *  answer 400 with the reason, instead of letting a thrown ZodError become a 500. */
const AppearanceBody = z.object({
  avatarShape: AvatarShapeSchema.optional(),
  coverAspect: CoverAspectSchema.optional(),
  workspaceWidthPercent: WorkspaceWidthPercentSchema.optional(),
  themeMode: ThemeModeSchema.optional(),
  themePreset: z.string().optional(),
  customThemeColors: CustomThemeColorsSchema.optional(),
  adaptDisplayHtmlLightMode: z.boolean().optional(),
  /** The panel swipe is display, not appearance — it lives here because this is the settings surface
   *  the play view already reads, and the panel that edits it is the one the user thinks of as
   *  "how the app behaves". */
  paneSwipeEnabled: z.boolean().optional(),
});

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

  /** Global Regex Scripts (stored in AppSettings, separate from Preset-scoped scripts). */
  app.get("/api/settings/regex-scripts", async () => {
    const settings = loadAppSettings(settingsDir);
    return { scripts: settings.globalRegexScripts ?? [] };
  });

  app.put("/api/settings/regex-scripts", async (request, reply) => {
    const parsed = z
      .object({ scripts: z.array(RegexScriptSchema) })
      .safeParse(request.body ?? {});
    if (!parsed.success) {
      const reason = parsed.error.issues
        .map((issue) => `${issue.path.join(".") || "body"} ${issue.message}`)
        .join("; ");
      return reply
        .code(400)
        .send({ error: `Invalid regex scripts: ${reason}` });
    }
    const updated = saveAppSettings(settingsDir, {
      globalRegexScripts: structuredClone(parsed.data.scripts),
    });
    return { scripts: updated.globalRegexScripts ?? [] };
  });

  app.post("/api/settings/regex-scripts/import", async (request, reply) => {
    const parsed = z
      .object({
        contents: z.unknown(),
        replace: z.boolean().optional(),
      })
      .safeParse(request.body ?? {});
    if (!parsed.success || !Array.isArray(parsed.data.contents)) {
      return reply.code(400).send({
        error: "Invalid regex suite: expected a JSON array of SillyTavern regex scripts.",
      });
    }
    const { scripts: parsedScripts, skipped: parseSkipped } = parseStRegexArray(
      parsed.data.contents,
      () => `rx_${randomUUID()}`,
    );
    const imported: z.infer<typeof RegexScriptSchema>[] = [];
    let skipped = parseSkipped;
    for (const candidate of parsedScripts) {
      const checked = RegexScriptSchema.safeParse(candidate);
      if (checked.success) {
        imported.push(checked.data);
      } else {
        skipped += 1;
      }
    }
    const settings = loadAppSettings(settingsDir);
    const merged = parsed.data.replace
      ? imported
      : [...(settings.globalRegexScripts ?? []), ...imported];
    const updated = saveAppSettings(settingsDir, {
      globalRegexScripts: structuredClone(merged),
    });
    return reply.code(201).send({
      scripts: updated.globalRegexScripts ?? [],
      importedCount: imported.length,
      skippedCount: skipped,
    });
  });

  app.get("/api/settings/tag-taxonomy", async () => {
    const settings = loadAppSettings(settingsDir);
    return {
      tagTaxonomy: settings.tagTaxonomy ?? {
        customCategories: [],
        tagOverrides: {},
      },
    };
  });

  app.put("/api/settings/tag-taxonomy", async (request, reply) => {
    const body = parseRouteBody(
      TagTaxonomyConfigSchema,
      request.body ?? {},
      reply,
      "tag taxonomy config",
    );
    if (!body) return;
    const updated = saveAppSettings(settingsDir, { tagTaxonomy: body });
    return {
      tagTaxonomy: updated.tagTaxonomy ?? {
        customCategories: [],
        tagOverrides: {},
      },
    };
  });

  /** The last chapter-opening mode the player chose. Its own endpoint rather than a field on the
   *  appearance payload: it is not appearance, and that route hand-lists its response fields, which
   *  would silently drop it. */
  app.get("/api/settings/chapter-opening-mode", async () => {
    const settings = loadAppSettings(settingsDir);
    return {
      chapterOpeningMode:
        settings.chapterOpeningMode ?? DEFAULT_APP_SETTINGS.chapterOpeningMode,
    };
  });

  app.put("/api/settings/chapter-opening-mode", async (request, reply) => {
    // safeParse, not parse: an invalid value must be a 400 WITH the reason rather than the 500 a
    // thrown ZodError would produce, and nothing may be written.
    const parsed = z
      .object({ openingMode: ChapterOpeningModeSchema })
      .safeParse(request.body ?? {});
    if (!parsed.success) {
      const reason = parsed.error.issues
        .map((issue) => `${issue.path.join(".") || "body"} ${issue.message}`)
        .join("; ");
      return reply
        .code(400)
        .send({ error: `Invalid chapter opening mode: ${reason}` });
    }
    const updated = saveAppSettings(settingsDir, {
      chapterOpeningMode: parsed.data.openingMode,
    });
    return {
      chapterOpeningMode:
        updated.chapterOpeningMode ?? DEFAULT_APP_SETTINGS.chapterOpeningMode,
    };
  });

  /** The brainstorm assistant's preferences: the original-card context, and which connection it
   *  thinks with. One endpoint with both fields optional, so each control saves as it changes. */
  app.get("/api/settings/brainstorm", async () => {
    const settings = loadAppSettings(settingsDir);
    return {
      includeOriginalCard: settings.brainstormIncludeOriginalCard ?? false,
      textProviderId: settings.brainstormTextProviderId ?? null,
      allowNewSections:
        settings.brainstormAllowNewSections ??
        DEFAULT_APP_SETTINGS.brainstormAllowNewSections ??
        true,
    };
  });

  app.put("/api/settings/brainstorm", async (request, reply) => {
    // safeParse, so an invalid value is a 400 with the reason rather than a 500, and nothing is
    // written.
    const parsed = z
      .object({
        includeOriginalCard: z.boolean().optional(),
        textProviderId: z.string().nullable().optional(),
        allowNewSections: z.boolean().optional(),
      })
      .safeParse(request.body ?? {});
    if (!parsed.success) {
      const reason = parsed.error.issues
        .map((issue) => `${issue.path.join(".") || "body"} ${issue.message}`)
        .join("; ");
      return reply
        .code(400)
        .send({ error: `Invalid brainstorm settings: ${reason}` });
    }
    const updated = saveAppSettings(settingsDir, {
      ...(parsed.data.includeOriginalCard !== undefined
        ? { brainstormIncludeOriginalCard: parsed.data.includeOriginalCard }
        : {}),
      ...(parsed.data.textProviderId !== undefined
        ? { brainstormTextProviderId: parsed.data.textProviderId }
        : {}),
      ...(parsed.data.allowNewSections !== undefined
        ? { brainstormAllowNewSections: parsed.data.allowNewSections }
        : {}),
    });
    return {
      includeOriginalCard: updated.brainstormIncludeOriginalCard ?? false,
      textProviderId: updated.brainstormTextProviderId ?? null,
      allowNewSections:
        updated.brainstormAllowNewSections ??
        DEFAULT_APP_SETTINGS.brainstormAllowNewSections ??
        true,
    };
  });

  app.get("/api/settings/appearance", async () => {
    const settings = loadAppSettings(settingsDir);
    return {
      avatarShape: settings.avatarShape ?? DEFAULT_APP_SETTINGS.avatarShape,
      coverAspect: settings.coverAspect ?? DEFAULT_APP_SETTINGS.coverAspect,
      workspaceWidthPercent:
        settings.workspaceWidthPercent ??
        DEFAULT_APP_SETTINGS.workspaceWidthPercent ??
        80,
      themeMode: settings.themeMode ?? DEFAULT_APP_SETTINGS.themeMode,
      themePreset: settings.themePreset ?? DEFAULT_APP_SETTINGS.themePreset,
      customThemeColors: settings.customThemeColors ?? {},
      adaptDisplayHtmlLightMode:
        settings.adaptDisplayHtmlLightMode ??
        DEFAULT_APP_SETTINGS.adaptDisplayHtmlLightMode ??
        true,
      paneSwipeEnabled:
        settings.paneSwipeEnabled ??
        DEFAULT_APP_SETTINGS.paneSwipeEnabled ??
        true,
    };
  });

  app.put("/api/settings/appearance", async (request, reply) => {
    // safeParse, not parse: an invalid value must be a 400 WITH the reason rather than the 500 a
    // thrown ZodError would produce — and nothing may be written (same rule as promptConfig.ts).
    const parsed = AppearanceBody.safeParse(request.body ?? {});
    if (!parsed.success) {
      const reason = parsed.error.issues
        .map((issue) => `${issue.path.join(".") || "body"} ${issue.message}`)
        .join("; ");
      return reply
        .code(400)
        .send({ error: `Invalid appearance settings: ${reason}` });
    }
    const updated = saveAppSettings(settingsDir, parsed.data);
    return {
      avatarShape: updated.avatarShape ?? DEFAULT_APP_SETTINGS.avatarShape,
      coverAspect: updated.coverAspect ?? DEFAULT_APP_SETTINGS.coverAspect,
      workspaceWidthPercent:
        updated.workspaceWidthPercent ??
        DEFAULT_APP_SETTINGS.workspaceWidthPercent ??
        80,
      themeMode: updated.themeMode ?? DEFAULT_APP_SETTINGS.themeMode,
      themePreset: updated.themePreset ?? DEFAULT_APP_SETTINGS.themePreset,
      customThemeColors: updated.customThemeColors ?? {},
      adaptDisplayHtmlLightMode:
        updated.adaptDisplayHtmlLightMode ??
        DEFAULT_APP_SETTINGS.adaptDisplayHtmlLightMode ??
        true,
      paneSwipeEnabled:
        updated.paneSwipeEnabled ??
        DEFAULT_APP_SETTINGS.paneSwipeEnabled ??
        true,
    };
  });

  /**
   * The reader's display preferences — every list's view mode and sort, the chat's toggles, the
   * play-nav tabs, the stale-note dismissals.
   *
   * This route deliberately does NOT fill defaults the way the appearance route does. It returns
   * exactly what was chosen, because an ABSENT leaf is the signal the client's one-shot adoption
   * reads to tell "never migrated" from "chosen equal to the default". The client resolves defaults
   * in one place (`resolveViewPreferences`).
   */
  app.get("/api/settings/preferences", async () => {
    const settings = loadAppSettings(settingsDir);
    return { preferences: settings.viewPreferences ?? {} };
  });

  app.put("/api/settings/preferences", async (request, reply) => {
    // safeParse: an invalid value is a 400 WITH the reason rather than the 500 a thrown ZodError
    // would give, and nothing is written. The store merges group by group, so a body carrying one
    // leaf leaves every other preference alone.
    const parsed = ViewPreferencesSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      const reason = parsed.error.issues
        .map((issue) => `${issue.path.join(".") || "body"} ${issue.message}`)
        .join("; ");
      return reply.code(400).send({ error: `Invalid preferences: ${reason}` });
    }
    const updated = saveViewPreferences(settingsDir, parsed.data);
    return { preferences: updated.viewPreferences ?? {} };
  });
}
