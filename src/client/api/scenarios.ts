import type {
  BrainstormProposal,
  BrainstormSession,
} from "../../engine/brainstorm";
import { ApiError, request } from "./client";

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
): Promise<BrainstormSession | null> {
  return request<BrainstormSession | null>(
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
