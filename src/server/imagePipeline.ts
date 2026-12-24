import { join } from "node:path";
import { DEFAULT_IMAGE_GENERATION_SETTINGS } from "../engine/imageDefaults";
import type {
  CharacterPortrait,
  ChatMessage,
  ImageGenerationSettings,
  Playthrough,
  ProviderConnection,
  ScenarioCard,
} from "../schemas";
import { ImageGenerationSettingsSchema } from "../schemas";
import {
  A1111_IMAGE_PROMPT_CAP,
  OPENAI_IMAGE_PROMPT_CAP,
  VENICE_IMAGE_PROMPT_CAP,
  type ImageProvider,
} from "./imageProvider";

export type ImageProviderResult = Awaited<
  ReturnType<ImageProvider["generateImage"]>
>;
import { clampChars } from "./imageProvider/shared";
import { clearImageProgress, publishImageProgress } from "./imageProgress";
import {
  ensureImageInPlaythroughStore,
  pinPendingImage,
  saveImageBytes,
  unpinPendingImage,
} from "./imageStore";
import { type TranscodedImage, transcodeToWebp } from "./imageTranscode";
import type { ResolvedProviderConfig } from "./providerConfig";
import {
  buildImageCastBlock,
  buildImageHistoryBlock,
  buildImageStateBlock,
  previousWriterAnswer,
} from "./provider/imageContext";
import {
  generateImagePrompt,
  type ImagePromptInput,
} from "./provider/imagePrompt";
import {
  collectPlaythroughImageRefs,
  linkOrCopyFile,
  mutatePlaythroughAsync,
  playthroughImagesDir,
  type MutatePlaythroughResult,
} from "./store";

export type PipelineError = { ok: false; status: number; error: string };
export type PipelineAborted = { ok: false; aborted: true };

export type { TranscodedImage };

/** Clears `playthrough.cover` when it points at `file` and no non-cover
 *  reference (messages, gallery, character portraits, or snapshots) still holds
 *  that hash. Returns `true` when `playthrough.cover` was removed. */
export function pruneOrphanedPlaythroughCover(
  playthrough: Playthrough,
  file: string,
): boolean {
  if (playthrough.cover?.file !== file) return false;
  if (
    collectPlaythroughImageRefs(playthrough, { includeCover: false }).has(file)
  ) {
    return false;
  }
  delete playthrough.cover;
  return true;
}

/** Syncs a character's portrait state (`avatarFile` and `avatars`) onto any
 *  turn snapshots recorded at or after `fromTurn` (defaulting to
 *  `playthrough.turn`), without ever mutating earlier pre-turn snapshots
 *  (`snap.turn < fromTurn`). */
export function syncHeadSnapshotCharacterPortraits(
  playthrough: Playthrough,
  characterId: string,
  avatarFile: string | undefined,
  avatars: CharacterPortrait[] | undefined,
  fromTurn: number = playthrough.turn,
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

  for (const snap of Object.values(snapshots)) {
    if (snap.turn >= fromTurn) {
      const snapChar = snap.characters.find((c) => c.id === characterId);
      if (snapChar) applyToSnapChar(snapChar);
    }
  }
}

export function dialectPromptCap(conn: ProviderConnection): number {
  const apiStyle = conn.apiStyle ?? "openai";
  if (apiStyle === "a1111") return A1111_IMAGE_PROMPT_CAP;
  return apiStyle === "venice"
    ? VENICE_IMAGE_PROMPT_CAP
    : OPENAI_IMAGE_PROMPT_CAP;
}

export function composedLimit(
  settings: ImageGenerationSettings,
  conn: ProviderConnection,
): number {
  return settings.promptCharacterLimit > 0
    ? Math.min(settings.promptCharacterLimit, dialectPromptCap(conn))
    : dialectPromptCap(conn);
}

export function clampNegative(text: string, conn: ProviderConnection): string {
  return clampChars(text, dialectPromptCap(conn));
}

export function clampComposed(
  text: string,
  settings: ImageGenerationSettings,
  conn: ProviderConnection,
): { text: string; truncated: boolean } {
  const clamped = clampChars(text, composedLimit(settings, conn));
  return { text: clamped, truncated: clamped.length < text.length };
}

export function resolveImageSettings(
  imageGeneration: ImageGenerationSettings | undefined,
): ImageGenerationSettings {
  if (imageGeneration)
    return ImageGenerationSettingsSchema.parse(imageGeneration);
  return { ...DEFAULT_IMAGE_GENERATION_SETTINGS };
}

const PROMPT_RESPONSE_STORE_CHARS = 4000;

export function clampStoredPromptResponse(text: string): string {
  return text.length > PROMPT_RESPONSE_STORE_CHARS
    ? `${text.slice(0, PROMPT_RESPONSE_STORE_CHARS)}\n…[truncated]`
    : text;
}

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

export function parseRawRequestBody(
  text: string,
): Record<string, unknown> | null {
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

export function promptFromRawBody(rawBody: Record<string, unknown>): {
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

export function buildImagePromptInput(
  playthrough: Playthrough,
  message: ChatMessage,
  settings: ImageGenerationSettings,
  options?: {
    scenariosDir?: string;
    getScenario?: (id: string) => ScenarioCard | null;
  },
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
      previousUserContent:
        action && !history.messageIds.includes(action.id)
          ? action.content
          : undefined,
      history: history.text || undefined,
      previousAnswer: settings.includePreviousAnswer
        ? previousWriterAnswer(playthrough, message)
        : undefined,
      stateSummary: buildImageStateBlock(
        playthrough,
        options?.getScenario ?? options?.scenariosDir,
      ),
      castSummary: buildImageCastBlock(playthrough, settings.instructionMode),
    },
    historyMessages: history.messageIds.length,
  };
}

/** Shared base64 upload decoder + WebP transcoder for gallery, message attach, and portrait uploads. */
export async function decodeBase64UploadToWebp(
  dataBase64: string,
  fileName?: string,
  emptyError: string = "Uploaded image is empty.",
): Promise<{ ok: true; transcoded: TranscodedImage } | PipelineError> {
  const rawBase64 = dataBase64.trim().replace(/^data:[^,]*;base64,/i, "");
  const bytes = Buffer.from(rawBase64, "base64");
  if (!bytes.length) {
    return { ok: false, status: 400, error: emptyError };
  }
  const rawExt =
    fileName?.split(".").pop()?.toLowerCase()?.replace(/^jpeg$/, "jpg") ||
    "png";
  const fallbackExt = rawExt === "jpg" || rawExt === "webp" ? rawExt : "png";
  const transcoded = await transcodeToWebp(bytes, fallbackExt);
  return { ok: true, transcoded };
}

export type ImagePromptPreviewOutput = {
  prompt: string;
  negativePrompt: string;
  warnings: string[];
  promptDurationMs: number;
  writerPrompt: string;
  writerNegative: string;
  promptRequest: string;
  promptResponse: string;
  context: {
    historyMessages: number;
    instructionMode: "pov" | "scene";
  };
};

/** Shared dry-run prompt preview executor for both scene images and character portraits. */
export async function executeImagePromptPreview(params: {
  promptConfig: ResolvedProviderConfig;
  imageConn: ProviderConnection;
  settings: ImageGenerationSettings;
  input: ImagePromptInput;
  historyMessages: number;
  instructionMode: "pov" | "scene";
  fetchImpl: typeof fetch;
  signal: AbortSignal;
  truncationMessage: (limit: number) => string;
  defaultError: string;
}): Promise<
  { ok: true; data: ImagePromptPreviewOutput } | PipelineError | PipelineAborted
> {
  if (params.signal.aborted) return { ok: false, aborted: true };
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
      params.promptConfig,
      params.settings,
      params.input,
      params.fetchImpl,
      params.signal,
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
    if (params.signal.aborted) return { ok: false, aborted: true };
    const reason = error instanceof Error ? error.message : params.defaultError;
    return { ok: false, status: 502, error: reason };
  }
  if (params.signal.aborted) return { ok: false, aborted: true };

  const composedPrompt = clampComposed(
    prompt,
    params.settings,
    params.imageConn,
  );
  const composedNegative = clampNegative(negativePrompt, params.imageConn);
  if (promptTruncated || composedPrompt.truncated) {
    warnings.push(
      params.truncationMessage(composedLimit(params.settings, params.imageConn)),
    );
  }

  return {
    ok: true,
    data: {
      prompt: composedPrompt.text,
      negativePrompt: composedNegative,
      warnings,
      promptDurationMs,
      writerPrompt,
      writerNegative,
      promptRequest,
      promptResponse,
      context: {
        historyMessages: params.historyMessages,
        instructionMode: params.instructionMode,
      },
    },
  };
}

export type ImageGenerationRequestBody = {
  imageProviderId?: string;
  promptOverride?: string;
  negativeOverride?: string;
  seed?: number;
  promptDurationMs?: number;
  writerPrompt?: string;
  writerNegative?: string;
  promptRequest?: string;
  promptResponse?: string;
  rawRequest?: string;
  replaceFile?: string;
};

export type RenderedImageBundle = {
  promptUsed: string;
  negativeUsed: string;
  promptDurationMs?: number;
  writerPrompt?: string;
  writerNegative?: string;
  promptCall?: { request: string; response: string };
  result: ImageProviderResult;
  transcodedImages: TranscodedImage[];
};

/** Validates rawRequest vs promptOverride exclusivity and resolves rawBody if present. */
export function validateRawRequestOption(
  body: ImageGenerationRequestBody,
  connectionExists: (id: string) => boolean,
):
  | { ok: true; hasRaw: boolean; rawBody: Record<string, unknown> | null }
  | PipelineError {
  const hasRaw = typeof body.rawRequest === "string";
  if (
    hasRaw &&
    (typeof body.promptOverride === "string" ||
      typeof body.negativeOverride === "string")
  ) {
    return {
      ok: false,
      status: 400,
      error: "Send either a raw request body or prompt overrides, not both.",
    };
  }
  let rawBody: Record<string, unknown> | null = null;
  if (hasRaw) {
    rawBody = parseRawRequestBody(body.rawRequest!);
    if (!rawBody) {
      return {
        ok: false,
        status: 400,
        error: "The request body must be a JSON object.",
      };
    }
    if (body.imageProviderId && !connectionExists(body.imageProviderId)) {
      return {
        ok: false,
        status: 400,
        error:
          "The image connection this request body belongs to no longer exists.",
      };
    }
  }
  return { ok: true, hasRaw, rawBody };
}

/** Shared prompt-resolution, image render (with progress lifecycle), and WebP transcoding pipeline. */
export async function executeImagePromptAndRender(params: {
  body: ImageGenerationRequestBody;
  rawBody: Record<string, unknown> | null;
  imageConn: ProviderConnection;
  promptConfig: ResolvedProviderConfig | null;
  settings: ImageGenerationSettings;
  buildPromptContext: () => {
    settings: ImageGenerationSettings;
    input: ImagePromptInput;
  };
  imageProvider: ImageProvider;
  fetchImpl: typeof fetch;
  signal: AbortSignal;
  promptErrorFallback: string;
  renderErrorFallback: string;
}): Promise<
  { ok: true; data: RenderedImageBundle } | PipelineError | PipelineAborted
> {
  if (params.signal.aborted) return { ok: false, aborted: true };
  const { body, rawBody, imageConn, promptConfig, settings } = params;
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
    const promptContext = params.buildPromptContext();
    try {
      const written = await generateImagePrompt(
        promptConfig!,
        promptContext.settings,
        promptContext.input,
        params.fetchImpl,
        params.signal,
      );
      promptUsed = clampComposed(
        hasPrompt ? body.promptOverride! : written.prompt,
        promptContext.settings,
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
      if (params.signal.aborted) return { ok: false, aborted: true };
      const reason =
        error instanceof Error ? error.message : params.promptErrorFallback;
      return { ok: false, status: 502, error: reason };
    }
    if (params.signal.aborted) return { ok: false, aborted: true };
  }

  let result: ImageProviderResult;
  try {
    result = await params.imageProvider.generateImage({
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
      signal: params.signal,
      onProgress: (progress) => publishImageProgress(imageConn.id, progress),
    });
  } catch (error) {
    if (params.signal.aborted) return { ok: false, aborted: true };
    const reason =
      error instanceof Error ? error.message : params.renderErrorFallback;
    return { ok: false, status: 502, error: reason };
  } finally {
    clearImageProgress(imageConn.id);
  }
  if (params.signal.aborted) return { ok: false, aborted: true };

  if (!result.images.length) {
    return {
      ok: false,
      status: 502,
      error: "Image provider returned no image data",
    };
  }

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

  return {
    ok: true,
    data: {
      promptUsed,
      negativeUsed,
      promptDurationMs,
      writerPrompt,
      writerNegative,
      promptCall,
      result,
      transcodedImages,
    },
  };
}

/**
 * Locked playthrough image-commit helper that guarantees every saved pending
 * image file is pinned before mutation and unpinned in `finally` on both
 * success and thrown errors.
 */
export async function mutatePlaythroughWithPinnedImages<
  R extends MutatePlaythroughResult<unknown>,
>(params: {
  dataDir: string;
  playthroughId: string;
  mirrorImagesDir?: string;
  mutate: (
    fresh: Playthrough | null,
    saveAndPin: (img: Pick<TranscodedImage, "bytes" | "mime">) => string,
    ensureAndPinExisting: (file: string, imagesDir: string) => boolean,
  ) => Promise<R> | R;
}): Promise<R["result"]> {
  const pinnedFiles: string[] = [];
  const ptImagesDir = playthroughImagesDir(
    params.dataDir,
    params.playthroughId,
  );
  const saveAndPin = (img: Pick<TranscodedImage, "bytes" | "mime">): string => {
    const { file } = saveImageBytes(img.bytes, img.mime, ptImagesDir);
    pinPendingImage(file);
    pinnedFiles.push(file);
    if (params.mirrorImagesDir) {
      try {
        linkOrCopyFile(
          join(ptImagesDir, file),
          join(params.mirrorImagesDir, file),
        );
      } catch {
        /* ignore test-seam mirror failure */
      }
    }
    return file;
  };
  const ensureAndPinExisting = (file: string, imagesDir: string): boolean => {
    pinPendingImage(file);
    pinnedFiles.push(file);
    return ensureImageInPlaythroughStore(
      file,
      imagesDir,
      params.dataDir,
      params.playthroughId,
    );
  };

  try {
    return await mutatePlaythroughAsync(
      params.dataDir,
      params.playthroughId,
      (fresh) => params.mutate(fresh, saveAndPin, ensureAndPinExisting),
    );
  } finally {
    for (const f of pinnedFiles) unpinPendingImage(f);
  }
}
