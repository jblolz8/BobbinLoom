/**
 * Pure Layer-1 Scenario Cards domain helpers (ADR-0004):
 * - CCv2/CCv3 multi-field folding into Scenario Card `content`
 * - Dual-source Scenario + Local Story Hook composition with distinct macro scopes
 * - Pure CharacterTemplate -> ScenarioCard input mapping
 * - ScenarioCard -> CCv2 export input adapter
 *
 * Strictly Layer 1: zero `fs`, Fastify, React, or runtime `zod` imports.
 */
import type { CharacterTemplate, ScenarioCard } from "../schemas";
import {
  type Ccv2CardExportInput,
  normalizeIdList,
  normalizeStringList,
} from "./ccv2Interop";
import {
  displayTitle,
  matchesTag,
  normalizeCreator,
  normalizeTags,
  parseQueryTerms,
} from "./characterCards";
import { expandMacros } from "./macros";
import { canonicalizePlaythroughTag } from "./playthroughTagTaxonomy";

export type Ccv2FoldInput = {
  description?: string;
  scenario?: string;
  personality?: string;
  mesExample?: string;
  mes_example?: string;
};

function normalizeFoldedField(value?: string): string {
  return (value ?? "").replace(/\r\n?/g, "\n").trim();
}

/**
 * Fold non-empty CCv2/CCv3 prose fields (`description`, `scenario`,
 * `personality`, `mesExample` / `mes_example`) into a Scenario Card's
 * `content`.
 * - 0 non-empty fields -> `""`
 * - 1 non-empty field -> trimmed prose directly (no redundant heading clutter)
 * - 2+ non-empty fields -> labeled `[Section]` blocks separated by blank lines.
 */
export function foldCcv2ToScenarioContent(parsed: Ccv2FoldInput): string {
  const blocks: Array<{ label: string; text: string }> = [];

  const description = normalizeFoldedField(parsed.description);
  if (description) blocks.push({ label: "Description", text: description });

  const scenario = normalizeFoldedField(parsed.scenario);
  if (scenario) blocks.push({ label: "Scenario", text: scenario });

  const personality = normalizeFoldedField(parsed.personality);
  if (personality) blocks.push({ label: "Personality", text: personality });

  const mesExample =
    normalizeFoldedField(parsed.mesExample) ||
    normalizeFoldedField(parsed.mes_example);
  if (mesExample) {
    blocks.push({ label: "Example Dialogue", text: mesExample });
  }

  if (blocks.length === 0) return "";
  if (blocks.length === 1) return blocks[0].text;

  return blocks.map((b) => `[${b.label}]\n${b.text}`).join("\n\n");
}

export type ScenarioContextPlaythroughInput = {
  scenarioDescription?: string;
  playerCharacter?: { name: string };
  player?: { name: string };
};

function resolveCastMacroName(
  activeCastNames: readonly string[] | string | undefined,
): string {
  if (typeof activeCastNames === "string") {
    const trimmed = activeCastNames.trim();
    return trimmed || "the characters";
  }
  if (Array.isArray(activeCastNames)) {
    const cleaned = activeCastNames.map((n) => n.trim()).filter(Boolean);
    if (cleaned.length > 0) return cleaned.join(", ");
  }
  return "the characters";
}

/**
 * Compose the dual-source `compiledScenario` prompt surface (ADR-0004):
 * - Scenario Card `content`: pre-expands `{{user}}` -> player name and
 *   `{{char}}` -> `scenarioCard.name` (leaving unknown `{{...}}` literal).
 * - Local Story Hook (`playthrough.scenarioDescription`): expands `{{user}}` ->
 *   player name and `{{char}}` -> active cast names (or `"the characters"`).
 * - Both non-empty: `<expanded Card>\n\n[Local Story Hook]\n<expanded Hook>`.
 * - Only one non-empty: that block alone (no empty wrapper).
 * - Neither non-empty: `""`.
 * Never mutates `playthrough` or `scenarioCard`.
 */
export function composeScenarioContext(
  playthrough: ScenarioContextPlaythroughInput,
  scenarioCard: Pick<ScenarioCard, "name" | "content"> | null | undefined,
  activeCastNames?: readonly string[] | string,
): string {
  const playerName =
    playthrough.playerCharacter?.name ?? playthrough.player?.name ?? "";

  const expandedCard = scenarioCard?.content?.trim()
    ? expandMacros(scenarioCard.content, scenarioCard.name, playerName).trim()
    : "";

  const castName = resolveCastMacroName(activeCastNames);
  const expandedHook = playthrough.scenarioDescription?.trim()
    ? expandMacros(
        playthrough.scenarioDescription,
        castName,
        playerName,
      ).trim()
    : "";

  if (expandedCard && expandedHook) {
    return `${expandedCard}\n\n[Local Story Hook]\n${expandedHook}`;
  }
  if (expandedCard) return expandedCard;
  if (expandedHook) return expandedHook;
  return "";
}

export type ScenarioCardInput = Omit<
  ScenarioCard,
  "id" | "createdAt" | "updatedAt" | "tags" | "content"
> & {
  content?: string;
  tags?: string[];
};

/**
 * Pure mapping from a `CharacterTemplate` into a new `ScenarioCard` creation
 * payload. Folds non-empty character prose (`content` + CCv2 fields) and
 * preserves greetings, linked lorebooks, metadata, and all 6 CCv2 backup fields.
 */
export function copyCharacterToScenarioRecord(
  template: CharacterTemplate,
): ScenarioCardInput {
  const name = displayTitle(template);
  const summary = template.summary?.trim() || undefined;
  const content = foldCcv2ToScenarioContent({
    description: template.content,
    scenario: template.scenario,
    personality: template.personality,
    mesExample: template.mesExample,
  });

  const normalizedCreator = normalizeCreator(template.creator) || undefined;
  const creatorNotes = template.creatorNotes?.trim()
    ? template.creatorNotes
    : undefined;
  const cardVersion = template.cardVersion?.trim() || undefined;
  const firstMes = template.firstMes?.trim() ? template.firstMes : undefined;
  const alternateGreetings = normalizeStringList(template.alternateGreetings);
  const linkedLorebookIds = normalizeIdList(template.linkedLorebookIds);

  const ccv2Content =
    template.ccv2Content !== undefined
      ? template.ccv2Content
      : template.format === "ccv2" && template.content.trim()
        ? template.content
        : undefined;
  const ccv2Scenario = template.scenario?.trim()
    ? template.scenario
    : undefined;
  const ccv2Personality = template.personality?.trim()
    ? template.personality
    : undefined;
  const ccv2MesExample = template.mesExample?.trim()
    ? template.mesExample
    : undefined;
  const ccv2CreatorNotes =
    template.ccv2CreatorNotes !== undefined
      ? template.ccv2CreatorNotes
      : template.format === "ccv2" && template.creatorNotes?.trim()
        ? template.creatorNotes
        : undefined;
  const ccv2Tags =
    template.ccv2Tags !== undefined
      ? [...template.ccv2Tags]
      : template.format === "ccv2" && template.tags?.length
        ? [...template.tags]
        : undefined;

  return {
    name,
    ...(summary ? { summary } : {}),
    content,
    tags: normalizeTags(template.tags ?? []),
    ...(normalizedCreator ? { creator: normalizedCreator } : {}),
    ...(creatorNotes ? { creatorNotes } : {}),
    spec: "bobbinloom_scenario",
    specVersion: "1.0",
    ...(cardVersion ? { cardVersion } : {}),
    ...(firstMes ? { firstMes } : {}),
    ...(alternateGreetings ? { alternateGreetings } : {}),
    ...(linkedLorebookIds ? { linkedLorebookIds } : {}),
    ...(ccv2Content !== undefined ? { ccv2Content } : {}),
    ...(ccv2Scenario !== undefined ? { ccv2Scenario } : {}),
    ...(ccv2Personality !== undefined ? { ccv2Personality } : {}),
    ...(ccv2MesExample !== undefined ? { ccv2MesExample } : {}),
    ...(ccv2CreatorNotes !== undefined ? { ccv2CreatorNotes } : {}),
    ...(ccv2Tags !== undefined ? { ccv2Tags } : {}),
  };
}

/**
 * Map a `ScenarioCard` to the structural `Ccv2CardExportInput` accepted by
 * `buildCcv2CardPayload` in `src/engine/ccv2Interop.ts`.
 */
export function buildScenarioCcv2Input(
  card: ScenarioCard,
): Ccv2CardExportInput {
  return {
    name: card.name,
    content: card.content,
    scenario: card.ccv2Scenario ?? "",
    personality: card.ccv2Personality ?? "",
    mesExample: card.ccv2MesExample ?? "",
    firstMes: card.firstMes ?? "",
    alternateGreetings: card.alternateGreetings
      ? [...card.alternateGreetings]
      : [],
    creatorNotes: card.creatorNotes ?? "",
    tags: [...(card.tags ?? [])],
    creator: card.creator ?? "",
    cardVersion: card.cardVersion ?? "",
  };
}

type ParsedScenarioFilter =
  | { kind: "tag"; negate: boolean; raw: string; canonical: string }
  | { kind: "creator"; negate: boolean; value: string }
  | { kind: "text"; negate: boolean; value: string };

/**
 * Shared Booru-style filter for Scenario Cards supporting quoted phrases,
 * `-negation`, `tag:` (with canonical playthrough-tag equivalence & `*` wildcards),
 * `creator:`, and plain-text matching across name, summary, creator, creatorNotes, and tags.
 */
export function filterScenarios(
  cards: readonly ScenarioCard[],
  query: string,
): ScenarioCard[] {
  const terms = parseQueryTerms(query);
  if (terms.length === 0) return [...cards];

  const filters: ParsedScenarioFilter[] = [];
  let hasTagFilters = false;
  let hasTextFilters = false;

  for (const raw of terms) {
    const negate = raw.startsWith("-");
    const term = negate ? raw.slice(1) : raw;
    if (!term) continue;
    if (term.startsWith("tag:") && term.length > 4) {
      const target = term.slice(4);
      hasTagFilters = true;
      filters.push({
        kind: "tag",
        negate,
        raw: target,
        canonical: canonicalizePlaythroughTag(target),
      });
    } else if (term.startsWith("creator:") && term.length > 8) {
      filters.push({
        kind: "creator",
        negate,
        value: term.slice(8),
      });
    } else {
      hasTextFilters = true;
      filters.push({
        kind: "text",
        negate,
        value: term,
      });
    }
  }

  if (filters.length === 0) return [...cards];

  return cards.filter((card) => {
    const rawTags =
      hasTagFilters || hasTextFilters
        ? (card.tags ?? []).map((t) => t.toLowerCase())
        : null;
    const canonicalTags =
      hasTagFilters && rawTags
        ? rawTags.map((t) => canonicalizePlaythroughTag(t))
        : null;
    const creator = (card.creator ?? "").toLowerCase();
    const haystack = hasTextFilters
      ? [
          card.name,
          card.summary ?? "",
          card.creator ?? "",
          card.creatorNotes ?? "",
          ...(rawTags ?? []),
        ]
          .join("\n")
          .toLowerCase()
      : "";

    for (const f of filters) {
      let hit: boolean;
      if (f.kind === "tag") {
        hit = (rawTags ?? []).some(
          (t, idx) =>
            matchesTag(t, f.raw) ||
            (f.canonical !== "" && canonicalTags?.[idx] === f.canonical),
        );
      } else if (f.kind === "creator") {
        hit = creator.includes(f.value);
      } else {
        hit =
          (rawTags ?? []).some((t) => matchesTag(t, f.value)) ||
          haystack.includes(f.value);
      }
      if (f.negate ? hit : !hit) return false;
    }
    return true;
  });
}
