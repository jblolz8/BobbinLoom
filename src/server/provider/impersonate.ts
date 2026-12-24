import { expandUserMacro } from "../../engine/macros";
import type { Playthrough, ScenarioCard } from "../../schemas";
import type { ResolvedProviderConfig } from "../providerConfig";
import { resolvePlaythroughScenarioText } from "../stores/scenarios";
import { completionValidator, stripThinkBlocks } from "./patchParser";
import {
  compilePlayerPersona,
  CONTEXT_SAFETY_RESERVE,
  estimateTokens,
  PROMPT_MESSAGE_OVERHEAD_TOKENS,
  selectMessagesForBudget,
} from "./promptBuilder";
import {
  type CompletionChatMessage,
  runChatCompletion,
} from "./structuredCompletion";

export type ImpersonateInput = {
  playthrough: Playthrough;
  guidance?: string;
  scenariosDir?: string;
  getScenario?: (id: string) => ScenarioCard | null;
};

export type ImpersonateOutput = {
  draft: string;
  durationMs: number;
  model?: string;
};

const MAX_IMPERSONATE_HISTORY_TOKENS = 4096;
const MIN_IMPERSONATE_HISTORY_MESSAGES = 1;

function makeAbortError(): Error {
  const err = new Error("Request aborted by the client");
  err.name = "AbortError";
  return err;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function summarizeActiveCast(playthrough: Playthrough): string {
  const activeSet = new Set(playthrough.activeCharacters ?? []);
  const activeChars = playthrough.characters.filter((c) => activeSet.has(c.id));
  if (activeChars.length === 0) return "";
  const templateById = new Map(
    playthrough.characterTemplates.map((t) => [t.id, t]),
  );
  return activeChars
    .map((c) => {
      const tpl = c.templateId ? templateById.get(c.templateId) : undefined;
      const summary = c.description?.trim() || tpl?.summary?.trim() || "";
      const extras = [
        c.storyRole ? `Role: ${c.storyRole}` : "",
        c.mood ? `Mood: ${c.mood}` : "",
        c.towardPlayer && c.towardPlayer !== "neutral"
          ? `Toward ${playthrough.playerCharacter.name}: ${c.towardPlayer}`
          : "",
      ]
        .filter(Boolean)
        .join(", ");
      const header = extras ? `- ${c.name} (${extras})` : `- ${c.name}`;
      return summary ? `${header} — ${summary}` : header;
    })
    .join("\n");
}

/**
 * Strips outer reasoning blocks (`<think>`, `<thought>`, etc.), wrapping code
 * fences, and an accidental leading `"PlayerName:"` speaker prefix from an
 * impersonation draft.
 */
export function cleanImpersonateDraft(
  rawContent: string,
  playerName: string,
): string {
  let text = stripThinkBlocks(rawContent).trim();
  if (!text) return "";

  const fenceMatch = text.match(
    /^```(?:text|markdown|md)?\s*\r?\n([\s\S]*?)(?:\r?\n)?```\s*$/i,
  );
  if (fenceMatch && fenceMatch[1] !== undefined) {
    text = fenceMatch[1].trim();
  }

  const trimmedName = playerName.trim();
  if (trimmedName) {
    const prefixRe = new RegExp(`^${escapeRegExp(trimmedName)}\\s*:\\s*`, "i");
    text = text.replace(prefixRe, "").trim();
  }

  return text;
}

/**
 * Deterministic offline fallback for mock mode (when no live text provider
 * connection is configured), keeping headless tests and offline play smooth.
 */
export function buildMockImpersonateDraft(
  playthrough: Playthrough,
  guidance?: string,
): string {
  const playerName = playthrough.playerCharacter.name.trim() || "Player";
  const trimmedGuidance = guidance?.trim();
  if (trimmedGuidance) {
    const expanded = expandUserMacro(trimmedGuidance, playerName);
    return `I pause for a moment to ${expanded}.`;
  }

  const activeSet = new Set(playthrough.activeCharacters ?? []);
  const firstPresent = playthrough.characters.find((c) => activeSet.has(c.id));
  const target = firstPresent?.name ?? "the room";
  return `I take a careful look at ${target} before speaking. "What happens next?"`;
}

/**
 * Builds concise, token-budgeted chat messages for drafting the next
 * in-character `{{user}}` turn.
 */
export function buildImpersonateMessages(
  playthrough: Playthrough,
  guidance: string | undefined,
  contextWindow: number,
  reserveOutputTokens: number,
  scenariosDirOrLookup?: string | ((id: string) => ScenarioCard | null),
): CompletionChatMessage[] {
  const playerName = playthrough.playerCharacter.name.trim() || "Player";
  const persona = compilePlayerPersona(playthrough);
  const activeCast = summarizeActiveCast(playthrough);
  const scenario = resolvePlaythroughScenarioText(
    playthrough,
    scenariosDirOrLookup,
  );
  const trimmedGuidance = guidance?.trim();
  const expandedGuidance = trimmedGuidance
    ? expandUserMacro(trimmedGuidance, playerName)
    : "";

  const systemParts: string[] = [
    `You are drafting the next in-character player message for ${playerName}.`,
    'Write ONLY the player\'s message (plain prose for actions and "quoted text" for spoken dialogue).',
    `Do NOT write for other characters, do NOT include a "${playerName}:" prefix, do NOT wrap the reply in JSON or code fences, and do NOT include out-of-character commentary.`,
  ];

  if (persona) {
    systemParts.push(`PLAYER CHARACTER:\n${persona}`);
  }
  if (playthrough.playerCharacter.conditions.length > 0) {
    systemParts.push(
      `PLAYER CONDITIONS: ${playthrough.playerCharacter.conditions.join(", ")}`,
    );
  }
  if (activeCast) {
    systemParts.push(`ACTIVE CHARACTERS IN SCENE:\n${activeCast}`);
  }
  if (scenario) {
    systemParts.push(`SCENARIO:\n${scenario}`);
  }

  const systemContent = systemParts.join("\n\n");
  const instructionContent = expandedGuidance
    ? `Expand and flesh out the player's brief note into a natural, in-character reply for ${playerName}:\n${expandedGuidance}`
    : `Draft a natural next in-character reply for ${playerName} responding to the current moment in the scene.`;

  const usable = Math.max(
    0,
    contextWindow - reserveOutputTokens - CONTEXT_SAFETY_RESERVE,
  );
  const fixedCost =
    estimateTokens(systemContent.length) +
    PROMPT_MESSAGE_OVERHEAD_TOKENS +
    estimateTokens(instructionContent.length) +
    PROMPT_MESSAGE_OVERHEAD_TOKENS;
  const historyBudget = Math.min(
    MAX_IMPERSONATE_HISTORY_TOKENS,
    Math.max(0, usable - fixedCost),
  );

  // Only visible current-chapter messages (never hidden synthetic instructions
  // or already-archived chapter transcripts).
  const visibleCurrentChapter = playthrough.messages.filter(
    (m) => !m.hidden && !m.chapterId && m.content.trim().length > 0,
  );
  const { history } = selectMessagesForBudget(
    visibleCurrentChapter,
    historyBudget,
    1,
    MIN_IMPERSONATE_HISTORY_MESSAGES,
  );

  const messages: CompletionChatMessage[] = [
    { role: "system", content: systemContent },
    ...history,
    { role: "user", content: instructionContent },
  ];

  return messages;
}

/**
 * Standalone `Impersonate` side-call built over `ResolvedProviderConfig` +
 * `structuredCompletion.ts` per ADR-0003 (never a method on `TurnProvider`).
 *
 * Drafts an in-character `{{user}}` reply (optionally expanding brief player
 * guidance) without mutating the playthrough on disk. When `config` is `null`
 * (mock mode), returns a deterministic offline draft.
 */
export async function impersonatePlayerTurn(
  config: ResolvedProviderConfig | null,
  input: ImpersonateInput,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<ImpersonateOutput> {
  const start = Date.now();
  if (signal?.aborted) {
    throw makeAbortError();
  }

  if (!config) {
    return {
      draft: buildMockImpersonateDraft(input.playthrough, input.guidance),
      durationMs: Date.now() - start,
      model: "mock",
    };
  }

  const contextWindow = config.contextWindow ?? 32768;
  const reserveOutputTokens = config.maxTokens;
  const messages = buildImpersonateMessages(
    input.playthrough,
    input.guidance,
    contextWindow,
    reserveOutputTokens,
    input.getScenario ?? input.scenariosDir,
  );

  const result = await runChatCompletion(config, fetchImpl, {
    messages,
    maxTokens: config.maxTokens,
    includeStop: false,
    jsonObject: false,
    validateRaw: completionValidator,
    signal,
  });

  if (signal?.aborted) {
    throw makeAbortError();
  }

  const draft = cleanImpersonateDraft(
    result.rawContent || result.content,
    input.playthrough.playerCharacter.name,
  );
  if (!draft) {
    throw new Error("The text provider returned an empty impersonation draft.");
  }

  return {
    draft,
    durationMs: Date.now() - start,
    model: config.model,
  };
}
