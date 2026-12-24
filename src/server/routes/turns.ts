import type {
  FastifyPluginAsync,
  FastifyPluginOptions,
  FastifyReply,
} from "fastify";
import { z } from "zod";
import {
  getLorebook,
  getPlaythroughRecordAsync,
  getScenario,
  withPlaythroughLock,
} from "../store";
import {
  commitPlaythroughTwoPhase,
  defaultImagesDir,
  editChatMessage,
  executeTurn,
  insertManualMessage,
  retryAssistantTurn,
  revertAction,
  selectHeadSwipeAction,
  truncateChat,
  validateRetryTarget,
  type TurnExecution,
} from "../turnActions";
import { hasNonActiveSwipeImages } from "../../engine/engine";
import { sweepOrphansInDataDir } from "../imageStore";
import type { RevertAnchor } from "../../engine/chapterRevert";
import type { Playthrough } from "../../schemas";
import { resolvePlaythroughPromptConfig } from "../promptConfigStore";
import {
  NonRetryableHttpError,
  TimeoutError,
} from "../provider/openaiClient";
import { impersonatePlayerTurn } from "../provider/impersonate";
import type { TurnStreamEvent } from "../provider";
import { resolveConnectionConfig } from "../providerConfig";
import type { ProviderManager } from "../providerManager";
import {
  abortOnClientDisconnect,
  dataDir as defaultDataDir,
  loadAppSettings,
  parseRouteBody,
  providerManager as defaultProviderManager,
  resolveStoryMeteringConfig,
  sendAiRouteError,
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
  /** Optional one-shot `[OOC]` director note injected for this turn's prompt
   *  only — never persisted into messages, snapshots, or story export. */
  oocDirective: z.string().max(4000).optional(),
});

const ImpersonateBody = z.object({
  guidance: z.string().max(4000).optional(),
});

const ManualMessageBody = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.string(),
});

const RetryBody = z.object({
  messageId: z.string(),
  suggestedChoicesEnabled: z.boolean().default(true),
  mode: z.enum(["swipe", "replace"]).optional(),
});

const SwipeBody = z.object({
  messageId: z.string().min(1),
  index: z.number().int().min(0),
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
  imagesDir?: string;
  lorebooksDir?: string;
  scenariosDir?: string;
  settingsDir?: string;
  manager?: ProviderManager;
};

async function commitTurnExecution(
  dataDir: string,
  playthroughId: string,
  baseline: Playthrough,
  result: TurnExecution,
  imagesDir?: string,
) {
  const commitOutcome = await commitPlaythroughTwoPhase(
    dataDir,
    playthroughId,
    baseline,
    result.state,
    "generating",
  );
  if (commitOutcome.ok && hasNonActiveSwipeImages(baseline)) {
    try {
      sweepOrphansInDataDir(dataDir, imagesDir ?? defaultImagesDir(dataDir));
    } catch {
      /* best-effort orphan sweep after committing head swipe */
    }
  }
  return commitOutcome;
}

/** Shared SSE hijack/header/frame/error runner used by `/api/turn/stream` and
 *  `/api/playthroughs/:id/retry/stream` so SSE wire behavior never drifts. */
async function runSseTurnStream(
  reply: FastifyReply,
  controller: AbortController,
  run: (
    onStreamEvent: (streamEvent: TurnStreamEvent) => void,
    sendEvent: (event: string, payload: unknown) => void,
  ) => Promise<void>,
): Promise<void> {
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

  const onStreamEvent = (streamEvent: TurnStreamEvent) => {
    if (controller.signal.aborted) return;
    if (streamEvent.type === "thinking") {
      sendEvent("thinking", {});
    } else {
      sendEvent("narrative", { delta: streamEvent.delta });
    }
  };

  try {
    await run(onStreamEvent, sendEvent);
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
  const imagesDir = options.imagesDir;
  const lorebooksDir = options.lorebooksDir;
  const scenariosDir = options.scenariosDir;
  const settingsDir = options.settingsDir ?? defaultSettingsDir;
  const providerManager = options.manager ?? defaultProviderManager;
  const getLorebookLookup = lorebooksDir
    ? (id: string) => getLorebook(id, lorebooksDir)
    : undefined;
  const getScenarioLookup = scenariosDir
    ? (id: string) => getScenario(id, scenariosDir)
    : undefined;

  function resolveTurnProviders(playthrough: Playthrough) {
    const bundle =
      typeof providerManager.resolveStoryTurnBundle === "function"
        ? providerManager.resolveStoryTurnBundle(playthrough.textProviderId)
        : null;
    const provider =
      bundle?.provider ??
      (typeof providerManager.getPlaythroughProvider === "function"
        ? providerManager.getPlaythroughProvider(playthrough.textProviderId)
        : providerManager.getProvider(playthrough.textProviderId ?? undefined));
    const metering = resolveStoryMeteringConfig(
      providerManager,
      playthrough.textProviderId,
      bundle ? bundle.config : undefined,
    );
    const characterProvider =
      bundle?.characterProvider ??
      (typeof providerManager.resolvePlaythroughTaskProvider === "function"
        ? providerManager.resolvePlaythroughTaskProvider(
            "character",
            playthrough.textProviderId,
          )
        : providerManager.getProvider(
            providerManager.characterTextProviderId() ?? undefined,
          ));
    const promptConfig = resolvePlaythroughPromptConfig(
      settingsDir,
      playthrough.presetId,
    ).promptConfig;
    return {
      provider,
      contextWindow: metering.contextWindow,
      reserveOutputTokens: metering.reserveOutputTokens,
      jsonMode: metering.jsonMode,
      calibrationKey: metering.calibrationKey,
      characterProvider,
      promptConfig,
    };
  }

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

    const {
      provider,
      contextWindow,
      reserveOutputTokens,
      jsonMode,
      calibrationKey,
      characterProvider,
      promptConfig,
    } = resolveTurnProviders(playthrough);
    const controller = abortOnClientDisconnect(reply);
    const oocDirective = body.oocDirective?.trim() || undefined;

    let result: TurnExecution;
    try {
      result = await executeTurn(
        playthrough,
        body.input,
        provider,
        body.suggestedChoicesEnabled,
        contextWindow,
        {
          signal: controller.signal,
          hideUserMessage: body.hideUserMessage,
          ...(oocDirective ? { oocDirective } : {}),
          characterProvider,
          globalRegexScripts: loadAppSettings(settingsDir).globalRegexScripts,
          embeddingProvider: providerManager.getEmbeddingProvider(),
          ...(getLorebookLookup ? { getLorebook: getLorebookLookup } : {}),
          ...(getScenarioLookup ? { getScenario: getScenarioLookup } : {}),
          ...(reserveOutputTokens !== undefined
            ? { reserveOutputTokens }
            : {}),
          ...(jsonMode !== undefined ? { jsonMode } : {}),
          ...(calibrationKey ? { calibrationKey } : {}),
        },
        promptConfig,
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
      imagesDir,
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

    const {
      provider,
      contextWindow,
      reserveOutputTokens,
      jsonMode,
      calibrationKey,
      characterProvider,
      promptConfig,
    } = resolveTurnProviders(playthrough);
    const embeddingProvider = providerManager.getEmbeddingProvider();
    const globalRegexScripts = loadAppSettings(settingsDir).globalRegexScripts;

    const controller = abortOnClientDisconnect(reply);
    const oocDirective = body.oocDirective?.trim() || undefined;
    await runSseTurnStream(reply, controller, async (onStreamEvent, sendEvent) => {
      const result = await executeTurn(
        playthrough,
        body.input,
        provider,
        body.suggestedChoicesEnabled,
        contextWindow,
        {
          signal: controller.signal,
          hideUserMessage: body.hideUserMessage,
          ...(oocDirective ? { oocDirective } : {}),
          characterProvider,
          globalRegexScripts,
          embeddingProvider,
          ...(getLorebookLookup ? { getLorebook: getLorebookLookup } : {}),
          ...(getScenarioLookup ? { getScenario: getScenarioLookup } : {}),
          ...(reserveOutputTokens !== undefined
            ? { reserveOutputTokens }
            : {}),
          ...(jsonMode !== undefined ? { jsonMode } : {}),
          ...(calibrationKey ? { calibrationKey } : {}),
          onStreamEvent,
        },
        promptConfig,
      );

      if (controller.signal.aborted) return;

      const commitOutcome = await commitTurnExecution(
        dataDir,
        body.playthroughId,
        playthrough,
        result,
        imagesDir,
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
    });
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
    const playthrough = await getPlaythroughRecordAsync(dataDir, params.id);
    if (!playthrough) {
      return reply.code(404).send({ error: "Playthrough not found" });
    }
    const validated = validateRetryTarget(playthrough, body.messageId);
    if (!validated.ok) {
      return reply.code(validated.status).send({ error: validated.error });
    }

    const {
      provider,
      contextWindow,
      reserveOutputTokens,
      jsonMode,
      calibrationKey,
      characterProvider,
      promptConfig,
    } = resolveTurnProviders(playthrough);
    const controller = abortOnClientDisconnect(reply);

    const result = await retryAssistantTurn(
      dataDir,
      params.id,
      body.messageId,
      provider,
      body.suggestedChoicesEnabled,
      contextWindow,
      controller.signal,
      promptConfig,
      imagesDir,
      characterProvider,
      loadAppSettings(settingsDir).globalRegexScripts,
      providerManager.getEmbeddingProvider(),
      getLorebookLookup,
      {
        mode: body.mode ?? "replace",
        reserveOutputTokens,
        ...(getScenarioLookup ? { getScenario: getScenarioLookup } : {}),
        ...(jsonMode !== undefined ? { jsonMode } : {}),
        ...(calibrationKey ? { calibrationKey } : {}),
        preloaded: {
          playthrough,
          validated: validated.target,
        },
      },
    );

    if (controller.signal.aborted) return;

    if (!result.ok)
      return reply.code(result.status).send({ error: result.error });

    return formatTurnResponse(result, result.state);
  });

  app.post("/api/playthroughs/:id/retry/stream", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const body = parseRouteBody(
      RetryBody,
      request.body ?? {},
      reply,
      "retry stream request",
    );
    if (!body) return;

    const playthrough = await getPlaythroughRecordAsync(dataDir, params.id);
    if (!playthrough) {
      return reply.code(404).send({ error: "Playthrough not found" });
    }

    const validated = validateRetryTarget(playthrough, body.messageId);
    if (!validated.ok) {
      return reply.code(validated.status).send({ error: validated.error });
    }

    const resolvedMode =
      body.mode ?? (validated.target.isHead ? "swipe" : "replace");

    const {
      provider,
      contextWindow,
      reserveOutputTokens,
      jsonMode,
      calibrationKey,
      characterProvider,
      promptConfig,
    } = resolveTurnProviders(playthrough);
    const embeddingProvider = providerManager.getEmbeddingProvider();
    const globalRegexScripts = loadAppSettings(settingsDir).globalRegexScripts;

    const controller = abortOnClientDisconnect(reply);
    await runSseTurnStream(reply, controller, async (onStreamEvent, sendEvent) => {
      const result = await retryAssistantTurn(
        dataDir,
        params.id,
        body.messageId,
        provider,
        body.suggestedChoicesEnabled,
        contextWindow,
        controller.signal,
        promptConfig,
        imagesDir,
        characterProvider,
        globalRegexScripts,
        embeddingProvider,
        getLorebookLookup,
        {
          mode: resolvedMode,
          onStreamEvent,
          ...(getScenarioLookup ? { getScenario: getScenarioLookup } : {}),
          ...(reserveOutputTokens !== undefined
            ? { reserveOutputTokens }
            : {}),
          ...(jsonMode !== undefined ? { jsonMode } : {}),
          ...(calibrationKey ? { calibrationKey } : {}),
          preloaded: {
            playthrough,
            validated: validated.target,
          },
        },
      );

      if (controller.signal.aborted) return;

      if (!result.ok) {
        sendEvent("error", { error: result.error, status: result.status });
        return;
      }

      sendEvent("done", formatTurnResponse(result, result.state));
    });
  });

  app.post("/api/playthroughs/:id/swipe", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const body = parseRouteBody(
      SwipeBody,
      request.body ?? {},
      reply,
      "swipe request",
    );
    if (!body) return;

    const result = await selectHeadSwipeAction(
      dataDir,
      params.id,
      body.messageId,
      body.index,
    );
    if (!result.ok) {
      return reply.code(result.status).send({ error: result.error });
    }
    return {
      state: result.state,
      ...(result.choices ? { choices: result.choices } : {}),
    };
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

  app.post("/api/playthroughs/:id/impersonate", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const body = parseRouteBody(
      ImpersonateBody,
      request.body ?? {},
      reply,
      "impersonate request",
    );
    if (!body) return;

    const playthrough = await getPlaythroughRecordAsync(dataDir, params.id);
    if (!playthrough) {
      return reply.code(404).send({ error: "Playthrough not found" });
    }

    const controller = abortOnClientDisconnect(reply);
    const validPinnedProviderId =
      typeof providerManager.resolvePlaythroughTextProviderId === "function"
        ? providerManager.resolvePlaythroughTextProviderId(
            playthrough.textProviderId,
          )
        : undefined;
    const resolvedConfig =
      validPinnedProviderId &&
      typeof providerManager.getPlaythroughProviderConfig === "function"
        ? providerManager.getPlaythroughProviderConfig(validPinnedProviderId)
        : typeof providerManager.resolveTaskProviderConfig === "function"
          ? providerManager.resolveTaskProviderConfig("generation")
          : typeof providerManager.getPlaythroughProviderConfig === "function"
            ? providerManager.getPlaythroughProviderConfig(
                playthrough.textProviderId,
              )
            : typeof providerManager.textConnection === "function"
              ? (() => {
                  const conn = providerManager.textConnection(
                    playthrough.textProviderId ?? undefined,
                  );
                  return conn ? resolveConnectionConfig(conn) : null;
                })()
              : null;
    const fetchImpl =
      typeof providerManager.getFetchImpl === "function"
        ? providerManager.getFetchImpl()
        : fetch;

    try {
      const result = await impersonatePlayerTurn(
        resolvedConfig,
        {
          playthrough,
          guidance: body.guidance,
          ...(scenariosDir ? { scenariosDir } : {}),
        },
        fetchImpl,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      return result;
    } catch (error) {
      return sendAiRouteError(reply, controller, "Impersonate", error);
    }
  });

  app.post("/api/playthroughs/:id/messages/manual", async (request, reply) => {
    const params = z.object({ id: z.string() }).parse(request.params);
    const body = parseRouteBody(
      ManualMessageBody,
      request.body ?? {},
      reply,
      "manual message request",
    );
    if (!body) return;

    const result = await withPlaythroughLock(dataDir, params.id, () =>
      insertManualMessage(
        dataDir,
        params.id,
        body.role,
        body.content,
        imagesDir,
      ),
    );

    if (!result.ok) {
      return reply.code(result.status).send({ error: result.error });
    }
    return { state: result.state, message: result.message };
  });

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
      truncateChat(dataDir, params.id, body.messageId, imagesDir),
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
      revertAction(dataDir, params.id, anchor, imagesDir),
    );

    if (!result.ok)
      return reply.code(result.status).send({ error: result.error });
    return result.state;
  });
};
