import { randomUUID } from "node:crypto";
import type { FastifyPluginAsync, FastifyPluginOptions } from "fastify";
import { z } from "zod";
import {
  AvatarShapeSchema,
  ChapterOpeningModeSchema,
  CoverAspectSchema,
  CustomThemeColorsSchema,
  RegexScriptSchema,
  TagTaxonomyConfigSchema,
  ThemeModeSchema,
  ViewPreferencesSchema,
  WorkspaceWidthPercentSchema,
} from "../../schemas";
import {
  DEFAULT_APP_SETTINGS,
  resolveAppSettings,
  resolveViewPreferences,
} from "../../schemas/settingsDefaults";
import { parseStRegexArray } from "../../engine/regexEngine";
import type { ProviderManager } from "../providerManager";
import { cleanupBackupFiles, computeStorageBreakdown } from "../store";
import {
  dataDir as defaultDataDir,
  loadAppSettings,
  parseRouteBody,
  patchAppSettings,
  providerManager as defaultProviderManager,
  saveAppSettings,
  saveViewPreferences,
  settingsDir as defaultSettingsDir,
} from "./helpers";

export type SettingsRoutesOptions = FastifyPluginOptions & {
  dataDir?: string;
  imagesDir?: string;
  settingsDir?: string;
  charactersDir?: string;
  scenariosDir?: string;
  personasDir?: string;
  lorebooksDir?: string;
  manager?: ProviderManager;
};

const AppearanceBody = z.object({
  avatarShape: AvatarShapeSchema.optional(),
  coverAspect: CoverAspectSchema.optional(),
  workspaceWidthPercent: WorkspaceWidthPercentSchema.optional(),
  themeMode: ThemeModeSchema.optional(),
  themePreset: z.string().optional(),
  customThemeColors: CustomThemeColorsSchema.optional(),
  adaptDisplayHtmlLightMode: z.boolean().optional(),
  paneSwipeEnabled: z.boolean().optional(),
});

const PatchAppSettingsBody = AppearanceBody.extend({
  chapterOpeningMode: ChapterOpeningModeSchema.optional(),
  brainstormIncludeOriginalCard: z.boolean().optional(),
  brainstormAllowNewSections: z.boolean().optional(),
  brainstormConfirmReset: z.boolean().optional(),
  tagTaxonomy: TagTaxonomyConfigSchema.optional(),
  viewPreferences: ViewPreferencesSchema.optional(),
});

export const settingsRoutes: FastifyPluginAsync<SettingsRoutesOptions> = async (
  app,
  options = {},
) => {
  const dataDir = options.dataDir ?? defaultDataDir;
  const settingsDir = options.settingsDir ?? defaultSettingsDir;
  const manager = options.manager ?? defaultProviderManager;

  // Unified resolved settings endpoint (ADR-0003).
  app.get("/api/settings", async () => {
    return resolveAppSettings(loadAppSettings(settingsDir));
  });

  app.patch("/api/settings", async (request, reply) => {
    const body = parseRouteBody(
      PatchAppSettingsBody,
      request.body ?? {},
      reply,
      "settings",
    );
    if (!body) return;
    const { viewPreferences, ...topLevel } = body;
    const hasTopLevel = Object.keys(topLevel).length > 0;
    if (!hasTopLevel && viewPreferences === undefined) {
      return resolveAppSettings(loadAppSettings(settingsDir));
    }
    const updated = patchAppSettings(settingsDir, {
      ...(hasTopLevel ? { topLevel } : {}),
      ...(viewPreferences !== undefined ? { viewPreferences } : {}),
    });
    return resolveAppSettings(updated);
  });

  /** Global Regex Scripts (stored in AppSettings, separate from Preset-scoped scripts). */
  app.get("/api/settings/regex-scripts", async () => {
    const settings = loadAppSettings(settingsDir);
    return { scripts: settings.globalRegexScripts ?? [] };
  });

  app.put("/api/settings/regex-scripts", async (request, reply) => {
    const body = parseRouteBody(
      z.object({ scripts: z.array(RegexScriptSchema) }),
      request.body ?? {},
      reply,
      "regex scripts",
    );
    if (!body) return;
    const updated = saveAppSettings(settingsDir, {
      globalRegexScripts: structuredClone(body.scripts),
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
        error:
          "Invalid regex suite: expected a JSON array of SillyTavern regex scripts.",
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

  app.get("/api/settings/chapter-opening-mode", async () => {
    const settings = loadAppSettings(settingsDir);
    return {
      chapterOpeningMode:
        settings.chapterOpeningMode ?? DEFAULT_APP_SETTINGS.chapterOpeningMode,
    };
  });

  app.put("/api/settings/chapter-opening-mode", async (request, reply) => {
    const body = parseRouteBody(
      z.object({ openingMode: ChapterOpeningModeSchema }),
      request.body ?? {},
      reply,
      "chapter opening mode",
    );
    if (!body) return;
    const updated = saveAppSettings(settingsDir, {
      chapterOpeningMode: body.openingMode,
    });
    return {
      chapterOpeningMode:
        updated.chapterOpeningMode ?? DEFAULT_APP_SETTINGS.chapterOpeningMode,
    };
  });

  app.get("/api/settings/brainstorm", async () => {
    const settings = loadAppSettings(settingsDir);
    const resolved = resolveAppSettings(settings);
    const textProviderId = manager.hasExplicitTaskProvider("brainstorm")
      ? manager.taskProviderId("brainstorm")
      : (settings.brainstormTextProviderId ?? null);
    return {
      includeOriginalCard: resolved.brainstormIncludeOriginalCard,
      textProviderId,
      allowNewSections: resolved.brainstormAllowNewSections,
      confirmReset: resolved.brainstormConfirmReset,
    };
  });

  app.put("/api/settings/brainstorm", async (request, reply) => {
    const body = parseRouteBody(
      z.object({
        includeOriginalCard: z.boolean().optional(),
        textProviderId: z.string().nullable().optional(),
        allowNewSections: z.boolean().optional(),
        confirmReset: z.boolean().optional(),
      }),
      request.body ?? {},
      reply,
      "brainstorm settings",
    );
    if (!body) return;
    if (body.textProviderId !== undefined) {
      manager.setTaskProviderOverrides({
        brainstorm: body.textProviderId,
      });
    }
    const updated = saveAppSettings(settingsDir, {
      ...(body.includeOriginalCard !== undefined
        ? { brainstormIncludeOriginalCard: body.includeOriginalCard }
        : {}),
      ...(body.allowNewSections !== undefined
        ? { brainstormAllowNewSections: body.allowNewSections }
        : {}),
      ...(body.confirmReset !== undefined
        ? { brainstormConfirmReset: body.confirmReset }
        : {}),
      ...(body.textProviderId !== undefined
        ? { brainstormTextProviderId: undefined }
        : {}),
    });
    const resolved = resolveAppSettings(updated);
    return {
      includeOriginalCard: resolved.brainstormIncludeOriginalCard,
      textProviderId: manager.taskProviderId("brainstorm"),
      allowNewSections: resolved.brainstormAllowNewSections,
      confirmReset: resolved.brainstormConfirmReset,
    };
  });

  app.get("/api/settings/appearance", async () => {
    const resolved = resolveAppSettings(loadAppSettings(settingsDir));
    return {
      avatarShape: resolved.avatarShape,
      coverAspect: resolved.coverAspect,
      workspaceWidthPercent: resolved.workspaceWidthPercent,
      themeMode: resolved.themeMode,
      themePreset: resolved.themePreset,
      customThemeColors: resolved.customThemeColors,
      adaptDisplayHtmlLightMode: resolved.adaptDisplayHtmlLightMode,
      paneSwipeEnabled: resolved.paneSwipeEnabled,
    };
  });

  app.put("/api/settings/appearance", async (request, reply) => {
    const body = parseRouteBody(
      AppearanceBody,
      request.body ?? {},
      reply,
      "appearance settings",
    );
    if (!body) return;
    const resolved = resolveAppSettings(saveAppSettings(settingsDir, body));
    return {
      avatarShape: resolved.avatarShape,
      coverAspect: resolved.coverAspect,
      workspaceWidthPercent: resolved.workspaceWidthPercent,
      themeMode: resolved.themeMode,
      themePreset: resolved.themePreset,
      customThemeColors: resolved.customThemeColors,
      adaptDisplayHtmlLightMode: resolved.adaptDisplayHtmlLightMode,
      paneSwipeEnabled: resolved.paneSwipeEnabled,
    };
  });

  // Resolved server-owned view preferences (defaults filled server-side; ADR-0003).
  app.get("/api/settings/preferences", async () => {
    const settings = loadAppSettings(settingsDir);
    return { preferences: resolveViewPreferences(settings.viewPreferences) };
  });

  app.put("/api/settings/preferences", async (request, reply) => {
    const body = parseRouteBody(
      ViewPreferencesSchema,
      request.body ?? {},
      reply,
      "preferences",
    );
    if (!body) return;
    const updated = saveViewPreferences(settingsDir, body);
    return { preferences: resolveViewPreferences(updated.viewPreferences) };
  });

  // Storage breakdown across playthroughs, images, characters, personas, lorebooks,
  // settings/presets, orphan images, and .bak quarantine files.
  app.get("/api/settings/storage", async (_request, reply) => {
    try {
      return computeStorageBreakdown({
        playthroughsDir: dataDir,
        imagesDir: options.imagesDir,
        settingsDir: options.settingsDir,
        charactersDir: options.charactersDir,
        scenariosDir: options.scenariosDir,
        personasDir: options.personasDir,
        lorebooksDir: options.lorebooksDir,
      });
    } catch (error) {
      const reason =
        error instanceof Error
          ? error.message
          : "Failed to compute storage breakdown";
      return reply.code(500).send({ error: reason });
    }
  });

  // Remove all .bak and .bak.<timestamp> backup/quarantine files and folders.
  app.post("/api/settings/storage/cleanup-backups", async (_request, reply) => {
    try {
      return cleanupBackupFiles({
        playthroughsDir: dataDir,
        imagesDir: options.imagesDir,
        settingsDir: options.settingsDir,
        charactersDir: options.charactersDir,
        scenariosDir: options.scenariosDir,
        personasDir: options.personasDir,
        lorebooksDir: options.lorebooksDir,
      });
    } catch (error) {
      const reason =
        error instanceof Error ? error.message : "Backup cleanup failed";
      return reply.code(500).send({ error: reason });
    }
  });
};
