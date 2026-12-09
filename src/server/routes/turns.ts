import type { FastifyPluginAsync, FastifyPluginOptions } from "fastify";
import { z } from "zod";
import {
  getPlaythroughRecordAsync,
  mutatePlaythroughAsync,
  withPlaythroughLock,
} from "../store";
import {
  editChatMessage,
  executeTurn,
  hasConcurrentGameplayStateConflict,
  mergeConcurrentPlaythroughEdits,
  retryAssistantTurn,
  revertAction,
  truncateChat,
  type TurnExecution,
} from "../turnActions";
import type { RevertAnchor } from "../../engine/chapterRevert";
import type { Playthrough } from "../../schemas";
import { loadPromptConfig } from "../promptConfigStore";
import {
  NonRetryableHttpError,
  TimeoutError,
} from "../provider/openaiClient";
import type { ProviderManager } from "../providerManager";
import {
  abortOnClientDisconnect,
  dataDir as defaultDataDir,
  loadAppSettings,
  parseRouteBody,
  providerManager as defaultProviderManager,
  settingsDir as defaultSettingsDir,
} from "./helpers";

const TurnBody = z.object({
  playthroughId: z.string(),
  input: z.string(),
  suggestedChoicesEnabled: z.boolean().default(true),
  /** Keep the synthetic user message out of the visible chat (used by the
   *  client's "Continue" flow, which sends a hidden continuation instruction
   *  so the model replies to the player's last visible message). */
  hideUserMessage: z.boolean().default(false),
});

const RetryBody = z.object({
  messageId: z.string(),
  suggestedChoicesEnabled: z.boolean().default(true),
});

const EditMessageBody = z.object({
  content: z.string(),
});

const TruncateBody = z.object({
  messageId: z.string(),
});

/** Where a revert starts. The union is deliberate: "revert to this chapter" and "revert from this
 *  response" are one operation, and the discriminator is the only thing that differs. Exported so
 *  a test can validate the CLIENT's request body against it — a shape mismatch here is a 400 the
 *  UI shows as "Required", which is exactly how the first version of this shipped broken. */
export const RevertBody = z.object({
  anchor: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("chapter"), id: z.string() }),
    z.object({ kind: z.literal("message"), id: z.string() }),
  ]),
});

export type TurnRoutesOptions = FastifyPluginOptions & {
  /** Injectable seam, like every other route plugin: a test points these routes at a temp
   *  directory so nothing it does can reach the real records. */
  dataDir?: string;
  settingsDir?: string;
  manager?: ProviderManager;
};

async function commitTurnExecution(
  dataDir: string,
  playthroughId: string,
  baseline: Playthrough,
  result: TurnExecution,
) {
  return mutatePlaythroughAsync(dataDir, playthroughId, (onDisk) => {
    if (!onDisk) {
      return {
        result: {
          ok: false as const,
          status: 404,
          error: "Playthrough not found",
        },
      };
    }
    if (
      onDisk.turn !== baseline.turn ||
      onDisk.messages.at(-1)?.id !== baseline.messages.at(-1)?.id
    ) {
      return {
        result: {
          ok: false as const,
          status: 409,
          error:
            "Playthrough timeline changed while generating; please retry",
        },
      };
    }
    if (hasConcurrentGameplayStateConflict(onDisk, baseline)) {
      return {
        result: {
          ok: false as const,
          status: 409,
          error:
            "Playthrough state changed while generating; please retry",
        },
      };
    }
    mergeConcurrentPlaythroughEdits(onDisk, result.state, baseline);
    return {
      state: result.state,
      result: { ok: true as const, state: result.state },
    };
  });
}

function formatTurnResponse(result: TurnExecution, state: Playthrough) {
  return {
    narrative: result.narrative,
    choices: result.choices,
    state,
    applied: result.applied,
    rejected: result.rejected,
    warnings: result.warnings,
    tokenUsage: result.tokenUsage,
    rawInput: result.rawInput,
    rawOutput: result.rawOutput,
    finishReason: result.finishReason,
  };
}

export const turnRoutes: FastifyPluginAsync<TurnRoutesOptions> = async (
  app,
  options = {},
) => {
  const dataDir = options.dataDir ?? defaultDataDir;
  const settingsDir = options.settingsDir ?? defaultSettingsDir;
  const providerManager = options.manager ?? defaultProviderManager;

  app.post("/api/turn", async (request, reply) => {
    const body = parseRouteBody(
      TurnBody,
      request.body ?? {},
      reply,
      "turn request",
    );
    if (!body) return;
    const playthrough = await getPlaythroughRecordAsync(
      dataDir,
      body.playthroughId,
    );

    if (!playthrough)
      return reply.code(404).send({ error: "Playthrough not found" });

    const controller = abortOnClientDisconnect(reply);

    let result: TurnExecution;
    try {
      result = await executeTurn(
        playthrough,
        body.input,
        providerManager.getProvider(),
        body.suggestedChoicesEnabled,
        providerManager.getContextWindow(),
        {
          signal: controller.signal,
          hideUserMessage: body.hideUserMessage,
          characterProvider: providerManager.getProvider(
            providerManager.characterTextProviderId() ?? undefined,
          ),
          globalRegexScripts: loadAppSettings(settingsDir).globalRegexScripts,
          embeddingProvider: providerManager.getEmbeddingProvider(),
        },
        loadPromptConfig(settingsDir).promptConfig,
      );
    } catch (error) {
      if (controller.signal.aborted) return;
      throw error;
    }

    if (controller.signal.aborted) return;

    const commitOutcome = await commitTurnExecution(
      dataDir,
      body.playthroughId,
      playthrough,
      result,
    );
    if (!commitOutcome.ok) {
      return reply
        .code(commitOutcome.status)
        .send({ error: commitOutcome.error });
    }

    return formatTurnResponse(result, commitOutcome.state);
  });

  app.post("/api/turn/stream", async (request, reply) => {
    const body = parseRouteBody(
      TurnBody,
      request.body ?? {},
      reply,
      "turn stream request",
    );
    if (!body) return;
    const playthrough = await getPlaythroughRecordAsync(
      dataDir,
      body.playthroughId,
    );
    if (!playthrough) {
      return reply.code(404).send({ error: "Playthrough not found" });
    }

    const provider = providerManager.getProvider();
    const contextWindow = providerManager.getContextWindow();
    const characterProvider = providerManager.getProvider(
      providerManager.characterTextProviderId() ?? undefined,
    );
    const embeddingProvider = providerManager.getEmbeddingProvider();
    const globalRegexScripts = loadAppSettings(settingsDir).globalRegexScripts;
    const promptConfig = loadPromptConfig(settingsDir).promptConfig;

    const controller = abortOnClientDisconnect(reply);
    const sseHeaders: Record<string, string | number | string[]> = {};
    for (const [key, value] of Object.entries(reply.getHeaders())) {
      if (value !== undefined) {
        sseHeaders[key] = value;
      }
    }
    sseHeaders["Content-Type"] = "text/event-stream; charset=utf-8";
    sseHeaders["Cache-Control"] = "no-cache, no-transform";
    sseHeaders.Connection = "keep-alive";
    sseHeaders["X-Accel-Buffering"] = "no";

    reply.hijack();
    reply.raw.writeHead(200, sseHeaders);
    reply.raw.flushHeaders?.();

    const sendEvent = (event: string, payload: unknown) => {
      if (reply.raw.writableEnded || reply.raw.destroyed) return;
      reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
    };

    try {
      const result = await executeTurn(
        playthrough,
        body.input,
        provider,
        body.suggestedChoicesEnabled,
        contextWindow,
        {
          signal: controller.signal,
          hideUserMessage: body.hideUserMessage,
          characterProvider,
          globalRegexScripts,
          embeddingProvider,
          onStreamEvent: (streamEvent) => {
            if (controller.signal.aborted) return;
            if (streamEvent.type === "thinking") {
              sendEvent("thinking", {});
            } else {
              sendEvent("narrative", { delta: streamEvent.delta });
            }
          },
        },
        promptConfig,
      );

      if (controller.signal.aborted) return;

      const commitOutcome = await commitTurnExecution(
        dataDir,
        body.playthroughId,
        playthrough,
        result,
      );

      if (controller.signal.aborted) return;

      if (!commitOutcome.ok) {
        sendEvent("error", {
          error: commitOutcome.error,
          status: commitOutcome.status,
        });
        return;
      }

      sendEvent("done", formatTurnResponse(result, commitOutcome.state));
    } catch (error) {
      if (controller.signal.aborted) return;
      const status =
        error instanceof TimeoutError
          ? 504
          : error instanceof NonRetryableHttpError
            ? error.status
            : 502;
      const message = error instanceof Error ? error.message : String(error);
      sendEvent("error", { error: message, status });
    } finally {
      if (!reply.raw.writableEnded) {
        reply.raw.end();
      }
    }
  });

  app.post("/api/playthroughs/:id/retry", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const body = parseRouteBody(
      RetryBody,
      request.body ?? {},
      reply,
      "retry request",
    );
    if (!body) return;
    const controller = abortOnClientDisconnect(reply);

    const result = await retryAssistantTurn(
      dataDir,
      params.id,
      body.messageId,
      providerManager.getProvider(),
      body.suggestedChoicesEnabled,
      providerManager.getContextWindow(),
      controller.signal,
      loadPromptConfig(settingsDir).promptConfig,
      undefined,
      providerManager.getProvider(
        providerManager.characterTextProviderId() ?? undefined,
      ),
      loadAppSettings(settingsDir).globalRegexScripts,
      providerManager.getEmbeddingProvider(),
    );

    if (controller.signal.aborted) return;

    if (!result.ok)
      return reply.code(result.status).send({ error: result.error });

    return formatTurnResponse(result, result.state);
  });

  app.put(
    "/api/playthroughs/:id/messages/:messageId",
    async (request, reply) => {
      const params = z
        .object({ id: z.string(), messageId: z.string() })
        .parse(request.params);
      const body = parseRouteBody(
        EditMessageBody,
        request.body ?? {},
        reply,
        "message edit request",
      );
      if (!body) return;

      const result = await withPlaythroughLock(dataDir, params.id, () =>
        editChatMessage(dataDir, params.id, params.messageId, body.content),
      );

      if (!result.ok)
        return reply.code(result.status).send({ error: result.error });
      return result.state;
    },
  );

  app.post("/api/playthroughs/:id/truncate", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const body = parseRouteBody(
      TruncateBody,
      request.body ?? {},
      reply,
      "truncate request",
    );
    if (!body) return;

    const result = await withPlaythroughLock(dataDir, params.id, () =>
      truncateChat(dataDir, params.id, body.messageId),
    );

    if (!result.ok)
      return reply.code(result.status).send({ error: result.error });
    return result.state;
  });

  /** Reverts to an archived chapter or an archived response. Nothing generates, so there is no
   *  provider to resolve and no partial failure to clean up: the state comes back whole. */
  app.post("/api/playthroughs/:id/revert", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const body = parseRouteBody(
      RevertBody,
      request.body ?? {},
      reply,
      "revert request",
    );
    if (!body) return;

    const { kind, id } = body.anchor;
    // The wire shape is one generic `id`; the engine's anchor is two distinct fields, so the
    // discriminator is mapped here and nowhere else.
    const anchor: RevertAnchor =
      kind === "chapter"
        ? { kind: "chapter", chapterId: id }
        : { kind: "message", messageId: id };
    const result = await withPlaythroughLock(dataDir, params.id, () =>
      revertAction(dataDir, params.id, anchor),
    );

    if (!result.ok)
      return reply.code(result.status).send({ error: result.error });
    return result.state;
  });
};
