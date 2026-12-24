/** Which image a playthrough card wears, and why.
 *
 *  The chain, highest priority first:
 *
 *    1. `manual`  — the player picked it in the gallery. A pointer whose file has since
 *                   disappeared falls through rather than rendering broken, so a stale
 *                   choice self-heals instead of blanking the card.
 *    2. `latest`  — the newest image the story has produced.
 *    3. `cast`    — a collage of the PRESENT cast's portraits (the same presence rule the
 *                   prompt builder uses: `activeCharacters`), capped.
 *    4. `null`    — nothing to show; the client renders the placeholder mark.
 *
 *  This lives outside `store.ts` on purpose: it needs the image store for the
 *  file-existence check, and `imageStore` already imports the store for its sweep, so a
 *  direct import there would close the cycle. `store.ts` takes the resolver as an injected
 *  option instead (see `PlaythroughSummaryOptions`).
 *
 *  Timeline-branch images are deliberately NOT a source: how a branch's media should behave
 *  is unresolved, and a branch is excluded from the library list anyway. */
import type { Playthrough, PlaythroughCoverView } from "../schemas";
import { imageFilePath } from "./imageStore";
import { resolveCharacterPortraits } from "./stores/characters";
import { resolveScenarioCover } from "./stores/scenarios";

/** How many present characters a collage tile grid holds before the rest are counted rather
 *  than drawn — a card is too small for readable art past four. */
export const COVER_COLLAGE_LIMIT = 4;

export type CoverResolverOptions = {
  /** Injectable seam: the content-addressed image directory. Every existence check goes
   *  through `imageFilePath`, so a malformed name can never reach the disk. */
  imagesDir: string;
  /** Playthroughs root directory (`data/playthroughs`) where per-playthrough `<id>/images/` folders live. */
  dataDir?: string;
  /** Injectable seam for the character library, where cast portraits live. Defaults to the
   *  real library directory. */
  charactersDir?: string;
  /** Injectable seam for the scenario library, where linked scenario covers live. Defaults
   *  to `SCENARIOS_DIR`. */
  scenariosDir?: string;
  /** Optional per-request cache mapping character template IDs to their resolved library
   *  portrait metadata (`null` = verified absent in library). Shared across batch listings
   *  so `charactersDir` is not redundantly re-scanned for the same templates. */
  libraryPortraitCache?: Map<
    string,
    { id: string; avatarUpdatedAt?: number } | null
  >;
  /** Optional per-request cache mapping scenario IDs to their resolved cover metadata
   *  (`null` = verified absent or artless in library). Shared across batch listings so
   *  `scenariosDir` is not redundantly re-scanned. */
  scenarioCoverCache?: Map<
    string,
    { id: string; name: string; avatarUpdatedAt?: number } | null
  >;
};

export function resolvePlaythroughCover(
  p: Playthrough,
  options: CoverResolverOptions,
): PlaythroughCoverView | null {
  const manualFile = p.cover?.file;
  if (
    manualFile &&
    imageFilePath(manualFile, options.imagesDir, options.dataDir, p.id)
  ) {
    return { source: "manual", file: manualFile };
  }

  // Newest non-hidden message that carries an image, taking its LAST image: variants are
  // ordered, so the last one is the most recent render. Hidden messages are skipped to stay
  // consistent with `visibleMessageCount` / `lastMessagePreview` in the same projection.
  for (let index = p.messages.length - 1; index >= 0; index -= 1) {
    const message = p.messages[index];
    if (message.hidden) continue;
    const images = message.images ?? [];
    for (let imageIndex = images.length - 1; imageIndex >= 0; imageIndex -= 1) {
      const file = images[imageIndex]?.file;
      if (file && imageFilePath(file, options.imagesDir, options.dataDir, p.id))
        return { source: "latest", file };
    }
  }

  const gallery = p.galleryImages ?? [];
  for (let index = gallery.length - 1; index >= 0; index -= 1) {
    const file = gallery[index]?.file;
    if (file && imageFilePath(file, options.imagesDir, options.dataDir, p.id)) {
      return { source: "latest", file };
    }
  }

  // Priority #3 (ADR-0004): Linked Scenario Card cover — rendered solo, never mixed into
  // the cast collage. Missing/deleted or artless scenarios fall through cleanly to Priority #4.
  const scenarioId = p.scenarioId?.trim();
  if (scenarioId) {
    let scenarioCover: {
      id: string;
      name: string;
      avatarUpdatedAt?: number;
    } | null;
    const cache = options.scenarioCoverCache;
    if (cache) {
      if (cache.has(scenarioId)) {
        scenarioCover = cache.get(scenarioId) ?? null;
      } else {
        scenarioCover = resolveScenarioCover(scenarioId, options.scenariosDir);
        cache.set(scenarioId, scenarioCover);
      }
    } else {
      scenarioCover = resolveScenarioCover(scenarioId, options.scenariosDir);
    }
    if (scenarioCover) {
      return {
        source: "scenario",
        scenario: scenarioCover,
      };
    }
  }

  // Cast order, not recency: a cover's job is recognition, and re-ordering it by who spoke
  // last would reshuffle the shelf mid-scene.
  // A playthrough-local `character.avatarFile` takes precedence over the global library portrait
  // so story-generated characters (and characters whose portrait evolved in play) appear in the collage.
  const activeSet = new Set(p.activeCharacters ?? []);
  const present = p.characters.filter((character) =>
    activeSet.has(character.id),
  );

  // Check playthrough-local `avatarFile` entries first so we never pay for a
  // synchronous character-library disk scan when every present character already
  // resolves locally (or has no `templateId`).
  type CastSlot =
    | {
        kind: "local";
        entry: { id: string; name: string; avatarFile: string };
      }
    | { kind: "library"; name: string; templateId: string };

  const slots: CastSlot[] = [];
  const neededTemplateIds: string[] = [];
  const seenTemplateIds = new Set<string>();

  for (const character of present) {
    if (
      character.avatarFile &&
      imageFilePath(
        character.avatarFile,
        options.imagesDir,
        options.dataDir,
        p.id,
      )
    ) {
      slots.push({
        kind: "local",
        entry: {
          id: character.templateId ?? character.id,
          name: character.name,
          avatarFile: character.avatarFile,
        },
      });
      continue;
    }
    if (character.templateId) {
      slots.push({
        kind: "library",
        name: character.name,
        templateId: character.templateId,
      });
      if (!seenTemplateIds.has(character.templateId)) {
        seenTemplateIds.add(character.templateId);
        neededTemplateIds.push(character.templateId);
      }
    }
  }

  const libraryPortraits = new Map<
    string,
    { id: string; avatarUpdatedAt?: number }
  >();
  if (neededTemplateIds.length > 0) {
    const cache = options.libraryPortraitCache;
    if (cache) {
      const uncachedIds = neededTemplateIds.filter((id) => !cache.has(id));
      if (uncachedIds.length > 0) {
        const fetched = new Map(
          resolveCharacterPortraits(uncachedIds, options.charactersDir).map(
            (entry) => [entry.id, entry],
          ),
        );
        for (const id of uncachedIds) {
          cache.set(id, fetched.get(id) ?? null);
        }
      }
      for (const id of neededTemplateIds) {
        const hit = cache.get(id);
        if (hit) libraryPortraits.set(id, hit);
      }
    } else {
      for (const entry of resolveCharacterPortraits(
        neededTemplateIds,
        options.charactersDir,
      )) {
        libraryPortraits.set(entry.id, entry);
      }
    }
  }

  const resolvedCast: Array<{
    id: string;
    name: string;
    avatarUpdatedAt?: number;
    avatarFile?: string;
  }> = [];

  for (const slot of slots) {
    if (slot.kind === "local") {
      resolvedCast.push(slot.entry);
      continue;
    }
    const libPortrait = libraryPortraits.get(slot.templateId);
    if (libPortrait) {
      resolvedCast.push({
        id: libPortrait.id,
        name: slot.name,
        ...(libPortrait.avatarUpdatedAt === undefined
          ? {}
          : { avatarUpdatedAt: libPortrait.avatarUpdatedAt }),
      });
    }
  }

  if (resolvedCast.length > 0) {
    return {
      source: "cast",
      characterCount: resolvedCast.length,
      characters: resolvedCast.slice(0, COVER_COLLAGE_LIMIT),
    };
  }

  return null;
}
