import { createReadStream } from "node:fs";
import { join } from "node:path";
import type { FastifyPluginAsync, FastifyPluginOptions } from "fastify";
import { z } from "zod";
import { DEFAULT_IMAGE_GENERATION_SETTINGS } from "../../engine/imageDefaults";
import type {
  CharacterPortrait,
  ChatMessage,
  GalleryImage,
  ImageGenerationSettings,
  MessageImage,
  Playthrough,
  ProviderConnection,
} from "../../schemas";
import { ImageGenerationSettingsSchema } from "../../schemas";
import {
  A1111_IMAGE_PROMPT_CAP,
  OPENAI_IMAGE_PROMPT_CAP,
  VENICE_IMAGE_PROMPT_CAP,
} from "../imageProvider";
import { clampChars } from "../imageProvider/shared";
import {
  clearImageProgress,
  publishImageProgress,
  readImageProgress,
} from "../imageProgress";
import {
  imageFilePath,
  mimeForFile,
  pinPendingImage,
  saveImageBytes,
  sweepOrphansInDataDir,
  sweepOrphansWithStats,
  unpinPendingImage,
  IMAGES_DIR,
} from "../imageStore";
import { transcodeToWebp } from "../imageTranscode";
import type { ProviderManager } from "../providerManager";
import {
  buildCharacterPortraitPromptContext,
  buildImageCastBlock,
  buildImageHistoryBlock,
  buildImageStateBlock,
  previousWriterAnswer,
} from "../provider/imageContext";
import type { ImagePromptInput } from "../provider/imagePrompt";
import { generateImagePrompt } from "../provider/imagePrompt";
import {
  cleanupBackupFiles,
  computeStorageBreakdown,
  getPlaythroughRecord,
  getPlaythroughRecordAsync,
  linkOrCopyFile,
  mutatePlaythroughAsync,
  playthroughImagesDir,
} from "../store";
import { loadPromptConfig } from "../promptConfigStore";
import {
  abortOnClientDisconnect,
  dataDir as defaultDataDir,
  settingsDir as defaultSettingsDir,
  providerManager,
} from "./helpers";

/** Injectable seams (all defaulted) so the routes can be exercised against a
 *  temp data directory with a stub fetch — no test may touch the real store. */
export type ImageRoutesOptions = FastifyPluginOptions & {
  dataDir?: string;
  imagesDir?: string;
  settingsDir?: string;
  charactersDir?: string;
  personasDir?: string;
  lorebooksDir?: string;
  manager?: ProviderManager;
  fetchImpl?: typeof fetch;
};

const GenerateImageBody = z.object({
  imageProviderId: z.string().optional(),
  promptOverride: z.string().optional(),
  negativeOverride: z.string().optional(),
  seed: z.number().int().optional(),
  /** The text provider's measured time, echoed back by the client when the
   *  prompt was already written (the review-modal path runs the dry call, so
   *  this request makes no text call of its own and has nothing to measure). */
  promptDurationMs: z.number().int().nonnegative().optional(),
  /** The prompt call's own answer, echoed back for the same reason: on the review
   *  path no text call runs here, so the only way the ref can carry what the writer
   *  wrote is for the client to hand it over. */
  writerPrompt: z.string().optional(),
  writerNegative: z.string().optional(),
  /** The prompt call's raw request and response bodies, echoed back by the
   *  client when the dry run already ran the text call (so the stored ref can
   *  still show the `prompt call` disclosure even on the reviewed path). */
  promptRequest: z.string().optional(),
  promptResponse: z.string().optional(),
  /** The RE-SEND path: a request body to send verbatim instead of composing one.
   *  The client hands back a body it stored on an image (or a hand-edited version
   *  of it), and this request makes no text call and applies no clamping — what
   *  is sent is what the user saw. Sending this AND a prompt override is a 400:
   *  both are authoritative, so one of them has to be the source. */
  rawRequest: z.string().optional(),
  /** The image this generation REPLACES, dropped from the message in the same
   *  write that appends the new one (see the handler). */
  replaceFile: z.string().optional(),
});

const MessageParams = z.object({ id: z.string(), messageId: z.string() });
const CharacterParams = z.object({ id: z.string(), characterId: z.string() });

const GeneratePortraitBody = GenerateImageBody.extend({
  note: z.string().optional(),
  includeStoryContext: z.boolean().optional(),
});

/** Syncs a character's portrait state (`avatarFile` and `avatars`) onto the
 *  playthrough's current HEAD snapshot (and, when `fromTurn` is supplied by a
 *  background portrait generation that started at `fromTurn`, any turn snapshots
 *  with `snap.turn >= fromTurn`), without touching earlier turn snapshots
 *  (`snap.turn < fromTurn`). That way, generating a portrait at Turn T—even if
 *  the user continues playing to Turn T+1 while it renders in the background—is
 *  preserved on Turn T..T+N snapshots while branching at Turn 1..T-1 restores
 *  the earlier portrait state. */
function syncHeadSnapshotCharacterPortraits(
  playthrough: Playthrough,
  characterId: string,
  avatarFile: string | undefined,
  avatars: CharacterPortrait[] | undefined,
  fromTurn?: number,
): void {
  const snapshots = playthrough.snapshots;
  if (!snapshots) return;

  const applyToSnapChar = (snapChar: Playthrough["characters"][number]) => {
    if (avatarFile) snapChar.avatarFile = avatarFile;
    else delete snapChar.avatarFile;
    if (avatars && avatars.length > 0) {
      snapChar.avatars = structuredClone(avatars);
    } else {
      delete snapChar.avatars;
    }
  };

  if (fromTurn !== undefined) {
    let matchedAny = false;
    for (const snap of Object.values(snapshots)) {
      if (snap.turn >= fromTurn) {
        matchedAny = true;
        const snapChar = snap.characters.find((c) => c.id === characterId);
        if (snapChar) applyToSnapChar(snapChar);
      }
    }
    if (matchedAny) return;
  }

  for (let i = playthrough.messages.length - 1; i >= 0; i -= 1) {
    const msgId = playthrough.messages[i].id;
    const snap = snapshots[msgId];
    if (!snap) continue;
    const snapChar = snap.characters.find((c) => c.id === characterId);
    if (snapChar) applyToSnapChar(snapChar);
    break;
  }
}

/** The endpoint's hard prompt cap, per dialect. Applied to the COMPOSED text so
 *  a long prefix or a long user edit can never 400 the image call.
 *
 *  a1111 is the odd one out: the WebUI publishes NO prompt cap — it chunks at 75
 *  CLIP tokens and simply weights everything past the first chunk less — so
 *  trimming here would silently delete the tail tags the user was explicitly
 *  warned about in the review modal instead. `A1111_IMAGE_PROMPT_CAP` is a
 *  runaway-string ceiling, not a trim. */
function dialectPromptCap(conn: ProviderConnection): number {
  const apiStyle = conn.apiStyle ?? "openai";
  if (apiStyle === "a1111") return A1111_IMAGE_PROMPT_CAP;
  return apiStyle === "venice"
    ? VENICE_IMAGE_PROMPT_CAP
    : OPENAI_IMAGE_PROMPT_CAP;
}

/** Clamp to BOTH the preset's soft limit and the dialect's hard cap, ignoring a
 *  0 limit (the schema allows it and it reads as "unlimited"). This is the
 *  PROMPT's budget: a model-written tag list the preset sizes. */
function composedLimit(
  settings: ImageGenerationSettings,
  conn: ProviderConnection,
): number {
  return settings.promptCharacterLimit > 0
    ? Math.min(settings.promptCharacterLimit, dialectPromptCap(conn))
    : dialectPromptCap(conn);
}

/** The NEGATIVE has its own ceiling: the dialect's hard cap ALONE. It is a fixed
 *  list BobbinLoom ships (plus, rarely, the model's volunteered extra), not a
 *  tag list the preset sizes — so the preset's `promptCharacterLimit` must never
 *  cut it. Reuses `dialectPromptCap`, so there is one cap source, not two. */
function clampNegative(text: string, conn: ProviderConnection): string {
  return clampChars(text, dialectPromptCap(conn));
}

/** The clamped text plus whether clamping actually cut anything. The cut happens
 *  at the END of the text — where the tag list's action and physical-state tags
 *  live — so the dry-run route warns when it bites. */
function clampComposed(
  text: string,
  settings: ImageGenerationSettings,
  conn: ProviderConnection,
): { text: string; truncated: boolean } {
  const clamped = clampChars(text, composedLimit(settings, conn));
  return { text: clamped, truncated: clamped.length < text.length };
}

/** The global image prompt settings. Sourced from the single global prompt
 *  config (there is no per-playthrough snapshot anymore); a config that carries
 *  no block falls back to the shipped defaults. Parsed (not just copied) so a
 *  partial block always comes back complete. */
function resolveImageSettings(
  imageGeneration: ImageGenerationSettings | undefined,
): ImageGenerationSettings {
  if (imageGeneration)
    return ImageGenerationSettingsSchema.parse(imageGeneration);
  return { ...DEFAULT_IMAGE_GENERATION_SETTINGS };
}

/** The stored prompt-call response is capped: a verbose reasoning model can
 *  return tens of thousands of characters and the playthrough record is not the
 *  place for them. The marker keeps the truncation honest — the disclosure
 *  shows it rather than pretending the body ended there. */
const PROMPT_RESPONSE_STORE_CHARS = 4000;

function clampStoredPromptResponse(text: string): string {
  return text.length > PROMPT_RESPONSE_STORE_CHARS
    ? `${text.slice(0, PROMPT_RESPONSE_STORE_CHARS)}\n…[truncated]`
    : text;
}

/** The nearest visible user message before `message` — the action the image is
 *  answering. Hidden (state-only) user messages are skipped. Returns the message
 *  rather than its text so the caller can tell whether the history window already
 *  carries it. */
function previousUserMessage(
  playthrough: { messages: ChatMessage[] },
  message: ChatMessage,
): ChatMessage | undefined {
  const index = playthrough.messages.findIndex((m) => m.id === message.id);
  for (let i = index - 1; i >= 0; i -= 1) {
    const candidate = playthrough.messages[i];
    if (candidate.role === "user" && !candidate.hidden) return candidate;
  }
  return undefined;
}

/** A re-sent body as an object, or null when it is not a JSON object.
 *
 *  Strict about the SHAPE, deliberately lenient about the FIELDS: which keys a
 *  dialect accepts is the provider's business, but a body that is not an object
 *  cannot be sent at all (an array or a bare string would be a payload the
 *  provider never asked for), and that is the one thing worth refusing here. */
function parseRawRequestBody(text: string): Record<string, unknown> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    return null;
  return parsed as Record<string, unknown>;
}

/** The prompt side of a re-sent body, read for the stored ref's own metadata:
 *  everything downstream (the caption, the full-screen viewer, the alt text, the
 *  previous-answer reference) reads `image.prompt`, so it has to describe the text
 *  the provider was actually given. No clamping — this path sends the body as it
 *  stands. */
function promptFromRawBody(rawBody: Record<string, unknown>): {
  prompt: string;
  negativePrompt: string;
} {
  const prompt = rawBody.prompt;
  const negative = rawBody.negative_prompt;
  return {
    prompt: typeof prompt === "string" ? prompt : "",
    negativePrompt: typeof negative === "string" ? negative : "",
  };
}

/** Everything the text → image-prompt call is given, built in ONE place: the dry
 *  run and the generate call must send the same context or the review modal stops
 *  being a review of what will actually be sent. */
function buildImagePromptInput(
  playthrough: Playthrough,
  message: ChatMessage,
  settings: ImageGenerationSettings,
): { input: ImagePromptInput; historyMessages: number } {
  const history = buildImageHistoryBlock(
    playthrough,
    message,
    settings.historyMessages,
  );
  const action = previousUserMessage(playthrough, message);
  return {
    input: {
      messageContent: message.content,
      // Inside the window the action is already in the history block, and the same
      // prose twice in one user message is waste — so the explicit block is only for
      // the case the window could not reach back that far.
      previousUserContent:
        action && !history.messageIds.includes(action.id)
          ? action.content
          : undefined,
      history: history.text || undefined,
      // Gated here as well as in the block: with the toggle off the answer is not
      // even read, so nothing downstream can leak it into a request.
      previousAnswer: settings.includePreviousAnswer
        ? previousWriterAnswer(playthrough, message)
        : undefined,
      stateSummary: buildImageStateBlock(playthrough),
      // The mode decides whether the player is described at all: in `scene` mode the
      // frame is not seen through their eyes, so naming them is what put their
      // wardrobe on the character.
      castSummary: buildImageCastBlock(playthrough, settings.instructionMode),
    },
    // What the history block ACTUALLY carried — the dry run reports it, so the
    // modal can say what the writer was given rather than what was configured.
    historyMessages: history.messageIds.length,
  };
}

export const imageRoutes: FastifyPluginAsync<ImageRoutesOptions> = async (
  app,
  options = {},
) => {
  const dataDir = options.dataDir ?? defaultDataDir;
  const imagesDir = options.imagesDir ?? IMAGES_DIR;
  const settingsDir = options.settingsDir ?? defaultSettingsDir;
  const manager = options.manager ?? providerManager;
  const fetchImpl = options.fetchImpl ?? fetch;

  // Live progress for a generation in flight — the client polls this (every
  // ~700 ms) while an a1111 WebUI renders. Always a snapshot, never a wait: a
  // connection with nothing running answers `{active: false}`, which the footer
  // reads as "no readout". Registered above `/api/images/:file`; find-my-way
  // prefers the static segment over the parameter either way, and the order
  // keeps the intent visible.
  app.get("/api/images/progress", async (request, reply) => {
    // `?connectionId=` (empty) and a repeated parameter both mean the same as
    // absent: there is no readout to look up, which is a 400 and not a 500.
    const parsed = z
      .object({ connectionId: z.string().optional() })
      .safeParse(request.query);
    const connectionId = parsed.success
      ? parsed.data.connectionId?.trim()
      : undefined;
    if (!connectionId)
      return reply.code(400).send({ error: "connectionId is required" });
    return reply.send(readImageProgress(connectionId));
  });

  // Content-addressed read: the file name IS the hash, so an immutable cache
  // header is safe. The name is validated before any filesystem call.
  app.get("/api/images/:file", async (request, reply) => {
    const { file } = z.object({ file: z.string() }).parse(request.params);
    const path = imageFilePath(file, imagesDir, dataDir);
    if (!path) return reply.code(404).send({ error: "Image not found" });
    reply.header("Cache-Control", "public, max-age=31536000, immutable");
    return reply.type(mimeForFile(file)).send(createReadStream(path));
  });

  // Dry run: compose the prompt without generating — powers the preview modal.
  // Runs the text side call exactly once and persists nothing.
  app.post(
    "/api/playthroughs/:id/messages/:messageId/image/prompt",
    async (request, reply) => {
      const params = MessageParams.parse(request.params);
      const body = GenerateImageBody.parse(request.body ?? {});
      const playthrough = getPlaythroughRecord(dataDir, params.id);
      if (!playthrough)
        return reply.code(404).send({ error: "Playthrough not found" });

      const message = playthrough.messages.find(
        (m) => m.id === params.messageId,
      );
      if (!message) return reply.code(404).send({ error: "Message not found" });
      if (message.role !== "assistant")
        return reply
          .code(400)
          .send({ error: "Images attach to assistant messages only" });

      const imageConn = manager.imageConnection(body.imageProviderId);
      if (!imageConn)
        return reply.code(400).send({
          error:
            "No image provider configured — add one in Settings → Provider → Images.",
        });

      const promptConfig = manager.resolveImagePromptConfig(imageConn);
      if (!promptConfig)
        return reply.code(400).send({
          error: "No text provider available to write the image prompt.",
        });

      const settings = resolveImageSettings(
        loadPromptConfig(settingsDir).promptConfig.imageGeneration,
      );
      const controller = abortOnClientDisconnect(reply);

      let prompt: string;
      let negativePrompt: string;
      let warnings: string[];
      let promptTruncated: boolean;
      let promptDurationMs: number;
      let writerPrompt: string;
      let writerNegative: string;
      let promptRequest: string;
      let promptResponse: string;
      const promptContext = buildImagePromptInput(
        playthrough,
        message,
        settings,
      );
      try {
        const result = await generateImagePrompt(
          promptConfig,
          settings,
          promptContext.input,
          fetchImpl,
          controller.signal,
        );
        prompt = result.prompt;
        negativePrompt = result.negativePrompt;
        warnings = result.warnings;
        promptTruncated = result.promptTruncated;
        promptDurationMs = result.durationMs;
        // The model's own answer, echoed back by the modal so the generate call that
        // makes no text call of its own can still store what the writer wrote.
        writerPrompt = result.writerPrompt;
        writerNegative = result.writerNegative;
        promptRequest = result.rawInput;
        promptResponse = clampStoredPromptResponse(result.rawOutput);
      } catch (error) {
        if (controller.signal.aborted) return;
        const reason =
          error instanceof Error
            ? error.message
            : "Image prompt generation failed";
        return reply.code(502).send({ error: reason });
      }
      if (controller.signal.aborted) return;

      // Clamp to the dialect cap here too, so what the modal shows is byte-for-byte
      // what the generate call will send. The PROMPT keeps the preset's soft limit;
      // the NEGATIVE is a fixed shipped list and answers to the dialect cap alone.
      const composedPrompt = clampComposed(prompt, settings, imageConn);
      const composedNegative = clampNegative(negativePrompt, imageConn);
      // The cut happens at the END of the text, which is exactly where the tag
      // list's action and physical-state tags live — say so before the image call
      // is paid for. The prompt side call clamps to the preset limit first, so
      // both cuts are reported (a ceiling hit anywhere is a ceiling hit).
      if (promptTruncated || composedPrompt.truncated) {
        warnings.push(
          `The composed prompt is longer than the ${composedLimit(settings, imageConn)}-character limit, so it was cut at the end — where the action and physical-state tags sit. Move the essential tags earlier in the list, or raise the character limit on the Image Generation tab.`,
        );
      }
      return {
        prompt: composedPrompt.text,
        negativePrompt: composedNegative,
        // Advisory only — the modal shows these above the editable prompt and the
        // user decides. Never a reason to fail the call.
        warnings,
        // The text provider's half of the result. Carried in the dry-run response
        // so the preview modal can show it AND so the client can hand it back on
        // the generate request that stores the ref.
        promptDurationMs,
        // …and the writer's own answer + raw provenance, which only this call can
        // produce when the generate call reuses the dry-run output.
        writerPrompt,
        writerNegative,
        promptRequest,
        promptResponse,
        // What the writer was actually given, for the modal's context line. The count
        // is what the history block CARRIED, not what the preset asks for — on the
        // first message of a chat they differ.
        context: {
          historyMessages: promptContext.historyMessages,
          instructionMode: settings.instructionMode,
        },
      };
    },
  );

  // Manual sweep: no record change drives this one — the user asked for it, so a
  // failure is REPORTED (500) instead of swallowed like the two best-effort call
  // sites. Returns both removed count and freedBytes.
  app.post("/api/settings/images/sweep", async (request, reply) => {
    try {
      return sweepOrphansWithStats(dataDir, imagesDir);
    } catch (error) {
      const reason =
        error instanceof Error ? error.message : "Image sweep failed";
      return reply.code(500).send({ error: reason });
    }
  });

  // Storage breakdown across playthroughs, images, characters, personas, lorebooks,
  // settings/presets, orphan images, and .bak quarantine files.
  app.get("/api/settings/storage", async (request, reply) => {
    try {
      return computeStorageBreakdown({
        playthroughsDir: dataDir,
        imagesDir: options.imagesDir,
        settingsDir: options.settingsDir,
        charactersDir: options.charactersDir,
        personasDir: options.personasDir,
        lorebooksDir: options.lorebooksDir,
      });
    } catch (error) {
      const reason =
        error instanceof Error
          ? error.message
          : "Failed to compute storage breakdown";
      return reply.code(500).send({ error: reason });
    }
  });

  // Remove all .bak and .bak.<timestamp> backup/quarantine files and folders.
  app.post("/api/settings/storage/cleanup-backups", async (request, reply) => {
    try {
      return cleanupBackupFiles({
        playthroughsDir: dataDir,
        imagesDir: options.imagesDir,
        settingsDir: options.settingsDir,
        charactersDir: options.charactersDir,
        personasDir: options.personasDir,
        lorebooksDir: options.lorebooksDir,
      });
    } catch (error) {
      const reason =
        error instanceof Error ? error.message : "Backup cleanup failed";
      return reply.code(500).send({ error: reason });
    }
  });

  // Replace one image's stored request body — the request editor's Save.
  // Deliberately generates NOTHING: the bytes, the image and the message are all
  // untouched, so a body can be prepared or corrected without spending a render,
  // and the old image stays on screen. The next re-send is what puts it on the
  // wire. `prompt` / `negativePrompt` are left alone on purpose — they describe
  // the image that is actually there, and saving renders nothing.
  app.patch(
    "/api/playthroughs/:id/messages/:messageId/images/:file",
    async (request, reply) => {
      const params = z
        .object({ id: z.string(), messageId: z.string(), file: z.string() })
        .parse(request.params);
      // `safeParse` for the BODY where the rest of this file parses directly: there
      // is no zod error handler on this server (a `.parse()` throw is Fastify's
      // generic 500), and this body is the user's own editing surface — a missing
      // or non-string field is a caller mistake worth a 400 and a sentence, not an
      // internal error. The URL shape above is ours and stays as it is.
      const body = z
        .object({ request: z.string() })
        .safeParse(request.body ?? {});
      if (!body.success) {
        return reply
          .code(400)
          .send({ error: "A request body string is required." });
      }
      // The same shape rule the re-send enforces, for the same reason: the FIELDS
      // are the provider's business, but a body that is not a JSON object cannot be
      // sent later either, and finding that out at Save time is the point.
      const parsed = parseRawRequestBody(body.data.request);
      if (!parsed)
        return reply
          .code(400)
          .send({ error: "The request body must be a JSON object." });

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
          const message = playthrough.messages.find(
            (m) => m.id === params.messageId,
          );
          if (!message) {
            return {
              result: {
                ok: false as const,
                status: 404,
                error: "Message not found",
              },
            };
          }
          // A ref that is not on the message means the client is looking at a stale
          // record (a branch, a replay, another window): reported rather than created.
          const image = (message.images ?? []).find(
            (candidate) => candidate.file === params.file,
          );
          if (!image) {
            return {
              result: {
                ok: false as const,
                status: 404,
                error: "Image not found",
              },
            };
          }

          // Stored the way every other request on the record is: one line, serialized
          // from the parsed object.
          image.request = JSON.stringify(parsed);
          return {
            state: playthrough,
            result: { ok: true as const, playthrough },
          };
        },
      );
      if (!outcome.ok) {
        return reply.code(outcome.status).send({ error: outcome.error });
      }
      return reply.send({ playthrough: outcome.playthrough });
    },
  );

  // Drop one image ref from a message, then sweep the now-unreferenced file.
  // Idempotent: removing a ref that is already gone still returns the record.
  app.delete(
    "/api/playthroughs/:id/messages/:messageId/images/:file",
    async (request, reply) => {
      const params = z
        .object({ id: z.string(), messageId: z.string(), file: z.string() })
        .parse(request.params);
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
          const message = playthrough.messages.find(
            (m) => m.id === params.messageId,
          );
          if (!message) {
            return {
              result: {
                ok: false as const,
                status: 404,
                error: "Message not found",
              },
            };
          }

          // `file` is only ever compared against stored refs (never joined onto a
          // path), and the sweep refuses non-hash names — no traversal surface here.
          const remaining = (message.images ?? []).filter(
            (image) => image.file !== params.file,
          );
          const changed = remaining.length !== (message.images ?? []).length;
          if (changed) {
            if (remaining.length) message.images = remaining;
            else delete message.images;
            // A cover is a SECOND kind of reference to these bytes. When this is the image the card
            // wears and nothing else in the playthrough (another message or the gallery pool) still
            // holds it, the pointer goes in the same write that drops the ref.
            const stillReferenced =
              (playthrough.galleryImages ?? []).some(
                (g) => g.file === params.file,
              ) ||
              playthrough.messages.some((m) =>
                (m.images ?? []).some((img) => img.file === params.file),
              );
            if (!stillReferenced && playthrough.cover?.file === params.file) {
              delete playthrough.cover;
            }
          }
          return {
            ...(changed ? { state: playthrough } : {}),
            result: { ok: true as const, playthrough, changed },
          };
        },
      );
      if (!outcome.ok) {
        return reply.code(outcome.status).send({ error: outcome.error });
      }
      if (outcome.changed) {
        try {
          sweepOrphansInDataDir(dataDir, imagesDir);
        } catch (error) {
          console.warn(
            `[images] orphan sweep after removing an image from ${params.messageId} failed:`,
            error,
          );
        }
      }
      return reply.send({ playthrough: outcome.playthrough });
    },
  );

  // Upload a custom image directly into the playthrough's gallery pool.
  app.post(
    "/api/playthroughs/:id/gallery",
    { bodyLimit: 15 * 1024 * 1024 },
    async (request, reply) => {
      const params = z.object({ id: z.string() }).parse(request.params);
      const parsedBody = z
        .object({
          dataBase64: z.string().min(1),
          fileName: z.string().optional(),
          label: z.string().optional(),
        })
        .safeParse(request.body ?? {});
      if (!parsedBody.success) {
        return reply
          .code(400)
          .send({ error: "A valid base64 image payload is required." });
      }
      const initial = await getPlaythroughRecordAsync(dataDir, params.id);
      if (!initial) {
        return reply.code(404).send({ error: "Playthrough not found" });
      }

      const rawBase64 = parsedBody.data.dataBase64.replace(
        /^data:[^;]+;base64,/,
        "",
      );
      const bytes = Buffer.from(rawBase64, "base64");
      if (!bytes.length) {
        return reply.code(400).send({ error: "Uploaded image is empty." });
      }

      const rawExt =
        parsedBody.data.fileName
          ?.split(".")
          .pop()
          ?.toLowerCase()
          ?.replace(/^jpeg$/, "jpg") || "png";
      const fallbackExt =
        rawExt === "jpg" || rawExt === "webp" ? rawExt : "png";
      const transcoded = await transcodeToWebp(bytes, fallbackExt);

      const cleanLabel = (
        parsedBody.data.label?.trim() ||
        parsedBody.data.fileName?.replace(/\.[^.]+$/, "").trim() ||
        ""
      ).trim();
      const createdAt = new Date().toISOString();

      const pinnedFiles: string[] = [];
      let committed: { playthrough: Playthrough; image: GalleryImage } | null;
      try {
        committed = await mutatePlaythroughAsync(
          dataDir,
          params.id,
          (fresh) => {
            if (!fresh) return { result: null };
            const ptImagesDir = playthroughImagesDir(dataDir, params.id);
            const { file } = saveImageBytes(
              transcoded.bytes,
              transcoded.mime,
              ptImagesDir,
            );
            pinPendingImage(file);
            pinnedFiles.push(file);
            if (options.imagesDir) {
              try {
                linkOrCopyFile(
                  join(ptImagesDir, file),
                  join(options.imagesDir, file),
                );
              } catch {
                /* ignore test-seam mirror failure */
              }
            }
            const entry: GalleryImage = {
              file,
              ...(cleanLabel ? { label: cleanLabel } : {}),
              createdAt,
            };
            const existing = (fresh.galleryImages ?? []).filter(
              (g) => g.file !== file,
            );
            fresh.galleryImages = [...existing, entry];
            return {
              state: fresh,
              result: { playthrough: fresh, image: entry },
            };
          },
        );
      } finally {
        for (const f of pinnedFiles) unpinPendingImage(f);
      }
      if (!committed) {
        return reply.code(404).send({ error: "Playthrough not found" });
      }

      return reply.code(201).send(committed);
    },
  );

  // Delete an image from the playthrough's gallery AND detach it from any messages
  // or cover reference in the playthrough, then sweep unreferenced bytes on disk.
  app.delete("/api/playthroughs/:id/gallery/:file", async (request, reply) => {
    const params = z
      .object({ id: z.string(), file: z.string() })
      .parse(request.params);
    const outcome = await mutatePlaythroughAsync(
      dataDir,
      params.id,
      (playthrough) => {
        if (!playthrough) return { result: null };
        let changed = false;

        if (playthrough.galleryImages) {
          const nextGallery = playthrough.galleryImages.filter(
            (g) => g.file !== params.file,
          );
          if (nextGallery.length !== playthrough.galleryImages.length) {
            changed = true;
            if (nextGallery.length > 0) playthrough.galleryImages = nextGallery;
            else delete playthrough.galleryImages;
          }
        }

        for (const msg of playthrough.messages) {
          if (!msg.images?.length) continue;
          const nextImages = msg.images.filter(
            (img) => img.file !== params.file,
          );
          if (nextImages.length !== msg.images.length) {
            changed = true;
            if (nextImages.length > 0) msg.images = nextImages;
            else delete msg.images;
          }
        }

        if (playthrough.cover?.file === params.file) {
          delete playthrough.cover;
          changed = true;
        }

        return {
          ...(changed ? { state: playthrough } : {}),
          result: { playthrough, changed },
        };
      },
    );
    if (!outcome) {
      return reply.code(404).send({ error: "Playthrough not found" });
    }

    if (outcome.changed) {
      try {
        sweepOrphansInDataDir(dataDir, imagesDir);
      } catch (error) {
        console.warn(
          `[images] orphan sweep after deleting gallery image ${params.file} failed:`,
          error,
        );
      }
    }

    return reply.send({ playthrough: outcome.playthrough });
  });

  // Attach an image (either an existing playthrough/gallery file or a new upload)
  // to any message (user or assistant). When uploading a new image, it is always
  // added to playthrough.galleryImages so Gallery Media reflects every present file.
  app.post(
    "/api/playthroughs/:id/messages/:messageId/images/attach",
    { bodyLimit: 15 * 1024 * 1024 },
    async (request, reply) => {
      const params = MessageParams.parse(request.params);
      const parsedBody = z
        .object({
          file: z.string().optional(),
          dataBase64: z.string().optional(),
          fileName: z.string().optional(),
          label: z.string().optional(),
          useAsCover: z.boolean().optional(),
        })
        .safeParse(request.body ?? {});
      if (!parsedBody.success) {
        return reply
          .code(400)
          .send({ error: "Invalid image attachment request body." });
      }

      const initial = await getPlaythroughRecordAsync(dataDir, params.id);
      if (!initial) {
        return reply.code(404).send({ error: "Playthrough not found" });
      }

      if (!initial.messages.some((m) => m.id === params.messageId)) {
        return reply.code(404).send({ error: "Message not found" });
      }

      const body = parsedBody.data;
      const createdAt = new Date().toISOString();
      const baseLabel = (
        body.label?.trim() ||
        body.fileName?.replace(/\.[^.]+$/, "").trim() ||
        ""
      ).trim();

      let transcodedUpload: { bytes: Buffer; mime: string } | null = null;
      let existingFileRef: string | null = null;

      if (body.dataBase64 && body.dataBase64.trim()) {
        const rawBase64 = body.dataBase64.replace(/^data:[^;]+;base64,/, "");
        const bytes = Buffer.from(rawBase64, "base64");
        if (!bytes.length) {
          return reply.code(400).send({ error: "Uploaded image is empty." });
        }
        const rawExt =
          body.fileName
            ?.split(".")
            .pop()
            ?.toLowerCase()
            ?.replace(/^jpeg$/, "jpg") || "png";
        const fallbackExt =
          rawExt === "jpg" || rawExt === "webp" ? rawExt : "png";
        transcodedUpload = await transcodeToWebp(bytes, fallbackExt);
      } else if (body.file && body.file.trim()) {
        existingFileRef = body.file.trim();
        if (!imageFilePath(existingFileRef, imagesDir, dataDir, params.id)) {
          return reply.code(400).send({ error: "Unknown image file" });
        }
      } else {
        return reply
          .code(400)
          .send({ error: "Provide either file or dataBase64 to attach." });
      }

      const pinnedFiles: string[] = [];
      let outcome:
        | { ok: false; status: number; error: string }
        | { ok: true; playthrough: Playthrough; image: MessageImage };
      try {
        outcome = await mutatePlaythroughAsync(dataDir, params.id, (fresh) => {
          if (!fresh) {
            return {
              result: {
                ok: false as const,
                status: 404,
                error: "Playthrough not found",
              },
            };
          }
          const message = fresh.messages.find(
            (m) => m.id === params.messageId,
          );
          if (!message) {
            return {
              result: {
                ok: false as const,
                status: 404,
                error: "Message not found",
              },
            };
          }

          let targetFile: string;
          let resolvedLabel = baseLabel;

          if (transcodedUpload) {
            const ptImagesDir = playthroughImagesDir(dataDir, params.id);
            const saved = saveImageBytes(
              transcodedUpload.bytes,
              transcodedUpload.mime,
              ptImagesDir,
            );
            targetFile = saved.file;
            pinPendingImage(targetFile);
            pinnedFiles.push(targetFile);
            if (options.imagesDir) {
              try {
                linkOrCopyFile(
                  join(ptImagesDir, targetFile),
                  join(options.imagesDir, targetFile),
                );
              } catch {
                /* ignore test-seam mirror failure */
              }
            }
            const entry: GalleryImage = {
              file: targetFile,
              ...(resolvedLabel ? { label: resolvedLabel } : {}),
              createdAt,
            };
            const existingGallery = (fresh.galleryImages ?? []).filter(
              (g) => g.file !== targetFile,
            );
            fresh.galleryImages = [...existingGallery, entry];
          } else {
            targetFile = existingFileRef!;
            if (!resolvedLabel) {
              const fromGallery = (fresh.galleryImages ?? []).find(
                (g) => g.file === targetFile,
              )?.label;
              let fromMessages: string | undefined;
              for (let i = fresh.messages.length - 1; i >= 0; i -= 1) {
                const match = (fresh.messages[i].images ?? []).find(
                  (img) => img.file === targetFile && img.prompt,
                );
                if (match?.prompt) {
                  fromMessages = match.prompt;
                  break;
                }
              }
              resolvedLabel = fromGallery || fromMessages || "";
            }
          }

          const existingImages = message.images ?? [];
          const alreadyOnMessage = existingImages.find(
            (img) => img.file === targetFile,
          );
          const imageRef: MessageImage = alreadyOnMessage ?? {
            file: targetFile,
            prompt: resolvedLabel,
            providerId: "",
            model: "",
            createdAt,
          };
          if (!alreadyOnMessage) {
            message.images = [...existingImages, imageRef];
          } else if (body.label !== undefined && resolvedLabel) {
            alreadyOnMessage.prompt = resolvedLabel;
          }

          if (body.useAsCover) {
            fresh.cover = {
              file: targetFile,
              updatedAt: createdAt,
            };
          }

          return {
            state: fresh,
            result: { ok: true as const, playthrough: fresh, image: imageRef },
          };
        });
      } finally {
        for (const f of pinnedFiles) unpinPendingImage(f);
      }

      if (!outcome.ok) {
        return reply.code(outcome.status).send({ error: outcome.error });
      }
      return reply.send({
        playthrough: outcome.playthrough,
        image: outcome.image,
      });
    },
  );

  app.post(
    "/api/playthroughs/:id/messages/:messageId/image",
    async (request, reply) => {
      const params = MessageParams.parse(request.params);
      const body = GenerateImageBody.parse(request.body ?? {});
      const playthrough = getPlaythroughRecord(dataDir, params.id);
      if (!playthrough)
        return reply.code(404).send({ error: "Playthrough not found" });

      const message = playthrough.messages.find(
        (m) => m.id === params.messageId,
      );
      if (!message) return reply.code(404).send({ error: "Message not found" });
      if (message.role !== "assistant")
        return reply
          .code(400)
          .send({ error: "Images attach to assistant messages only" });

      const imageConn = manager.imageConnection(body.imageProviderId);
      if (!imageConn)
        return reply.code(400).send({
          error:
            "No image provider configured — add one in Settings → Provider → Images.",
        });

      // The re-send path: the body came from the client, so nothing is composed
      // and no text provider is called. It therefore needs no prompt writer at all
      // — an image connection alone can re-issue a stored request.
      const hasRaw = typeof body.rawRequest === "string";
      if (
        hasRaw &&
        (typeof body.promptOverride === "string" ||
          typeof body.negativeOverride === "string")
      ) {
        return reply.code(400).send({
          error:
            "Send either a raw request body or prompt overrides, not both.",
        });
      }
      let rawBody: Record<string, unknown> | null = null;
      if (hasRaw) {
        rawBody = parseRawRequestBody(body.rawRequest!);
        if (!rawBody)
          return reply
            .code(400)
            .send({ error: "The request body must be a JSON object." });
        // …and it must still have a HOME. A body carries a dialect's fields (and,
        // on a1111, the checkpoint it pinned), so a body whose connection has been
        // deleted is reported rather than aimed at whatever is active now: the
        // fallback above exists for the ordinary path, where the connection knows
        // what to send.
        if (
          body.imageProviderId &&
          !manager.imageConnectionById(body.imageProviderId)
        ) {
          return reply.code(400).send({
            error:
              "The image connection this request body belongs to no longer exists.",
          });
        }
      }

      const promptConfig = manager.resolveImagePromptConfig(imageConn);
      if (!hasRaw && !promptConfig)
        return reply.code(400).send({
          error: "No text provider available to write the image prompt.",
        });

      const settings = resolveImageSettings(
        loadPromptConfig(settingsDir).promptConfig.imageGeneration,
      );
      const controller = abortOnClientDisconnect(reply);
      const imageProvider = manager.getImageProvider(body.imageProviderId);

      // The seed this generation will use: a per-request seed wins, then the
      // connection's own. Neither present (or 0, which Venice documents as "pick
      // one at random") leaves it unset and the provider chooses — and then the
      // ref stores nothing, because a random image is not reproducible anyway.
      const seed = body.seed ?? imageConn.seed;

      // 1) The prompt. SKIPPED only when BOTH overrides are present — that is the
      //    preview-modal path: the user already reviewed (and possibly edited) the
      //    text, so re-running the text model would cost tokens and discard their
      //    edits. One override alone still runs the text call and then replaces
      //    just that side. An override is the FINAL composed text (the modal shows
      //    the composed prompt), so the preset prefix is never applied twice.
      const hasPrompt = typeof body.promptOverride === "string";
      const hasNegative = typeof body.negativeOverride === "string";
      let promptUsed: string;
      let negativeUsed: string;
      // The prompt-writing side call's provenance, when that call actually ran.
      // Undefined on the both-overrides path (no text call was made).
      let promptCall: { request: string; response: string } | undefined;
      // The text provider's measured time. Measured here when this request made
      // the call; taken from the body when the prompt was written earlier (the
      // review-modal path), so the stored ref carries the number either way.
      let promptDurationMs: number | undefined = body.promptDurationMs;
      // The writer's own answer, un-composed — what a LATER image may be handed as a
      // shape reference. On the review path the dry run wrote it and this request
      // makes no text call, so the client echoes it back (exactly like the measured
      // time above); otherwise the call below replaces both with what it just got.
      let writerPrompt: string | undefined = body.writerPrompt
        ? clampStoredPromptResponse(body.writerPrompt)
        : undefined;
      let writerNegative: string | undefined = body.writerNegative
        ? clampStoredPromptResponse(body.writerNegative)
        : undefined;
      if (rawBody) {
        // The re-send path: the body IS the request. No text call, no clamping,
        // and nothing to echo — a re-issued body has no writer's answer behind it,
        // so the ref carries none of the prompt-call provenance below (and the
        // chat's `prompt call` disclosure stays absent, exactly as on the
        // reviewed-prompt path).
        const parsedPrompt = promptFromRawBody(rawBody);
        promptUsed = parsedPrompt.prompt;
        negativeUsed = parsedPrompt.negativePrompt;
        promptDurationMs = undefined;
        writerPrompt = undefined;
        writerNegative = undefined;
      } else if (hasPrompt && hasNegative) {
        promptUsed = clampComposed(
          body.promptOverride!,
          settings,
          imageConn,
        ).text;
        negativeUsed = clampNegative(body.negativeOverride!, imageConn);
        if (body.promptRequest) {
          promptCall = {
            request: body.promptRequest,
            response: body.promptResponse
              ? clampStoredPromptResponse(body.promptResponse)
              : "",
          };
        }
      } else {
        try {
          const written = await generateImagePrompt(
            promptConfig!,
            settings,
            buildImagePromptInput(playthrough, message, settings).input,
            fetchImpl,
            controller.signal,
          );
          promptUsed = clampComposed(
            hasPrompt ? body.promptOverride! : written.prompt,
            settings,
            imageConn,
          ).text;
          negativeUsed = clampNegative(
            hasNegative ? body.negativeOverride! : written.negativePrompt,
            imageConn,
          );
          promptCall = {
            request: written.rawInput,
            response: clampStoredPromptResponse(written.rawOutput),
          };
          promptDurationMs = written.durationMs;
          writerPrompt = written.writerPrompt || undefined;
          writerNegative = written.writerNegative || undefined;
        } catch (error) {
          if (controller.signal.aborted) return;
          const reason =
            error instanceof Error
              ? error.message
              : "Image prompt generation failed";
          return reply.code(502).send({ error: reason });
        }
        if (controller.signal.aborted) return;
      }

      // 2) Generate. `promptUsed`/`negativeUsed` are exactly what is sent here, so
      //    the stored ref and the response agree with what the provider received.
      //    A dialect that can report progress (a1111) publishes it here, keyed by
      //    the CONNECTION — the id the client polls with. The entry is cleared in
      //    the `finally`, so a FAILED render clears it too: a crashed generation
      //    must not leave a permanent phantom progress bar in the user's footer.
      let result;
      try {
        result = await imageProvider.generateImage({
          prompt: promptUsed,
          negativePrompt: negativeUsed || undefined,
          size: imageConn.size,
          aspectRatio: imageConn.aspectRatio,
          seed,
          variants: imageConn.variants,
          safeMode: imageConn.safeMode,
          stylePreset: imageConn.stylePreset,
          hideWatermark: imageConn.hideWatermark,
          // The re-send path. When this is set the adapter builds no body at all
          // and ignores every field above that only feeds its own body
          // construction (size, seed, variants, style preset, safe mode, the
          // checkpoint) — the body carries them itself.
          rawBody: rawBody ?? undefined,
          signal: controller.signal,
          onProgress: (progress) =>
            publishImageProgress(imageConn.id, progress),
        });
      } catch (error) {
        if (controller.signal.aborted) return;
        const reason =
          error instanceof Error ? error.message : "Image generation failed";
        return reply.code(502).send({ error: reason });
      } finally {
        clearImageProgress(imageConn.id);
      }
      if (controller.signal.aborted) return;

      // 3) Transcode returned raster images to WebP for compact storage, persist
      //    the bytes content-addressed, then append the ref(s) to the message.
      //    Every returned variant is kept; `image` is the first one.
      if (!result.images.length)
        return reply
          .code(502)
          .send({ error: "Image provider returned no image data" });
      const createdAt = new Date().toISOString();
      const transcodedImages = await Promise.all(
        result.images.map(async (image) => {
          const fallbackExt =
            image.mime === "image/jpeg"
              ? "jpg"
              : image.mime === "image/webp"
                ? "webp"
                : "png";
          return transcodeToWebp(image.bytes, fallbackExt);
        }),
      );

      const pinnedFiles: string[] = [];
      let commitOutcome:
        | { ok: false; status: number; error: string }
        | { ok: true; playthrough: Playthrough; refs: MessageImage[] };
      try {
        commitOutcome = await mutatePlaythroughAsync(
          dataDir,
          params.id,
          (fresh) => {
            if (!fresh) {
              return {
                result: {
                  ok: false as const,
                  status: 404,
                  error: "Playthrough not found",
                },
              };
            }
            const freshMessage = fresh.messages.find(
              (m) => m.id === params.messageId,
            );
            if (!freshMessage) {
              return {
                result: {
                  ok: false as const,
                  status: 404,
                  error: "Message not found",
                },
              };
            }

            const ptImagesDir = playthroughImagesDir(dataDir, params.id);
            const refs: MessageImage[] = transcodedImages.map((transcoded) => {
              const { file } = saveImageBytes(
                transcoded.bytes,
                transcoded.mime,
                ptImagesDir,
              );
              pinPendingImage(file);
              pinnedFiles.push(file);
              if (options.imagesDir) {
                try {
                  linkOrCopyFile(
                    join(ptImagesDir, file),
                    join(options.imagesDir, file),
                  );
                } catch {
                  /* ignore test-seam mirror failure */
                }
              }
              return {
                file,
                prompt: promptUsed,
                negativePrompt: negativeUsed || undefined,
                providerId: result.providerId,
                model: result.model,
                seed: result.seed,
                durationMs: result.durationMs,
                promptDurationMs,
                ...(writerPrompt
                  ? {
                      writerPrompt,
                      writerNegative: writerNegative || undefined,
                    }
                  : {}),
                request: result.rawRequest,
                ...(promptCall
                  ? {
                      promptRequest: promptCall.request,
                      promptResponse: promptCall.response,
                    }
                  : {}),
                createdAt,
              };
            });

            const existing = freshMessage.images ?? [];
            const kept = body.replaceFile
              ? existing.filter((image) => image.file !== body.replaceFile)
              : existing;
            const next = [...kept, ...refs];
            if (next.length) freshMessage.images = next;
            else delete freshMessage.images;

            return {
              state: fresh,
              result: { ok: true as const, playthrough: fresh, refs },
            };
          },
        );
      } finally {
        for (const f of pinnedFiles) unpinPendingImage(f);
      }

      if (!commitOutcome.ok) {
        return reply
          .code(commitOutcome.status)
          .send({ error: commitOutcome.error });
      }
      const { refs } = commitOutcome;

      if (body.replaceFile) {
        try {
          sweepOrphansInDataDir(dataDir, imagesDir);
        } catch (error) {
          console.warn(
            `[images] orphan sweep after replacing an image on ${params.messageId} failed:`,
            error,
          );
        }
      }

      return reply.send({
        playthrough: commitOutcome.playthrough,
        image: refs[0],
        promptUsed,
        negativeUsed,
        promptDurationMs,
      });
    },
  );

  // Dry run: compose a solo character portrait prompt from their detailed character
  // sheet (and optional pose/expression/background note + optional story context).
  app.post(
    "/api/playthroughs/:id/characters/:characterId/portrait/prompt",
    async (request, reply) => {
      const params = CharacterParams.parse(request.params);
      const body = GeneratePortraitBody.parse(request.body ?? {});
      const playthrough = getPlaythroughRecord(dataDir, params.id);
      if (!playthrough) {
        return reply.code(404).send({ error: "Playthrough not found" });
      }

      const character = playthrough.characters.find(
        (c) => c.id === params.characterId,
      );
      if (!character) {
        return reply.code(404).send({ error: "Character not found" });
      }

      const hasDetailedTemplate =
        Boolean(character.templateId) &&
        playthrough.characterTemplates.some(
          (t) => t.id === character.templateId,
        );
      if (!hasDetailedTemplate) {
        return reply.code(400).send({
          error:
            "Portrait generation is available for detailed characters with a full character sheet only.",
        });
      }

      const imageConn = manager.imageConnection(body.imageProviderId);
      if (!imageConn) {
        return reply.code(400).send({
          error:
            "No image provider configured — add one in Settings → Provider → Images.",
        });
      }

      const promptConfig = manager.resolveImagePromptConfig(imageConn);
      if (!promptConfig) {
        return reply.code(400).send({
          error: "No text provider available to write the image prompt.",
        });
      }

      const settings = resolveImageSettings(
        loadPromptConfig(settingsDir).promptConfig.imageGeneration,
      );
      const controller = abortOnClientDisconnect(reply);
      const promptContext = buildCharacterPortraitPromptContext(
        playthrough,
        character,
        settings,
        {
          note: body.note,
          includeStoryContext: body.includeStoryContext,
        },
      );

      let prompt: string;
      let negativePrompt: string;
      let warnings: string[];
      let promptTruncated: boolean;
      let promptDurationMs: number;
      let writerPrompt: string;
      let writerNegative: string;
      let promptRequest: string;
      let promptResponse: string;
      try {
        const result = await generateImagePrompt(
          promptConfig,
          promptContext.portraitSettings,
          promptContext.input,
          fetchImpl,
          controller.signal,
        );
        prompt = result.prompt;
        negativePrompt = result.negativePrompt;
        warnings = result.warnings;
        promptTruncated = result.promptTruncated;
        promptDurationMs = result.durationMs;
        writerPrompt = result.writerPrompt;
        writerNegative = result.writerNegative;
        promptRequest = result.rawInput;
        promptResponse = clampStoredPromptResponse(result.rawOutput);
      } catch (error) {
        if (controller.signal.aborted) return;
        const reason =
          error instanceof Error
            ? error.message
            : "Character portrait prompt generation failed";
        return reply.code(502).send({ error: reason });
      }
      if (controller.signal.aborted) return;

      const composedPrompt = clampComposed(
        prompt,
        promptContext.portraitSettings,
        imageConn,
      );
      const composedNegative = clampNegative(negativePrompt, imageConn);
      if (promptTruncated || composedPrompt.truncated) {
        warnings.push(
          `The composed prompt is longer than the ${composedLimit(promptContext.portraitSettings, imageConn)}-character limit, so it was cut at the end.`,
        );
      }

      return {
        prompt: composedPrompt.text,
        negativePrompt: composedNegative,
        warnings,
        promptDurationMs,
        writerPrompt,
        writerNegative,
        promptRequest,
        promptResponse,
        context: {
          historyMessages: promptContext.historyMessages,
          instructionMode: "scene" as const,
        },
      };
    },
  );

  // Generate a solo character portrait (Medium Closeup / Chest to Head) and append
  // it to the character's turn-aware portrait history (`character.avatars`), setting
  // it as their active `character.avatarFile`.
  app.post(
    "/api/playthroughs/:id/characters/:characterId/portrait/generate",
    async (request, reply) => {
      const params = CharacterParams.parse(request.params);
      const body = GeneratePortraitBody.parse(request.body ?? {});
      const playthrough = getPlaythroughRecord(dataDir, params.id);
      if (!playthrough) {
        return reply.code(404).send({ error: "Playthrough not found" });
      }

      const character = playthrough.characters.find(
        (c) => c.id === params.characterId,
      );
      if (!character) {
        return reply.code(404).send({ error: "Character not found" });
      }

      const hasDetailedTemplate =
        Boolean(character.templateId) &&
        playthrough.characterTemplates.some(
          (t) => t.id === character.templateId,
        );
      if (!hasDetailedTemplate) {
        return reply.code(400).send({
          error:
            "Portrait generation is available for detailed characters with a full character sheet only.",
        });
      }

      const imageConn = manager.imageConnection(body.imageProviderId);
      if (!imageConn) {
        return reply.code(400).send({
          error:
            "No image provider configured — add one in Settings → Provider → Images.",
        });
      }

      const hasRaw = typeof body.rawRequest === "string";
      if (
        hasRaw &&
        (typeof body.promptOverride === "string" ||
          typeof body.negativeOverride === "string")
      ) {
        return reply.code(400).send({
          error:
            "Send either a raw request body or prompt overrides, not both.",
        });
      }
      let rawBody: Record<string, unknown> | null = null;
      if (hasRaw) {
        rawBody = parseRawRequestBody(body.rawRequest!);
        if (!rawBody) {
          return reply
            .code(400)
            .send({ error: "The request body must be a JSON object." });
        }
        if (
          body.imageProviderId &&
          !manager.imageConnectionById(body.imageProviderId)
        ) {
          return reply.code(400).send({
            error:
              "The image connection this request body belongs to no longer exists.",
          });
        }
      }

      const promptConfig = manager.resolveImagePromptConfig(imageConn);
      if (!hasRaw && !promptConfig) {
        return reply.code(400).send({
          error: "No text provider available to write the image prompt.",
        });
      }

      const settings = resolveImageSettings(
        loadPromptConfig(settingsDir).promptConfig.imageGeneration,
      );
      const controller = abortOnClientDisconnect(reply);
      const imageProvider = manager.getImageProvider(body.imageProviderId);
      const seed = body.seed ?? imageConn.seed;

      const hasPrompt = typeof body.promptOverride === "string";
      const hasNegative = typeof body.negativeOverride === "string";
      let promptUsed: string;
      let negativeUsed: string;
      let promptCall: { request: string; response: string } | undefined;
      let promptDurationMs: number | undefined = body.promptDurationMs;
      let writerPrompt: string | undefined = body.writerPrompt
        ? clampStoredPromptResponse(body.writerPrompt)
        : undefined;
      let writerNegative: string | undefined = body.writerNegative
        ? clampStoredPromptResponse(body.writerNegative)
        : undefined;

      if (rawBody) {
        const parsedPrompt = promptFromRawBody(rawBody);
        promptUsed = parsedPrompt.prompt;
        negativeUsed = parsedPrompt.negativePrompt;
        promptDurationMs = undefined;
        writerPrompt = undefined;
        writerNegative = undefined;
      } else if (hasPrompt && hasNegative) {
        promptUsed = clampComposed(
          body.promptOverride!,
          settings,
          imageConn,
        ).text;
        negativeUsed = clampNegative(body.negativeOverride!, imageConn);
        if (body.promptRequest) {
          promptCall = {
            request: body.promptRequest,
            response: body.promptResponse
              ? clampStoredPromptResponse(body.promptResponse)
              : "",
          };
        }
      } else {
        const promptContext = buildCharacterPortraitPromptContext(
          playthrough,
          character,
          settings,
          {
            note: body.note,
            includeStoryContext: body.includeStoryContext,
          },
        );
        try {
          const written = await generateImagePrompt(
            promptConfig!,
            promptContext.portraitSettings,
            promptContext.input,
            fetchImpl,
            controller.signal,
          );
          promptUsed = clampComposed(
            hasPrompt ? body.promptOverride! : written.prompt,
            promptContext.portraitSettings,
            imageConn,
          ).text;
          negativeUsed = clampNegative(
            hasNegative ? body.negativeOverride! : written.negativePrompt,
            imageConn,
          );
          promptCall = {
            request: written.rawInput,
            response: clampStoredPromptResponse(written.rawOutput),
          };
          promptDurationMs = written.durationMs;
          writerPrompt = written.writerPrompt || undefined;
          writerNegative = written.writerNegative || undefined;
        } catch (error) {
          if (controller.signal.aborted) return;
          const reason =
            error instanceof Error
              ? error.message
              : "Character portrait prompt generation failed";
          return reply.code(502).send({ error: reason });
        }
        if (controller.signal.aborted) return;
      }

      let result;
      try {
        result = await imageProvider.generateImage({
          prompt: promptUsed,
          negativePrompt: negativeUsed || undefined,
          size: imageConn.size,
          aspectRatio: imageConn.aspectRatio,
          seed,
          variants: imageConn.variants,
          safeMode: imageConn.safeMode,
          stylePreset: imageConn.stylePreset,
          hideWatermark: imageConn.hideWatermark,
          rawBody: rawBody ?? undefined,
          signal: controller.signal,
          onProgress: (progress) =>
            publishImageProgress(imageConn.id, progress),
        });
      } catch (error) {
        if (controller.signal.aborted) return;
        const reason =
          error instanceof Error
            ? error.message
            : "Character portrait generation failed";
        return reply.code(502).send({ error: reason });
      } finally {
        clearImageProgress(imageConn.id);
      }
      if (controller.signal.aborted) return;

      if (!result.images.length) {
        return reply
          .code(502)
          .send({ error: "Image provider returned no image data" });
      }

      const originTurn = playthrough.turn;
      const createdAt = new Date().toISOString();
      const transcodedPortraits = await Promise.all(
        result.images.map(async (image) => {
          const fallbackExt =
            image.mime === "image/jpeg"
              ? "jpg"
              : image.mime === "image/webp"
                ? "webp"
                : "png";
          return transcodeToWebp(image.bytes, fallbackExt);
        }),
      );

      const pinnedFiles: string[] = [];
      let portraitCommit:
        | { ok: false; status: number; error: string }
        | { ok: true; playthrough: Playthrough; portrait: CharacterPortrait };
      try {
        portraitCommit = await mutatePlaythroughAsync(
          dataDir,
          params.id,
          (fresh) => {
            if (!fresh) {
              return {
                result: {
                  ok: false as const,
                  status: 404,
                  error: "Playthrough not found",
                },
              };
            }
            const targetCharacter = fresh.characters.find(
              (c) => c.id === params.characterId,
            );
            if (!targetCharacter) {
              return {
                result: {
                  ok: false as const,
                  status: 404,
                  error: "Character not found",
                },
              };
            }
            const closedChapterForOrigin = (fresh.chapters ?? []).find(
              (ch) =>
                originTurn >= ch.turnRange.start &&
                originTurn <= ch.turnRange.end,
            );
            const ptImagesDir = playthroughImagesDir(dataDir, params.id);
            const portraits: CharacterPortrait[] = transcodedPortraits.map(
              (transcoded) => {
                const { file } = saveImageBytes(
                  transcoded.bytes,
                  transcoded.mime,
                  ptImagesDir,
                );
                pinPendingImage(file);
                pinnedFiles.push(file);
                if (options.imagesDir) {
                  try {
                    linkOrCopyFile(
                      join(ptImagesDir, file),
                      join(options.imagesDir, file),
                    );
                  } catch {
                    /* ignore test-seam mirror failure */
                  }
                }
                return {
                  file,
                  turn: originTurn,
                  ...(closedChapterForOrigin
                    ? { chapterId: closedChapterForOrigin.id }
                    : {}),
                  prompt: promptUsed,
                  negativePrompt: negativeUsed || undefined,
                  providerId: result.providerId,
                  model: result.model,
                  seed: result.seed,
                  durationMs: result.durationMs,
                  promptDurationMs,
                  ...(writerPrompt
                    ? {
                        writerPrompt,
                        writerNegative: writerNegative || undefined,
                      }
                    : {}),
                  request: result.rawRequest,
                  ...(promptCall
                    ? {
                        promptRequest: promptCall.request,
                        promptResponse: promptCall.response,
                      }
                    : {}),
                  createdAt,
                };
              },
            );

            const existing = targetCharacter.avatars ?? [];
            const kept = body.replaceFile
              ? existing.filter((p) => p.file !== body.replaceFile)
              : existing.filter(
                  (p) => !portraits.some((np) => np.file === p.file),
                );
            const nextAvatars = [...kept, ...portraits];
            targetCharacter.avatars = nextAvatars;
            targetCharacter.avatarFile = portraits[0].file;

            syncHeadSnapshotCharacterPortraits(
              fresh,
              targetCharacter.id,
              targetCharacter.avatarFile,
              targetCharacter.avatars,
              originTurn,
            );
            return {
              state: fresh,
              result: {
                ok: true as const,
                playthrough: fresh,
                portrait: portraits[0],
              },
            };
          },
        );
      } finally {
        for (const f of pinnedFiles) unpinPendingImage(f);
      }

      if (!portraitCommit.ok) {
        return reply
          .code(portraitCommit.status)
          .send({ error: portraitCommit.error });
      }

      if (body.replaceFile) {
        try {
          sweepOrphansInDataDir(dataDir, imagesDir);
        } catch (error) {
          console.warn(
            `[images] orphan sweep after replacing portrait on ${params.characterId} failed:`,
            error,
          );
        }
      }

      return reply.send({
        playthrough: portraitCommit.playthrough,
        portrait: portraitCommit.portrait,
        promptUsed,
        negativeUsed,
        promptDurationMs,
      });
    },
  );

  // Upload a custom portrait OR select an existing portrait file as the character's
  // current active playthrough portrait (`character.avatarFile`).
  app.post(
    "/api/playthroughs/:id/characters/:characterId/portrait",
    { bodyLimit: 15 * 1024 * 1024 },
    async (request, reply) => {
      const params = CharacterParams.parse(request.params);
      const parsedBody = z
        .object({
          file: z.string().optional(),
          dataBase64: z.string().optional(),
          fileName: z.string().optional(),
          label: z.string().optional(),
        })
        .safeParse(request.body ?? {});
      if (!parsedBody.success) {
        return reply
          .code(400)
          .send({ error: "Invalid character portrait request body." });
      }

      const initial = await getPlaythroughRecordAsync(dataDir, params.id);
      if (!initial) {
        return reply.code(404).send({ error: "Playthrough not found" });
      }

      const initialChar = initial.characters.find(
        (c) => c.id === params.characterId,
      );
      if (!initialChar) {
        return reply.code(404).send({ error: "Character not found" });
      }

      const hasDetailedTemplate =
        Boolean(initialChar.templateId) &&
        initial.characterTemplates.some(
          (t) => t.id === initialChar.templateId,
        );
      if (!hasDetailedTemplate) {
        return reply.code(400).send({
          error:
            "Portraits are supported for detailed characters with a full character sheet only.",
        });
      }

      const body = parsedBody.data;
      const createdAt = new Date().toISOString();
      const resolvedLabel = (
        body.label?.trim() ||
        body.fileName?.replace(/\.[^.]+$/, "").trim() ||
        ""
      ).trim();

      let transcodedUpload: { bytes: Buffer; mime: string } | null = null;
      let existingFileRef: string | null = null;

      if (body.dataBase64 && body.dataBase64.trim()) {
        const rawBase64 = body.dataBase64.replace(/^data:[^;]+;base64,/, "");
        const bytes = Buffer.from(rawBase64, "base64");
        if (!bytes.length) {
          return reply.code(400).send({ error: "Uploaded portrait is empty." });
        }
        const rawExt =
          body.fileName
            ?.split(".")
            .pop()
            ?.toLowerCase()
            ?.replace(/^jpeg$/, "jpg") || "png";
        const fallbackExt =
          rawExt === "jpg" || rawExt === "webp" ? rawExt : "png";
        transcodedUpload = await transcodeToWebp(bytes, fallbackExt);
      } else if (body.file && body.file.trim()) {
        existingFileRef = body.file.trim();
        if (!imageFilePath(existingFileRef, imagesDir, dataDir, params.id)) {
          return reply.code(400).send({ error: "Unknown image file" });
        }
      } else {
        return reply
          .code(400)
          .send({ error: "Provide either file or dataBase64." });
      }

      const pinnedFiles: string[] = [];
      let outcome:
        | { ok: false; status: number; error: string }
        | { ok: true; playthrough: Playthrough; portrait: CharacterPortrait };
      try {
        outcome = await mutatePlaythroughAsync(dataDir, params.id, (fresh) => {
          if (!fresh) {
            return {
              result: {
                ok: false as const,
                status: 404,
                error: "Playthrough not found",
              },
            };
          }
          const character = fresh.characters.find(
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
          const stillDetailed =
            Boolean(character.templateId) &&
            fresh.characterTemplates.some(
              (t) => t.id === character.templateId,
            );
          if (!stillDetailed) {
            return {
              result: {
                ok: false as const,
                status: 400,
                error:
                  "Portraits are supported for detailed characters with a full character sheet only.",
              },
            };
          }

          let targetPortrait: CharacterPortrait;
          if (transcodedUpload) {
            const ptImagesDir = playthroughImagesDir(dataDir, params.id);
            const saved = saveImageBytes(
              transcodedUpload.bytes,
              transcodedUpload.mime,
              ptImagesDir,
            );
            pinPendingImage(saved.file);
            pinnedFiles.push(saved.file);
            if (options.imagesDir) {
              try {
                linkOrCopyFile(
                  join(ptImagesDir, saved.file),
                  join(options.imagesDir, saved.file),
                );
              } catch {
                /* ignore test-seam mirror failure */
              }
            }
            targetPortrait = {
              file: saved.file,
              turn: fresh.turn,
              prompt:
                resolvedLabel || `Uploaded portrait for ${character.name}`,
              providerId: "",
              model: "",
              createdAt,
            };
            const existing = (character.avatars ?? []).filter(
              (p) => p.file !== saved.file,
            );
            character.avatars = [...existing, targetPortrait];
            character.avatarFile = saved.file;
          } else {
            const targetFile = existingFileRef!;
            const existingList = character.avatars ?? [];
            const found = existingList.find((p) => p.file === targetFile);
            if (found) {
              targetPortrait = found;
            } else {
              targetPortrait = {
                file: targetFile,
                turn: fresh.turn,
                prompt: resolvedLabel || `Portrait for ${character.name}`,
                providerId: "",
                model: "",
                createdAt,
              };
              character.avatars = [...existingList, targetPortrait];
            }
            character.avatarFile = targetFile;
          }

          syncHeadSnapshotCharacterPortraits(
            fresh,
            character.id,
            character.avatarFile,
            character.avatars,
          );
          return {
            state: fresh,
            result: {
              ok: true as const,
              playthrough: fresh,
              portrait: targetPortrait,
            },
          };
        });
      } finally {
        for (const f of pinnedFiles) unpinPendingImage(f);
      }

      if (!outcome.ok) {
        return reply.code(outcome.status).send({ error: outcome.error });
      }
      return reply.send({
        playthrough: outcome.playthrough,
        portrait: outcome.portrait,
      });
    },
  );

  // Delete a portrait from a character's portrait history (`character.avatars`),
  // falling back `character.avatarFile` to the newest remaining portrait (or clearing
  // it if none remain), and removing references from snapshots so orphan sweep can
  // collect the file on disk.
  app.delete(
    "/api/playthroughs/:id/characters/:characterId/portraits/:file",
    async (request, reply) => {
      const params = z
        .object({ id: z.string(), characterId: z.string(), file: z.string() })
        .parse(request.params);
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

          let changed = false;
          const existing = character.avatars ?? [];
          const nextAvatars = existing.filter((p) => p.file !== params.file);
          if (nextAvatars.length !== existing.length) {
            changed = true;
            if (nextAvatars.length > 0) character.avatars = nextAvatars;
            else delete character.avatars;
          }

          if (character.avatarFile === params.file) {
            changed = true;
            const fallback = nextAvatars[nextAvatars.length - 1]?.file;
            if (fallback) character.avatarFile = fallback;
            else delete character.avatarFile;
          }

          // Also scrub from snapshots so an explicit user deletion frees the file for sweep
          for (const snap of Object.values(playthrough.snapshots ?? {})) {
            for (const snapChar of snap.characters) {
              if (snapChar.id !== character.id) continue;
              if (snapChar.avatars) {
                const nextSnapAvatars = snapChar.avatars.filter(
                  (p) => p.file !== params.file,
                );
                if (nextSnapAvatars.length !== snapChar.avatars.length) {
                  changed = true;
                  if (nextSnapAvatars.length > 0)
                    snapChar.avatars = nextSnapAvatars;
                  else delete snapChar.avatars;
                }
              }
              if (snapChar.avatarFile === params.file) {
                changed = true;
                const snapFallback =
                  snapChar.avatars?.[snapChar.avatars.length - 1]?.file;
                if (snapFallback) snapChar.avatarFile = snapFallback;
                else delete snapChar.avatarFile;
              }
            }
          }

          if (playthrough.cover?.file === params.file) {
            const stillReferenced =
              (playthrough.galleryImages ?? []).some(
                (g) => g.file === params.file,
              ) ||
              playthrough.messages.some((m) =>
                (m.images ?? []).some((img) => img.file === params.file),
              ) ||
              playthrough.characters.some(
                (c) =>
                  c.avatarFile === params.file ||
                  (c.avatars ?? []).some((a) => a.file === params.file),
              );
            if (!stillReferenced) {
              delete playthrough.cover;
              changed = true;
            }
          }

          return {
            ...(changed ? { state: playthrough } : {}),
            result: { ok: true as const, playthrough, changed },
          };
        },
      );
      if (!outcome.ok) {
        return reply.code(outcome.status).send({ error: outcome.error });
      }
      if (outcome.changed) {
        try {
          sweepOrphansInDataDir(dataDir, imagesDir);
        } catch (error) {
          console.warn(
            `[images] orphan sweep after deleting character portrait ${params.file} failed:`,
            error,
          );
        }
      }

      return reply.send({ playthrough: outcome.playthrough });
    },
  );
};
