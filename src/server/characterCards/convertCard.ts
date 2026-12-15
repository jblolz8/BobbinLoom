import type {
  CharacterFormat,
  CharacterTemplate,
  PromptPresetModule,
} from "../../schemas";
import {
  ensureAllSections,
  resolveCharacterFormat,
} from "../../engine/characterFormat";
import type { TurnProvider } from "../provider";

export interface ConvertGenerateInput {
  template: CharacterTemplate;
  feedback?: string;
  currentContent?: string;
  modules?: PromptPresetModule[];
  /** Target character format for the converted sheet (defaults to the shipped
   *  Default format when omitted). */
  format?: CharacterFormat;
}

export interface ConvertGenerateOutput {
  content: string;
}

/**
 * Generate or refine a BL-format character sheet from a CCv2 card.
 * Calls the AI provider's generateCharacterSheet (for initial conversion)
 * or refineCharacterSheet (for targeted feedback retries).
 */
export async function convertCardGenerate(
  provider: TurnProvider,
  input: ConvertGenerateInput,
  signal?: AbortSignal,
): Promise<ConvertGenerateOutput> {
  const t = input.template;
  const fmt = resolveCharacterFormat(input.format);

  // Build story context from card metadata
  const contextParts: string[] = [];
  if (t.scenario) contextParts.push(`Setting/Scenario: ${t.scenario}`);
  if (t.creatorNotes) contextParts.push(`Creator's Notes: ${t.creatorNotes}`);
  if ((t.tags ?? []).length > 0) {
    contextParts.push(`Tags: ${t.tags!.join(", ")}`);
  }
  const context = contextParts.join("\n") || "(no additional context)";

  let content: string;

  // If retrying with feedback and an existing draft, perform targeted refinement
  if (input.feedback && input.currentContent) {
    content = await provider.refineCharacterSheet(
      input.currentContent,
      t.content,
      input.feedback,
      context,
      signal,
      fmt,
    );
  } else if (typeof provider.convertCharacterSheet === "function") {
    content = await provider.convertCharacterSheet(
      {
        name: t.name,
        content: t.content,
        scenario: t.scenario,
        creatorNotes: t.creatorNotes,
        tags: t.tags,
        feedback: input.feedback,
      },
      fmt,
      signal,
    );
  } else {
    // Fallback for test mocks that only implement generateCharacterSheet
    content = await provider.generateCharacterSheet(
      { name: t.name, description: t.content },
      context,
      signal,
      fmt,
    );
  }

  // Post-process: fill missing sections per the target format
  content = ensureAllSections(content, fmt);
  return { content };
}

export interface ConvertApplyInput {
  template: CharacterTemplate;
  content: string;
}

/**
 * Apply a generated BL sheet to the record: overwrite content, drop format="ccv2",
 * preserve ccv2Content for "Compare to Original", keep metadata.
 */
export function convertCardApply(
  input: ConvertApplyInput,
): Partial<CharacterTemplate> {
  const t = input.template;
  return {
    content: input.content,
    format: undefined, // drops the "ccv2" literal → becomes BL-native
    ccv2Content: t.content, // cache original for comparison
    ccv2CreatorNotes: t.creatorNotes, // cache original creator notes for comparison
    ccv2Tags: t.ccv2Tags ?? t.tags, // cache original tags for comparison / restoration
    summary: "", // reset summary — BL-native re-derives it
    // Explicitly preserve CCv2/CCv3 interop fields & linked lorebooks across conversion
    ...(t.personality !== undefined ? { personality: t.personality } : {}),
    ...(t.mesExample !== undefined ? { mesExample: t.mesExample } : {}),
    ...(t.firstMes !== undefined ? { firstMes: t.firstMes } : {}),
    ...(t.alternateGreetings !== undefined
      ? { alternateGreetings: [...t.alternateGreetings] }
      : {}),
    ...(t.linkedLorebookIds !== undefined
      ? { linkedLorebookIds: [...t.linkedLorebookIds] }
      : {}),
  };
}
