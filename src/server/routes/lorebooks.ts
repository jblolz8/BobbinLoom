import type {
  FastifyPluginAsync,
  FastifyPluginOptions,
  FastifyReply,
} from "fastify";
import { z } from "zod";
import {
  LorebookEntrySchema,
  LorebookFileSchema,
  type LorebookEntry,
  type LorebookFile,
} from "../../schemas";
import {
  deleteLorebook,
  getLorebook,
  listLorebooks,
  saveLorebook,
  uniqueLorebookId,
} from "../store";
import { parseRouteBody } from "./helpers";

function normalizeLorebookEntries(
  rawEntries: Record<string, unknown>,
  options: { strict: true },
):
  | { ok: true; entries: Record<string, LorebookEntry> }
  | { ok: false; error: string };
function normalizeLorebookEntries(
  rawEntries: Record<string, unknown>,
  options?: { strict?: false },
): { ok: true; entries: Record<string, LorebookEntry> };
function normalizeLorebookEntries(
  rawEntries: Record<string, unknown>,
  options: { strict?: boolean } = {},
):
  | { ok: true; entries: Record<string, LorebookEntry> }
  | { ok: false; error: string } {
  const normalized: Record<string, LorebookEntry> = {};
  let fallbackUid = 1;
  for (const [key, raw] of Object.entries(rawEntries)) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      if (options.strict) {
        return { ok: false, error: `entries.${key}: must be an object` };
      }
      continue;
    }
    const obj = raw as Record<string, unknown>;
    const numericKey = Number(key);
    const uid =
      typeof obj.uid === "number" && Number.isFinite(obj.uid)
        ? obj.uid
        : Number.isFinite(numericKey) && numericKey >= 0
          ? numericKey
          : fallbackUid;
    fallbackUid = Math.max(fallbackUid, uid + 1);
    const parsed = LorebookEntrySchema.safeParse({
      ...obj,
      uid,
    });
    if (!parsed.success) {
      if (options.strict) {
        const reason = parsed.error.issues
          .map((i) => `${i.path.join(".") || "entry"}: ${i.message}`)
          .join("; ");
        return { ok: false, error: `entries.${key}: ${reason}` };
      }
      continue;
    }
    normalized[String(parsed.data.uid)] = parsed.data;
  }
  return { ok: true, entries: normalized };
}

function buildValidatedLorebookFile(
  rawData: Record<string, unknown> | undefined,
  overrides: {
    name: string;
    entries: Record<string, LorebookEntry>;
  },
  reply: FastifyReply,
  label: string,
): LorebookFile | null {
  const rest: Record<string, unknown> = {};
  if (rawData) {
    for (const [k, v] of Object.entries(rawData)) {
      if (k === "id") continue;
      rest[k] = v;
    }
  }
  const scanDepth =
    typeof rawData?.scanDepth === "number" && Number.isFinite(rawData.scanDepth)
      ? Math.max(0, Math.floor(rawData.scanDepth))
      : 2;
  return parseRouteBody(
    LorebookFileSchema,
    {
      ...rest,
      name: overrides.name,
      scanDepth,
      caseSensitive: Boolean(rawData?.caseSensitive),
      matchWholeWords: Boolean(rawData?.matchWholeWords),
      entries: overrides.entries,
    },
    reply,
    label,
  );
}

const CreateLorebookBody = z.object({
  name: z.string().min(1).max(200),
  data: z.looseObject({}).optional(),
});

const UpdateLorebookBody = z.looseObject({
  name: z.string().min(1).max(200).optional(),
  scanDepth: z.number().int().min(0).optional(),
  caseSensitive: z.boolean().optional(),
  matchWholeWords: z.boolean().optional(),
  entries: z.record(z.string(), z.unknown()).optional(),
});

const ImportLorebookBody = z.object({
  filename: z.string().min(1),
  contents: z.looseObject({}),
});

export type LorebookRoutesOptions = FastifyPluginOptions & {
  lorebooksDir?: string;
};

export const lorebookRoutes: FastifyPluginAsync<LorebookRoutesOptions> = async (
  app,
  options = {},
) => {
  const lorebooksDir = options.lorebooksDir;

  app.get("/api/lorebooks", async () => {
    return listLorebooks(lorebooksDir);
  });

  app.get("/api/lorebooks/:id", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const lb = getLorebook(params.id, lorebooksDir);
    if (!lb) return reply.code(404).send({ error: "Lorebook not found" });
    return lb;
  });

  app.post("/api/lorebooks", async (request, reply) => {
    const body = parseRouteBody(
      CreateLorebookBody,
      request.body ?? {},
      reply,
      "lorebook payload",
    );
    if (!body) return;
    const id = uniqueLorebookId(body.name, lorebooksDir);
    const rawData = body.data as Record<string, unknown> | undefined;
    const rawEntries =
      rawData && typeof rawData.entries === "object" && rawData.entries !== null
        ? (rawData.entries as Record<string, unknown>)
        : {};
    const lorebook = buildValidatedLorebookFile(
      rawData,
      {
        name: body.name,
        entries: normalizeLorebookEntries(rawEntries).entries,
      },
      reply,
      "lorebook payload",
    );
    if (!lorebook) return;
    saveLorebook(id, lorebook, lorebooksDir);
    return reply.code(201).send({ ...getLorebook(id, lorebooksDir), id });
  });

  app.put("/api/lorebooks/:id", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const body = parseRouteBody(
      UpdateLorebookBody,
      request.body ?? {},
      reply,
      "lorebook update payload",
    );
    if (!body) return;
    const existing = getLorebook(params.id, lorebooksDir);
    if (!existing) return reply.code(404).send({ error: "Lorebook not found" });

    let nextEntries = existing.entries;
    if (body.entries !== undefined) {
      const checked = normalizeLorebookEntries(body.entries, { strict: true });
      if (!checked.ok) {
        return reply
          .code(400)
          .send({ error: `Invalid lorebook update payload: ${checked.error}` });
      }
      nextEntries = checked.entries;
    }

    const { id: _ignoredId, ...bodyRest } = body as Record<string, unknown>;
    const merged = { ...existing, ...bodyRest, entries: nextEntries };
    const validated = parseRouteBody(
      LorebookFileSchema,
      merged,
      reply,
      "lorebook update payload",
    );
    if (!validated) return;
    saveLorebook(params.id, validated, lorebooksDir);
    return getLorebook(params.id, lorebooksDir);
  });

  app.delete("/api/lorebooks/:id", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const ok = deleteLorebook(params.id, lorebooksDir);
    if (!ok) return reply.code(404).send({ error: "Lorebook not found" });
    return { ok: true };
  });

  app.post("/api/lorebooks/import", async (request, reply) => {
    const body = parseRouteBody(
      ImportLorebookBody,
      request.body ?? {},
      reply,
      "lorebook import payload",
    );
    if (!body) return;
    const data = body.contents as Record<string, unknown>;
    if (!data.entries || typeof data.entries !== "object" || Array.isArray(data.entries)) {
      return reply
        .code(400)
        .send({ error: "Invalid lorebook: missing entries object" });
    }
    const cleanFilename = body.filename.replace(/\.json$/i, "").trim();
    const resolvedName =
      typeof data.name === "string" && data.name.trim().length > 0
        ? data.name.trim()
        : cleanFilename || "Imported Lorebook";
    const id = uniqueLorebookId(cleanFilename || resolvedName, lorebooksDir);
    const lorebook = buildValidatedLorebookFile(
      data,
      {
        name: resolvedName,
        entries: normalizeLorebookEntries(
          data.entries as Record<string, unknown>,
        ).entries,
      },
      reply,
      "lorebook import payload",
    );
    if (!lorebook) return;
    saveLorebook(id, lorebook, lorebooksDir);
    return reply.code(201).send({ ...getLorebook(id, lorebooksDir), id });
  });
};
