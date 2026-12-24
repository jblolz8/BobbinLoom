import {
  joinContentSections,
  splitContentSections,
  summaryFromContent,
} from "../../engine/characterSections";
import {
  formatSectionHeaders,
  formatSections,
} from "../../engine/characterFormat";
import { ITEMS } from "../../engine/demoData";
import {
  buildMemoryQueryText,
  collectLorebookEntries,
  compareChaptersChronologically,
  retrieveMemoriesVector,
  scanLorebooks,
  toActivatedLorebookEntryInfo,
  updateLorebookTimingRecord,
  type LorebookInput,
} from "../../engine/engine";
import {
  evaluatePromptMacros,
  expandMacros,
  expandPlaythroughTagsMacro,
  expandPromptMacrosInText,
  expandUserMacro,
  type PromptMacroContext,
} from "../../engine/macros";
import {
  CONTEXT_SAFETY_RESERVE,
  ENGINE_MARKER_IDS,
  isEngineMarker,
  normalizeTimelineModules,
  PROMPT_MESSAGE_OVERHEAD_TOKENS,
  resolveAssistantPrefill,
  spliceDepthInjections,
  squashConsecutiveSystemMessages,
  type DepthInjection,
} from "../../engine/promptTimeline";
import {
  applyRegexScripts,
  REGEX_PLACEMENT,
} from "../../engine/regexEngine";
import { composeScenarioContext } from "../../engine/scenarioCards";
import type {
  ActivatedLorebookEntryInfo,
  EntryTimingState,
  LorebookEntry,
  LorebookFile,
  RegexScript,
  ScenarioCard,
  TextJsonMode,
} from "../../schemas";
import type {
  CharacterFormat,
  CharacterInstance,
  CharacterTemplate,
  ParsedUserInput,
  Playthrough,
  PromptConfig,
  PromptPresetModule,
} from "../../schemas";
import type {
  PromptBudgetMeta,
  PromptUsage,
  PromptUsageBreakdown,
} from "../provider";
import { VERBATIM_CHAPTER_LIMIT } from "../provider";
import { getLorebook } from "../store";
import { getScenario } from "../stores/scenarios";

/**
 * Render one character's sheet blob for the prompt (D6/D9/D10).
 * Every BL sheet's [Clothing] section is dropped (the outfit is rendered as a
 * derived line outside this helper); CCv2 sheets are verbatim raw blobs (no
 * structured clothing). Macros are expanded at prompt-build time only — source
 * and stored data are never modified.
 */
function renderCharacterSheet(
  tpl: CharacterTemplate | undefined,
  instance: CharacterInstance,
  playerName: string,
): string {
  if (!tpl) return "(no character data)";
  let blob = tpl.content ?? "(no character data)";
  // Structured clothing is the single source of truth, so the [Clothing] section
  // is ALWAYS a generation scaffold and never reaches the prompt. The condition
  // deliberately does not test `instance.clothing.length`: a character wearing
  // nothing is a legitimate state, and gating on it leaked the raw section (and
  // its "(not established)" stub) into the context exactly when the outfit was
  // empty — the case that made a slime girl's own body read as garments.
  if (tpl.format !== "ccv2") {
    const { preamble, sections } = splitContentSections(blob);
    blob = joinContentSections(
      sections.filter((s) => s.header.toLowerCase() !== "clothing"),
      preamble,
    );
  }
  return expandMacros(blob, instance.name, playerName); // D10: runtime-only
}

export type SummarizePlaythroughOptions = {
  /** Omit full static character sheets when already emitted via `charDescription` / `{{description}}`. */
  omitCastSheets?: boolean;
  /** Omit static player profile prose when already emitted via `personaDescription` / `{{persona}}`. */
  omitPlayerProfile?: boolean;
};

/**
 * Compile all active (in-scene) characters' static sheets in ST Group Chat `APPEND` order,
 * resolving each character's own `{{char}}` to that character's name before joining.
 */
export function compileCharacterDescriptions(state: Playthrough): string {
  const activeSet = new Set(state.activeCharacters ?? []);
  const activeChars = state.characters.filter((c) => activeSet.has(c.id));
  if (activeChars.length === 0) return "";

  const playerName = state.playerCharacter.name;
  return activeChars
    .map((character) => {
      if (character.templateId) {
        const tpl = state.characterTemplates.find(
          (t) => t.id === character.templateId,
        );
        const contentBlob = renderCharacterSheet(tpl, character, playerName);
        return `CHARACTER: ${character.name} (${character.id})\n${contentBlob}`;
      }
      const desc = expandMacros(
        character.description || "(no description)",
        character.name,
        playerName,
      );
      return `CHARACTER: ${character.name} (${character.id})\nRole: ${character.storyRole}\nDescription: ${desc}`;
    })
    .join("\n\n");
}

function compileActiveCastTemplateField(
  state: Playthrough,
  selector: (tpl: CharacterTemplate) => string | undefined,
): string {
  const activeSet = new Set(state.activeCharacters ?? []);
  const activeChars = state.characters.filter((c) => activeSet.has(c.id));
  if (activeChars.length === 0) return "";

  const playerName = state.playerCharacter.name;
  const blocks: Array<{ name: string; text: string }> = [];
  for (const character of activeChars) {
    if (!character.templateId) continue;
    const tpl = state.characterTemplates.find(
      (t) => t.id === character.templateId,
    );
    const raw = (tpl ? selector(tpl) : undefined)?.trim() ?? "";
    if (!raw) continue;
    blocks.push({
      name: character.name,
      text: expandMacros(raw, character.name, playerName),
    });
  }
  if (blocks.length === 0) return "";
  if (blocks.length === 1) return blocks[0].text;
  return blocks.map((b) => `${b.name}:\n${b.text}`).join("\n\n");
}

/**
 * Compile all active (in-scene) characters' `personality` fields in ST Group Chat
 * `APPEND` order, resolving each character's own `{{char}}` and `{{user}}` macros.
 * Returns `""` when no active character has a non-empty `personality`.
 */
export function compileCharacterPersonalities(state: Playthrough): string {
  return compileActiveCastTemplateField(state, (tpl) => tpl.personality);
}

/**
 * Compile all active (in-scene) characters' `mesExample` fields in ST Group Chat
 * `APPEND` order, resolving each character's own `{{char}}` and `{{user}}` macros.
 * Returns `""` when no active character has a non-empty `mesExample`.
 */
export function compileDialogueExamples(state: Playthrough): string {
  return compileActiveCastTemplateField(state, (tpl) => tpl.mesExample);
}

/**
 * Compile the player character's static persona profile (`personaDescription` / `{{persona}}`).
 */
export function compilePlayerPersona(state: Playthrough): string {
  const playerName = state.playerCharacter.name;
  const expandPlayer = (text: string) => expandUserMacro(text, playerName);
  const parts = [
    `${playerName}${state.playerCharacter.description ? ` — ${expandPlayer(state.playerCharacter.description)}` : ""}`,
    state.playerCharacter.bodyType
      ? `Body: ${expandPlayer(state.playerCharacter.bodyType)}`
      : "",
    state.playerCharacter.appearance
      ? `Appearance: ${expandPlayer(state.playerCharacter.appearance)}`
      : "",
  ].filter(Boolean);
  return parts.join("\n");
}

export function summarizePlaythrough(
  state: Playthrough,
  options?: SummarizePlaythroughOptions,
): string {
  const activeSet = new Set(state.activeCharacters ?? []);
  const activeChars = state.characters.filter((c) => activeSet.has(c.id));
  const inactiveChars = state.characters.filter((c) => !activeSet.has(c.id));

  // Player-owned text can carry {{user}} — a persona description is the usual place —
  // and has no {{char}} owner, so that macro stays literal. The derived Clothing /
  // Conditions / Flags lines below are engine state rather than prose, and are
  // deliberately NOT expanded: a literal "{{" there is user data being displayed.
  const playerName = state.playerCharacter.name;
  const expandPlayer = (text: string) => expandUserMacro(text, playerName);
  const omitCastSheets = Boolean(options?.omitCastSheets);
  const omitPlayerProfile = Boolean(options?.omitPlayerProfile);

  const activeCharacterLines = activeChars.map((character) => {
    let clothingLine = "";
    if (character.clothing && character.clothing.length > 0) {
      // The [Clothing] section was already dropped (BL only) inside
      // renderCharacterSheet; only the derived line is built here.
      clothingLine = `Clothing: ${character.clothing.map((c) => `${c.slot}: ${c.name}${c.state ? ` (${c.state})` : ""}`).join("; ")}`;
    }

    if (character.templateId) {
      const tpl = state.characterTemplates.find(
        (t) => t.id === character.templateId,
      );
      const contentBlob = omitCastSheets
        ? ""
        : renderCharacterSheet(tpl, character, state.playerCharacter.name);

      const runtimeBlock = [
        "[RUNTIME STATE]",
        `Role: ${character.storyRole}`,
        `Mood: ${character.mood}`,
        `Toward Player: ${character.towardPlayer}`,
        clothingLine,
        character.conditions.length > 0
          ? `Conditions: ${character.conditions.join(", ")}`
          : "",
        character.flags.length > 0
          ? `Flags: ${character.flags.join(", ")}`
          : "",
        // The memory anchor is model-written, so it is the one runtime field that can
        // plausibly carry a macro, and it belongs to THIS character — so both macros
        // resolve. mood / towardPlayer / conditions / flags are engine labels, and are
        // deliberately left alone.
        `Memory: ${expandMacros(character.memorySummary, character.name, state.playerCharacter.name)}`,
      ]
        .filter(Boolean)
        .join("\n");

      return [
        `ACTIVE CHARACTER [Detailed Character]: ${character.name} (${character.id})`,
        ...(contentBlob ? [contentBlob, ""] : []),
        runtimeBlock,
      ].join("\n");
    } else {
      const runtimeBlock = [
        "[RUNTIME STATE]",
        `Role: ${character.storyRole}`,
        `Mood: ${character.mood}`,
        `Toward Player: ${character.towardPlayer}`,
        clothingLine,
        character.conditions.length > 0
          ? `Conditions: ${character.conditions.join(", ")}`
          : "",
        character.flags.length > 0
          ? `Flags: ${character.flags.join(", ")}`
          : "",
        `Memory: ${expandMacros(character.memorySummary, character.name, state.playerCharacter.name)}`,
      ]
        .filter(Boolean)
        .join("\n");

      return [
        `ACTIVE CHARACTER [Simple Character]: ${character.name} (${character.id})`,
        ...(omitCastSheets
          ? []
          : [
              `Role: ${character.storyRole}`,
              `Description: ${character.description || "(no description)"}`,
              "",
            ]),
        runtimeBlock,
      ].join("\n");
    }
  });

  const inactiveLines = inactiveChars.map((character) => {
    if (character.templateId) {
      const tpl = state.characterTemplates.find(
        (t) => t.id === character.templateId,
      );
      const summary = expandMacros(
        tpl?.summary || summaryFromContent(tpl?.content ?? "") || "no details",
        character.name,
        state.playerCharacter.name,
      );
      return [
        `- [Detailed Character] ${character.name} (${character.id}) [Role: ${character.storyRole}]`,
        character.towardPlayer !== "neutral"
          ? ` [${character.towardPlayer}]`
          : "",
        ` — ${summary}`,
        character.conditions.length > 0
          ? `, ${character.conditions.join(", ")}`
          : "",
        character.flags.length > 0
          ? ` [Flags: ${character.flags.join(", ")}]`
          : "",
      ].join("");
    } else {
      return [
        `- [Simple Character] ${character.name} (${character.id}) [Role: ${character.storyRole}]`,
        character.towardPlayer !== "neutral"
          ? ` [${character.towardPlayer}]`
          : "",
        ` — ${character.description || "no details"}`,
        character.conditions.length > 0
          ? `, ${character.conditions.join(", ")}`
          : "",
        character.flags.length > 0
          ? ` [Flags: ${character.flags.join(", ")}]`
          : "",
      ].join("");
    }
  });
  const inactiveBlock =
    inactiveLines.length > 0
      ? [
          "INACTIVE CHARACTERS (off-screen — full details withheld):",
          ...inactiveLines,
        ]
      : [];

  const worldStateLines = state.worldState.map(
    (ws) => `- ${ws.id}: ${ws.name} — ${ws.description}`,
  );

  const inventoryLines = state.inventory.map((item) => {
    const def = (state.itemCatalog ?? ITEMS).find((i) => i.id === item.itemId);
    const displayName = def?.name ?? item.itemId;
    return `- ${displayName} x${item.quantity}`;
  });
  const allowedItems = (state.itemCatalog ?? ITEMS)
    .map((item) => item.id)
    .join(", ");

  const playerBlock = omitPlayerProfile
    ? [
        `PLAYER CHARACTER: ${state.playerCharacter.name}`,
        `Clothing: ${state.playerCharacter.clothing.length ? state.playerCharacter.clothing.map((c) => `${c.slot}: ${c.name}${c.state ? ` (${c.state})` : ""}`).join("; ") : "none"}`,
        `Conditions: ${state.playerCharacter.conditions.length ? state.playerCharacter.conditions.join(", ") : "none"}`,
        `Player Flags: ${state.playerCharacter.flags.length ? state.playerCharacter.flags.join(", ") : "none"}`,
      ]
    : [
        "PLAYER CHARACTER:",
        `${state.playerCharacter.name} — ${expandPlayer(state.playerCharacter.description)}`,
        `Body: ${expandPlayer(state.playerCharacter.bodyType)}`,
        `Appearance: ${expandPlayer(state.playerCharacter.appearance)}`,
        `Clothing: ${state.playerCharacter.clothing.length ? state.playerCharacter.clothing.map((c) => `${c.slot}: ${c.name}${c.state ? ` (${c.state})` : ""}`).join("; ") : "none"}`,
        `Conditions: ${state.playerCharacter.conditions.length ? state.playerCharacter.conditions.join(", ") : "none"}`,
        `Player Flags: ${state.playerCharacter.flags.length ? state.playerCharacter.flags.join(", ") : "none"}`,
      ];

  return [
    `Turn: ${state.turn}`,
    "",
    ...playerBlock,
    "",
    "ACTIVE CHARACTERS (in the scene):",
    ...(activeCharacterLines.length
      ? activeCharacterLines
      : ["(none currently in the scene)"]),
    "",
    ...inactiveBlock,
    ...(inactiveBlock.length > 0 ? [""] : []),
    "Inventory:",
    ...(inventoryLines.length ? inventoryLines : ["- empty"]),
    "",
    "World State:",
    ...(worldStateLines.length ? worldStateLines : ["- none"]),
    "",
    "Allowed IDs:",
    `Items: ${allowedItems}`,
    `Characters: ${state.characters.map((character) => character.id).join(", ")}`,
  ].join("\n");
}

type SystemPromptSegments = {
  modules: number;
  outputFormat: number;
  lorebook: number;
};

export type ModuleMacroContext = {
  playthroughTags?: readonly string[] | null;
  playerName?: string;
};

export function renderModules(
  modules: PromptPresetModule[] | undefined,
  context?: ModuleMacroContext,
): string {
  return (modules ?? [])
    .filter((m) => m.enabled)
    .sort((a, b) => a.order - b.order)
    .map((m) => {
      let text = expandPlaythroughTagsMacro(
        m.content,
        context?.playthroughTags,
      );
      if (context?.playerName) {
        text = expandUserMacro(text, context.playerName);
      }
      return text;
    })
    .join("\n\n");
}

/** Stable, cache-friendly prefix: preset modules then lorebook "before" entries. */
export function buildStableSystemBlock(
  modules: PromptPresetModule[],
  lorebookBefore: string,
  context?: ModuleMacroContext,
): string {
  return [renderModules(modules, context), lorebookBefore]
    .filter(Boolean)
    .join("\n\n");
}

export function buildSystemPrompt(
  choicesEnabled: boolean,
  modules: PromptPresetModule[],
  lorebookBefore: string,
  lorebookAfter: string,
  format?: CharacterFormat,
  context?: ModuleMacroContext,
): { text: string; segments: SystemPromptSegments } {
  const moduleContents = renderModules(modules, context);
  const lorebookSection = [lorebookBefore, lorebookAfter]
    .filter(Boolean)
    .join("\n\n");
  const outputInstructions = buildOutputContract(choicesEnabled, format);

  const parts = [lorebookSection, moduleContents, outputInstructions].filter(
    Boolean,
  );
  return {
    text: parts.join("\n\n"),
    segments: {
      modules: moduleContents.length,
      outputFormat: outputInstructions.length,
      lorebook: lorebookSection.length,
    },
  };
}

/** Volatile output contract: JSON shape, per-field guidance, choice rules. */
export function buildOutputContract(
  choicesEnabled: boolean,
  format?: CharacterFormat,
): string {
  const sectionHeaders = formatSectionHeaders(format);
  const sectionNamesList = sectionHeaders.join(", ");
  const bulletedSections = formatSections(format)
    .filter((s) => !s.inline)
    .map((s) => s.name)
    .filter((n) => n.toLowerCase() !== "clothing")
    .join(", ");

  const outputInstructions = [
    "",
    "---",
    "OUTPUT FORMAT",
    "Return ONLY a JSON object with this shape:",
    "{",
    '  "narrative": "story text shown to the user",',
    choicesEnabled
      ? '  "choices": ["optional suggested choice 1", "optional suggested choice 2"],'
      : "",
    '  "statePatch": {',
    '    "worldStateAdd": [{ "name": "🌧️ Heavy Rain", "description": "A torrential downpour affects visibility." }],',
    '    "worldStateRemove": ["ws_id_or_name"],',
    '    "worldStateUpdate": [{ "id": "ws_id", "name": "🌦️ Light Rain", "description": "The storm has passed, drizzling." }],',
    '    "characterMood": [{ "characterId": "inst_id_or_name", "mood": "nervous" }],',
    '    "characterTowardPlayer": [{ "characterId": "inst_id_or_name", "towardPlayer": "wary" }],',
    '    "characterConditionsAdd": [{ "characterId": "inst_id_or_name", "conditions": ["🤕 Wounded"] }],',
    '    "characterConditionsRemove": [{ "characterId": "inst_id_or_name", "conditions": ["😴 Exhausted"] }],',
    '    "characterConditionsReplace": [{ "characterId": "inst_id_or_name", "from": "🤕 Bleeding", "to": "🩹 Bandaged" }],',
    '    "characterFlagsAdd": [{ "characterId": "inst_id_or_name", "flags": ["knows_secret"] }],',
    '    "characterFlagsRemove": [{ "characterId": "inst_id_or_name", "flags": ["old_flag"] }],',
    '    "characterMemory": [{ "characterId": "inst_id_or_name", "memorySummary": "Mira now trusts the player after they saved her." }],',
    '    "characterEnterScene": ["inst_id_or_name"],',
    '    "characterExitScene": ["inst_id_or_name"],',
    '    "characterUpdateRole": [{ "characterId": "inst_id_or_name", "storyRole": "Companion" }],',
    '    "characterAddSimple": [{ "name": "Borg", "description": "Gruff blacksmith", "storyRole": "Local Blacksmith" }],',
    '    "characterFleshOut": { "characterId": "inst_id_or_name" },',
    '    "inventoryAdd": [{ "itemId": "item_id", "quantity": 1 }],',
    '    "inventoryRemove": [{ "itemId": "item_id", "quantity": 1 }],',
    '    "itemAdd": [{ "id": "item_revolver", "name": "🔫 Revolver", "type": "weapon", "description": "A standard-issue sidearm.", "quantity": 1 }],',
    '    "itemUpdate": [{ "itemId": "item_revolver", "name": "🔫 Rusted Revolver", "description": "Corroded from years in the rain." }],',
    '    "memoryEvents": [{ "type": "action", "summary": "Escaped the ambush in the alley", "importance": 2, "tags": ["Mira", "Alleyway"] }],',
    '    "characterSectionUpdate": [{ "characterId": "inst_id_or_name", "section": "Clothing", "content": "- Top: Torn silk blouse\\n- Bottom: Leather pants" }],',
    '    "playerClothingAdd": [{ "slot": "Top", "name": "Wool coat", "state": "damp" }],',
    '    "playerClothingRemove": [{ "slot": "Hands" }],',
    '    "playerClothingSetState": [{ "slot": "Top", "state": "torn" }],',
    '    "playerConditionsAdd": ["🤕 Wounded"],',
    '    "playerConditionsRemove": ["😴 Exhausted"],',
    '    "playerConditionsReplace": [{ "from": "🤕 Bleeding", "to": "🩹 Bandaged" }],',
    '    "playerFlagsAdd": ["🗝️ Knows the Password"],',
    '    "playerFlagsRemove": ["old_player_flag"]',
    "  }",
    "}",
    "",
    "Emit a statePatch whenever the narrative changes characters, environment, status, or introduces memorable events. Only include fields that have updates this turn. Never invent item or character IDs — use only the allowed IDs from the state summary (except when introducing a new item or simple character).",
    "- Active characters are present in the scene. Inactive characters are off-screen. Do not have inactive characters speak, act, or be physically present in the scene unless brought in via characterEnterScene.",
    "- Inactive characters can still be affected by statePatch: mood, conditions, flags, clothing, and memory patches apply to them normally.",
    "- While a character is off-screen they may evolve: when dramatically appropriate, update their mood, conditions, or flags via statePatch even though they are not present. Changes become visible when they return.",
    "",
    "FIELD GUIDANCE:",
    "- characterMood: set a character's current mood (e.g. happy, nervous, angry).",
    "- characterTowardPlayer: set a character's stance toward the player (e.g. friendly, wary, hostile).",
    '- characterConditionsAdd/Remove/Replace: actively track physical, mental, and emotional status effects resulting from turn events (e.g. "🤕 Wounded", "😴 Exhausted", "✨ Inspired", "😰 Terrified"). Remove temporary conditions using characterConditionsRemove when healed, rested, cured, or no longer active to prevent clutter. Use characterConditionsReplace ({ "characterId": "...", "from": "...", "to": "..." }) to evolve a condition (e.g. Bleeding to Bandaged).',
    "- characterFlagsAdd/Remove: set or clear narrative flags on a character (e.g. knows_secret, met_player). Clear flags using characterFlagsRemove when the event or situation has concluded.",
    "- characterMemory: update what the character remembers about the player and recent events. Use this to track relationship development.",
    "- characterEnterScene: add characters to the active scene when they arrive or appear. Use character IDs or names from the known characters roster.",
    "- characterExitScene: remove characters from the active scene when they leave, depart, or move off-screen.",
    "- characterUpdateRole: update a character's dynamic storyRole (e.g. 'Companion', 'Captive', 'Rival', 'Ally').",
    "- characterAddSimple: introduce a new named simple character when one appears in the story. Provide name, a brief description, and their initial storyRole. They enter the active scene immediately and persist in the world.",
    "- characterFleshOut: flesh out a simple character into a full detailed character when they become central to the story. Use sparingly.",
    "- memoryEvents: Record 1-2 timeline events every turn for significant narrative developments, character actions, discoveries, dialogue revelations, or combat outcomes. These form the permanent Event Timeline of the adventure. Use standard types: 'action', 'dialogue', 'discovery', 'combat', or 'milestone'. Importance ranges from 1 (minor detail) to 5 (pivotal plot shift). ALWAYS include tags with the current character names and locations. Tags power the memory retrieval system — untagged events won't be recalled in the right context.",
    "- inventoryAdd/inventoryRemove: change quantities of items that already exist in the item catalog. Use itemId (not name). Removing more than the player has will be rejected.",
    "- itemAdd: introduce a new item into the world (e.g. when the player finds or receives something). Provide a unique snake_case id (item_ prefix), an emoji-prefixed name, a descriptive type word, a one-line description, and quantity. The item is added to the catalog AND inventory automatically — no separate inventoryAdd needed.",
    "- itemUpdate: update an existing item's name, type, or description (e.g. a weapon rusts, a potion is identified, an item is examined). All fields optional — only send what changed.",
    "- playerClothingAdd/Remove/SetState: manage player clothing. Slots are freeform strings. Add overwrites the same slot. SetState updates an existing item state (e.g. wet, torn).",
    '- playerConditionsAdd/Remove/Replace: actively track the player\'s physical and emotional status conditions with emoji prefixes (e.g. "🤕 Wounded", "😴 Exhausted", "⚡ Adrenaline Rush", "🥶 Freezing"). Remove conditions using playerConditionsRemove when healed, rested, or treated. Use playerConditionsReplace ({ "from": "...", "to": "..." }) to transition a condition (e.g. "🤕 Bleeding" to "🩹 Bandaged").',
    '- playerFlagsAdd/Remove: player-specific flags separate from world flags. Use emoji-prefixed human-readable names (e.g. "🗝️ Knows the Password"). Remove flags when a temporary state or milestone is passed.',
    "- worldStateAdd/Remove/Update: ACTIVE, ONGOING conditions of the world (e.g. 🌧️ Heavy Rain, 🚨 Town on Alert, 🕯️ Dimly Lit Crypt). Actively register ongoing environmental situations, weather changes, location threats, or scene conditions when they arise. DO NOT use this as an event log or timeline for past events. When an ongoing state resolves or concludes, remove it using worldStateRemove to keep the active world state accurate.",
    `- characterSectionUpdate: replace the entire content of one section in a character's sheet. Use canonical section names: ${sectionNamesList}. Send the COMPLETE new text for that section, not a delta. Use this to update clothing, appearance changes, or personality shifts. The "Clothing" section is managed via characterClothing* patches — a Clothing section update is applied as a full outfit replace. Prefer the characterSectionItem* actions for incremental changes to bulleted sections of ACTIVE characters; use this whole-section replace for full rewrites, freeform Communication sections, and INACTIVE characters.`,
    "- characterClothingAdd/Remove/SetState/Set: manage a character's worn clothing. Add items by slot (one item per slot), remove by slot, set state (wet, torn, removed) on worn items, or Set to replace the whole outfit.",
    `- characterSectionItemAdd: add ONE item to a bulleted section (${bulletedSections}). Send the new item text without a leading dash. The engine appends it as a bullet; exact duplicates are ignored. Use this for newly-discovered traits (e.g. a Like the character realizes mid-story). Requires the character to be ACTIVE in the scene.`,
    "- characterSectionItemRemove: remove ONE item from a bulleted section by its exact current text. Use this when a trait no longer holds (e.g. a Like removed after a traumatic outdoors event). Rejected if no exact match exists. Requires the character to be ACTIVE in the scene.",
    "- characterSectionItemReplace: replace ONE bullet's text in a section. Send 'from' (exact current text) and 'to' (new text). Use for evolving traits (personality shifts). Rejected if 'from' has no exact match. Requires the character to be ACTIVE in the scene.",
    choicesEnabled
      ? "Include 2-4 concise, meaningfully different suggested choices."
      : "Do NOT include a choices field.",
    "Keep narrative under 350 words.",
  ].join("\n");

  return outputInstructions;
}

export type PromptRole = "system" | "user" | "assistant";

/** One outgoing chat message. Distinct from the persisted `ChatMessage` schema
 *  type in src/schemas — this one exists only for the duration of one request. */
export type PromptMessage = { role: PromptRole; content: string };

export type PromptBudget = {
  contextWindow: number;
  /** Output tokens reserved for the completion — must mirror the request's `max_tokens`. */
  reserveOutputTokens: number;
  /** Last turn's measured/estimated prompt-token ratio. Scales ONLY the budget
   *  maths (fixedCost + per-message history cost) — never the reported estimate. */
  calibration?: number;
};

/** Estimation is chars/4 everywhere until real usage is available (Phase 3). */
export { CONTEXT_SAFETY_RESERVE, PROMPT_MESSAGE_OVERHEAD_TOKENS };
export const MIN_HISTORY_MESSAGES = 2;
/** Bounds for the self-calibration ratio fed back into the budget. */
export const MIN_TOKEN_CALIBRATION = 1;
export const MAX_TOKEN_CALIBRATION = 4;

/** Canonical calibration identity key scoping `tokenCalibration` to a specific
 *  connection + model so provider or model edits never leak stale tokenizer ratios. */
export function formatCalibrationKey(
  providerId: string,
  model: string,
): string {
  return `${providerId}::${model}`;
}

/**
 * Resolves the effective self-calibration multiplier for a prompt build.
 * When `calibrationKey` is supplied, `playthrough.tokenCalibration` is honored
 * ONLY if `playthrough.tokenCalibrationKey === calibrationKey`; mismatches (or
 * legacy untagged records on a keyed connection) safely fall back to `1`.
 * When `calibrationKey` is omitted (e.g., minimal headless test stubs),
 * falls back to `clampCalibration(playthrough.tokenCalibration)`.
 */
export function resolveEffectiveCalibration(
  playthrough: Pick<Playthrough, "tokenCalibration" | "tokenCalibrationKey">,
  calibrationKey?: string,
): number {
  if (calibrationKey !== undefined) {
    if (playthrough.tokenCalibrationKey !== calibrationKey) {
      return MIN_TOKEN_CALIBRATION;
    }
    return clampCalibration(playthrough.tokenCalibration);
  }
  return clampCalibration(playthrough.tokenCalibration);
}

/**
 * Clamps a measured/estimated token ratio into [MIN_TOKEN_CALIBRATION,
 * MAX_TOKEN_CALIBRATION], returning 1 for a missing or non-finite value.
 *
 * The floor of 1 is deliberate: chars/4 is treated as a lower bound on the true
 * size. A tokenizer that looks more efficient than chars/4 must never be used to
 * pack MORE history in — over-admitting risks a provider error or silent
 * truncation, while under-admitting only costs a little context.
 */
export function clampCalibration(value?: number): number {
  if (value === undefined || !Number.isFinite(value))
    return MIN_TOKEN_CALIBRATION;
  return Math.min(
    MAX_TOKEN_CALIBRATION,
    Math.max(MIN_TOKEN_CALIBRATION, value),
  );
}

/** `scale` is the self-calibration ratio: it adjusts budget maths only, never
 *  the reported `breakdown`/`estimated`, which stay on the unscaled basis. */
export function estimateTokens(chars: number, scale = 1): number {
  return Math.ceil((chars / 4) * scale);
}

/**
 * Walks messages from newest backwards, keeping whole messages while they fit
 * `budgetTokens`. Always keeps at least `minMessages` so the model retains
 * immediate conversational context even under a tight window.
 */
export function selectMessagesForBudget(
  messages: ReadonlyArray<{ role: PromptMessage["role"]; content: string }>,
  budgetTokens: number,
  scale = 1,
  minMessages = MIN_HISTORY_MESSAGES,
): {
  history: PromptMessage[];
  droppedChars: number;
  droppedMessages: number;
  droppedTokens: number;
} {
  const kept: PromptMessage[] = [];
  let used = 0;
  let droppedChars = 0;
  let droppedMessages = 0;
  let droppedTokens = 0;

  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    const cost =
      estimateTokens(message.content.length, scale) +
      PROMPT_MESSAGE_OVERHEAD_TOKENS;
    if (kept.length >= minMessages && used + cost > budgetTokens) {
      droppedMessages = i + 1;
      for (let j = 0; j <= i; j += 1) {
        const droppedLen = messages[j].content.length;
        droppedChars += droppedLen;
        droppedTokens +=
          estimateTokens(droppedLen, scale) + PROMPT_MESSAGE_OVERHEAD_TOKENS;
      }
      break;
    }
    kept.push({ role: message.role, content: message.content });
    used += cost;
  }

  return { history: kept.reverse(), droppedChars, droppedMessages, droppedTokens };
}

/**
 * Walks visible history from the newest message backwards, keeping whole
 * messages while they fit `budgetTokens`. The newest exchange is always kept
 * (MIN_HISTORY_MESSAGES) even if it alone exceeds the budget — dropping it
 * would leave the model with no immediate context at all.
 */
export function selectHistory(
  state: Playthrough,
  budgetTokens: number,
  scale = 1,
): {
  history: PromptMessage[];
  droppedChars: number;
  droppedMessages: number;
  droppedTokens: number;
} {
  const visible = state.messages.filter((m) => !m.hidden);
  return selectMessagesForBudget(visible, budgetTokens, scale, MIN_HISTORY_MESSAGES);
}

/** STORY SO FAR block: the latest meta-summary plus all uncompacted chapters. */
function buildStorySoFarSection(state: Playthrough): string {
  let storySoFarSection = "";
  const chapters = state.chapters ?? [];
  const metas = state.storyMetaSummaries ?? [];
  if (chapters.length > 0 || metas.length > 0) {
    const parts: string[] = [];
    if (metas.length) {
      const latest = metas[metas.length - 1];
      parts.push(`EARLIER STORY:\n${latest.summary}`);
    }
    const foldedIds = new Set(metas.flatMap((m) => m.chapterIds));
    // Include ALL uncompacted chapters oldest-first so overflow chapters whose
    // compaction failed (`BUG-019`) remain in `RECENT CHAPTERS` until folded.
    const uncompacted = chapters
      .filter((ch) => !foldedIds.has(ch.id))
      .sort(compareChaptersChronologically);
    if (uncompacted.length) {
      parts.push(
        "RECENT CHAPTERS:\n" +
          uncompacted
            .map((ch) => `Chapter: ${ch.name} — ${ch.fullSummary}`)
            .join("\n\n"),
      );
    }
    storySoFarSection = "STORY SO FAR:\n" + parts.join("\n\n");
  }
  return storySoFarSection;
}

export type AssembledTurnPrompt = {
  messages: PromptMessage[];
  promptUsage: PromptUsage;
  /** Budget & calibration metadata carried beside (never inside) `promptUsage`. */
  budgetMeta: PromptBudgetMeta;
  /** Chars of visible history excluded by the budget. */
  droppedHistoryChars: number;
  /** Count of visible history messages excluded by the budget. */
  droppedHistoryMessages: number;
  /** Non-blocking assembly warnings (e.g. skipped assistant_prefill under JSON
   *  mode, unrecognized `{{...}}` macros, regex budget exceeded). */
  warnings?: string[];
  /** Exact next `lorebookTimingStates` derived from the single-pass scan (present when lorebooks are attached). */
  nextLorebookTimingStates?: Record<string, EntryTimingState>;
};

export type AssembleTurnPromptOptions = {
  /** Injectable lorebook lookup for headless tests (defaults to disk `getLorebook`). */
  getLorebook?: (id: string) => LorebookFile | null;
  /** Injectable scenario lookup for headless tests / custom dirs (defaults to disk `getScenario`). */
  getScenario?: (id: string) => ScenarioCard | null;
  /** Active text provider's `jsonMode` — gates `assistant_prefill` emission. */
  jsonMode?: TextJsonMode;
  /** Global Regex Scripts (stored in AppSettings, separate from Preset-scoped scripts). */
  globalRegexScripts?: RegexScript[];
  /** Active embeddings model ID (when embeddings override is enabled) for
   *  guarding cross-model cosine comparisons in `retrieveMemoriesVector`. */
  activeEmbeddingModel?: string | null;
  /** Injectable PRNG for deterministic lorebook probability / groupWeight selection (e.g. read-only meter probes). */
  lorebookRng?: () => number;
  /** Optional transient one-shot `[OOC]` director note injected for this turn's prompt only (never persisted). */
  oocDirective?: string;
};

type LorebookSegments = {
  before: string;
  after: string;
  depth: string;
};

type CollectedLorebookSegments = LorebookSegments & {
  depthEntries: DepthInjection[];
  activatedEntries: ActivatedLorebookEntryInfo[];
  nextTimingStates?: Record<string, EntryTimingState>;
};

const isLorebookDepthPosition = (pos: number) => pos === 2 || pos === 4;
const isLorebookBeforePosition = (pos: number) => pos === 0 || pos === 3;
const isLorebookAfterPosition = (pos: number) =>
  !isLorebookDepthPosition(pos) && !isLorebookBeforePosition(pos);

/**
 * Split scanned entries into prompt positions and join them, resolving `{{user}}`
 * per entry and deliberately leaving `{{char}}` literal.
 *
 * Position mapping supports BOTH BobbinLoom local lorebooks (`0` = before, `1` = after,
 * `2` = at depth) AND SillyTavern World Info (`0/3` before, `1/5/6/7` after, `4` = `@Depth`).
 */
export function renderLorebookSegments(
  activated: Array<{
    entry: Pick<LorebookEntry, "content" | "position" | "depth" | "order">;
  }>,
  playerName: string,
): LorebookSegments {
  const expand = (a: (typeof activated)[number]) =>
    expandUserMacro(a.entry.content, playerName);

  const depthActivated = activated
    .filter((a) => isLorebookDepthPosition(a.entry.position))
    .sort(
      (a, b) => a.entry.depth - b.entry.depth || a.entry.order - b.entry.order,
    );

  return {
    before: activated
      .filter((a) => isLorebookBeforePosition(a.entry.position))
      .map(expand)
      .join("\n\n"),
    after: activated
      .filter((a) => isLorebookAfterPosition(a.entry.position))
      .map(expand)
      .join("\n\n"),
    depth: depthActivated.map(expand).join("\n\n"),
  };
}

function collectLorebookSegments(
  state: Playthrough,
  scanHistory: readonly PromptMessage[],
  effectiveInputRaw: string,
  lookupLorebook: (id: string) => LorebookFile | null = getLorebook,
  lorebookRng?: () => number,
): CollectedLorebookSegments {
  if (state.lorebookIds && state.lorebookIds.length > 0) {
    const books: LorebookInput[] = [];
    for (const lbId of state.lorebookIds) {
      const lb = lookupLorebook(lbId);
      if (!lb) continue;
      books.push({ id: lbId, lorebook: lb });
    }

    const collected = collectLorebookEntries(books);
    if (collected.length === 0) {
      return {
        before: "",
        after: "",
        depth: "",
        depthEntries: [],
        activatedEntries: [],
        nextTimingStates: {},
      };
    }

    const scanMessages: Array<{ role: string; content: string }> =
      scanHistory.map((m) => ({ role: m.role, content: m.content }));
    if (effectiveInputRaw.trim().length > 0) {
      scanMessages.push({ role: "user", content: effectiveInputRaw });
    }

    const scanned = scanLorebooks({
      messages: scanMessages,
      collectedEntries: collected,
      timingStates: state.lorebookTimingStates,
      ...(lorebookRng ? { rng: lorebookRng } : {}),
    });

    const nextTimingStates = updateLorebookTimingRecord(
      collected,
      scanned,
      state.lorebookTimingStates,
      scanMessages.length,
    );
    const activatedEntries = scanned.map(toActivatedLorebookEntryInfo);

    const userName = state.playerCharacter.name;
    const beforeParts: string[] = [];
    const afterParts: string[] = [];
    const depthEntries: DepthInjection[] = [];
    for (const a of scanned) {
      const expanded = expandUserMacro(a.entry.content, userName);
      if (isLorebookBeforePosition(a.entry.position)) {
        beforeParts.push(expanded);
      } else if (isLorebookAfterPosition(a.entry.position)) {
        afterParts.push(expanded);
      } else if (isLorebookDepthPosition(a.entry.position)) {
        depthEntries.push({
          role: "system",
          content: expanded,
          depth: Math.max(0, a.entry.depth ?? 4),
          order: a.entry.order ?? 100,
        });
      }
    }
    depthEntries.sort((a, b) => a.depth - b.depth || a.order - b.order);
    return {
      before: beforeParts.join("\n\n"),
      after: afterParts.join("\n\n"),
      depth: depthEntries.map((d) => d.content).join("\n\n"),
      depthEntries,
      activatedEntries,
      nextTimingStates,
    };
  }
  return {
    before: "",
    after: "",
    depth: "",
    depthEntries: [],
    activatedEntries: [],
  };
}

export function assembleTurnPrompt(
  input: ParsedUserInput,
  state: Playthrough,
  choicesEnabled: boolean,
  queryEmbedding: number[] = [],
  budget: PromptBudget = { contextWindow: 65536, reserveOutputTokens: 1200 },
  promptConfig: PromptConfig,
  options?: AssembleTurnPromptOptions,
): AssembledTurnPrompt {
  const timeline = normalizeTimelineModules(promptConfig.modules.turn);
  const format = promptConfig.characterFormat;
  const warnings: string[] = [];

  const activeSet = new Set(state.activeCharacters ?? []);
  const activeCastNames = state.characters
    .filter((c) => activeSet.has(c.id))
    .map((c) => c.name);
  const compiledCharName =
    activeCastNames.length === 1
      ? activeCastNames[0]
      : activeCastNames.length > 1
        ? activeCastNames.join(", ")
        : "the characters";
  const compiledGroupNames = activeCastNames.join(", ");

  // ── Prompt-Only Regex Scripts (Global then Preset) ──
  // Run strictly on visible transcript + `input.raw` AFTER `parseUserInput` and
  // BEFORE `selectMessagesForBudget` so Context-Saver scripts free real token budget,
  // and NEVER on Engine Markers (`World & Runtime State`, `Output Format`).
  const promptRegexScripts = [
    ...(options?.globalRegexScripts ?? []),
    ...(promptConfig.regexScripts ?? []),
  ].filter((s) => !s.disabled && s.promptOnly && s.findRegex.trim().length > 0);
  const regexMacroCtx = {
    userName: state.playerCharacter.name,
    charName: compiledCharName,
  };

  const visibleRaw = state.messages.filter((m) => !m.hidden);
  const transformedVisible: PromptMessage[] =
    promptRegexScripts.length === 0
      ? visibleRaw.map((m) => ({ role: m.role, content: m.content }))
      : visibleRaw.map((m, idx) => {
          // Current `input.raw` is depth 0, so the newest existing message is depth 1.
          const depth = visibleRaw.length - idx;
          const placement =
            m.role === "user"
              ? REGEX_PLACEMENT.USER_INPUT
              : REGEX_PLACEMENT.AI_OUTPUT;
          const res = applyRegexScripts(m.content, promptRegexScripts, {
            placement,
            mode: "prompt",
            depth,
            macroContext: regexMacroCtx,
          });
          if (res.warnings.length > 0) warnings.push(...res.warnings);
          return { role: m.role, content: res.text };
        });

  let effectiveInputRaw = input.raw;
  if (promptRegexScripts.length > 0 && input.raw) {
    const inputRegexRes = applyRegexScripts(input.raw, promptRegexScripts, {
      placement: REGEX_PLACEMENT.USER_INPUT,
      mode: "prompt",
      depth: 0,
      macroContext: regexMacroCtx,
    });
    if (inputRegexRes.warnings.length > 0) {
      warnings.push(...inputRegexRes.warnings);
    }
    effectiveInputRaw = inputRegexRes.text;
  }

  // ── Single-Pass Lorebook Scan (post-Prompt-Only regex, including current input) ──
  const {
    before: lorebookBefore,
    after: lorebookAfter,
    depth: lorebookDepth,
    depthEntries: lorebookDepthEntries,
    activatedEntries: activatedLorebookEntries,
    nextTimingStates: nextLorebookTimingStates,
  } = collectLorebookSegments(
    state,
    transformedVisible,
    effectiveInputRaw,
    options?.getLorebook,
    options?.lorebookRng,
  );

  // ── Compile ST-compatible static surfaces & run sequential macro bus ──
  const compiledCharDescription = compileCharacterDescriptions(state);
  const compiledCharPersonality = compileCharacterPersonalities(state);
  const compiledMesExamples = compileDialogueExamples(state);
  const compiledPersonaDescription = compilePlayerPersona(state);
  const lookupScenario = options?.getScenario ?? getScenario;
  const scenarioCard = state.scenarioId?.trim()
    ? lookupScenario(state.scenarioId.trim())
    : null;
  const compiledScenario = composeScenarioContext(
    state,
    scenarioCard,
    activeCastNames,
  );

  const lastVisibleMsg = transformedVisible[transformedVisible.length - 1];
  let lastCharMsg: PromptMessage | undefined;
  let lastVisibleUserContent = "";
  for (let i = transformedVisible.length - 1; i >= 0; i -= 1) {
    const msg = transformedVisible[i];
    if (!lastCharMsg && msg.role === "assistant") lastCharMsg = msg;
    if (!lastVisibleUserContent && msg.role === "user") {
      lastVisibleUserContent = msg.content;
    }
    if (lastCharMsg && lastVisibleUserContent) break;
  }
  const lastUserMsg = effectiveInputRaw || lastVisibleUserContent;

  const macroCtx: PromptMacroContext = {
    userName: state.playerCharacter.name,
    charName: compiledCharName,
    groupNames: compiledGroupNames,
    playthroughTags: state.tags,
    charDescription: compiledCharDescription,
    charPersonality: compiledCharPersonality,
    personaDescription: compiledPersonaDescription,
    scenario: compiledScenario,
    worldInfoBefore: lorebookBefore,
    worldInfoAfter: lorebookAfter,
    mesExamples: compiledMesExamples,
    maxContext: budget.contextWindow,
    maxResponse: budget.reserveOutputTokens,
    lastMessage: effectiveInputRaw || lastVisibleMsg?.content || "",
    lastCharMessage: lastCharMsg?.content ?? "",
    lastUserMessage: lastUserMsg,
    lastMessageId: transformedVisible.length,
    firstIncludedMessageId: 0,
  };

  // Evaluate macros sequentially across ALL enabled entries in `prompt_order`
  // BEFORE splitting relative vs. in-chat depth entries (matching ST `getPromptCollection`).
  const macroResult = evaluatePromptMacros(timeline, macroCtx);
  const allUnknownMacros = new Set<string>(macroResult.unknownMacros);

  // Expand optional per-playthrough Author's Note macros at render time so
  // `{{user}}`, `{{char}}`, `{{scenario}}`, etc. resolve cleanly and participate
  // in `emittedSurfaces` deduplication before `World & Runtime State` compiles.
  let resolvedAuthorNote = "";
  if (state.authorNote?.enabled && state.authorNote.content.trim()) {
    resolvedAuthorNote = expandPromptMacrosInText(
      state.authorNote.content,
      macroCtx,
      macroResult.variables,
      macroResult.emittedSurfaces,
      allUnknownMacros,
    ).trim();
  }

  if (allUnknownMacros.size > 0) {
    warnings.push(
      `Unrecognized macros left literal in prompt: ${[...allUnknownMacros].join(", ")}`,
    );
  }

  // ── Defer `World & Runtime State` until AFTER macro/marker pass for order-independent dedup ──
  const omitCastSheets = macroResult.emittedSurfaces.has("charDescription");
  const omitPlayerProfile =
    macroResult.emittedSurfaces.has("personaDescription");
  const omitScenarioInRuntime = macroResult.emittedSurfaces.has("scenario");
  const omitPersonalityInRuntime =
    macroResult.emittedSurfaces.has("charPersonality");
  const omitMesExamplesInRuntime =
    macroResult.emittedSurfaces.has("mesExamples");
  const scenarioRuntimeBlock =
    compiledScenario && !omitScenarioInRuntime
      ? `SCENARIO\n${compiledScenario}`
      : "";
  const personalityRuntimeBlock =
    compiledCharPersonality && !omitPersonalityInRuntime
      ? `CHARACTER PERSONALITY\n${compiledCharPersonality}`
      : "";
  const mesExamplesRuntimeBlock =
    compiledMesExamples && !omitMesExamplesInRuntime
      ? `DIALOGUE EXAMPLES\n${compiledMesExamples}`
      : "";

  const memoryQueryText = buildMemoryQueryText(
    effectiveInputRaw,
    transformedVisible,
  );
  const memories = retrieveMemoriesVector(
    state,
    queryEmbedding,
    memoryQueryText,
    options?.activeEmbeddingModel,
  );
  const storySoFarSection = buildStorySoFarSection(state);
  const stateSummary = summarizePlaythrough(state, {
    omitCastSheets,
    omitPlayerProfile,
  });
  const outputContract = buildOutputContract(choicesEnabled, format);
  const actionLine = `Action: ${input.actionText || "none"}`;
  const spokenLine = `Spoken: ${input.spokenText.length ? input.spokenText.join(" | ") : "none"}`;

  const worldRuntimeBlock = [
    memories,
    storySoFarSection,
    scenarioRuntimeBlock,
    personalityRuntimeBlock,
    mesExamplesRuntimeBlock,
    "CURRENT STATE",
    stateSummary,
    "PARSED INPUT",
    actionLine,
    spokenLine,
  ]
    .filter(Boolean)
    .join("\n\n");

  const resolveMarkerContent = (id: string): string => {
    switch (id) {
      case ENGINE_MARKER_IDS.WORLD_INFO_BEFORE:
        return lorebookBefore;
      case ENGINE_MARKER_IDS.WORLD_INFO_AFTER:
        return lorebookAfter;
      case ENGINE_MARKER_IDS.CHAR_DESCRIPTION:
        return compiledCharDescription;
      case ENGINE_MARKER_IDS.CHAR_PERSONALITY:
        return compiledCharPersonality;
      case ENGINE_MARKER_IDS.PERSONA_DESCRIPTION:
        return compiledPersonaDescription;
      case ENGINE_MARKER_IDS.SCENARIO:
        return compiledScenario;
      case ENGINE_MARKER_IDS.DIALOGUE_EXAMPLES:
        return compiledMesExamples;
      case ENGINE_MARKER_IDS.WORLD_RUNTIME_STATE:
        return worldRuntimeBlock;
      case ENGINE_MARKER_IDS.OUTPUT_FORMAT:
        return outputContract;
      default:
        return "";
    }
  };

  // ── Split enabled timeline entries into relative slots around `chatHistory` + in-chat depth ──
  const preHistoryMessages: PromptMessage[] = [];
  const postHistoryMessages: PromptMessage[] = [];
  const inChatInjections: DepthInjection[] = [...lorebookDepthEntries];
  let seenChatHistory = false;
  let authoredModulesChars = 0;
  let emittedMarkerStateChars = 0;

  for (const entry of timeline) {
    if (!entry.enabled) continue;
    const marker = isEngineMarker(entry);

    if (entry.id === ENGINE_MARKER_IDS.CHAT_HISTORY) {
      seenChatHistory = true;
      continue;
    }

    const role: PromptRole = entry.role ?? "system";
    const content = marker
      ? resolveMarkerContent(entry.id)
      : (macroResult.resolvedContentById.get(entry.id) ?? "");

    if (!content.trim()) continue;

    if (!marker) {
      authoredModulesChars += content.length;
    } else if (
      entry.id === ENGINE_MARKER_IDS.CHAR_DESCRIPTION ||
      entry.id === ENGINE_MARKER_IDS.CHAR_PERSONALITY ||
      entry.id === ENGINE_MARKER_IDS.DIALOGUE_EXAMPLES ||
      entry.id === ENGINE_MARKER_IDS.PERSONA_DESCRIPTION ||
      entry.id === ENGINE_MARKER_IDS.SCENARIO
    ) {
      emittedMarkerStateChars += content.length;
    } else if (entry.id === ENGINE_MARKER_IDS.WORLD_RUNTIME_STATE) {
      emittedMarkerStateChars +=
        scenarioRuntimeBlock.length +
        personalityRuntimeBlock.length +
        mesExamplesRuntimeBlock.length;
    }

    if (!marker && entry.injectionPosition === 1) {
      inChatInjections.push({
        role,
        content,
        depth: Math.max(0, entry.injectionDepth ?? 4),
        order: entry.injectionOrder ?? 100,
      });
    } else if (!seenChatHistory) {
      preHistoryMessages.push({ role, content });
    } else {
      postHistoryMessages.push({ role, content });
    }
  }

  // Optional per-playthrough Author's Note spliced at depth (before `fixedCost`
  // so budget reservation and `breakdown.modules` stay exact).
  if (resolvedAuthorNote && state.authorNote) {
    authoredModulesChars += resolvedAuthorNote.length;
    inChatInjections.push({
      role: state.authorNote.role ?? "system",
      content: resolvedAuthorNote,
      depth: Math.max(0, state.authorNote.depth),
      order: 1000,
    });
  }

  // Optional one-shot [OOC] director note: injected right before the user's
  // current turn input (depth: 1, order: 2000) for THIS turn's prompt only.
  const trimmedOocDirective = options?.oocDirective?.trim();
  if (trimmedOocDirective) {
    const expandedOoc = expandUserMacro(
      trimmedOocDirective,
      state.playerCharacter.name,
    );
    const oocContent =
      "[OOC DIRECTOR NOTE — THIS TURN ONLY]\n" +
      "Follow this out-of-character direction for this turn only. " +
      "Incorporate it naturally into the narrative without referencing OOC, director notes, or breaking immersion:\n" +
      expandedOoc;
    authoredModulesChars += oocContent.length;
    inChatInjections.push({
      role: "system",
      content: oocContent,
      depth: 1,
      order: 2000,
    });
  }

  // Optional assistant_prefill (skipped with warning when jsonMode !== "off")
  const prefillResult = resolveAssistantPrefill(
    promptConfig.assistantPrefill,
    options?.jsonMode,
  );
  if (prefillResult.warning) warnings.push(prefillResult.warning);
  if (prefillResult.prefill) {
    authoredModulesChars += prefillResult.prefill.length;
  }

  // ── Token Budget Maths (self-calibrated) ──
  const usable = Math.max(
    0,
    budget.contextWindow - budget.reserveOutputTokens - CONTEXT_SAFETY_RESERVE,
  );
  const tokenScale = clampCalibration(budget.calibration);

  const nonHistoryCost = (msgs: readonly { content: string }[]) =>
    msgs.reduce(
      (sum, m) =>
        sum +
        estimateTokens(m.content.length, tokenScale) +
        PROMPT_MESSAGE_OVERHEAD_TOKENS,
      0,
    );

  const fixedCost =
    nonHistoryCost(preHistoryMessages) +
    nonHistoryCost(postHistoryMessages) +
    nonHistoryCost(inChatInjections) +
    estimateTokens(effectiveInputRaw.length, tokenScale) +
    PROMPT_MESSAGE_OVERHEAD_TOKENS +
    (prefillResult.prefill
      ? estimateTokens(prefillResult.prefill.length, tokenScale) +
        PROMPT_MESSAGE_OVERHEAD_TOKENS
      : 0);

  const { history, droppedChars, droppedMessages, droppedTokens } =
    selectMessagesForBudget(
      transformedVisible,
      Math.max(0, usable - fixedCost),
      tokenScale,
      MIN_HISTORY_MESSAGES,
    );

  // Place `input.raw` inside `Chat History` as the newest message so `depth: 0`
  // lands AFTER `input.raw` and `depth: 1` lands immediately BEFORE `input.raw`.
  const chatStream: PromptMessage[] = [
    ...history,
    { role: "user", content: effectiveInputRaw },
  ];
  const splicedChat = spliceDepthInjections(chatStream, inChatInjections);

  let rawMessages: PromptMessage[] = [
    ...preHistoryMessages,
    ...splicedChat,
    ...postHistoryMessages,
    ...(prefillResult.prefill
      ? [{ role: "assistant" as const, content: prefillResult.prefill }]
      : []),
  ];

  // Squash consecutive `system` messages by default on BobbinLoom presets (or when
  // an imported ST preset sets `squashSystemMessages: true`).
  const shouldSquashSystem = promptConfig.squashSystemMessages !== false;
  if (shouldSquashSystem) {
    rawMessages = squashConsecutiveSystemMessages(rawMessages);
  }

  // Preserve the exact 9-key `PromptUsageBreakdown` (unscaled for `tokenCalibration`).
  const est = estimateTokens;
  const breakdown: PromptUsageBreakdown = {
    modules: est(authoredModulesChars),
    outputFormat: est(outputContract.length),
    lorebook: est(
      [lorebookBefore, lorebookAfter].filter(Boolean).join("\n\n").length,
    ),
    storySoFar: est(storySoFarSection.length),
    stateSummary: est(stateSummary.length + emittedMarkerStateChars),
    chatHistory: est(history.reduce((n, m) => n + m.content.length, 0)),
    memoryEvents: est(memories.length),
    lorebookDepth: est(lorebookDepth.length),
    userInput: est(
      effectiveInputRaw.length + actionLine.length + spokenLine.length,
    ),
  };
  const estimated = (Object.values(breakdown) as number[]).reduce(
    (sum, n) => sum + n,
    0,
  );

  return {
    messages: rawMessages,
    promptUsage: {
      estimated,
      breakdown,
      ...(droppedChars > 0 ? { droppedHistoryChars: droppedChars } : {}),
      ...(droppedMessages > 0
        ? { droppedHistoryMessages: droppedMessages }
        : {}),
      ...(activatedLorebookEntries.length > 0
        ? { activatedLorebookEntries }
        : {}),
    },
    budgetMeta: {
      reserveOutputTokens: Math.max(0, budget.reserveOutputTokens),
      calibration: tokenScale,
      droppedHistoryTokens: droppedTokens,
    },
    droppedHistoryChars: droppedChars,
    droppedHistoryMessages: droppedMessages,
    ...(warnings.length > 0 ? { warnings } : {}),
    ...(nextLorebookTimingStates !== undefined
      ? { nextLorebookTimingStates }
      : {}),
  };
}
