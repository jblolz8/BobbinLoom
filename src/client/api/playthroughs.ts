import type {
  AuthorNote,
  ChapterOpeningMode,
  CharacterContextScope,
  CharacterInstance,
  ClothingItem,
  MemoryEvent,
  Playthrough,
  PlaythroughCover,
  PlaythroughListResponse,
} from "../../schemas";
import type { RevertRequestAnchor } from "../../engine/chapterRevert";
import { parseApiErrorMessage, request } from "./client";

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

export function createPlaythrough(
  name: string,
  personaId?: string,
  castIds?: string[],
  blank?: boolean,
  lorebookIds?: string[],
  setting?: string,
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
    }),
  });
}

export type SendTurnOptions = {
  /** Hide the synthetic user message in the visible chat (the "Continue" flow
   *  sends a hidden continuation instruction so the model replies to the
   *  player's last visible message). */
  hideUserMessage?: boolean;
};

export function sendTurn(
  playthroughId: string,
  input: string,
  suggestedChoicesEnabled: boolean,
  signal?: AbortSignal,
  options?: SendTurnOptions,
): Promise<TurnResponse> {
  return request<TurnResponse>("/api/turn", {
    method: "POST",
    body: JSON.stringify({
      playthroughId,
      input,
      suggestedChoicesEnabled,
      hideUserMessage: options?.hideUserMessage ?? false,
    }),
    signal,
  });
}

export function retryTurn(
  playthroughId: string,
  messageId: string,
  suggestedChoicesEnabled: boolean,
  signal?: AbortSignal,
): Promise<TurnResponse> {
  return request<TurnResponse>(`/api/playthroughs/${playthroughId}/retry`, {
    method: "POST",
    body: JSON.stringify({ messageId, suggestedChoicesEnabled }),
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

/** @deprecated Use fleshOutCharacter */
export const promoteNpc = fleshOutCharacter;
/** @deprecated Use fleshOutCharacterDraft */
export const promoteNpcDraft = fleshOutCharacterDraft;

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

  const disposition = res.headers.get("Content-Disposition") ?? "";
  const filenameMatch = disposition.match(/filename="([^"]+)"/);
  const fallbackSlug =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "playthrough";
  const filename =
    filenameMatch?.[1] ??
    (options?.includeTimelines
      ? `${fallbackSlug}.timelines.blplay.zip`
      : `${fallbackSlug}.blplay.zip`);

  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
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
