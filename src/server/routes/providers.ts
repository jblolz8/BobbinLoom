import type { FastifyPluginAsync, FastifyPluginOptions } from "fastify";
import { z } from "zod";
import {
  ImageApiStyleSchema,
  ProviderKindSchema,
  RegionDirectionSchema,
  TaskProvidersSchema,
  TextJsonModeSchema,
  TextProviderSourceSchema,
} from "../../schemas";
import { isValidHttpBaseUrl } from "../providerConfig";
import type { ProviderManager } from "../providerManager";
import { ProviderRegistryError } from "../providerRegistry";
import { parseRouteBody, providerManager } from "./helpers";

const HttpBaseUrlSchema = z.string().min(1).refine(isValidHttpBaseUrl, {
  message: "baseUrl must be a valid http:// or https:// URL",
});

/** Injectable manager (defaulted) so the routes can be exercised against a temp
 *  data directory with a stub fetch — no test may touch the real store. */
export type ProviderRoutesOptions = FastifyPluginOptions & {
  manager?: ProviderManager;
};

const ProviderConnectionBody = z
  .object({
    id: z.string().optional(),
    label: z.string().min(1),
    baseUrl: HttpBaseUrlSchema,
    apiKey: z.string().nullable().optional(),
    /** NOT `.min(1)`: an IMAGE connection may legitimately have NO model. On the
     *  a1111 dialect an empty model means "whatever checkpoint the WebUI already
     *  has loaded" (the adapter then omits `override_settings` entirely), and the
     *  WebUI's checkpoint list is not always populated — demanding one made a
     *  valid local connection unsaveable with a 500. Text connections still
     *  require a model: see the superRefine on this schema. */
    model: z.string().optional(),
    temperature: z.number().optional(),
    maxTokens: z.number().optional(),
    contextWindow: z.number().optional(),
    textSource: TextProviderSourceSchema.nullable().optional(),
    topP: z.number().min(0).max(1).nullable().optional(),
    minP: z.number().min(0).max(1).nullable().optional(),
    topA: z.number().min(0).max(1).nullable().optional(),
    topK: z.number().int().min(1).nullable().optional(),
    frequencyPenalty: z.number().min(-2).max(2).nullable().optional(),
    presencePenalty: z.number().min(-2).max(2).nullable().optional(),
    repetitionPenalty: z.number().min(0).max(3).nullable().optional(),
    stop: z.array(z.string()).nullable().optional(),
    jsonMode: TextJsonModeSchema.nullable().optional(),
    // ── registry v2 + image-only fields ──
    // These MUST be on the body schema: zod strips unknown keys, so without them
    // an image connection created through the API would silently become a text
    // connection (and lose every image setting).
    kind: ProviderKindSchema.optional(),
    apiStyle: ImageApiStyleSchema.optional(),
    safeMode: z.boolean().optional(),
    size: z.string().optional(),
    aspectRatio: z.string().nullable().optional(),
    promptProviderId: z.string().nullable().optional(),
    stylePreset: z.string().nullable().optional(),
    hideWatermark: z.boolean().optional(),
    variants: z.number().int().min(1).max(4).optional(),
    /** Venice `seed` for every generation this connection makes. On the body
     *  schema or zod strips it and the saved connection silently loses it.
     *  `null` clears a stored seed (the editor's emptied field). */
    seed: z.number().int().nullable().optional(),
    /** A1111 sampling controls and its per-connection timeout. On the body
     *  schema for the same reason as every field above: zod strips what is not
     *  declared, so an undeclared field is a setting the editor can never save. */
    steps: z.number().int().min(1).max(150).nullable().optional(),
    cfgScale: z.number().min(0).max(30).nullable().optional(),
    sampler: z.string().nullable().optional(),
    scheduler: z.string().nullable().optional(),
    timeoutMs: z.number().int().min(1000).nullable().optional(),
    /** Forge Couple regions (a1111 only). On the body schema for the same reason
     *  as every field above: zod strips what is not declared, so an undeclared
     *  field is a setting the editor can never save. */
    regionsEnabled: z.boolean().optional(),
    regionDirection: RegionDirectionSchema.optional(),
  })
  .superRefine((value, ctx) => {
    // A text connection cannot work without a model id. An image connection can
    // (see `model` above). `kind` is always sent by the client; a body with no
    // kind but an apiStyle is still an image connection, and a body with neither
    // keeps the pre-existing rule so nothing that used to validate now sneaks by.
    const isText =
      (value.kind ?? (value.apiStyle ? "image" : "text")) === "text";
    if (isText && !value.model?.trim()) {
      ctx.addIssue({
        code: "custom",
        path: ["model"],
        message: "A text connection needs a model id.",
      });
    }
  });

const ProviderIdParam = z.object({ id: z.string() });

const TestConnectionBody = z
  .object({
    id: z.string().optional(),
    baseUrl: HttpBaseUrlSchema.optional(),
    apiKey: z.string().nullable().optional(),
    /** Same dialect rule as the models probe: a saved `id` wins unless a draft
     *  overrides its style so an unsaved a1111 connection is not tested against
     *  `/v1/models`. */
    apiStyle: ImageApiStyleSchema.optional(),
  })
  .refine((v) => Boolean(v.id?.trim() || v.baseUrl), {
    message: "Either id or baseUrl is required",
  });

/** Body of POST /api/settings/providers/image-styles. Every field is optional,
 *  because the styles endpoint is public and has a documented default host —
 *  the same target resolution as the models probe otherwise (a saved `id` uses
 *  the STORED key). */
const ImageStylesBody = z.object({
  id: z.string().optional(),
  baseUrl: HttpBaseUrlSchema.optional(),
  apiKey: z.string().optional(),
});

const ModelsBody = z
  .object({
    id: z.string().optional(),
    baseUrl: HttpBaseUrlSchema.optional(),
    apiKey: z.string().nullable().optional(),
    /** Optional model-list flavor, forwarded upstream as `?type=` — image
     *  endpoints (Venice) list image checkpoints under `type=image`. */
    type: z.string().optional(),
    /** The connection's dialect: an a1111 probe must reach `/sdapi/v1/sd-models`
     *  instead of the OpenAI-compatible `/v1/models`. A saved `id` uses the
     *  STORED style (authoritative); this covers the unsaved draft. */
    apiStyle: ImageApiStyleSchema.optional(),
  })
  .refine((v) => Boolean(v.id?.trim() || v.baseUrl), {
    message: "Either id or baseUrl is required",
  });

const GenerationProviderBody = z.object({
  providerId: z.string().nullable(),
});

const TestPromptBody = z.object({
  testPrompt: z.string().nullable(),
});

const TestResponseBody = z
  .object({
    id: z.string().optional(),
    baseUrl: HttpBaseUrlSchema.optional(),
    apiKey: z.string().nullable().optional(),
    model: z.string().default(""),
    textSource: TextProviderSourceSchema.nullable().optional(),
    temperature: z.number().optional(),
    maxTokens: z.number().optional(),
    topP: z.number().min(0).max(1).nullable().optional(),
    minP: z.number().min(0).max(1).nullable().optional(),
    topA: z.number().min(0).max(1).nullable().optional(),
    topK: z.number().int().min(1).nullable().optional(),
    frequencyPenalty: z.number().min(-2).max(2).nullable().optional(),
    presencePenalty: z.number().min(-2).max(2).nullable().optional(),
    repetitionPenalty: z.number().min(0).max(3).nullable().optional(),
    prompt: z.string().nullable().optional(),
  })
  .refine((v) => Boolean(v.id?.trim() || v.baseUrl), {
    message: "Either id or baseUrl is required",
  });

export const providerRoutes: FastifyPluginAsync<ProviderRoutesOptions> = async (
  app,
  options = {},
) => {
  const manager = options.manager ?? providerManager;

  app.setErrorHandler((err, _request, reply) => {
    if (err instanceof ProviderRegistryError) {
      return reply.code(err.statusCode).send({ error: err.message });
    }
    throw err;
  });

  app.get("/api/settings/providers", async () => {
    return manager.listConnections();
  });

  app.post("/api/settings/providers", async (request, reply) => {
    const body = parseRouteBody(
      ProviderConnectionBody,
      request.body ?? {},
      reply,
      "provider connection",
    );
    if (!body) return;
    // `model` is optional ON THE BODY (an image connection may have none) but
    // required by the registry's input type, which stamps a string field. An
    // absent model is therefore normalised to "" here — the same value the
    // editor's empty form uses, and what the adapters treat as "send nothing".
    return manager.createConnection({ ...body, model: body.model ?? "" });
  });

  app.put("/api/settings/providers/:id", async (request, reply) => {
    const { id } = ProviderIdParam.parse(request.params);
    const body = parseRouteBody(
      ProviderConnectionBody,
      request.body ?? {},
      reply,
      "provider connection",
    );
    if (!body) return;
    return manager.updateConnection(id, { ...body, model: body.model ?? "" });
  });

  app.delete("/api/settings/providers/:id", async (request) => {
    const { id } = ProviderIdParam.parse(request.params);
    return manager.deleteConnection(id);
  });

  app.put("/api/settings/providers/:id/active", async (request) => {
    const { id } = ProviderIdParam.parse(request.params);
    return manager.setActiveConnection(id);
  });

  app.put("/api/settings/providers/task-overrides", async (request, reply) => {
    const parsedBody = TaskProvidersSchema.safeParse(request.body ?? {});
    if (!parsedBody.success) {
      const reason = parsedBody.error.issues
        .map((i) => `${i.path.join(".") || "body"} ${i.message}`)
        .join("; ");
      return reply
        .code(400)
        .send({ error: `Invalid task provider overrides: ${reason}` });
    }
    return manager.setTaskProviderOverrides(parsedBody.data);
  });

  /** Which text connection CREATES new playthroughs (the scenario seed and the opening
   *  turn). A preference rather than a route, so `{ providerId: null }` means "follow the
   *  active connection" and an id that no longer exists is still accepted — resolution
   *  falls back at generation time, and refusing the write would leave a stale choice
   *  unsaveable. */
  app.put(
    "/api/settings/providers/generation-provider",
    async (request, reply) => {
      const parsedBody = GenerationProviderBody.safeParse(request.body ?? {});
      if (!parsedBody.success)
        return reply
          .code(400)
          .send({ error: "providerId must be a string or null" });
      return manager.setGenerationTextProvider(parsedBody.data.providerId);
    },
  );

  /** Which text connection CLOSES chapters (the summary and the opening turn). Same contract as
   *  the generation preference above: `{ providerId: null }` means "follow the active connection",
   *  and a dangling id is accepted because resolution falls back at use time. */
  app.put(
    "/api/settings/providers/chapter-provider",
    async (request, reply) => {
      const parsedBody = GenerationProviderBody.safeParse(request.body ?? {});
      if (!parsedBody.success)
        return reply
          .code(400)
          .send({ error: "providerId must be a string or null" });
      return manager.setChapterTextProvider(parsedBody.data.providerId);
    },
  );

  app.put(
    "/api/settings/providers/character-provider",
    async (request, reply) => {
      const parsedBody = GenerationProviderBody.safeParse(request.body ?? {});
      if (!parsedBody.success)
        return reply
          .code(400)
          .send({ error: "providerId must be a string or null" });
      return manager.setCharacterTextProvider(parsedBody.data.providerId);
    },
  );

  app.put("/api/settings/providers/tag-provider", async (request, reply) => {
    const parsedBody = GenerationProviderBody.safeParse(request.body ?? {});
    if (!parsedBody.success)
      return reply
        .code(400)
        .send({ error: "providerId must be a string or null" });
    return manager.setTagTextProvider(parsedBody.data.providerId);
  });

  const EmbeddingProviderBody = z.object({
    providerId: z.string().nullable(),
    model: z.string().nullable().optional(),
  });

  app.put(
    "/api/settings/providers/embedding-provider",
    async (request, reply) => {
      const parsedBody = EmbeddingProviderBody.safeParse(request.body ?? {});
      if (!parsedBody.success)
        return reply.code(400).send({
          error:
            "providerId must be a string or null, and model must be a string, null, or omitted",
        });
      return manager.setEmbeddingTextProvider(
        parsedBody.data.providerId,
        parsedBody.data.model,
      );
    },
  );

  app.post("/api/settings/providers/test", async (request, reply) => {
    const body = parseRouteBody(
      TestConnectionBody,
      request.body ?? {},
      reply,
      "test connection request",
    );
    if (!body) return;
    return manager.testConnection(body);
  });

  app.put("/api/settings/providers/test-prompt", async (request, reply) => {
    const parsedBody = TestPromptBody.safeParse(request.body ?? {});
    if (!parsedBody.success)
      return reply
        .code(400)
        .send({ error: "testPrompt must be a string or null" });
    return manager.setTestPrompt(parsedBody.data.testPrompt);
  });

  app.post("/api/settings/providers/test-response", async (request, reply) => {
    const body = parseRouteBody(
      TestResponseBody,
      request.body ?? {},
      reply,
      "test response request",
    );
    if (!body) return;
    return manager.testResponse(body);
  });

  app.post("/api/settings/providers/models", async (request, reply) => {
    const body = parseRouteBody(
      ModelsBody,
      request.body ?? {},
      reply,
      "models request",
    );
    if (!body) return;
    return manager.fetchModels(body);
  });

  // Venice's style list is PUBLIC (no key needed), so every field here is
  // optional — the probe falls back to the documented Venice host when the
  // caller sends no base URL. Same body shape as the models probe otherwise.
  app.post("/api/settings/providers/image-styles", async (request, reply) => {
    const body = parseRouteBody(
      ImageStylesBody,
      request.body ?? {},
      reply,
      "image styles request",
    );
    if (!body) return;
    return manager.fetchImageStyles(body);
  });

  app.post("/api/settings/providers/:id/duplicate", async (request) => {
    const { id } = ProviderIdParam.parse(request.params);
    return manager.duplicateConnection(id);
  });

  app.get("/api/settings/providers/:id/key", async (request) => {
    const { id } = ProviderIdParam.parse(request.params);
    return manager.getApiKey(id);
  });
};
