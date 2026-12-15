import type {
  ActivatedLorebookEntryInfo,
  AuthorNote,
  ChapterOpeningMode,
  CharacterContextScope,
  CharacterInstance,
  ChatMessage,
  ClothingItem,
  InventoryActionInput,
  MemoryEvent,
  Playthrough,
  PlaythroughCover,
  PlaythroughListResponse,
  PromptConfig,
} from "../../schemas";
import type { RevertRequestAnchor } from "../../engine/chapterRevert";
import { buildStoryExportFileName } from "../../engine/storyExport";
import {
  createSseFrameParser,
  type TurnStreamEvent,
} from "../../engine/turnStreamParser";
import { ApiError, parseApiErrorMessage, request } from "./client";
import { getPreset, getPromptConfig } from "./providers";
import {
  downloadBlob,
  parseContentDispositionFilename,
  sanitizeFilenameSlug,
} from "../utils/download";

export type TokenBreakdown = {
  modules: number;
  outputFormat: number;
  lorebook: number;
  storySoFar: number;
  stateSummary: number;
  chatHistory: number;
  memoryEvents: number;
  lorebookDepth: number;
  userInput: number;
};

export type TokenUsage = {
  estimated: number;
  contextWindow: number;
  breakdown: TokenBreakdown;
  /** Real prompt/completion tokens from the provider's last response, when reported. */
  measured?: { promptTokens: number; completionTokens?: number };
  castPresence?: { present: number; absent: number };
  /** Characters of visible current-chapter history excluded by the token budget. */
  droppedHistoryChars?: number;
  /** Count of visible current-chapter messages excluded by the token budget. */
  droppedHistoryMessages?: number;
  /** Compact lorebook entries activated during prompt assembly (omitted when empty). */
  activatedLorebookEntries?: ActivatedLorebookEntryInfo[];
};

export type TurnResponse = {
  narrative: string;
  choices?: string[];
  state: Playthrough;
  applied: string[];
  rejected: string[];
  warnings: string[];
  tokenUsage: TokenUsage;
  rawInput?: string;
  rawOutput?: string;
  finishReason?: string | null;
};

export type WorldStateAction = "add" | "delete" | "edit";

export type FleshOutDraftResult = {
  character: CharacterInstance;
  content: string;
  storyContext: string;
};
/** @deprecated Use FleshOutDraftResult */
export type PromoteDraftResult = FleshOutDraftResult;

export type ScenarioPreferences = {
  name: string;
  setting?: string;
  allowAdditionalCharacters?: boolean;
};

export type GeneratePlaythroughResponse = {
  state: Playthrough;
  choices?: string[];
  tokenUsage: TokenUsage;
  rawInput?: string;
  rawOutput?: string;
  finishReason?: string | null;
};

export type CloseChapterBody = {
  /** How the next chapter opens. `custom` needs `openingMessage` — the route refuses it without. */
  openingMode: ChapterOpeningMode;
  /** The player's own message to open the new chapter with: it becomes that chapter's first
   *  message, not part of the chapter being closed. */
  openingMessage?: string;
  /** The text connection to close with; absent = the stored chapter preference, then the
   *  active connection. */
  providerId?: string;
};

export type PlaythroughLineageFilter = "parents" | "grouped" | "children";

export type ListPlaythroughsOptions = {
  page?: number;
  pageSize?: number | "all";
  search?: string;
  tags?: string[];
  sortBy?: "updatedAt" | "name" | "turn";
  sortDir?: "asc" | "desc";
  lineageFilter?: PlaythroughLineageFilter;
};

export function listPlaythroughs(
  options?: ListPlaythroughsOptions,
): Promise<PlaythroughListResponse> {
  const query = new URLSearchParams();
  if (options?.page) query.set("page", String(options.page));
  if (options?.pageSize) query.set("pageSize", String(options.pageSize));
  if (options?.search) query.set("search", options.search);
  if (options?.tags && options.tags.length > 0) {
    query.set("tags", options.tags.join(","));
  }
  if (options?.sortBy) query.set("sortBy", options.sortBy);
  if (options?.sortDir) query.set("sortDir", options.sortDir);
  if (options?.lineageFilter) {
    query.set("lineageFilter", options.lineageFilter);
  }
  const q = query.toString();
  return request<PlaythroughListResponse>(
    `/api/playthroughs${q ? `?${q}` : ""}`,
  );
}

export function getPlaythrough(id: string): Promise<Playthrough> {
  return request<Playthrough>(`/api/playthroughs/${id}`);
}

export type CardGreetingOption = {
  characterTemplateId: string;
  greetingIndex?: number;
};

export function createPlaythrough(
  name: string,
  personaId?: string,
  castIds?: string[],
  blank?: boolean,
  lorebookIds?: string[],
  setting?: string,
  cardGreeting?: CardGreetingOption,
): Promise<Playthrough> {
  return request<Playthrough>("/api/playthroughs", {
    method: "POST",
    body: JSON.stringify({
      name,
      personaId,
      castIds,
      blank,
      lorebookIds,
      setting,
      ...(cardGreeting ? { cardGreeting } : {}),
    }),
  });
}

export type { TurnStreamEvent };

export type SendTurnOptions = {
  /** Hide the synthetic user message in the visible chat (the "Continue" flow
   *  sends a hidden continuation instruction so the model replies to the
   *  player's last visible message). */
  hideUserMessage?: boolean;
  /** Optional transient one-shot `[OOC]` director note for this turn only. */
  oocDirective?: string;
  /** When provided, streams incremental `thinking` and `narrative` events from
   *  `POST /api/turn/stream` and still resolves with the final `TurnResponse`. */
  onStreamEvent?: (event: TurnStreamEvent) => void;
};

export type ImpersonateResponse = {
  draft: string;
  durationMs?: number;
  model?: string;
};

export type ManualMessageRole = "user" | "assistant";

export type InsertManualMessageResponse = {
  state: Playthrough;
  message: ChatMessage;
};

function makeAbortError(): Error {
  const err = new Error("Request aborted");
  err.name = "AbortError";
  return err;
}

function parseValidatedTurnResponse(
  rawText: string,
  errorLabel: string,
): TurnResponse {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new ApiError(errorLabel, 502, rawText);
  }
  if (
    !parsed ||
    typeof parsed !== "object" ||
    Array.isArray(parsed) ||
    !("state" in parsed) ||
    !parsed.state ||
    typeof parsed.state !== "object"
  ) {
    throw new ApiError(errorLabel, 502, rawText);
  }
  return parsed as TurnResponse;
}

export type RetryMode = "swipe" | "replace";

export type RetryTurnOptions = {
  mode?: RetryMode;
  onStreamEvent?: (event: TurnStreamEvent) => void;
};

export type SelectHeadSwipeResponse = {
  state: Playthrough;
  choices?: string[];
};

async function consumeTurnSseStream(
  response: Response,
  onStreamEvent: (event: TurnStreamEvent) => void,
  signal?: AbortSignal,
): Promise<TurnResponse> {
  if (!response.ok) {
    const text = await response.text();
    throw new ApiError(
      parseApiErrorMessage(text, response.status),
      response.status,
      text,
    );
  }

  const contentType = (
    response.headers.get("content-type") ?? ""
  ).toLowerCase();
  if (contentType.includes("application/json") || !response.body) {
    const text = await response.text();
    return parseValidatedTurnResponse(
      text,
      "Malformed response payload from turn endpoint.",
    );
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8");
  const sseParser = createSseFrameParser();
  let finalResponse: TurnResponse | null = null;

  const handleFrames = (frames: ReturnType<typeof sseParser.push>) => {
    let pendingNarrative = "";
    const flushPendingNarrative = () => {
      if (!pendingNarrative) return;
      const delta = pendingNarrative;
      pendingNarrative = "";
      onStreamEvent({ type: "narrative", delta });
    };

    try {
      for (const frame of frames) {
        if (frame.event === "thinking") {
          flushPendingNarrative();
          onStreamEvent({ type: "thinking" });
          continue;
        }
        if (frame.event === "narrative") {
          try {
            const parsed = JSON.parse(frame.data) as { delta?: unknown };
            if (typeof parsed.delta === "string" && parsed.delta.length > 0) {
              pendingNarrative += parsed.delta;
            }
          } catch {
            // Ignore malformed delta frame
          }
          continue;
        }
        if (frame.event === "done") {
          flushPendingNarrative();
          finalResponse = parseValidatedTurnResponse(
            frame.data,
            "Malformed completion payload from turn stream.",
          );
          continue;
        }
        if (frame.event === "error") {
          flushPendingNarrative();
          let message = "Stream failed";
          let status = 502;
          try {
            const parsed = JSON.parse(frame.data) as {
              error?: unknown;
              status?: unknown;
            };
            if (typeof parsed.error === "string" && parsed.error) {
              message = parsed.error;
            }
            if (
              typeof parsed.status === "number" &&
              Number.isInteger(parsed.status) &&
              parsed.status >= 100 &&
              parsed.status <= 599
            ) {
              status = parsed.status;
            }
          } catch {
            if (frame.data) message = frame.data;
          }
          throw new ApiError(message, status, frame.data);
        }
      }
    } finally {
      flushPendingNarrative();
    }
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      const chunk = decoder.decode(value, { stream: true });
      handleFrames(sseParser.push(chunk));
    }
    const trailing = decoder.decode();
    if (trailing) {
      handleFrames(sseParser.push(trailing));
    }
    handleFrames(sseParser.flush());
  } catch (error) {
    await reader.cancel().catch(() => {});
    if (finalResponse) {
      return finalResponse;
    }
    if (signal?.aborted) {
      throw makeAbortError();
    }
    throw error;
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Reader already released
    }
  }

  if (!finalResponse) {
    if (signal?.aborted) {
      throw makeAbortError();
    }
    throw new ApiError(
      "The streaming response ended before completing the turn.",
      502,
      "",
    );
  }
  return finalResponse;
}

async function sendTurnStream(
  playthroughId: string,
  input: string,
  suggestedChoicesEnabled: boolean,
  hideUserMessage: boolean,
  onStreamEvent: (event: TurnStreamEvent) => void,
  signal?: AbortSignal,
  oocDirective?: string,
): Promise<TurnResponse> {
  const trimmedOoc = oocDirective?.trim();
  const response = await fetch("/api/turn/stream", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
    },
    body: JSON.stringify({
      playthroughId,
      input,
      suggestedChoicesEnabled,
      hideUserMessage,
      ...(trimmedOoc ? { oocDirective: trimmedOoc } : {}),
    }),
    signal,
  });
  return consumeTurnSseStream(response, onStreamEvent, signal);
}

export async function retryTurnStream(
  playthroughId: string,
  messageId: string,
  suggestedChoicesEnabled: boolean,
  onStreamEvent: (event: TurnStreamEvent) => void,
  signal?: AbortSignal,
  mode?: RetryMode,
): Promise<TurnResponse> {
  const response = await fetch(`/api/playthroughs/${playthroughId}/retry/stream`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
    },
    body: JSON.stringify({
      messageId,
      suggestedChoicesEnabled,
      ...(mode ? { mode } : {}),
    }),
    signal,
  });
  return consumeTurnSseStream(response, onStreamEvent, signal);
}

export function selectHeadSwipe(
  playthroughId: string,
  messageId: string,
  index: number,
): Promise<SelectHeadSwipeResponse> {
  return request<SelectHeadSwipeResponse>(
    `/api/playthroughs/${playthroughId}/swipe`,
    {
      method: "POST",
      body: JSON.stringify({ messageId, index }),
    },
  );
}

export function sendTurn(
  playthroughId: string,
  input: string,
  suggestedChoicesEnabled: boolean,
  signal?: AbortSignal,
  options?: SendTurnOptions,
): Promise<TurnResponse> {
  const trimmedOoc = options?.oocDirective?.trim();
  if (options?.onStreamEvent) {
    return sendTurnStream(
      playthroughId,
      input,
      suggestedChoicesEnabled,
      options.hideUserMessage ?? false,
      options.onStreamEvent,
      signal,
      trimmedOoc,
    );
  }
  return request<TurnResponse>("/api/turn", {
    method: "POST",
    body: JSON.stringify({
      playthroughId,
      input,
      suggestedChoicesEnabled,
      hideUserMessage: options?.hideUserMessage ?? false,
      ...(trimmedOoc ? { oocDirective: trimmedOoc } : {}),
    }),
    signal,
  });
}

export function impersonateTurn(
  playthroughId: string,
  guidance?: string,
  signal?: AbortSignal,
): Promise<ImpersonateResponse> {
  const trimmed = guidance?.trim();
  return request<ImpersonateResponse>(
    `/api/playthroughs/${playthroughId}/impersonate`,
    {
      method: "POST",
      body: JSON.stringify(trimmed ? { guidance: trimmed } : {}),
      signal,
    },
  );
}

export function insertManualMessage(
  playthroughId: string,
  role: ManualMessageRole,
  content: string,
): Promise<InsertManualMessageResponse> {
  return request<InsertManualMessageResponse>(
    `/api/playthroughs/${playthroughId}/messages/manual`,
    {
      method: "POST",
      body: JSON.stringify({ role, content }),
    },
  );
}

export function retryTurn(
  playthroughId: string,
  messageId: string,
  suggestedChoicesEnabled: boolean,
  signal?: AbortSignal,
  options?: RetryTurnOptions,
): Promise<TurnResponse> {
  if (options?.onStreamEvent) {
    return retryTurnStream(
      playthroughId,
      messageId,
      suggestedChoicesEnabled,
      options.onStreamEvent,
      signal,
      options.mode ?? "replace",
    );
  }
  return request<TurnResponse>(`/api/playthroughs/${playthroughId}/retry`, {
    method: "POST",
    body: JSON.stringify({
      messageId,
      suggestedChoicesEnabled,
      ...(options?.mode ? { mode: options.mode } : {}),
    }),
    // Same as sendTurn: the retry runs inline, so it needs the same cancel path.
    signal,
  });
}

export function getContextUsage(
  playthroughId: string,
  choicesEnabled: boolean,
): Promise<TokenUsage> {
  return request<TokenUsage>(
    `/api/playthroughs/${playthroughId}/context-usage?choices=${choicesEnabled}`,
  );
}

export function editMessage(
  playthroughId: string,
  messageId: string,
  content: string,
): Promise<Playthrough> {
  return request<Playthrough>(
    `/api/playthroughs/${playthroughId}/messages/${messageId}`,
    {
      method: "PUT",
      body: JSON.stringify({ content }),
    },
  );
}

/** Deletes a message and everything after it (inclusive), reverting world state. */
export function truncatePlaythrough(
  playthroughId: string,
  messageId: string,
): Promise<Playthrough> {
  return request<Playthrough>(`/api/playthroughs/${playthroughId}/truncate`, {
    method: "POST",
    body: JSON.stringify({ messageId }),
  });
}

/** Reverts to an archived chapter or an archived response: everything from the anchor on is
 *  discarded, the anchor's chapter becomes the running one, and its summary is discarded.
 *  Nothing regenerates. */
export function revertToAnchor(
  playthroughId: string,
  anchor: RevertRequestAnchor,
): Promise<Playthrough> {
  return request<Playthrough>(`/api/playthroughs/${playthroughId}/revert`, {
    method: "POST",
    body: JSON.stringify({ anchor }),
  });
}

/** Persists the per-playthrough input draft (empty content clears it). */
export function saveDraft(
  playthroughId: string,
  content: string,
): Promise<{ ok: boolean; draftUpdatedAt: string }> {
  return request<{ ok: boolean; draftUpdatedAt: string }>(
    `/api/playthroughs/${playthroughId}/draft`,
    {
      method: "PUT",
      body: JSON.stringify({ content }),
    },
  );
}

export function worldStateAction(
  playthroughId: string,
  worldStateId: string,
  action: WorldStateAction,
  name?: string,
  description?: string,
): Promise<Playthrough> {
  return request<Playthrough>(
    `/api/playthroughs/${playthroughId}/world-state-action`,
    {
      method: "POST",
      body: JSON.stringify({ worldStateId, action, name, description }),
    },
  );
}

export type EditPlayerPayload = {
  name?: string;
  description?: string;
  bodyType?: string;
  appearance?: string;
  conditions?: string[];
  flags?: string[];
  clothing?: ClothingItem[];
};

export function editPlayer(
  playthroughId: string,
  payload: EditPlayerPayload,
): Promise<Playthrough> {
  return request<Playthrough>(`/api/playthroughs/${playthroughId}/player`, {
    method: "PUT",
    body: JSON.stringify(payload),
  });
}

export type InventoryActionPayload = InventoryActionInput;

export function inventoryAction(
  playthroughId: string,
  payload: InventoryActionPayload,
): Promise<Playthrough> {
  return request<Playthrough>(
    `/api/playthroughs/${playthroughId}/inventory-action`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export function addCharacterFromLibrary(
  playthroughId: string,
  templateId: string,
  inScene = true,
): Promise<Playthrough> {
  return request<Playthrough>(
    `/api/playthroughs/${playthroughId}/characters/from-library`,
    {
      method: "POST",
      body: JSON.stringify({ templateId, inScene }),
    },
  );
}

export async function downloadStoryExport(
  id: string,
  name: string,
  format: "md" | "txt" = "md",
): Promise<string> {
  const res = await fetch(
    `/api/playthroughs/${encodeURIComponent(id)}/export-story?format=${format}`,
  );
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(
      parseApiErrorMessage(text, res.status, "Failed to export story."),
    );
  }
  const fallbackFileName = buildStoryExportFileName(name, format);
  const filename = parseContentDispositionFilename(
    res.headers.get("Content-Disposition"),
    fallbackFileName,
  );
  const blob = await res.blob();
  downloadBlob(blob, filename);
  return filename;
}

export type FleshOutOptions = {
  content?: string;
  scope?: CharacterContextScope;
  recentCount?: number;
  signal?: AbortSignal;
};

export type GenerateCharacterPayload = {
  prompt?: string;
  tier?: "simple" | "detailed";
  inScene?: boolean;
  scope?: CharacterContextScope;
  recentCount?: number;
  signal?: AbortSignal;
};

export type GenerateCharacterResult = {
  state: Playthrough;
  character: CharacterInstance;
};

export function fleshOutCharacter(
  playthroughId: string,
  characterId: string,
  contentOrOptions?: string | FleshOutOptions,
  signal?: AbortSignal,
): Promise<Playthrough> {
  const opts: FleshOutOptions =
    typeof contentOrOptions === "string"
      ? { content: contentOrOptions, signal }
      : (contentOrOptions ?? { signal });

  return request<Playthrough>(
    `/api/playthroughs/${playthroughId}/characters/${characterId}/flesh-out`,
    {
      method: "POST",
      body: JSON.stringify({
        ...(opts.content !== undefined ? { content: opts.content } : {}),
        ...(opts.scope ? { scope: opts.scope } : {}),
        ...(opts.recentCount ? { recentCount: opts.recentCount } : {}),
      }),
      signal: opts.signal ?? signal,
    },
  );
}

export function generatePlaythroughCharacter(
  playthroughId: string,
  payload: GenerateCharacterPayload,
  signal?: AbortSignal,
): Promise<GenerateCharacterResult> {
  return request<GenerateCharacterResult>(
    `/api/playthroughs/${playthroughId}/characters/generate`,
    {
      method: "POST",
      body: JSON.stringify({
        prompt: payload.prompt,
        tier: payload.tier ?? "simple",
        inScene: payload.inScene !== false,
        ...(payload.scope ? { scope: payload.scope } : {}),
        ...(payload.recentCount ? { recentCount: payload.recentCount } : {}),
      }),
      signal: signal ?? payload.signal,
    },
  );
}

export function fleshOutCharacterDraft(
  playthroughId: string,
  characterId: string,
  options?: FleshOutOptions | AbortSignal,
): Promise<FleshOutDraftResult> {
  const opts: FleshOutOptions =
    options instanceof AbortSignal ? { signal: options } : (options ?? {});
  return request<FleshOutDraftResult>(
    `/api/playthroughs/${playthroughId}/characters/${characterId}/flesh-out/draft`,
    {
      method: "POST",
      body: JSON.stringify({
        ...(opts.scope ? { scope: opts.scope } : {}),
        ...(opts.recentCount ? { recentCount: opts.recentCount } : {}),
      }),
      signal: opts.signal,
    },
  );
}

export function revertCharacterToSimple(
  playthroughId: string,
  characterId: string,
): Promise<Playthrough> {
  return request<Playthrough>(
    `/api/playthroughs/${playthroughId}/characters/${characterId}/revert-to-simple`,
    {
      method: "POST",
    },
  );
}

export function deletePlaythrough(
  id: string,
  options?: { deleteBranches?: boolean },
): Promise<void> {
  const query = options?.deleteBranches ? "?deleteBranches=true" : "";
  return request<void>(`/api/playthroughs/${id}${query}`, { method: "DELETE" });
}

export function renamePlaythrough(
  id: string,
  name: string,
): Promise<Playthrough> {
  return request<Playthrough>(`/api/playthroughs/${id}`, {
    method: "PUT",
    body: JSON.stringify({ name }),
  });
}

export function updatePlaythroughTags(
  id: string,
  tags: string[],
): Promise<Playthrough> {
  return request<Playthrough>(`/api/playthroughs/${id}/tags`, {
    method: "PUT",
    body: JSON.stringify({ tags }),
  });
}

export type SuggestPlaythroughTagsOptions = {
  providerId?: string;
  currentTags?: string[];
  libraryTags?: string[];
  guidance?: string;
  includeWorldState?: boolean;
  includeCastAndPersona?: boolean;
  includeChaptersAndTimeline?: boolean;
  includeCurrentChapterMessages?: boolean;
};

export function suggestPlaythroughTags(
  id: string,
  options: SuggestPlaythroughTagsOptions = {},
  signal?: AbortSignal,
): Promise<{ tags: string[] }> {
  return request<{ tags: string[] }>(`/api/playthroughs/${id}/suggest-tags`, {
    method: "POST",
    body: JSON.stringify(options),
    signal,
  });
}

export function duplicatePlaythrough(id: string): Promise<Playthrough> {
  return request<Playthrough>(`/api/playthroughs/${id}/duplicate`, {
    method: "POST",
  });
}

/** The manual cover choice: which stored image. How the frame is shaped and filled is a display
 *  setting (Settings → Interface & Appearance → Cover Art), not a property of the choice. */
export type PlaythroughCoverChoice = Pick<PlaythroughCover, "file">;

export function setPlaythroughCover(
  id: string,
  cover: PlaythroughCoverChoice,
): Promise<Playthrough> {
  return request<Playthrough>(`/api/playthroughs/${id}/cover`, {
    method: "POST",
    body: JSON.stringify(cover),
  });
}

/** Clears the manual choice, handing the card back to the automatic chain (latest image →
 *  present cast → placeholder). */
export function clearPlaythroughCover(id: string): Promise<Playthrough> {
  return request<Playthrough>(`/api/playthroughs/${id}/cover`, {
    method: "DELETE",
  });
}

export function branchPlaythrough(
  id: string,
  messageId: string,
  name?: string,
): Promise<Playthrough> {
  return request<Playthrough>(`/api/playthroughs/${id}/branch`, {
    method: "POST",
    body: JSON.stringify({ messageId, name }),
  });
}

export function listPlaythroughTimelines(
  id: string,
): Promise<{ timelines: Playthrough[] }> {
  return request<{ timelines: Playthrough[] }>(
    `/api/playthroughs/${id}/timelines`,
  );
}

export function updateChapter(
  id: string,
  chapterId: string,
  updates: {
    name?: string;
    shortDescription?: string;
    fullSummary?: string;
  },
): Promise<Playthrough> {
  return request<Playthrough>(
    `/api/playthroughs/${id}/chapters/${chapterId}`,
    {
      method: "PUT",
      body: JSON.stringify(updates),
    },
  );
}

export function updateMetaSummary(
  id: string,
  summary: string,
): Promise<Playthrough> {
  return request<Playthrough>(`/api/playthroughs/${id}/meta-summary`, {
    method: "PUT",
    body: JSON.stringify({ summary }),
  });
}

export function recompactMetaSummary(
  id: string,
  signal?: AbortSignal,
): Promise<Playthrough> {
  return request<Playthrough>(
    `/api/playthroughs/${id}/meta-summary/recompact`,
    {
      method: "POST",
      signal,
    },
  );
}

export function getGenerationProgress(
  sessionId: string,
): Promise<{ active: boolean; phase?: string }> {
  return request<{ active: boolean; phase?: string }>(
    `/api/playthroughs/generate/progress?sessionId=${sessionId}`,
  );
}

export function generatePlaythrough(
  preferences: ScenarioPreferences,
  personaId?: string,
  castIds?: string[],
  generateOpeningChoices?: boolean,
  openingMode?: "quick" | "fleshedOut",
  lorebookIds?: string[],
  presetId?: string,
  /** The text connection to generate with; absent = the server's stored preference,
   *  then the active connection. */
  providerId?: string,
  signal?: AbortSignal,
  sessionId?: string,
): Promise<GeneratePlaythroughResponse> {
  return request<GeneratePlaythroughResponse>("/api/playthroughs/generate", {
    method: "POST",
    body: JSON.stringify({
      ...preferences,
      personaId,
      castIds,
      generateOpeningChoices,
      openingMode,
      lorebookIds,
      ...(presetId ? { presetId } : {}),
      ...(providerId ? { providerId } : {}),
      ...(sessionId ? { sessionId } : {}),
    }),
    signal,
  });
}

export function closeChapter(
  playthroughId: string,
  body: CloseChapterBody,
  signal?: AbortSignal,
): Promise<{ state: Playthrough; tokenUsage: TokenUsage; warnings?: string[] }> {
  return request<{
    state: Playthrough;
    tokenUsage: TokenUsage;
    warnings?: string[];
  }>(`/api/playthroughs/${playthroughId}/close-chapter`, {
    method: "POST",
    body: JSON.stringify(body),
    signal,
  });
}

export function resummarizeChapter(
  playthroughId: string,
  chapterId: string,
  signal?: AbortSignal,
): Promise<Playthrough> {
  return request<Playthrough>(
    `/api/playthroughs/${playthroughId}/chapters/${chapterId}/resummarize`,
    {
      method: "POST",
      signal,
    },
  );
}

export type PlaythroughContextPayload = {
  scenarioDescription?: string;
  lorebookIds?: string[];
  authorNote?: AuthorNote | null;
  textProviderId?: string | null;
  presetId?: string | null;
};

export function updatePlaythroughContext(
  playthroughId: string,
  payload: PlaythroughContextPayload,
): Promise<Playthrough> {
  return request<Playthrough>(`/api/playthroughs/${playthroughId}/context`, {
    method: "PUT",
    body: JSON.stringify(payload),
  });
}

/**
 * Resolve the effective `PromptConfig` for a playthrough client-side (ADR-0003):
 * when `presetId` is pinned to an existing saved preset, return that saved preset's
 * config; otherwise (unpinned or deleted pin) fall back to the live global
 * Working Prompt Config.
 */
export async function resolveEffectivePlaythroughPromptConfig(
  presetId?: string | null,
): Promise<PromptConfig | null> {
  const trimmed = presetId?.trim() || null;
  const [pinnedPreset, promptState] = await Promise.all([
    trimmed ? getPreset(trimmed).catch(() => null) : Promise.resolve(null),
    getPromptConfig().catch(() => null),
  ]);
  return pinnedPreset ?? promptState?.promptConfig ?? null;
}

export type CreateMemoryEventPayload = {
  summary: string;
  turn?: number;
  type?: string;
  importance?: number;
  tags?: string[];
  pinned?: boolean;
  characterInstanceId?: string;
  chapterId?: string;
};

export type UpdateMemoryEventPayload = {
  summary?: string;
  turn?: number;
  type?: string;
  importance?: number;
  tags?: string[];
  pinned?: boolean;
  characterInstanceId?: string | null;
};

export type MemoryEventBackfillResponse = {
  state: Playthrough;
  embeddedCount: number;
  skippedCount: number;
  failedCount: number;
  error?: string;
};

export function createMemoryEvent(
  playthroughId: string,
  payload: CreateMemoryEventPayload,
): Promise<{ state: Playthrough; event: MemoryEvent }> {
  return request<{ state: Playthrough; event: MemoryEvent }>(
    `/api/playthroughs/${playthroughId}/memory-events`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export function updateMemoryEvent(
  playthroughId: string,
  eventId: string,
  payload: UpdateMemoryEventPayload,
): Promise<{ state: Playthrough; event: MemoryEvent }> {
  return request<{ state: Playthrough; event: MemoryEvent }>(
    `/api/playthroughs/${playthroughId}/memory-events/${encodeURIComponent(eventId)}`,
    {
      method: "PUT",
      body: JSON.stringify(payload),
    },
  );
}

export function deleteMemoryEvent(
  playthroughId: string,
  eventId: string,
): Promise<{ state: Playthrough }> {
  return request<{ state: Playthrough }>(
    `/api/playthroughs/${playthroughId}/memory-events/${encodeURIComponent(eventId)}`,
    {
      method: "DELETE",
    },
  );
}

export function backfillMemoryEvents(
  playthroughId: string,
  options?: { force?: boolean; signal?: AbortSignal },
): Promise<MemoryEventBackfillResponse> {
  return request<MemoryEventBackfillResponse>(
    `/api/playthroughs/${playthroughId}/memory-events/backfill`,
    {
      method: "POST",
      body: JSON.stringify({
        ...(options?.force ? { force: true } : {}),
      }),
      signal: options?.signal,
    },
  );
}

export type ImportPlaythroughArchiveResponse = {
  playthrough: Playthrough;
  importedCount: number;
  imageCount: number;
  warnings: string[];
};

export type ExportPlaythroughArchiveOptions = {
  includeTimelines?: boolean;
};

/**
 * Download a portable `.blplay.zip` playthrough archive (or entire Timeline
 * Tree when `includeTimelines` is true).
 */
export async function downloadPlaythroughExport(
  id: string,
  name: string,
  options?: ExportPlaythroughArchiveOptions,
): Promise<void> {
  const query = new URLSearchParams();
  if (options?.includeTimelines) {
    query.set("includeTimelines", "true");
  }
  const q = query.toString();
  const res = await fetch(
    `/api/playthroughs/${encodeURIComponent(id)}/export${q ? `?${q}` : ""}`,
  );
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(
      parseApiErrorMessage(
        text,
        res.status,
        "Failed to export playthrough archive.",
      ),
    );
  }

  const fallbackSlug = sanitizeFilenameSlug(name, "playthrough");
  const filename = parseContentDispositionFilename(
    res.headers.get("Content-Disposition"),
    options?.includeTimelines
      ? `${fallbackSlug}.timelines.blplay.zip`
      : `${fallbackSlug}.blplay.zip`,
  );

  const blob = await res.blob();
  downloadBlob(blob, filename);
}

/**
 * Upload a `.blplay.zip` playthrough archive (or bare `.json` playthrough backup)
 * as raw binary bytes so multi-MB archives avoid base64 JSON bloat.
 */
export async function importPlaythroughArchive(
  file: File,
): Promise<ImportPlaythroughArchiveResponse> {
  const lower = file.name.toLowerCase();
  const contentType = lower.endsWith(".json")
    ? "application/json"
    : "application/zip";

  const res = await fetch("/api/playthroughs/import", {
    method: "POST",
    headers: {
      "Content-Type": contentType,
      "X-File-Name": encodeURIComponent(file.name),
    },
    body: file,
  });

  const text = await res.text();
  if (!res.ok) {
    throw new Error(
      parseApiErrorMessage(
        text,
        res.status,
        "Failed to import playthrough archive.",
      ),
    );
  }
  return JSON.parse(text) as ImportPlaythroughArchiveResponse;
}
