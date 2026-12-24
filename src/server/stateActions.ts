import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  applyStatePatch,
  commitHeadSwipeState,
  compareChaptersChronologically,
  getAllMemoryEvents,
  pendingCompactionChapters,
  pruneLorebookTimingStates,
} from "../engine/engine";
import {
  seedMemorySummary,
  summaryFromContent,
} from "../engine/characterSections";
import {
  ensureAllSections,
  normalizedContentSectionNames,
  resolveCharacterFormat,
} from "../engine/characterFormat";
import { expandUserMacro } from "../engine/macros";
import type {
  AuthorNote,
  Chapter,
  ChapterMetaSummary,
  CharacterContextScope,
  CharacterInstance,
  CharacterTemplate,
  ClothingItem,
  LorebookFile,
  Playthrough,
  PromptConfig,
  RegexScript,
  ScenarioCard,
} from "../schemas";
import {
  imageFilePath,
  IMAGES_DIR,
  sweepOrphansInDataDir,
} from "./imageStore";
import {
  getCharacterTemplate,
  getLorebook,
  getPlaythroughRecord,
  listCharacterTemplates,
  mutatePlaythroughAsync,
  resolvePlaythroughScenarioText,
  saveCharacterAvatar,
  saveCharacterTemplateRecord,
  updatePlaythroughRecord,
} from "./store";
import { buildLorebookContext, lorebookBudgetChars } from "./lorebookContext";
import { commitPlaythroughTwoPhase, executeTurn } from "./turnActions";
import {
  buildChapterOpeningInstruction,
  chapterOpeningModeNeedsMessage,
  MIN_CHAPTER_MESSAGES,
} from "../engine/chapterLifecycle";
import type { ChapterOpeningMode, TextJsonMode } from "../schemas";
import type { EmbeddingProvider, TurnProvider } from "./provider";
import {
  COMPACT_TRIGGER_COUNT,
  IMPORTANCE_FLOOR,
  VERBATIM_CHAPTER_LIMIT,
} from "./provider";

type ActionFailure = {
  ok: false;
  status: number;
  error: string;
};

export type StateActionOutcome =
  | {
      ok: true;
      state: Playthrough;
      applied: string[];
      rejected: string[];
      warnings: string[];
    }
  | ActionFailure;
export type SaveToLibraryOutcome =
  | { ok: true; template: CharacterTemplate; created: boolean }
  | ActionFailure;

function load(
  dataDir: string,
  playthroughId: string,
): Playthrough | ActionFailure {
  const playthrough = getPlaythroughRecord(dataDir, playthroughId);
  if (!playthrough) {
    return { ok: false, status: 404, error: "Playthrough not found" };
  }
  return playthrough;
}

function isFailure(value: Playthrough | ActionFailure): value is ActionFailure {
  return "ok" in value && !value.ok;
}

export function worldStateAction(
  dataDir: string,
  playthroughId: string,
  worldStateId: string | undefined,
  action: "add" | "delete" | "edit",
  name?: string,
  description?: string,
): StateActionOutcome {
  const loaded = load(dataDir, playthroughId);
  if (isFailure(loaded)) return loaded;

  if (action === "add") {
    const trimmedName = (name ?? "").trim();
    if (!trimmedName) {
      return {
        ok: false,
        status: 400,
        error: "World State name is required",
      };
    }
    const created = {
      id: `ws_${randomUUID()}`,
      name: trimmedName,
      description: (description ?? "").trim(),
    };
    loaded.worldState.push(created);
    commitHeadSwipeState(loaded);
    loaded.updatedAt = new Date().toISOString();
    updatePlaythroughRecord(dataDir, loaded);
    return {
      ok: true,
      state: loaded,
      applied: [`world state add: ${created.name}`],
      rejected: [],
      warnings: [],
    };
  }

  const entry = loaded.worldState.find((ws) => ws.id === worldStateId);
  if (!entry) return { ok: false, status: 404, error: "World State not found" };

  if (action === "delete") {
    loaded.worldState = loaded.worldState.filter(
      (ws) => ws.id !== worldStateId,
    );
  } else if (action === "edit") {
    if (name !== undefined) entry.name = name;
    if (description !== undefined) entry.description = description;
  }

  commitHeadSwipeState(loaded);
  loaded.updatedAt = new Date().toISOString();
  updatePlaythroughRecord(dataDir, loaded);
  return {
    ok: true,
    state: loaded,
    applied: [`world state ${action}: ${entry.name}`],
    rejected: [],
    warnings: [],
  };
}

export type CharacterContextOptions = {
  scope?: CharacterContextScope;
  recentCount?: number;
  maxTokens?: number;
  getLorebook?: (id: string) => LorebookFile | null;
  getScenario?: (id: string) => ScenarioCard | null;
  scenariosDir?: string;
};

export function buildFleshOutStoryContext(
  loaded: Playthrough,
  character:
    | CharacterInstance
    | { name: string; description?: string; storyRole?: string; id?: string },
  maxTokens = 4000,
  options?: CharacterContextOptions,
): string {
  const parts: string[] = [];
  const scenarioText = resolvePlaythroughScenarioText(
    loaded,
    options?.getScenario ?? options?.scenariosDir,
  );
  if (scenarioText) parts.push(`Setting: ${scenarioText}`);

  // Active World State
  if (loaded.worldState && loaded.worldState.length > 0) {
    const wsLines = loaded.worldState.map(
      (ws) => `- ${ws.name}: ${ws.description}`,
    );
    parts.push(`Active World State / Environment:\n${wsLines.join("\n")}`);
  }

  // Player Character
  const playerName = loaded.playerCharacter.name;
  const pc = loaded.playerCharacter;
  parts.push(
    `Player Character: ${pc.name} (${expandUserMacro(pc.bodyType, playerName)}) — ` +
      expandUserMacro(pc.description, playerName),
  );

  // Other Cast Members
  const otherChars = loaded.characters.filter(
    (c) =>
      c.id !== character.id &&
      c.name.toLowerCase() !== character.name.toLowerCase(),
  );
  if (otherChars.length > 0) {
    const cast = otherChars.map((c) => {
      if (c.templateId) {
        const tpl = loaded.characterTemplates.find(
          (t) => t.id === c.templateId,
        );
        const species =
          tpl?.content.match(/\[Species\]:\s*(.+)/)?.[1] ?? "unknown";
        const memory = expandUserMacro(
          c.memorySummary || "no details yet",
          playerName,
        );
        return `- ${c.name} (${species}) [Role: ${c.storyRole}]: ${memory}`;
      } else {
        return `- ${c.name} [Role: ${c.storyRole}]: ${c.description || "no details"}`;
      }
    });
    parts.push(`Other Cast Members:\n${cast.join("\n")}`);
  }

  // Story So Far / Earlier Chapters
  if (loaded.storyMetaSummaries && loaded.storyMetaSummaries.length > 0) {
    const latest =
      loaded.storyMetaSummaries[loaded.storyMetaSummaries.length - 1];
    parts.push(`Earlier Story Summary:\n${latest.summary}`);
  } else if (loaded.chapters && loaded.chapters.length > 0) {
    const recent = loaded.chapters
      .slice(-3)
      .map(
        (ch) =>
          `- ${ch.name}: ${ch.shortDescription || ch.fullSummary?.slice(0, 200) || ""}`,
      );
    parts.push(`Recent Story Chapters:\n${recent.join("\n")}`);
  }

  // Scene & Dialogue Scope Context
  const scope = options?.scope ?? "chapter";
  if (scope === "timeline") {
    const charNameLower = character.name.trim().toLowerCase();
    const events = getAllMemoryEvents(loaded)
      .filter(
        (e) =>
          e.importance >= 3 ||
          (charNameLower.length > 0 &&
            (e.tags?.some((t) => t.toLowerCase() === charNameLower) ||
              e.summary.toLowerCase().includes(charNameLower))),
      )
      .slice(-15);
    if (events.length > 0) {
      const eventLines = events.map((e) => `- [Turn ${e.turn}] ${e.summary}`);
      parts.push(`Story Timeline Highlights:\n${eventLines.join("\n")}`);
    }
  } else if (scope === "recent") {
    const count = options?.recentCount ?? 8;
    const recentMessages =
      count > 0
        ? (loaded.messages ?? []).filter((m) => !m.hidden).slice(-count)
        : [];
    if (recentMessages.length > 0) {
      const msgLines = recentMessages.map(
        (m) => `[${m.role === "user" ? playerName : "Story"}]: ${m.content}`,
      );
      parts.push(`Recent Scene Transcript:\n${msgLines.join("\n\n")}`);
    }
  } else {
    // scope === "chapter" (default)
    const chapterStartTurn = loaded.currentChapterStartedAtTurn ?? 1;
    let chapterMessages = (loaded.messages ?? []).filter(
      (m) =>
        !m.hidden && (typeof m.turn !== "number" || m.turn >= chapterStartTurn),
    );
    if (chapterMessages.length === 0) {
      chapterMessages = (loaded.messages ?? [])
        .filter((m) => !m.hidden)
        .slice(-8);
    }
    // Cap total transcript characters to prevent excessive context
    const MAX_TRANSCRIPT_CHARS = 12000;
    let totalChars = 0;
    const selectedMessages: typeof chapterMessages = [];
    for (let i = chapterMessages.length - 1; i >= 0; i--) {
      const len = chapterMessages[i].content.length;
      if (
        selectedMessages.length > 0 &&
        totalChars + len > MAX_TRANSCRIPT_CHARS
      )
        break;
      selectedMessages.unshift(chapterMessages[i]);
      totalChars += len;
    }
    if (selectedMessages.length > 0) {
      const msgLines = selectedMessages.map(
        (m) => `[${m.role === "user" ? playerName : "Story"}]: ${m.content}`,
      );
      parts.push(
        `Current Chapter Dialogue & Scene Transcript:\n${msgLines.join("\n\n")}`,
      );
    }
  }

  const haystack = [
    character.description ?? "",
    character.storyRole ?? "",
    scenarioText,
  ].join(" ");
  const lore = buildLorebookContext(
    loaded.lorebookIds,
    haystack,
    lorebookBudgetChars(maxTokens),
    options?.getLorebook,
  );
  if (lore) parts.push(expandUserMacro(lore, playerName));

  return parts.join("\n\n");
}

export async function fleshOutCharacterAction(
  dataDir: string,
  playthroughId: string,
  characterId: string,
  provider: TurnProvider,
  acceptedContent?: string,
  maxTokens = 4000,
  signal?: AbortSignal,
  promptConfig?: PromptConfig,
  contextOptions?: CharacterContextOptions,
): Promise<StateActionOutcome> {
  const loaded = load(dataDir, playthroughId);
  if (isFailure(loaded)) return loaded;

  const character = loaded.characters.find((c) => c.id === characterId);
  if (!character)
    return { ok: false, status: 404, error: "Character not found" };
  if (character.templateId) {
    return {
      ok: false,
      status: 400,
      error: "Character is already a detailed character",
    };
  }

  const storyContext = buildFleshOutStoryContext(
    loaded,
    character,
    maxTokens,
    contextOptions,
  );
  const format = resolveCharacterFormat(promptConfig?.characterFormat);

  // 1) Generate (only when no approved draft content was supplied)
  let content = acceptedContent;
  if (content === undefined) {
    try {
      content = await provider.generateCharacterSheet(
        {
          name: character.name,
          description: character.description ?? "",
          storyRole: character.storyRole,
        },
        storyContext,
        signal,
        format,
      );
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      return {
        ok: false,
        status: 502,
        error: `Failed to generate character sheet: ${message}`,
      };
    }
  }

  // Client cancelled — don't commit.
  if (signal?.aborted) {
    return { ok: false, status: 499, error: "Request aborted by the client" };
  }

  if (
    !content ||
    !content.trim() ||
    normalizedContentSectionNames(content).length === 0
  ) {
    return {
      ok: false,
      status: 502,
      error:
        "The AI provider returned an empty or invalid character sheet (no [Section] headers found). Try again or switch Character AI Provider.",
    };
  }

  // 2) Post-process: fill the target format's sections, seed memory
  content = ensureAllSections(content, format);
  const memorySummary = seedMemorySummary(character.name, content);

  // 3) Locked commit against fresh playthrough so concurrent edits/images aren't clobbered
  return mutatePlaythroughAsync(dataDir, playthroughId, (fresh) => {
    if (!fresh) {
      return {
        result: { ok: false as const, status: 404, error: "Playthrough not found" },
      };
    }
    const freshChar = fresh.characters.find((c) => c.id === characterId);
    if (!freshChar) {
      return {
        result: { ok: false as const, status: 404, error: "Character not found" },
      };
    }
    if (freshChar.templateId) {
      return {
        result: {
          ok: false as const,
          status: 400,
          error: "Character is already a detailed character",
        },
      };
    }

    const result = applyStatePatch(
      fresh,
      { characterFleshOut: { characterId, content, memorySummary } },
      promptConfig?.characterFormat,
    );
    // Sync only a snapshot recorded AT the current turn (never mutate an earlier
    // pre-turn snapshot, which must stay clean for retryAssistantTurn / revert).
    const snapshotsList = Object.values(result.state.snapshots ?? {});
    const headSnap = snapshotsList.find((s) => s.turn === result.state.turn);
    if (headSnap) {
      headSnap.characters = structuredClone(result.state.characters);
      headSnap.characterTemplates = structuredClone(
        result.state.characterTemplates,
      );
    }
    commitHeadSwipeState(result.state);
    result.state.updatedAt = new Date().toISOString();
    return {
      state: result.state,
      result: {
        ok: true as const,
        state: result.state,
        applied: result.applied,
        rejected: result.rejected,
        warnings: result.warnings,
      },
    };
  });
}

export type FleshOutDraftOutcome =
  | {
      ok: true;
      character: CharacterInstance;
      content: string;
      storyContext: string;
    }
  | { ok: false; status: number; error: string };

/** @deprecated Use FleshOutDraftOutcome */
export type PromoteDraftOutcome = FleshOutDraftOutcome;

export async function fleshOutCharacterDraftAction(
  dataDir: string,
  playthroughId: string,
  characterId: string,
  provider: TurnProvider,
  maxTokens = 4000,
  signal?: AbortSignal,
  promptConfig?: PromptConfig,
  contextOptions?: CharacterContextOptions,
): Promise<FleshOutDraftOutcome> {
  const loaded = load(dataDir, playthroughId);
  if (isFailure(loaded)) return loaded;
  const character = loaded.characters.find((c) => c.id === characterId);
  if (!character)
    return { ok: false, status: 404, error: "Character not found" };
  if (character.templateId) {
    return {
      ok: false,
      status: 400,
      error: "Character is already a detailed character",
    };
  }

  const storyContext = buildFleshOutStoryContext(
    loaded,
    character,
    maxTokens,
    contextOptions,
  );
  const format = resolveCharacterFormat(promptConfig?.characterFormat);
  let content: string;
  try {
    content = await provider.generateCharacterSheet(
      {
        name: character.name,
        description: character.description ?? "",
        storyRole: character.storyRole,
      },
      storyContext,
      signal,
      format,
    );
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return {
      ok: false,
      status: 502,
      error: `Failed to generate character sheet: ${message}`,
    };
  }
  if (signal?.aborted) {
    return { ok: false, status: 499, error: "Request aborted by the client" };
  }
  if (
    !content ||
    !content.trim() ||
    normalizedContentSectionNames(content).length === 0
  ) {
    return {
      ok: false,
      status: 502,
      error:
        "The AI provider returned an empty or invalid character sheet (no [Section] headers found). Try again or switch Character AI Provider.",
    };
  }
  content = ensureAllSections(content, format);
  return { ok: true, character, content, storyContext };
}

export function revertToSimpleCharacterAction(
  dataDir: string,
  playthroughId: string,
  characterId: string,
  imagesDir?: string,
): StateActionOutcome {
  const loaded = load(dataDir, playthroughId);
  if (isFailure(loaded)) return loaded;

  const character = loaded.characters.find((c) => c.id === characterId);
  if (!character) {
    return { ok: false, status: 404, error: "Character not found" };
  }
  if (!character.templateId) {
    return {
      ok: false,
      status: 400,
      error: "Character is already a simple character",
    };
  }
  if (
    character.fleshedOutAtTurn === undefined ||
    character.fleshedOutAtTurn !== loaded.turn
  ) {
    return {
      ok: false,
      status: 400,
      error:
        "Character can only be reverted to simple on the same turn it was fleshed out",
    };
  }

  const oldTemplateId = character.templateId;
  const hadAvatar =
    Boolean(character.avatarFile) || (character.avatars?.length ?? 0) > 0;

  if (character.preFleshOutState) {
    if (character.preFleshOutState.description !== undefined) {
      character.description = character.preFleshOutState.description;
    } else {
      delete character.description;
    }
    character.storyRole = character.preFleshOutState.storyRole;
    character.memorySummary = character.preFleshOutState.memorySummary;
    character.clothing = structuredClone(
      character.preFleshOutState.clothing ?? [],
    );
  } else {
    character.clothing = [];
  }

  delete character.templateId;
  delete character.fleshedOutAtTurn;
  delete character.preFleshOutState;
  delete character.avatarFile;
  delete character.avatars;

  const stillReferenced = loaded.characters.some(
    (c) => c.id !== character.id && c.templateId === oldTemplateId,
  );
  if (!stillReferenced) {
    loaded.characterTemplates = loaded.characterTemplates.filter(
      (t) => t.id !== oldTemplateId,
    );
  }

  const now = new Date().toISOString();
  character.updatedAt = now;
  commitHeadSwipeState(loaded);
  loaded.updatedAt = now;

  const snapshotsList = Object.values(loaded.snapshots ?? {});
  const headSnap = snapshotsList.find((s) => s.turn === loaded.turn);
  if (headSnap) {
    headSnap.characters = structuredClone(loaded.characters);
    headSnap.characterTemplates = structuredClone(loaded.characterTemplates);
  }

  updatePlaythroughRecord(dataDir, loaded);

  if (hadAvatar) {
    try {
      sweepOrphansInDataDir(dataDir, imagesDir ?? IMAGES_DIR);
    } catch {
      // Best-effort orphan sweep
    }
  }

  return {
    ok: true,
    state: loaded,
    applied: [`character reverted to simple: ${character.name}`],
    rejected: [],
    warnings: [],
  };
}

export type GenerateNewCharacterOutcome =
  | { ok: true; state: Playthrough; character: CharacterInstance }
  | { ok: false; status: number; error: string };

export async function generateNewCharacterAction(
  dataDir: string,
  playthroughId: string,
  provider: TurnProvider,
  input: {
    prompt?: string;
    tier: "simple" | "detailed";
    inScene?: boolean;
    contextOptions?: CharacterContextOptions;
  },
  signal?: AbortSignal,
  promptConfig?: PromptConfig,
): Promise<GenerateNewCharacterOutcome> {
  const loaded = load(dataDir, playthroughId);
  if (isFailure(loaded)) return loaded;

  const format = resolveCharacterFormat(promptConfig?.characterFormat);
  const storyContext = buildFleshOutStoryContext(
    loaded,
    { name: input.prompt ? input.prompt.slice(0, 50) : "New Character" },
    input.contextOptions?.maxTokens ?? 4000,
    input.contextOptions,
  );

  if (!provider.generateNewCharacter) {
    return {
      ok: false,
      status: 501,
      error: "Active provider does not support generating new characters",
    };
  }

  let generated;
  try {
    generated = await provider.generateNewCharacter(
      {
        prompt: input.prompt,
        tier: input.tier,
        storyContext,
        format,
      },
      signal,
    );
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return {
      ok: false,
      status: 502,
      error: `Failed to generate character: ${message}`,
    };
  }

  if (signal?.aborted) {
    return { ok: false, status: 499, error: "Request aborted by the client" };
  }

  const sanitizedClothing: ClothingItem[] = (generated.clothing ?? [])
    .map((c) => ({
      slot: typeof c.slot === "string" ? c.slot.trim() : "",
      name: typeof c.name === "string" ? c.name.trim() : "",
      ...(typeof c.state === "string" && c.state.trim()
        ? { state: c.state.trim() }
        : {}),
    }))
    .filter((c) => c.slot.length > 0 && c.name.length > 0);

  let sheetContent: string | undefined;
  if (input.tier === "detailed") {
    const rawSheet = (generated.sheetContent ?? "").trim();
    if (!rawSheet || normalizedContentSectionNames(rawSheet).length === 0) {
      return {
        ok: false,
        status: 502,
        error:
          "Failed to generate character: detailed sheet response was empty or contained no sections.",
      };
    }
    sheetContent = ensureAllSections(rawSheet, format);
  }

  return mutatePlaythroughAsync(dataDir, playthroughId, (fresh) => {
    if (!fresh) {
      return {
        result: { ok: false as const, status: 404, error: "Playthrough not found" },
      };
    }

    // Deduplicate name against fresh cast so concurrent additions never collide.
    const baseName = generated.name.trim();
    let finalName = baseName;
    const existingNames = new Set(
      fresh.characters.map((c) => c.name.toLowerCase()),
    );
    if (existingNames.has(finalName.toLowerCase())) {
      let suffix = 2;
      while (existingNames.has(`${baseName} (${suffix})`.toLowerCase())) {
        suffix += 1;
      }
      finalName = `${baseName} (${suffix})`;
    }

    const now = new Date().toISOString();
    const charId = `inst_${randomUUID()}`;
    let templateId: string | undefined;

    if (input.tier === "detailed" && sheetContent !== undefined) {
      templateId = `tmpl_${randomUUID()}`;
      const template: CharacterTemplate = {
        id: templateId,
        name: finalName,
        version: 1,
        content: sheetContent,
        summary: "",
        startingClothing: sanitizedClothing.map((c) => ({
          slot: c.slot,
          name: c.name,
          ...(c.state ? { state: c.state } : {}),
        })),
        createdAt: now,
        updatedAt: now,
      };
      fresh.characterTemplates.push(template);
    }

    const newChar: CharacterInstance = {
      id: charId,
      templateId,
      playthroughId,
      branchId: fresh.branchId,
      name: finalName,
      storyRole: generated.storyRole || "Stranger",
      description: generated.description,
      mood: generated.mood || "neutral",
      towardPlayer: generated.towardPlayer || "neutral",
      memorySummary: `${finalName} has just entered the story.`,
      conditions: [],
      flags: [],
      clothing: sanitizedClothing,
      createdAt: now,
      updatedAt: now,
    };

    fresh.characters.push(newChar);

    const shouldBeInScene = input.inScene !== false;
    if (shouldBeInScene && !fresh.activeCharacters.includes(charId)) {
      fresh.activeCharacters.push(charId);
    }

    commitHeadSwipeState(fresh);
    fresh.updatedAt = now;
    return {
      state: fresh,
      result: { ok: true as const, state: fresh, character: newChar },
    };
  });
}

/**
 * Save a playthrough character's local template into the global library.
 * Name and startingStats sync from the instance's CURRENT state.
 *
 * mode "update": upsert by local template id. First save roots a version
 *   family (lineageId = the template's own id); re-saves overwrite.
 * mode "newVersion": mint a new id in the same family with version = max + 1.
 *   Requires an existing library copy (409 otherwise).
 */
export function saveToLibraryAction(
  dataDir: string,
  playthroughId: string,
  characterId: string,
  mode: "update" | "newVersion" = "update",
  charactersDir?: string,
  options?: { overwritePortrait?: boolean; imagesDir?: string },
): SaveToLibraryOutcome {
  const loaded = load(dataDir, playthroughId);
  if (isFailure(loaded)) return loaded;

  const character = loaded.characters.find((c) => c.id === characterId);
  if (!character)
    return {
      ok: false,
      status: 404,
      error: "Character not found in playthrough",
    };

  const local = loaded.characterTemplates.find(
    (t) => t.id === character.templateId,
  );
  if (!local)
    return {
      ok: false,
      status: 404,
      error: "No template data for this character",
    };

  const syncPlaythroughPortraitToLibrary = (
    saved: CharacterTemplate,
  ): CharacterTemplate => {
    if (!character.avatarFile) return saved;
    const resolvedPath = imageFilePath(
      character.avatarFile,
      options?.imagesDir ?? IMAGES_DIR,
      dataDir,
      playthroughId,
    );
    if (!resolvedPath) return saved;
    try {
      const bytes = readFileSync(resolvedPath);
      const ext =
        character.avatarFile.split(".").pop()?.toLowerCase() || "webp";
      const withAvatar = saveCharacterAvatar(
        saved.id,
        "portrait",
        bytes,
        ext,
        charactersDir,
      );
      return withAvatar ?? saved;
    } catch {
      return saved;
    }
  };

  if (mode === "newVersion") {
    const existing = getCharacterTemplate(local.id, charactersDir);
    if (!existing) {
      return {
        ok: false,
        status: 409,
        error: "No library copy exists — save to the library first",
      };
    }
    const lineageId = existing.lineageId ?? existing.id;
    const family = listCharacterTemplates(charactersDir).filter(
      (t) => (t.lineageId ?? t.id) === lineageId,
    );
    const nextVersion = Math.max(...family.map((t) => t.version)) + 1;
    let template: CharacterTemplate = {
      ...structuredClone(local),
      id: `char_${randomUUID()}`,
      lineageId,
      version: nextVersion,
      name: character.name,
      summary: local.summary || summaryFromContent(local.content),
      startingClothing: (character.clothing ?? []).map((c) => ({
        slot: c.slot,
        name: c.name,
      })),
    };
    template = saveCharacterTemplateRecord(template, charactersDir);
    template = syncPlaythroughPortraitToLibrary(template);
    return { ok: true, template, created: true };
  }

  const existing = getCharacterTemplate(local.id, charactersDir);
  let template: CharacterTemplate = {
    ...structuredClone(local),
    ...(existing?.customPortrait
      ? { customPortrait: existing.customPortrait }
      : {}),
    ...(existing?.avatarUpdatedAt !== undefined
      ? { avatarUpdatedAt: existing.avatarUpdatedAt }
      : {}),
    lineageId: existing ? (existing.lineageId ?? existing.id) : local.id,
    name: character.name,
    summary: local.summary || summaryFromContent(local.content),
    startingClothing: (character.clothing ?? []).map((c) => ({
      slot: c.slot,
      name: c.name,
    })),
  };
  template = saveCharacterTemplateRecord(template, charactersDir);
  if (!existing || options?.overwritePortrait) {
    template = syncPlaythroughPortraitToLibrary(template);
  }
  return { ok: true, template, created: !existing };
}

export { MIN_CHAPTER_MESSAGES };

/** Visible current-chapter messages eligible to be archived on chapter close. */
export function collectCloseableChapterMessages(playthrough: Playthrough) {
  return playthrough.messages.filter((m) => !m.hidden && !m.chapterId);
}

export type CloseChapterResult =
  | { ok: true; state: Playthrough; warnings?: string[] }
  | ActionFailure;
export type ResummarizeChapterResult =
  | { ok: true; state: Playthrough }
  | ActionFailure;

function collectImportantEventsForChapters(
  playthrough: Playthrough,
  chapterIds: ReadonlySet<string>,
) {
  return getAllMemoryEvents(playthrough)
    .filter(
      (e) =>
        e.chapterId &&
        chapterIds.has(e.chapterId) &&
        e.importance >= IMPORTANCE_FLOOR,
    )
    .map((e) => ({
      type: e.type,
      summary: e.summary,
      importance: e.importance,
      turn: e.turn,
    }));
}

function mergeChapterTurnRange(
  chapters: readonly Chapter[],
  fallback?: { start: number; end: number },
): { start: number; end: number } {
  const starts = chapters.map((ch) => ch.turnRange.start);
  const ends = chapters.map((ch) => ch.turnRange.end);
  if (fallback) {
    starts.push(fallback.start);
    ends.push(fallback.end);
  }
  return {
    start: Math.min(...starts),
    end: Math.max(...ends),
  };
}

/**
 * Roll older chapters into the single rolling meta-summary so the injected
 * `STORY SO FAR` section stays bounded. Mutates `loaded` in place.
 *
 * Mechanics (Summaryception-style single consolidation tier):
 * - Only `VERBATIM_CHAPTER_LIMIT` most-recent uncompacted chapters stay verbatim.
 * - When uncompacted chapters exceed that, the oldest overflow folds into the meta.
 * - First fold = SEED: promotes the oldest chapter's fullSummary directly, NO
 *   provider call (preserves maximum information as the foundation).
 * - Later folds = delta: the provider compacts against the existing meta-summary,
 *   with high-importance memory events passed in verbatim (deterministic floor).
 * - Non-destructive: chapters are never deleted; only which ones are injected
 *   changes. On provider failure, overflow chapters are NOT marked folded so they
 *   remain in `RECENT CHAPTERS` and retry on the next fold or explicit Re-compact.
 */
async function foldOldestChaptersIntoMetaSummaries(
  loaded: Playthrough,
  provider: TurnProvider,
  signal?: AbortSignal,
): Promise<void> {
  loaded.storyMetaSummaries = loaded.storyMetaSummaries ?? [];
  const oldestOverflow = pendingCompactionChapters(
    loaded.chapters ?? [],
    loaded.storyMetaSummaries,
    VERBATIM_CHAPTER_LIMIT,
  );
  if (oldestOverflow.length === 0) return;

  let target: ChapterMetaSummary;
  let remainingToFold: Chapter[];

  if (loaded.storyMetaSummaries.length === 0) {
    // ── SEED ── promote the oldest chapter directly, no LLM call ──
    const seedChapter = oldestOverflow[0];
    target = {
      id: `mch_${randomUUID()}`,
      chapterIds: [seedChapter.id],
      turnRange: {
        start: seedChapter.turnRange.start,
        end: seedChapter.turnRange.end,
      },
      summary: seedChapter.fullSummary,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    loaded.storyMetaSummaries.push(target);
    remainingToFold = oldestOverflow.slice(1);
  } else {
    target = loaded.storyMetaSummaries[loaded.storyMetaSummaries.length - 1];
    remainingToFold = oldestOverflow;
  }

  if (remainingToFold.length === 0) return;

  // Collect high-importance memory events across all layers for the folded chapters.
  const targetChapterIds = new Set(remainingToFold.map((ch) => ch.id));
  const importantEvents = collectImportantEventsForChapters(
    loaded,
    targetChapterIds,
  );

  try {
    const result = await provider.compactStorySoFar(
      {
        priorSummary: target.summary,
        chapterTranscriptions: remainingToFold.map((ch) => ({
          name: ch.name,
          fullSummary: ch.fullSummary,
        })),
        importantEvents,
      },
      signal,
    );
    target.summary = result.summary;

    // Only mark overflow chapters as folded once compaction succeeds (BUG-019);
    // on failure, leave remainingToFold out of `target.chapterIds` so they stay
    // pending and retry on the next fold or explicit Re-compact.
    for (const ch of remainingToFold) {
      if (target.chapterIds.includes(ch.id)) continue;
      target.chapterIds.push(ch.id);
    }
    const allFolded = (loaded.chapters ?? []).filter((ch) =>
      target.chapterIds.includes(ch.id),
    );
    target.turnRange = mergeChapterTurnRange(allFolded, target.turnRange);
    target.updatedAt = new Date().toISOString();
  } catch (error) {
    if (signal?.aborted) return;
    console.error(
      `foldOldestChaptersIntoMetaSummaries: compaction failed for ${loaded.id}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/**
 * Archives the current chat into a Chapter record, then generates an opening
 * assistant message for the new chapter (so the chat is never empty and the
 * opening can be edited / retried like any other assistant turn).
 *
 * The caller obtains { name, shortDescription, fullSummary } from the provider
 * before calling this function. This function then makes a second provider
 * call (via executeTurn) to produce the opening narrative.
 */
export async function closeChapterAction(
  dataDir: string,
  playthroughId: string,
  summary: { name: string; shortDescription: string; fullSummary: string },
  provider: TurnProvider,
  suggestedChoicesEnabled: boolean,
  contextWindow: number = 65536,
  signal?: AbortSignal,
  summaryDurationMs?: number,
  promptConfig?: PromptConfig,
  /** How the next chapter opens, and the message the player wrote to open it. Absent means
   *  `continuation` with no message — the behaviour every caller had before modes existed. */
  options?: {
    openingMode?: ChapterOpeningMode;
    openingMessage?: string;
    globalRegexScripts?: RegexScript[];
    embeddingProvider?: EmbeddingProvider | null;
    getLorebook?: (id: string) => LorebookFile | null;
    getScenario?: (id: string) => ScenarioCard | null;
    /** Optional pre-summarization baseline of closeable messages; if on-disk
     *  messages diverged while summarizing, abort with 409 instead of archiving
     *  under a stale summary. */
    expectedMessages?: Array<{
      id: string;
      content: string;
      editedAt?: string;
    }>;
    /** Active opening-turn connection output reserve & JSON mode for fallback metering. */
    reserveOutputTokens?: number;
    jsonMode?: TextJsonMode;
    /** Provider+model calibration key for the opening turn. */
    calibrationKey?: string;
    /** True when chapter close used a different provider than the story-turn provider so
     *  the opening turn does not overwrite the playthrough's story-turn `tokenCalibration`. */
    skipCalibrationUpdate?: boolean;
    /** Story-turn `textProviderId` observed before summarization started — if on-disk
     *  `textProviderId` switched during summarization, skip calibration update so the
     *  pre-resolved opening provider never stamps a foreign `tokenCalibrationKey`. */
    expectedStoryTextProviderId?: string | null;
  },
): Promise<CloseChapterResult> {
  const openingMode: ChapterOpeningMode =
    options?.openingMode ?? "continuation";
  const openingMessage = options?.openingMessage?.trim() ?? "";
  if (chapterOpeningModeNeedsMessage(openingMode) && !openingMessage) {
    return {
      ok: false,
      status: 400,
      error: "This opening mode needs a message to follow",
    };
  }
  const loaded = load(dataDir, playthroughId);
  if (isFailure(loaded)) return loaded;
  const archiveBaseline = structuredClone(loaded);

  const chapterStartTurn = loaded.currentChapterStartedAtTurn ?? 1;
  loaded.chapters = loaded.chapters ?? [];

  // Collect non-hidden messages that don't have a chapterId yet (current session)
  const msgsToArchive = collectCloseableChapterMessages(loaded);

  if (options?.expectedMessages) {
    const diverged =
      msgsToArchive.length !== options.expectedMessages.length ||
      msgsToArchive.some((m, idx) => {
        const exp = options.expectedMessages![idx];
        return (
          !exp ||
          m.id !== exp.id ||
          m.content !== exp.content ||
          m.editedAt !== exp.editedAt
        );
      });
    if (diverged) {
      return {
        ok: false,
        status: 409,
        error: "Chapter messages changed while summarizing; please retry",
      };
    }
  }

  if (msgsToArchive.length < MIN_CHAPTER_MESSAGES) {
    return {
      ok: false,
      status: 400,
      error: `Need at least ${MIN_CHAPTER_MESSAGES} messages before closing a chapter. Play a bit longer!`,
    };
  }

  // Collect memory events across all layers in the chapter's turn range.
  const eventsToTag = getAllMemoryEvents(loaded).filter(
    (e) => e.turn >= chapterStartTurn,
  );

  // Create the chapter
  const chapter: Chapter = {
    id: `ch_${randomUUID()}`,
    name: summary.name,
    shortDescription: summary.shortDescription,
    fullSummary: summary.fullSummary,
    turnRange: { start: chapterStartTurn, end: loaded.turn },
    messageIds: msgsToArchive.map((m) => m.id),
    memoryEventIds: eventsToTag.map((e) => e.id),
    createdAt: new Date().toISOString(),
    summaryDurationMs,
  };

  // Tag messages with chapterId and hide them
  for (const msg of msgsToArchive) {
    msg.chapterId = chapter.id;
    msg.hidden = true;
  }

  // Tag memory events with chapterId — but only events that aren't already
  // attributed to a chapter. An event with an existing chapterId belongs to an
  // older chapter (e.g. one being folded into a meta-summary); overwriting it
  // here would break that chapter's event attribution.
  for (const evt of eventsToTag) {
    if (evt.chapterId) continue;
    evt.chapterId = chapter.id;
  }

  for (const char of loaded.characters) {
    for (const portrait of char.avatars ?? []) {
      if (!portrait.chapterId) {
        portrait.chapterId = chapter.id;
      }
    }
  }

  // Append chapter and reset counter
  commitHeadSwipeState(loaded);
  loaded.chapters.push(chapter);
  loaded.currentChapterStartedAtTurn = loaded.turn + 1;
  loaded.updatedAt = new Date().toISOString();

  // Roll older chapters into the single rolling meta-summary (auto-compact).
  // Runs after events are tagged so the compaction can pick up their chapterId.
  // Safe to be standalone — it mutates `loaded` in place and degrades on failure.
  await foldOldestChaptersIntoMetaSummaries(loaded, provider, signal);

  if (signal?.aborted) {
    return { ok: false, status: 499, error: "Request aborted by the client" };
  }

  // ── Stale simple-character pruning (Phase E) ──
  // A simple character (no templateId) is stale when, across the closing chapter,
  // it was never active in a scene, never named in a message, and never referenced
  // by a memory event. Detailed cast (with templateId) is never a candidate.
  const activeInChapter = new Set<string>(loaded.activeCharacters ?? []);
  for (const snap of Object.values(loaded.snapshots ?? {})) {
    if (snap.turn >= chapterStartTurn && snap.turn <= loaded.turn) {
      for (const charId of snap.activeCharacters ?? []) {
        activeInChapter.add(charId);
      }
    }
  }

  const chapterText = msgsToArchive
    .map((m) => m.content)
    .join("\n")
    .toLowerCase();
  const eventText = eventsToTag
    .map((e) => `${e.summary} ${e.tags.join(" ")}`)
    .join("\n")
    .toLowerCase();

  const staleCharacters = loaded.characters.filter((c) => {
    if (c.templateId) return false; // detailed character — keep
    const name = c.name.toLowerCase();
    return (
      !activeInChapter.has(c.id) &&
      !chapterText.includes(name) &&
      !eventText.includes(name)
    );
  });

  if (staleCharacters.length > 0) {
    const staleIds = new Set(staleCharacters.map((c) => c.id));
    const names = staleCharacters.map((n) => n.name);
    loaded.characters = loaded.characters.filter((c) => !staleIds.has(c.id));
    loaded.activeCharacters = (loaded.activeCharacters ?? []).filter(
      (id) => !staleIds.has(id),
    );
    loaded.messages.push({
      id: `msg_${randomUUID()}`,
      role: "system",
      content: `Some background characters faded from the story: ${names.join(", ")}.`,
      createdAt: new Date().toISOString(),
    });
  }

  // ── The player's own opening message, if they wrote one ──
  // It belongs to the chapter that FOLLOWS, not to the one just archived: no `chapterId`, not in
  // `msgsToArchive`, not in the chapter's `messageIds`, and not part of the summary transcript.
  // Pushed before the opening turn so the model sees it as the player's contribution, and BEFORE
  // the persist below so a failed opening still leaves it saved (the chapter is never left empty).
  if (openingMessage) {
    loaded.messages.push({
      id: `msg_${randomUUID()}`,
      role: "user",
      content: openingMessage,
      createdAt: new Date().toISOString(),
      // The turn the opening turn is about to occupy: the player's message of that turn.
      turn: loaded.turn + 1,
    });
  }

  const archiveCommit = await commitPlaythroughTwoPhase(
    dataDir,
    playthroughId,
    archiveBaseline,
    loaded,
    "closing chapter",
  );
  if (!archiveCommit.ok) {
    return archiveCommit;
  }
  const archivedState = archiveCommit.state;
  const openingBaseline = structuredClone(archivedState);

  // ── Generate the opening assistant message for the new chapter ──
  // The synthetic user instruction is hidden (not deleted) so retryAssistantTurn
  // can still find a preceding user message and a snapshot to restore. The
  // assistant message is flagged chapterOpening so the chat UI can show the
  // "Re-summarize previous chapter" action on it.
  const storyPinChangedDuringSummarize =
    options?.expectedStoryTextProviderId !== undefined &&
    (archivedState.textProviderId ?? null) !==
      (options.expectedStoryTextProviderId ?? null);
  const effectiveSkipCalibrationUpdate =
    Boolean(options?.skipCalibrationUpdate) || storyPinChangedDuringSummarize;

  try {
    const openingResult = await executeTurn(
      archivedState,
      buildChapterOpeningInstruction(openingMode, openingMessage),
      provider,
      suggestedChoicesEnabled,
      contextWindow,
      {
        hideUserMessage: true,
        chapterOpening: true,
        ...(signal ? { signal } : {}),
        ...(options?.globalRegexScripts
          ? { globalRegexScripts: options.globalRegexScripts }
          : {}),
        ...(options?.embeddingProvider !== undefined
          ? { embeddingProvider: options.embeddingProvider }
          : {}),
        ...(options?.getLorebook ? { getLorebook: options.getLorebook } : {}),
        ...(options?.getScenario ? { getScenario: options.getScenario } : {}),
        ...(options?.reserveOutputTokens !== undefined
          ? { reserveOutputTokens: options.reserveOutputTokens }
          : {}),
        ...(options?.jsonMode !== undefined
          ? { jsonMode: options.jsonMode }
          : {}),
        ...(options?.calibrationKey !== undefined
          ? { calibrationKey: options.calibrationKey }
          : {}),
        ...(effectiveSkipCalibrationUpdate
          ? { skipCalibrationUpdate: true }
          : {}),
      },
      promptConfig,
    );
    if (signal?.aborted) {
      return { ok: true, state: archivedState };
    }
    const openingCommit = await commitPlaythroughTwoPhase(
      dataDir,
      playthroughId,
      openingBaseline,
      openingResult.state,
      "opening new chapter",
    );
    if (!openingCommit.ok) {
      return openingCommit;
    }
    return { ok: true, state: openingCommit.state };
  } catch (error) {
    if (signal?.aborted) {
      return { ok: true, state: archivedState };
    }
    // The chapter was archived successfully even if the opening failed — the
    // caller still gets the archived state back so progress isn't lost. The
    // chat will just be empty until the player sends the next message.
    const message =
      error instanceof Error
        ? error.message
        : "Chapter opening generation failed";
    console.error(
      `closeChapterAction: opening generation failed for ${playthroughId}: ${message}`,
    );
    return {
      ok: true,
      state: archivedState,
      warnings: [
        `Chapter archived, but opening scene generation failed: ${message}`,
      ],
    };
  }
}

/**
 * Re-runs the provider's chapter summarizer on an already-archived chapter and
 * updates the chapter record's name/shortDescription/fullSummary. Does NOT
 * touch messages — if the player wants the opening to reflect the new summary,
 * they can hit Retry on the chapter-opening message.
 */
export async function resummarizeChapterAction(
  dataDir: string,
  playthroughId: string,
  chapterId: string,
  provider: TurnProvider,
  signal?: AbortSignal,
): Promise<ResummarizeChapterResult> {
  const loaded = load(dataDir, playthroughId);
  if (isFailure(loaded)) return loaded;

  const chapter = (loaded.chapters ?? []).find((ch) => ch.id === chapterId);
  if (!chapter) {
    return { ok: false, status: 404, error: "Chapter not found" };
  }

  // Rebuild the transcript from the archived message ids and snapshot their
  // edit state so concurrent message edits during the LLM call cannot be
  // silently masked by a newer chapter.updatedAt timestamp.
  const idSet = new Set(chapter.messageIds);
  const chapterMessages = loaded.messages.filter((m) => idSet.has(m.id));
  const baselineMessages = chapterMessages.map((m) => ({
    id: m.id,
    content: m.content,
    editedAt: m.editedAt,
  }));
  const transcript = chapterMessages
    .map((m) => m.role.toUpperCase() + ": " + m.content)
    .join("\n");

  if (!transcript.trim()) {
    return {
      ok: false,
      status: 400,
      error: "Chapter has no message transcript to summarize",
    };
  }

  let summary: { name: string; shortDescription: string; fullSummary: string };
  let summaryDurationMs: number | undefined;
  try {
    const summaryStartTime = performance.now();
    summary = await provider.summarizeChapter(transcript, signal);
    summaryDurationMs = Math.round(performance.now() - summaryStartTime);
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Chapter re-summarization failed";
    return { ok: false, status: 502, error: message };
  }

  // Client cancelled — don't persist the rewritten summary.
  if (signal?.aborted) {
    return { ok: false, status: 499, error: "Request aborted by the client" };
  }

  // Re-read fresh record under lock after the awaited LLM call so concurrent turns/edits/reverts are never clobbered.
  return mutatePlaythroughAsync(dataDir, playthroughId, (fresh) => {
    if (!fresh) {
      return {
        result: { ok: false as const, status: 404, error: "Playthrough not found" },
      };
    }
    const freshChapter = (fresh.chapters ?? []).find(
      (ch) => ch.id === chapterId,
    );
    if (!freshChapter) {
      return {
        result: { ok: false as const, status: 404, error: "Chapter not found" },
      };
    }

    const freshIdSet = new Set(freshChapter.messageIds);
    const freshMessages = fresh.messages.filter((m) => freshIdSet.has(m.id));
    const transcriptChanged =
      freshMessages.length !== baselineMessages.length ||
      freshMessages.some((m, idx) => {
        const base = baselineMessages[idx];
        return (
          !base ||
          m.id !== base.id ||
          m.content !== base.content ||
          m.editedAt !== base.editedAt
        );
      });
    if (transcriptChanged) {
      return {
        result: {
          ok: false as const,
          status: 409,
          error: "Chapter messages changed while re-summarizing; please retry",
        },
      };
    }

    const now = new Date().toISOString();
    freshChapter.name = summary.name;
    freshChapter.shortDescription = summary.shortDescription;
    freshChapter.fullSummary = summary.fullSummary;
    freshChapter.updatedAt = now;
    freshChapter.summaryDurationMs = summaryDurationMs;
    fresh.updatedAt = now;
    return { state: fresh, result: { ok: true as const, state: fresh } };
  });
}

/**
 * Directly edits an archived chapter's name, shortDescription, and/or fullSummary
 * without invoking an LLM. Stamps `chapter.updatedAt` so stale-summary banners
 * clear (and any compacted meta-summary containing this chapter is derived as stale).
 */
export function updateChapterAction(
  dataDir: string,
  playthroughId: string,
  chapterId: string,
  updates: {
    name?: string;
    shortDescription?: string;
    fullSummary?: string;
  },
): ResummarizeChapterResult {
  const loaded = load(dataDir, playthroughId);
  if (isFailure(loaded)) return loaded;

  const chapter = (loaded.chapters ?? []).find((ch) => ch.id === chapterId);
  if (!chapter) {
    return { ok: false, status: 404, error: "Chapter not found" };
  }

  const nextName = updates.name !== undefined ? updates.name.trim() : chapter.name;
  const nextShort =
    updates.shortDescription !== undefined
      ? updates.shortDescription.trim()
      : chapter.shortDescription;
  const nextFull =
    updates.fullSummary !== undefined
      ? updates.fullSummary.trim()
      : chapter.fullSummary;

  if (!nextName) {
    return { ok: false, status: 400, error: "Chapter name cannot be empty" };
  }
  if (!nextFull) {
    return { ok: false, status: 400, error: "Chapter summary cannot be empty" };
  }

  const now = new Date().toISOString();
  chapter.name = nextName;
  chapter.shortDescription = nextShort;
  chapter.fullSummary = nextFull;
  chapter.updatedAt = now;
  loaded.updatedAt = now;
  updatePlaythroughRecord(dataDir, loaded);

  return { ok: true, state: loaded };
}

/**
 * Directly edits the active rolling `Earlier Story` meta-summary prose without
 * invoking an LLM. Stamps `meta.updatedAt`, clearing derived staleness.
 */
export function updateMetaSummaryAction(
  dataDir: string,
  playthroughId: string,
  summary: string,
): ResummarizeChapterResult {
  const loaded = load(dataDir, playthroughId);
  if (isFailure(loaded)) return loaded;

  const trimmed = summary.trim();
  if (!trimmed) {
    return {
      ok: false,
      status: 400,
      error: "Earlier Story summary cannot be empty",
    };
  }

  const metas = loaded.storyMetaSummaries ?? [];
  if (metas.length === 0) {
    return { ok: false, status: 404, error: "No Earlier Story meta-summary exists" };
  }

  const now = new Date().toISOString();
  const latest = metas[metas.length - 1];
  latest.summary = trimmed;
  latest.updatedAt = now;
  loaded.updatedAt = now;
  updatePlaythroughRecord(dataDir, loaded);

  return { ok: true, state: loaded };
}

/**
 * Explicitly rebuilds/re-compacts the rolling `Earlier Story` meta-summary from
 * all folded chapters plus any pending overflow chapters (e.g. after a folded chapter
 * was edited/re-summarized or after an earlier compaction failed).
 *
 * Uses Option A clean rebuild (`priorSummary: null`, or direct copy if only 1 chapter)
 * whenever all folded chapter IDs still resolve in `loaded.chapters`; falls back to
 * passing `priorSummary: latest.summary` only if legacy unbacked chapter IDs exist.
 */
export async function recompactMetaSummaryAction(
  dataDir: string,
  playthroughId: string,
  provider: TurnProvider,
  signal?: AbortSignal,
): Promise<ResummarizeChapterResult> {
  const loaded = load(dataDir, playthroughId);
  if (isFailure(loaded)) return loaded;

  loaded.storyMetaSummaries = loaded.storyMetaSummaries ?? [];
  const chapters = loaded.chapters ?? [];
  const latest =
    loaded.storyMetaSummaries.length > 0
      ? loaded.storyMetaSummaries[loaded.storyMetaSummaries.length - 1]
      : undefined;

  const pending = pendingCompactionChapters(
    chapters,
    loaded.storyMetaSummaries,
    VERBATIM_CHAPTER_LIMIT,
  );

  const chapterById = new Map(chapters.map((ch) => [ch.id, ch]));
  const existingFoldedIds = latest ? [...latest.chapterIds] : [];
  const targetIdSet = new Set<string>(existingFoldedIds);
  for (const ch of pending) targetIdSet.add(ch.id);

  const resolvedChapters = [...targetIdSet]
    .map((id) => chapterById.get(id))
    .filter((ch): ch is Chapter => Boolean(ch))
    .sort(compareChaptersChronologically);

  if (resolvedChapters.length === 0) {
    return {
      ok: false,
      status: 400,
      error: "No folded or overflow chapters are available to compact",
    };
  }

  const hasUnbackedLegacyIds = existingFoldedIds.some(
    (id) => !chapterById.has(id),
  );
  const now = new Date().toISOString();

  let newSummary: string;
  if (resolvedChapters.length === 1 && !hasUnbackedLegacyIds) {
    // Single chapter clean seed — no LLM call needed.
    newSummary = resolvedChapters[0].fullSummary;
  } else {
    const resolvedIdSet = new Set(resolvedChapters.map((ch) => ch.id));
    const importantEvents = collectImportantEventsForChapters(
      loaded,
      resolvedIdSet,
    );

    try {
      const result = await provider.compactStorySoFar(
        {
          priorSummary: hasUnbackedLegacyIds && latest ? latest.summary : null,
          chapterTranscriptions: resolvedChapters.map((ch) => ({
            name: ch.name,
            fullSummary: ch.fullSummary,
          })),
          importantEvents,
        },
        signal,
      );
      newSummary = result.summary;
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "Earlier Story compaction failed";
      return { ok: false, status: 502, error: message };
    }
  }

  if (signal?.aborted) {
    return { ok: false, status: 499, error: "Request aborted by the client" };
  }

  // Re-read fresh record under lock after the awaited LLM call so concurrent turns/edits/reverts are never clobbered.
  return mutatePlaythroughAsync(dataDir, playthroughId, (fresh) => {
    if (!fresh) {
      return {
        result: { ok: false as const, status: 404, error: "Playthrough not found" },
      };
    }
    fresh.storyMetaSummaries = fresh.storyMetaSummaries ?? [];

    // Guard against a concurrent revert/truncation dropping or editing any chapter we just compacted.
    const freshChapterById = new Map(
      (fresh.chapters ?? []).map((ch) => [ch.id, ch]),
    );
    if (
      resolvedChapters.some((ch) => {
        const freshCh = freshChapterById.get(ch.id);
        return (
          !freshCh ||
          freshCh.name !== ch.name ||
          freshCh.fullSummary !== ch.fullSummary ||
          freshCh.updatedAt !== ch.updatedAt
        );
      })
    ) {
      return {
        result: {
          ok: false as const,
          status: 409,
          error:
            "Chapters changed while Earlier Story was compacting; please retry",
        },
      };
    }

    const freshLatest =
      fresh.storyMetaSummaries.length > 0
        ? fresh.storyMetaSummaries[fresh.storyMetaSummaries.length - 1]
        : undefined;

    const mergedRange = mergeChapterTurnRange(
      resolvedChapters,
      hasUnbackedLegacyIds && latest ? latest.turnRange : undefined,
    );
    const completedAt = new Date().toISOString();

    if (freshLatest) {
      const mergedIds = hasUnbackedLegacyIds
        ? [...targetIdSet]
        : resolvedChapters.map((ch) => ch.id);
      freshLatest.chapterIds = mergedIds;
      freshLatest.turnRange = mergedRange;
      freshLatest.summary = newSummary;
      freshLatest.updatedAt = completedAt;
    } else {
      fresh.storyMetaSummaries.push({
        id: `mch_${randomUUID()}`,
        chapterIds: resolvedChapters.map((ch) => ch.id),
        turnRange: mergedRange,
        summary: newSummary,
        createdAt: completedAt,
        updatedAt: completedAt,
      });
    }

    fresh.updatedAt = completedAt;
    return { state: fresh, result: { ok: true as const, state: fresh } };
  });
}

export interface PlaythroughContextPatch {
  scenarioId?: string | null;
  scenarioDescription?: string;
  lorebookIds?: string[];
  authorNote?: AuthorNote | null;
  textProviderId?: string | null;
  presetId?: string | null;
}

/**
 * Update live mid-story Journal context (`scenarioId`, `scenarioDescription`,
 * `lorebookIds`, per-playthrough `authorNote`, `textProviderId`, and/or
 * `presetId`). When `lorebookIds` changes, prunes orphaned entry UIDs from
 * `lorebookTimingStates` against surviving attached lorebooks so immediate
 * context-usage checks stay accurate.
 */
export function updatePlaythroughContextAction(
  dataDir: string,
  playthroughId: string,
  patch: PlaythroughContextPatch,
  options?: {
    getLorebook?: (id: string) => LorebookFile | null;
  },
): { ok: true; state: Playthrough } | ActionFailure {
  const loaded = load(dataDir, playthroughId);
  if (isFailure(loaded)) return loaded;

  if (patch.scenarioId !== undefined) {
    const trimmed = patch.scenarioId?.trim() ?? "";
    if (trimmed) {
      loaded.scenarioId = trimmed;
    } else {
      delete loaded.scenarioId;
    }
  }

  if (patch.scenarioDescription !== undefined) {
    const trimmed = patch.scenarioDescription.trim();
    if (trimmed) {
      loaded.scenarioDescription = trimmed;
    } else {
      delete loaded.scenarioDescription;
    }
  }

  if (patch.lorebookIds !== undefined) {
    const dedupedIds = [...new Set(patch.lorebookIds.map((id) => id.trim()).filter(Boolean))];
    loaded.lorebookIds = dedupedIds;

    if (loaded.lorebookTimingStates) {
      if (dedupedIds.length === 0) {
        delete loaded.lorebookTimingStates;
      } else {
        const lookup = options?.getLorebook ?? ((id: string) => getLorebook(id));
        const pruned = pruneLorebookTimingStates(
          loaded.lorebookTimingStates,
          dedupedIds,
          lookup,
        );
        if (Object.keys(pruned).length > 0) {
          loaded.lorebookTimingStates = pruned;
        } else {
          delete loaded.lorebookTimingStates;
        }
      }
    }
  }

  if (patch.authorNote !== undefined) {
    if (patch.authorNote === null) {
      delete loaded.authorNote;
    } else {
      loaded.authorNote = {
        content: patch.authorNote.content,
        depth: Math.max(0, Math.floor(patch.authorNote.depth)),
        enabled: patch.authorNote.enabled,
        ...(patch.authorNote.role ? { role: patch.authorNote.role } : {}),
      };
    }
  }

  if (patch.textProviderId !== undefined) {
    const nextTextProviderId = patch.textProviderId?.trim() || null;
    if (nextTextProviderId !== (loaded.textProviderId ?? null)) {
      delete loaded.tokenCalibration;
      delete loaded.tokenCalibrationKey;
    }
    loaded.textProviderId = nextTextProviderId;
  }

  if (patch.presetId !== undefined) {
    loaded.presetId = patch.presetId?.trim() || null;
  }

  loaded.updatedAt = new Date().toISOString();
  updatePlaythroughRecord(dataDir, loaded);
  return { ok: true, state: loaded };
}
