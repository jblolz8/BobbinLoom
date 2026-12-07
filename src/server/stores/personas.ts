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
