import { createReadStream } from "node:fs";
import type { FastifyPluginAsync, FastifyPluginOptions } from "fastify";
import { z } from "zod";
import type {
  CharacterPortrait,
  GalleryImage,
  MessageImage,
  Playthrough,
} from "../../schemas";
import {
  commitHeadSwipeState,
  removeImageFromHeadSwipeCandidates,
  syncHeadSwipeActiveMessage,
} from "../../engine/engine";
import {
  buildImagePromptInput,
  decodeBase64UploadToWebp,
  executeImagePromptAndRender,
  executeImagePromptPreview,
  mutatePlaythroughWithPinnedImages,
  parseRawRequestBody,
  pruneOrphanedPlaythroughCover,
  resolveImageSettings,
  syncHeadSnapshotCharacterPortraits,
  validateRawRequestOption,
} from "../imagePipeline";
import { readImageProgress } from "../imageProgress";
import {
  imageFilePath,
  mimeForFile,
  sweepOrphansInDataDir,
  sweepOrphansWithStats,
  IMAGES_DIR,
} from "../imageStore";
import type { ProviderManager } from "../providerManager";
import { buildCharacterPortraitPromptContext } from "../provider/imageContext";
import {
  getPlaythroughRecord,
  getPlaythroughRecordAsync,
  mutatePlaythroughAsync,
} from "../store";
import { resolvePlaythroughPromptConfig } from "../promptConfigStore";
import {
  abortOnClientDisconnect,
  dataDir as defaultDataDir,
  settingsDir as defaultSettingsDir,
  parseRouteBody,
  providerManager,
} from "./helpers";

/** Injectable seams (all defaulted) so the routes can be exercised against a
 *  temp data directory with a stub fetch — no test may touch the real store. */
export type ImageRoutesOptions = FastifyPluginOptions & {
  dataDir?: string;
  imagesDir?: string;
  settingsDir?: string;
  charactersDir?: string;
  scenariosDir?: string;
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

export const imageRoutes: FastifyPluginAsync<ImageRoutesOptions> = async (
  app,
  options = {},
) => {
  const dataDir = options.dataDir ?? defaultDataDir;
  const imagesDir = options.imagesDir ?? IMAGES_DIR;
  const settingsDir = options.settingsDir ?? defaultSettingsDir;
  const scenariosDir = options.scenariosDir;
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
      const body = parseRouteBody(GenerateImageBody, request.body ?? {}, reply);
      if (!body) return;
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

      const promptConfig = manager.resolveImagePromptConfig(
        imageConn,
        playthrough.textProviderId,
      );
      if (!promptConfig)
        return reply.code(400).send({
          error: "No text provider available to write the image prompt.",
        });

      const settings = resolveImageSettings(
        resolvePlaythroughPromptConfig(settingsDir, playthrough.presetId)
          .promptConfig.imageGeneration,
      );
      const controller = abortOnClientDisconnect(reply);
      const promptContext = buildImagePromptInput(
        playthrough,
        message,
        settings,
        scenariosDir ? { scenariosDir } : undefined,
      );
      const preview = await executeImagePromptPreview({
        promptConfig,
        imageConn,
        settings,
        input: promptContext.input,
        historyMessages: promptContext.historyMessages,
        instructionMode: settings.instructionMode,
        fetchImpl,
        signal: controller.signal,
        truncationMessage: (limit) =>
          `The composed prompt is longer than the ${limit}-character limit, so it was cut at the end — where the action and physical-state tags sit. Move the essential tags earlier in the list, or raise the character limit on the Image Generation tab.`,
        defaultError: "Image prompt generation failed",
      });
      if (!preview.ok) {
        if ("aborted" in preview) return;
        return reply.code(preview.status).send({ error: preview.error });
      }
      return preview.data;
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
          syncHeadSwipeActiveMessage(playthrough, message);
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
            syncHeadSwipeActiveMessage(playthrough, message);
            // A cover is a SECOND kind of reference to these bytes. When this is the image the card
            // wears and nothing else in the playthrough (another message, gallery, portrait, or
            // snapshot) still holds it, the pointer goes in the same write that drops the ref.
            pruneOrphanedPlaythroughCover(playthrough, params.file);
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

      const decoded = await decodeBase64UploadToWebp(
        parsedBody.data.dataBase64,
        parsedBody.data.fileName,
        "Uploaded image is empty.",
      );
      if (!decoded.ok) {
        return reply.code(decoded.status).send({ error: decoded.error });
      }
      const transcoded = decoded.transcoded;

      const cleanLabel = (
        parsedBody.data.label?.trim() ||
        parsedBody.data.fileName?.replace(/\.[^.]+$/, "").trim() ||
        ""
      ).trim();
      const createdAt = new Date().toISOString();

      const committed = await mutatePlaythroughWithPinnedImages({
        dataDir,
        playthroughId: params.id,
        mirrorImagesDir: options.imagesDir,
        mutate: (fresh, saveAndPin) => {
          if (!fresh) return { result: null };
          const file = saveAndPin(transcoded);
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
      });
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
        if (removeImageFromHeadSwipeCandidates(playthrough, params.file)) {
          changed = true;
        }

        if (pruneOrphanedPlaythroughCover(playthrough, params.file)) {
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
        const decoded = await decodeBase64UploadToWebp(
          body.dataBase64,
          body.fileName,
          "Uploaded image is empty.",
        );
        if (!decoded.ok) {
          return reply.code(decoded.status).send({ error: decoded.error });
        }
        transcodedUpload = decoded.transcoded;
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

      const outcome = await mutatePlaythroughWithPinnedImages({
        dataDir,
        playthroughId: params.id,
        mirrorImagesDir: options.imagesDir,
        mutate: (fresh, saveAndPin, ensureAndPinExisting) => {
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
            targetFile = saveAndPin(transcodedUpload);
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
            if (!ensureAndPinExisting(targetFile, imagesDir)) {
              return {
                result: {
                  ok: false as const,
                  status: 400,
                  error: "Unknown image file",
                },
              };
            }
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
          syncHeadSwipeActiveMessage(fresh, message);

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
        },
      });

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
      const body = parseRouteBody(GenerateImageBody, request.body ?? {}, reply);
      if (!body) return;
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

      const rawCheck = validateRawRequestOption(body, (id) =>
        Boolean(manager.imageConnectionById(id)),
      );
      if (!rawCheck.ok) {
        return reply.code(rawCheck.status).send({ error: rawCheck.error });
      }

      const imageConn = manager.imageConnection(body.imageProviderId);
      if (!imageConn)
        return reply.code(400).send({
          error:
            "No image provider configured — add one in Settings → Provider → Images.",
        });

      const hasBothOverrides =
        typeof body.promptOverride === "string" &&
        typeof body.negativeOverride === "string";
      const promptConfig = manager.resolveImagePromptConfig(
        imageConn,
        playthrough.textProviderId,
      );
      if (!rawCheck.hasRaw && !hasBothOverrides && !promptConfig)
        return reply.code(400).send({
          error: "No text provider available to write the image prompt.",
        });

      const settings = resolveImageSettings(
        resolvePlaythroughPromptConfig(settingsDir, playthrough.presetId)
          .promptConfig.imageGeneration,
      );
      const originSwipeIndex =
        playthrough.headSwipeState?.messageId === params.messageId
          ? playthrough.headSwipeState.activeIndex
          : undefined;
      const originContent = message.content;
      const controller = abortOnClientDisconnect(reply);
      const rendered = await executeImagePromptAndRender({
        body,
        rawBody: rawCheck.rawBody,
        imageConn,
        promptConfig,
        settings,
        buildPromptContext: () => ({
          settings,
          input: buildImagePromptInput(
            playthrough,
            message,
            settings,
            scenariosDir ? { scenariosDir } : undefined,
          ).input,
        }),
        imageProvider: manager.getImageProvider(body.imageProviderId),
        fetchImpl,
        signal: controller.signal,
        promptErrorFallback: "Image prompt generation failed",
        renderErrorFallback: "Image generation failed",
      });
      if (!rendered.ok) {
        if ("aborted" in rendered) return;
        return reply.code(rendered.status).send({ error: rendered.error });
      }

      const {
        promptUsed,
        negativeUsed,
        promptDurationMs,
        writerPrompt,
        writerNegative,
        promptCall,
        result,
        transcodedImages,
      } = rendered.data;
      const createdAt = new Date().toISOString();

      const commitOutcome = await mutatePlaythroughWithPinnedImages({
        dataDir,
        playthroughId: params.id,
        mirrorImagesDir: options.imagesDir,
        mutate: (fresh, saveAndPin) => {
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
          const currentSwipeIndex =
            fresh.headSwipeState?.messageId === params.messageId
              ? fresh.headSwipeState.activeIndex
              : undefined;
          if (
            currentSwipeIndex !== originSwipeIndex ||
            freshMessage.content !== originContent
          ) {
            return {
              result: {
                ok: false as const,
                status: 409,
                error:
                  "Message changed or swiped while generating image; please retry",
              },
            };
          }

          const refs: MessageImage[] = transcodedImages.map((transcoded) => {
            const file = saveAndPin(transcoded);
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
          syncHeadSwipeActiveMessage(fresh, freshMessage);

          if (body.replaceFile) {
            pruneOrphanedPlaythroughCover(fresh, body.replaceFile);
          }

          return {
            state: fresh,
            result: { ok: true as const, playthrough: fresh, refs },
          };
        },
      });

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
      const body = parseRouteBody(
        GeneratePortraitBody,
        request.body ?? {},
        reply,
      );
      if (!body) return;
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

      const promptConfig = manager.resolveImagePromptConfig(
        imageConn,
        playthrough.textProviderId,
      );
      if (!promptConfig) {
        return reply.code(400).send({
          error: "No text provider available to write the image prompt.",
        });
      }

      const settings = resolveImageSettings(
        resolvePlaythroughPromptConfig(settingsDir, playthrough.presetId)
          .promptConfig.imageGeneration,
      );
      const controller = abortOnClientDisconnect(reply);
      const promptContext = buildCharacterPortraitPromptContext(
        playthrough,
        character,
        settings,
        {
          note: body.note,
          includeStoryContext: body.includeStoryContext,
          ...(scenariosDir ? { scenariosDir } : {}),
        },
      );
      const preview = await executeImagePromptPreview({
        promptConfig,
        imageConn,
        settings: promptContext.portraitSettings,
        input: promptContext.input,
        historyMessages: promptContext.historyMessages,
        instructionMode: "scene",
        fetchImpl,
        signal: controller.signal,
        truncationMessage: (limit) =>
          `The composed prompt is longer than the ${limit}-character limit, so it was cut at the end.`,
        defaultError: "Character portrait prompt generation failed",
      });
      if (!preview.ok) {
        if ("aborted" in preview) return;
        return reply.code(preview.status).send({ error: preview.error });
      }
      return preview.data;
    },
  );

  // Generate a solo character portrait (Medium Closeup / Chest to Head) and append
  // it to the character's turn-aware portrait history (`character.avatars`), setting
  // it as their active `character.avatarFile`.
  app.post(
    "/api/playthroughs/:id/characters/:characterId/portrait/generate",
    async (request, reply) => {
      const params = CharacterParams.parse(request.params);
      const body = parseRouteBody(
        GeneratePortraitBody,
        request.body ?? {},
        reply,
      );
      if (!body) return;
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

      const rawCheck = validateRawRequestOption(body, (id) =>
        Boolean(manager.imageConnectionById(id)),
      );
      if (!rawCheck.ok) {
        return reply.code(rawCheck.status).send({ error: rawCheck.error });
      }

      const imageConn = manager.imageConnection(body.imageProviderId);
      if (!imageConn) {
        return reply.code(400).send({
          error:
            "No image provider configured — add one in Settings → Provider → Images.",
        });
      }

      const hasBothOverrides =
        typeof body.promptOverride === "string" &&
        typeof body.negativeOverride === "string";
      const promptConfig = manager.resolveImagePromptConfig(
        imageConn,
        playthrough.textProviderId,
      );
      if (!rawCheck.hasRaw && !hasBothOverrides && !promptConfig) {
        return reply.code(400).send({
          error: "No text provider available to write the image prompt.",
        });
      }

      const settings = resolveImageSettings(
        resolvePlaythroughPromptConfig(settingsDir, playthrough.presetId)
          .promptConfig.imageGeneration,
      );
      const controller = abortOnClientDisconnect(reply);
      const rendered = await executeImagePromptAndRender({
        body,
        rawBody: rawCheck.rawBody,
        imageConn,
        promptConfig,
        settings,
        buildPromptContext: () => {
          const ctx = buildCharacterPortraitPromptContext(
            playthrough,
            character,
            settings,
            {
              note: body.note,
              includeStoryContext: body.includeStoryContext,
              ...(scenariosDir ? { scenariosDir } : {}),
            },
          );
          return { settings: ctx.portraitSettings, input: ctx.input };
        },
        imageProvider: manager.getImageProvider(body.imageProviderId),
        fetchImpl,
        signal: controller.signal,
        promptErrorFallback: "Character portrait prompt generation failed",
        renderErrorFallback: "Character portrait generation failed",
      });
      if (!rendered.ok) {
        if ("aborted" in rendered) return;
        return reply.code(rendered.status).send({ error: rendered.error });
      }

      const {
        promptUsed,
        negativeUsed,
        promptDurationMs,
        writerPrompt,
        writerNegative,
        promptCall,
        result,
        transcodedImages: transcodedPortraits,
      } = rendered.data;
      const originTurn = playthrough.turn;
      const createdAt = new Date().toISOString();

      const portraitCommit = await mutatePlaythroughWithPinnedImages({
        dataDir,
        playthroughId: params.id,
        mirrorImagesDir: options.imagesDir,
        mutate: (fresh, saveAndPin) => {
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
          const stillDetailed =
            Boolean(targetCharacter.templateId) &&
            fresh.characterTemplates.some(
              (t) => t.id === targetCharacter.templateId,
            );
          if (!stillDetailed) {
            return {
              result: {
                ok: false as const,
                status: 400,
                error:
                  "Portrait generation is available for detailed characters with a full character sheet only.",
              },
            };
          }
          if (fresh.turn < originTurn) {
            return {
              result: {
                ok: false as const,
                status: 409,
                error:
                  "Playthrough timeline changed while portrait was generating.",
              },
            };
          }
          const closedChapterForOrigin = (fresh.chapters ?? []).find(
            (ch) =>
              originTurn >= ch.turnRange.start &&
              originTurn <= ch.turnRange.end,
          );
          const portraits: CharacterPortrait[] = transcodedPortraits.map(
            (transcoded) => {
              const file = saveAndPin(transcoded);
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
          commitHeadSwipeState(fresh);
          if (body.replaceFile) {
            pruneOrphanedPlaythroughCover(fresh, body.replaceFile);
          }
          return {
            state: fresh,
            result: {
              ok: true as const,
              playthrough: fresh,
              portrait: portraits[0],
            },
          };
        },
      });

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
        const decoded = await decodeBase64UploadToWebp(
          body.dataBase64,
          body.fileName,
          "Uploaded portrait is empty.",
        );
        if (!decoded.ok) {
          return reply.code(decoded.status).send({ error: decoded.error });
        }
        transcodedUpload = decoded.transcoded;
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

      const outcome = await mutatePlaythroughWithPinnedImages({
        dataDir,
        playthroughId: params.id,
        mirrorImagesDir: options.imagesDir,
        mutate: (fresh, saveAndPin, ensureAndPinExisting) => {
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
            const file = saveAndPin(transcodedUpload);
            targetPortrait = {
              file,
              turn: fresh.turn,
              prompt:
                resolvedLabel || `Uploaded portrait for ${character.name}`,
              providerId: "",
              model: "",
              createdAt,
            };
            const existing = (character.avatars ?? []).filter(
              (p) => p.file !== file,
            );
            character.avatars = [...existing, targetPortrait];
            character.avatarFile = file;
          } else {
            const targetFile = existingFileRef!;
            if (!ensureAndPinExisting(targetFile, imagesDir)) {
              return {
                result: {
                  ok: false as const,
                  status: 400,
                  error: "Unknown image file",
                },
              };
            }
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
            fresh.turn,
          );
          commitHeadSwipeState(fresh);
          return {
            state: fresh,
            result: {
              ok: true as const,
              playthrough: fresh,
              portrait: targetPortrait,
            },
          };
        },
      });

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

          // Collapse headSwipeState when a character portrait is deleted so
          // inactive candidates' retroactiveDelta can neither pin deleted bytes
          // nor resurrect the deleted portrait on swipe switch.
          const hasDeltaPortraitRef = (
            playthrough.headSwipeState?.candidates ?? []
          ).some((cand) =>
            [
              ...(cand.retroactiveDelta?.charactersAdded ?? []),
              ...(cand.retroactiveDelta?.charactersUpdated ?? []),
            ].some(
              (c) =>
                c.id === character.id &&
                (c.avatarFile === params.file ||
                  (c.avatars ?? []).some((p) => p.file === params.file)),
            ),
          );
          if ((changed || hasDeltaPortraitRef) && commitHeadSwipeState(playthrough)) {
            changed = true;
          }

          if (pruneOrphanedPlaythroughCover(playthrough, params.file)) {
            changed = true;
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
