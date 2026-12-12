import {
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  unlinkSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import type { PlayerPersona } from "../../schemas";
import { PlayerPersonaSchema } from "../../schemas";
import { loadAppSettings, saveAppSettings } from "../appSettingsStore";
import {
  atomicWriteFile,
  atomicWriteJson,
  isBackupEntryName,
  isTempEntryName,
  quarantineFile,
  quarantineFolder,
  readJsonFile,
} from "../persistence";
import { slugify, uniqueSlug } from "../slugs";
import { ensureStoreDir, findFolderContainingId } from "./shared";

export const PERSONAS_DIR = join(process.cwd(), "data", "personas");

// --- Preset helpers ---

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
        .filter(
          (e) =>
            e.isDirectory() &&
            !isBackupEntryName(e.name) &&
            !isTempEntryName(e.name),
        )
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
function loadPersonasWithFolders(
  dir: string = PERSONAS_DIR,
): Array<{ persona: PlayerPersona; folder: string }> {
  const slugs = [...personaSlugs(dir)].sort();
  const entries: Array<{ persona: PlayerPersona; folder: string }> = [];
  for (const slug of slugs) {
    const folder = personaFolderPath(dir, slug);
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
    entries.push({ persona: parsed.data, folder });
  }

  if (entries.length === 0) return entries;

  const settings = loadAppSettings(settingsDirForPersonasDir(dir));
  const configuredId = settings.defaultPersonaId;
  const matchedConfigured = configuredId
    ? entries.find((e) => e.persona.id === configuredId)
    : undefined;
  const legacyCustomDefault = entries.find(
    (e) => e.persona.id !== "persona_default" && e.persona.isDefault,
  );
  const resolvedDefaultId =
    matchedConfigured?.persona.id ??
    legacyCustomDefault?.persona.id ??
    entries.find((e) => e.persona.isDefault)?.persona.id ??
    entries[0].persona.id;

  return entries.map(({ persona, folder }) => ({
    persona: {
      ...persona,
      isDefault: persona.id === resolvedDefaultId,
    },
    folder,
  }));
}

function loadPersonas(dir: string = PERSONAS_DIR): PlayerPersona[] {
  return loadPersonasWithFolders(dir).map((e) => e.persona);
}

function findPersonaWithFolder(
  id: string,
  dir: string = PERSONAS_DIR,
): { persona: PlayerPersona; folder: string } | null {
  return loadPersonasWithFolders(dir).find((e) => e.persona.id === id) ?? null;
}

export function loadDefaultPersona(
  dir: string = PERSONAS_DIR,
): PlayerPersona {
  const personas = loadPersonas(dir);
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

export type CreatePersonaInitial = Partial<
  Pick<
    PlayerPersona,
    "description" | "bodyType" | "appearance" | "initialClothing" | "isDefault"
  >
>;

export function createPersonaRecord(
  name: string,
  cloneFromId?: string,
  dir: string = PERSONAS_DIR,
  initial?: CreatePersonaInitial,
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

  const wantDefault = Boolean(initial?.isDefault) || personas.length === 0;
  const persona: PlayerPersona = {
    id: `persona_${candidateTimestamp}`,
    name,
    description: initial?.description ?? source?.description ?? "",
    bodyType: initial?.bodyType ?? source?.bodyType ?? "",
    appearance: initial?.appearance ?? source?.appearance ?? "",
    initialClothing:
      initial?.initialClothing !== undefined
        ? structuredClone(initial.initialClothing)
        : source
          ? structuredClone(source.initialClothing)
          : [],
    isDefault: wantDefault,
  };

  const slug = uniqueSlug(slugify(name), personaSlugs(dir));
  ensureStoreDir(personaFolderPath(dir, slug));
  savePersona(persona, dir, slug);
  if (wantDefault) {
    saveAppSettings(settingsDirForPersonasDir(dir), {
      defaultPersonaId: persona.id,
    });
  }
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

const PERSONA_AVATAR_EXTS = ["png", "jpg", "jpeg", "webp"] as const;
const PERSONA_AVATAR_EXT_SET = new Set<string>(PERSONA_AVATAR_EXTS);

function normalizePersonaAvatarExt(ext: string): string {
  const cleaned = ext.replace(/^\./, "").toLowerCase();
  return PERSONA_AVATAR_EXT_SET.has(cleaned) ? cleaned : "png";
}

function personaPortraitFileFor(
  record: PlayerPersona,
  folder: string,
): string | null {
  if (record.customPortrait) {
    const file = join(folder, record.customPortrait);
    if (existsSync(file)) return file;
  }
  for (const ext of PERSONA_AVATAR_EXTS) {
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

  const hit = findPersonaWithFolder(id, dir);
  if (!hit) return null;
  const { persona: record, folder } = hit;

  if (type === "profile") {
    if (record.profileImage) {
      const file = join(folder, record.profileImage);
      if (existsSync(file)) return file;
    }
    for (const ext of PERSONA_AVATAR_EXTS) {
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
  const hit = findPersonaWithFolder(id, dir);
  if (!hit) return null;
  const { folder } = hit;
  ensureStoreDir(folder);

  const cleanExt = normalizePersonaAvatarExt(ext);
  const filename = `${type}.${cleanExt}`;
  for (const prevExt of PERSONA_AVATAR_EXTS) {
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
  const hit = findPersonaWithFolder(id, dir);
  if (!hit) return null;
  const { folder } = hit;

  for (const ext of PERSONA_AVATAR_EXTS) {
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
  const hit = findPersonaWithFolder(id, dir);
  if (!hit) return null;
  const { folder } = hit;

  for (const ext of PERSONA_AVATAR_EXTS) {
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
