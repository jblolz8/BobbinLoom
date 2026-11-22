import {
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  unlinkSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { basename, dirname, join } from "node:path";
import { z } from "zod";
import {
  atomicWriteFile,
  atomicWriteJson,
  cleanupStaleTmp,
  quarantineFile,
  readJsonFile,
  timestampSuffix,
} from "./persistence";
import { migratePlaythrough } from "./dataMigrations";
import { slugify, uniqueSlug } from "./slugs";
import {
  buildCharacterFamilyTree,
  displayTitle,
  normalizeCreator,
  normalizeTags,
} from "../engine/characterCards";
import { cleanTag } from "../engine/tagTaxonomy";
import {
  canonicalizePlaythroughTag,
  sortPlaythroughTags,
} from "../engine/playthroughTagTaxonomy";
import type { ParsedCard } from "./characterCards/parseCard";
import {
  createBlankPlaythrough,
  createInitialPlaythrough,
  createPlaythroughFromSeed,
  ensureMessageTurns,
  repairMemoryEventTurns,
  restoreSnapshotState,
} from "../engine/engine";
import { loadAppSettings, saveAppSettings } from "./appSettingsStore";
import { DEMO_TEMPLATE } from "../engine/demoData";
import type {
  CharacterFormat,
  CharacterTemplate,
  ImageGenerationSettings,
  LoadFailure,
  LorebookFile,
  LorebookSummary,
  PlayerPersona,
  Playthrough,
  PlaythroughBranchSummary,
  PlaythroughCoverView,
  PlaythroughListResponse,
  PlaythroughSummary,
  PromptModuleSet,
  PromptPreset,
  ScenarioSeed,
  TurnSnapshot,
} from "../schemas";
import {
  CharacterTemplateSchema,
  EMPTY_MODULE_SET,
  PlayerPersonaSchema,
  PlaythroughSchema,
} from "../schemas";

function ensureStoreDir(dir: string): void {
  mkdirSync(dir, { recursive: true });
  cleanupStaleTmp(dir);
}

/** Timestamped `.bak` rename of a directory (quarantine-style, never deletes). */
function quarantineFolder(dir: string): string | null {
  try {
    if (!existsSync(dir)) return null;
    const target = existsSync(dir + ".bak")
      ? `${dir}.bak.${timestampSuffix()}`
      : `${dir}.bak`;
    renameSync(dir, target);
    return target;
  } catch {
    return null;
  }
}

/** True if any active *.json file in `folder` parses with the given id. */
function folderContainsId(folder: string, id: string): boolean {
  let files: string[];
  try {
    files = readdirSync(folder).filter(
      (f) => f.endsWith(".json") && !isBackupEntryName(f) && !isTempEntryName(f),
    );
  } catch {
    return false;
  }
  return files.some((f) => {
    const r = readJsonFile(join(folder, f));
    return r.ok && (r.data as { id?: unknown }).id === id;
  });
}

/** Absolute path of the active subfolder whose files contain `id` (or null).
 *  Skips quarantined `.bak` / `.bak.<timestamp>` and temp folders so deleted records
 *  are never resolved back into live APIs. */
function findFolderContainingId(dir: string, id: string): string | null {
  let folders: string[];
  try {
    folders = readdirSync(dir, { withFileTypes: true })
      .filter(
        (e) =>
          e.isDirectory() &&
          !isBackupEntryName(e.name) &&
          !isTempEntryName(e.name),
      )
      .map((e) => e.name);
  } catch {
    return null;
  }
  for (const folder of folders) {
    if (folderContainsId(join(dir, folder), id)) return join(dir, folder);
  }
  return null;
}

export function playthroughFolderPath(dir: string, id: string): string {
  return join(dir, id);
}

export function playthroughPath(dir: string, id: string): string {
  return join(playthroughFolderPath(dir, id), `${id}.json`);
}

export function playthroughImagesDir(dir: string, id: string): string {
  return join(playthroughFolderPath(dir, id), "images");
}

function legacyFlatPlaythroughPath(dir: string, id: string): string {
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
  if (playthrough.cover?.file) refs.add(playthrough.cover.file);
  return refs;
}

function syncPlaythroughImagesFromLegacyDir(
  dir: string,
  playthrough: Playthrough,
): void {
  const refs = collectPlaythroughImageRefs(playthrough);
  if (refs.size === 0) return;
  const siblingImagesDir = join(dirname(dir), "images");
  try {
    if (!existsSync(siblingImagesDir) || !statSync(siblingImagesDir).isDirectory()) {
      return;
    }
  } catch {
    return;
  }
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

function copyPlaythroughImages(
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

export const PERSONAS_DIR = join(process.cwd(), "data", "personas");

// --- Preset helpers ---

export function loadDefaultPreset(): {
  id: string;
  name: string;
  modules: PromptModuleSet;
  characterFormat?: CharacterFormat;
} {
  // The single global prompt config is the source of truth, and it may carry
  // unsaved edits — so it wins. The named active preset's stored config is the
  // fallback for a fresh install whose config has not been seeded yet.
  const settings = loadAppSettings(join(process.cwd(), "data"));
  const activePresetId = settings.activePresetId ?? "default";
  const presets = readAllPresets();
  const named =
    presets.find((p) => p.id === activePresetId) ??
    presets.find((p) => p.id === "default");
  const live = settings.promptConfig;
  return {
    id: activePresetId,
    name: named?.name ?? "Default",
    modules: live?.modules ?? named?.modules ?? EMPTY_MODULE_SET,
    characterFormat: live?.characterFormat ?? named?.characterFormat,
  };
}

/** All presets from data/prompt-presets.json merged with data/user-prompt-presets.json ([] when missing or unreadable). */
function readAllPresets(): PromptPreset[] {
  const readList = (path: string): PromptPreset[] => {
    if (!existsSync(path)) return [];
    try {
      const parsed = JSON.parse(readFileSync(path, "utf8"));
      return Array.isArray(parsed) ? (parsed as PromptPreset[]) : [];
    } catch {
      return [];
    }
  };
  const shippedFile = readList(join(process.cwd(), "data", "prompt-presets.json"));
  const userPath = join(process.cwd(), "data", "user-prompt-presets.json");
  if (!existsSync(userPath)) return shippedFile;
  return [
    ...shippedFile.filter((p) => p.readonly),
    ...readList(userPath).map((p) => ({ ...p, readonly: false })),
  ];
}

/** Resolves the preset for a scenario-generation request: an explicit presetId wins;
 *  without one, the active preset (honoring settings.activePresetId) is used so its
 *  seed modules actually reach the Generate Scenario prompt. Returns null only when an
 *  explicit presetId is given but not found — the caller should 404. */
export function resolvePresetForGeneration(
  presetId: string | undefined,
): {
  id: string;
  name: string;
  modules: PromptModuleSet;
  characterFormat?: CharacterFormat;
} | null {
  if (presetId) {
    const found = readAllPresets().find((p) => p.id === presetId);
    return found
      ? {
          id: found.id,
          name: found.name,
          modules: found.modules,
          characterFormat: found.characterFormat,
        }
      : null;
  }
  return loadDefaultPreset();
}

// --- Persona CRUD (folder-per-entity: data/personas/<slug>/<slug>.json) ---

function personaFolderPath(dir: string, slug: string): string {
  return join(dir, slug);
}

function personaFilePath(dir: string, slug: string): string {
  return join(personaFolderPath(dir, slug), `${slug}.json`);
}

function personaSlugs(dir: string): Set<string> {
  try {
    return new Set(
      readdirSync(dir, { withFileTypes: true })
        .filter((e) => e.isDirectory() && !e.name.endsWith(".bak"))
        .map((e) => e.name),
    );
  } catch {
    return new Set();
  }
}

function movePersonaFolder(
  dir: string,
  oldSlug: string,
  newSlug: string,
): void {
  const from = personaFolderPath(dir, oldSlug);
  if (!existsSync(from)) return;
  const to = personaFolderPath(dir, newSlug);
  if (existsSync(to)) return;
  renameSync(from, to);
  const oldFile = join(to, `${oldSlug}.json`);
  if (existsSync(oldFile)) renameSync(oldFile, join(to, `${newSlug}.json`));
}

function settingsDirForPersonasDir(dir: string): string {
  return dir === PERSONAS_DIR ? join(process.cwd(), "data") : dir;
}

/** Write a persona into its home folder (found by id, else its name slug).
 *  On disk, only the shipped `persona_default` carries `isDefault: true` so
 *  changing the active default persona (stored in gitignored user-settings.json)
 *  never dirties committed persona seed files. */
function savePersona(
  persona: PlayerPersona,
  dir: string = PERSONAS_DIR,
  targetSlug?: string,
): void {
  const home = targetSlug
    ? personaFolderPath(dir, targetSlug)
    : (findFolderContainingId(dir, persona.id) ??
      personaFolderPath(dir, slugify(persona.name)));
  ensureStoreDir(home);
  const slug = basename(home);
  const onDisk: PlayerPersona = {
    ...persona,
    isDefault: persona.id === "persona_default",
  };
  atomicWriteJson(join(home, `${slug}.json`), onDisk);
}

/** Scan data/personas/<slug>/ — one PlayerPersona per folder, per-file validated. */
function loadPersonas(dir: string = PERSONAS_DIR): PlayerPersona[] {
  const slugs = [...personaSlugs(dir)].sort();
  const personas: PlayerPersona[] = [];
  for (const slug of slugs) {
    const file = personaFilePath(dir, slug);
    const result = readJsonFile(file);
    if (!result.ok) {
      const backupPath = quarantineFile(file, result.reason);
      console.error(
        `[store] persona ${slug} unreadable (${result.reason})${backupPath ? ` — quarantined to ${backupPath}` : ""}`,
      );
      continue;
    }
    const parsed = PlayerPersonaSchema.safeParse(result.data);
    if (!parsed.success) {
      const issues = parsed.error.issues
        .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
        .join("; ");
      const backupPath = quarantineFile(file, `invalid persona: ${issues}`);
      console.error(
        `[store] persona ${slug} failed validation${backupPath ? ` — quarantined to ${backupPath}` : ""}`,
      );
      continue;
    }
    personas.push(parsed.data);
  }

  if (personas.length === 0) return personas;

  const settings = loadAppSettings(settingsDirForPersonasDir(dir));
  const configuredId = settings.defaultPersonaId;
  const matchedConfigured = configuredId
    ? personas.find((p) => p.id === configuredId)
    : undefined;
  const legacyCustomDefault = personas.find(
    (p) => p.id !== "persona_default" && p.isDefault,
  );
  const resolvedDefaultId =
    matchedConfigured?.id ??
    legacyCustomDefault?.id ??
    personas.find((p) => p.isDefault)?.id ??
    personas[0].id;

  return personas.map((p) => ({
    ...p,
    isDefault: p.id === resolvedDefaultId,
  }));
}

export function loadDefaultPersona(): PlayerPersona {
  const personas = loadPersonas();
  if (personas.length === 0) {
    // Fallback — should never happen if data/personas ships correctly
    return {
      id: "persona_default",
      name: "John Bobbin",
      description: "A newcomer, ready for anything.",
      bodyType: "average",
      appearance: "Travel-worn clothes, alert posture.",
      initialClothing: [],
      isDefault: true,
    };
  }
  return personas.find((p) => p.isDefault) ?? personas[0];
}

export function getPersona(
  id: string,
  dir: string = PERSONAS_DIR,
): PlayerPersona | null {
  return loadPersonas(dir).find((p) => p.id === id) ?? null;
}

export function listPersonas(dir: string = PERSONAS_DIR): PlayerPersona[] {
  return loadPersonas(dir);
}

export function createPersonaRecord(
  name: string,
  cloneFromId?: string,
  dir: string = PERSONAS_DIR,
): PlayerPersona {
  const personas = loadPersonas(dir);
  const source = cloneFromId
    ? personas.find((p) => p.id === cloneFromId)
    : undefined;

  const existingIds = new Set(personas.map((p) => p.id));
  let candidateTimestamp = Date.now();
  while (existingIds.has(`persona_${candidateTimestamp}`)) {
    candidateTimestamp += 1;
  }

  const persona: PlayerPersona = {
    id: `persona_${candidateTimestamp}`,
    name,
    description: source?.description ?? "",
    bodyType: source?.bodyType ?? "",
    appearance: source?.appearance ?? "",
    initialClothing: source ? structuredClone(source.initialClothing) : [],
    isDefault: personas.length === 0,
  };

  const slug = uniqueSlug(slugify(name), personaSlugs(dir));
  ensureStoreDir(personaFolderPath(dir, slug));
  savePersona(persona, dir, slug);
  return loadPersonas(dir).find((p) => p.id === persona.id) ?? persona;
}

export function updatePersonaRecord(
  id: string,
  updates: Partial<PlayerPersona>,
  dir: string = PERSONAS_DIR,
): PlayerPersona | null {
  const personas = loadPersonas(dir);
  const index = personas.findIndex((p) => p.id === id);
  if (index === -1) return null;

  const current = personas[index];
  const updated = { ...current, ...updates, id: current.id };
  const folder = findFolderContainingId(dir, id);
  const oldSlug = folder ? basename(folder) : slugify(current.name);
  const newSlug = slugify(updated.name);
  if (
    updated.name !== current.name &&
    oldSlug !== newSlug &&
    id !== "persona_default"
  ) {
    const target = uniqueSlug(newSlug, personaSlugs(dir));
    movePersonaFolder(dir, oldSlug, target);
  }
  savePersona(updated, dir);
  return loadPersonas(dir).find((p) => p.id === id) ?? updated;
}

export function deletePersonaRecord(
  id: string,
  dir: string = PERSONAS_DIR,
): boolean {
  const personas = loadPersonas(dir);
  if (personas.length <= 1) return false;

  const index = personas.findIndex((p) => p.id === id);
  if (index === -1) return false;

  if (personas[index].isDefault) {
    const remaining = personas.filter((_, i) => i !== index);
    saveAppSettings(settingsDirForPersonasDir(dir), {
      defaultPersonaId: remaining[0].id,
    });
  }

  const folder = findFolderContainingId(dir, id);
  if (!folder) return false;
  const backup = quarantineFolder(folder);
  console.log(
    `[store] persona ${id} deleted — folder quarantined${backup ? ` to ${backup}` : ""}`,
  );
  return true;
}

export function setDefaultPersonaRecord(
  id: string,
  dir: string = PERSONAS_DIR,
): PlayerPersona | null {
  const personas = loadPersonas(dir);
  const target = personas.find((p) => p.id === id);
  if (!target) return null;

  saveAppSettings(settingsDirForPersonasDir(dir), {
    defaultPersonaId: id,
  });
  return { ...target, isDefault: true };
}

function personaPortraitFileFor(
  record: PlayerPersona,
  folder: string,
): string | null {
  if (record.customPortrait) {
    const file = join(folder, record.customPortrait);
    if (existsSync(file)) return file;
  }
  for (const ext of ["png", "jpg", "jpeg", "webp"]) {
    const candidate = join(folder, `portrait.${ext}`);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

export function getPersonaAvatarPath(
  id: string,
  typeOrDir?: "portrait" | "profile" | string,
  maybeDir?: string,
): string | null {
  const isType = typeOrDir === "portrait" || typeOrDir === "profile";
  const type: "portrait" | "profile" = isType
    ? (typeOrDir as "portrait" | "profile")
    : "portrait";
  const dir = isType
    ? (maybeDir ?? PERSONAS_DIR)
    : (typeOrDir ?? PERSONAS_DIR);

  const record = loadPersonas(dir).find((p) => p.id === id);
  if (!record) return null;
  const folder =
    findFolderContainingId(dir, id) ??
    personaFolderPath(dir, slugify(record.name));

  if (type === "profile") {
    if (record.profileImage) {
      const file = join(folder, record.profileImage);
      if (existsSync(file)) return file;
    }
    for (const ext of ["png", "jpg", "jpeg", "webp"]) {
      const candidate = join(folder, `profile.${ext}`);
      if (existsSync(candidate)) return candidate;
    }
    // Fall back to portrait if no dedicated profile exists
  }

  return personaPortraitFileFor(record, folder);
}

export function savePersonaAvatar(
  id: string,
  type: "portrait" | "profile",
  buffer: Buffer,
  ext: string = "png",
  dir: string = PERSONAS_DIR,
): PlayerPersona | null {
  const record = loadPersonas(dir).find((p) => p.id === id);
  if (!record) return null;
  const folder =
    findFolderContainingId(dir, id) ??
    personaFolderPath(dir, slugify(record.name));
  ensureStoreDir(folder);

  const cleanExt = ext.replace(/^\./, "").toLowerCase() || "png";
  const filename = `${type}.${cleanExt}`;
  for (const prevExt of ["png", "jpg", "jpeg", "webp"]) {
    if (prevExt === cleanExt) continue;
    const stale = join(folder, `${type}.${prevExt}`);
    if (existsSync(stale)) {
      try {
        unlinkSync(stale);
      } catch {
        /* ignore */
      }
    }
  }
  const filePath = join(folder, filename);
  atomicWriteFile(filePath, buffer);

  const now = Date.now();
  const updates: Partial<PlayerPersona> = {
    avatarUpdatedAt: now,
    ...(type === "portrait"
      ? { customPortrait: filename }
      : { profileImage: filename }),
  };
  return updatePersonaRecord(id, updates, dir);
}

export function removePersonaPortraitAvatar(
  id: string,
  dir: string = PERSONAS_DIR,
): PlayerPersona | null {
  const record = loadPersonas(dir).find((p) => p.id === id);
  if (!record) return null;
  const folder =
    findFolderContainingId(dir, id) ??
    personaFolderPath(dir, slugify(record.name));

  for (const ext of ["png", "jpg", "jpeg", "webp"]) {
    const candidate = join(folder, `portrait.${ext}`);
    if (existsSync(candidate)) {
      try {
        unlinkSync(candidate);
      } catch {
        /* ignore */
      }
    }
  }

  const updates: Partial<PlayerPersona> = {
    customPortrait: undefined,
    avatarUpdatedAt: Date.now(),
  };
  return updatePersonaRecord(id, updates, dir);
}

export function removePersonaProfileAvatar(
  id: string,
  dir: string = PERSONAS_DIR,
): PlayerPersona | null {
  const record = loadPersonas(dir).find((p) => p.id === id);
  if (!record) return null;
  const folder =
    findFolderContainingId(dir, id) ??
    personaFolderPath(dir, slugify(record.name));

  for (const ext of ["png", "jpg", "jpeg", "webp"]) {
    const candidate = join(folder, `profile.${ext}`);
    if (existsSync(candidate)) {
      try {
        unlinkSync(candidate);
      } catch {
        /* ignore */
      }
    }
  }

  const updates: Partial<PlayerPersona> = {
    profileImage: undefined,
    avatarUpdatedAt: Date.now(),
  };
  return updatePersonaRecord(id, updates, dir);
}

// --- Character template CRUD (folder-per-entity: data/characters/<slug>/<slug>.json, older versions <slug>.v<N>.json) ---
/** The character library's directory. Exported so a route can take it as an injectable
 *  seam (`charactersDir`), the same way it already takes `dataDir` / `imagesDir`: the
 *  playthrough list resolves a cast collage out of this library. */
export const CHARACTERS_DIR = join(process.cwd(), "data", "characters");

function characterFolderPath(dir: string, slug: string): string {
  return join(dir, slug);
}

/** The folder a character's own files live in (`<dir>/<slug>/`), or null when no record holds that id.
 *  Exported because the brainstorm session is stored BESIDE the record, inside its folder, so the two
 *  travel together. */
export function characterFolderForId(
  id: string,
  dir: string = CHARACTERS_DIR,
): string | null {
  return findFolderContainingId(dir, id);
}

function characterFilePath(
  dir: string,
  slug: string,
  version?: number,
): string {
  return version === undefined
    ? join(characterFolderPath(dir, slug), `${slug}.json`)
    : join(characterFolderPath(dir, slug), `${slug}.v${version}.json`);
}

function characterSlugs(dir: string): Set<string> {
  try {
    return new Set(
      readdirSync(dir, { withFileTypes: true })
        .filter((e) => e.isDirectory() && !e.name.endsWith(".bak"))
        .map((e) => e.name),
    );
  } catch {
    return new Set();
  }
}

/** Highest version among the JSON files in a character folder. `<slug>.json`
 *  holds the max-version template (its version is read from the file); older
 *  versions carry their version in the filename (`<slug>.v<N>.json`). */
function folderMaxVersion(dir: string, slug: string): number {
  const folderDir = characterFolderPath(dir, slug);
  let files: string[];
  try {
    files = readdirSync(folderDir).filter((f) => f.endsWith(".json"));
  } catch {
    return 0;
  }
  let max = 0;
  for (const f of files) {
    const m = f.match(/^.+\.v(\d+)\.json$/);
    if (m) {
      max = Math.max(max, parseInt(m[1], 10));
      continue;
    }
    const r = readJsonFile(join(folderDir, f));
    if (r.ok) {
      const v = (r.data as { version?: unknown }).version;
      if (typeof v === "number") max = Math.max(max, v);
    }
  }
  return max;
}

/** Move a character folder to a new slug, renaming its files to match. */
function moveCharacterFolder(
  dir: string,
  oldSlug: string,
  newSlug: string,
): void {
  const from = characterFolderPath(dir, oldSlug);
  if (!existsSync(from)) return;
  const to = characterFolderPath(dir, newSlug);
  if (existsSync(to)) return;
  renameSync(from, to);
  let files: string[];
  try {
    files = readdirSync(to).filter((f) => f.endsWith(".json"));
  } catch {
    return;
  }
  for (const f of files) {
    if (!f.startsWith(`${oldSlug}.`)) continue; // skip foreign files
    const m = f.match(/^(.+)\.v(\d+)\.json$/);
    if (m) {
      renameSync(join(to, f), join(to, `${newSlug}.v${m[2]}.json`));
    } else {
      // Rename only the slug prefix so .bl.json / .v<N>.json suffixes survive.
      renameSync(
        join(to, f),
        join(to, f.replace(new RegExp("^" + oldSlug), newSlug)),
      );
    }
  }
}

export function listCharacterTemplates(
  dir: string = CHARACTERS_DIR,
): CharacterTemplate[] {
  let folders: string[];
  try {
    folders = readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.endsWith(".bak"))
      .map((e) => e.name)
      .sort();
  } catch {
    return [DEMO_TEMPLATE]; // missing/unreadable library dir → demo fallback (preserve)
  }
  const templates: CharacterTemplate[] = [];
  for (const folder of folders) {
    const folderDir = join(dir, folder);
    let files: string[];
    try {
      files = readdirSync(folderDir)
        .filter((f) => f.endsWith(".json"))
        .sort();
    } catch {
      continue;
    }
    for (const file of files) {
      if (file.endsWith(".card.json")) continue; // raw CCv2 card sidecar (D17)
      const filePath = join(folderDir, file);
      const result = readJsonFile(filePath);
      if (!result.ok) {
        const backupPath = quarantineFile(filePath, result.reason);
        console.error(
          `[store] character file ${filePath} unreadable (${result.reason})${backupPath ? ` — quarantined to ${backupPath}` : ""}`,
        );
        continue;
      }
      const parsed = CharacterTemplateSchema.safeParse(result.data);
      if (!parsed.success) {
        const issues = parsed.error.issues
          .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
          .join("; ");
        const backupPath = quarantineFile(
          filePath,
          `invalid template: ${issues}`,
        );
        console.error(
          `[store] character file ${filePath} failed validation${backupPath ? ` — quarantined to ${backupPath}` : ""}`,
        );
        continue;
      }
      const template: CharacterTemplate = { ...parsed.data };
      if (!template.createdAt) {
        const m = template.id.match(/^char_(\d{10,13})$/);
        if (m) {
          const epoch = parseInt(m[1], 10);
          if (!isNaN(epoch) && epoch > 1000000000) {
            template.createdAt = new Date(epoch).toISOString();
          }
        }
        if (!template.createdAt) {
          try {
            const stat = statSync(filePath);
            template.createdAt =
              stat.birthtime && stat.birthtime.getTime() > 0
                ? stat.birthtime.toISOString()
                : stat.mtime.toISOString();
          } catch {
            /* ignore fallback */
          }
        }
      }
      if (!template.updatedAt) {
        if (template.avatarUpdatedAt) {
          try {
            template.updatedAt = new Date(
              template.avatarUpdatedAt,
            ).toISOString();
          } catch {
            /* ignore */
          }
        }
        if (!template.updatedAt) {
          try {
            const stat = statSync(filePath);
            template.updatedAt = stat.mtime
              ? stat.mtime.toISOString()
              : (template.createdAt ?? new Date().toISOString());
          } catch {
            template.updatedAt = template.createdAt ?? new Date().toISOString();
          }
        }
      }
      templates.push(template);
    }
  }
  return templates;
}

export function getCharacterTemplate(
  id: string,
  dir: string = CHARACTERS_DIR,
): CharacterTemplate | null {
  return listCharacterTemplates(dir).find((t) => t.id === id) ?? null;
}

/** The portrait file for a record inside its own folder, or null when there is none:
 *  custom portrait → `portrait.<ext>` → the CCv2 card PNG. ONE owner for that chain —
 *  the avatar route and the present-cast cover resolver both go through it, so "does
 *  this character have art" can never mean two different things. */
function portraitFileFor(
  record: CharacterTemplate,
  folder: string,
): string | null {
  if (record.customPortrait) {
    const file = join(folder, record.customPortrait);
    if (existsSync(file)) return file;
  }
  for (const ext of ["png", "jpg", "jpeg", "webp"]) {
    const candidate = join(folder, `portrait.${ext}`);
    if (existsSync(candidate)) return candidate;
  }

  const ref = record.cardRef;
  if (!ref || ref.kind !== "png") return null;
  const file = join(folder, ref.file);
  return existsSync(file) ? file : null;
}

export function getCharacterAvatarPath(
  id: string,
  typeOrDir?: "portrait" | "profile" | "original" | string,
  maybeDir?: string,
): string | null {
  const isType =
    typeOrDir === "portrait" ||
    typeOrDir === "profile" ||
    typeOrDir === "original";
  const type: "portrait" | "profile" | "original" = isType
    ? (typeOrDir as "portrait" | "profile" | "original")
    : "portrait";
  const dir = isType
    ? (maybeDir ?? CHARACTERS_DIR)
    : (typeOrDir ?? CHARACTERS_DIR);

  const record = listCharacterTemplates(dir).find((t) => t.id === id);
  if (!record) return null;
  const folder =
    findFolderContainingId(dir, id) ??
    characterFolderPath(dir, slugify(record.name));

  if (type === "original") {
    const ref = record.cardRef;
    if (!ref || ref.kind !== "png") return null;
    const file = join(folder, ref.file);
    return existsSync(file) ? file : null;
  }

  if (type === "profile") {
    if (record.profileImage) {
      const file = join(folder, record.profileImage);
      if (existsSync(file)) return file;
    }
    for (const ext of ["png", "jpg", "jpeg", "webp"]) {
      const candidate = join(folder, `profile.${ext}`);
      if (existsSync(candidate)) return candidate;
    }
    // Fall back to portrait if no dedicated profile exists
  }

  // Portrait (default or fallback from profile)
  return portraitFileFor(record, folder);
}

/** Which of the given character ids have portrait art in the library, in the order
 *  given. The library is read ONCE (not once per id), which is the whole reason this
 *  is not just `getCharacterAvatarPath` in a loop — that would re-list every character
 *  folder per lookup.
 *
 *  Ids with no art are dropped rather than special-cased: a character deleted from the
 *  library after being cast still has a template copy inside the playthrough, but the
 *  bytes live in the library folder, so there is nothing left to render. */
export function resolveCharacterPortraits(
  ids: string[],
  dir: string = CHARACTERS_DIR,
): { id: string; avatarUpdatedAt?: number }[] {
  if (ids.length === 0) return [];
  const byId = new Map(
    listCharacterTemplates(dir).map((template) => [template.id, template]),
  );
  const found: { id: string; avatarUpdatedAt?: number }[] = [];
  for (const id of ids) {
    const record = byId.get(id);
    if (!record) continue;
    // The normal case is the slug folder; a folder renamed by hand is the fallback, and
    // only then do we pay for a scan.
    const slugged = characterFolderPath(dir, slugify(record.name));
    const folder = existsSync(slugged)
      ? slugged
      : findFolderContainingId(dir, id);
    if (!folder) continue;
    if (!portraitFileFor(record, folder)) continue;
    found.push(
      record.avatarUpdatedAt === undefined
        ? { id }
        : { id, avatarUpdatedAt: record.avatarUpdatedAt },
    );
  }
  return found;
}

export function saveCharacterAvatar(
  id: string,
  type: "portrait" | "profile",
  buffer: Buffer,
  ext: string = "png",
  dir: string = CHARACTERS_DIR,
): CharacterTemplate | null {
  const record = listCharacterTemplates(dir).find((t) => t.id === id);
  if (!record) return null;
  const folder =
    findFolderContainingId(dir, id) ??
    characterFolderPath(dir, slugify(record.name));
  ensureStoreDir(folder);

  const cleanExt = ext.replace(/^\./, "").toLowerCase() || "png";
  const filename = `${type}.${cleanExt}`;
  const originalFile =
    record.cardRef?.kind === "png" ? record.cardRef.file : null;
  for (const prevExt of ["png", "jpg", "jpeg", "webp"]) {
    if (prevExt === cleanExt) continue;
    const stale = join(folder, `${type}.${prevExt}`);
    if (existsSync(stale) && basename(stale) !== originalFile) {
      try {
        unlinkSync(stale);
      } catch {
        /* ignore */
      }
    }
  }
  const filePath = join(folder, filename);
  atomicWriteFile(filePath, buffer);

  const now = Date.now();
  const updates: Partial<CharacterTemplate> = {
    avatarUpdatedAt: now,
    ...(type === "portrait"
      ? { customPortrait: filename }
      : { profileImage: filename }),
  };
  return updateCharacterTemplateRecord(id, updates, dir);
}

export function restoreCharacterOriginalAvatar(
  id: string,
  dir: string = CHARACTERS_DIR,
): CharacterTemplate | null {
  const record = listCharacterTemplates(dir).find((t) => t.id === id);
  if (!record) return null;
  const folder =
    findFolderContainingId(dir, id) ??
    characterFolderPath(dir, slugify(record.name));

  const originalFile =
    record.cardRef?.kind === "png" ? record.cardRef.file : null;
  for (const ext of ["png", "jpg", "jpeg", "webp"]) {
    const candidate = join(folder, `portrait.${ext}`);
    if (existsSync(candidate) && basename(candidate) !== originalFile) {
      try {
        unlinkSync(candidate);
      } catch {
        /* ignore */
      }
    }
  }

  const updates: Partial<CharacterTemplate> = {
    customPortrait: undefined,
    avatarUpdatedAt: Date.now(),
  };
  return updateCharacterTemplateRecord(id, updates, dir);
}

export function removeCharacterProfileAvatar(
  id: string,
  dir: string = CHARACTERS_DIR,
): CharacterTemplate | null {
  const record = listCharacterTemplates(dir).find((t) => t.id === id);
  if (!record) return null;
  const folder =
    findFolderContainingId(dir, id) ??
    characterFolderPath(dir, slugify(record.name));

  for (const ext of ["png", "jpg", "jpeg", "webp"]) {
    const candidate = join(folder, `profile.${ext}`);
    if (existsSync(candidate)) {
      try {
        unlinkSync(candidate);
      } catch {
        /* ignore */
      }
    }
  }

  const updates: Partial<CharacterTemplate> = {
    profileImage: undefined,
    avatarUpdatedAt: Date.now(),
  };
  return updateCharacterTemplateRecord(id, updates, dir);
}

export function createCharacterTemplateRecord(
  name: string,
  dir: string = CHARACTERS_DIR,
  title?: string,
): CharacterTemplate {
  const now = new Date().toISOString();
  const normalizedTitle = title?.trim() ? title.trim() : undefined;
  const template: CharacterTemplate = {
    id: `char_${Date.now()}`,
    name,
    ...(normalizedTitle ? { title: normalizedTitle } : {}),
    version: 1,
    summary: "",
    startingClothing: [],
    spec: "bobbinloom_chara",
    specVersion: "1.0",
    tags: [],
    extensions: {},
    content:
      "[Species]: (unknown)\\n[Gender]: (unknown)\\n\\n[Body]\\n(no details recorded yet)\\n\\n[Personality]\\n(no details recorded yet)\\n\\n[Communication]\\n(no details recorded yet)\\n\\n[Likes]\\n(not established)\\n\\n[Dislikes]\\n(not established)",
    createdAt: now,
    updatedAt: now,
  };
  const slug = uniqueSlug(slugify(displayTitle(template)), characterSlugs(dir));
  ensureStoreDir(characterFolderPath(dir, slug));
  atomicWriteJson(characterFilePath(dir, slug), template); // latest = <slug>.json
  return template;
}

export function updateCharacterTemplateRecord(
  id: string,
  updates: Partial<CharacterTemplate>,
  dir: string = CHARACTERS_DIR,
): CharacterTemplate | null {
  const templates = listCharacterTemplates(dir);
  const index = templates.findIndex((t) => t.id === id);
  if (index === -1) return null;
  const current = templates[index];
  const now = new Date().toISOString();
  const preserveCcv2Tags =
    current.format === "ccv2" &&
    updates.tags !== undefined &&
    current.ccv2Tags === undefined
      ? { ccv2Tags: current.tags }
      : {};

  let resolvedParentPatch: Partial<CharacterTemplate> = {};
  if ("parentId" in updates) {
    const rawParent = updates.parentId?.trim() || undefined;
    if (!rawParent || rawParent === id) {
      resolvedParentPatch = { parentId: undefined };
    } else {
      const fam = buildCharacterFamilyTree(id, templates);
      if (fam?.descendantIds.has(rawParent)) {
        // Prevent cycles: ignore attempt to set a descendant as parent
        resolvedParentPatch = { parentId: current.parentId };
      } else {
        resolvedParentPatch = { parentId: rawParent };
      }
    }
  }

  const normalizedUpdates: Partial<CharacterTemplate> = {
    ...updates,
    ...("title" in updates
      ? { title: updates.title?.trim() ? updates.title.trim() : undefined }
      : updates.name !== undefined &&
          current.title &&
          current.title.trim().toLowerCase() ===
            current.name.trim().toLowerCase()
        ? { title: updates.name.trim() }
        : {}),
    ...("creator" in updates
      ? { creator: updates.creator?.trim() ? updates.creator.trim() : undefined }
      : {}),
    ...("cardVersion" in updates
      ? {
          cardVersion: updates.cardVersion?.trim()
            ? updates.cardVersion.trim()
            : undefined,
        }
      : {}),
    ...resolvedParentPatch,
  };
  const updated: CharacterTemplate = {
    ...current,
    ...preserveCcv2Tags,
    ...normalizedUpdates,
    id,
    createdAt: current.createdAt ?? now,
    updatedAt: updates.updatedAt ?? now,
  };
  saveCharacterTemplateRecord(updated, dir);
  return updated;
}

/**
 * Cuts ties to the embedded original CCv2 source on a converted BL character card,
 * turning it into a pure BobbinLoom (`BL`) card while preserving its portrait art.
 */
export function detachCharacterCcv2Source(
  id: string,
  dir: string = CHARACTERS_DIR,
): CharacterTemplate | null {
  const templates = listCharacterTemplates(dir);
  const current = templates.find((t) => t.id === id);
  if (!current || current.format === "ccv2") return null;

  const folder =
    findFolderContainingId(dir, id) ??
    characterFolderPath(dir, slugify(displayTitle(current)));

  if (existsSync(folder)) {
    // If the card's portrait was still served from cardRef.file, promote it to portrait.png first
    if (current.cardRef?.kind === "png" && current.cardRef.file) {
      const srcPng = join(folder, current.cardRef.file);
      const hasDedicatedPortrait =
        Boolean(
          current.customPortrait &&
            existsSync(join(folder, current.customPortrait)),
        ) ||
        ["png", "jpg", "jpeg", "webp"].some((ext) =>
          existsSync(join(folder, `portrait.${ext}`)),
        );
      if (!hasDedicatedPortrait && existsSync(srcPng)) {
        try {
          copyFileSync(srcPng, join(folder, "portrait.png"));
        } catch {
          /* ignore */
        }
      }
      if (
        existsSync(srcPng) &&
        basename(srcPng) !== "portrait.png" &&
        basename(srcPng) !== current.customPortrait
      ) {
        try {
          unlinkSync(srcPng);
        } catch {
          /* ignore */
        }
      }
    } else if (current.cardRef?.kind === "json" && current.cardRef.file) {
      const srcJson = join(folder, current.cardRef.file);
      if (existsSync(srcJson)) {
        try {
          unlinkSync(srcJson);
        } catch {
          /* ignore */
        }
      }
    }
  }

  removeCharacterImportRecord(id, dir);

  const now = new Date().toISOString();
  const detached: CharacterTemplate = {
    ...current,
    format: undefined,
    cardRef: undefined,
    ccv2Content: undefined,
    ccv2CreatorNotes: undefined,
    ccv2Tags: undefined,
    avatarUpdatedAt: Date.now(),
    updatedAt: now,
  };
  saveCharacterTemplateRecord(detached, dir);
  return detached;
}

export function duplicateCharacterTemplateRecord(
  id: string,
  dir: string = CHARACTERS_DIR,
): CharacterTemplate | null {
  const templates = listCharacterTemplates(dir);
  const source = templates.find((t) => t.id === id);
  if (!source) return null;

  const sourceFolder = findFolderContainingId(dir, id);
  const now = new Date().toISOString();
  const variantTitle = `${displayTitle(source)} (Variant)`;
  const slug = uniqueSlug(slugify(variantTitle), characterSlugs(dir));
  const targetFolder = characterFolderPath(dir, slug);
  ensureStoreDir(targetFolder);

  const isSourcePureOrConvertedBl = source.format !== "ccv2";
  let copiedPortrait = false;

  // Copy portrait, profile, and (only for unconverted CCv2) original card sidecar files
  if (sourceFolder && existsSync(sourceFolder)) {
    for (const ext of ["png", "jpg", "jpeg", "webp"]) {
      for (const prefix of ["portrait", "profile"]) {
        const srcImg = join(sourceFolder, `${prefix}.${ext}`);
        if (existsSync(srcImg)) {
          try {
            copyFileSync(srcImg, join(targetFolder, `${prefix}.${ext}`));
            if (prefix === "portrait") copiedPortrait = true;
          } catch {
            /* ignore */
          }
        }
      }
    }
    if (source.cardRef?.file) {
      const srcCardFile = join(sourceFolder, source.cardRef.file);
      if (existsSync(srcCardFile)) {
        if (isSourcePureOrConvertedBl) {
          // Promote CCv2 PNG art to native portrait.png on the BL child variant
          if (!copiedPortrait && source.cardRef.kind === "png") {
            try {
              copyFileSync(srcCardFile, join(targetFolder, "portrait.png"));
            } catch {
              /* ignore */
            }
          }
        } else {
          try {
            copyFileSync(srcCardFile, join(targetFolder, source.cardRef.file));
          } catch {
            /* ignore */
          }
        }
      }
    }
  }

  const duplicated: CharacterTemplate = {
    ...structuredClone(source),
    id: `char_${Date.now()}_${randomUUID().slice(0, 6)}`,
    lineageId: undefined,
    parentId: source.id,
    version: 1,
    name: source.name,
    title: variantTitle,
    ...(isSourcePureOrConvertedBl
      ? {
          cardRef: undefined,
          ccv2Content: undefined,
          ccv2CreatorNotes: undefined,
          ccv2Tags: undefined,
        }
      : {}),
    createdAt: now,
    updatedAt: now,
  };

  const targetFile =
    duplicated.format === "ccv2"
      ? join(targetFolder, `${slug}.bl.json`)
      : characterFilePath(dir, slug);
  atomicWriteJson(targetFile, duplicated);
  return duplicated;
}

/** After a CCv2 card is converted to BL, the converted record is written to
 *  `<slug>.json` (via saveCharacterTemplateRecord), but the original import
 *  record at `<slug>.bl.json` (same id, still `format:"ccv2"`) would otherwise
 *  remain. That leaves two records for one card — making converted cards show
 *  "(2 versions)" and still display as CCv2 (the `.bl.json` sorts first).
 *  Remove the stale import record, keeping the raw original (.png/.card.json). */
export function removeCharacterImportRecord(
  id: string,
  dir: string = CHARACTERS_DIR,
): void {
  const folder = findFolderContainingId(dir, id);
  if (!folder) return;
  const slug = basename(folder);
  const importRecord = join(folder, `${slug}.bl.json`);
  if (!existsSync(importRecord)) return;
  const r = readJsonFile(importRecord);
  if (r.ok && (r.data as { id?: unknown }).id === id) {
    unlinkSync(importRecord);
    console.log(
      `[store] removed stale CCv2 import record ${importRecord} (id ${id})`,
    );
  }
}

export function deleteCharacterTemplateRecord(
  id: string,
  dir: string = CHARACTERS_DIR,
): boolean {
  const all = listCharacterTemplates(dir);
  const target = all.find((t) => t.id === id);
  if (!target) return false;
  const folder = findFolderContainingId(dir, id);
  if (!folder) return false;

  // Promote any direct children to target.parentId (or root) before deleting
  for (const child of all) {
    if (child.parentId === id && child.id !== id) {
      updateCharacterTemplateRecord(
        child.id,
        { parentId: target.parentId ?? "" },
        dir,
      );
    }
  }

  const backup = quarantineFolder(folder);
  console.log(
    `[store] character ${id} deleted — folder quarantined${backup ? ` to ${backup}` : ""}`,
  );
  return true;
}

/** Upsert — used by Save to Library + editor updates. Creates or updates by template id.
 *  Latest version of a folder lives at `<slug>.json`; older versions as `<slug>.v<N>.json`.
 *  Renames move the folder (id unchanged). */
export function saveCharacterTemplateRecord(
  template: CharacterTemplate,
  dir: string = CHARACTERS_DIR,
): CharacterTemplate {
  const templates = listCharacterTemplates(dir);
  const existing =
    templates.find((t) => t.id === template.id) ??
    (template.lineageId
      ? templates.find((t) => (t.lineageId ?? t.id) === template.lineageId)
      : undefined);
  const slugs = characterSlugs(dir);
  const desiredSlug = slugify(displayTitle(template));
  let slug: string;
  if (existing) {
    const existingFolder = findFolderContainingId(dir, existing.id);
    const currentSlug = existingFolder
      ? basename(existingFolder)
      : slugify(displayTitle(existing));
    const oldDesiredSlug = slugify(displayTitle(existing));
    if (desiredSlug !== oldDesiredSlug && desiredSlug !== currentSlug) {
      slug = uniqueSlug(desiredSlug, slugs);
      moveCharacterFolder(dir, currentSlug, slug);
    } else {
      slug = currentSlug;
    }
  } else {
    slug = uniqueSlug(desiredSlug, slugs);
  }
  ensureStoreDir(characterFolderPath(dir, slug));
  const now = new Date().toISOString();
  const recordToSave: CharacterTemplate = {
    ...template,
    ...("title" in template
      ? { title: template.title?.trim() ? template.title.trim() : undefined }
      : {}),
    ...("creator" in template
      ? {
          creator: template.creator?.trim()
            ? template.creator.trim()
            : undefined,
        }
      : {}),
    ...("cardVersion" in template
      ? {
          cardVersion: template.cardVersion?.trim()
            ? template.cardVersion.trim()
            : undefined,
        }
      : {}),
    createdAt: template.createdAt ?? existing?.createdAt ?? now,
    updatedAt: template.updatedAt ?? now,
  };
  const maxV = folderMaxVersion(dir, slug);
  const blImportPath = join(characterFolderPath(dir, slug), `${slug}.bl.json`);
  if (recordToSave.format === "ccv2" && existsSync(blImportPath)) {
    atomicWriteJson(blImportPath, recordToSave);
  } else if (recordToSave.version >= maxV) {
    // Latest lands at <slug>.json — demote the previous holder first.
    const latestPath = characterFilePath(dir, slug);
    if (existsSync(latestPath)) {
      const r = readJsonFile(latestPath);
      if (r.ok) {
        const oldV = (r.data as { version?: unknown }).version;
        if (typeof oldV === "number" && oldV < recordToSave.version) {
          renameSync(latestPath, characterFilePath(dir, slug, oldV));
        }
      }
    }
    atomicWriteJson(latestPath, recordToSave);
  } else {
    atomicWriteJson(
      characterFilePath(dir, slug, recordToSave.version),
      recordToSave,
    );
  }
  return recordToSave;
}

export interface ImportResult {
  record: CharacterTemplate;
  created: boolean;
}

/** Persist an imported CCv2 card: untouched original file + .bl.json record.
 *  Upserts when a record with the same name+creator exists (D11). */
export function importCharacterCard(
  card: ParsedCard,
  originalBytes: Buffer,
  kind: "png" | "json",
  dir: string = CHARACTERS_DIR,
): ImportResult {
  const existing = listCharacterTemplates(dir).find(
    (t) =>
      t.format === "ccv2" &&
      displayTitle(t) === card.name &&
      (t.creator ?? "") === normalizeCreator(card.creator),
  );
  let slug: string;
  if (existing) {
    const existingFolder = findFolderContainingId(dir, existing.id);
    slug = existingFolder
      ? basename(existingFolder)
      : slugify(displayTitle(existing));
  } else {
    slug = uniqueSlug(slugify(card.name), characterSlugs(dir));
    ensureStoreDir(characterFolderPath(dir, slug));
  }
  const folder = characterFolderPath(dir, slug);
  const originalFile = kind === "png" ? `${slug}.png` : `${slug}.card.json`;
  atomicWriteFile(join(folder, originalFile), originalBytes); // raw, untouched
  const now = new Date().toISOString();
  const record: CharacterTemplate = {
    id: existing?.id ?? `char_${Date.now()}`,
    name: card.name,
    version: 1,
    content: card.description,
    summary: "",
    startingClothing: [],
    spec: "bobbinloom_chara",
    specVersion: "1.0",
    title: card.name, // D16
    creatorNotes: card.creatorNotes,
    creator: normalizeCreator(card.creator), // D4
    tags: normalizeTags(card.tags), // D4
    extensions: {},
    format: "ccv2",
    cardRef: { file: originalFile, kind },
    cardVersion: card.characterVersion.trim() || undefined,
    scenario: card.scenario || undefined, // D7
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
  atomicWriteJson(join(folder, `${slug}.bl.json`), record);
  return { record, created: !existing };
}

/** Resolve castIds against the LIBRARY (CHARACTERS_DIR). Unknown ids are skipped; CCv2
 *  records are excluded. Undefined = no picker involvement (engine default applies).
 *  `dir` overrides the characters dir for hermetic tests ONLY — production callers
 *  must NOT pass their playthroughs dir here (it differs from CHARACTERS_DIR). */
export function resolveCast(
  castIds?: string[],
  dir: string = CHARACTERS_DIR,
): CharacterTemplate[] | undefined {
  if (!castIds) return undefined;
  const library = listCharacterTemplates(dir);
  return castIds
    .map((id) => library.find((t) => t.id === id))
    .filter(
      (t): t is CharacterTemplate => t !== undefined && t.format !== "ccv2",
    );
}

export function createBlankPlaythroughRecord(
  dir: string,
  name: string,
  personaId?: string,
  castIds: string[] = [],
  lorebookIds?: string[],
  scenarioDescription?: string,
): Playthrough {
  const persona = personaId
    ? (getPersona(personaId) ?? loadDefaultPersona())
    : loadDefaultPersona();
  const cast = resolveCast(castIds) ?? [];
  const playthrough = createBlankPlaythrough(name, persona, cast);
  if (lorebookIds) playthrough.lorebookIds = lorebookIds;
  if (scenarioDescription)
    playthrough.scenarioDescription = scenarioDescription;
  if (personaId) playthrough.personaId = personaId;
  if (castIds.length > 0) playthrough.initialCastIds = castIds;
  updatePlaythroughRecord(dir, playthrough);
  return playthrough;
}

export function createPlaythroughRecord(
  dir: string,
  name: string,
  personaId?: string,
  castIds?: string[],
  lorebookIds?: string[],
  scenarioDescription?: string,
): Playthrough {
  const persona = personaId
    ? (getPersona(personaId) ?? loadDefaultPersona())
    : loadDefaultPersona();
  const cast = resolveCast(castIds);
  const playthrough = createInitialPlaythrough(name, persona, cast);
  if (lorebookIds) playthrough.lorebookIds = lorebookIds;
  if (scenarioDescription)
    playthrough.scenarioDescription = scenarioDescription;
  if (personaId) playthrough.personaId = personaId;
  if (castIds && castIds.length > 0) playthrough.initialCastIds = castIds;
  updatePlaythroughRecord(dir, playthrough);
  return playthrough;
}

/**
 * Builds a playthrough in memory from an AI-generated scenario seed.
 * Deliberately does NOT persist — the /api/playthroughs/generate route runs
 * the opening turn first and only writes the record once that succeeds, so a
 * failed opening turn can never leave an orphaned seed-only playthrough on disk.
 */
export function createPlaythroughFromSeedRecord(
  dir: string,
  name: string,
  seed: ScenarioSeed,
  personaId?: string,
  castIds?: string[],
  lorebookIds?: string[],
  scenarioDescription?: string,
  includeOpening = true,
  allowAdditionalCharacters = true,
): Playthrough {
  const persona = personaId
    ? (getPersona(personaId) ?? loadDefaultPersona())
    : loadDefaultPersona();
  const playthrough = createPlaythroughFromSeed(
    name,
    seed,
    persona,
    resolveCast(castIds),
    includeOpening,
    allowAdditionalCharacters,
  );
  if (lorebookIds) playthrough.lorebookIds = lorebookIds;
  if (scenarioDescription)
    playthrough.scenarioDescription = scenarioDescription;
  if (personaId) playthrough.personaId = personaId;
  if (castIds && castIds.length > 0) playthrough.initialCastIds = castIds;
  return playthrough;
}

export function getPlaythroughRecord(
  dir: string,
  id: string,
): Playthrough | null {
  const folderFilePath = playthroughPath(dir, id);
  const legacyPath = legacyFlatPlaythroughPath(dir, id);
  const path = existsSync(folderFilePath)
    ? folderFilePath
    : existsSync(legacyPath)
      ? legacyPath
      : folderFilePath;
  const isLegacyFlat = path === legacyPath;

  const result = readJsonFile(path);
  if (!result.ok) {
    if (result.reason !== "missing") {
      // Unparseable JSON → quarantine + report (tier-2 contract; route 404s)
      const backupPath = quarantineFile(path, result.reason);
      console.error(
        `[store] playthrough ${id} unreadable (${result.reason})${backupPath ? ` — quarantined to ${backupPath}` : ""}`,
      );
    }
    return null;
  }
  const migrated = migratePlaythrough(result.data);
  if (!migrated.ok) {
    const backupPath = quarantineFile(path, migrated.reason);
    console.error(
      `[store] playthrough ${id} failed validation (${migrated.reason})${backupPath ? ` — quarantined to ${backupPath}` : ""}`,
    );
    return null;
  }
  const data = migrated.data;
  const repaired = repairMemoryEventTurns(data);
  if (repaired || isLegacyFlat) {
    updatePlaythroughRecord(dir, data);
    if (isLegacyFlat && existsSync(legacyPath)) {
      try {
        unlinkSync(legacyPath);
      } catch {
        /* ignore */
      }
    }
  } else {
    syncPlaythroughImagesFromLegacyDir(dir, data);
  }
  return data;
}

export function updatePlaythroughRecord(
  dir: string,
  playthrough: Playthrough,
): void {
  invalidatePlaythroughCache();
  // Validate-on-write canary (decision 6): never persist an invalid playthrough.
  const parsed = PlaythroughSchema.safeParse(playthrough);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
      .join("; ");
    throw new Error(
      `refusing to persist invalid playthrough ${playthrough.id}: ${issues}`,
    );
  }
  const folder = playthroughFolderPath(dir, playthrough.id);
  ensureStoreDir(folder);
  // Write the ORIGINAL in-memory object (not the parsed copy).
  atomicWriteJson(playthroughPath(dir, playthrough.id), playthrough);
  const legacyPath = legacyFlatPlaythroughPath(dir, playthrough.id);
  if (existsSync(legacyPath)) {
    try {
      unlinkSync(legacyPath);
    } catch {
      /* ignore */
    }
  }
  syncPlaythroughImagesFromLegacyDir(dir, playthrough);
}

function removeSinglePlaythroughFiles(dir: string, id: string): boolean {
  const folder = playthroughFolderPath(dir, id);
  const filePath = playthroughPath(dir, id);
  const legacyPath = legacyFlatPlaythroughPath(dir, id);
  const hasFolderRecord = existsSync(filePath) || existsSync(folder);
  const hasLegacyRecord = existsSync(legacyPath);
  if (!hasFolderRecord && !hasLegacyRecord) return false;
  if (hasFolderRecord) {
    rmSync(folder, { recursive: true, force: true });
  }
  if (hasLegacyRecord) {
    try {
      unlinkSync(legacyPath);
    } catch {
      /* ignore */
    }
  }
  return true;
}

export function deletePlaythroughRecord(
  dir: string,
  id: string,
  options?: { deleteBranches?: boolean },
): boolean {
  invalidatePlaythroughCache();
  const target = getPlaythroughRecord(dir, id);
  if (!target) {
    return removeSinglePlaythroughFiles(dir, id);
  }

  const { playthroughs: all } = readAllPlaythroughRecords(dir);
  const rootId = target.rootPlaythroughId ?? target.id;
  const familyMembers = all.filter(
    (p) =>
      p.id !== target.id &&
      ((p.rootPlaythroughId ?? p.id) === rootId ||
        (Boolean(target.branchId) && p.parentBranchId === target.branchId)),
  );

  if (options?.deleteBranches && familyMembers.length > 0) {
    for (const member of familyMembers) {
      removeSinglePlaythroughFiles(dir, member.id);
    }
    const deleted = removeSinglePlaythroughFiles(dir, id);
    invalidatePlaythroughCache();
    return deleted;
  }

  if (familyMembers.length > 0) {
    const isRoot = !target.rootPlaythroughId || target.rootPlaythroughId === target.id;
    if (isRoot) {
      // Promote the earliest child branch to become the new Root Playthrough
      const sortedChildren = [...familyMembers].sort((a, b) => {
        const aTurn = a.createdFromTurn ?? 0;
        const bTurn = b.createdFromTurn ?? 0;
        if (aTurn !== bTurn) return aTurn - bTurn;
        return a.createdAt.localeCompare(b.createdAt);
      });
      const newRoot = sortedChildren[0];
      newRoot.isTimelineBranch = false;
      delete newRoot.rootPlaythroughId;
      delete newRoot.parentBranchId;
      delete newRoot.createdFromTurn;
      updatePlaythroughRecord(dir, newRoot);

      for (const other of sortedChildren.slice(1)) {
        other.rootPlaythroughId = newRoot.id;
        if (!other.parentBranchId || other.parentBranchId === target.branchId) {
          other.parentBranchId = newRoot.branchId;
        }
        updatePlaythroughRecord(dir, other);
      }
    } else {
      // Re-parent direct children of an intermediate branch to its own parent
      for (const member of familyMembers) {
        if (member.parentBranchId === target.branchId) {
          member.parentBranchId = target.parentBranchId;
          updatePlaythroughRecord(dir, member);
        }
      }
    }
  }

  const deleted = removeSinglePlaythroughFiles(dir, id);
  invalidatePlaythroughCache();
  return deleted;
}

export function renamePlaythroughRecord(
  dir: string,
  id: string,
  name: string,
): Playthrough | null {
  const playthrough = getPlaythroughRecord(dir, id);
  if (!playthrough) return null;
  playthrough.name = name;
  playthrough.updatedAt = new Date().toISOString();
  updatePlaythroughRecord(dir, playthrough);
  return playthrough;
}

/** Set or clear a playthrough's manual cover. `null` clears it, which hands the card back
 *  to the automatic chain (latest image → present cast → placeholder).
 *
 *  Deliberately does NOT touch `updatedAt`, unlike `renamePlaythroughRecord`: art is not
 *  story activity, and the library is sorted by `updatedAt` desc — bumping it would
 *  reorder the shelf and claim the story moved when nothing happened.
 *
 *  The `file` is not validated here; the route checks it against the image store before
 *  calling, because that check needs the image store this module is on the far side of. */
export function setPlaythroughCoverRecord(
  dir: string,
  id: string,
  cover: { file: string } | null,
): Playthrough | null {
  const playthrough = getPlaythroughRecord(dir, id);
  if (!playthrough) return null;
  if (cover === null) {
    delete playthrough.cover;
  } else {
    playthrough.cover = {
      file: cover.file,
      updatedAt: new Date().toISOString(),
    };
  }
  updatePlaythroughRecord(dir, playthrough);
  return playthrough;
}

/** Update a playthrough's tags without bumping `updatedAt` (tag organization is metadata,
 *  not story activity, so editing tags does not reorder the shelf). */
export function setPlaythroughTagsRecord(
  dir: string,
  id: string,
  tags: string[],
): Playthrough | null {
  const playthrough = getPlaythroughRecord(dir, id);
  if (!playthrough) return null;
  playthrough.tags = sortPlaythroughTags(tags);
  updatePlaythroughRecord(dir, playthrough);
  return playthrough;
}

/**
 * Deep-clone an existing playthrough into a new file with a fresh id.
 * Everything is copied — messages, snapshots, chapters, world state — so the
 * duplicate is an exact checkpoint the player can branch from. The name gets
 * a " (copy)" suffix to make it distinguishable in the save/load list.
 */
export function duplicatePlaythroughRecord(
  dir: string,
  id: string,
): Playthrough | null {
  const original = getPlaythroughRecord(dir, id);
  if (!original) return null;

  const clone = structuredClone(original);
  const newPlaythroughId = `play_${randomUUID()}`;
  const newBranchId = `branch_${randomUUID()}`;
  clone.id = newPlaythroughId;
  clone.branchId = newBranchId;
  delete clone.parentBranchId;
  delete clone.rootPlaythroughId;
  delete clone.isTimelineBranch;
  delete clone.createdFromTurn;
  clone.name = `${original.name} (copy)`;
  for (const char of clone.characters) {
    char.playthroughId = newPlaythroughId;
    char.branchId = newBranchId;
  }
  for (const event of clone.memoryEvents) {
    event.playthroughId = newPlaythroughId;
    event.branchId = newBranchId;
  }
  for (const layer of clone.memoryLayers?.recent ?? []) {
    layer.playthroughId = newPlaythroughId;
    layer.branchId = newBranchId;
  }
  for (const layer of clone.memoryLayers?.compressed ?? []) {
    layer.playthroughId = newPlaythroughId;
    layer.branchId = newBranchId;
  }
  const now = new Date().toISOString();
  clone.createdAt = now;
  clone.updatedAt = now;

  updatePlaythroughRecord(dir, clone);
  copyPlaythroughImages(dir, original.id, clone);
  return clone;
}

/**
 * Creates a new playthrough branch originating from a specific message in the chat log.
 * - Truncates messages and memory events to the target message.
 * - Restores the world state (characters, inventory, flags, quests, etc.)
 *   from the pre-turn snapshot right after the target message.
 * - Generates a new playthrough id and branchId, links parentBranchId and createdFromTurn.
 * - Leaves the original playthrough completely untouched.
 */
export function branchPlaythroughRecord(
  dir: string,
  id: string,
  messageId: string,
  branchName?: string,
  asStandalone = false,
): Playthrough | null {
  const original = getPlaythroughRecord(dir, id);
  if (!original) return null;

  ensureMessageTurns(original.messages);

  const messageIndex = original.messages.findIndex((m) => m.id === messageId);
  if (messageIndex === -1) return null;

  const targetMessage = original.messages[messageIndex];
  const clone = structuredClone(original);

  const newPlaythroughId = `play_${randomUUID()}`;
  const newBranchId = `branch_${randomUUID()}`;

  // Keep messages up to and including targetMessage
  const keptMessages = clone.messages.slice(0, messageIndex + 1);
  const droppedMessages = clone.messages.slice(messageIndex + 1);

  // If there are dropped messages, the snapshot of the first assistant message
  // in the dropped block holds the pre-turn world state right after the kept block.
  const nextAssistant = droppedMessages.find((m) => m.role === "assistant");
  let snapshotToRestore = nextAssistant
    ? clone.snapshots?.[nextAssistant.id]
    : undefined;

  // Fallback: if that exact checkpoint is missing (dropped by an earlier
  // truncate/retry, or a legacy record), walk back through every snapshot to the
  // nearest one whose captured turn is at or before the branch point. This
  // guarantees the branch reverts to a real historical checkpoint instead of
  // silently keeping the latest world state (which left Player/Chars/Journal
  // ahead of the truncated chat). Snapshot keys may be assistant message ids or
  // legacy turn strings, so we match on the snapshot's captured turn value, not
  // its key.
  if (!snapshotToRestore && typeof targetMessage.turn === "number") {
    let bestTurn = -1;
    for (const snap of Object.values(clone.snapshots ?? {})) {
      if (snap.turn <= targetMessage.turn && snap.turn > bestTurn) {
        bestTurn = snap.turn;
        snapshotToRestore = snap;
      }
    }
  }

  if (snapshotToRestore) {
    restoreSnapshotState(clone, snapshotToRestore);
  } else if (
    droppedMessages.length === 0 &&
    typeof targetMessage.turn === "number"
  ) {
    // Nothing was dropped — the live world state already matches the branch
    // point; only the turn counter needs to reflect it.
    clone.turn = targetMessage.turn;
  }
  // (else: dropped messages but no snapshot at or before the branch point —
  // the historical state cannot be reconstructed, so the branch keeps its latest
  // consistent world value rather than lying about the turn counter. This is a
  // genuine data gap (e.g. a brand-new/truncated record with no checkpoints),
  // not a silent corruption.)

  clone.id = newPlaythroughId;
  clone.branchId = newBranchId;
  clone.parentBranchId = original.branchId;
  clone.rootPlaythroughId = original.rootPlaythroughId ?? original.id;
  clone.isTimelineBranch = !asStandalone;
  clone.createdFromTurn = targetMessage.turn ?? clone.turn;
  clone.name =
    branchName?.trim() || `${original.name} (Branch T${clone.createdFromTurn})`;
  clone.messages = keptMessages;

  // Memory events/layers are restored by restoreSnapshotState (which now copies
  // memoryLayers from the snapshot), so no turn-based filtering is needed here.

  // Update playthroughId and branchId on characters and memory events
  for (const char of clone.characters) {
    char.playthroughId = newPlaythroughId;
    char.branchId = newBranchId;
  }
  for (const event of clone.memoryEvents) {
    event.playthroughId = newPlaythroughId;
    event.branchId = newBranchId;
  }
  for (const layer of clone.memoryLayers?.recent ?? []) {
    layer.playthroughId = newPlaythroughId;
    layer.branchId = newBranchId;
  }
  for (const layer of clone.memoryLayers?.compressed ?? []) {
    layer.playthroughId = newPlaythroughId;
    layer.branchId = newBranchId;
  }

  // Drop snapshots belonging to messages that no longer exist in this branch
  const liveMessageIds = new Set(clone.messages.map((m) => m.id));
  clone.snapshots = Object.fromEntries(
    Object.entries(clone.snapshots ?? {}).filter(([msgId]) =>
      liveMessageIds.has(msgId),
    ),
  );

  const now = new Date().toISOString();
  clone.createdAt = now;
  clone.updatedAt = now;

  updatePlaythroughRecord(dir, clone);
  copyPlaythroughImages(dir, original.id, clone);
  return clone;
}

export function listPlaythroughTimelines(
  dir: string,
  id: string,
): Playthrough[] {
  const current = getPlaythroughRecord(dir, id);
  if (!current) return [];
  const rootId = current.rootPlaythroughId ?? current.id;

  const all = listPlaythroughRecords(dir, {
    includeTimelineBranches: true,
  }).playthroughs;
  return all.filter(
    (p) => (p.rootPlaythroughId ?? p.id) === rootId || p.id === rootId,
  );
}

export function promotePlaythroughBranchRecord(
  dir: string,
  id: string,
): Playthrough | null {
  const playthrough = getPlaythroughRecord(dir, id);
  if (!playthrough) return null;
  playthrough.isTimelineBranch = false;
  playthrough.updatedAt = new Date().toISOString();
  updatePlaythroughRecord(dir, playthrough);
  return playthrough;
}

/** Full-document read result. Server-internal by design: it has no schema in `schemas/index.ts`
 *  because it never crosses the wire — the list route ships `listPlaythroughSummaries`. */
export type PlaythroughRecordList = {
  playthroughs: Playthrough[];
  failures: LoadFailure[];
};

let playthroughRecordsCache: PlaythroughRecordList | null = null;
let playthroughRecordsCacheDir: string | null = null;

export function invalidatePlaythroughCache() {
  playthroughRecordsCache = null;
  playthroughRecordsCacheDir = null;
}

/** Reads EVERY playthrough file, migrating each one, sorted newest-first.
 *
 *  Every reader below goes through here, so the per-file try/catch, the quarantine of an
 *  unreadable file and the best-effort failure naming exist once: one corrupt file must NOT brick
 *  the whole list. Synchronous by design (all callers are route handlers); it costs ~50 ms for
 *  eight real documents, which is why the LIST route ships a projection rather than whole
 *  documents — parses stay, bytes on the wire do not. */
function readAllPlaythroughRecords(dir: string): PlaythroughRecordList {
  if (playthroughRecordsCache && playthroughRecordsCacheDir === dir) {
    return playthroughRecordsCache;
  }
  ensureStoreDir(dir);
  const playthroughs: Playthrough[] = [];
  const failures: LoadFailure[] = [];
  const loadedIds = new Set<string>();

  function loadAndQuarantineOnFailure(
    id: string,
    path: string,
    migrateFlatFile: boolean,
  ) {
    try {
      const result = readJsonFile(path);
      if (!result.ok) throw new Error(result.reason);
      const migrated = migratePlaythrough(result.data);
      if (!migrated.ok) throw new Error(migrated.reason);
      const data = migrated.data;
      if (migrateFlatFile) {
        const folder = playthroughFolderPath(dir, data.id);
        ensureStoreDir(folder);
        atomicWriteJson(playthroughPath(dir, data.id), data);
        try {
          unlinkSync(path);
        } catch {
          /* ignore */
        }
      }
      syncPlaythroughImagesFromLegacyDir(dir, data);
      playthroughs.push(data);
      loadedIds.add(data.id);
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      // Best-effort name from the raw file BEFORE quarantine
      let name = id;
      try {
        const raw = JSON.parse(readFileSync(path, "utf8")) as {
          name?: unknown;
        };
        if (raw && typeof raw.name === "string") name = raw.name;
      } catch {
        // unparseable — name stays as the filename
      }
      const backupPath = quarantineFile(path, reason);
      failures.push({ id, name, reason, backupPath: backupPath ?? undefined });
      console.error(
        `[store] playthrough ${id} failed to load (${reason})${backupPath ? ` — quarantined to ${backupPath}` : ""}`,
      );
    }
  }

  const entries = readdirSync(dir, { withFileTypes: true });

  // 1) Legacy flat `<id>.json` files directly in `dir` — migrate valid playthroughs into
  //    `<dir>/<id>/<id>.json`, and quarantine invalid/corrupt flat files in place.
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    const id = entry.name.replace(/\.json$/, "");
    const path = join(dir, entry.name);
    loadAndQuarantineOnFailure(id, path, true);
  }

  // 2) Folder-per-playthrough `<dir>/<id>/<id>.json`.
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.endsWith(".bak")) continue;
    const id = entry.name;
    if (loadedIds.has(id)) continue;
    const folderDir = join(dir, id);
    const primaryFile = join(folderDir, `${id}.json`);
    if (existsSync(primaryFile)) {
      loadAndQuarantineOnFailure(id, primaryFile, false);
      continue;
    }
    let jsonFiles: string[] = [];
    try {
      jsonFiles = readdirSync(folderDir).filter((f) => f.endsWith(".json"));
    } catch {
      continue;
    }
    for (const file of jsonFiles) {
      const fileId = file.replace(/\.json$/, "");
      if (loadedIds.has(fileId)) continue;
      loadAndQuarantineOnFailure(fileId, join(folderDir, file), false);
    }
  }

  // 3) In production (`data/playthroughs`), once all playthroughs have migrated their
  //    referenced images into `data/playthroughs/<id>/images/`, clean up legacy `data/images`.
  const prodPlaythroughsDir = join(process.cwd(), "data", "playthroughs");
  if (dir === prodPlaythroughsDir) {
    const legacyImagesDir = join(process.cwd(), "data", "images");
    try {
      if (
        existsSync(legacyImagesDir) &&
        statSync(legacyImagesDir).isDirectory()
      ) {
        for (const imgFile of readdirSync(legacyImagesDir)) {
          if (/^[a-f0-9]{64}\.(png|jpg|webp)$/.test(imgFile)) {
            try {
              unlinkSync(join(legacyImagesDir, imgFile));
            } catch {
              /* ignore */
            }
          }
        }
        if (readdirSync(legacyImagesDir).length === 0) {
          rmdirSync(legacyImagesDir);
        }
      }
    } catch {
      /* ignore best-effort cleanup */
    }
  }

  playthroughs.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  playthroughRecordsCache = { playthroughs, failures };
  playthroughRecordsCacheDir = dir;
  return playthroughRecordsCache;
}

function filterBranches(
  playthroughs: Playthrough[],
  includeTimelineBranches: boolean,
): Playthrough[] {
  return includeTimelineBranches
    ? playthroughs
    : playthroughs.filter((p) => !p.isTimelineBranch);
}

export type PlaythroughSummaryOptions = {
  /** Resolves a card's cover art from the whole document (which this projection has in
   *  hand anyway — `readAllPlaythroughRecords` parsed it), or null for the placeholder.
   *
   *  INJECTED rather than imported: the real resolver needs the image store for its
   *  file-existence check, and `imageStore` already imports this module for the sweep —
   *  a direct import here would close that cycle. The route supplies it. Absent = every
   *  card reports no cover. */
  resolveCover?: (p: Playthrough) => PlaythroughCoverView | null;
};

/** One card's worth of a playthrough — the unit the playthrough library renders.
 *
 *  The catalogs, messages, snapshots and cast sheets stay on the server: they are ~90% of a
 *  document's bytes and no card reads them. Kept as an explicit projection rather than a
 *  `Partial<Playthrough>` so adding a field to the card without adding it here fails to compile. */
export function toPlaythroughSummary(
  p: Playthrough,
  options: PlaythroughSummaryOptions = {},
): PlaythroughSummary {
  const visible = p.messages.filter((m) => !m.hidden);
  const visibleFiles = new Set<string>();
  for (const m of visible) {
    for (const img of m.images ?? []) {
      if (img?.file) visibleFiles.add(img.file);
    }
  }
  const extraGalleryCount = (p.galleryImages ?? []).filter(
    (g) => g?.file && !visibleFiles.has(g.file),
  ).length;
  const imageCount =
    visible.reduce((sum, m) => sum + (m.images?.length ?? 0), 0) +
    extraGalleryCount;
  return {
    id: p.id,
    name: p.name,
    turn: p.turn,
    castCount: p.characters.length,
    chapterCount: (p.chapters?.length ?? 0) + 1,
    imageCount,
    visibleMessageCount: visible.length,
    lastMessagePreview: visible.slice(-1)[0]?.content.slice(0, 120) ?? "",
    isTimelineBranch: p.isTimelineBranch === true,
    cover: options.resolveCover?.(p) ?? null,
    tags: sortPlaythroughTags(p.tags ?? []),
    updatedAt: p.updatedAt,
  };
}

/**The playthrough LIST: one projection per playthrough, newest first. This is what the list route
 *  serves, and `total` is authoritative so the client's pager never has to infer it. */
export type PlaythroughListOptions = {
  includeTimelineBranches?: boolean;
  lineageFilter?: "parents" | "grouped" | "children";
  page?: number;
  pageSize?: number | "all";
  search?: string;
  tags?: string[];
  sortBy?: "updatedAt" | "name" | "turn";
  sortDir?: "asc" | "desc";
};

export function listPlaythroughSummaries(
  dir: string,
  options?: PlaythroughListOptions & PlaythroughSummaryOptions,
): PlaythroughListResponse {
  const { playthroughs, failures } = readAllPlaythroughRecords(dir);

  // Build lineage / family relationships across all loaded playthroughs
  const byId = new Map<string, Playthrough>();
  const byBranchId = new Map<string, Playthrough>();
  for (const p of playthroughs) {
    byId.set(p.id, p);
  }
  // Ensure root playthroughs claim their branchId first if a legacy duplicate collided
  const sortedForClaim = [...playthroughs].sort((a, b) => {
    const aIsChild = Boolean(a.isTimelineBranch || a.parentBranchId || a.rootPlaythroughId);
    const bIsChild = Boolean(b.isTimelineBranch || b.parentBranchId || b.rootPlaythroughId);
    if (aIsChild !== bIsChild) return aIsChild ? 1 : -1;
    return a.createdAt.localeCompare(b.createdAt);
  });
  for (const p of sortedForClaim) {
    const bId = p.branchId || p.id;
    if (!byBranchId.has(bId)) {
      byBranchId.set(bId, p);
    }
  }

  function resolveParentRecord(p: Playthrough): Playthrough | undefined {
    if (p.parentBranchId) {
      const parent = byBranchId.get(p.parentBranchId);
      if (parent && parent.id !== p.id) return parent;
    }
    if (p.rootPlaythroughId && p.rootPlaythroughId !== p.id) {
      const root = byId.get(p.rootPlaythroughId);
      if (root) return root;
    }
    return undefined;
  }

  function resolveRootRecord(p: Playthrough): Playthrough {
    if (p.rootPlaythroughId && byId.has(p.rootPlaythroughId)) {
      return byId.get(p.rootPlaythroughId)!;
    }
    let curr: Playthrough = p;
    const visited = new Set<string>([curr.id]);
    while (true) {
      const parent = resolveParentRecord(curr);
      if (!parent || visited.has(parent.id)) break;
      visited.add(parent.id);
      curr = parent;
    }
    return curr;
  }

  const familyByRootId = new Map<string, Playthrough[]>();
  const rootByPlaythroughId = new Map<string, Playthrough>();
  const parentByPlaythroughId = new Map<string, Playthrough | undefined>();

  for (const p of playthroughs) {
    const root = resolveRootRecord(p);
    const parent = resolveParentRecord(p);
    rootByPlaythroughId.set(p.id, root);
    parentByPlaythroughId.set(p.id, parent);
    const list = familyByRootId.get(root.id) ?? [];
    list.push(p);
    familyByRootId.set(root.id, list);
  }

  // Sort each family: root first, then by createdFromTurn asc, then createdAt asc
  const branchSummariesByRootId = new Map<string, PlaythroughBranchSummary[]>();
  for (const [rootId, members] of familyByRootId.entries()) {
    members.sort((a, b) => {
      if (a.id === rootId) return -1;
      if (b.id === rootId) return 1;
      const aTurn = a.createdFromTurn ?? 0;
      const bTurn = b.createdFromTurn ?? 0;
      if (aTurn !== bTurn) return aTurn - bTurn;
      return a.createdAt.localeCompare(b.createdAt);
    });
    if (members.length > 1) {
      branchSummariesByRootId.set(
        rootId,
        members.map((m) => ({
          id: m.id,
          name: m.name,
          turn: m.turn,
          ...(m.branchId ? { branchId: m.branchId } : {}),
          ...(m.parentBranchId ? { parentBranchId: m.parentBranchId } : {}),
          ...(m.rootPlaythroughId
            ? { rootPlaythroughId: m.rootPlaythroughId }
            : rootId !== m.id
              ? { rootPlaythroughId: rootId }
              : {}),
          ...(m.createdFromTurn !== undefined
            ? { createdFromTurn: m.createdFromTurn }
            : {}),
          isRoot: m.id === rootId,
          updatedAt: m.updatedAt,
        })),
      );
    }
  }

  function isChildPlaythrough(p: Playthrough): boolean {
    const root = rootByPlaythroughId.get(p.id);
    if (root && root.id !== p.id) return true;
    return false;
  }

  function buildEnrichedSummary(p: Playthrough): PlaythroughSummary {
    const base = toPlaythroughSummary(p, options);
    const root = rootByPlaythroughId.get(p.id) ?? p;
    const parent = parentByPlaythroughId.get(p.id);
    const familyBranches = branchSummariesByRootId.get(root.id);
    const isChild = root.id !== p.id;

    if (!familyBranches && !isChild) {
      return base;
    }

    return {
      ...base,
      ...(familyBranches
        ? {
            timelineCount: familyBranches.length,
            branches: familyBranches,
          }
        : {}),
      ...(isChild
        ? {
            rootPlaythroughId: root.id,
            rootName: root.name,
            ...(parent ? { parentName: parent.name } : {}),
            ...(p.parentBranchId ? { parentBranchId: p.parentBranchId } : {}),
            ...(p.createdFromTurn !== undefined
              ? { createdFromTurn: p.createdFromTurn }
              : {}),
          }
        : {}),
    };
  }

  const lineageFilter = options?.lineageFilter;
  let eligibleRecords: Playthrough[];
  if (lineageFilter === "children") {
    eligibleRecords = playthroughs.filter((p) => isChildPlaythrough(p));
  } else if (lineageFilter === "parents" || lineageFilter === "grouped") {
    eligibleRecords = playthroughs.filter((p) => !isChildPlaythrough(p));
  } else if (options?.includeTimelineBranches === true) {
    eligibleRecords = playthroughs;
  } else {
    eligibleRecords = playthroughs.filter(
      (p) => !p.isTimelineBranch && !isChildPlaythrough(p),
    );
  }

  let summaries = eligibleRecords.map((p) => {
    const summary = buildEnrichedSummary(p);
    if (lineageFilter === "grouped") {
      const members = familyByRootId.get(p.id) ?? [];
      const children = members.filter((m) => m.id !== p.id);
      if (children.length > 0) {
        summary.childSummaries = children.map((c) => buildEnrichedSummary(c));
      }
    }
    return summary;
  });

  // Compute global tag counts across all eligible summaries before filtering/slicing
  const tagMap = new Map<string, number>();
  for (const s of summaries) {
    for (const raw of s.tags) {
      const norm = cleanTag(raw);
      if (norm) {
        tagMap.set(norm, (tagMap.get(norm) ?? 0) + 1);
      }
    }
  }
  const tagCounts = [...tagMap.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));

  if (options?.tags && options.tags.length > 0) {
    const requiredTags = options.tags
      .map((t) => canonicalizePlaythroughTag(t))
      .filter(Boolean);
    if (requiredTags.length > 0) {
      const matchesTags = (item: { tags: string[] }) => {
        const pTags = new Set(
          item.tags.map((t) => canonicalizePlaythroughTag(t)),
        );
        return requiredTags.every((req) => pTags.has(req));
      };
      summaries = summaries.filter(
        (p) =>
          matchesTags(p) ||
          (p.childSummaries?.some((c) => matchesTags(c)) ?? false),
      );
    }
  }

  if (options?.search) {
    const needle = options.search.trim().toLowerCase();
    if (needle) {
      const normNeedle = cleanTag(needle);
      const matchesNeedle = (item: { name: string; tags: string[] }) =>
        item.name.toLowerCase().includes(needle) ||
        item.tags.some(
          (t) =>
            t.toLowerCase().includes(needle) ||
            Boolean(normNeedle && cleanTag(t).includes(normNeedle)),
        );
      summaries = summaries.filter(
        (p) =>
          matchesNeedle(p) ||
          (p.childSummaries?.some((c) => matchesNeedle(c)) ?? false) ||
          (p.branches?.some((b) => b.name.toLowerCase().includes(needle)) ??
            false),
      );
    }
  }

  const sortBy = options?.sortBy ?? "updatedAt";
  const sortDir = options?.sortDir ?? (sortBy === "name" ? "asc" : "desc");
  const dirMultiplier = sortDir === "asc" ? 1 : -1;

  // For parent/grouped views, a playthrough family's effective updatedAt is the most recent
  // updatedAt across the parent and all of its timeline branches so updating any child branch
  // bumps the parent family to the top.
  const effectiveUpdatedAt = (s: PlaythroughSummary): string => {
    if (lineageFilter === "children" || !s.branches || s.branches.length === 0) {
      return s.updatedAt;
    }
    let latest = s.updatedAt;
    for (const b of s.branches) {
      if (b.updatedAt > latest) latest = b.updatedAt;
    }
    return latest;
  };

  for (const s of summaries) {
    if (s.childSummaries && s.childSummaries.length > 1) {
      s.childSummaries.sort((a, b) => {
        if (sortBy === "name")
          return a.name.localeCompare(b.name) * dirMultiplier;
        if (sortBy === "turn") return (a.turn - b.turn) * dirMultiplier;
        return a.updatedAt.localeCompare(b.updatedAt) * dirMultiplier;
      });
    }
  }

  summaries.sort((a, b) => {
    if (sortBy === "name") return a.name.localeCompare(b.name) * dirMultiplier;
    if (sortBy === "turn") return (a.turn - b.turn) * dirMultiplier;
    return (
      effectiveUpdatedAt(a).localeCompare(effectiveUpdatedAt(b)) *
      dirMultiplier
    );
  });

  const total = summaries.length;

  if (options?.page && options?.pageSize && options.pageSize !== "all") {
    const page = options.page;
    const pageSize = options.pageSize;
    const start = (page - 1) * pageSize;
    summaries = summaries.slice(start, start + pageSize);
  }

  return { playthroughs: summaries, failures, total, tagCounts };
}

/** FULL documents — for readers that genuinely walk the state: the image-orphan sweep (which needs
 *  every message's image references) and the timeline listing. A route handler that only renders
 *  cards must use `listPlaythroughSummaries` instead. */
export function listPlaythroughRecords(
  dir: string,
  options?: { includeTimelineBranches?: boolean },
): PlaythroughRecordList {
  const { playthroughs, failures } = readAllPlaythroughRecords(dir);
  return {
    playthroughs: filterBranches(
      playthroughs,
      options?.includeTimelineBranches === true,
    ),
    failures,
  };
}

// ── Lorebook store ──

const LOREBOOKS_DIR = join(process.cwd(), "data", "lorebooks");

function lorebookPath(id: string): string {
  return join(LOREBOOKS_DIR, `${id}.json`);
}

export function listLorebooks(dir?: string): LorebookSummary[] {
  const dirPath = dir ?? LOREBOOKS_DIR;
  ensureStoreDir(dirPath);
  const files = readdirSync(dirPath, { withFileTypes: true })
    .filter((f) => f.isFile() && f.name.endsWith(".json"))
    .sort((a, b) => a.name.localeCompare(b.name));

  return files.map((f) => {
    const id = f.name.replace(/\.json$/i, "");
    try {
      const raw = readFileSync(join(dirPath, f.name), "utf8");
      const data = JSON.parse(raw);
      return {
        id,
        name: data.name || id,
        entryCount: Object.keys(data.entries || {}).length,
        scanDepth: data.scanDepth ?? 2,
      };
    } catch {
      return { id, name: id, entryCount: 0, scanDepth: 2 };
    }
  });
}

export function uniqueLorebookId(nameOrFilename: string, dir?: string): string {
  const cleaned = nameOrFilename
    .replace(/\.json$/i, "")
    .replace(/[^a-zA-Z0-9_\- ]/g, "_")
    .trim();
  const base =
    cleaned
      .toLowerCase()
      .replace(/\s+/g, "-")
      .replace(/^-+|-+$/g, "") || "lorebook";
  const existingIds = new Set(listLorebooks(dir).map((l) => l.id));
  return uniqueSlug(base, existingIds);
}

export function getLorebook(id: string, dir?: string): LorebookFile | null {
  const dirPath = dir ?? LOREBOOKS_DIR;
  const path = lorebookPath(id);
  // Replace with dir-aware path if dir is provided
  const actualPath = dir ? join(dir, `${id}.json`) : path;
  if (!existsSync(actualPath)) return null;
  try {
    const raw = readFileSync(actualPath, "utf8");
    const data = JSON.parse(raw);
    // Normalize: ensure entries are keyed by uid as strings
    return data as LorebookFile;
  } catch {
    return null;
  }
}

export function saveLorebook(
  id: string,
  data: LorebookFile,
  dir?: string,
): void {
  const dirPath = dir ?? LOREBOOKS_DIR;
  ensureStoreDir(dirPath);
  const path = dir ? join(dir, `${id}.json`) : lorebookPath(id);
  atomicWriteJson(path, data);
}

export function deleteLorebook(id: string, dir?: string): boolean {
  const dirPath = dir ?? LOREBOOKS_DIR;
  const path = dir ? join(dir, `${id}.json`) : lorebookPath(id);
  if (!existsSync(path)) return false;
  unlinkSync(path);
  return true;
}

// ── Storage Breakdown & Maintenance ──

export type StorageCategoryStat = {
  bytes: number;
  count: number;
};

export type StorageBackupItem = {
  name: string;
  category: "playthroughs" | "characters" | "personas" | "lorebooks" | "settings" | "images";
  kind: "file" | "folder";
  bytes: number;
};

export type StoragePlaythroughItem = {
  id: string;
  name: string;
  turn: number;
  isTimelineBranch: boolean;
  jsonBytes: number;
  imageBytes: number;
  imageCount: number;
  totalBytes: number;
  updatedAt: string;
};

export type StorageCharacterItem = {
  id: string;
  name: string;
  slug: string;
  versionCount: number;
  hasCcv2Card: boolean;
  format: "bl" | "ccv2";
  jsonBytes: number;
  imageBytes: number;
  totalBytes: number;
  updatedAt?: string;
};

export type StorageBreakdown = {
  totalBytes: number;
  categories: {
    playthroughsJson: StorageCategoryStat;
    playthroughsImages: StorageCategoryStat;
    characters: StorageCategoryStat;
    personas: StorageCategoryStat;
    lorebooks: StorageCategoryStat;
    settingsAndPresets: StorageCategoryStat;
    orphanImages: StorageCategoryStat;
    backups: StorageCategoryStat & { items: StorageBackupItem[] };
  };
  largestPlaythroughs: StoragePlaythroughItem[];
  largestCharacters: StorageCharacterItem[];
};

export type StorageDirs = {
  playthroughsDir?: string;
  imagesDir?: string;
  charactersDir?: string;
  personasDir?: string;
  lorebooksDir?: string;
  settingsDir?: string;
};

const HASH_IMAGE_FILE_RE = /^[a-f0-9]{64}\.(png|jpg|webp)$/;

function isBackupEntryName(name: string): boolean {
  return name.endsWith(".bak") || /\.bak\.[^/\\]+$/.test(name);
}

function isTempEntryName(name: string): boolean {
  return /\.tmp\.\d+\.[a-z0-9]+$/i.test(name);
}

function measurePathBytesRecursive(targetPath: string): number {
  try {
    const st = statSync(targetPath);
    if (st.isFile()) return st.size;
    if (!st.isDirectory()) return 0;
    let total = 0;
    for (const entry of readdirSync(targetPath, { withFileTypes: true })) {
      total += measurePathBytesRecursive(join(targetPath, entry.name));
    }
    return total;
  } catch {
    return 0;
  }
}

function collectBackupEntriesInDir(
  dirPath: string,
  category: StorageBackupItem["category"],
  recurseSubdirs: boolean,
  seenPaths: Set<string>,
  out: Array<StorageBackupItem & { fullPath: string }>,
): void {
  if (!existsSync(dirPath)) return;
  let entries;
  try {
    entries = readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const fullPath = join(dirPath, entry.name);
    if (seenPaths.has(fullPath)) continue;
    if (isBackupEntryName(entry.name)) {
      seenPaths.add(fullPath);
      const bytes = measurePathBytesRecursive(fullPath);
      out.push({
        name: entry.name,
        category,
        kind: entry.isDirectory() ? "folder" : "file",
        bytes,
        fullPath,
      });
      continue;
    }
    if (recurseSubdirs && entry.isDirectory()) {
      collectBackupEntriesInDir(fullPath, category, true, seenPaths, out);
    }
  }
}

function resolveStorageDirs(dirs?: StorageDirs) {
  const playthroughsDir =
    dirs?.playthroughsDir ?? join(process.cwd(), "data", "playthroughs");
  const settingsDir =
    dirs?.settingsDir ??
    (dirs?.playthroughsDir
      ? dirname(dirs.playthroughsDir)
      : join(process.cwd(), "data"));
  const imagesDir = dirs?.imagesDir ?? join(settingsDir, "images");
  const charactersDir = dirs?.charactersDir ?? join(settingsDir, "characters");
  const personasDir = dirs?.personasDir ?? join(settingsDir, "personas");
  const lorebooksDir = dirs?.lorebooksDir ?? join(settingsDir, "lorebooks");
  return {
    playthroughsDir,
    settingsDir,
    imagesDir,
    charactersDir,
    personasDir,
    lorebooksDir,
  };
}

export function computeStorageBreakdown(dirs?: StorageDirs): StorageBreakdown {
  const {
    playthroughsDir,
    settingsDir,
    imagesDir,
    charactersDir,
    personasDir,
    lorebooksDir,
  } = resolveStorageDirs(dirs);

  // 1) Collect all .bak / .bak.<timestamp> files & folders across categories
  const seenBackupPaths = new Set<string>();
  const discoveredBackups: Array<StorageBackupItem & { fullPath: string }> = [];
  collectBackupEntriesInDir(
    playthroughsDir,
    "playthroughs",
    true,
    seenBackupPaths,
    discoveredBackups,
  );
  collectBackupEntriesInDir(
    charactersDir,
    "characters",
    true,
    seenBackupPaths,
    discoveredBackups,
  );
  collectBackupEntriesInDir(
    personasDir,
    "personas",
    true,
    seenBackupPaths,
    discoveredBackups,
  );
  collectBackupEntriesInDir(
    lorebooksDir,
    "lorebooks",
    true,
    seenBackupPaths,
    discoveredBackups,
  );
  collectBackupEntriesInDir(
    imagesDir,
    "images",
    true,
    seenBackupPaths,
    discoveredBackups,
  );
  collectBackupEntriesInDir(
    settingsDir,
    "settings",
    false,
    seenBackupPaths,
    discoveredBackups,
  );

  let backupsBytes = 0;
  const backupItems: StorageBackupItem[] = discoveredBackups.map(
    ({ fullPath: _fp, ...item }) => {
      backupsBytes += item.bytes;
      return item;
    },
  );

  // 2) Playthroughs (JSON + deduplicated physical images + orphan images)
  const { playthroughs } = existsSync(playthroughsDir)
    ? listPlaythroughRecords(playthroughsDir, { includeTimelineBranches: true })
    : { playthroughs: [] as Playthrough[] };

  let playthroughsJsonBytes = 0;
  const uniqueReferencedImages = new Map<string, number>();
  const allReferencedFiles = new Set<string>();
  const orphanImagesByFile = new Map<string, number>();
  const playthroughItems: StoragePlaythroughItem[] = [];

  for (const pt of playthroughs) {
    const folderJson = playthroughPath(playthroughsDir, pt.id);
    const flatJson = legacyFlatPlaythroughPath(playthroughsDir, pt.id);
    let jsonBytes = 0;
    try {
      if (existsSync(folderJson)) jsonBytes = statSync(folderJson).size;
      else if (existsSync(flatJson)) jsonBytes = statSync(flatJson).size;
    } catch {
      /* ignore */
    }
    playthroughsJsonBytes += jsonBytes;

    const ptRefs = collectPlaythroughImageRefs(pt);
    const ptImgDir = playthroughImagesDir(playthroughsDir, pt.id);
    let ptImageBytes = 0;
    let ptImageCount = 0;

    for (const refFile of ptRefs) {
      allReferencedFiles.add(refFile);
      const inPtDir = join(ptImgDir, refFile);
      const inSharedDir = join(imagesDir, refFile);
      let fileSize = 0;
      try {
        if (existsSync(inPtDir)) fileSize = statSync(inPtDir).size;
        else if (existsSync(inSharedDir)) fileSize = statSync(inSharedDir).size;
      } catch {
        /* ignore */
      }
      if (fileSize > 0) {
        ptImageBytes += fileSize;
        ptImageCount += 1;
        if (!uniqueReferencedImages.has(refFile)) {
          uniqueReferencedImages.set(refFile, fileSize);
        }
      }
    }

    // Check for unreferenced hash images inside this playthrough's images/ dir
    if (existsSync(ptImgDir)) {
      try {
        for (const entry of readdirSync(ptImgDir)) {
          if (!HASH_IMAGE_FILE_RE.test(entry) || ptRefs.has(entry)) continue;
          const full = join(ptImgDir, entry);
          const sz = statSync(full).size;
          if (!orphanImagesByFile.has(entry)) {
            orphanImagesByFile.set(entry, sz);
          }
        }
      } catch {
        /* ignore */
      }
    }

    const isBranch = Boolean(
      pt.isTimelineBranch ||
        (pt.rootPlaythroughId && pt.rootPlaythroughId !== pt.id),
    );
    playthroughItems.push({
      id: pt.id,
      name: pt.name,
      turn: pt.turn,
      isTimelineBranch: isBranch,
      jsonBytes,
      imageBytes: ptImageBytes,
      imageCount: ptImageCount,
      totalBytes: jsonBytes + ptImageBytes,
      updatedAt: pt.updatedAt,
    });
  }

  // Also check shared/legacy imagesDir for unreferenced hash images
  if (existsSync(imagesDir)) {
    try {
      for (const entry of readdirSync(imagesDir)) {
        if (!HASH_IMAGE_FILE_RE.test(entry) || allReferencedFiles.has(entry)) {
          continue;
        }
        const full = join(imagesDir, entry);
        const sz = statSync(full).size;
        if (!orphanImagesByFile.has(entry)) {
          orphanImagesByFile.set(entry, sz);
        }
      }
    } catch {
      /* ignore */
    }
  }

  let playthroughsImagesBytes = 0;
  for (const sz of uniqueReferencedImages.values()) {
    playthroughsImagesBytes += sz;
  }

  let orphanImagesBytes = 0;
  for (const sz of orphanImagesByFile.values()) {
    orphanImagesBytes += sz;
  }

  playthroughItems.sort(
    (a, b) => b.totalBytes - a.totalBytes || b.updatedAt.localeCompare(a.updatedAt),
  );

  // 3) Characters (folder-per-character in charactersDir)
  let charactersBytes = 0;
  let charactersCount = 0;
  const characterItems: StorageCharacterItem[] = [];

  if (existsSync(charactersDir)) {
    const templates = listCharacterTemplates(charactersDir);
    let charFolders: string[] = [];
    try {
      charFolders = readdirSync(charactersDir, { withFileTypes: true })
        .filter((e) => e.isDirectory() && !isBackupEntryName(e.name))
        .map((e) => e.name)
        .sort();
    } catch {
      charFolders = [];
    }

    for (const slug of charFolders) {
      const folderPath = join(charactersDir, slug);
      let entries: string[] = [];
      try {
        entries = readdirSync(folderPath);
      } catch {
        continue;
      }

      let jsonBytes = 0;
      let imageBytes = 0;
      let versionFilesCount = 0;

      for (const file of entries) {
        if (isBackupEntryName(file) || isTempEntryName(file)) continue;
        const full = join(folderPath, file);
        let sz = 0;
        try {
          const st = statSync(full);
          if (!st.isFile()) continue;
          sz = st.size;
        } catch {
          continue;
        }
        const lower = file.toLowerCase();
        if (lower.endsWith(".json")) {
          jsonBytes += sz;
          if (!lower.endsWith(".card.json")) {
            versionFilesCount += 1;
          }
        } else if (
          lower.endsWith(".png") ||
          lower.endsWith(".jpg") ||
          lower.endsWith(".jpeg") ||
          lower.endsWith(".webp")
        ) {
          imageBytes += sz;
        } else {
          jsonBytes += sz;
        }
      }

      // Include nested brainstorm/session.json without inflating versionFilesCount.
      try {
        const sessionStat = statSync(join(folderPath, "brainstorm", "session.json"));
        if (sessionStat.isFile()) {
          jsonBytes += sessionStat.size;
        }
      } catch {
        // No brainstorm session file for this character.
      }

      const totalFolderBytes = jsonBytes + imageBytes;
      if (totalFolderBytes === 0 && versionFilesCount === 0) continue;

      // Match templates living in this folder
      const folderTemplates = templates.filter((t) => {
        const expectedSlug = slugify(displayTitle(t));
        if (expectedSlug === slug) return true;
        return folderContainsId(folderPath, t.id);
      });
      const latestTemplate = folderTemplates.sort(
        (a, b) => (b.version ?? 1) - (a.version ?? 1),
      )[0];

      charactersBytes += totalFolderBytes;
      charactersCount += 1;

      characterItems.push({
        id: latestTemplate?.id ?? slug,
        name: latestTemplate ? displayTitle(latestTemplate) : slug,
        slug,
        versionCount: Math.max(1, folderTemplates.length || versionFilesCount),
        hasCcv2Card: Boolean(latestTemplate?.cardRef),
        format: latestTemplate?.format === "ccv2" ? "ccv2" : "bl",
        jsonBytes,
        imageBytes,
        totalBytes: totalFolderBytes,
        updatedAt: latestTemplate?.updatedAt,
      });
    }
  }

  characterItems.sort(
    (a, b) => b.totalBytes - a.totalBytes || a.name.localeCompare(b.name),
  );

  // 4) Personas
  let personasBytes = 0;
  let personasCount = 0;
  if (existsSync(personasDir)) {
    try {
      const folders = readdirSync(personasDir, { withFileTypes: true }).filter(
        (e) => e.isDirectory() && !isBackupEntryName(e.name),
      );
      for (const folder of folders) {
        const folderPath = join(personasDir, folder.name);
        let folderBytes = 0;
        for (const file of readdirSync(folderPath)) {
          if (isBackupEntryName(file) || isTempEntryName(file)) continue;
          try {
            const st = statSync(join(folderPath, file));
            if (st.isFile()) folderBytes += st.size;
          } catch {
            /* ignore */
          }
        }
        if (folderBytes > 0) {
          personasBytes += folderBytes;
          personasCount += 1;
        }
      }
    } catch {
      /* ignore */
    }
  }

  // 5) Lorebooks
  let lorebooksBytes = 0;
  let lorebooksCount = 0;
  if (existsSync(lorebooksDir)) {
    try {
      const files = readdirSync(lorebooksDir, { withFileTypes: true }).filter(
        (e) =>
          e.isFile() &&
          e.name.endsWith(".json") &&
          !isBackupEntryName(e.name) &&
          !isTempEntryName(e.name),
      );
      for (const file of files) {
        try {
          lorebooksBytes += statSync(join(lorebooksDir, file.name)).size;
          lorebooksCount += 1;
        } catch {
          /* ignore */
        }
      }
    } catch {
      /* ignore */
    }
  }

  // 6) Settings & Presets (top-level .json files in settingsDir)
  let settingsBytes = 0;
  let settingsCount = 0;
  if (existsSync(settingsDir)) {
    try {
      const files = readdirSync(settingsDir, { withFileTypes: true }).filter(
        (e) =>
          e.isFile() &&
          e.name.endsWith(".json") &&
          !isBackupEntryName(e.name) &&
          !isTempEntryName(e.name),
      );
      for (const file of files) {
        try {
          settingsBytes += statSync(join(settingsDir, file.name)).size;
          settingsCount += 1;
        } catch {
          /* ignore */
        }
      }
    } catch {
      /* ignore */
    }
  }

  const totalBytes =
    playthroughsJsonBytes +
    playthroughsImagesBytes +
    charactersBytes +
    personasBytes +
    lorebooksBytes +
    settingsBytes +
    orphanImagesBytes +
    backupsBytes;

  return {
    totalBytes,
    categories: {
      playthroughsJson: {
        bytes: playthroughsJsonBytes,
        count: playthroughs.length,
      },
      playthroughsImages: {
        bytes: playthroughsImagesBytes,
        count: uniqueReferencedImages.size,
      },
      characters: {
        bytes: charactersBytes,
        count: charactersCount,
      },
      personas: {
        bytes: personasBytes,
        count: personasCount,
      },
      lorebooks: {
        bytes: lorebooksBytes,
        count: lorebooksCount,
      },
      settingsAndPresets: {
        bytes: settingsBytes,
        count: settingsCount,
      },
      orphanImages: {
        bytes: orphanImagesBytes,
        count: orphanImagesByFile.size,
      },
      backups: {
        bytes: backupsBytes,
        count: backupItems.length,
        items: backupItems,
      },
    },
    largestPlaythroughs: playthroughItems.slice(0, 10),
    largestCharacters: characterItems.slice(0, 10),
  };
}

export function cleanupBackupFiles(dirs?: StorageDirs): {
  removed: number;
  freedBytes: number;
} {
  const {
    playthroughsDir,
    settingsDir,
    imagesDir,
    charactersDir,
    personasDir,
    lorebooksDir,
  } = resolveStorageDirs(dirs);

  const seenBackupPaths = new Set<string>();
  const discoveredBackups: Array<StorageBackupItem & { fullPath: string }> = [];
  collectBackupEntriesInDir(
    playthroughsDir,
    "playthroughs",
    true,
    seenBackupPaths,
    discoveredBackups,
  );
  collectBackupEntriesInDir(
    charactersDir,
    "characters",
    true,
    seenBackupPaths,
    discoveredBackups,
  );
  collectBackupEntriesInDir(
    personasDir,
    "personas",
    true,
    seenBackupPaths,
    discoveredBackups,
  );
  collectBackupEntriesInDir(
    lorebooksDir,
    "lorebooks",
    true,
    seenBackupPaths,
    discoveredBackups,
  );
  collectBackupEntriesInDir(
    imagesDir,
    "images",
    true,
    seenBackupPaths,
    discoveredBackups,
  );
  collectBackupEntriesInDir(
    settingsDir,
    "settings",
    false,
    seenBackupPaths,
    discoveredBackups,
  );

  let removed = 0;
  let freedBytes = 0;

  for (const item of discoveredBackups) {
    try {
      rmSync(item.fullPath, { recursive: true, force: true });
      removed += 1;
      freedBytes += item.bytes;
    } catch {
      /* ignore individual removal race */
    }
  }

  invalidatePlaythroughCache();
  return { removed, freedBytes };
}
