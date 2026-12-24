import type { FastifyPluginAsync, FastifyPluginOptions } from "fastify";
import { z } from "zod";
import {
  AuthorNoteSchema,
  ChapterOpeningModeSchema,
  CharacterContextScopeSchema,
  ClothingItemSchema,
  InventoryActionSchema,
} from "../../schemas";
import type { Playthrough, ScenarioPreferences } from "../../schemas";
import {
  commitHeadSwipeState,
  getAllMemoryEvents,
  parseUserInput,
} from "../../engine/engine";
import { composeScenarioContext } from "../../engine/scenarioCards";
import { assembleTurnPrompt } from "../openAiCompatibleProvider";
import {
  formatCalibrationKey,
  resolveEffectiveCalibration,
} from "../provider/promptBuilder";
import {
  CardGreetingValidationError,
  CHARACTERS_DIR,
  createBlankPlaythroughRecord,
  createPlaythroughFromSeedRecord,
  createPlaythroughRecord,
  deletePlaythroughRecordAsync,
  duplicatePlaythroughRecord,
  branchPlaythroughRecord,
  getLorebook,
  getPersona,
  getPlaythroughRecord,
  getPlaythroughRecordAsync,
  getScenario,
  isSafePlaythroughId,
  listPlaythroughSummaries,
  listPlaythroughTimelines,
  loadDefaultPersona,
  mutatePlaythroughAsync,
  renamePlaythroughRecord,
  resolveAllScenarioCovers,
  resolveCast,
  resolvePlaythroughScenarioText,
  SCENARIOS_DIR,
  setPlaythroughCoverRecord,
  setPlaythroughTagsRecord,
  updatePlaythroughRecord,
  withPlaythroughLock,
  writePlaythroughDraftAsync,
} from "../store";
import { inventoryAction } from "../midStoryActions";
import {
  closeChapterAction,
  collectCloseableChapterMessages,
  fleshOutCharacterAction,
  fleshOutCharacterDraftAction,
  generateNewCharacterAction,
  MIN_CHAPTER_MESSAGES,
  revertToSimpleCharacterAction,
  worldStateAction,
  resummarizeChapterAction,
  updateChapterAction,
  updateMetaSummaryAction,
  updatePlaythroughContextAction,
  recompactMetaSummaryAction,
} from "../stateActions";
import {
  buildOpeningPrompt,
  buildTokenUsage,
  executeTurn,
} from "../turnActions";
import {
  ensureImageInPlaythroughStore,
  imageFilePath,
  pinPendingImage,
  sweepOrphansInDataDir,
  unpinPendingImage,
} from "../imageStore";
import { resolvePlaythroughCover } from "../coverResolver";
import {
  loadPromptConfig,
  resolveEffectivePromptConfig,
  resolvePlaythroughPromptConfig,
} from "../promptConfigStore";
import { loadPresets } from "../stores/presets";
import {
  publishGenerationProgress,
  readGenerationProgress,
  clearGenerationProgress,
} from "../generationProgress";
import { applyStatePatch } from "../../engine/stateMutations";
import {
  ensureAllSections,
  normalizedContentSectionNames,
} from "../../engine/characterFormat";
import { seedMemorySummary } from "../../engine/characterSections";
import { buildFleshOutStoryContext } from "../stateActions";
import {
  abortOnClientDisconnect,
  dataDir as defaultDataDir,
  imagesDir as defaultImagesDir,
  loadAppSettings,
  parseRouteBody,
  providerManager,
  resolveStoryMeteringConfig,
  sendAiRouteError,
  settingsDir as defaultSettingsDir,
} from "./helpers";
import type { ProviderManager } from "../providerManager";

const CreatePlaythroughBody = z.object({
  name: z.string().min(1).default("New Playthrough"),
  personaId: z.string().optional(),
  castIds: z.array(z.string()).optional(),
  blank: z.boolean().optional(),
  lorebookIds: z.array(z.string()).optional(),
  setting: z.string().optional(),
  scenarioId: z.string().nullable().optional(),
  tags: z.array(z.string()).optional(),
  textProviderId: z.string().nullable().optional(),
  presetId: z.string().nullable().optional(),
  cardGreeting: z
    .union([
      z.object({
        source: z.literal("character").optional(),
        characterTemplateId: z.string().min(1),
        greetingIndex: z.number().int().min(0).optional(),
      }),
      z.object({
        source: z.literal("scenario"),
        scenarioId: z.string().min(1),
        greetingIndex: z.number().int().min(0).optional(),
      }),
    ])
    .optional(),
});

const RenameBody = z.object({ name: z.string().min(1) });

const TagsBody = z.object({ tags: z.array(z.string()) });

const SuggestPlaythroughTagsBody = z.object({
  providerId: z.string().optional(),
  currentTags: z.array(z.string()).optional(),
  libraryTags: z.array(z.string()).optional(),
  guidance: z.string().optional(),
  includeWorldState: z.boolean().default(true),
  includeCastAndPersona: z.boolean().default(true),
  includeChaptersAndTimeline: z.boolean().default(true),
  includeCurrentChapterMessages: z.boolean().default(true),
});

const DraftBody = z.object({ content: z.string() });

/** A manual cover: the image's content-addressed file name. How the frame is shaped and
 *  filled is a display setting, not a property of the choice. */
const CoverBody = z.object({
  file: z.string(),
});

const GenerateBody = z.object({
  name: z.string().min(1).default("New Adventure"),
  /** The text connection to generate with. Absent = the stored preference, then the
   *  active connection; an id that no longer resolves falls back the same way. */
  providerId: z.string().optional(),
  setting: z.string().optional(),
  scenarioId: z.string().nullable().optional(),
  tags: z.array(z.string()).optional(),
  personaId: z.string().optional(),
  castIds: z.array(z.string()).optional(),
  generateOpeningChoices: z.boolean().optional(),
  openingMode: z.enum(["quick", "fleshedOut"]).default("fleshedOut"),
  lorebookIds: z.array(z.string()).optional(),
  presetId: z.string().nullable().optional(),
  allowAdditionalCharacters: z.boolean().optional(),
  sessionId: z.string().optional(),
});

const WorldStateActionBody = z.object({
  worldStateId: z.string().optional(),
  action: z.enum(["add", "delete", "edit"]),
  name: z.string().optional(),
  description: z.string().optional(),
});

const EditPlayerBody = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Player name cannot be empty")
    .optional(),
  description: z.string().optional(),
  bodyType: z.string().optional(),
  appearance: z.string().optional(),
  conditions: z.array(z.string()).optional(),
  flags: z.array(z.string()).optional(),
  clothing: z.array(ClothingItemSchema).optional(),
});

const CloseChapterBody = z.object({
  /** How the next chapter opens. Remembered by the client; absent means `continuation`. */
  openingMode: ChapterOpeningModeSchema.default("continuation"),
  /** The player's own message to open the new chapter with. It becomes the first message of that
   *  chapter — NOT part of the chapter being closed, and not part of its summary. */
  openingMessage: z.string().optional(),
  /** The text connection to close the chapter with (the summary AND the opening turn). Absent =
   *  the stored chapter preference, then the active connection. */
  providerId: z.string().optional(),
  /** Active suggested-choices toggle so post-close metering matches the user's preference. */
  choicesEnabled: z.boolean().optional(),
});

/** Injectable seams (all defaulted) so the delete sweep can be exercised against
 *  a temp data directory — no test may touch the real store. */
export type PlaythroughRoutesOptions = FastifyPluginOptions & {
  dataDir?: string;
  imagesDir?: string;
  /** The character library, read for a cast-collage cover. Same seam idea as `dataDir`. */
  charactersDir?: string;
  /** The scenario library, read for linked scenario context, greetings, and Priority #3 covers. */
  scenariosDir?: string;
  /** Injectable settings directory for prompt config & app settings. */
  settingsDir?: string;
  /** Injectable personas directory for seed persona resolution. */
  personasDir?: string;
  /** Injectable lorebooks directory for scenario-seed lorebook lookup. */
  lorebooksDir?: string;
  /** Injectable so a test can hand this plugin connections of its own (as the image and
   *  provider route plugins already allow). Falls back to the shared singleton. */
  manager?: ProviderManager;
};

export const playthroughRoutes: FastifyPluginAsync<
  PlaythroughRoutesOptions
> = async (app, options = {}) => {
  const dataDir = options.dataDir ?? defaultDataDir;
  const imagesDir = options.imagesDir ?? defaultImagesDir;
  const charactersDir = options.charactersDir ?? CHARACTERS_DIR;
  const scenariosDir = options.scenariosDir ?? SCENARIOS_DIR;
  const settingsDir = options.settingsDir ?? defaultSettingsDir;
  const personasDir = options.personasDir;
  const lorebooksDir = options.lorebooksDir;
  const manager = options.manager ?? providerManager;
  const getLorebookLookup = lorebooksDir
    ? (id: string) => getLorebook(id, lorebooksDir)
    : undefined;
  const getScenarioLookup = (id: string) => getScenario(id, scenariosDir);

  function validatePlaythroughPins(input: {
    textProviderId?: string | null;
    presetId?: string | null;
  }):
    | { ok: true; textProviderId?: string | null; presetId?: string | null }
    | { ok: false; error: string } {
    const normalized: {
      textProviderId?: string | null;
      presetId?: string | null;
    } = {};
    if (input.textProviderId !== undefined) {
      const id = input.textProviderId?.trim() || null;
      if (id && !manager.textConnectionById(id)) {
        return { ok: false, error: "Unknown text provider connection" };
      }
      normalized.textProviderId = id;
    }
    if (input.presetId !== undefined) {
      const id = input.presetId?.trim() || null;
      if (id && !loadPresets(settingsDir).some((p) => p.id === id)) {
        return { ok: false, error: "Unknown prompt preset" };
      }
      normalized.presetId = id;
    }
    return { ok: true, ...normalized };
  }

  function resolvePlaythroughCharacterTask(playthroughId: string) {
    const playthrough = getPlaythroughRecord(dataDir, playthroughId);
    const explicitCharId = manager.characterTextProviderId();
    const hasValidExplicitChar =
      Boolean(explicitCharId) &&
      (typeof manager.textConnectionById !== "function" ||
        !playthrough?.textProviderId ||
        Boolean(manager.textConnectionById(explicitCharId!)));
    const providerId = hasValidExplicitChar
      ? (explicitCharId ?? undefined)
      : typeof manager.resolvePlaythroughTaskProviderId === "function"
        ? manager.resolvePlaythroughTaskProviderId(
            "character",
            playthrough?.textProviderId,
          )
        : (explicitCharId ?? undefined);
    const promptConfig = resolvePlaythroughPromptConfig(
      settingsDir,
      playthrough?.presetId,
    ).promptConfig;
    return {
      provider: manager.getProvider(providerId),
      maxTokens: manager.getMaxTokens(providerId),
      promptConfig,
    };
  }

  function resolvePlaythroughChapterTask(
    playthroughTextProviderId?: string | null,
    explicitOverrideId?: string | null,
  ) {
    const providerId =
      typeof manager.resolvePlaythroughTaskProviderId === "function"
        ? manager.resolvePlaythroughTaskProviderId(
            "chapter",
            playthroughTextProviderId,
            explicitOverrideId,
          )
        : (explicitOverrideId ?? manager.chapterTextProviderId() ?? undefined);
    return {
      providerId,
      provider: manager.getProvider(providerId),
      contextWindow: manager.getContextWindow(providerId),
      maxTokens: manager.getMaxTokens(providerId),
    };
  }

  function meterPlaythroughPrompt(
    playthrough: Playthrough,
    choicesEnabled: boolean,
  ) {
    const metering = resolveStoryMeteringConfig(
      manager,
      playthrough.textProviderId,
    );
    const promptConfig = resolvePlaythroughPromptConfig(
      settingsDir,
      playthrough.presetId,
    ).promptConfig;

    // Skip live `/embeddings` network calls on read-only metering paths so
    // refreshing the meter stays instant and never stalls on chat-only providers
    // that lack an `/embeddings` endpoint (BUG-003). Keyword retrieval still runs.
    const { promptUsage, budgetMeta } = assembleTurnPrompt(
      parseUserInput(""),
      playthrough,
      choicesEnabled,
      [],
      {
        contextWindow: metering.contextWindow,
        reserveOutputTokens: metering.reserveOutputTokens,
        calibration: resolveEffectiveCalibration(
          playthrough,
          metering.calibrationKey,
        ),
      },
      promptConfig,
      {
        ...(lorebooksDir
          ? { getLorebook: (id: string) => getLorebook(id, lorebooksDir) }
          : {}),
        getScenario: getScenarioLookup,
        ...(metering.jsonMode !== undefined
          ? { jsonMode: metering.jsonMode }
          : {}),
        globalRegexScripts: loadAppSettings(settingsDir).globalRegexScripts,
        activeEmbeddingModel: manager.activeEmbeddingModel?.() ?? null,
        lorebookRng: () => 0.5,
      },
    );
    return buildTokenUsage(
      promptUsage,
      metering.contextWindow,
      playthrough,
      undefined,
      budgetMeta,
    );
  }

  app.get("/api/playthroughs/generate/progress", async (request, reply) => {
    const query = z
      .object({ sessionId: z.string() })
      .parse(request.query ?? {});
    return readGenerationProgress(query.sessionId);
  });

  app.get("/api/playthroughs", async (request) => {
    const query = z
      .object({
        includeBranches: z.string().optional(),
        lineageFilter: z.enum(["parents", "grouped", "children"]).optional(),
        page: z.string().optional(),
        pageSize: z.string().optional(),
        search: z.string().optional(),
        tags: z.string().optional(),
        sortBy: z.enum(["updatedAt", "name", "turn"]).optional(),
        sortDir: z.enum(["asc", "desc"]).optional(),
      })
      .parse(request.query ?? {});

    const includeTimelineBranches = query.includeBranches === "true";

    const parsePaginationCoord = (raw: string): number => {
      const parsed = Number(raw);
      return Number.isFinite(parsed) ? Math.max(1, Math.floor(parsed)) : 1;
    };
    const page =
      query.page !== undefined && query.page !== ""
        ? parsePaginationCoord(query.page)
        : undefined;
    const pageSize =
      query.pageSize === "all"
        ? "all"
        : query.pageSize !== undefined && query.pageSize !== ""
          ? parsePaginationCoord(query.pageSize)
          : undefined;
    const tags = query.tags
      ? query.tags
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean)
      : undefined;

    // Summaries, not whole documents: the list only renders cards, and a document carries
    // messages, snapshots and catalogs the cards never read (measured at ~750 KB for five
    // playthroughs). Full documents stay behind listPlaythroughRecords for the sweep and the
    // timeline listing, which really do walk the state.
    // The cover resolver is injected (see `PlaythroughSummaryOptions`): it needs the image
    // store, which imports the store back, so the wiring lives here rather than in the store.
    const libraryPortraitCache = new Map<
      string,
      { id: string; avatarUpdatedAt?: number } | null
    >();
    const scenarioCoverCache = resolveAllScenarioCovers(scenariosDir);
    return listPlaythroughSummaries(dataDir, {
      includeTimelineBranches,
      lineageFilter: query.lineageFilter,
      page,
      pageSize,
      search: query.search,
      tags,
      sortBy: query.sortBy,
      sortDir: query.sortDir,
      resolveCover: (p) =>
        resolvePlaythroughCover(p, {
          imagesDir,
          dataDir,
          charactersDir,
          scenariosDir,
          libraryPortraitCache,
          scenarioCoverCache,
        }),
    });
  });

  app.post("/api/playthroughs", async (request, reply) => {
    const body = parseRouteBody(
      CreatePlaythroughBody,
      request.body ?? {},
      reply,
      "playthrough creation payload",
    );
    if (!body) return;
    const pins = validatePlaythroughPins({
      textProviderId: body.textProviderId,
      presetId: body.presetId,
    });
    if (!pins.ok) {
      return reply.code(400).send({ error: pins.error });
    }
    try {
      const createOpts = {
        personasDir,
        charactersDir,
        scenariosDir,
        ...(body.scenarioId !== undefined ? { scenarioId: body.scenarioId } : {}),
        ...(body.tags !== undefined ? { tags: body.tags } : {}),
        ...(body.cardGreeting ? { cardGreeting: body.cardGreeting } : {}),
        ...(pins.textProviderId
          ? { textProviderId: pins.textProviderId }
          : {}),
        ...(pins.presetId ? { presetId: pins.presetId } : {}),
      };
      const playthrough = body.blank
        ? createBlankPlaythroughRecord(
            dataDir,
            body.name,
            body.personaId,
            body.castIds ?? [],
            body.lorebookIds,
            body.setting,
            createOpts,
          )
        : createPlaythroughRecord(
            dataDir,
            body.name,
            body.personaId,
            body.castIds,
            body.lorebookIds,
            body.setting,
            createOpts,
          );
      return reply.code(201).send(playthrough);
    } catch (e) {
      if (e instanceof CardGreetingValidationError) {
        return reply.code(400).send({ error: e.message });
      }
      throw e;
    }
  });

  app.delete("/api/playthroughs/:id", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const query = z
      .object({ deleteBranches: z.string().optional() })
      .parse(request.query ?? {});
    const deleted = await deletePlaythroughRecordAsync(dataDir, params.id, {
      deleteBranches: query.deleteBranches === "true",
    });
    if (!deleted)
      return reply.code(404).send({ error: "Playthrough not found" });
    // The record is gone, so any image only it referenced is now unreferenced.
    // The sweep scans EVERY playthrough with its timeline branches included, so
    // a content-addressed file still referenced by another playthrough or a
    // surviving branch stays on disk. Best-effort: a failed sweep leaves files
    // for the manual endpoint to clean and must never fail a successful delete.
    try {
      sweepOrphansInDataDir(dataDir, imagesDir);
    } catch (error) {
      console.warn(
        `[images] orphan sweep after deleting playthrough ${params.id} failed:`,
        error,
      );
    }
    return { ok: true };
  });

  app.put("/api/playthroughs/:id", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const body = parseRouteBody(
      RenameBody,
      request.body ?? {},
      reply,
      "rename payload",
    );
    if (!body) return;
    const updated = await withPlaythroughLock(dataDir, params.id, () =>
      renamePlaythroughRecord(dataDir, params.id, body.name),
    );
    if (!updated)
      return reply.code(404).send({ error: "Playthrough not found" });
    return updated;
  });

  app.put("/api/playthroughs/:id/tags", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const body = parseRouteBody(
      TagsBody,
      request.body ?? {},
      reply,
      "tags payload",
    );
    if (!body) return;
    const updated = await withPlaythroughLock(dataDir, params.id, () =>
      setPlaythroughTagsRecord(dataDir, params.id, body.tags),
    );
    if (!updated)
      return reply.code(404).send({ error: "Playthrough not found" });
    return updated;
  });

  app.post("/api/playthroughs/:id/suggest-tags", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const body = parseRouteBody(
      SuggestPlaythroughTagsBody,
      request.body ?? {},
      reply,
      "suggest-tags payload",
    );
    if (!body) return;
    const playthrough = getPlaythroughRecord(dataDir, params.id);
    if (!playthrough) {
      return reply.code(404).send({ error: "Playthrough not found" });
    }

    const sections: string[] = [];

    if (body.includeWorldState) {
      const resolvedScenario = resolvePlaythroughScenarioText(
        playthrough,
        scenariosDir,
      );
      if (resolvedScenario) {
        sections.push(`[Scenario / Premise]\n${resolvedScenario}`);
      }
      if (playthrough.worldState.length > 0) {
        const wsLines = playthrough.worldState.map(
          (w) => `- ${w.name}: ${w.description}`,
        );
        sections.push(`[World State]\n${wsLines.join("\n")}`);
      }
    }

    if (body.includeCastAndPersona) {
      const p = playthrough.playerCharacter;
      if (p) {
        const playerParts = [
          `Name: ${p.name}`,
          p.description ? `Description: ${p.description}` : "",
          p.appearance ? `Appearance: ${p.appearance}` : "",
          p.conditions.length > 0
            ? `Conditions: ${p.conditions.join(", ")}`
            : "",
          p.flags.length > 0 ? `Flags: ${p.flags.join(", ")}` : "",
        ].filter(Boolean);
        sections.push(`[Player Persona]\n${playerParts.join("\n")}`);
      }

      if (playthrough.characters.length > 0) {
        const templateMap = new Map(
          playthrough.characterTemplates.map((t) => [t.id, t]),
        );
        const charBlocks = playthrough.characters.map((c) => {
          const tpl = c.templateId ? templateMap.get(c.templateId) : undefined;
          const details = [
            `- ${c.name} (Role: ${c.storyRole || "Character"}${
              playthrough.activeCharacters.includes(c.id) ? ", Present" : ""
            })`,
            c.towardPlayer ? `  Toward Player: ${c.towardPlayer}` : "",
            c.mood ? `  Mood: ${c.mood}` : "",
            tpl?.tags && tpl.tags.length > 0
              ? `  Character Card Tags: ${tpl.tags.join(", ")}`
              : "",
            c.description
              ? `  Description: ${c.description}`
              : tpl?.summary
                ? `  Summary: ${tpl.summary}`
                : "",
            c.memorySummary ? `  Story Memory: ${c.memorySummary}` : "",
          ].filter(Boolean);
          return details.join("\n");
        });
        sections.push(`[Cast & Characters]\n${charBlocks.join("\n")}`);
      }
    }

    if (body.includeChaptersAndTimeline) {
      if (playthrough.storyMetaSummaries.length > 0) {
        const metaLines = playthrough.storyMetaSummaries.map(
          (m) =>
            `Turns ${m.turnRange.start}-${m.turnRange.end}: ${m.summary}`,
        );
        sections.push(`[Story Meta-Summaries]\n${metaLines.join("\n\n")}`);
      }

      if (playthrough.chapters.length > 0) {
        const chapterLines = playthrough.chapters.map(
          (ch, idx) =>
            `Chapter ${idx + 1}: ${ch.name} (Turns ${ch.turnRange.start}-${ch.turnRange.end})\n${
              ch.fullSummary || ch.shortDescription
            }`,
        );
        sections.push(`[Archived Chapters]\n${chapterLines.join("\n\n")}`);
      }

      const allEvents = getAllMemoryEvents(playthrough);
      if (allEvents.length > 0) {
        const events = allEvents
          .slice(-40)
          .map((ev) => `- [Turn ${ev.turn} | ${ev.type}] ${ev.summary}`);
        sections.push(`[Event Timeline]\n${events.join("\n")}`);
      }
    }

    if (body.includeCurrentChapterMessages) {
      const visibleMessages = playthrough.messages.filter(
        (m) => !m.hidden && !m.chapterId && m.content.trim().length > 0,
      );
      if (visibleMessages.length > 0) {
        const formatted = visibleMessages.map(
          (m) =>
            `${m.role === "user" ? "Player" : "Narrator"}: ${m.content.trim()}`,
        );
        const fullTranscript = formatted.join("\n\n");
        const MAX_CHAT_CHARS = 24000;
        const OMISSION_BANNER = "... [earlier chapter messages omitted] ...";
        let transcriptText = fullTranscript;
        if (fullTranscript.length > MAX_CHAT_CHARS) {
          if (formatted.length > 4) {
            const head = formatted.slice(0, 2).join("\n\n");
            const budgetForTail = Math.max(4000, MAX_CHAT_CHARS - head.length);
            const tailMessages: string[] = [];
            let used = 0;
            for (let i = formatted.length - 1; i >= 2; i--) {
              const msg = formatted[i];
              if (used + msg.length > budgetForTail && tailMessages.length > 0) {
                break;
              }
              tailMessages.unshift(msg);
              used += msg.length + 2;
            }
            const omitted = formatted.length - 2 - tailMessages.length;
            transcriptText =
              omitted > 0
                ? `${head}\n\n${OMISSION_BANNER}\n\n${tailMessages.join("\n\n")}`
                : `${head}\n\n${tailMessages.join("\n\n")}`;
          } else {
            const tailBudget = MAX_CHAT_CHARS - OMISSION_BANNER.length - 2;
            transcriptText = `${OMISSION_BANNER}\n\n${fullTranscript.slice(-tailBudget)}`;
          }
        }
        sections.push(
          `[Current Chapter Chat History]\n${transcriptText}`,
        );
      }
    }

    const storyContext =
      sections.length > 0
        ? sections.join("\n\n")
        : `Playthrough Name: ${playthrough.name} (Turn ${playthrough.turn})`;

    const controller = abortOnClientDisconnect(reply);
    const provider = body.providerId
      ? manager.getProvider(
          typeof manager.resolvePlaythroughTaskProviderId === "function"
            ? (manager.resolvePlaythroughTaskProviderId(
                "tag",
                playthrough.textProviderId,
                body.providerId,
              ) ?? body.providerId)
            : body.providerId,
        )
      : playthrough.textProviderId &&
          typeof manager.resolvePlaythroughTaskProviderId === "function"
        ? manager.getProvider(
            manager.resolvePlaythroughTaskProviderId(
              "tag",
              playthrough.textProviderId,
            ),
          )
        : manager.getTagProvider();

    if (!provider.suggestPlaythroughTags) {
      return reply
        .code(501)
        .send({ error: "Provider does not support playthrough tag suggestion" });
    }

    try {
      const tags = await provider.suggestPlaythroughTags(
        {
          name: playthrough.name,
          storyContext,
          currentTags: body.currentTags ?? playthrough.tags ?? [],
          libraryTags: body.libraryTags ?? [],
          guidance: body.guidance,
        },
        controller.signal,
      );
      return { tags };
    } catch (e) {
      return sendAiRouteError(reply, controller, "Tag suggestion", e);
    }
  });

  // The manual cover: a pointer at an image that already lives in the content-addressed
  // store. Validated HERE rather than in the store — the check needs the image module, which
  // imports the store back (cycle), and `imageFilePath` also guarantees the name is hash-shaped
  // before anything touches the disk.
  app.post("/api/playthroughs/:id/cover", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const body = parseRouteBody(
      CoverBody,
      request.body ?? {},
      reply,
      "cover payload",
    );
    if (!body) return;
    if (!isSafePlaythroughId(dataDir, params.id)) {
      return reply.code(404).send({ error: "Playthrough not found" });
    }
    if (!imageFilePath(body.file, imagesDir, dataDir, params.id)) {
      return reply.code(400).send({ error: "Unknown image file" });
    }
    const outcome = await withPlaythroughLock(dataDir, params.id, () => {
      if (!getPlaythroughRecord(dataDir, params.id)) {
        return { status: 404 as const };
      }
      pinPendingImage(body.file);
      try {
        if (
          !ensureImageInPlaythroughStore(
            body.file,
            imagesDir,
            dataDir,
            params.id,
          )
        ) {
          return { status: 400 as const };
        }
        const updated = setPlaythroughCoverRecord(dataDir, params.id, {
          file: body.file,
        });
        if (!updated) return { status: 404 as const };
        return { status: 200 as const, updated };
      } finally {
        unpinPendingImage(body.file);
      }
    });
    if (outcome.status === 404)
      return reply.code(404).send({ error: "Playthrough not found" });
    if (outcome.status === 400)
      return reply.code(400).send({ error: "Unknown image file" });
    // The whole document, like the rename route: the client already treats that response as
    // the authoritative record.
    return outcome.updated;
  });

  // Clearing hands the card back to the automatic chain (latest image → present cast →
  // placeholder). Idempotent: clearing a cover that is already absent still returns the record.
  app.delete("/api/playthroughs/:id/cover", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const updated = await withPlaythroughLock(dataDir, params.id, () =>
      setPlaythroughCoverRecord(dataDir, params.id, null),
    );
    if (!updated)
      return reply.code(404).send({ error: "Playthrough not found" });
    return updated;
  });

  // Per-playthrough input draft. The client sends this debounced while typing;
  // the server stamps the timestamp so a newer-wins compare vs the client's
  // localStorage copy can pick the freshest text on open. Empty content clears.
  app.put("/api/playthroughs/:id/draft", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const body = parseRouteBody(
      DraftBody,
      request.body ?? {},
      reply,
      "draft payload",
    );
    if (!body) return;
    const draftUpdatedAt = await writePlaythroughDraftAsync(
      dataDir,
      params.id,
      body.content,
    );
    if (!draftUpdatedAt)
      return reply.code(404).send({ error: "Playthrough not found" });
    return { ok: true, draftUpdatedAt };
  });

  app.post("/api/playthroughs/:id/duplicate", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const clone = await withPlaythroughLock(dataDir, params.id, () =>
      duplicatePlaythroughRecord(dataDir, params.id),
    );
    if (!clone) return reply.code(404).send({ error: "Playthrough not found" });
    return reply.code(201).send(clone);
  });

  app.post("/api/playthroughs/:id/branch", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const body = parseRouteBody(
      z.object({
        messageId: z.string().min(1),
        name: z.string().optional(),
      }),
      request.body ?? {},
      reply,
      "branch payload",
    );
    if (!body) return;
    const branched = await withPlaythroughLock(dataDir, params.id, () =>
      branchPlaythroughRecord(dataDir, params.id, body.messageId, body.name),
    );
    if (!branched)
      return reply
        .code(404)
        .send({ error: "Playthrough or message not found" });
    return reply.code(201).send(branched);
  });

  app.get("/api/playthroughs/:id/timelines", async (request) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const timelines = listPlaythroughTimelines(dataDir, params.id);
    return { timelines };
  });

  app.post("/api/playthroughs/generate", async (request, reply) => {
    const body = parseRouteBody(
      GenerateBody,
      request.body ?? {},
      reply,
      "playthrough generation",
    );
    if (!body) return;
    const resolvedPrompt = resolveEffectivePromptConfig(
      settingsDir,
      body.presetId,
    );
    if (body.presetId && !resolvedPrompt)
      return reply.code(404).send({ error: "Preset not found" });
    const promptConfig = resolvedPrompt?.promptConfig;
    const allowAdditionalCharacters = body.allowAdditionalCharacters ?? true;
    const openingChoices = body.generateOpeningChoices ?? false;
    const selectedPersona = body.personaId
      ? (getPersona(body.personaId, personasDir) ??
        loadDefaultPersona(personasDir))
      : loadDefaultPersona(personasDir);
    const castTemplates =
      body.castIds && body.castIds.length
        ? (resolveCast(body.castIds, charactersDir) ?? [])
        : [];
    const scenarioCard = body.scenarioId?.trim()
      ? getScenario(body.scenarioId.trim(), scenariosDir)
      : null;
    const composedScenario = composeScenarioContext(
      {
        scenarioDescription: body.setting,
        playerCharacter: { name: selectedPersona.name },
      },
      scenarioCard,
      castTemplates.map((t) => t.name),
    );
    const preferences: ScenarioPreferences = {
      name: body.name,
      setting: composedScenario || body.setting,
      allowAdditionalCharacters,
      generateOpeningChoices: openingChoices,
      playerName: selectedPersona.name,
    };
    if (castTemplates.length) {
      preferences.cast = castTemplates.map((t) => ({
        name: t.name,
        summary: t.summary,
      }));
    }

    const controller = abortOnClientDisconnect(reply);

    // ONE resolution for the whole request. The seed, the opening turn and the token budget
    // must all come from the same connection: resolving per call site is how a chosen provider
    // ends up writing only part of the story, with the budget computed for a different model.
    const providerId =
      body.providerId ?? manager.generationTextProviderId() ?? undefined;
    const provider = manager.getProvider(providerId);
    const contextWindow = manager.getContextWindow(providerId);

    try {
      if (body.sessionId)
        publishGenerationProgress(
          body.sessionId,
          "Generating scenario seed...",
        );
      const seed = await provider.generateScenarioSeed(
        preferences,
        body.lorebookIds,
        controller.signal,
        promptConfig?.characterFormat,
        lorebooksDir ? (id) => getLorebook(id, lorebooksDir) : undefined,
      );
      if (controller.signal.aborted) return;

      const openingMode = body.openingMode ?? "fleshedOut";

      if (openingMode === "quick") {
        // Single first message = seed.openingText (createPlaythroughFromSeedRecord seeds it by default).
        const playthrough = createPlaythroughFromSeedRecord(
          dataDir,
          body.name,
          seed,
          body.personaId,
          body.castIds,
          body.lorebookIds,
          body.setting,
          /* includeOpening */ true,
          allowAdditionalCharacters,
          {
            personasDir,
            charactersDir,
            scenariosDir,
            ...(body.scenarioId !== undefined
              ? { scenarioId: body.scenarioId }
              : {}),
            ...(body.tags !== undefined ? { tags: body.tags } : {}),
            ...(body.presetId !== undefined ? { presetId: body.presetId } : {}),
          },
        );
        updatePlaythroughRecord(dataDir, playthrough);
        return reply.code(201).send({
          state: playthrough,
          choices: openingChoices ? seed.choices : undefined,
          tokenUsage: null,
          rawInput: null,
          rawOutput: null,
          finishReason: null,
        });
      }

      // fleshedOut: create WITHOUT seeding the opening text, then run a setting-aware opening turn.
      let fleshed = createPlaythroughFromSeedRecord(
        dataDir,
        body.name,
        seed,
        body.personaId,
        body.castIds,
        body.lorebookIds,
        body.setting,
        /* includeOpening */ false,
        allowAdditionalCharacters,
        {
          personasDir,
          charactersDir,
          scenariosDir,
          ...(body.scenarioId !== undefined
            ? { scenarioId: body.scenarioId }
            : {}),
          ...(body.tags !== undefined ? { tags: body.tags } : {}),
          ...(body.presetId !== undefined ? { presetId: body.presetId } : {}),
        },
      );

      if (openingMode === "fleshedOut") {
        const characterProvider = manager.getProvider(
          manager.characterTextProviderId() ?? undefined,
        );
        const charactersToFleshOut = fleshed.characters.filter(
          (c) => fleshed.activeCharacters.includes(c.id) && !c.templateId,
        );

        for (const char of charactersToFleshOut) {
          if (body.sessionId)
            publishGenerationProgress(
              body.sessionId,
              `Fleshing out ${char.name}...`,
            );
          try {
            const context = buildFleshOutStoryContext(
              fleshed,
              char,
              contextWindow,
              {
                ...(getLorebookLookup ? { getLorebook: getLorebookLookup } : {}),
                getScenario: getScenarioLookup,
              },
            );
            let content = await characterProvider.generateCharacterSheet(
              {
                name: char.name,
                description: char.description ?? "",
                storyRole: char.storyRole,
              },
              context,
              controller.signal,
              promptConfig?.characterFormat,
            );
            if (
              !content ||
              !content.trim() ||
              normalizedContentSectionNames(content).length === 0
            ) {
              throw new Error(
                "The AI provider returned an empty or invalid character sheet",
              );
            }
            content = ensureAllSections(content, promptConfig?.characterFormat);
            const memorySummary = seedMemorySummary(char.name, content);

            // applyStatePatch is pure, so we reassign full state (keeps next.characterTemplates!)
            fleshed = applyStatePatch(
              fleshed,
              {
                characterFleshOut: {
                  characterId: char.id,
                  content,
                  memorySummary,
                },
              },
              promptConfig?.characterFormat,
            ).state;
            const startingChar = fleshed.characters.find(
              (c) => c.id === char.id,
            );
            if (startingChar) {
              delete startingChar.fleshedOutAtTurn;
              delete startingChar.preFleshOutState;
            }
          } catch (error) {
            console.warn(
              `Failed to flesh out starting cast member ${char.name}`,
            );
          }
        }
      }
      if (body.sessionId)
        publishGenerationProgress(body.sessionId, "Writing opening scene...");
      const openingMetering = resolveStoryMeteringConfig(
        manager,
        providerId ?? null,
      );
      const result = await executeTurn(
        fleshed,
        buildOpeningPrompt(
          resolvePlaythroughScenarioText(fleshed, scenariosDir) || body.setting,
          seed,
          allowAdditionalCharacters,
        ),
        provider,
        openingChoices,
        contextWindow,
        {
          signal: controller.signal,
          hideUserMessage: true,
          allowAdditionalCharacters,
          characterProvider: manager.getProvider(
            manager.characterTextProviderId() ?? undefined,
          ),
          globalRegexScripts: loadAppSettings(settingsDir).globalRegexScripts,
          embeddingProvider: manager.getEmbeddingProvider?.() ?? null,
          ...(getLorebookLookup ? { getLorebook: getLorebookLookup } : {}),
          getScenario: getScenarioLookup,
          reserveOutputTokens: openingMetering.reserveOutputTokens,
          ...(openingMetering.jsonMode !== undefined
            ? { jsonMode: openingMetering.jsonMode }
            : {}),
          ...(openingMetering.calibrationKey
            ? { calibrationKey: openingMetering.calibrationKey }
            : {}),
        },
        promptConfig ?? loadPromptConfig(settingsDir).promptConfig,
      );

      if (controller.signal.aborted) return;

      updatePlaythroughRecord(dataDir, result.state);
      return reply.code(201).send({
        state: result.state,
        choices: result.choices,
        tokenUsage: result.tokenUsage,
        rawInput: result.rawInput,
        rawOutput: result.rawOutput,
        finishReason: result.finishReason,
      });
    } catch (error) {
      if (controller.signal.aborted) return;
      const message =
        error instanceof Error ? error.message : "Scenario generation failed";
      return reply.code(422).send({ error: message });
    } finally {
      if (body.sessionId) clearGenerationProgress(body.sessionId);
    }
  });

  app.get("/api/playthroughs/:id", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const playthrough = getPlaythroughRecord(dataDir, params.id);
    if (!playthrough)
      return reply.code(404).send({ error: "Playthrough not found" });
    return playthrough;
  });

  app.get("/api/playthroughs/:id/context-usage", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const query = z
      .object({ choices: z.enum(["true", "false"]).optional() })
      .parse(request.query ?? {});
    const playthrough = getPlaythroughRecord(dataDir, params.id);

    if (!playthrough)
      return reply.code(404).send({ error: "Playthrough not found" });

    return meterPlaythroughPrompt(playthrough, query.choices !== "false");
  });

  const UpdatePlaythroughContextBody = z
    .object({
      scenarioId: z.string().nullable().optional(),
      scenarioDescription: z.string().optional(),
      lorebookIds: z.array(z.string()).optional(),
      authorNote: AuthorNoteSchema.nullable().optional(),
      textProviderId: z.string().nullable().optional(),
      presetId: z.string().nullable().optional(),
    })
    .refine(
      (body) =>
        body.scenarioId !== undefined ||
        body.scenarioDescription !== undefined ||
        body.lorebookIds !== undefined ||
        body.authorNote !== undefined ||
        body.textProviderId !== undefined ||
        body.presetId !== undefined,
      { message: "At least one context field must be provided" },
    );

  const handleUpdatePlaythroughContext = async (
    request: { params: unknown; body: unknown },
    reply: import("fastify").FastifyReply,
  ) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const body = parseRouteBody(
      UpdatePlaythroughContextBody,
      request.body ?? {},
      reply,
      "playthrough context payload",
    );
    if (!body) return;

    const pins = validatePlaythroughPins({
      textProviderId: body.textProviderId,
      presetId: body.presetId,
    });
    if (!pins.ok) {
      return reply.code(400).send({ error: pins.error });
    }
    const patch = {
      ...body,
      ...(body.textProviderId !== undefined
        ? { textProviderId: pins.textProviderId }
        : {}),
      ...(body.presetId !== undefined ? { presetId: pins.presetId } : {}),
    };

    const result = await withPlaythroughLock(dataDir, params.id, () =>
      updatePlaythroughContextAction(
        dataDir,
        params.id,
        patch,
        getLorebookLookup ? { getLorebook: getLorebookLookup } : undefined,
      ),
    );
    if (!result.ok) {
      return reply.code(result.status).send({ error: result.error });
    }
    return result.state;
  };

  app.put("/api/playthroughs/:id/context", handleUpdatePlaythroughContext);
  app.patch("/api/playthroughs/:id/context", handleUpdatePlaythroughContext);

  app.post(
    "/api/playthroughs/:id/world-state-action",
    async (request, reply) => {
      const params = z.object({ id: z.string() }).parse(request.params);
      const body = parseRouteBody(
        WorldStateActionBody,
        request.body ?? {},
        reply,
        "world-state action payload",
      );
      if (!body) return;
      const result = await withPlaythroughLock(dataDir, params.id, () =>
        worldStateAction(
          dataDir,
          params.id,
          body.worldStateId,
          body.action,
          body.name,
          body.description,
        ),
      );
      if (!result.ok)
        return reply.code(result.status).send({ error: result.error });
      return result.state;
    },
  );

  app.put("/api/playthroughs/:id/player", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const body = parseRouteBody(
      EditPlayerBody,
      request.body ?? {},
      reply,
      "player update payload",
    );
    if (!body) return;

    const updated = await mutatePlaythroughAsync(
      dataDir,
      params.id,
      (playthrough) => {
        if (!playthrough) return { result: null };

        if (body.name !== undefined) playthrough.playerCharacter.name = body.name;
        if (body.description !== undefined)
          playthrough.playerCharacter.description = body.description;
        if (body.bodyType !== undefined)
          playthrough.playerCharacter.bodyType = body.bodyType;
        if (body.appearance !== undefined)
          playthrough.playerCharacter.appearance = body.appearance;
        if (body.conditions !== undefined)
          playthrough.playerCharacter.conditions = body.conditions;
        if (body.flags !== undefined)
          playthrough.playerCharacter.flags = body.flags;
        if (body.clothing !== undefined)
          playthrough.playerCharacter.clothing = body.clothing;

        commitHeadSwipeState(playthrough);
        playthrough.updatedAt = new Date().toISOString();
        return { state: playthrough, result: playthrough };
      },
    );
    if (!updated)
      return reply.code(404).send({ error: "Playthrough not found" });
    return updated;
  });

  app.post(
    "/api/playthroughs/:id/inventory-action",
    async (request, reply) => {
      const params = z.object({ id: z.string() }).parse(request.params);
      const body = parseRouteBody(
        InventoryActionSchema,
        request.body ?? {},
        reply,
        "inventory action payload",
      );
      if (!body) return;

      const result = await inventoryAction(dataDir, params.id, body);
      if (!result.ok) {
        return reply.code(result.status).send({ error: result.error });
      }
      return result.state;
    },
  );

  app.post(
    "/api/playthroughs/:id/characters/:characterId/flesh-out",
    async (request, reply) => {
      const { id, characterId } = z
        .object({ id: z.string(), characterId: z.string() })
        .parse(request.params);
      const body = parseRouteBody(
        z.object({
          content: z.string().optional(),
          scope: CharacterContextScopeSchema.optional(),
          recentCount: z.number().int().min(1).max(50).optional(),
        }),
        request.body ?? {},
        reply,
        "flesh-out payload",
      );
      if (!body) return;

      const { provider, maxTokens, promptConfig } =
        resolvePlaythroughCharacterTask(id);

      const controller = abortOnClientDisconnect(reply);
      const result = await fleshOutCharacterAction(
        dataDir,
        id,
        characterId,
        provider,
        body.content,
        maxTokens,
        controller.signal,
        promptConfig,
        {
          scope: body.scope,
          recentCount: body.recentCount,
          ...(getLorebookLookup ? { getLorebook: getLorebookLookup } : {}),
          getScenario: getScenarioLookup,
        },
      );
      if (controller.signal.aborted) return;
      if (!result.ok)
        return reply.code(result.status).send({ error: result.error });
      return result.state;
    },
  );

  app.post(
    "/api/playthroughs/:id/characters/:characterId/flesh-out/draft",
    async (request, reply) => {
      const { id, characterId } = z
        .object({ id: z.string(), characterId: z.string() })
        .parse(request.params);
      const body = parseRouteBody(
        z.object({
          scope: CharacterContextScopeSchema.optional(),
          recentCount: z.number().int().min(1).max(50).optional(),
        }),
        request.body ?? {},
        reply,
        "flesh-out draft payload",
      );
      if (!body) return;

      const { provider, maxTokens, promptConfig } =
        resolvePlaythroughCharacterTask(id);

      const controller = abortOnClientDisconnect(reply);
      const result = await fleshOutCharacterDraftAction(
        dataDir,
        id,
        characterId,
        provider,
        maxTokens,
        controller.signal,
        promptConfig,
        {
          scope: body.scope,
          recentCount: body.recentCount,
          ...(getLorebookLookup ? { getLorebook: getLorebookLookup } : {}),
          getScenario: getScenarioLookup,
        },
      );
      if (controller.signal.aborted) return;
      if (!result.ok)
        return reply.code(result.status).send({ error: result.error });
      return {
        character: result.character,
        content: result.content,
        storyContext: result.storyContext,
      };
    },
  );

  app.post(
    "/api/playthroughs/:id/characters/:characterId/revert-to-simple",
    async (request, reply) => {
      const { id, characterId } = z
        .object({ id: z.string(), characterId: z.string() })
        .parse(request.params);
      const result = await withPlaythroughLock(dataDir, id, () =>
        revertToSimpleCharacterAction(dataDir, id, characterId, imagesDir),
      );
      if (!result.ok)
        return reply.code(result.status).send({ error: result.error });
      return result.state;
    },
  );

  app.post(
    "/api/playthroughs/:id/characters/generate",
    async (request, reply) => {
      const { id } = z.object({ id: z.string() }).parse(request.params);
      const body = parseRouteBody(
        z.object({
          prompt: z.string().optional(),
          tier: z.enum(["simple", "detailed"]).default("simple"),
          inScene: z.boolean().default(true),
          scope: CharacterContextScopeSchema.optional(),
          recentCount: z.number().int().min(1).max(50).optional(),
        }),
        request.body ?? {},
        reply,
        "character generation payload",
      );
      if (!body) return;

      const { provider, maxTokens, promptConfig } =
        resolvePlaythroughCharacterTask(id);

      const controller = abortOnClientDisconnect(reply);
      const result = await generateNewCharacterAction(
        dataDir,
        id,
        provider,
        {
          prompt: body.prompt,
          tier: body.tier,
          inScene: body.inScene,
          contextOptions: {
            scope: body.scope,
            recentCount: body.recentCount,
            maxTokens,
            ...(getLorebookLookup ? { getLorebook: getLorebookLookup } : {}),
            getScenario: getScenarioLookup,
          },
        },
        controller.signal,
        promptConfig,
      );

      if (controller.signal.aborted) return;
      if (!result.ok)
        return reply.code(result.status).send({ error: result.error });
      return { state: result.state, character: result.character };
    },
  );

  app.post("/api/playthroughs/:id/close-chapter", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const body = parseRouteBody(
      CloseChapterBody,
      request.body ?? {},
      reply,
      "close-chapter request",
    );
    if (!body) return;
    // `custom` means the player's own message IS the opening: silently downgrading it to
    // `continuation` would throw away the only thing that mode promises.
    if (body.openingMode === "custom" && !body.openingMessage?.trim()) {
      return reply
        .code(400)
        .send({
          error: "The Custom mode needs a message to open the chapter with",
        });
    }

    const playthrough = await getPlaythroughRecordAsync(dataDir, params.id);
    if (!playthrough)
      return reply.code(404).send({ error: "Playthrough not found" });

    // The transcript is the messages of the chapter being closed, and nothing else. The player's
    // opening message for the NEXT chapter is deliberately absent: the summary describes the past,
    // and the transition is what the new chapter opens from.
    const chapterMsgs = collectCloseableChapterMessages(playthrough);
    if (chapterMsgs.length < MIN_CHAPTER_MESSAGES) {
      return reply.code(400).send({
        error: `Need at least ${MIN_CHAPTER_MESSAGES} messages before closing a chapter. Play a bit longer!`,
      });
    }
    const expectedMessages = chapterMsgs.map((m) => ({
      id: m.id,
      content: m.content,
      editedAt: m.editedAt,
    }));
    const transcript = chapterMsgs
      .map((m) => m.role.toUpperCase() + ": " + m.content)
      .join("\n");

    // ONE resolution for the summary + opening turn; post-close metering ALWAYS
    // resolves against the story-turn provider on `result.state` via
    // `meterPlaythroughPrompt` so a dedicated chapter summarizer never skews
    // `ContextMeter` or poisons story-turn `tokenCalibration`.
    const {
      providerId: chapterProviderId,
      provider,
      contextWindow,
      maxTokens,
    } = resolvePlaythroughChapterTask(
      playthrough.textProviderId,
      body.providerId,
    );
    const chapterConfig =
      typeof manager.resolvePlaythroughTaskProviderConfig === "function"
        ? manager.resolvePlaythroughTaskProviderConfig(
            "chapter",
            playthrough.textProviderId,
            body.providerId,
          )
        : null;
    const storyMeteringAtStart = resolveStoryMeteringConfig(
      manager,
      playthrough.textProviderId,
    );
    const storyProviderIdAtStart =
      storyMeteringAtStart.providerId ??
      (typeof manager.resolvePlaythroughTextProviderId === "function"
        ? manager.resolvePlaythroughTextProviderId(playthrough.textProviderId)
        : (playthrough.textProviderId ?? undefined));
    const chapterProviderDiffersFromStory =
      chapterConfig && storyMeteringAtStart.providerId
        ? chapterConfig.providerId !== storyMeteringAtStart.providerId ||
          chapterConfig.model !== storyMeteringAtStart.model
        : chapterProviderId !== storyProviderIdAtStart;
    const chapterCalibrationKey = chapterConfig
      ? formatCalibrationKey(chapterConfig.providerId, chapterConfig.model)
      : undefined;
    const promptConfig = resolvePlaythroughPromptConfig(
      settingsDir,
      playthrough.presetId,
    ).promptConfig;
    const controller = abortOnClientDisconnect(reply);

    let summary: {
      name: string;
      shortDescription: string;
      fullSummary: string;
    };
    let summaryDurationMs: number | undefined;
    try {
      const summaryStartTime = performance.now();
      summary = await provider.summarizeChapter(transcript, controller.signal);
      summaryDurationMs = Math.round(performance.now() - summaryStartTime);
    } catch (error) {
      if (controller.signal.aborted) return;
      const message =
        error instanceof Error ? error.message : "Chapter summarization failed";
      return reply.code(502).send({ error: message });
    }

    if (controller.signal.aborted) return;

    const choicesEnabled = body.choicesEnabled ?? true;
    const result = await closeChapterAction(
      dataDir,
      params.id,
      summary,
      provider,
      choicesEnabled,
      contextWindow,
      controller.signal,
      summaryDurationMs,
      promptConfig,
      {
        openingMode: body.openingMode,
        ...(body.openingMessage?.trim()
          ? { openingMessage: body.openingMessage }
          : {}),
        globalRegexScripts: loadAppSettings(settingsDir).globalRegexScripts,
        embeddingProvider: manager.getEmbeddingProvider?.() ?? null,
        ...(getLorebookLookup ? { getLorebook: getLorebookLookup } : {}),
        getScenario: getScenarioLookup,
        expectedMessages,
        reserveOutputTokens: chapterConfig?.maxTokens ?? maxTokens,
        ...(chapterConfig?.jsonMode !== undefined
          ? { jsonMode: chapterConfig.jsonMode }
          : {}),
        ...(chapterCalibrationKey
          ? { calibrationKey: chapterCalibrationKey }
          : {}),
        ...(chapterProviderDiffersFromStory
          ? { skipCalibrationUpdate: true }
          : {}),
        expectedStoryTextProviderId: playthrough.textProviderId ?? null,
      },
    );

    if (controller.signal.aborted) return;

    if (!result.ok)
      return reply.code(result.status).send({ error: result.error });

    return {
      state: result.state,
      tokenUsage: meterPlaythroughPrompt(result.state, choicesEnabled),
      ...(result.warnings?.length ? { warnings: result.warnings } : {}),
    };
  });

  app.post(
    "/api/playthroughs/:id/chapters/:chapterId/resummarize",
    async (request, reply) => {
      const params = z
        .object({ id: z.string(), chapterId: z.string() })
        .parse(request.params);
      const controller = abortOnClientDisconnect(reply);

      const playthrough = getPlaythroughRecord(dataDir, params.id);
      const { provider: chapterProvider } = resolvePlaythroughChapterTask(
        playthrough?.textProviderId,
      );

      // The chapter preference (falling back to playthrough pin, then active): re-summarizing
      // is the same meta call on the same surface, and it has no dialog to ask in.
      const result = await resummarizeChapterAction(
        dataDir,
        params.id,
        params.chapterId,
        chapterProvider,
        controller.signal,
      );
      if (controller.signal.aborted) return;

      if (!result.ok)
        return reply.code(result.status).send({ error: result.error });
      return result.state;
    },
  );

  app.put(
    "/api/playthroughs/:id/chapters/:chapterId",
    async (request, reply) => {
      const params = z
        .object({ id: z.string(), chapterId: z.string() })
        .parse(request.params);
      const body = parseRouteBody(
        z.object({
          name: z.string().optional(),
          shortDescription: z.string().optional(),
          fullSummary: z.string().optional(),
        }),
        request.body ?? {},
        reply,
        "chapter update payload",
      );
      if (!body) return;

      const result = await withPlaythroughLock(dataDir, params.id, () =>
        updateChapterAction(dataDir, params.id, params.chapterId, body),
      );
      if (!result.ok)
        return reply.code(result.status).send({ error: result.error });
      return result.state;
    },
  );

  app.put("/api/playthroughs/:id/meta-summary", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const body = parseRouteBody(
      z.object({ summary: z.string() }),
      request.body ?? {},
      reply,
      "meta-summary payload",
    );
    if (!body) return;

    const result = await withPlaythroughLock(dataDir, params.id, () =>
      updateMetaSummaryAction(dataDir, params.id, body.summary),
    );
    if (!result.ok)
      return reply.code(result.status).send({ error: result.error });
    return result.state;
  });

  app.post(
    "/api/playthroughs/:id/meta-summary/recompact",
    async (request, reply) => {
      const params = z.object({ id: z.string() }).parse(request.params);
      const controller = abortOnClientDisconnect(reply);

      const playthrough = getPlaythroughRecord(dataDir, params.id);
      const { provider: chapterProvider } = resolvePlaythroughChapterTask(
        playthrough?.textProviderId,
      );

      const result = await recompactMetaSummaryAction(
        dataDir,
        params.id,
        chapterProvider,
        controller.signal,
      );
      if (controller.signal.aborted) return;

      if (!result.ok)
        return reply.code(result.status).send({ error: result.error });
      return result.state;
    },
  );
};
