import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import {
  backfillMemoryEventsAction,
  createMemoryEventAction,
  deleteMemoryEventAction,
  updateMemoryEventAction,
} from "../memoryEventActions";
import type { ProviderManager } from "../providerManager";
import { withPlaythroughLock } from "../store";
import {
  abortOnClientDisconnect,
  dataDir as defaultDataDir,
  providerManager as defaultProviderManager,
} from "./helpers";

const CreateMemoryEventBody = z.object({
  summary: z.string().min(1),
  turn: z.number().int().min(0).optional(),
  type: z.string().min(1).max(64).optional(),
  importance: z.number().min(1).max(5).optional(),
  tags: z.array(z.string()).optional(),
  pinned: z.boolean().optional(),
  characterInstanceId: z.string().optional(),
  chapterId: z.string().optional(),
});

const UpdateMemoryEventBody = z
  .object({
    summary: z.string().min(1).optional(),
    turn: z.number().int().min(0).optional(),
    type: z.string().min(1).max(64).optional(),
    importance: z.number().min(1).max(5).optional(),
    tags: z.array(z.string()).optional(),
    pinned: z.boolean().optional(),
    characterInstanceId: z.string().nullable().optional(),
  })
  .refine(
    (body) =>
      body.summary !== undefined ||
      body.turn !== undefined ||
      body.type !== undefined ||
      body.importance !== undefined ||
      body.tags !== undefined ||
      body.pinned !== undefined ||
      body.characterInstanceId !== undefined,
    { message: "At least one field must be provided to update a memory event" },
  );

const BackfillBody = z.object({
  force: z.boolean().optional(),
});

export interface MemoryEventRouteOptions {
  dataDir?: string;
  manager?: ProviderManager;
}

export const memoryEventRoutes: FastifyPluginAsync<
  MemoryEventRouteOptions
> = async (app, options = {}) => {
  const dataDir = options.dataDir ?? defaultDataDir;
  const manager = options.manager ?? defaultProviderManager;

  app.post("/api/playthroughs/:id/memory-events", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const parsedBody = CreateMemoryEventBody.safeParse(request.body ?? {});
    if (!parsedBody.success) {
      return reply.code(400).send({
        error: `Invalid memory event payload: ${parsedBody.error.issues.map((i) => i.message).join("; ")}`,
      });
    }

    const controller = abortOnClientDisconnect(reply);
    const result = await createMemoryEventAction(
      dataDir,
      params.id,
      parsedBody.data,
      manager.getEmbeddingProvider(),
      controller.signal,
    );
    if (controller.signal.aborted) return;

    if (!result.ok) {
      return reply.code(result.status).send({ error: result.error });
    }
    return reply.code(201).send({ state: result.state, event: result.event });
  });

  app.put(
    "/api/playthroughs/:id/memory-events/:eventId",
    async (request, reply) => {
      const params = z
        .object({ id: z.string(), eventId: z.string() })
        .parse(request.params);
      const parsedBody = UpdateMemoryEventBody.safeParse(request.body ?? {});
      if (!parsedBody.success) {
        return reply.code(400).send({
          error: `Invalid memory event update: ${parsedBody.error.issues.map((i) => i.message).join("; ")}`,
        });
      }

      const controller = abortOnClientDisconnect(reply);
      const result = await updateMemoryEventAction(
        dataDir,
        params.id,
        params.eventId,
        parsedBody.data,
        manager.getEmbeddingProvider(),
        controller.signal,
      );
      if (controller.signal.aborted) return;

      if (!result.ok) {
        return reply.code(result.status).send({ error: result.error });
      }
      return { state: result.state, event: result.event };
    },
  );

  app.delete(
    "/api/playthroughs/:id/memory-events/:eventId",
    async (request, reply) => {
      const params = z
        .object({ id: z.string(), eventId: z.string() })
        .parse(request.params);
      const result = await withPlaythroughLock(dataDir, params.id, () =>
        deleteMemoryEventAction(dataDir, params.id, params.eventId),
      );
      if (!result.ok) {
        return reply.code(result.status).send({ error: result.error });
      }
      return { state: result.state };
    },
  );

  app.post(
    "/api/playthroughs/:id/memory-events/backfill",
    async (request, reply) => {
      const params = z.object({ id: z.string() }).parse(request.params);
      const parsedBody = BackfillBody.safeParse(request.body ?? {});
      if (!parsedBody.success) {
        return reply.code(400).send({
          error: `Invalid backfill payload: ${parsedBody.error.issues.map((i) => i.message).join("; ")}`,
        });
      }

      const controller = abortOnClientDisconnect(reply);
      const result = await backfillMemoryEventsAction(
        dataDir,
        params.id,
        manager.getEmbeddingProvider(),
        {
          force: parsedBody.data.force,
          signal: controller.signal,
        },
      );
      if (controller.signal.aborted) return;

      if (!result.ok) {
        return reply.code(result.status).send({ error: result.error });
      }
      return {
        state: result.state,
        embeddedCount: result.embeddedCount,
        skippedCount: result.skippedCount,
        failedCount: result.failedCount,
        ...(result.error ? { error: result.error } : {}),
      };
    },
  );
};
