import type {
  CharacterFormat,
  CharacterTemplate,
  ClothingItem,
  Playthrough,
  ScenarioCard,
} from "../../schemas";
import { ApiError, parseApiErrorMessage, request } from "./client";
import { notifyLorebooksUpdated } from "./lorebooks";
import { notifyScenariosUpdated } from "./scenarios";
import {
  downloadBlob,
  parseContentDispositionFilename,
  sanitizeFilenameSlug,
} from "../utils/download";
import type {
  BrainstormSession,
  BrainstormSessionResponse,
} from "../../engine/brainstorm";
import {
  markBrainstormDraftDeleted,
  type SaveBrainstormDraftOptions,
  type SaveBrainstormDraftResult,
} from "../engine/brainstormDrafts";

export type { SaveBrainstormDraftOptions, SaveBrainstormDraftResult };

const charactersUpdatedListeners = new Set<() => void>();

export function onCharactersUpdated(listener: () => void): () => void {
  charactersUpdatedListeners.add(listener);
  return () => {
    charactersUpdatedListeners.delete(listener);
  };
}

function notifyCharactersUpdated() {
  for (const listener of charactersUpdatedListeners) {
    try {
      listener();
    } catch {
      /* isolate observer errors from API callers */
    }
  }
}

export type CharacterTemplateUpdate = Partial<
  Pick<
    CharacterTemplate,
    | "name"
    | "title"
    | "creator"
    | "cardVersion"
    | "parentId"
    | "content"
    | "creatorNotes"
    | "scenario"
    | "personality"
    | "mesExample"
    | "firstMes"
    | "alternateGreetings"
    | "linkedLorebookIds"
    | "tags"
  >
>;

export type SaveToLibraryResult = {
  template: CharacterTemplate;
  created: boolean;
};

export type ImportedLorebookSummary = {
  id: string;
  name: string;
  entryCount: number;
};

export type ImportCharacterResult = {
  record: CharacterTemplate;
  records?: CharacterTemplate[];
  created: boolean;
  importedLorebook?: ImportedLorebookSummary;
};

/** Import a CCv2/CCv3 card (PNG with embedded `ccv3`/`chara` JSON, or standalone JSON)
 *  or a BobbinLoom character package.
 *  `dataBase64` is the raw file content base64-encoded (no data: prefix). */
export async function importCharacter(
  fileName: string,
  dataBase64: string,
): Promise<ImportCharacterResult> {
  const res = await request<ImportCharacterResult>("/api/characters/import", {
    method: "POST",
    body: JSON.stringify({ fileName, dataBase64 }),
  });
  notifyCharactersUpdated();
  if (res.importedLorebook) {
    notifyLorebooksUpdated();
  }
  return res;
}

export type CharacterEditPayload = {
  mood?: string;
  towardPlayer?: string;
  memorySummary?: string;
  conditions?: string[];
  flags?: string[];
  storyRole?: string;
  description?: string;
  inScene?: boolean;

  clothing?: ClothingItem[];
  name?: string;
  content?: string;
  summary?: string;
};

export function listCharacters(): Promise<CharacterTemplate[]> {
  return request<CharacterTemplate[]>("/api/characters");
}

export function getCharacter(id: string): Promise<CharacterTemplate> {
  return request<CharacterTemplate>(`/api/characters/${id}`);
}

/** A character's brainstorm session (with any merged draft), or null when it has never been brainstormed with. */
export function getBrainstormSession(
  characterId: string,
): Promise<BrainstormSessionResponse | null> {
  return request<BrainstormSessionResponse | null>(
    `/api/characters/${characterId}/brainstorm`,
  ).catch((err: unknown) => {
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  });
}

/** Stores the whole thread. Unusable entries are dropped server-side and the tail is trimmed there, so a
 *  caller may send whatever it holds. */
export function saveBrainstormSession(
  characterId: string,
  messages: unknown[],
): Promise<BrainstormSession> {
  return request<BrainstormSession>(
    `/api/characters/${characterId}/brainstorm`,
    {
      method: "PUT",
      body: JSON.stringify({ messages }),
    },
  );
}

export function clearBrainstormSession(
  characterId: string,
): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(`/api/characters/${characterId}/brainstorm`, {
    method: "DELETE",
  });
}

/** Persists the unsent brainstorm composer draft for a character card (empty content clears it). */
export function saveBrainstormDraft(
  characterId: string,
  content: string,
  options?: SaveBrainstormDraftOptions,
): Promise<SaveBrainstormDraftResult> {
  const headers: Record<string, string> = {};
  if (options?.clientId) {
    headers["X-Brainstorm-Client-Id"] = options.clientId;
  }
  if (options?.clientSeq !== undefined) {
    headers["X-Brainstorm-Client-Seq"] = String(options.clientSeq);
  }
  return request<SaveBrainstormDraftResult>(
    `/api/characters/${encodeURIComponent(characterId)}/brainstorm/draft`,
    {
      method: "PUT",
      body: JSON.stringify({ content }),
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
      ...(options?.keepalive ? { keepalive: true } : {}),
    },
  );
}

export type CharacterCreateOptions = Omit<CharacterTemplateUpdate, "name">;

export async function createCharacter(
  name: string,
  titleOrOptions?: string | CharacterCreateOptions,
): Promise<CharacterTemplate> {
  const payload: Record<string, unknown> = { name };
  if (typeof titleOrOptions === "string") {
    if (titleOrOptions.trim()) payload.title = titleOrOptions.trim();
  } else if (titleOrOptions) {
    Object.assign(payload, titleOrOptions);
  }
  const res = await request<CharacterTemplate>("/api/characters", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  notifyCharactersUpdated();
  return res;
}

export async function updateCharacter(
  id: string,
  updates: CharacterTemplateUpdate,
): Promise<CharacterTemplate> {
  const res = await request<CharacterTemplate>(`/api/characters/${id}`, {
    method: "PUT",
    body: JSON.stringify(updates),
  });
  notifyCharactersUpdated();
  return res;
}

export async function duplicateCharacter(id: string): Promise<CharacterTemplate> {
  const res = await request<CharacterTemplate>(`/api/characters/${id}/duplicate`, {
    method: "POST",
  });
  notifyCharactersUpdated();
  return res;
}

/** Non-destructively copy a Character Card into the Scenario Library (ADR-0004). */
export async function copyCharacterToScenario(
  characterId: string,
): Promise<{ record: ScenarioCard }> {
  const res = await request<{ record: ScenarioCard }>(
    `/api/characters/${encodeURIComponent(characterId)}/copy-to-scenario`,
    {
      method: "POST",
    },
  );
  notifyScenariosUpdated();
  return res;
}

export async function detachCharacterCcv2(
  id: string,
): Promise<{ record: CharacterTemplate }> {
  const res = await request<{ record: CharacterTemplate }>(
    `/api/characters/${id}/detach-ccv2`,
    {
      method: "POST",
    },
  );
  notifyCharactersUpdated();
  return res;
}

export type CharacterExportOptions = {
  format: "webp" | "png" | "json";
  includeCcv2?: boolean;
  includeFamily?: boolean;
};

export async function downloadCharacterExport(
  id: string,
  name: string,
  options: CharacterExportOptions,
): Promise<"webp" | "png" | "json"> {
  const query = new URLSearchParams();
  query.set("format", options.format);
  if (options.includeCcv2) query.set("includeCcv2", "true");
  if (options.includeFamily) query.set("includeFamily", "true");

  const res = await fetch(
    `/api/characters/${encodeURIComponent(id)}/export?${query.toString()}`,
  );
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(
      parseApiErrorMessage(text, res.status, "Failed to export character card."),
    );
  }
  const actualFormat = (res.headers.get("X-Export-Format") ||
    options.format) as "webp" | "png" | "json";
  const fallbackSlug = sanitizeFilenameSlug(name, "character");
  const filename = parseContentDispositionFilename(
    res.headers.get("Content-Disposition"),
    `${fallbackSlug}.chara.${actualFormat}`,
  );

  const blob = await res.blob();
  downloadBlob(blob, filename);
  return actualFormat;
}

export type CharacterCcv2ExportOptions = {
  format: "png" | "json";
  includeLorebooks?: boolean;
};

export async function downloadCharacterCcv2Export(
  id: string,
  name: string,
  options: CharacterCcv2ExportOptions,
): Promise<"png" | "json"> {
  const res = await fetch(
    `/api/characters/${encodeURIComponent(id)}/export-ccv2`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        format: options.format,
        includeLorebooks: options.includeLorebooks ?? true,
      }),
    },
  );
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(
      parseApiErrorMessage(
        text,
        res.status,
        "Failed to export CCv2 character card.",
      ),
    );
  }
  const actualFormat = (res.headers.get("X-Export-Format") ||
    options.format) as "png" | "json";
  const fallbackSlug = sanitizeFilenameSlug(name, "character");
  const filename = parseContentDispositionFilename(
    res.headers.get("Content-Disposition"),
    `${fallbackSlug}.ccv2.${actualFormat}`,
  );
  const blob = await res.blob();
  downloadBlob(blob, filename);
  return actualFormat;
}

export async function deleteCharacter(id: string): Promise<void> {
  await request<void>(`/api/characters/${id}`, { method: "DELETE" });
  markBrainstormDraftDeleted("character", id);
  notifyCharactersUpdated();
}

export async function uploadCharacterAvatar(
  id: string,
  type: "portrait" | "profile",
  dataBase64: string,
  fileName?: string,
): Promise<{ record: CharacterTemplate }> {
  const res = await request<{ record: CharacterTemplate }>(
    `/api/characters/${id}/avatar`,
    {
      method: "POST",
      body: JSON.stringify({ type, dataBase64, fileName }),
    },
  );
  notifyCharactersUpdated();
  return res;
}

export async function restoreOriginalCharacterAvatar(
  id: string,
): Promise<{ record: CharacterTemplate }> {
  const res = await request<{ record: CharacterTemplate }>(
    `/api/characters/${id}/avatar/restore`,
    {
      method: "POST",
    },
  );
  notifyCharactersUpdated();
  return res;
}

export async function deleteCharacterProfileAvatar(
  id: string,
): Promise<{ record: CharacterTemplate }> {
  const res = await request<{ record: CharacterTemplate }>(
    `/api/characters/${id}/avatar/profile`,
    {
      method: "DELETE",
    },
  );
  notifyCharactersUpdated();
  return res;
}

export function getCharacterAvatarUrl(
  id: string,
  type: "portrait" | "profile" | "original" = "portrait",
  updatedAt?: number,
): string {
  const query = new URLSearchParams();
  if (type !== "portrait") query.set("type", type);
  if (updatedAt) query.set("t", String(updatedAt));
  const qs = query.toString();
  return `/api/characters/${id}/avatar${qs ? `?${qs}` : ""}`;
}

export async function saveCharacterToLibrary(
  playthroughId: string,
  characterId: string,
  mode: "update" | "newVersion" = "update",
  overwritePortrait?: boolean,
): Promise<SaveToLibraryResult> {
  const res = await request<SaveToLibraryResult>(
    `/api/playthroughs/${playthroughId}/characters/${characterId}/save-to-library`,
    {
      method: "POST",
      body: JSON.stringify({
        mode,
        ...(overwritePortrait !== undefined ? { overwritePortrait } : {}),
      }),
    },
  );
  notifyCharactersUpdated();
  return res;
}

export function editCharacter(
  playthroughId: string,
  characterId: string,
  payload: CharacterEditPayload,
): Promise<Playthrough> {
  return request<Playthrough>(
    `/api/playthroughs/${playthroughId}/characters/${characterId}`,
    {
      method: "PUT",
      body: JSON.stringify(payload),
    },
  );
}

// ── CCv2 → BL conversion ──

export type ConvertGenerateResult = {
  content: string;
  originalContent: string;
  record: CharacterTemplate;
  records?: CharacterTemplate[];
};

export type ConvertApplyResult = {
  record: CharacterTemplate;
  records?: CharacterTemplate[];
};

export type ConvertGenerateOptions = {
  feedback?: string;
  currentContent?: string;
  /** Target character format (defaults to the active preset's format). */
  providerId?: string;
  format?: CharacterFormat;
  signal?: AbortSignal;
};

export function convertCharacterGenerate(
  id: string,
  options?: ConvertGenerateOptions,
): Promise<ConvertGenerateResult> {
  return request<ConvertGenerateResult>(`/api/characters/${id}/convert`, {
    method: "POST",
    body: JSON.stringify({
      action: "generate",
      ...(options?.feedback ? { feedback: options.feedback } : {}),
      ...(options?.currentContent
        ? { currentContent: options.currentContent }
        : {}),
      ...(options?.format ? { format: options.format } : {}),
      ...(options?.providerId ? { providerId: options.providerId } : {}),
    }),
    signal: options?.signal,
  });
}

export async function convertCharacterApply(
  id: string,
  content: string,
): Promise<ConvertApplyResult> {
  const res = await request<ConvertApplyResult>(
    `/api/characters/${id}/convert`,
    {
      method: "POST",
      body: JSON.stringify({ action: "apply", content }),
    },
  );
  notifyCharactersUpdated();
  return res;
}

// ── Reformat an existing BL sheet into a target character format ──

export type ReformatGenerateOptions = {
  format?: CharacterFormat;
  /** Source sheet for retry-with-feedback; defaults to the stored template content. */
  providerId?: string;
  currentContent?: string;
  feedback?: string;
  signal?: AbortSignal;
};

export function reformatCharacterGenerate(
  id: string,
  options?: ReformatGenerateOptions,
): Promise<ConvertGenerateResult> {
  return request<ConvertGenerateResult>(`/api/characters/${id}/reformat`, {
    method: "POST",
    body: JSON.stringify({
      action: "generate",
      ...(options?.format ? { format: options.format } : {}),
      ...(options?.providerId ? { providerId: options.providerId } : {}),
      ...(options?.currentContent
        ? { currentContent: options.currentContent }
        : {}),
      ...(options?.feedback ? { feedback: options.feedback } : {}),
    }),
    signal: options?.signal,
  });
}

export async function reformatCharacterApply(
  id: string,
  content: string,
): Promise<ConvertApplyResult> {
  const res = await request<ConvertApplyResult>(
    `/api/characters/${id}/reformat`,
    {
      method: "POST",
      body: JSON.stringify({ action: "apply", content }),
    },
  );
  notifyCharactersUpdated();
  return res;
}

// ── AI Tag Suggestion ──

export type SuggestTagsPayload = {
  providerId?: string;
  name: string;
  content: string;
  creatorNotes?: string;
  currentTags?: string[];
  guidance?: string;
  libraryTags?: string[];
};

export function suggestCharacterTags(
  payload: SuggestTagsPayload,
  options?: { signal?: AbortSignal },
): Promise<{ tags: string[] }> {
  return request<{ tags: string[] }>("/api/characters/suggest-tags", {
    method: "POST",
    body: JSON.stringify(payload),
    signal: options?.signal,
  });
}

// ── AI Character Brainstorming ──

export type ProposedSectionChange = {
  header: string;
  body: string;
};

export type CharacterBrainstormPayload = {
  character: {
    name: string;
    content: string;
    creatorNotes?: string;
    tags?: string[];
    ccv2Content?: string;
    scenario?: string;
    personality?: string;
    mesExample?: string;
    firstMes?: string;
    alternateGreetings?: string[];
    ccv2CreatorNotes?: string;
    ccv2Tags?: string[];
  };
  chatHistory: Array<{
    role: "user" | "assistant";
    content: string;
  }>;
  userMessage: string;
  /** The connection to think with; absent follows the active one. */
  providerId?: string;
  /** Whether a section the format does not list may be proposed. */
  allowNewSections?: boolean;
  includeOriginalCard?: boolean;
  /** Target character format whose section guidance the assistant should follow. */
  format?: CharacterFormat;
};

export type CharacterBrainstormResult = {
  reply: string;
  /** Headers the server refused because the sheet has no such section. */
  unmappedHeaders?: string[];
  /** Headers kept as additions, so the card can mark them as new sections. */
  newSections?: string[];
  /** The model that answered, for the badge on the reply. */
  model?: string;
  proposedChanges?: {
    sections?: ProposedSectionChange[];
    name?: string;
    creatorNotes?: string;
    tags?: string[];
    fullContent?: string;
  };
};

export function brainstormCharacter(
  payload: CharacterBrainstormPayload,
  options?: { signal?: AbortSignal },
): Promise<CharacterBrainstormResult> {
  return request<CharacterBrainstormResult>("/api/characters/brainstorm", {
    method: "POST",
    body: JSON.stringify(payload),
    signal: options?.signal,
  });
}
