import type { FastifyInstance, FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { createReadStream, readFileSync } from "node:fs";
import {
  createCharacterTemplateRecord,
  createScenario,
  deleteCharacterTemplateRecord,
  detachCharacterCcv2Source,
  duplicateCharacterTemplateRecord,
  getCharacterAvatarPath,
  getCharacterTemplate,
  getPlaythroughRecord,
  importCharacterCard,
  listCharacterTemplates,
  removeCharacterImportRecord,
  removeCharacterProfileAvatar,
  mutatePlaythroughAsync,
  restoreCharacterOriginalAvatar,
  saveCharacterAvatar,
  saveScenarioCover,
  updateCharacterTemplateRecord,
  withPlaythroughLock,
} from "../store";
import { displayTitle, normalizeCreator } from "../../engine/characterCards";
import { copyCharacterToScenarioRecord } from "../../engine/scenarioCards";
import { commitHeadSwipeState } from "../../engine/engine";
import { parseCard } from "../characterCards/parseCard";
import {
  exportCharacterPackage,
  importCharacterPackage,
  tryExtractBobbinLoomCharacterPackage,
} from "../characterCards/characterPackage";
import { exportCharacterCcv2 } from "../characterCards/ccv2Export";
import {
  CharacterFormatSchema,
  ClothingItemSchema,
  ExportFormatSchema,
} from "../../schemas";
import {
  deleteBrainstormSession,
  readBrainstormSessionWithDraft,
  writeBrainstormDraftAsync,
  writeBrainstormSession,
} from "../brainstormSessions";
import {
  buildBrainstormSession,
  BRAINSTORM_MESSAGE_LIMIT,
} from "../../engine/brainstorm";
import {
  convertCardApply,
  convertCardGenerate,
} from "../characterCards/convertCard";
import { resolveCharacterFormat } from "../../engine/characterFormat";
import { PNG_SIG } from "../characterCards/pngText";
import { decodeBase64UploadToWebp } from "../imagePipeline";
import { saveToLibraryAction } from "../stateActions";
import { addCharacterFromLibraryAction } from "../midStoryActions";
import {
  abortOnClientDisconnect,
  dataDir as defaultDataDir,
  parseRouteBody,
  providerManager as defaultProviderManager,
  resolveBrainstormProviderOverride,
  sendAiRouteError,
  settingsDir as defaultSettingsDir,
} from "./helpers";
import type { ProviderManager } from "../providerManager";

const UpdateCharacterBody = z.object({
  name: z.string().trim().min(1).optional(),
  title: z.string().optional(),
  creator: z.string().optional(),
  cardVersion: z.string().optional(),
  parentId: z.string().nullable().optional(),
  content: z.string().optional(),
  creatorNotes: z.string().optional(),
  scenario: z.string().optional(),
  personality: z.string().optional(),
  mesExample: z.string().optional(),
  firstMes: z.string().optional(),
  alternateGreetings: z.array(z.string()).optional(),
  linkedLorebookIds: z.array(z.string()).optional(),
  tags: z.array(z.string()).optional(),
  startingClothing: z.array(ClothingItemSchema).optional(),
});

const CreateCharacterBody = UpdateCharacterBody.extend({
  name: z.string().trim().min(1),
});

const EditCharacterBody = z.object({
  mood: z.string().optional(),
  towardPlayer: z.string().optional(),
  memorySummary: z.string().optional(),
  conditions: z.array(z.string()).optional(),
  flags: z.array(z.string()).optional(),
  clothing: z.array(ClothingItemSchema).optional(),
  storyRole: z.string().optional(),
  description: z.string().optional(),
  name: z.string().trim().min(1).optional(),
  content: z.string().optional(),
  summary: z.string().optional(),
  startingClothing: z.array(ClothingItemSchema).optional(),
  inScene: z.boolean().optional(),
});

export type CharacterRoutesOptions = {
  dataDir?: string;
  imagesDir?: string;
  charactersDir?: string;
  scenariosDir?: string;
  lorebooksDir?: string;
  settingsDir?: string;
  providerManager?: Pick<ProviderManager, "getProvider" | "getTagProvider"> &
    Partial<
      Pick<
        ProviderManager,
        "taskProviderId" | "hasExplicitTaskProvider" | "resolveTaskProvider"
      >
    >;
};

export const characterRoutes: FastifyPluginAsync<
  CharacterRoutesOptions
> = async (app, options = {}) => {
  const dataDir = options.dataDir ?? defaultDataDir;
  const imagesDir = options.imagesDir;
  const charactersDir = options.charactersDir;
  const scenariosDir = options.scenariosDir;
  const lorebooksDir = options.lorebooksDir;
  const settingsDir = options.settingsDir ?? defaultSettingsDir;
  const providerManager = options.providerManager ?? defaultProviderManager;
  app.get("/api/characters", async () => {
    return listCharacterTemplates(charactersDir);
  });

  app.get("/api/characters/:id", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const template = getCharacterTemplate(params.id, charactersDir);
    if (!template)
      return reply.code(404).send({ error: "Character not found" });
    return template;
  });

  app.post("/api/characters", async (request, reply) => {
    const body = parseRouteBody(
      CreateCharacterBody,
      request.body ?? {},
      reply,
      "character create request",
    );
    if (!body) return;
    const { name, parentId, ...rest } = body;
    const template = createCharacterTemplateRecord(name, charactersDir, {
      ...rest,
      ...(parentId !== undefined ? { parentId: parentId ?? undefined } : {}),
    });
    return reply.code(201).send(template);
  });

  app.post("/api/characters/:id/duplicate", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const duplicated = duplicateCharacterTemplateRecord(
      params.id,
      charactersDir,
    );
    if (!duplicated)
      return reply.code(404).send({ error: "Character not found" });
    return reply.code(201).send(duplicated);
  });

  // Non-destructive copy from Character Library into Scenario Library (ADR-0004).
  app.post("/api/characters/:id/copy-to-scenario", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const template = getCharacterTemplate(params.id, charactersDir);
    if (!template) {
      return reply.code(404).send({ error: "Character not found" });
    }
    const scenarioInput = copyCharacterToScenarioRecord(template);
    let created = createScenario(scenarioInput, scenariosDir);
    const portraitPath = getCharacterAvatarPath(
      params.id,
      "portrait",
      charactersDir,
    );
    if (portraitPath) {
      try {
        const bytes = readFileSync(portraitPath);
        const ext = portraitPath.split(".").pop()?.toLowerCase() ?? "png";
        created =
          (await saveScenarioCover(created.id, bytes, ext, scenariosDir)) ??
          created;
      } catch (err) {
        console.warn(
          `[scenarios] failed to copy character ${params.id} portrait to scenario ${created.id}:`,
          err,
        );
      }
    }
    return reply.code(201).send({ record: created });
  });

  app.post("/api/characters/:id/detach-ccv2", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const detached = detachCharacterCcv2Source(params.id, charactersDir);
    if (!detached)
      return reply.code(404).send({
        error: "Character not found or is still an unconverted CCv2 card",
      });
    return { record: detached };
  });

  app.put("/api/characters/:id", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const body = parseRouteBody(
      UpdateCharacterBody,
      request.body ?? {},
      reply,
      "character update request",
    );
    if (!body) return;
    const { parentId, ...rest } = body;
    const updated = updateCharacterTemplateRecord(
      params.id,
      {
        ...rest,
        ...(parentId !== undefined ? { parentId: parentId ?? "" } : {}),
      },
      charactersDir,
    );
    if (!updated) return reply.code(404).send({ error: "Character not found" });
    return updated;
  });

  app.delete("/api/characters/:id", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const deleted = deleteCharacterTemplateRecord(params.id, charactersDir);
    if (!deleted) return reply.code(404).send({ error: "Character not found" });
    return { ok: true };
  });

  // Export a BobbinLoom character card (and optional CCv2 source / related family cards)
  // in .webp, .png, or .json format.
  app.get("/api/characters/:id/export", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const query = parseRouteBody(
      z.object({
        format: ExportFormatSchema.optional(),
        includeCcv2: z.enum(["true", "false"]).optional(),
        includeFamily: z.enum(["true", "false"]).optional(),
      }),
      request.query ?? {},
      reply,
      "character export query",
    );
    if (!query) return;
    const requestedFormat = query.format ?? "webp";
    const exported = await exportCharacterPackage(
      params.id,
      {
        format: requestedFormat,
        includeCcv2: query.includeCcv2 === "true",
        includeFamily: query.includeFamily === "true",
      },
      charactersDir,
    );
    if (!exported) {
      return reply.code(404).send({
        error:
          "Character not found or is an unconverted CCv2 card (convert to BL first).",
      });
    }
    return reply
      .header(
        "Content-Disposition",
        `attachment; filename="${exported.fileName}"`,
      )
      .header("X-Export-Format", exported.actualFormat)
      .type(exported.mimeType)
      .send(exported.buffer);
  });

  // Export any character card in standard `chara_card_v2` (.png or .json) format.
  app.post("/api/characters/:id/export-ccv2", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const body = parseRouteBody(
      z.object({
        format: z.enum(["png", "json"]).optional(),
        includeLorebooks: z.boolean().optional(),
      }),
      request.body ?? {},
      reply,
      "character CCv2 export request",
    );
    if (!body) return;
    const exported = await exportCharacterCcv2(
      params.id,
      {
        format: body.format ?? "png",
        includeLorebooks: body.includeLorebooks ?? true,
      },
      { charactersDir, lorebooksDir },
    );
    if (!exported) {
      return reply.code(404).send({ error: "Character not found" });
    }
    return reply
      .header(
        "Content-Disposition",
        `attachment; filename="${exported.fileName}"`,
      )
      .header("X-Export-Format", exported.actualFormat)
      .type(exported.mimeType)
      .send(exported.buffer);
  });

  // Import a BobbinLoom character package (.webp, .png, .json) or a CCv2 card (PNG/JSON).
  // Route-level bodyLimit override: Fastify 4 only honors the TOP-LEVEL option,
  // so multi-MB card PNGs and multi-card family bundles are accepted here.
  app.post(
    "/api/characters/import",
    { bodyLimit: 25 * 1024 * 1024 },
    async (request, reply) => {
      const body = parseRouteBody(
        z.object({
          fileName: z.string().min(1),
          dataBase64: z.string().min(1), // base64 of the raw WebP, PNG, or JSON file
        }),
        request.body ?? {},
        reply,
        "character import request",
      );
      if (!body) return;
      const bytes = Buffer.from(body.dataBase64, "base64");
      try {
        // First check if this is a BobbinLoom character package (`spec: "bobbinloom_chara"`)
        const blPkg = tryExtractBobbinLoomCharacterPackage(bytes);
        if (blPkg) {
          const imported = await importCharacterPackage(blPkg, charactersDir);
          return reply.code(201).send(imported);
        }

        const kind =
          bytes.length >= 8 && bytes.subarray(0, 8).equals(PNG_SIG)
            ? "png"
            : "json";
        const card = parseCard(body.fileName, bytes);

        // Check if a BL-converted record with matching title/name+creator already exists.
        // Importing a CCv2 card that was already converted would be a no-op.
        const existingConverted = listCharacterTemplates(charactersDir).find(
          (t) =>
            displayTitle(t) === card.name &&
            t.format !== "ccv2" &&
            t.ccv2Content !== undefined &&
            (t.ccv2Content === card.description ||
              (t.creator ?? "") === normalizeCreator(card.creator)),
        );
        if (existingConverted) {
          return reply.code(200).send({
            record: existingConverted,
            created: false,
            notice: "already_converted",
            existingRecord: existingConverted,
          });
        }

        const result = importCharacterCard(card, bytes, kind, charactersDir, {
          lorebooksDir,
        });
        return reply.code(result.created ? 201 : 200).send({
          record: result.record,
          created: result.created,
          ...(result.importedLorebook
            ? { importedLorebook: result.importedLorebook }
            : {}),
        });
      } catch (e) {
        return reply
          .code(400)
          .send({ error: e instanceof Error ? e.message : "Import failed." });
      }
    },
  );

  // Serve character avatar (portrait / profile / original)
  app.get("/api/characters/:id/avatar", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const query = parseRouteBody(
      z.object({ type: z.enum(["portrait", "profile", "original"]).optional() }),
      request.query ?? {},
      reply,
      "character avatar query",
    );
    if (!query) return;
    const file = getCharacterAvatarPath(
      params.id,
      query.type ?? "portrait",
      charactersDir,
    );
    if (!file) return reply.code(404).send({ error: "No avatar" });
    const ext = file.split(".").pop()?.toLowerCase();
    const mime =
      ext === "jpg" || ext === "jpeg"
        ? "image/jpeg"
        : ext === "webp"
          ? "image/webp"
          : "image/png";
    return reply.type(mime).send(createReadStream(file));
  });

  // Upload custom portrait or 1:1 profile image
  const UploadAvatarBody = z.object({
    type: z.enum(["portrait", "profile"]),
    dataBase64: z.string().min(1),
    fileName: z.string().optional(),
  });

  app.post(
    "/api/characters/:id/avatar",
    { bodyLimit: 10 * 1024 * 1024 },
    async (request, reply) => {
      const params = z.object({ id: z.string() }).parse(request.params);
      const body = parseRouteBody(
        UploadAvatarBody,
        request.body ?? {},
        reply,
        "character avatar upload",
      );
      if (!body) return;
      if (!getCharacterTemplate(params.id, charactersDir)) {
        return reply.code(404).send({ error: "Character not found" });
      }
      const decoded = await decodeBase64UploadToWebp(
        body.dataBase64,
        body.fileName,
      );
      if (!decoded.ok) {
        return reply.code(decoded.status).send({ error: decoded.error });
      }
      const updated = saveCharacterAvatar(
        params.id,
        body.type,
        decoded.transcoded.bytes,
        decoded.transcoded.ext,
        charactersDir,
      );
      if (!updated)
        return reply.code(404).send({ error: "Character not found" });
      return { record: updated };
    },
  );

  // Restore original CCv2 card portrait
  app.post("/api/characters/:id/avatar/restore", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const updated = restoreCharacterOriginalAvatar(params.id, charactersDir);
    if (!updated) return reply.code(404).send({ error: "Character not found" });
    return { record: updated };
  });

  // Delete custom 1:1 profile avatar (falling back to portrait)
  app.delete("/api/characters/:id/avatar/profile", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const updated = removeCharacterProfileAvatar(params.id, charactersDir);
    if (!updated) return reply.code(404).send({ error: "Character not found" });
    return { record: updated };
  });

  // ── CCv2 → BL conversion ──
  const ConvertActionBody = z.object({
    action: z.enum(["generate", "apply"]),
    content: z.string().optional(), // required for "apply"
    currentContent: z.string().optional(), // active draft for targeted retry "generate"
    feedback: z.string().optional(), // optional retry feedback for "generate"
    format: CharacterFormatSchema.optional(), // target character format (from the active preset)
    providerId: z.string().optional(), // optional text provider connection id
  });

  app.post("/api/characters/:id/convert", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const body = parseRouteBody(
      ConvertActionBody,
      request.body ?? {},
      reply,
      "character convert request",
    );
    if (!body) return;

    if (body.action === "apply" && !body.content) {
      return reply
        .code(400)
        .send({ error: "content is required for apply action" });
    }

    const template = getCharacterTemplate(params.id, charactersDir);
    if (!template)
      return reply.code(404).send({ error: "Character not found" });
    if (template.format !== "ccv2") {
      return reply
        .code(400)
        .send({ error: "Only CCv2 cards can be converted" });
    }

    if (body.action === "generate") {
      const controller = abortOnClientDisconnect(reply);
      try {
        const provider = providerManager.resolveTaskProvider
          ? providerManager.resolveTaskProvider(
              "characterConvert",
              body.providerId,
            )
          : providerManager.getProvider(
              body.providerId ??
                providerManager.taskProviderId?.("characterConvert") ??
                undefined,
            );
        const result = await convertCardGenerate(
          provider,
          {
            template,
            feedback: body.feedback,
            currentContent: body.currentContent,
            format: body.format,
          },
          controller.signal,
        );
        return {
          content: result.content,
          originalContent: template.content,
          record: template,
        };
      } catch (e) {
        return sendAiRouteError(reply, controller, "Conversion", e);
      }
    }

    // action === "apply"
    const updates = convertCardApply({ template, content: body.content! });
    const updated = updateCharacterTemplateRecord(
      params.id,
      updates,
      charactersDir,
    );
    if (!updated) return reply.code(404).send({ error: "Character not found" });
    // The converted record now lives at <slug>.json; drop the stale CCv2 import
    // record (.bl.json) so the library reads exactly one record for the card.
    removeCharacterImportRecord(params.id, charactersDir);
    return { record: updated };
  });

  // ── Reformat an existing BL sheet into a target character format ──
  const ReformatActionBody = z.object({
    action: z.enum(["generate", "apply"]),
    content: z.string().optional(), // required for "apply"
    format: CharacterFormatSchema.optional(), // target character format
    currentContent: z.string().optional(), // source sheet for retry-with-feedback
    feedback: z.string().optional(), // user guidance for a retry
    providerId: z.string().optional(), // optional text provider connection id
  });

  app.post("/api/characters/:id/reformat", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const body = parseRouteBody(
      ReformatActionBody,
      request.body ?? {},
      reply,
      "character reformat request",
    );
    if (!body) return;

    if (body.action === "apply" && !body.content) {
      return reply
        .code(400)
        .send({ error: "content is required for apply action" });
    }

    const template = getCharacterTemplate(params.id, charactersDir);
    if (!template)
      return reply.code(404).send({ error: "Character not found" });
    if (template.format === "ccv2") {
      return reply.code(400).send({
        error:
          "Read-only CCv2 sheets cannot be reformatted — convert to BL format first",
      });
    }

    if (body.action === "generate") {
      const controller = abortOnClientDisconnect(reply);
      try {
        const provider = providerManager.resolveTaskProvider
          ? providerManager.resolveTaskProvider(
              "characterConvert",
              body.providerId,
            )
          : providerManager.getProvider(
              body.providerId ??
                providerManager.taskProviderId?.("characterConvert") ??
                undefined,
            );
        const format = resolveCharacterFormat(body.format);
        // On retry the client sends the previously-generated sheet plus feedback.
        const source = body.currentContent ?? template.content;
        const content = await provider.reformatCharacterSheet(
          source,
          format,
          controller.signal,
          body.feedback,
        );
        return { content, originalContent: template.content, record: template };
      } catch (e) {
        return sendAiRouteError(reply, controller, "Reformat", e);
      }
    }

    // action === "apply"
    const updated = updateCharacterTemplateRecord(
      params.id,
      {
        content: body.content!,
      },
      charactersDir,
    );
    if (!updated) return reply.code(404).send({ error: "Character not found" });
    return { record: updated };
  });

  const SuggestTagsBody = z.object({
    providerId: z.string().optional(),
    name: z.string().default(""),
    content: z.string().default(""),
    creatorNotes: z.string().optional(),
    currentTags: z.array(z.string()).optional(),
    guidance: z.string().optional(),
    libraryTags: z.array(z.string()).optional(),
  });

  app.post("/api/characters/suggest-tags", async (request, reply) => {
    const body = parseRouteBody(
      SuggestTagsBody,
      request.body ?? {},
      reply,
      "tag suggestion request",
    );
    if (!body) return;
    const controller = abortOnClientDisconnect(reply);
    const provider = body.providerId
      ? providerManager.getProvider(body.providerId)
      : providerManager.getTagProvider();
    try {
      const tags = await provider.suggestCharacterTags(
        {
          name: body.name,
          content: body.content,
          creatorNotes: body.creatorNotes,
          currentTags: body.currentTags,
          guidance: body.guidance,
        },
        body.libraryTags ?? [],
        controller.signal,
      );
      return { tags };
    } catch (e) {
      return sendAiRouteError(reply, controller, "Tag suggestion", e);
    }
  });

  const BrainstormCharacterBody = z.object({
    character: z.object({
      name: z.string().default(""),
      content: z.string().default(""),
      creatorNotes: z.string().optional(),
      tags: z.array(z.string()).optional(),
      ccv2Content: z.string().optional(),
      scenario: z.string().optional(),
      personality: z.string().optional(),
      mesExample: z.string().optional(),
      firstMes: z.string().optional(),
      alternateGreetings: z.array(z.string()).optional(),
      ccv2CreatorNotes: z.string().optional(),
      ccv2Tags: z.array(z.string()).optional(),
    }),
    chatHistory: z
      .array(
        z.object({
          role: z.enum(["user", "assistant"]),
          content: z.string(),
        }),
      )
      .default([]),
    userMessage: z.string().min(1),
    includeOriginalCard: z.boolean().optional(),
    allowNewSections: z.boolean().optional(),
    providerId: z.string().optional(),
    format: CharacterFormatSchema.optional(),
  });

  // ── the brainstorm session: one per character, stored beside its record ──
  //
  // No session and no draft yet is a 404 rather than an empty one: the panel treats "never brainstormed"
  // and "the thread is empty" the same way, and a 404 keeps the file's absence honest. When `draft.json`
  // exists, it is merged transparently into the response with zero extra round-trip on editor open.
  app.get("/api/characters/:id/brainstorm", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const session = readBrainstormSessionWithDraft(params.id, charactersDir);
    if (!session)
      return reply.code(404).send({ error: "No brainstorm session" });
    return session;
  });

  app.put("/api/characters/:id/brainstorm/draft", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const body = parseRouteBody(
      z.object({
        content: z.string(),
        clientId: z.string().min(1).max(128).optional(),
        clientSeq: z.number().int().positive().optional(),
      }),
      request.body ?? {},
      reply,
      "brainstorm draft payload",
    );
    if (!body) return;
    const headerClientId = request.headers["x-brainstorm-client-id"];
    const headerClientSeq = request.headers["x-brainstorm-client-seq"];
    const parsedHeaderSeq =
      typeof headerClientSeq === "string" && /^\d+$/.test(headerClientSeq)
        ? Number.parseInt(headerClientSeq, 10)
        : undefined;
    const clientId =
      body.clientId ??
      (typeof headerClientId === "string" &&
      headerClientId.length > 0 &&
      headerClientId.length <= 128
        ? headerClientId
        : undefined);
    const clientSeq =
      body.clientSeq ??
      (parsedHeaderSeq !== undefined &&
      Number.isSafeInteger(parsedHeaderSeq) &&
      parsedHeaderSeq > 0
        ? parsedHeaderSeq
        : undefined);
    const saved = await writeBrainstormDraftAsync(
      params.id,
      body.content,
      charactersDir,
      clientId && clientSeq !== undefined ? { clientId, clientSeq } : undefined,
    );
    if (!saved) return reply.code(404).send({ error: "Character not found" });
    return { ok: true, draftUpdatedAt: saved.draftUpdatedAt };
  });

  app.put("/api/characters/:id/brainstorm", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const body = parseRouteBody(
      z.object({
        messages: z.array(z.unknown()).max(BRAINSTORM_MESSAGE_LIMIT * 2),
      }),
      request.body ?? {},
      reply,
      "brainstorm session",
    );
    if (!body) return;
    // Unusable messages are dropped rather than refused — one bad entry must not cost the reader the
    // whole conversation — while the cap keeps a runaway thread out of the file.
    const saved = writeBrainstormSession(
      params.id,
      buildBrainstormSession(body.messages),
      charactersDir,
    );
    if (!saved) return reply.code(404).send({ error: "Character not found" });
    return saved;
  });

  app.delete("/api/characters/:id/brainstorm", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    deleteBrainstormSession(params.id, charactersDir);
    return { ok: true };
  });

  app.post("/api/characters/brainstorm", async (request, reply) => {
    const body = parseRouteBody(
      BrainstormCharacterBody,
      request.body ?? {},
      reply,
      "brainstorm request",
    );
    if (!body) return;
    const controller = abortOnClientDisconnect(reply);
    // Resolve explicit request override > unified taskProviders.brainstorm >
    // legacy user-settings fallback (only if taskProviders has no explicit brainstorm entry) > active.
    const overrideId = resolveBrainstormProviderOverride(
      providerManager,
      settingsDir,
      body.providerId,
    );
    const provider = providerManager.resolveTaskProvider
      ? providerManager.resolveTaskProvider("brainstorm", overrideId)
      : providerManager.getProvider(
          overrideId ?? providerManager.taskProviderId?.("brainstorm") ?? undefined,
        );
    try {
      const result = await provider.brainstormCharacter(
        {
          character: body.character,
          chatHistory: body.chatHistory,
          userMessage: body.userMessage,
          includeOriginalCard: body.includeOriginalCard,
          allowNewSections: body.allowNewSections,
          format: body.format,
        },
        controller.signal,
      );
      return result;
    } catch (e) {
      return sendAiRouteError(reply, controller, "Brainstorming", e);
    }
  });

  app.post(
    "/api/playthroughs/:id/characters/:characterId/save-to-library",
    async (request, reply) => {
      const params = z
        .object({ id: z.string(), characterId: z.string() })
        .parse(request.params);
      const body = parseRouteBody(
        z.object({
          mode: z.enum(["update", "newVersion"]).optional(),
          overwritePortrait: z.boolean().optional(),
        }),
        request.body ?? {},
        reply,
        "save-to-library request",
      );
      if (!body) return;
      const result = await withPlaythroughLock(dataDir, params.id, () =>
        saveToLibraryAction(
          dataDir,
          params.id,
          params.characterId,
          body.mode ?? "update",
          charactersDir,
          {
            overwritePortrait: body.overwritePortrait,
            ...(imagesDir ? { imagesDir } : {}),
          },
        ),
      );
      if (!result.ok)
        return reply.code(result.status).send({ error: result.error });
      return { template: result.template, created: result.created };
    },
  );

  app.put(
    "/api/playthroughs/:id/characters/:characterId",
    async (request, reply) => {
      const params = z
        .object({ id: z.string(), characterId: z.string() })
        .parse(request.params);
      const body = parseRouteBody(
        EditCharacterBody,
        request.body ?? {},
        reply,
        "character edit request",
      );
      if (!body) return;

      const outcome = await mutatePlaythroughAsync(
        dataDir,
        params.id,
        (playthrough) => {
          if (!playthrough) {
            return {
              result: {
                ok: false as const,
                status: 404,
                error: "Playthrough not found",
              },
            };
          }

          const character = playthrough.characters.find(
            (c) => c.id === params.characterId,
          );
          if (!character) {
            return {
              result: {
                ok: false as const,
                status: 404,
                error: "Character not found",
              },
            };
          }

          // CCv2 sheets are read-only (D9/C3): the PUT route applies content/clothing
          // edits directly, bypassing applyStatePatch, so guard here — but only the
          // sheet fields. Name and runtime fields (mood, towardPlayer, memorySummary,
          // conditions, flags) remain editable.
          const template = playthrough.characterTemplates.find(
            (t) => t.id === character.templateId,
          );
          const attemptsSheetEdit =
            body.content !== undefined ||
            body.startingClothing !== undefined ||
            body.clothing !== undefined;
          if (template?.format === "ccv2" && attemptsSheetEdit) {
            return {
              result: {
                ok: false as const,
                status: 400,
                error:
                  "Character has a read-only CCv2 sheet — content/clothing edits are not allowed.",
              },
            };
          }

          const updated = { ...character, updatedAt: new Date().toISOString() };

          if (body.name !== undefined) updated.name = body.name;
          if (body.mood !== undefined) updated.mood = body.mood;
          if (body.towardPlayer !== undefined)
            updated.towardPlayer = body.towardPlayer;
          if (body.memorySummary !== undefined)
            updated.memorySummary = body.memorySummary;
          if (body.conditions !== undefined)
            updated.conditions = body.conditions;
          if (body.flags !== undefined) updated.flags = body.flags;
          if (body.clothing !== undefined) updated.clothing = body.clothing;
          if (body.storyRole !== undefined) updated.storyRole = body.storyRole;
          if (body.description !== undefined)
            updated.description = body.description;

          const hasTemplateUpdate =
            body.name !== undefined ||
            body.content !== undefined ||
            body.startingClothing !== undefined ||
            body.summary !== undefined;

          if (hasTemplateUpdate && template) {
            if (body.name !== undefined) template.name = body.name;
            if (body.content !== undefined) template.content = body.content;
            if (body.summary !== undefined) template.summary = body.summary;
            if (body.startingClothing !== undefined)
              template.startingClothing = body.startingClothing;
          }

          playthrough.characters = playthrough.characters.map((c) =>
            c.id === params.characterId ? updated : c,
          );

          if (body.inScene !== undefined) {
            const activeSet = new Set(playthrough.activeCharacters ?? []);
            if (body.inScene) {
              activeSet.add(params.characterId);
            } else {
              activeSet.delete(params.characterId);
            }
            playthrough.activeCharacters = Array.from(activeSet);
          }

          commitHeadSwipeState(playthrough);
          playthrough.updatedAt = updated.updatedAt;
          return {
            state: playthrough,
            result: { ok: true as const, playthrough },
          };
        },
      );

      if (!outcome.ok) {
        return reply.code(outcome.status).send({ error: outcome.error });
      }
      return outcome.playthrough;
    },
  );

  app.post(
    "/api/playthroughs/:id/characters/from-library",
    async (request, reply) => {
      const params = z.object({ id: z.string() }).parse(request.params);
      const body = parseRouteBody(
        z.object({
          templateId: z.string().trim().min(1, "templateId is required"),
          inScene: z.boolean().optional(),
        }),
        request.body ?? {},
        reply,
        "add character from library payload",
      );
      if (!body) return;

      const result = await addCharacterFromLibraryAction(
        dataDir,
        params.id,
        {
          templateId: body.templateId,
          inScene: body.inScene,
        },
        { charactersDir },
      );
      if (!result.ok) {
        return reply.code(result.status).send({ error: result.error });
      }
      return result.state;
    },
  );
};
