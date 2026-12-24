import { createReadStream } from "node:fs";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import {
  BRAINSTORM_MESSAGE_LIMIT,
  buildBrainstormSession,
} from "../../engine/brainstorm";
import { canonicalizePlaythroughTag } from "../../engine/playthroughTagTaxonomy";
import {
  deleteBrainstormSession,
  readBrainstormSessionWithDraft,
  writeBrainstormDraftAsync,
  writeBrainstormSession,
} from "../brainstormSessions";
import { brainstormScenario } from "../provider/scenarioBrainstorm";
import { suggestScenarioTags } from "../provider/scenarioTagSuggest";
import type { ProviderManager } from "../providerManager";
import {
  exportScenarioPackage,
  importScenarioPackage,
  ScenarioExportFormatSchema,
} from "../scenarioCards/scenarioPackage";
import {
  createScenario,
  deleteScenario,
  deleteScenarioCover,
  duplicateScenario,
  getScenario,
  getScenarioCoverPath,
  listPlaythroughTags,
  listScenarios,
  saveScenarioCover,
  SCENARIOS_DIR,
  updateScenario,
} from "../store";
import {
  abortOnClientDisconnect,
  dataDir as defaultDataDir,
  parseRouteBody,
  providerManager as defaultProviderManager,
  resolveBrainstormProviderOverride,
  sendAiRouteError,
  settingsDir as defaultSettingsDir,
} from "./helpers";

const UpdateScenarioBody = z.object({
  name: z.string().trim().min(1).optional(),
  summary: z.string().optional(),
  content: z.string().optional(),
  tags: z.array(z.string()).optional(),
  creator: z.string().optional(),
  creatorNotes: z.string().optional(),
  cardVersion: z.string().optional(),
  firstMes: z.string().optional(),
  alternateGreetings: z.array(z.string()).optional(),
  linkedLorebookIds: z.array(z.string()).optional(),
  ccv2Content: z.string().optional(),
  ccv2Scenario: z.string().optional(),
  ccv2Personality: z.string().optional(),
  ccv2MesExample: z.string().optional(),
  ccv2CreatorNotes: z.string().optional(),
  ccv2Tags: z.array(z.string()).optional(),
});

const CreateScenarioBody = UpdateScenarioBody.extend({
  name: z.string().trim().min(1),
});

export type ScenarioRoutesOptions = {
  scenariosDir?: string;
  lorebooksDir?: string;
  dataDir?: string;
  settingsDir?: string;
  providerManager?: Pick<
    ProviderManager,
    "resolveTaskProviderConfig" | "getFetchImpl"
  > &
    Partial<
      Pick<ProviderManager, "hasExplicitTaskProvider" | "taskProviderId">
    >;
};

const SuggestScenarioTagsBody = z.object({
  providerId: z.string().optional(),
  name: z.string().default(""),
  summary: z.string().optional(),
  content: z.string().default(""),
  creatorNotes: z.string().optional(),
  currentTags: z.array(z.string()).optional(),
  guidance: z.string().optional(),
  existingTags: z.array(z.string()).optional(),
  libraryTags: z.array(z.string()).optional(),
});

const BrainstormScenarioBody = z.object({
  scenario: z.object({
    name: z.string().default(""),
    summary: z.string().optional(),
    content: z.string().default(""),
    creatorNotes: z.string().optional(),
    tags: z.array(z.string()).optional(),
    firstMes: z.string().optional(),
    alternateGreetings: z.array(z.string()).optional(),
    ccv2Content: z.string().optional(),
    ccv2Scenario: z.string().optional(),
    ccv2Personality: z.string().optional(),
    ccv2MesExample: z.string().optional(),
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
});

export const scenarioRoutes: FastifyPluginAsync<ScenarioRoutesOptions> = async (
  app,
  options = {},
) => {
  const scenariosDir = options.scenariosDir;
  const effectiveScenariosDir = scenariosDir ?? SCENARIOS_DIR;
  const lorebooksDir = options.lorebooksDir;
  const effectiveDataDir = options.dataDir ?? defaultDataDir;
  const effectiveSettingsDir = options.settingsDir ?? defaultSettingsDir;
  const effectiveProviderManager =
    options.providerManager ?? defaultProviderManager;

  app.get("/api/scenarios", async () => {
    return listScenarios(scenariosDir);
  });

  app.get("/api/scenarios/:id", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const scenario = getScenario(params.id, scenariosDir);
    if (!scenario) {
      return reply.code(404).send({ error: "Scenario not found" });
    }
    return scenario;
  });

  app.post("/api/scenarios", async (request, reply) => {
    const body = parseRouteBody(
      CreateScenarioBody,
      request.body ?? {},
      reply,
      "scenario create request",
    );
    if (!body) return;
    const created = createScenario(body, scenariosDir);
    return reply.code(201).send(created);
  });

  app.put("/api/scenarios/:id", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const body = parseRouteBody(
      UpdateScenarioBody,
      request.body ?? {},
      reply,
      "scenario update request",
    );
    if (!body) return;
    const updated = updateScenario(params.id, body, scenariosDir);
    if (!updated) {
      return reply.code(404).send({ error: "Scenario not found" });
    }
    return updated;
  });

  app.delete("/api/scenarios/:id", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const deleted = deleteScenario(params.id, scenariosDir);
    if (!deleted) {
      return reply.code(404).send({ error: "Scenario not found" });
    }
    return { ok: true };
  });

  app.post("/api/scenarios/:id/duplicate", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const duplicated = duplicateScenario(params.id, scenariosDir);
    if (!duplicated) {
      return reply.code(404).send({ error: "Scenario not found" });
    }
    return reply.code(201).send(duplicated);
  });

  app.get("/api/scenarios/:id/cover", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const coverPath = getScenarioCoverPath(params.id, scenariosDir);
    if (!coverPath) {
      return reply.code(404).send({ error: "No cover art" });
    }
    const ext = coverPath.split(".").pop()?.toLowerCase();
    const mime =
      ext === "jpg" || ext === "jpeg"
        ? "image/jpeg"
        : ext === "webp"
          ? "image/webp"
          : "image/png";
    return reply.type(mime).send(createReadStream(coverPath));
  });

  app.post(
    "/api/scenarios/:id/cover",
    { bodyLimit: 10 * 1024 * 1024 },
    async (request, reply) => {
      const params = z.object({ id: z.string() }).parse(request.params);
      const body = parseRouteBody(
        z.object({
          dataBase64: z.string().min(1),
          fileName: z.string().optional(),
        }),
        request.body ?? {},
        reply,
        "scenario cover upload",
      );
      if (!body) return;
      if (!getScenario(params.id, scenariosDir)) {
        return reply.code(404).send({ error: "Scenario not found" });
      }
      const rawBase64 = body.dataBase64
        .trim()
        .replace(/^data:[^,]*;base64,/i, "");
      const bytes = Buffer.from(rawBase64, "base64");
      if (!bytes.length) {
        return reply.code(400).send({ error: "Uploaded image is empty." });
      }
      const fallbackExt =
        body.fileName?.split(".").pop()?.toLowerCase() ?? "png";
      const updated = await saveScenarioCover(
        params.id,
        bytes,
        fallbackExt,
        scenariosDir,
      );
      if (!updated) {
        return reply.code(404).send({ error: "Scenario not found" });
      }
      return { record: updated };
    },
  );

  app.delete("/api/scenarios/:id/cover", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const updated = deleteScenarioCover(params.id, scenariosDir);
    if (!updated) {
      return reply.code(404).send({ error: "Scenario not found" });
    }
    return { record: updated };
  });

  app.get("/api/scenarios/:id/export", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const query = parseRouteBody(
      z.object({
        format: ScenarioExportFormatSchema.optional(),
        includeLorebooks: z.enum(["true", "false"]).optional(),
      }),
      request.query ?? {},
      reply,
      "scenario export query",
    );
    if (!query) return;

    const exported = await exportScenarioPackage(
      params.id,
      {
        format: query.format ?? "webp",
        includeLorebooks: query.includeLorebooks !== "false",
      },
      { scenariosDir, lorebooksDir },
    );
    if (!exported) {
      return reply.code(404).send({ error: "Scenario not found" });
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

  app.post(
    "/api/scenarios/import",
    { bodyLimit: 25 * 1024 * 1024 },
    async (request, reply) => {
      const body = parseRouteBody(
        z.object({
          fileName: z.string().min(1),
          dataBase64: z.string().min(1),
        }),
        request.body ?? {},
        reply,
        "scenario import request",
      );
      if (!body) return;

      const rawBase64 = body.dataBase64
        .trim()
        .replace(/^data:[^,]*;base64,/i, "");
      const bytes = Buffer.from(rawBase64, "base64");
      if (!bytes.length) {
        return reply.code(400).send({ error: "Uploaded file is empty." });
      }

      try {
        const imported = await importScenarioPackage(body.fileName, bytes, {
          scenariosDir,
          lorebooksDir,
        });
        return reply.code(201).send(imported);
      } catch (e) {
        return reply
          .code(400)
          .send({ error: e instanceof Error ? e.message : "Import failed." });
      }
    },
  );

  // ── ADR-0003 Standalone Scenario AI Assistants ──
  app.post("/api/scenarios/suggest-tags", async (request, reply) => {
    const body = parseRouteBody(
      SuggestScenarioTagsBody,
      request.body ?? {},
      reply,
      "scenario tag suggestion request",
    );
    if (!body) return;

    const controller = abortOnClientDisconnect(reply);
    const config = effectiveProviderManager.resolveTaskProviderConfig(
      "tag",
      body.providerId,
    );
    const fetchImpl = effectiveProviderManager.getFetchImpl();

    const tagSet = new Set<string>();
    const addTags = (list?: readonly string[]) => {
      for (const raw of list ?? []) {
        const canonical = canonicalizePlaythroughTag(raw);
        if (canonical) tagSet.add(canonical);
      }
    };
    addTags(body.existingTags);
    addTags(body.libraryTags);
    for (const scenario of listScenarios(effectiveScenariosDir)) {
      addTags(scenario.tags);
    }
    addTags(listPlaythroughTags(effectiveDataDir));

    try {
      const result = await suggestScenarioTags(
        {
          name: body.name,
          summary: body.summary,
          content: body.content,
          creatorNotes: body.creatorNotes,
          currentTags: body.currentTags,
          guidance: body.guidance,
          existingTags: Array.from(tagSet),
        },
        config,
        fetchImpl,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      return result;
    } catch (e) {
      return sendAiRouteError(reply, controller, "Scenario tag suggestion", e);
    }
  });

  app.post("/api/scenarios/brainstorm", async (request, reply) => {
    const body = parseRouteBody(
      BrainstormScenarioBody,
      request.body ?? {},
      reply,
      "scenario brainstorm request",
    );
    if (!body) return;

    const controller = abortOnClientDisconnect(reply);
    const overrideId = resolveBrainstormProviderOverride(
      effectiveProviderManager,
      effectiveSettingsDir,
      body.providerId,
    );

    const config = effectiveProviderManager.resolveTaskProviderConfig(
      "brainstorm",
      overrideId,
    );
    const fetchImpl = effectiveProviderManager.getFetchImpl();

    try {
      const result = await brainstormScenario(
        {
          scenario: body.scenario,
          chatHistory: body.chatHistory,
          userMessage: body.userMessage,
          includeOriginalCard: body.includeOriginalCard,
          allowNewSections: body.allowNewSections,
        },
        config,
        fetchImpl,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      return result;
    } catch (e) {
      return sendAiRouteError(reply, controller, "Scenario brainstorming", e);
    }
  });

  // ── Persisted Scenario Brainstorm Sessions (`data/scenarios/<slug>/brainstorm/session.json` + `draft.json`) ──
  app.get("/api/scenarios/:id/brainstorm", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const session = readBrainstormSessionWithDraft(
      params.id,
      effectiveScenariosDir,
    );
    if (!session) {
      return reply.code(404).send({ error: "No brainstorm session" });
    }
    return session;
  });

  app.put("/api/scenarios/:id/brainstorm/draft", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const body = parseRouteBody(
      z.object({
        content: z.string(),
        clientId: z.string().min(1).max(128).optional(),
        clientSeq: z.number().int().positive().optional(),
      }),
      request.body ?? {},
      reply,
      "scenario brainstorm draft payload",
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
      effectiveScenariosDir,
      clientId && clientSeq !== undefined ? { clientId, clientSeq } : undefined,
    );
    if (!saved) {
      return reply.code(404).send({ error: "Scenario not found" });
    }
    return { ok: true, draftUpdatedAt: saved.draftUpdatedAt };
  });

  app.put("/api/scenarios/:id/brainstorm", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const body = parseRouteBody(
      z.object({
        messages: z.array(z.unknown()).max(BRAINSTORM_MESSAGE_LIMIT * 2),
      }),
      request.body ?? {},
      reply,
      "scenario brainstorm session",
    );
    if (!body) return;
    if (!getScenario(params.id, effectiveScenariosDir)) {
      return reply.code(404).send({ error: "Scenario not found" });
    }
    const saved = writeBrainstormSession(
      params.id,
      buildBrainstormSession(body.messages),
      effectiveScenariosDir,
    );
    if (!saved) {
      return reply.code(404).send({ error: "Scenario not found" });
    }
    return saved;
  });

  app.delete("/api/scenarios/:id/brainstorm", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    if (!getScenario(params.id, effectiveScenariosDir)) {
      return reply.code(404).send({ error: "Scenario not found" });
    }
    deleteBrainstormSession(params.id, effectiveScenariosDir);
    return { ok: true };
  });
};
