import type { BrainstormProposal } from "../../engine/brainstorm";
import {
  formatOriginalCcv2Reference,
  normalizeStringList,
} from "../../engine/ccv2Interop";
import { splitContentSections } from "../../engine/characterSections";
import type { ResolvedProviderConfig } from "../providerConfig";
import { runBrainstormTurn } from "./brainstormRunner";

export type ScenarioBrainstormInput = {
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
  includeOriginalCard?: boolean;
  allowNewSections?: boolean;
};

export type ScenarioBrainstormOutput = {
  reply: string;
  proposedChanges?: BrainstormProposal;
  unmappedHeaders?: string[];
  newSections?: string[];
  model?: string;
  durationMs: number;
};

function makeAbortError(): Error {
  const err = new Error("Request aborted by the client");
  err.name = "AbortError";
  return err;
}

/**
 * Deterministic offline brainstorm response for mock mode (`config === null`),
 * keeping headless tests and offline editing smooth.
 */
export function buildMockScenarioBrainstorm(
  input: ScenarioBrainstormInput,
): Omit<ScenarioBrainstormOutput, "durationMs"> {
  const title = input.scenario.name.trim() || "Untitled Scenario";
  const ask = input.userMessage.trim();
  const baseSummary =
    input.scenario.summary?.trim() ||
    `A reusable worldbuilding premise set in ${title}.`;

  return {
    reply: `Here is an offline brainstorm note for **${title}** based on "${ask}": consider anchoring the opening conflict in a concrete sensory detail and offering two contrasting hooks in the alternate greetings.`,
    proposedChanges: {
      summary: baseSummary,
    },
    unmappedHeaders: [],
    newSections: [],
    model: "mock",
  };
}

/**
 * Standalone Scenario Brainstorm assistant over `ResolvedProviderConfig` +
 * `runChatCompletion` per ADR-0003 (never a method on `TurnProvider`).
 */
export async function brainstormScenario(
  input: ScenarioBrainstormInput,
  config: ResolvedProviderConfig | null,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<ScenarioBrainstormOutput> {
  const start = Date.now();
  if (signal?.aborted) {
    throw makeAbortError();
  }

  if (!config) {
    return {
      ...buildMockScenarioBrainstorm(input),
      durationMs: Date.now() - start,
    };
  }

  const s = input.scenario;
  const existingSections = splitContentSections(s.content || "").sections.map(
    (sec) => sec.header,
  );

  const contextParts: string[] = [
    "--- ACTIVE SCENARIO CARD ---",
    `Name: ${s.name || "(unnamed)"}`,
  ];
  if (s.summary?.trim()) {
    contextParts.push(`Summary: ${s.summary.trim()}`);
  }
  if (s.creatorNotes?.trim()) {
    contextParts.push(`Creator's Notes: ${s.creatorNotes.trim()}`);
  }
  if ((s.tags ?? []).length > 0) {
    contextParts.push(`Tags: ${s.tags!.join(", ")}`);
  }
  contextParts.push(
    `\n--- CURRENT SCENARIO CONTENT ---\n${s.content || "(empty scenario)"}`,
  );

  if (s.firstMes?.trim()) {
    contextParts.push(
      `\n--- FIRST MESSAGE / OPENING GREETING ---\n${s.firstMes.trim()}`,
    );
  }
  const altGreetings = normalizeStringList(s.alternateGreetings);
  if (altGreetings && altGreetings.length > 0) {
    contextParts.push(
      `\n--- ALTERNATE GREETINGS ---\n${altGreetings.map((g, i) => `${i + 1}. ${g}`).join("\n\n")}`,
    );
  }

  if (input.includeOriginalCard) {
    const originalRef = formatOriginalCcv2Reference(s);
    if (originalRef) {
      contextParts.push(
        `\n--- ORIGINAL CCV2 CARD (REFERENCE) ---\n${originalRef}`,
      );
    }
  }

  const sectionGuidance =
    existingSections.length > 0
      ? [
          `This scenario currently uses [Section] headers: ${existingSections.map((h) => `[${h}]`).join(", ")}.`,
          input.allowNewSections === false
            ? '- When using "sections", use only the existing section names listed above.'
            : '- When using "sections", prefer existing section names, or add a new clear [Section] name when the world genuinely needs one.',
        ].join("\n")
      : 'This scenario uses freeform Markdown prose. Use "fullContent" (or "content") for prose edits, or "sections" if the user asks to organize the world into [Section] blocks.';

  const systemPrompt = [
    "You are an expert worldbuilder, scenario designer, and creative co-writer for BobbinLoom, a local RPG chat engine.",
    "Your role is to brainstorm, refine, and co-create reusable Scenario Cards (world rules, premises, settings, factions, and opening greetings) with the user in a natural, multi-turn dialogue.",
    "",
    "SCENARIO CARD STRUCTURE:",
    "- Scenario Cards support freeform Markdown prose OR optional [Section] blocks (never forced into a character-sheet schema).",
    "- Inside scenario content and greetings, {{user}} expands to the player's name and {{char}} expands to the Scenario Card's name.",
    sectionGuidance,
    "",
    "HOW TO ANSWER:",
    "1. Write the reply in Markdown. It is shown to the reader exactly as written, so headings, lists, and bold text are welcome.",
    "2. If, and only if, concrete edits to the scenario card are being proposed, end the reply with ONE fenced json block holding the proposal:",
    "```json",
    '{ "proposedChanges": { "summary": "One-sentence pitch.", "sections": [ { "header": "Description", "body": "Complete replacement body for this section." } ] } }',
    "```",
    "3. Omit that block entirely when the reply only discusses ideas, asks questions, or compares options.",
    "4. Inside proposedChanges, include ONLY the fields actually being changed:",
    '   - "name": updated scenario title string',
    '   - "summary": concise gallery blurb string',
    '   - "sections": array of { "header": "<section name>", "body": "<COMPLETE new body without the [Header] line>" } for targeted [Section] edits',
    '   - "fullContent" (or "content"): complete rewritten scenario body (use when editing freeform prose or rewriting the whole card)',
    '   - "creatorNotes": complete updated creator notes string',
    '   - "tags": complete updated tag list (array of strings)',
    '   - "firstMes": updated primary opening greeting string',
    '   - "alternateGreetings": complete updated array of alternate opening greeting strings',
    "5. Edit surgically: propose only the fields or sections the user's request actually touches.",
    "",
    "CONTEXT:",
    ...contextParts,
  ].join("\n");

  const result = await runBrainstormTurn(
    config,
    fetchImpl,
    {
      systemPrompt,
      chatHistory: input.chatHistory,
      userMessage: input.userMessage,
      sectionNames: existingSections,
      allowNewSections: input.allowNewSections,
      truncationUnit: "changes",
    },
    signal,
  );

  return {
    ...result,
    durationMs: Date.now() - start,
  };
}
