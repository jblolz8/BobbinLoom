import type { Playthrough } from "../schemas";

export interface RemapPlaythroughIdentityOptions {
  newId: string;
  newBranchId: string;
  /** Optional replacement display name (e.g. `"${name} (copy)"`). */
  newName?: string;
  /** Optional ISO timestamp applied to `createdAt` and `updatedAt`. */
  timestamp?: string;
  /** When false (default), clears `parentBranchId`, `rootPlaythroughId`,
   *  `isTimelineBranch`, and `createdFromTurn` so the remapped playthrough
   *  stands cleanly on its own. When true, relinks them using the supplied
   *  tree maps (`branchIdMap` / `rootPlaythroughId`). */
  preserveLineage?: boolean;
  /** Old branchId -> new branchId map used when `preserveLineage` is true. */
  branchIdMap?: ReadonlyMap<string, string>;
  /** Remapped root playthrough ID used when `preserveLineage` is true. */
  rootPlaythroughId?: string;
}

/**
 * Purely deep-clone a `Playthrough` and rewrite every internal `playthroughId`
 * and `branchId` reference — including `characters`, `memoryEvents`,
 * `memoryLayers.{recent,compressed}`, AND `snapshots[*]`.
 *
 * Shared by `duplicatePlaythroughRecord` and Playthrough Archive import so
 * clones and imported backups never collide with local IDs or leave stale
 * snapshot ownership behind.
 */
export function remapPlaythroughIdentity(
  original: Playthrough,
  options: RemapPlaythroughIdentityOptions,
): Playthrough {
  const clone = structuredClone(original);
  const { newId, newBranchId } = options;

  clone.id = newId;
  clone.branchId = newBranchId;
  if (options.newName !== undefined) {
    clone.name = options.newName;
  }

  if (options.preserveLineage) {
    if (clone.parentBranchId && options.branchIdMap) {
      const mappedParent = options.branchIdMap.get(clone.parentBranchId);
      if (mappedParent) {
        clone.parentBranchId = mappedParent;
      } else {
        delete clone.parentBranchId;
      }
    }
    if (options.rootPlaythroughId) {
      clone.rootPlaythroughId = options.rootPlaythroughId;
    } else if (clone.rootPlaythroughId === original.id) {
      clone.rootPlaythroughId = newId;
    }
  } else {
    delete clone.parentBranchId;
    delete clone.rootPlaythroughId;
    delete clone.isTimelineBranch;
    delete clone.createdFromTurn;
  }

  const rewriteCharacters = (chars: Playthrough["characters"] | undefined) => {
    for (const char of chars ?? []) {
      char.playthroughId = newId;
      char.branchId = newBranchId;
    }
  };
  const rewriteEvents = (events: Playthrough["memoryEvents"] | undefined) => {
    for (const event of events ?? []) {
      event.playthroughId = newId;
      event.branchId = newBranchId;
    }
  };

  rewriteCharacters(clone.characters);
  rewriteEvents(clone.memoryEvents);
  rewriteEvents(clone.memoryLayers?.recent);
  rewriteEvents(clone.memoryLayers?.compressed);

  if (clone.snapshots) {
    for (const snap of Object.values(clone.snapshots)) {
      if (!snap) continue;
      rewriteCharacters(snap.characters);
      rewriteEvents(snap.memoryEvents);
      rewriteEvents(snap.memoryLayers?.recent);
      rewriteEvents(snap.memoryLayers?.compressed);
    }
  }

  if (clone.headSwipeState) {
    for (const cand of clone.headSwipeState.candidates) {
      rewriteEvents(cand.newEventArtifacts);
      rewriteCharacters(cand.retroactiveDelta?.charactersAdded);
      rewriteCharacters(cand.retroactiveDelta?.charactersUpdated);
    }
  }

  if (options.timestamp) {
    clone.createdAt = options.timestamp;
    clone.updatedAt = options.timestamp;
  }

  return clone;
}

/**
 * Purely rewrite stored image filenames across messages, gallery images,
 * cover art, character avatars, and snapshots whenever an import re-hashes
 * or normalizes a filename.
 */
export function remapPlaythroughImageRefs(
  playthrough: Playthrough,
  fileMap: ReadonlyMap<string, string>,
): Playthrough {
  if (fileMap.size === 0) return playthrough;
  const mapFile = (file: string | undefined): string | undefined =>
    file ? (fileMap.get(file) ?? file) : file;

  const next = structuredClone(playthrough);
  for (const msg of next.messages ?? []) {
    for (const img of msg.images ?? []) {
      if (img?.file) img.file = mapFile(img.file)!;
    }
  }
  for (const g of next.galleryImages ?? []) {
    if (g?.file) g.file = mapFile(g.file)!;
  }
  for (const char of next.characters ?? []) {
    if (char.avatarFile) char.avatarFile = mapFile(char.avatarFile);
    for (const av of char.avatars ?? []) {
      if (av?.file) av.file = mapFile(av.file)!;
    }
  }
  for (const snap of Object.values(next.snapshots ?? {})) {
    for (const char of snap?.characters ?? []) {
      if (char.avatarFile) char.avatarFile = mapFile(char.avatarFile);
      for (const av of char.avatars ?? []) {
        if (av?.file) av.file = mapFile(av.file)!;
      }
    }
  }
  if (next.headSwipeState) {
    for (const cand of next.headSwipeState.candidates) {
      for (const img of cand.message.images ?? []) {
        if (img?.file) img.file = mapFile(img.file)!;
      }
      for (const char of [
        ...(cand.retroactiveDelta?.charactersAdded ?? []),
        ...(cand.retroactiveDelta?.charactersUpdated ?? []),
      ]) {
        if (char.avatarFile) char.avatarFile = mapFile(char.avatarFile);
        for (const av of char.avatars ?? []) {
          if (av?.file) av.file = mapFile(av.file)!;
        }
      }
    }
  }
  if (next.cover?.file) {
    next.cover.file = mapFile(next.cover.file)!;
  }
  return next;
}
