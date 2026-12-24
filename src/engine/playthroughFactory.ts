import {
  CharacterFormat,
  CharacterInstance,
  CharacterTemplate,
  EMPTY_MODULE_SET,
  Item,
  MemoryEvent,
  ParsedUserInput,
  PlayerPersona,
  Playthrough,
  PromptModuleSet,
  ScenarioCard,
  ScenarioSeed,
  ImageGenerationSettings,
  TurnSnapshot,
  AssistantTurn,
  ChatMessage,
} from "../schemas";
import { parseClothingFromContent } from "./characterSections";
import {
  buildCardGreetingOpening,
  expandCharacterGreetings,
} from "./ccv2Interop";
import {
  DEMO_TEMPLATE,
  ITEMS,
  STARTER_INVENTORY,
  STARTER_WORLD_STATE,
} from "./demoData";
import { pruneLorebookTimingStates } from "./lorebookScanner";

function newId(prefix: string): string {
  const cryptoObj = globalThis.crypto as Crypto | undefined;
  if (cryptoObj?.randomUUID) return `${prefix}_${cryptoObj.randomUUID()}`;
  return `${prefix}_${Math.random().toString(36).slice(2)}`;
}

function nowIso(): string {
  return new Date().toISOString();
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

export function parseUserInput(raw: string): ParsedUserInput {
  const spokenText: string[] = [];
  const quotePattern = /"([^"]*)"/g;
  let match: RegExpExecArray | null;

  while ((match = quotePattern.exec(raw)) !== null) {
    if (match[1].trim()) spokenText.push(match[1].trim());
  }

  const actionText = raw.replace(quotePattern, " ").replace(/\s+/g, " ").trim();

  return {
    raw,
    actionText,
    spokenText,
  };
}

export function instantiateTemplate(
  template: CharacterTemplate,
  playthroughId: string,
  branchId: string,
  memorySummary = `${template.name} has not formed a strong opinion of the player yet.`,
): CharacterInstance {
  const createdAt = nowIso();
  return {
    id: newId("inst"),
    templateId: template.id,
    playthroughId,
    branchId,
    name: template.name,
    storyRole: "Stranger",
    mood: "neutral",
    towardPlayer: "neutral",
    memorySummary,
    conditions: [],
    flags: [],
    clothing:
      template.startingClothing.length > 0
        ? clone(template.startingClothing)
        : parseClothingFromContent(template.content),
    createdAt,
    updatedAt: createdAt,
  };
}

export function createInitialPlaythrough(
  name: string,
  persona?: PlayerPersona,
  cast?: CharacterTemplate[],
): Playthrough {
  const createdAt = nowIso();
  const playthroughId = newId("play");
  const branchId = newId("branch");

  const castTemplates = cast ?? [DEMO_TEMPLATE];
  const characters = castTemplates.map((t) =>
    instantiateTemplate(t, playthroughId, branchId),
  );

  const p = persona ?? {
    id: "persona_default",
    name: "John Bobbin",
    description: "A newcomer, ready for anything.",
    bodyType: "average",
    appearance: "Travel-worn clothes, alert posture.",
    initialClothing: [],
    isDefault: true,
  };

  return {
    schemaVersion: 2,
    id: playthroughId,
    name,
    branchId,
    turn: 0,
    worldState: [],
    playerCharacter: {
      name: p.name,
      description: p.description,
      bodyType: p.bodyType,
      appearance: p.appearance,
      clothing: clone(p.initialClothing),
      conditions: [],
      flags: [],
    },
    characters,
    activeCharacters: characters.map((c) => c.id),
    characterTemplates: clone(castTemplates),
    inventory: clone(STARTER_INVENTORY),
    memoryLayers: { recent: [], compressed: [] },
    memoryEvents: [],
    messages: [],
    snapshots: {},
    lorebookIds: [],
    itemCatalog: clone(ITEMS),
    chapters: [],
    storyMetaSummaries: [],
    currentChapterStartedAtTurn: 1,
    createdAt,
    updatedAt: createdAt,
  };
}

export function createPlaythroughFromSeed(
  name: string,
  seed: ScenarioSeed,
  persona?: PlayerPersona,
  cast?: CharacterTemplate[],
  includeOpening = true,
  allowAdditionalCharacters = true,
): Playthrough {
  const createdAt = nowIso();
  const playthroughId = newId("play");
  const branchId = newId("branch");

  const castTemplates = cast ?? [];
  const castNames = new Set(
    castTemplates.map((t) => t.name.trim().toLowerCase()),
  );

  let characters: CharacterInstance[];
  let characterTemplates: CharacterTemplate[];

  if (castTemplates.length === 0) {
    if (allowAdditionalCharacters && seed.character?.name?.trim()) {
      const template: CharacterTemplate = {
        id: newId("tmpl"),
        name: seed.character.name.trim(),
        version: 1,
        content: seed.character.content,
        summary: "",
        startingClothing: [],
      };
      characters = [instantiateTemplate(template, playthroughId, branchId)];
      characterTemplates = [template];
    } else {
      characters = [];
      characterTemplates = [];
    }
  } else {
    const seedLeadName = seed.character?.name?.trim().toLowerCase() ?? "";
    const lead =
      castTemplates.find(
        (t) => t.name.trim().toLowerCase() === seedLeadName,
      ) ?? castTemplates[0];
    const ordered = [lead, ...castTemplates.filter((t) => t.id !== lead.id)];
    characters = ordered.map((t) =>
      instantiateTemplate(t, playthroughId, branchId),
    );
    characterTemplates = clone(ordered);
  }

  // Map seed.additionalCharacters into simple instances when allowed
  if (allowAdditionalCharacters) {
    for (const ac of seed.additionalCharacters) {
      if (!castNames.has(ac.name.trim().toLowerCase())) {
        const createdAt = nowIso();
        const inst: CharacterInstance = {
          id: newId("inst"),
          playthroughId,
          branchId,
          name: ac.name,
          storyRole: ac.storyRole || "Stranger",
          description: ac.description,
          mood: "neutral",
          towardPlayer: "neutral",
          memorySummary: `${ac.name} has not formed a strong opinion of the player yet.`,
          conditions: [],
          flags: [],
          clothing: [],
          createdAt,
          updatedAt: createdAt,
        };
        characters.push(inst);
      }
    }
  }

  const items: Item[] = seed.items.map((si) => ({
    id: si.id,
    name: si.name,
    type: si.type,
    description: si.description,
    stackable:
      si.type === "consumable" || si.type === "misc" || si.quantity > 1,
  }));

  const inventory = seed.items.map((si) => ({
    itemId: si.id,
    quantity: si.quantity,
  }));

  return {
    schemaVersion: 2,
    id: playthroughId,
    name,
    branchId,
    turn: 0,
    worldState: seed.startingWorldState.map((ws, i) => ({
      id: `ws_${i}`,
      name: ws.name,
      description: ws.description,
    })),
    playerCharacter: (() => {
      const p = persona ?? {
        id: "persona_default",
        name: "John Bobbin",
        description: "A newcomer, ready for anything.",
        bodyType: "average",
        appearance: "Travel-worn clothes, alert posture.",
        initialClothing: [],
        isDefault: true,
      };
      return {
        name: p.name,
        description: p.description,
        bodyType: p.bodyType,
        appearance: p.appearance,
        clothing: clone(p.initialClothing),
        conditions: [],
        flags: [],
      };
    })(),
    characters,
    activeCharacters: characters.map((c) => c.id),
    characterTemplates,
    inventory,
    itemCatalog: items,
    memoryLayers: { recent: [], compressed: [] },
    memoryEvents: [],
    messages:
      includeOpening && seed.openingText?.trim()
        ? [
            {
              id: newId("msg"),
              role: "assistant",
              content: seed.openingText.trim(),
              createdAt,
              turn: 0,
            },
          ]
        : [],
    snapshots: {},
    lorebookIds: [],
    chapters: [],
    storyMetaSummaries: [],
    currentChapterStartedAtTurn: 1,
    createdAt,
    updatedAt: createdAt,
  };
}

export type CardGreetingOption =
  | {
      source?: "character";
      /** Template ID of the selected cast member whose greeting starts the playthrough. */
      characterTemplateId: string;
      /** 0-based index into that character's collected greetings (`firstMes` + `alternateGreetings`). */
      greetingIndex?: number;
    }
  | {
      source: "scenario";
      /** Scenario Card ID whose greeting starts the playthrough. */
      scenarioId: string;
      /** 0-based index into that scenario's collected greetings (`firstMes` + `alternateGreetings`). */
      greetingIndex?: number;
    };

export type ScenarioGreetingSource = Pick<
  ScenarioCard,
  "id" | "name" | "firstMes" | "alternateGreetings"
>;

/**
 * Seed a fresh turn-0 playthrough with an expanded Card Greeting (and Phase 9A
 * turn-0 `headSwipeState` when the source card has 2+ greetings).
 * Supports both Character Card greetings (`source?: "character"`) and
 * Scenario Card greetings (`source: "scenario"`, pure even with 0 cast).
 * Returns `{ ok: true }` when applied, or `{ ok: false, error }` when the
 * source card is missing or has no greetings.
 */
export function applyCardGreetingToPlaythrough(
  playthrough: Playthrough,
  option: CardGreetingOption,
  scenarioCard?: ScenarioGreetingSource | null,
): { ok: true } | { ok: false; error: string } {
  let greetings: string[];
  if (option.source === "scenario") {
    if (!scenarioCard || scenarioCard.id !== option.scenarioId) {
      return {
        ok: false,
        error: "Selected greeting scenario could not be found.",
      };
    }
    greetings = expandCharacterGreetings(
      scenarioCard,
      playthrough.playerCharacter.name,
    );
    if (greetings.length === 0) {
      return {
        ok: false,
        error: `Scenario "${scenarioCard.name}" has no greetings configured.`,
      };
    }
  } else {
    const template = playthrough.characterTemplates.find(
      (t) => t.id === option.characterTemplateId,
    );
    if (!template) {
      return {
        ok: false,
        error:
          "Selected greeting character is not part of this playthrough's cast.",
      };
    }
    greetings = expandCharacterGreetings(
      template,
      playthrough.playerCharacter.name,
    );
    if (greetings.length === 0) {
      return {
        ok: false,
        error: `Character "${template.name}" has no greetings configured.`,
      };
    }
  }

  const { message, headSwipeState } = buildCardGreetingOpening(
    greetings,
    option.greetingIndex ?? 0,
    playthrough.createdAt,
    () => newId("msg"),
  );
  playthrough.messages = [message];
  if (headSwipeState) {
    playthrough.headSwipeState = headSwipeState;
  } else {
    delete playthrough.headSwipeState;
  }
  return { ok: true };
}

export function createBlankPlaythrough(
  name: string,
  persona?: PlayerPersona,
  cast: CharacterTemplate[] = [],
): Playthrough {
  const createdAt = nowIso();
  const playthroughId = newId("play");
  const branchId = newId("branch");

  const characters = cast.map((t) =>
    instantiateTemplate(t, playthroughId, branchId),
  );

  const p = persona ?? {
    id: "persona_default",
    name: "John Bobbin",
    description: "A newcomer, ready for anything.",
    bodyType: "average",
    appearance: "Travel-worn clothes, alert posture.",
    initialClothing: [],
    isDefault: true,
  };

  return {
    schemaVersion: 2,
    id: playthroughId,
    name,
    branchId,
    turn: 0,
    worldState: [],
    playerCharacter: {
      name: p.name,
      description: p.description,
      bodyType: p.bodyType,
      appearance: p.appearance,
      clothing: clone(p.initialClothing),
      conditions: [],
      flags: [],
    },
    characters,
    activeCharacters: characters.map((c) => c.id),
    characterTemplates: clone(cast),
    inventory: [],
    memoryLayers: { recent: [], compressed: [] },
    memoryEvents: [],
    messages: [],
    snapshots: {},
    lorebookIds: [],
    itemCatalog: [],
    chapters: [],
    storyMetaSummaries: [],
    currentChapterStartedAtTurn: 1,
    createdAt,
    updatedAt: createdAt,
  };
}

function stripEmbeddingsFromEvents(
  events: MemoryEvent[] | undefined,
): boolean {
  if (!events || events.length === 0) return false;
  let stripped = false;
  for (const ev of events) {
    if (ev.embedding !== undefined) {
      delete ev.embedding;
      stripped = true;
    }
    if (ev.embeddingModel !== undefined) {
      delete ev.embeddingModel;
      stripped = true;
    }
  }
  return stripped;
}

/**
 * Strips derived float `embedding` and `embeddingModel` vectors from all
 * historical `TurnSnapshot`s on `playthrough` in place (ADR-0002). Returns
 * `true` if any snapshot field was removed. Live embeddings on the active
 * `memoryEvents` / `memoryLayers` are untouched and re-attached on revert via
 * `restoreSnapshotState`'s `liveEmbeddingsById`.
 */
export function stripSnapshotEmbeddings(playthrough: Playthrough): boolean {
  const snapshots = playthrough.snapshots;
  if (!snapshots) return false;
  let stripped = false;
  for (const snap of Object.values(snapshots)) {
    if (!snap) continue;
    if (stripEmbeddingsFromEvents(snap.memoryEvents)) stripped = true;
    if (stripEmbeddingsFromEvents(snap.memoryLayers?.recent)) stripped = true;
    if (stripEmbeddingsFromEvents(snap.memoryLayers?.compressed))
      stripped = true;
  }
  return stripped;
}

function cloneEventsWithoutEmbeddings(
  events: MemoryEvent[] | undefined,
): MemoryEvent[] {
  if (!events || events.length === 0) return [];
  return events.map((ev) => {
    if (ev.embedding === undefined && ev.embeddingModel === undefined) {
      return clone(ev);
    }
    const { embedding: _e, embeddingModel: _m, ...rest } = ev;
    return clone(rest as MemoryEvent);
  });
}

export function takeTurnSnapshot(playthrough: Playthrough): TurnSnapshot {
  const layers = playthrough.memoryLayers;
  return {
    turn: playthrough.turn,
    worldState: clone(playthrough.worldState),
    playerCharacter: clone(playthrough.playerCharacter),
    characters: clone(playthrough.characters),
    activeCharacters: clone(playthrough.activeCharacters),
    characterTemplates: clone(playthrough.characterTemplates),
    inventory: clone(playthrough.inventory),
    itemCatalog: clone(playthrough.itemCatalog),
    memoryEvents: cloneEventsWithoutEmbeddings(playthrough.memoryEvents),
    memoryLayers: layers
      ? {
          recent: cloneEventsWithoutEmbeddings(layers.recent),
          compressed: cloneEventsWithoutEmbeddings(layers.compressed),
        }
      : undefined,
    lorebookIds: clone(playthrough.lorebookIds),
    lorebookTimingStates: clone(playthrough.lorebookTimingStates),
    chapters: clone(playthrough.chapters ?? []),
    storyMetaSummaries: clone(playthrough.storyMetaSummaries ?? []),
    currentChapterStartedAtTurn: playthrough.currentChapterStartedAtTurn ?? 1,
  };
}

/**
 * Restores a playthrough's world state from a pre-turn snapshot, in place.
 * Snapshots hold no message content, so restoring never touches the message list.
 */
export function restoreSnapshotState(
  target: Playthrough,
  snapshot: TurnSnapshot | undefined,
): void {
  if (!snapshot) return;

  // Preserve live cached embeddings/provenance on surviving earlier-turn events
  // whose summaries have not changed (so Backfill work is not wiped by Retry/Truncate).
  const liveEmbeddingsById = new Map<
    string,
    { summary: string; embedding: number[]; embeddingModel?: string }
  >();
  for (const layer of [
    target.memoryLayers?.compressed ?? [],
    target.memoryLayers?.recent ?? [],
    target.memoryEvents ?? [],
  ]) {
    for (const ev of layer) {
      if (ev.embedding && ev.embedding.length > 0) {
        liveEmbeddingsById.set(ev.id, {
          summary: ev.summary,
          embedding: ev.embedding,
          ...(ev.embeddingModel ? { embeddingModel: ev.embeddingModel } : {}),
        });
      }
    }
  }

  target.turn = snapshot.turn;
  target.worldState = clone(snapshot.worldState);
  target.playerCharacter = clone(snapshot.playerCharacter);
  target.characters = clone(snapshot.characters);
  target.activeCharacters = clone(snapshot.activeCharacters);
  target.characterTemplates = clone(snapshot.characterTemplates);
  target.inventory = clone(snapshot.inventory);
  target.memoryEvents = clone(snapshot.memoryEvents);
  // memoryLayers were being captured by takeTurnSnapshot but never restored,
  // so a reverted branch kept the latest layers in its Journal. Restore them
  // (or reset to empty when restoring a pre-rotation snapshot whose layers were
  // undefined) so future rotated events never leak backwards (BUG-022).
  target.memoryLayers = snapshot.memoryLayers
    ? clone(snapshot.memoryLayers)
    : { recent: [], compressed: [] };

  // Re-attach preserved embeddings onto surviving restored events with matching summaries.
  if (liveEmbeddingsById.size > 0) {
    for (const layer of [
      target.memoryEvents,
      target.memoryLayers.recent,
      target.memoryLayers.compressed,
    ]) {
      for (const ev of layer) {
        const live = liveEmbeddingsById.get(ev.id);
        if (!live || live.summary !== ev.summary) continue;
        if (!ev.embedding || ev.embedding.length === 0 || ev.embeddingModel !== live.embeddingModel) {
          ev.embedding = [...live.embedding];
          if (live.embeddingModel) {
            ev.embeddingModel = live.embeddingModel;
          } else {
            delete ev.embeddingModel;
          }
        }
      }
    }
  }

  // Live Journal Context: keep `target.lorebookIds` (AI turns never mutate it,
  // so attaching a lorebook mid-story and clicking Retry must keep it attached),
  // and prune restored timing states against surviving attached lorebooks.
  if (snapshot.lorebookTimingStates) {
    const clonedTiming = clone(snapshot.lorebookTimingStates);
    const survivingIds = target.lorebookIds ?? [];
    const survivingSet = new Set(survivingIds);
    const detachedAnyBook = (snapshot.lorebookIds ?? []).some(
      (id) => !survivingSet.has(id),
    );
    const pruned = detachedAnyBook
      ? pruneLorebookTimingStates(clonedTiming, survivingIds)
      : Object.fromEntries(
          Object.entries(clonedTiming).filter(([key]) => {
            const sep = key.lastIndexOf(":");
            return sep <= 0 || survivingSet.has(key.slice(0, sep));
          }),
        );
    if (Object.keys(pruned).length > 0) {
      target.lorebookTimingStates = pruned;
    } else {
      delete target.lorebookTimingStates;
    }
  } else {
    delete target.lorebookTimingStates;
  }
  target.itemCatalog = snapshot.itemCatalog
    ? clone(snapshot.itemCatalog)
    : undefined;
  target.chapters = clone(snapshot.chapters ?? []);
  target.storyMetaSummaries = clone(snapshot.storyMetaSummaries ?? []);
  target.currentChapterStartedAtTurn =
    snapshot.currentChapterStartedAtTurn ?? 1;
}

/**
 * Ensures all chat messages have a valid `turn` field, backfilling based on sequence
 * if missing on legacy records.
 */
export function ensureMessageTurns(messages: ChatMessage[]): void {
  let currentTurn = 0;
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    if (typeof msg.turn === "number") {
      currentTurn = msg.turn;
    } else {
      if (msg.role === "user") {
        currentTurn += 1;
        msg.turn = currentTurn;
      } else if (msg.role === "assistant") {
        msg.turn = i === 0 && currentTurn === 0 ? 0 : currentTurn;
      } else {
        msg.turn = currentTurn;
      }
    }
  }
}

export function buildMockAssistantTurn(
  input: ParsedUserInput,
  state: Playthrough,
  choicesEnabled: boolean,
): AssistantTurn {
  const spoken =
    input.spokenText.length > 0 ? ` You said, "${input.spokenText[0]}"` : "";
  const narrative = `The room settles around your decision.${spoken} Mira watches you carefully, weighing whether your action was impulse or intent.`;

  return {
    narrative,
    choices: choicesEnabled
      ? [
          "Ask Mira what she wants",
          "Check your inventory",
          "Look around the room",
        ]
      : undefined,
    statePatch: {
      memoryEvents: [
        {
          type: "conversation",
          summary: `Player acted: ${input.raw.slice(0, 80)}`,
          importance: 1,
          tags: ["turn"],
        },
      ],
    },
  };
}
