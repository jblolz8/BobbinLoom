import { createReadStream } from "node:fs";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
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
  listScenarios,
  saveScenarioCover,
  updateScenario,
} from "../store";
import { parseRouteBody } from "./helpers";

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
};

export const scenarioRoutes: FastifyPluginAsync<ScenarioRoutesOptions> = async (
  app,
  options = {},
) => {
  const scenariosDir = options.scenariosDir;
  const lorebooksDir = options.lorebooksDir;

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
};
