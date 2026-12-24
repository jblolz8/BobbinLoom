import type { BrainstormProposal } from "../engine/brainstorm";
import {
  buildMockAssistantTurn,
  VERBATIM_CHAPTER_LIMIT,
  COMPACT_TRIGGER_COUNT,
  IMPORTANCE_FLOOR,
} from "../engine/engine";
import type { TurnStreamEvent } from "../engine/turnStreamParser";
import type {
  ActivatedLorebookEntryInfo,
  AssistantTurn,
  CharacterFormat,
  ClothingItem,
  EntryTimingState,
  LorebookFile,
  MeasuredUsage,
  ParsedUserInput,
  Playthrough,
  PromptConfig,
  RegexScript,
  ScenarioPreferences,
  ScenarioSeed,
  TokenBreakdown,
} from "../schemas";
export type { MeasuredUsage };

/** Per-segment token estimates (chars/4) of the prompt actually sent to the model. */
export type PromptUsageBreakdown = TokenBreakdown;

export type PromptUsage = {
  estimated: number;
  breakdown: PromptUsageBreakdown;
  /** Characters of visible current-chapter history excluded by the token budget. */
  droppedHistoryChars?: number;
  /** Number of visible current-chapter messages excluded by the token budget. */
  droppedHistoryMessages?: number;
  /** Compact lorebook entries activated during prompt assembly (omitted when empty). */
  activatedLorebookEntries?: ActivatedLorebookEntryInfo[];
};

/** Narrow budget & calibration metadata carried alongside (never inside) `PromptUsage`,
 *  keeping `promptUsage.estimated` / `breakdown` strictly unscaled as the calibration denominator. */
export type PromptBudgetMeta = {
  reserveOutputTokens: number;
  calibration: number;
  droppedHistoryTokens: number;
};

export type ChapterCompactionInput = {
  /** Existing meta-summary text, or null when the caller is building the first
   *  post-seed fold. The seed itself (first compaction) promotes a chapter's
   *  fullSummary directly and never calls the provider. */
  priorSummary: string | null;
  chapterTranscriptions: { name: string; fullSummary: string }[];
  importantEvents: {
    type: string;
    summary: string;
    importance: number;
    turn: number;
  }[];
};

export { VERBATIM_CHAPTER_LIMIT, COMPACT_TRIGGER_COUNT, IMPORTANCE_FLOOR };

export type ProviderTurn = {
  turn: AssistantTurn;
  /** Real measured prompt usage. Absent from providers that don't assemble a prompt (mock). */
  promptUsage?: PromptUsage;
  /** Active prompt budget & calibration metadata from `assembleTurnPrompt` (sibling of `promptUsage`). */
  budgetMeta?: PromptBudgetMeta;
  /** Provider + model calibration identity key (`${providerId}::${model}`) for `tokenCalibrationKey`. */
  calibrationKey?: string;
  /** Provider-reported token counts for this request, when the response carries a `usage` block. */
  measuredUsage?: MeasuredUsage;
  /** Model name or ID that generated this turn. */
  model?: string;
  /** Raw request body sent to the provider — for the Debug → Input tab. */
  rawInput?: string;
  /** Raw response body from the provider — for the Debug → Output tab. */
  rawOutput?: string;
  /** OpenAI finish_reason ("stop", "length", …) — surfaces truncation diagnostics. */
  finishReason?: string | null;
  /** Non-blocking prompt-assembly warnings (e.g. skipped assistant_prefill under JSON mode,
   *  unrecognized `{{...}}` macros) forwarded into turn patchInfo.warnings. */
  warnings?: string[];
  /** Exact post-scan lorebook timing states computed during prompt assembly so `executeTurn`
   *  commits them directly without running a second divergent scan. */
  nextLorebookTimingStates?: Record<string, EntryTimingState>;
};

/** Narrow seam for `/embeddings` requests, decoupled from chat generation. */
export interface EmbeddingProvider {
  readonly providerId: string;
  readonly model: string;
  embedTexts(texts: string[], signal?: AbortSignal): Promise<number[][]>;
}

export type { TurnStreamEvent };

export interface TurnProvider {
  generateTurn(
    input: ParsedUserInput,
    state: Playthrough,
    choicesEnabled: boolean,
    promptConfig: PromptConfig,
    signal?: AbortSignal,
    globalRegexScripts?: RegexScript[],
    queryEmbedding?: number[],
    activeEmbeddingModel?: string | null,
    onStreamEvent?: (event: TurnStreamEvent) => void,
    lookupLorebook?: (id: string) => LorebookFile | null,
    oocDirective?: string,
  ): Promise<ProviderTurn>;

  generateScenarioSeed(
    preferences: ScenarioPreferences,
    lorebookIds?: string[],
    signal?: AbortSignal,
    format?: CharacterFormat,
    lookupLorebook?: (id: string) => LorebookFile | null,
  ): Promise<ScenarioSeed>;

  /** Summarize a chapter transcript into { name, shortDescription, fullSummary }. */
  summarizeChapter(
    transcript: string,
    signal?: AbortSignal,
  ): Promise<{ name: string; shortDescription: string; fullSummary: string }>;

  /** Consolidate older chapter summaries into / on top of the single rolling
   *  meta-summary. `priorSummary` is the existing meta-summary text (null when
   *  this is the very first fold-after-seed — though the seed itself promotes a
   *  chapter directly with no provider call). Returns the new rolling summary. */
  compactStorySoFar(
    input: ChapterCompactionInput,
    signal?: AbortSignal,
  ): Promise<{ summary: string }>;

  /** Generate a detailed character sheet content blob from a background NPC's
   *  basic data and the current story context. Returns just the content string
   *  (the text blob of the preset's sections). `format` is the target character
   *  format (defaults to the shipped Default format when omitted). */
  generateCharacterSheet(
    npc: {
      name: string;
      description: string;
      disposition?: string;
      storyRole?: string;
    },
    storyContext: string,
    signal?: AbortSignal,
    format?: CharacterFormat,
  ): Promise<string>;

  /** Convert an imported CCv2 character card into a structured BobbinLoom character sheet. */
  convertCharacterSheet?(
    card: {
      name: string;
      content: string;
      scenario?: string;
      creatorNotes?: string;
      tags?: string[];
      feedback?: string;
    },
    format?: CharacterFormat,
    signal?: AbortSignal,
  ): Promise<string>;

  /** Refine an existing character sheet draft based on targeted user feedback and
   *  original card reference. Preserves untouched sections while applying requested changes. */
  refineCharacterSheet(
    currentContent: string,
    originalCardContent: string,
    feedback: string,
    storyContext: string,
    signal?: AbortSignal,
    format?: CharacterFormat,
  ): Promise<string>;

  /** Restructure an existing sheet into a target character format: ensure every
   *  format section is present in the format's order, add missing sections with
   *  content derived from the existing sheet, preserve established details. */
  reformatCharacterSheet(
    currentContent: string,
    format: CharacterFormat,
    signal?: AbortSignal,
    feedback?: string,
  ): Promise<string>;

  /** Suggest a list of relevant tags for a character based on its sheet, notes,
   *  and the existing library taxonomy. */
  suggestCharacterTags(
    character: {
      name: string;
      content: string;
      creatorNotes?: string;
      currentTags?: string[];
      guidance?: string;
    },
    libraryTags: string[],
    signal?: AbortSignal,
  ): Promise<string[]>;

  /** Suggest a list of relevant tags for a playthrough based on its story context,
   *  current tags, built-in taxonomy, and library tags. */
  suggestPlaythroughTags?(
    playthrough: SuggestPlaythroughTagsInput,
    signal?: AbortSignal,
  ): Promise<string[]>;

  /** Interactive brainstorming and refinement session for character cards. */
  brainstormCharacter(
    input: CharacterBrainstormInput,
    signal?: AbortSignal,
  ): Promise<CharacterBrainstormOutput>;

  /** Generate a brand-new character (simple NPC or detailed character) from a user concept/prompt and story context. */
  generateNewCharacter?(
    input: {
      prompt?: string;
      tier: "simple" | "detailed";
      storyContext: string;
      format?: CharacterFormat;
    },
    signal?: AbortSignal,
  ): Promise<{
    name: string;
    storyRole: string;
    description: string;
    mood?: string;
    towardPlayer?: string;
    clothing?: ClothingItem[];
    sheetContent?: string;
  }>;
}

export interface ProposedSectionChange {
  header: string;
  body: string;
}

export interface SuggestPlaythroughTagsInput {
  name: string;
  storyContext: string;
  currentTags?: string[];
  guidance?: string;
  libraryTags?: string[];
}

export interface CharacterBrainstormInput {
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
  /** Whether the assistant may propose a section the format does not list. */
  allowNewSections?: boolean;
  includeOriginalCard?: boolean;
  /** Target character format whose section guidance the assistant should follow. */
  format?: CharacterFormat;
}

export interface CharacterBrainstormOutput {
  reply: string;
  /** Headers the model proposed that this sheet does not have — dropped, and worth showing. */
  unmappedHeaders?: string[];
  /** Headers kept as additions to the sheet, so the card can mark them as new. */
  newSections?: string[];
  /** The connection's model, so a reply can say who wrote it. */
  model?: string;
  proposedChanges?: Pick<
    BrainstormProposal,
    "sections" | "name" | "creatorNotes" | "tags" | "fullContent"
  >;
}

export class MockProvider implements TurnProvider {
  async generateTurn(
    input: ParsedUserInput,
    state: Playthrough,
    choicesEnabled: boolean,
    _promptConfig: PromptConfig,
    _signal?: AbortSignal,
  ): Promise<ProviderTurn> {
    return { turn: buildMockAssistantTurn(input, state, choicesEnabled) };
  }

  async generateScenarioSeed(
    _preferences: ScenarioPreferences,
    _lorebookIds?: string[],
    _signal?: AbortSignal,
    _format?: CharacterFormat,
  ): Promise<ScenarioSeed> {
    throw new Error(
      "Scenario generation is not available with the Mock provider. Switch to a real provider in Settings.",
    );
  }

  async summarizeChapter(
    _transcript: string,
    _signal?: AbortSignal,
  ): Promise<{ name: string; shortDescription: string; fullSummary: string }> {
    throw new Error(
      "Chapter summarization is not available with the Mock provider. Switch to a real provider in Settings.",
    );
  }

  async compactStorySoFar(
    _input: ChapterCompactionInput,
    _signal?: AbortSignal,
  ): Promise<{ summary: string }> {
    throw new Error(
      "Chapter compaction is not available with the Mock provider. Switch to a real provider in Settings.",
    );
  }

  async generateCharacterSheet(
    _npc: {
      name: string;
      description: string;
      disposition?: string;
      storyRole?: string;
    },
    _storyContext: string,
    _signal?: AbortSignal,
    _format?: CharacterFormat,
  ): Promise<string> {
    throw new Error(
      "Character sheet generation is not available with the Mock provider. Switch to a real provider in Settings.",
    );
  }

  async refineCharacterSheet(
    _currentContent: string,
    _originalCardContent: string,
    _feedback: string,
    _storyContext: string,
    _signal?: AbortSignal,
    _format?: CharacterFormat,
  ): Promise<string> {
    throw new Error(
      "Character sheet refinement is not available with the Mock provider. Switch to a real provider in Settings.",
    );
  }

  async reformatCharacterSheet(
    _currentContent: string,
    _format: CharacterFormat,
    _signal?: AbortSignal,
    _feedback?: string,
  ): Promise<string> {
    throw new Error(
      "Character sheet reformatting is not available with the Mock provider. Switch to a real provider in Settings.",
    );
  }

  async suggestCharacterTags(
    _character: {
      name: string;
      content: string;
      creatorNotes?: string;
      currentTags?: string[];
      guidance?: string;
    },
    _libraryTags: string[],
    _signal?: AbortSignal,
  ): Promise<string[]> {
    throw new Error(
      "Tag suggestion is not available with the Mock provider. Switch to a real provider in Settings.",
    );
  }

  async suggestPlaythroughTags(
    _playthrough: SuggestPlaythroughTagsInput,
    _signal?: AbortSignal,
  ): Promise<string[]> {
    throw new Error(
      "Tag suggestion is not available with the Mock provider. Switch to a real provider in Settings.",
    );
  }

  async brainstormCharacter(
    _input: CharacterBrainstormInput,
    _signal?: AbortSignal,
  ): Promise<CharacterBrainstormOutput> {
    throw new Error(
      "Character brainstorming is not available with the Mock provider. Switch to a real provider in Settings.",
    );
  }

  async generateNewCharacter(
    _input: {
      prompt?: string;
      tier: "simple" | "detailed";
      storyContext: string;
      format?: CharacterFormat;
    },
    _signal?: AbortSignal,
  ): Promise<{
    name: string;
    storyRole: string;
    description: string;
    mood?: string;
    towardPlayer?: string;
    clothing?: ClothingItem[];
    sheetContent?: string;
  }> {
    throw new Error(
      "Character generation is not available with the Mock provider. Switch to a real provider in Settings.",
    );
  }
}
