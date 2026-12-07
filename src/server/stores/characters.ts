import { randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
} from "node:fs";
import { basename, join } from "node:path";
import {
  buildCharacterFamilyTree,
  displayTitle,
  normalizeCreator,
  normalizeTags,
} from "../../engine/characterCards";
import { DEMO_TEMPLATE } from "../../engine/demoData";
import { cleanTag } from "../../engine/tagTaxonomy";
import type { CharacterTemplate } from "../../schemas";
import { CharacterTemplateSchema } from "../../schemas";
import type { ParsedCard } from "../characterCards/parseCard";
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
      .filter(
        (e) =>
          e.isDirectory() &&
          !isBackupEntryName(e.name) &&
          !isTempEntryName(e.name),
      )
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

export type CreateCharacterInitial = Partial<
  Pick<
    CharacterTemplate,
    | "title"
    | "creator"
    | "cardVersion"
    | "parentId"
    | "content"
    | "creatorNotes"
    | "tags"
    | "startingClothing"
  >
>;

export function createCharacterTemplateRecord(
  name: string,
  dir: string = CHARACTERS_DIR,
  titleOrInitial?: string | CreateCharacterInitial,
): CharacterTemplate {
  const initial: CreateCharacterInitial =
    typeof titleOrInitial === "string"
      ? { title: titleOrInitial }
      : (titleOrInitial ?? {});
  const now = new Date().toISOString();
  const existingIds = new Set(listCharacterTemplates(dir).map((t) => t.id));
  let candidateTs = Date.now();
  while (existingIds.has(`char_${candidateTs}`)) {
    candidateTs += 1;
  }
  const normalizedTitle = initial.title?.trim()
    ? initial.title.trim()
    : undefined;
  const normalizedCreator = initial.creator?.trim()
    ? initial.creator.trim()
    : undefined;
  const normalizedCardVersion = initial.cardVersion?.trim()
    ? initial.cardVersion.trim()
    : undefined;
  const normalizedParentId = initial.parentId?.trim()
    ? initial.parentId.trim()
    : undefined;
  const template: CharacterTemplate = {
    id: `char_${candidateTs}`,
    name,
    ...(normalizedTitle ? { title: normalizedTitle } : {}),
    ...(normalizedCreator ? { creator: normalizedCreator } : {}),
    ...(normalizedCardVersion ? { cardVersion: normalizedCardVersion } : {}),
    ...(normalizedParentId ? { parentId: normalizedParentId } : {}),
    ...(initial.creatorNotes !== undefined
      ? { creatorNotes: initial.creatorNotes }
      : {}),
    version: 1,
    summary: "",
    startingClothing: initial.startingClothing
      ? structuredClone(initial.startingClothing)
      : [],
    spec: "bobbinloom_chara",
    specVersion: "1.0",
    tags: initial.tags ? [...initial.tags] : [],
    extensions: {},
    content:
      initial.content ??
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
