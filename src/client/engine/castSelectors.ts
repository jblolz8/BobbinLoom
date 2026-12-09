import {
  displayTitle,
  entryKind,
  filterLibraryEntries,
} from "../../engine/characterCards";
import type { CharacterInstance, CharacterTemplate } from "../../schemas";

export interface PartitionedCast {
  inScene: CharacterInstance[];
  offScreen: CharacterInstance[];
  detailed: CharacterInstance[];
  simple: CharacterInstance[];
}

/** Partition playthrough characters by presence (`inScene`/`offScreen`) and data tier (`detailed`/`simple`). */
export function partitionCast(
  characters: readonly CharacterInstance[],
  activeCharacters: readonly string[] | undefined,
): PartitionedCast {
  const activeSet = new Set(activeCharacters ?? []);
  const inScene: CharacterInstance[] = [];
  const offScreen: CharacterInstance[] = [];
  const detailed: CharacterInstance[] = [];
  const simple: CharacterInstance[] = [];

  for (const c of characters) {
    if (activeSet.has(c.id)) {
      inScene.push(c);
    } else {
      offScreen.push(c);
    }
    if (c.templateId) {
      detailed.push(c);
    } else {
      simple.push(c);
    }
  }

  return { inScene, offScreen, detailed, simple };
}

/**
 * Determine whether a playthrough character's embedded template snapshot differs
 * from the current version stored in the Character Library.
 */
export function isTemplateLibraryStale(
  character: CharacterInstance,
  playthroughTemplates: readonly CharacterTemplate[],
  libraryTemplates: readonly CharacterTemplate[],
): boolean {
  if (!character.templateId) return false;
  const embedded = playthroughTemplates.find(
    (t) => t.id === character.templateId,
  );
  if (!embedded) return false;
  const libraryRecord = libraryTemplates.find(
    (t) => t.id === character.templateId,
  );
  if (!libraryRecord) return false;
  return (
    JSON.stringify({
      content: embedded.content,
      summary: embedded.summary,
      startingClothing: embedded.startingClothing,
    }) !==
    JSON.stringify({
      content: libraryRecord.content,
      summary: libraryRecord.summary,
      startingClothing: libraryRecord.startingClothing,
    })
  );
}

/**
 * Filter Character Library entries eligible to be added mid-story:
 * excludes unconverted CCv2 cards (must be converted to BL first) and any
 * template already present in the playthrough's cast.
 */
export function getAddableLibraryTemplates(
  libraryTemplates: readonly CharacterTemplate[],
  playthroughCharacters: readonly CharacterInstance[],
  query = "",
): CharacterTemplate[] {
  const presentTemplateIds = new Set(
    playthroughCharacters
      .map((c) => c.templateId)
      .filter((id): id is string => Boolean(id)),
  );
  const eligible = libraryTemplates.filter(
    (t) => entryKind(t) !== "ccv2" && !presentTemplateIds.has(t.id),
  );
  const trimmed = query.trim();
  const filtered = trimmed ? filterLibraryEntries(eligible, trimmed) : eligible;
  return [...filtered].sort((a, b) =>
    displayTitle(a).localeCompare(displayTitle(b)),
  );
}
