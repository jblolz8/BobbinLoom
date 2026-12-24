import type {
  BrainstormProposal,
  BrainstormSession,
  BrainstormSessionResponse,
} from "../../engine/brainstorm";
import type { ScenarioCard } from "../../schemas";
import {
  markBrainstormDraftDeleted,
  type SaveBrainstormDraftOptions,
  type SaveBrainstormDraftResult,
} from "../engine/brainstormDrafts";
import {
  downloadBlob,
  parseContentDispositionFilename,
  sanitizeFilenameSlug,
} from "../utils/download";
import { ApiError, parseApiErrorMessage, request } from "./client";
import { notifyLorebooksUpdated } from "./lorebooks";

const scenariosUpdatedListeners = new Set<() => void>();

export function onScenariosUpdated(listener: () => void): () => void {
  scenariosUpdatedListeners.add(listener);
  return () => {
    scenariosUpdatedListeners.delete(listener);
  };
}

export function notifyScenariosUpdated() {
  for (const listener of scenariosUpdatedListeners) {
    try {
      listener();
    } catch {
      /* isolate observer errors from API callers */
    }
  }
}

export type ScenarioCardUpdate = Partial<
  Pick<
    ScenarioCard,
    | "name"
    | "summary"
    | "content"
    | "tags"
    | "creator"
    | "creatorNotes"
    | "cardVersion"
    | "firstMes"
    | "alternateGreetings"
    | "linkedLorebookIds"
    | "ccv2Content"
    | "ccv2Scenario"
    | "ccv2Personality"
    | "ccv2MesExample"
    | "ccv2CreatorNotes"
    | "ccv2Tags"
  >
>;

export type ScenarioCreateInput = ScenarioCardUpdate & {
  name: string;
};

export type ImportedScenarioLorebookSummary = {
  id: string;
  name: string;
  entryCount: number;
};

export type ImportScenarioResult = {
  record: ScenarioCard;
  created: boolean;
  importedLorebook?: ImportedScenarioLorebookSummary;
};

export type ScenarioExportFormat =
  | "webp"
  | "png"
  | "json"
  | "ccv2-png"
  | "ccv2-json";

export type ScenarioExportOptions = {
  format?: ScenarioExportFormat;
  includeLorebooks?: boolean;
};

export function fetchScenarios(): Promise<ScenarioCard[]> {
  return request<ScenarioCard[]>("/api/scenarios");
}

export function fetchScenario(id: string): Promise<ScenarioCard> {
  return request<ScenarioCard>(`/api/scenarios/${encodeURIComponent(id)}`);
}

export async function createScenario(
  input: ScenarioCreateInput,
): Promise<ScenarioCard> {
  const res = await request<ScenarioCard>("/api/scenarios", {
    method: "POST",
    body: JSON.stringify(input),
  });
  notifyScenariosUpdated();
  return res;
}

export async function updateScenario(
  id: string,
  updates: ScenarioCardUpdate,
): Promise<ScenarioCard> {
  const res = await request<ScenarioCard>(
    `/api/scenarios/${encodeURIComponent(id)}`,
    {
      method: "PUT",
      body: JSON.stringify(updates),
    },
  );
  notifyScenariosUpdated();
  return res;
}

export async function deleteScenario(id: string): Promise<void> {
  await request<void>(`/api/scenarios/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
  markBrainstormDraftDeleted("scenario", id);
  notifyScenariosUpdated();
}

export async function duplicateScenario(id: string): Promise<ScenarioCard> {
  const res = await request<ScenarioCard>(
    `/api/scenarios/${encodeURIComponent(id)}/duplicate`,
    {
      method: "POST",
    },
  );
  notifyScenariosUpdated();
  return res;
}

export async function importScenario(
  fileName: string,
  dataBase64: string,
): Promise<ImportScenarioResult> {
  const res = await request<ImportScenarioResult>("/api/scenarios/import", {
    method: "POST",
    body: JSON.stringify({ fileName, dataBase64 }),
  });
  notifyScenariosUpdated();
  if (res.importedLorebook) {
    notifyLorebooksUpdated();
  }
  return res;
}

export async function exportScenario(
  id: string,
  name: string,
  options: ScenarioExportOptions = {},
): Promise<ScenarioExportFormat> {
  const format: ScenarioExportFormat = options.format ?? "webp";
  const query = new URLSearchParams();
  query.set("format", format);
  if (options.includeLorebooks !== undefined) {
    query.set("includeLorebooks", options.includeLorebooks ? "true" : "false");
  }

  const res = await fetch(
    `/api/scenarios/${encodeURIComponent(id)}/export?${query.toString()}`,
  );
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(
      parseApiErrorMessage(text, res.status, "Failed to export scenario card."),
    );
  }

  const actualFormat = (res.headers.get("X-Export-Format") ||
    format) as ScenarioExportFormat;
  const fallbackSlug = sanitizeFilenameSlug(name, "scenario");
  const fallbackExt =
    actualFormat === "ccv2-png"
      ? "ccv2.png"
      : actualFormat === "ccv2-json"
        ? "ccv2.json"
        : `scenario.${actualFormat}`;
  const filename = parseContentDispositionFilename(
    res.headers.get("Content-Disposition"),
    `${fallbackSlug}.${fallbackExt}`,
  );

  const blob = await res.blob();
  downloadBlob(blob, filename);
  return actualFormat;
}

export async function uploadScenarioCover(
  id: string,
  dataBase64: string,
  fileName?: string,
): Promise<{ record: ScenarioCard }> {
  const res = await request<{ record: ScenarioCard }>(
    `/api/scenarios/${encodeURIComponent(id)}/cover`,
    {
      method: "POST",
      body: JSON.stringify({ dataBase64, ...(fileName ? { fileName } : {}) }),
    },
  );
  notifyScenariosUpdated();
  return res;
}

export async function deleteScenarioCover(
  id: string,
): Promise<{ record: ScenarioCard }> {
  const res = await request<{ record: ScenarioCard }>(
    `/api/scenarios/${encodeURIComponent(id)}/cover`,
    {
      method: "DELETE",
    },
  );
  notifyScenariosUpdated();
  return res;
}

/**
 * Build the URL for a Scenario Card's cover image (`GET /api/scenarios/:id/cover`).
 */
export function getScenarioCoverUrl(
  id: string,
  avatarUpdatedAt?: number,
): string {
  const encodedId = encodeURIComponent(id);
  if (avatarUpdatedAt !== undefined && avatarUpdatedAt > 0) {
    return `/api/scenarios/${encodedId}/cover?t=${encodeURIComponent(String(avatarUpdatedAt))}`;
  }
  return `/api/scenarios/${encodedId}/cover`;
}

// ── AI Scenario Tag Suggestion ──

export type SuggestScenarioTagsPayload = {
  providerId?: string;
  name: string;
  summary?: string;
  content: string;
  creatorNotes?: string;
  currentTags?: string[];
  guidance?: string;
  existingTags?: string[];
  libraryTags?: string[];
};

export type SuggestScenarioTagsResult = {
  tags: string[];
  durationMs?: number;
  model?: string;
};

export function suggestScenarioTags(
  payload: SuggestScenarioTagsPayload,
  options?: { signal?: AbortSignal },
): Promise<SuggestScenarioTagsResult> {
  return request<SuggestScenarioTagsResult>("/api/scenarios/suggest-tags", {
    method: "POST",
    body: JSON.stringify(payload),
    signal: options?.signal,
  });
}

// ── AI Scenario Brainstorming & Persisted Sessions ──

export type ScenarioBrainstormPayload = {
  scenario: {
    name: string;
    summary?: string;
    content: string;
    creatorNotes?: string;
    tags?: string[];
    firstMes?: string;
    alternateGreetings?: string[];
    ccv2Content?: string;
    ccv2Scenario?: string;
    ccv2Personality?: string;
    ccv2MesExample?: string;
    ccv2CreatorNotes?: string;
    ccv2Tags?: string[];
  };
  chatHistory: Array<{
    role: "user" | "assistant";
    content: string;
  }>;
  userMessage: string;
  providerId?: string;
  allowNewSections?: boolean;
  includeOriginalCard?: boolean;
};

export type ScenarioBrainstormResult = {
  reply: string;
  unmappedHeaders?: string[];
  newSections?: string[];
  model?: string;
  durationMs?: number;
  proposedChanges?: BrainstormProposal;
};

export function brainstormScenario(
  payload: ScenarioBrainstormPayload,
  options?: { signal?: AbortSignal },
): Promise<ScenarioBrainstormResult> {
  return request<ScenarioBrainstormResult>("/api/scenarios/brainstorm", {
    method: "POST",
    body: JSON.stringify(payload),
    signal: options?.signal,
  });
}

export function getScenarioBrainstormSession(
  scenarioId: string,
): Promise<BrainstormSessionResponse | null> {
  return request<BrainstormSessionResponse | null>(
    `/api/scenarios/${encodeURIComponent(scenarioId)}/brainstorm`,
  ).catch((err: unknown) => {
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  });
}

export function saveScenarioBrainstormSession(
  scenarioId: string,
  messages: unknown[],
): Promise<BrainstormSession> {
  return request<BrainstormSession>(
    `/api/scenarios/${encodeURIComponent(scenarioId)}/brainstorm`,
    {
      method: "PUT",
      body: JSON.stringify({ messages }),
    },
  );
}

export function deleteScenarioBrainstormSession(
  scenarioId: string,
): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(
    `/api/scenarios/${encodeURIComponent(scenarioId)}/brainstorm`,
    {
      method: "DELETE",
    },
  );
}

/** Persists the unsent brainstorm composer draft for a scenario card (empty content clears it). */
export function saveScenarioBrainstormDraft(
  scenarioId: string,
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
    `/api/scenarios/${encodeURIComponent(scenarioId)}/brainstorm/draft`,
    {
      method: "PUT",
      body: JSON.stringify({ content }),
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
      ...(options?.keepalive ? { keepalive: true } : {}),
    },
  );
}
