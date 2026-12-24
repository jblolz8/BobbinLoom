import {
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  statSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { Playthrough } from "../../schemas";
import {
  isBackupEntryName,
  isTempEntryName,
  readJsonFile,
} from "../persistence";

/** Ensure a store directory exists (no per-write stale-tmp sweep so active
 *  concurrent async writers never have in-flight .tmp.* files unlinked). */
export function ensureStoreDir(dir: string): void {
  mkdirSync(dir, { recursive: true });
}

export const PLAYTHROUGH_DRAFT_FILENAME = "draft.json";

/** True if any active *.json file in `folder` parses with the given id. */
export function folderContainsId(folder: string, id: string): boolean {
  let files: string[];
  try {
    files = readdirSync(folder).filter(
      (f) =>
        f.endsWith(".json") &&
        f !== PLAYTHROUGH_DRAFT_FILENAME &&
        !isBackupEntryName(f) &&
        !isTempEntryName(f),
    );
  } catch {
    return false;
  }
  return files.some((f) => {
    const r = readJsonFile(join(folder, f));
    return (
      r.ok &&
      typeof r.data === "object" &&
      r.data !== null &&
      (r.data as { id?: unknown }).id === id
    );
  });
}

/** Absolute path of the active subfolder whose files contain `id` (or null).
 *  Skips quarantined `.bak` / `.bak.<timestamp>` and temp folders so deleted records
 *  are never resolved back into live APIs. */
export function findFolderContainingId(dir: string, id: string): string | null {
  let folders: string[];
  try {
    folders = readdirSync(dir, { withFileTypes: true })
      .filter(
        (e) =>
          e.isDirectory() &&
          !isBackupEntryName(e.name) &&
          !isTempEntryName(e.name),
      )
      .map((e) => e.name)
      .sort();
  } catch {
    return null;
  }
  for (const folder of folders) {
    if (folderContainsId(join(dir, folder), id)) return join(dir, folder);
  }
  return null;
}

/**
 * True when `id` is a safe single-segment playthrough identifier (no empty/dot
 * segments, path separators, or NUL bytes).
 */
export function isValidPlaythroughId(id: string): boolean {
  if (!id || id === "." || id === "..") return false;
  if (id.includes("/") || id.includes("\\") || id.includes("\0")) return false;
  return true;
}

/**
 * True when `id` is a valid single-segment identifier AND `resolve(dir, id)`
 * stays strictly inside `resolve(dir)` (guards against traversal and Windows
 * drive-relative escapes).
 */
export function isSafePlaythroughId(dir: string, id: string): boolean {
  if (!isValidPlaythroughId(id)) return false;
  const base = resolve(dir);
  const target = resolve(base, id);
  const rel = relative(base, target);
  return (
    Boolean(rel) &&
    rel !== "." &&
    rel !== ".." &&
    !rel.startsWith("..") &&
    !isAbsolute(rel) &&
    !rel.includes("/") &&
    !rel.includes("\\")
  );
}

function assertSafePlaythroughId(dir: string, id: string): void {
  if (!isSafePlaythroughId(dir, id)) {
    throw new Error(`Invalid playthrough id: ${JSON.stringify(id)}`);
  }
}

export function playthroughFolderPath(dir: string, id: string): string {
  assertSafePlaythroughId(dir, id);
  return join(dir, id);
}

export function playthroughPath(dir: string, id: string): string {
  return join(playthroughFolderPath(dir, id), `${id}.json`);
}

export function playthroughDraftPath(dir: string, id: string): string {
  return join(playthroughFolderPath(dir, id), PLAYTHROUGH_DRAFT_FILENAME);
}

export function playthroughImagesDir(dir: string, id: string): string {
  return join(playthroughFolderPath(dir, id), "images");
}

export function legacyFlatPlaythroughPath(dir: string, id: string): string {
  assertSafePlaythroughId(dir, id);
  return join(dir, `${id}.json`);
}

/** Links `src` to `dest` via a zero-copy OS hardlink, falling back to `copyFileSync` across filesystems. */
export function linkOrCopyFile(src: string, dest: string): void {
  if (existsSync(dest)) return;
  mkdirSync(dirname(dest), { recursive: true });
  try {
    linkSync(src, dest);
  } catch {
    copyFileSync(src, dest);
  }
}

export function collectPlaythroughImageRefs(
  playthrough: Playthrough,
  options?: { includeCover?: boolean },
): Set<string> {
  const refs = new Set<string>();
  for (const message of playthrough.messages ?? []) {
    for (const image of message.images ?? []) {
      if (image?.file) refs.add(image.file);
    }
  }
  for (const galleryImg of playthrough.galleryImages ?? []) {
    if (galleryImg?.file) refs.add(galleryImg.file);
  }
  for (const char of playthrough.characters ?? []) {
    if (char.avatarFile) refs.add(char.avatarFile);
    for (const p of char.avatars ?? []) {
      if (p?.file) refs.add(p.file);
    }
  }
  for (const snap of Object.values(playthrough.snapshots ?? {})) {
    for (const char of snap?.characters ?? []) {
      if (char.avatarFile) refs.add(char.avatarFile);
      for (const p of char.avatars ?? []) {
        if (p?.file) refs.add(p.file);
      }
    }
  }
  for (const cand of playthrough.headSwipeState?.candidates ?? []) {
    for (const image of cand.message?.images ?? []) {
      if (image?.file) refs.add(image.file);
    }
    for (const char of [
      ...(cand.retroactiveDelta?.charactersAdded ?? []),
      ...(cand.retroactiveDelta?.charactersUpdated ?? []),
    ]) {
      if (char.avatarFile) refs.add(char.avatarFile);
      for (const p of char.avatars ?? []) {
        if (p?.file) refs.add(p.file);
      }
    }
  }
  if (options?.includeCover !== false && playthrough.cover?.file) {
    refs.add(playthrough.cover.file);
  }
  return refs;
}

export function syncPlaythroughImagesFromLegacyDir(
  dir: string,
  playthrough: Playthrough,
): void {
  const siblingImagesDir = join(dirname(dir), "images");
  try {
    if (!existsSync(siblingImagesDir) || !statSync(siblingImagesDir).isDirectory()) {
      return;
    }
  } catch {
    return;
  }
  const refs = collectPlaythroughImageRefs(playthrough);
  if (refs.size === 0) return;
  const targetDir = playthroughImagesDir(dir, playthrough.id);
  for (const file of refs) {
    const dest = join(targetDir, file);
    if (existsSync(dest)) continue;
    const src = join(siblingImagesDir, file);
    if (existsSync(src)) {
      try {
        linkOrCopyFile(src, dest);
      } catch {
        /* ignore best-effort legacy image migration */
      }
    }
  }
}

export function copyPlaythroughImages(
  dir: string,
  sourceId: string,
  target: Playthrough,
): void {
  const refs = collectPlaythroughImageRefs(target);
  if (refs.size === 0) return;
  const sourceDir = playthroughImagesDir(dir, sourceId);
  const targetDir = playthroughImagesDir(dir, target.id);
  const siblingImagesDir = join(dirname(dir), "images");
  for (const file of refs) {
    const dest = join(targetDir, file);
    if (existsSync(dest)) continue;
    const fromPlaythrough = join(sourceDir, file);
    if (existsSync(fromPlaythrough)) {
      try {
        linkOrCopyFile(fromPlaythrough, dest);
      } catch {
        /* ignore */
      }
      continue;
    }
    const fromLegacy = join(siblingImagesDir, file);
    if (existsSync(fromLegacy)) {
      try {
        linkOrCopyFile(fromLegacy, dest);
      } catch {
        /* ignore */
      }
    }
  }
}
