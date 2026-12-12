import type { FastifyPluginAsync, FastifyPluginOptions } from "fastify";
import { z } from "zod";
import { createReadStream } from "node:fs";
import {
  createPersonaRecord,
  deletePersonaRecord,
  getPersona,
  getPersonaAvatarPath,
  listPersonas,
  removePersonaPortraitAvatar,
  removePersonaProfileAvatar,
  savePersonaAvatar,
  setDefaultPersonaRecord,
  updatePersonaRecord,
} from "../store";
import { decodeBase64UploadToWebp } from "../imagePipeline";
import { exportPersonaPackage, importPersonaPackage } from "../personaCards";
import { ClothingItemSchema, ExportFormatSchema } from "../../schemas";
import { parseRouteBody } from "./helpers";

const UpdatePersonaBody = z.object({
  name: z.string().trim().min(1).optional(),
  description: z.string().optional(),
  bodyType: z.string().optional(),
  appearance: z.string().optional(),
  initialClothing: z.array(ClothingItemSchema).optional(),
});

const CreatePersonaBody = UpdatePersonaBody.extend({
  name: z.string().trim().min(1),
  cloneFromId: z.string().optional(),
  isDefault: z.boolean().optional(),
});

export type PersonaRoutesOptions = FastifyPluginOptions & {
  personasDir?: string;
};

export const personaRoutes: FastifyPluginAsync<PersonaRoutesOptions> = async (
  app,
  options = {},
) => {
  const personasDir = options.personasDir;

  app.get("/api/personas", async () => {
    return listPersonas(personasDir);
  });

  app.get("/api/personas/:id", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const persona = getPersona(params.id, personasDir);
    if (!persona) return reply.code(404).send({ error: "Persona not found" });
    return persona;
  });

  app.post("/api/personas", async (request, reply) => {
    const body = parseRouteBody(
      CreatePersonaBody,
      request.body ?? {},
      reply,
      "persona create request",
    );
    if (!body) return;
    const { name, cloneFromId, ...initial } = body;
    const persona = createPersonaRecord(name, cloneFromId, personasDir, initial);
    return reply.code(201).send(persona);
  });

  app.put("/api/personas/:id", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const body = parseRouteBody(
      UpdatePersonaBody,
      request.body ?? {},
      reply,
      "persona update request",
    );
    if (!body) return;

    const updated = updatePersonaRecord(params.id, body, personasDir);
    if (!updated) return reply.code(404).send({ error: "Persona not found" });
    return updated;
  });

  app.delete("/api/personas/:id", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const deleted = deletePersonaRecord(params.id, personasDir);
    if (!deleted)
      return reply
        .code(400)
        .send({
          error: "Cannot delete persona. It may be the last one or not found.",
        });
    return { ok: true };
  });

  app.post("/api/personas/:id/set-default", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const persona = setDefaultPersonaRecord(params.id, personasDir);
    if (!persona) return reply.code(404).send({ error: "Persona not found" });
    return persona;
  });

  // Serve persona avatar (portrait / profile)
  app.get("/api/personas/:id/avatar", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const query = parseRouteBody(
      z.object({ type: z.enum(["portrait", "profile"]).optional() }),
      request.query ?? {},
      reply,
      "persona avatar query",
    );
    if (!query) return;
    const file = getPersonaAvatarPath(
      params.id,
      query.type ?? "portrait",
      personasDir,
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
    "/api/personas/:id/avatar",
    { bodyLimit: 10 * 1024 * 1024 },
    async (request, reply) => {
      const params = z.object({ id: z.string() }).parse(request.params);
      const body = parseRouteBody(
        UploadAvatarBody,
        request.body ?? {},
        reply,
        "persona avatar upload",
      );
      if (!body) return;
      if (!getPersona(params.id, personasDir)) {
        return reply.code(404).send({ error: "Persona not found" });
      }
      const decoded = await decodeBase64UploadToWebp(
        body.dataBase64,
        body.fileName,
      );
      if (!decoded.ok) {
        return reply.code(decoded.status).send({ error: decoded.error });
      }
      const updated = savePersonaAvatar(
        params.id,
        body.type,
        decoded.transcoded.bytes,
        decoded.transcoded.ext,
        personasDir,
      );
      if (!updated)
        return reply.code(404).send({ error: "Persona not found" });
      return { record: updated };
    },
  );

  // Delete custom full portrait
  app.delete("/api/personas/:id/avatar/portrait", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const updated = removePersonaPortraitAvatar(params.id, personasDir);
    if (!updated) return reply.code(404).send({ error: "Persona not found" });
    return { record: updated };
  });

  // Delete custom 1:1 profile avatar (falling back to portrait)
  app.delete("/api/personas/:id/avatar/profile", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const updated = removePersonaProfileAvatar(params.id, personasDir);
    if (!updated) return reply.code(404).send({ error: "Persona not found" });
    return { record: updated };
  });

  // Export persona in .webp, .png, or .json format
  app.get("/api/personas/:id/export", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const query = parseRouteBody(
      z.object({ format: ExportFormatSchema.optional() }),
      request.query ?? {},
      reply,
      "persona export query",
    );
    if (!query) return;
    const requestedFormat = query.format ?? "webp";
    const exported = await exportPersonaPackage(
      params.id,
      requestedFormat,
      personasDir,
    );
    if (!exported) return reply.code(404).send({ error: "Persona not found" });
    return reply
      .header(
        "Content-Disposition",
        `attachment; filename="${exported.fileName}"`,
      )
      .header("X-Export-Format", exported.actualFormat)
      .type(exported.mimeType)
      .send(exported.buffer);
  });

  // Import persona from .webp, .png, or .json file
  const ImportPersonaBody = z.object({
    fileName: z.string().optional(),
    dataBase64: z.string().min(1),
  });

  app.post(
    "/api/personas/import",
    { bodyLimit: 15 * 1024 * 1024 },
    async (request, reply) => {
      const body = parseRouteBody(
        ImportPersonaBody,
        request.body ?? {},
        reply,
        "persona import request",
      );
      if (!body) return;
      const bytes = Buffer.from(body.dataBase64, "base64");
      try {
        const record = await importPersonaPackage(bytes, personasDir);
        return reply.code(201).send({ record });
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : "Failed to import persona.";
        return reply.code(400).send({ error: msg });
      }
    },
  );
};
