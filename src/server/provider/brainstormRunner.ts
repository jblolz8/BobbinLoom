import {
  type BrainstormProposal,
  parseBrainstormReply,
} from "../../engine/brainstorm";
import type { ResolvedProviderConfig } from "../providerConfig";
import {
  CONTEXT_SAFETY_RESERVE,
  estimateTokens,
  selectMessagesForBudget,
} from "./promptBuilder";
import {
  type CompletionChatMessage,
  runChatCompletion,
} from "./structuredCompletion";

export type RunBrainstormTurnOptions<TProposal = BrainstormProposal> = {
  systemPrompt: string;
  chatHistory: Array<{
    role: "user" | "assistant";
    content: string;
  }>;
  userMessage: string;
  sectionNames: string[];
  allowNewSections?: boolean;
  /** Optional projection/filter applied to the parsed proposal (e.g. Character Brainstorm 5-field scope). */
  filterProposal?: (proposal?: BrainstormProposal) => TProposal | undefined;
  /** Noun used in the `finish_reason === "length"` hint ("sections" vs "changes"). */
  truncationUnit?: string;
};

export type RunBrainstormTurnResult<TProposal = BrainstormProposal> = {
  reply: string;
  proposedChanges?: TProposal;
  unmappedHeaders: string[];
  newSections: string[];
  model: string;
};

function makeAbortError(): Error {
  const err = new Error("Request aborted by the client");
  err.name = "AbortError";
  return err;
}

/**
 * Shared brainstorm chat-turn runner over `ResolvedProviderConfig` + `runChatCompletion`.
 * Handles token-budget history trimming, leading-assistant stripping for strict Jinja/OpenAI
 * role alternation, post-completion abort checks, reply parsing, and length-truncation hints.
 */
export async function runBrainstormTurn<TProposal = BrainstormProposal>(
  config: ResolvedProviderConfig,
  fetchImpl: typeof fetch,
  options: RunBrainstormTurnOptions<TProposal>,
  signal?: AbortSignal,
): Promise<RunBrainstormTurnResult<TProposal>> {
  if (signal?.aborted) {
    throw makeAbortError();
  }

  const maxTokens = config.maxTokens || 2048;
  const contextWindow = config.contextWindow ?? 65536;
  const fixedTokens =
    estimateTokens(options.systemPrompt.length) +
    estimateTokens(options.userMessage.length) +
    maxTokens +
    CONTEXT_SAFETY_RESERVE;
  const historyBudget = Math.max(0, contextWindow - fixedTokens);
  const { history } = selectMessagesForBudget(
    options.chatHistory.filter((m) => Boolean(m.content)),
    historyBudget,
    1,
    2,
  );
  // Strict OpenAI/Anthropic/Jinja templates reject conversations starting with `assistant` after `system`.
  const trimmedHistory = [...history];
  while (
    trimmedHistory.length > 0 &&
    trimmedHistory[0]?.role === "assistant"
  ) {
    trimmedHistory.shift();
  }

  const messages: CompletionChatMessage[] = [
    { role: "system", content: options.systemPrompt },
    ...trimmedHistory,
    { role: "user", content: options.userMessage },
  ];

  const { content: rawContent, finishReason } = await runChatCompletion(
    config,
    fetchImpl,
    {
      messages,
      temperature: config.temperature ?? 0.7,
      maxTokens,
      signal,
    },
  );

  if (signal?.aborted) {
    throw makeAbortError();
  }

  const parsed = parseBrainstormReply(rawContent, options.sectionNames, {
    allowNewSections: options.allowNewSections,
  });

  const proposedChanges = options.filterProposal
    ? options.filterProposal(parsed.proposedChanges)
    : (parsed.proposedChanges as TProposal | undefined);

  let reply = parsed.reply || "No response received from the model.";
  if (finishReason === "length" && !proposedChanges) {
    const unit = options.truncationUnit ?? "changes";
    reply += `\n\n*(Response reached the model's max token limit and may have been truncated. Increase Max Tokens in Provider Settings or ask for fewer ${unit} at once.)*`;
  }

  return {
    reply,
    proposedChanges,
    unmappedHeaders: parsed.unmappedHeaders,
    newSections: parsed.newSections,
    model: config.model,
  };
}
