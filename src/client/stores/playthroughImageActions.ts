import type { ChatMessage, ImageApiStyle } from "../../schemas";
import { resolveActiveImageConnection } from "../api/providers";
import {
  beginSlotRequest,
  extractRawError,
  isAbortError,
  isImageActionBusy,
  isRequestCurrent,
  isSessionCurrent,
} from "../engine/playthroughSession";
import {
  checkImageRequestBody,
  formatImageRequestBody,
} from "../utils/imageRequestBody";
import type {
  ImageGenerationOverrides,
  PlaythroughStoreDeps,
  PlaythroughStoreGet,
  PlaythroughStoreRuntime,
  PlaythroughStoreSet,
  ResolvedImageConnection,
} from "./playthroughTypes";

function toResolvedImageConnection(connection: {
  id: string;
  label: string;
  model: string;
  apiStyle?: ImageApiStyle;
}): ResolvedImageConnection {
  return {
    id: connection.id,
    label: connection.label,
    model: connection.model,
    apiStyle: connection.apiStyle ?? "openai",
  };
}

function hasPromptOverrides(overrides?: ImageGenerationOverrides): boolean {
  return (
    overrides?.promptOverride !== undefined &&
    overrides?.negativeOverride !== undefined
  );
}

function hasRawRequest(overrides?: ImageGenerationOverrides): boolean {
  return overrides?.rawRequest !== undefined;
}

export function createPlaythroughImageActions(
  set: PlaythroughStoreSet,
  get: PlaythroughStoreGet,
  runtime: PlaythroughStoreRuntime,
  deps: PlaythroughStoreDeps,
) {
  function imageActionBusy(): boolean {
    const s = get();
    return isImageActionBusy({
      imageGeneratingId: s.imageGeneratingId,
      imagePreviewMessageId: s.imagePreviewMessageId,
      imageDeletingId: s.imageDeletingId,
      imageSaving: s.imageSaving,
      hasImageAbort: Boolean(runtime.imageAbortController),
    });
  }

  function reportImageFailure(e: unknown, startTime: number, message: string) {
    set({
      failedNotice: {
        message,
        rawError: extractRawError(e),
        durationMs: Math.round(performance.now() - startTime),
      },
    });
  }

  async function resolveImageConnection(
    overrideId?: string,
  ): Promise<ResolvedImageConnection | null> {
    try {
      const registry = await deps.listProviderConnections();
      const active = resolveActiveImageConnection(registry, overrideId);
      return active ? toResolvedImageConnection(active) : null;
    } catch {
      return null;
    }
  }

  async function resolveImageOwner(
    providerId: string | undefined,
  ): Promise<ResolvedImageConnection | null> {
    if (!providerId) return resolveImageConnection();
    try {
      const registry = await deps.listProviderConnections();
      const owner = registry.connections.find(
        (c) => c.id === providerId && c.kind === "image",
      );
      return owner ? toResolvedImageConnection(owner) : null;
    } catch {
      return null;
    }
  }

  function stopImageProgress() {
    runtime.imageProgressStop?.();
    runtime.imageProgressStop = null;
    set({ imageProgress: null });
  }

  function startImageProgress(
    connection: ResolvedImageConnection | null,
    signal?: AbortSignal,
  ) {
    stopImageProgress();
    if (connection?.apiStyle !== "a1111") return;
    const connectionId = connection.id;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const tick = async () => {
      try {
        const snapshot = await deps.fetchImageProgress(connectionId, signal);
        if (stopped) return;
        set({ imageProgress: snapshot.active ? snapshot : null });
      } catch {
        if (stopped || signal?.aborted) return;
      }
      if (stopped) return;
      timer = setTimeout(() => {
        void tick();
      }, deps.imageProgressPollMs);
    };

    runtime.imageProgressStop = () => {
      stopped = true;
      if (timer !== null) clearTimeout(timer);
      timer = null;
    };
    void tick();
  }

  async function handleGenerateImage(
    message: ChatMessage,
    overrides?: ImageGenerationOverrides,
  ) {
    const state = get();
    const { playthrough } = state;
    if (!playthrough || imageActionBusy()) return;
    const targetPlaythroughId = playthrough.id;
    const ticket = beginSlotRequest(runtime.session, "image");
    const needsPromptCall =
      !hasPromptOverrides(overrides) && !hasRawRequest(overrides);
    const fromReviewModal = hasPromptOverrides(overrides);
    const priorPromptRequest =
      state.imagePromptRequest?.message.id === message.id
        ? state.imagePromptRequest
        : null;

    set({
      ...(hasRawRequest(overrides) ? { imagePromptRequest: null } : {}),
      imagePromptError: null,
      cancelledNotice: null,
      failedNotice: null,
    });

    const controller = new AbortController();
    runtime.imageAbortController = controller;
    const startTime = performance.now();

    const connection = await resolveImageConnection(overrides?.imageProviderId);
    if (
      controller.signal.aborted ||
      !isRequestCurrent(runtime.session, ticket)
    ) {
      if (runtime.imageAbortController === controller) {
        runtime.imageAbortController = null;
      }
      return;
    }

    let effectiveOverrides: ImageGenerationOverrides | undefined = overrides;

    if (needsPromptCall) {
      set({
        imagePreviewMessageId: message.id,
        imagePromptStartedAt: performance.now(),
      });
      try {
        const preview = await deps.previewImagePrompt(
          targetPlaythroughId,
          message.id,
          overrides?.imageProviderId,
          controller.signal,
        );
        if (
          controller.signal.aborted ||
          !isRequestCurrent(runtime.session, ticket)
        ) {
          if (runtime.imageAbortController === controller) {
            runtime.imageAbortController = null;
          }
          if (isRequestCurrent(runtime.session, ticket)) {
            set({
              imagePreviewMessageId: null,
              imagePromptStartedAt: null,
            });
          }
          return;
        }
        if (deps.getChatPreferences().imagePromptPreview) {
          set({
            imagePromptError: null,
            imagePromptRequest: {
              message,
              prompt: preview.prompt,
              negativePrompt: preview.negativePrompt,
              warnings: preview.warnings,
              apiStyle: connection?.apiStyle,
              promptDurationMs: preview.promptDurationMs,
              writerPrompt: preview.writerPrompt,
              writerNegative: preview.writerNegative,
              promptRequest: preview.promptRequest,
              promptResponse: preview.promptResponse,
              context: preview.context,
            },
            imagePreviewMessageId: null,
            imagePromptStartedAt: null,
          });
          if (runtime.imageAbortController === controller) {
            runtime.imageAbortController = null;
          }
          return;
        }
        effectiveOverrides = {
          ...overrides,
          promptOverride: preview.prompt,
          negativeOverride: preview.negativePrompt,
          promptDurationMs: preview.promptDurationMs,
          writerPrompt: preview.writerPrompt,
          writerNegative: preview.writerNegative,
          promptRequest: preview.promptRequest,
          promptResponse: preview.promptResponse,
        };
        set({
          imagePreviewMessageId: null,
          imagePromptStartedAt: null,
        });
      } catch (e) {
        if (runtime.imageAbortController === controller) {
          runtime.imageAbortController = null;
        }
        if (!isRequestCurrent(runtime.session, ticket)) return;
        if (isAbortError(e)) {
          set({ cancelledNotice: "Image prompt cancelled." });
        } else {
          reportImageFailure(
            e,
            startTime,
            "Image generation failed — nothing was changed.",
          );
        }
        set({
          imagePreviewMessageId: null,
          imagePromptStartedAt: null,
        });
        return;
      }
    }

    set({
      imageGeneratingId: message.id,
      imageGeneratingStartedAt: performance.now(),
    });
    startImageProgress(connection, controller.signal);

    const usePriorPrompt =
      hasPromptOverrides(effectiveOverrides) && priorPromptRequest !== null;
    try {
      const res = await deps.generateMessageImage(
        targetPlaythroughId,
        message.id,
        {
          ...effectiveOverrides,
          promptDurationMs:
            effectiveOverrides?.promptDurationMs ??
            (usePriorPrompt ? priorPromptRequest.promptDurationMs : undefined),
          writerPrompt:
            effectiveOverrides?.writerPrompt ??
            (usePriorPrompt ? priorPromptRequest.writerPrompt : undefined),
          writerNegative:
            effectiveOverrides?.writerNegative ??
            (usePriorPrompt ? priorPromptRequest.writerNegative : undefined),
          promptRequest:
            effectiveOverrides?.promptRequest ??
            (usePriorPrompt ? priorPromptRequest.promptRequest : undefined),
          promptResponse:
            effectiveOverrides?.promptResponse ??
            (usePriorPrompt ? priorPromptRequest.promptResponse : undefined),
          signal: controller.signal,
        },
      );
      if (!isRequestCurrent(runtime.session, ticket)) return;
      set({
        playthrough: res.playthrough,
        imagePromptRequest: null,
        imagePromptError: null,
      });
    } catch (e) {
      if (!isRequestCurrent(runtime.session, ticket)) return;
      if (isAbortError(e)) {
        set({ cancelledNotice: "Image generation cancelled." });
      } else if (fromReviewModal && get().imagePromptRequest) {
        set({
          imagePromptError:
            e instanceof Error
              ? e.message
              : "Image generation failed — nothing was changed.",
        });
      } else {
        reportImageFailure(
          e,
          startTime,
          "Image generation failed — nothing was changed.",
        );
      }
    } finally {
      if (runtime.imageAbortController === controller) {
        runtime.imageAbortController = null;
      }
      if (isRequestCurrent(runtime.session, ticket)) {
        stopImageProgress();
        set({
          imageGeneratingId: null,
          imageGeneratingStartedAt: null,
        });
      }
    }
  }

  async function maybeAutoGenerateImage(
    message: ChatMessage | undefined,
    expectedPlaythroughId: string,
    expectedSessionEpoch: number,
  ) {
    if (!deps.getChatPreferences().autoImageAfterTurn || !get().playthrough) {
      return;
    }
    if (!message || message.role !== "assistant" || message.chapterOpening) {
      return;
    }
    if (message.images?.length) return;
    if (imageActionBusy()) return;
    if (!(await resolveImageConnection())) return;
    if (
      !isSessionCurrent(
        runtime.session,
        expectedPlaythroughId,
        expectedSessionEpoch,
      )
    ) {
      return;
    }
    await handleGenerateImage(message);
  }

  function handleCancelImage() {
    runtime.imageAbortController?.abort();
  }

  function closeImagePrompt() {
    const { imageGeneratingId, imagePreviewMessageId } = get();
    if (imageGeneratingId) return;
    set({ imagePromptRequest: null, imagePromptError: null });
    if (imagePreviewMessageId) runtime.imageAbortController?.abort();
  }

  async function rerunImagePrompt() {
    const {
      playthrough,
      imagePromptRequest: request,
      imageGeneratingId,
      imagePreviewMessageId,
    } = get();
    if (!playthrough || !request || imageGeneratingId || imagePreviewMessageId) {
      return;
    }
    const targetPlaythroughId = playthrough.id;
    const ticket = beginSlotRequest(runtime.session, "image");
    const controller = new AbortController();
    runtime.imageAbortController = controller;
    set({
      imagePreviewMessageId: request.message.id,
      imagePromptStartedAt: performance.now(),
      imagePromptError: null,
      cancelledNotice: null,
      failedNotice: null,
    });
    try {
      const preview = await deps.previewImagePrompt(
        targetPlaythroughId,
        request.message.id,
        undefined,
        controller.signal,
      );
      if (
        controller.signal.aborted ||
        !isRequestCurrent(runtime.session, ticket)
      ) {
        return;
      }
      set({
        imagePromptError: null,
        imagePromptRequest: {
          ...request,
          prompt: preview.prompt,
          negativePrompt: preview.negativePrompt,
          warnings: preview.warnings,
          promptDurationMs: preview.promptDurationMs,
          writerPrompt: preview.writerPrompt,
          writerNegative: preview.writerNegative,
          promptRequest: preview.promptRequest,
          promptResponse: preview.promptResponse,
          context: preview.context,
        },
      });
    } catch (e) {
      if (!isRequestCurrent(runtime.session, ticket)) return;
      if (isAbortError(e)) {
        set({ cancelledNotice: "Image prompt cancelled." });
      } else {
        set({
          imagePromptError:
            e instanceof Error
              ? e.message
              : "Failed to re-run image prompt — nothing was changed.",
        });
      }
    } finally {
      if (runtime.imageAbortController === controller) {
        runtime.imageAbortController = null;
      }
      if (isRequestCurrent(runtime.session, ticket)) {
        set({
          imagePreviewMessageId: null,
          imagePromptStartedAt: null,
        });
      }
    }
  }

  function requestDeleteImage(message: ChatMessage, file: string) {
    const {
      playthrough,
      imageGeneratingId,
      imagePreviewMessageId,
      imageDeletingId,
    } = get();
    if (
      !playthrough ||
      imageGeneratingId ||
      imagePreviewMessageId ||
      imageDeletingId
    ) {
      return;
    }
    const image = (message.images ?? []).find((i) => i.file === file);
    set({
      deleteImageTarget: {
        messageId: message.id,
        file,
        prompt: image?.prompt ?? "",
      },
    });
  }

  async function confirmDeleteImage() {
    const { playthrough, deleteImageTarget: target, imageDeletingId } = get();
    if (!playthrough || !target || imageDeletingId) return;
    const targetPlaythroughId = playthrough.id;
    const ticket = beginSlotRequest(runtime.session, "image");
    set({
      cancelledNotice: null,
      failedNotice: null,
      imageDeletingId: target.messageId,
    });
    const startTime = performance.now();
    try {
      const res = await deps.deleteMessageImage(
        targetPlaythroughId,
        target.messageId,
        target.file,
      );
      if (!isRequestCurrent(runtime.session, ticket)) return;
      set({
        playthrough: res.playthrough,
        deleteImageTarget: null,
      });
    } catch (e) {
      if (!isRequestCurrent(runtime.session, ticket)) return;
      set({ deleteImageTarget: null });
      reportImageFailure(
        e,
        startTime,
        "Removing the image failed — nothing was changed.",
      );
    } finally {
      if (isRequestCurrent(runtime.session, ticket)) {
        set({ imageDeletingId: null });
      }
    }
  }

  async function runImageRetry(
    message: ChatMessage,
    file: string,
    body: string,
  ) {
    const image = (message.images ?? []).find((i) => i.file === file);
    await handleGenerateImage(message, {
      rawRequest: body,
      replaceFile: file,
      imageProviderId: image?.providerId || undefined,
    });
  }

  function requestImageRetry(message: ChatMessage, file: string) {
    if (!get().playthrough || imageActionBusy()) return;
    const image = (message.images ?? []).find((i) => i.file === file);
    if (!image?.request) return;
    if (deps.getChatPreferences().alwaysDiscardOldImage) {
      void runImageRetry(message, image.file, image.request);
      return;
    }
    set({
      retryImageTarget: {
        message,
        file: image.file,
        body: image.request,
        prompt: image.prompt ?? "",
      },
    });
  }

  async function confirmImageRetry(discardAlways: boolean) {
    const target = get().retryImageTarget;
    set({ retryImageTarget: null });
    if (!target) return;
    if (discardAlways) deps.setAlwaysDiscardOldImage(true);
    await runImageRetry(target.message, target.file, target.body);
  }

  function cancelImageRetry() {
    set({ retryImageTarget: null });
  }

  async function openImageRequestEditor(message: ChatMessage, file: string) {
    const playthrough = get().playthrough;
    if (!playthrough || imageActionBusy()) return;
    const image = (message.images ?? []).find((i) => i.file === file);
    if (!image?.request) return;
    const targetPlaythroughId = playthrough.id;
    const expectedEpoch = runtime.session.sessionEpoch;
    const connection = await resolveImageOwner(image.providerId);
    if (
      !isSessionCurrent(runtime.session, targetPlaythroughId, expectedEpoch)
    ) {
      return;
    }
    set({
      imageRequestEditor: {
        message,
        file: image.file,
        image,
        body: formatImageRequestBody(image.request),
        connection: connection
          ? {
              label: connection.label,
              model: connection.model,
              apiStyle: connection.apiStyle,
            }
          : null,
      },
    });
  }

  function closeImageRequestEditor() {
    set({ imageRequestEditor: null });
  }

  async function saveImageRequestBody(body: string): Promise<string | null> {
    const { imageRequestEditor: editor, playthrough } = get();
    if (!editor || !playthrough || imageActionBusy()) return null;
    const check = checkImageRequestBody(body);
    if (!check.ok) return check.error;
    const targetPlaythroughId = playthrough.id;
    const ticket = beginSlotRequest(runtime.session, "image");
    set({
      imageSaving: true,
      cancelledNotice: null,
      failedNotice: null,
    });
    try {
      const res = await deps.saveMessageImageRequest(
        targetPlaythroughId,
        editor.message.id,
        editor.file,
        JSON.stringify(check.value),
      );
      if (!isRequestCurrent(runtime.session, ticket)) return null;
      set({
        playthrough: res.playthrough,
        imageRequestEditor: null,
      });
      return null;
    } catch (error) {
      if (!isRequestCurrent(runtime.session, ticket)) return null;
      return error instanceof Error ? error.message : String(error);
    } finally {
      if (isRequestCurrent(runtime.session, ticket)) {
        set({ imageSaving: false });
      }
    }
  }

  async function resendEditedImageRequest(
    body: string,
  ): Promise<string | null> {
    const { imageRequestEditor: editor, playthrough } = get();
    if (!editor || !playthrough || imageActionBusy()) return null;
    const check = checkImageRequestBody(body);
    if (!check.ok) return check.error;
    const serialized = JSON.stringify(check.value);
    const targetPlaythroughId = playthrough.id;
    const ticket = beginSlotRequest(runtime.session, "image");
    set({
      imageSaving: true,
      cancelledNotice: null,
      failedNotice: null,
    });
    let updatedMessage = editor.message;
    let savedOk = false;
    try {
      const res = await deps.saveMessageImageRequest(
        targetPlaythroughId,
        editor.message.id,
        editor.file,
        serialized,
      );
      if (!isRequestCurrent(runtime.session, ticket)) return null;
      set({
        playthrough: res.playthrough,
        imageRequestEditor: null,
      });
      updatedMessage =
        res.playthrough.messages.find((m) => m.id === editor.message.id) ??
        editor.message;
      savedOk = true;
    } catch (error) {
      if (!isRequestCurrent(runtime.session, ticket)) return null;
      return error instanceof Error ? error.message : String(error);
    } finally {
      if (isRequestCurrent(runtime.session, ticket)) {
        set({ imageSaving: false });
      }
    }
    if (!savedOk) return null;

    if (deps.getChatPreferences().alwaysDiscardOldImage) {
      void runImageRetry(updatedMessage, editor.file, serialized);
      return null;
    }
    set({
      retryImageTarget: {
        message: updatedMessage,
        file: editor.file,
        body: serialized,
        prompt:
          typeof check.value.prompt === "string"
            ? check.value.prompt
            : (editor.image?.prompt ?? ""),
      },
    });
    return null;
  }

  async function generateNewFromImageRequest(
    body: string,
  ): Promise<string | null> {
    const { imageRequestEditor: editor, playthrough } = get();
    if (!editor || !playthrough || imageActionBusy()) return null;
    const check = checkImageRequestBody(body);
    if (!check.ok) return check.error;
    const serialized = JSON.stringify(check.value);
    set({ imageRequestEditor: null });
    void handleGenerateImage(editor.message, {
      rawRequest: serialized,
      imageProviderId: editor.image?.providerId || undefined,
    });
    return null;
  }

  return {
    handleGenerateImage,
    maybeAutoGenerateImage,
    handleCancelImage,
    stopImageProgress,
    closeImagePrompt,
    rerunImagePrompt,
    requestDeleteImage,
    confirmDeleteImage,
    requestImageRetry,
    confirmImageRetry,
    cancelImageRetry,
    openImageRequestEditor,
    closeImageRequestEditor,
    saveImageRequestBody,
    resendEditedImageRequest,
    generateNewFromImageRequest,
  };
}
