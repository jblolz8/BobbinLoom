import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import {
  buildStoryExportFileName,
  formatPlaythroughAsMarkdown,
  formatPlaythroughAsText,
} from "../../engine/storyExport";
import { IMAGES_DIR } from "../imageStore";
import {
  exportPlaythroughArchive,
  importPlaythroughArchive,
} from "../playthroughArchive/playthroughPackage";
import {
  getPlaythroughRecord,
  resolvePlaythroughScenarioText,
} from "../store";
import { dataDir as defaultDataDir } from "./helpers";

/** 250 MiB limit for raw binary `.blplay.zip` playthrough archive imports. */
const IMPORT_BODY_LIMIT = 250 * 1024 * 1024;

export interface PlaythroughArchiveRouteOptions {
  dataDir?: string;
  imagesDir?: string;
  scenariosDir?: string;
}

export const playthroughArchiveRoutes: FastifyPluginAsync<
  PlaythroughArchiveRouteOptions
> = async (app, options = {}) => {
  const dataDir = options.dataDir ?? defaultDataDir;
  const imagesDir = options.imagesDir ?? IMAGES_DIR;
  const scenariosDir = options.scenariosDir;

  // Scoped raw-binary parser for ZIP archives and bare JSON backups so multi-MB
  // transfers bypass base64 bloat and redundant JSON parse/stringify round-trips.
  app.removeContentTypeParser("application/json");
  app.addContentTypeParser(
    [
      "application/zip",
      "application/x-zip-compressed",
      "application/octet-stream",
      "application/json",
    ],
    { parseAs: "buffer", bodyLimit: IMPORT_BODY_LIMIT },
    (_req, body, done) => {
      done(null, body);
    },
  );

  app.get("/api/playthroughs/:id/export", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const query = z
      .object({
        includeTimelines: z.enum(["true", "false"]).optional(),
      })
      .safeParse(request.query ?? {});
    if (!query.success) {
      return reply
        .code(400)
        .send({ error: "includeTimelines must be 'true' or 'false'" });
    }

    const result = exportPlaythroughArchive(params.id, {
      dataDir,
      imagesDir,
      includeTimelines: query.data.includeTimelines === "true",
    });
    if (!result) {
      return reply.code(404).send({ error: "Playthrough not found" });
    }

    const safeDispositionName = result.fileName.replace(/["\r\n]/g, "_");
    reply
      .header("Content-Type", "application/zip")
      .header(
        "Content-Disposition",
        `attachment; filename="${safeDispositionName}"`,
      )
      .header("X-Playthrough-Count", String(result.playthroughCount))
      .header("X-Image-Count", String(result.imageCount));
    return reply.send(result.zip);
  });

  app.get("/api/playthroughs/:id/export-story", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const query = z
      .object({
        format: z.enum(["md", "txt"]).default("md"),
      })
      .safeParse(request.query ?? {});
    if (!query.success) {
      return reply
        .code(400)
        .send({ error: "format must be 'md' or 'txt'" });
    }

    const playthrough = getPlaythroughRecord(dataDir, params.id);
    if (!playthrough) {
      return reply.code(404).send({ error: "Playthrough not found" });
    }

    const format = query.data.format;
    const resolvedScenarioText = resolvePlaythroughScenarioText(
      playthrough,
      scenariosDir,
    );
    const text =
      format === "txt"
        ? formatPlaythroughAsText(playthrough, { resolvedScenarioText })
        : formatPlaythroughAsMarkdown(playthrough, { resolvedScenarioText });
    const fileName = buildStoryExportFileName(playthrough.name, format);
    const safeDispositionName = fileName.replace(/["\r\n]/g, "_");
    reply
      .header(
        "Content-Type",
        format === "txt"
          ? "text/plain; charset=utf-8"
          : "text/markdown; charset=utf-8",
      )
      .header(
        "Content-Disposition",
        `attachment; filename="${safeDispositionName}"`,
      );
    return reply.send(text);
  });

  app.post(
    "/api/playthroughs/import",
    { bodyLimit: IMPORT_BODY_LIMIT },
    async (request, reply) => {
      const headerName = request.headers["x-file-name"];
      let fileName: string | undefined;
      if (typeof headerName === "string" && headerName.trim()) {
        const trimmed = headerName.trim();
        try {
          fileName = decodeURIComponent(trimmed);
        } catch {
          // Tolerate unencoded `%` characters in filenames (e.g. `100%_run.blplay.zip`).
          fileName = trimmed;
        }
      }

      let rawBytes: Buffer;
      if (Buffer.isBuffer(request.body)) {
        rawBytes = request.body;
      } else if (typeof request.body === "string") {
        rawBytes = Buffer.from(request.body, "utf8");
      } else {
        return reply
          .code(400)
          .send({ error: "Expected a .blplay.zip archive or playthrough JSON file" });
      }

      try {
        const result = importPlaythroughArchive(rawBytes, {
          dataDir,
          imagesDir,
          ...(scenariosDir ? { scenariosDir } : {}),
          fileName,
        });
        return reply.code(201).send(result);
      } catch (error) {
        const message =
          error instanceof Error
            ? error.message
            : "Failed to import playthrough archive";
        return reply.code(400).send({ error: message });
      }
    },
  );
};
