import { randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
} from "node:fs";
import { basename, join } from "node:path";
import {
  normalizeIdList,
  normalizeStringList,
} from "../../engine/ccv2Interop";
import { normalizeCreator, normalizeTags } from "../../engine/characterCards";
import {
  composeScenarioContext,
  type ScenarioCardInput,
} from "../../engine/scenarioCards";
import {
  type Playthrough,
  type ScenarioCard,
  ScenarioCardSchema,
} from "../../schemas";
import { isWebpBuffer, stripEmbeddedCardMetadata } from "../cards/cardMedia";
import { transcodeToWebp } from "../imageTranscode";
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

export const SCENARIOS_DIR = join(process.cwd(), "data", "scenarios");

const COVER_EXTS = ["webp", "png", "jpg", "jpeg"] as const;
const COVER_EXT_SET = new Set<string>(COVER_EXTS);

function normalizeCoverExt(ext: string): string {
  const cleaned = ext.replace(/^\./, "").toLowerCase().replace(/^jpeg$/, "jpg");
  return COVER_EXT_SET.has(cleaned) ? cleaned : "png";
}

function mimeTypeForCoverExt(ext: string): string {
  const clean = normalizeCoverExt(ext);
  if (clean === "webp") return "image/webp";
  if (clean === "jpg") return "image/jpeg";
  return "image/png";
}

function scenarioFolderPath(dir: string, slug: string): string {
  return join(dir, slug);
}

function scenarioFilePath(dir: string, slug: string): string {
  return join(scenarioFolderPath(dir, slug), `${slug}.json`);
}

function scenarioSlugs(dir: string): Set<string> {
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

export function scenarioFolderForId(
  id: string,
  dir: string = SCENARIOS_DIR,
): string | null {
  return findFolderContainingId(dir, id);
}

function nextUniqueScenarioId(existingScenarios: ScenarioCard[]): string {
  const existingIds = new Set(existingScenarios.map((s) => s.id));
  let candidateTs = Date.now();
  while (existingIds.has(`scen_${candidateTs}`)) {
    candidateTs += 1;
  }
  return `scen_${candidateTs}`;
}

function moveScenarioFolder(
  dir: string,
  oldSlug: string,
  newSlug: string,
): Map<string, string> {
  const renamed = new Map<string, string>();
  const from = scenarioFolderPath(dir, oldSlug);
  if (!existsSync(from)) return renamed;
  const to = scenarioFolderPath(dir, newSlug);
  if (existsSync(to)) return renamed;
  renameSync(from, to);

  let files: string[];
  try {
    files = readdirSync(to);
  } catch {
    return renamed;
  }
  for (const file of files) {
    if (!file.startsWith(`${oldSlug}.`)) continue;
    if (isBackupEntryName(file) || isTempEntryName(file)) continue;
    const newName = `${newSlug}${file.slice(oldSlug.length)}`;
    try {
      renameSync(join(to, file), join(to, newName));
      renamed.set(file, newName);
    } catch {
      /* ignore individual rename race */
    }
  }
  return renamed;
}

type ScenarioFolderHit = {
  scenario: ScenarioCard;
  folder: string;
  slug: string;
};

function readScenarioInFolder(
  folder: string,
  slug: string,
): ScenarioFolderHit | null {
  let files: string[];
  try {
    files = readdirSync(folder)
      .filter(
        (f) =>
          f.endsWith(".json") && !isBackupEntryName(f) && !isTempEntryName(f),
      )
      .sort();
  } catch {
    return null;
  }

  // Prefer canonical `<slug>.json` first when present
  const canonicalName = `${slug}.json`;
  const orderedFiles = files.includes(canonicalName)
    ? [canonicalName, ...files.filter((f) => f !== canonicalName)]
    : files;

  for (const file of orderedFiles) {
    const filePath = join(folder, file);
    const read = readJsonFile(filePath);
    if (!read.ok) {
      const backupPath = quarantineFile(filePath, read.reason);
      console.error(
        `[store] scenario file ${filePath} unreadable (${read.reason})${backupPath ? ` — quarantined to ${backupPath}` : ""}`,
      );
      continue;
    }
    const parsed = ScenarioCardSchema.safeParse(read.data);
    if (!parsed.success) {
      const issues = parsed.error.issues
        .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
        .join("; ");
      const backupPath = quarantineFile(filePath, `invalid scenario: ${issues}`);
      console.error(
        `[store] scenario file ${filePath} failed validation${backupPath ? ` — quarantined to ${backupPath}` : ""}`,
      );
      continue;
    }
    return { scenario: parsed.data, folder, slug };
  }

  return null;
}

function scanScenariosWithFolders(dir: string): ScenarioFolderHit[] {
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
    return [];
  }

  const results: ScenarioFolderHit[] = [];
  for (const slug of folders) {
    const hit = readScenarioInFolder(scenarioFolderPath(dir, slug), slug);
    if (hit) results.push(hit);
  }
  return results;
}

function findScenarioWithFolder(
  id: string,
  dir: string = SCENARIOS_DIR,
): ScenarioFolderHit | null {
  const folder = findFolderContainingId(dir, id);
  if (!folder) return null;
  const hit = readScenarioInFolder(folder, basename(folder));
  return hit && hit.scenario.id === id ? hit : null;
}

function isSafeSingleFileName(name: string): boolean {
  return (
    name.length > 0 && name !== "." && name !== ".." && basename(name) === name
  );
}

function isExistingFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function coverFileFor(
  scenario: ScenarioCard,
  folder: string,
  slug: string,
): string | null {
  if (
    scenario.customPortrait &&
    isSafeSingleFileName(scenario.customPortrait)
  ) {
    const candidate = join(folder, scenario.customPortrait);
    if (isExistingFile(candidate)) return candidate;
  }
  for (const ext of COVER_EXTS) {
    const slugCandidate = join(folder, `${slug}.${ext}`);
    if (isExistingFile(slugCandidate)) return slugCandidate;
  }
  for (const ext of COVER_EXTS) {
    const portraitCandidate = join(folder, `portrait.${ext}`);
    if (isExistingFile(portraitCandidate)) return portraitCandidate;
  }
  return null;
}

function normalizeScenarioRecord(
  scenario: ScenarioCard,
  existing?: ScenarioCard,
): ScenarioCard {
  const now = new Date().toISOString();
  const normalizedCreator = normalizeCreator(scenario.creator) || undefined;
  const summary = scenario.summary?.trim() ? scenario.summary.trim() : undefined;
  const creatorNotes = scenario.creatorNotes?.trim()
    ? scenario.creatorNotes
    : undefined;
  const cardVersion = scenario.cardVersion?.trim()
    ? scenario.cardVersion.trim()
    : undefined;
  const firstMes = scenario.firstMes?.trim() ? scenario.firstMes : undefined;
  const alternateGreetings = normalizeStringList(scenario.alternateGreetings);
  const linkedLorebookIds = normalizeIdList(scenario.linkedLorebookIds);

  return {
    id: scenario.id,
    name: scenario.name.trim(),
    ...(summary ? { summary } : {}),
    content: scenario.content ?? "",
    tags: normalizeTags(scenario.tags ?? []),
    ...(normalizedCreator ? { creator: normalizedCreator } : {}),
    ...(creatorNotes ? { creatorNotes } : {}),
    spec: "bobbinloom_scenario",
    specVersion: scenario.specVersion ?? "1.0",
    ...(cardVersion ? { cardVersion } : {}),
    ...(firstMes ? { firstMes } : {}),
    ...(alternateGreetings ? { alternateGreetings } : {}),
    ...(linkedLorebookIds ? { linkedLorebookIds } : {}),
    ...(scenario.ccv2Content !== undefined
      ? { ccv2Content: scenario.ccv2Content }
      : {}),
    ...(scenario.ccv2Scenario !== undefined
      ? { ccv2Scenario: scenario.ccv2Scenario }
      : {}),
    ...(scenario.ccv2Personality !== undefined
      ? { ccv2Personality: scenario.ccv2Personality }
      : {}),
    ...(scenario.ccv2MesExample !== undefined
      ? { ccv2MesExample: scenario.ccv2MesExample }
      : {}),
    ...(scenario.ccv2CreatorNotes !== undefined
      ? { ccv2CreatorNotes: scenario.ccv2CreatorNotes }
      : {}),
    ...(scenario.ccv2Tags !== undefined
      ? { ccv2Tags: [...scenario.ccv2Tags] }
      : {}),
    ...(scenario.customPortrait
      ? { customPortrait: scenario.customPortrait }
      : {}),
    ...(scenario.profileImage ? { profileImage: scenario.profileImage } : {}),
    ...(scenario.avatarUpdatedAt !== undefined
      ? { avatarUpdatedAt: scenario.avatarUpdatedAt }
      : {}),
    createdAt: scenario.createdAt || existing?.createdAt || now,
    updatedAt: scenario.updatedAt || now,
  };
}

export function listScenarios(dir: string = SCENARIOS_DIR): ScenarioCard[] {
  return scanScenariosWithFolders(dir).map((entry) => entry.scenario);
}

export function getScenario(
  id: string,
  dir: string = SCENARIOS_DIR,
): ScenarioCard | null {
  return findScenarioWithFolder(id, dir)?.scenario ?? null;
}

export function createScenario(
  input: ScenarioCardInput,
  dir: string = SCENARIOS_DIR,
): ScenarioCard {
  const existing = listScenarios(dir);
  const now = new Date().toISOString();
  const id = nextUniqueScenarioId(existing);
  const record = normalizeScenarioRecord({
    ...input,
    id,
    name: input.name.trim(),
    content: input.content ?? "",
    tags: input.tags ?? [],
    spec: "bobbinloom_scenario",
    specVersion: input.specVersion ?? "1.0",
    createdAt: now,
    updatedAt: now,
  });

  const slug = uniqueSlug(slugify(record.name), scenarioSlugs(dir));
  ensureStoreDir(scenarioFolderPath(dir, slug));
  atomicWriteJson(scenarioFilePath(dir, slug), record);
  return record;
}

function writeScenarioWithHit(
  scenario: ScenarioCard,
  hit: ScenarioFolderHit | null,
  dir: string,
): ScenarioCard {
  const desiredSlug = slugify(scenario.name);
  let slug: string;
  let renamedFiles = new Map<string, string>();

  if (hit) {
    const oldSlug = hit.slug;
    const oldDesiredSlug = slugify(hit.scenario.name);
    if (desiredSlug !== oldDesiredSlug && desiredSlug !== oldSlug) {
      slug = uniqueSlug(desiredSlug, scenarioSlugs(dir));
      renamedFiles = moveScenarioFolder(dir, oldSlug, slug);
    } else {
      slug = oldSlug;
    }
  } else {
    slug = uniqueSlug(desiredSlug, scenarioSlugs(dir));
  }

  ensureStoreDir(scenarioFolderPath(dir, slug));

  const updatedCustomPortrait =
    scenario.customPortrait && renamedFiles.has(scenario.customPortrait)
      ? renamedFiles.get(scenario.customPortrait)
      : scenario.customPortrait;
  const updatedProfileImage =
    scenario.profileImage && renamedFiles.has(scenario.profileImage)
      ? renamedFiles.get(scenario.profileImage)
      : scenario.profileImage;

  const recordToSave = normalizeScenarioRecord(
    {
      ...scenario,
      ...(updatedCustomPortrait !== undefined
        ? { customPortrait: updatedCustomPortrait }
        : {}),
      ...(updatedProfileImage !== undefined
        ? { profileImage: updatedProfileImage }
        : {}),
    },
    hit?.scenario,
  );

  atomicWriteJson(scenarioFilePath(dir, slug), recordToSave);
  return recordToSave;
}

export function saveScenario(
  scenario: ScenarioCard,
  dir: string = SCENARIOS_DIR,
): ScenarioCard {
  const hit = findScenarioWithFolder(scenario.id, dir);
  return writeScenarioWithHit(scenario, hit, dir);
}

export function updateScenario(
  id: string,
  updates: Partial<Omit<ScenarioCard, "id">>,
  dir: string = SCENARIOS_DIR,
): ScenarioCard | null {
  const hit = findScenarioWithFolder(id, dir);
  if (!hit) return null;

  const now = new Date().toISOString();
  const merged: ScenarioCard = {
    ...hit.scenario,
    ...updates,
    id: hit.scenario.id,
    createdAt: hit.scenario.createdAt,
    updatedAt: updates.updatedAt ?? now,
  };
  return writeScenarioWithHit(merged, hit, dir);
}

export function deleteScenario(
  id: string,
  dir: string = SCENARIOS_DIR,
): boolean {
  const folder = findFolderContainingId(dir, id);
  if (!folder) return false;
  const backup = quarantineFolder(folder);
  console.log(
    `[store] scenario ${id} deleted — folder quarantined${backup ? ` to ${backup}` : ""}`,
  );
  return true;
}

export function duplicateScenario(
  id: string,
  dir: string = SCENARIOS_DIR,
): ScenarioCard | null {
  const hit = findScenarioWithFolder(id, dir);
  if (!hit) return null;

  const { scenario: source, folder: sourceFolder, slug: sourceSlug } = hit;
  const now = new Date().toISOString();
  const copyName = `${source.name} (Copy)`;
  const targetSlug = uniqueSlug(slugify(copyName), scenarioSlugs(dir));
  const targetFolder = scenarioFolderPath(dir, targetSlug);
  ensureStoreDir(targetFolder);

  let copiedCoverName: string | undefined;
  const existingCoverPath = coverFileFor(source, sourceFolder, sourceSlug);
  if (existingCoverPath) {
    const ext = normalizeCoverExt(
      existingCoverPath.split(".").pop() ?? "webp",
    );
    const destName = `${targetSlug}.${ext}`;
    try {
      copyFileSync(existingCoverPath, join(targetFolder, destName));
      copiedCoverName = destName;
    } catch (err) {
      console.warn(
        `[store] failed to copy cover for duplicated scenario ${source.id}:`,
        err,
      );
      copiedCoverName = undefined;
    }
  }

  const duplicated: ScenarioCard = normalizeScenarioRecord({
    ...structuredClone(source),
    id: `scen_${Date.now()}_${randomUUID().slice(0, 6)}`,
    name: copyName,
    customPortrait: copiedCoverName,
    profileImage: undefined,
    ...(copiedCoverName ? { avatarUpdatedAt: Date.now() } : { avatarUpdatedAt: undefined }),
    createdAt: now,
    updatedAt: now,
  });

  atomicWriteJson(scenarioFilePath(dir, targetSlug), duplicated);
  return duplicated;
}

export function getScenarioCoverPath(
  id: string,
  dir: string = SCENARIOS_DIR,
): string | null {
  const hit = findScenarioWithFolder(id, dir);
  if (!hit) return null;
  return coverFileFor(hit.scenario, hit.folder, hit.slug);
}

export async function saveScenarioCover(
  id: string,
  buffer: Buffer,
  fallbackExt: string = "png",
  dir: string = SCENARIOS_DIR,
): Promise<ScenarioCard | null> {
  // Fast existence pre-check before stripping/transcoding potentially large uploads.
  if (!findScenarioWithFolder(id, dir)) return null;

  // Strip any embedded card metadata (`chara`/`ccv3` PNG chunks or WebP `BLOM` chunks)
  // before transcoding/persisting so excluded fields like `system_prompt` can never
  // leak onto disk if `sharp` falls back to saving raw image bytes.
  const sanitizedBuffer = stripEmbeddedCardMetadata(buffer);
  const transcoded = await transcodeToWebp(
    sanitizedBuffer,
    isWebpBuffer(sanitizedBuffer) ? "webp" : normalizeCoverExt(fallbackExt),
  );

  // Re-resolve after the async transcode boundary so a concurrent rename or delete
  // never resurrects an old slug folder or persists a dangling `customPortrait` ref.
  const freshHit = findScenarioWithFolder(id, dir);
  if (!freshHit) return null;

  const { scenario, folder, slug } = freshHit;
  ensureStoreDir(folder);

  const cleanExt = normalizeCoverExt(transcoded.ext);
  const filename = `${slug}.${cleanExt}`;

  const staleCandidates = new Set<string>();
  for (const ext of COVER_EXTS) {
    staleCandidates.add(`${slug}.${ext}`);
    staleCandidates.add(`portrait.${ext}`);
  }
  if (
    scenario.customPortrait &&
    isSafeSingleFileName(scenario.customPortrait)
  ) {
    staleCandidates.add(scenario.customPortrait);
  }
  for (const candidate of staleCandidates) {
    if (candidate === filename) continue;
    const p = join(folder, candidate);
    if (isExistingFile(p)) {
      try {
        unlinkSync(p);
      } catch {
        /* ignore */
      }
    }
  }

  atomicWriteFile(join(folder, filename), transcoded.bytes);
  const now = new Date().toISOString();
  return writeScenarioWithHit(
    {
      ...scenario,
      customPortrait: filename,
      avatarUpdatedAt: Date.now(),
      updatedAt: now,
    },
    freshHit,
    dir,
  );
}

export function readScenarioCover(
  id: string,
  dir: string = SCENARIOS_DIR,
): { path: string; bytes: Buffer; mimeType: string; ext: string } | null {
  const coverPath = getScenarioCoverPath(id, dir);
  if (!coverPath) return null;
  try {
    const bytes = readFileSync(coverPath);
    const ext = normalizeCoverExt(coverPath.split(".").pop() ?? "png");
    return {
      path: coverPath,
      bytes,
      mimeType: mimeTypeForCoverExt(ext),
      ext,
    };
  } catch {
    return null;
  }
}

export function deleteScenarioCover(
  id: string,
  dir: string = SCENARIOS_DIR,
): ScenarioCard | null {
  const hit = findScenarioWithFolder(id, dir);
  if (!hit) return null;

  const { scenario, folder, slug } = hit;
  const candidates = new Set<string>();
  for (const ext of COVER_EXTS) {
    candidates.add(`${slug}.${ext}`);
    candidates.add(`portrait.${ext}`);
  }
  if (
    scenario.customPortrait &&
    isSafeSingleFileName(scenario.customPortrait)
  ) {
    candidates.add(scenario.customPortrait);
  }
  for (const candidate of candidates) {
    const p = join(folder, candidate);
    if (isExistingFile(p)) {
      try {
        unlinkSync(p);
      } catch {
        /* ignore */
      }
    }
  }

  const now = new Date().toISOString();
  return writeScenarioWithHit(
    {
      ...scenario,
      customPortrait: undefined,
      avatarUpdatedAt: Date.now(),
      updatedAt: now,
    },
    hit,
    dir,
  );
}

/**
 * Single-pass batch cover lookup for all scenarios in `dir`, pre-populating
 * positive and negative (`null`) cache entries for `resolvePlaythroughCover`
 * so shelf listings avoid O(S * M) directory re-scans.
 */
export function resolveAllScenarioCovers(
  dir: string = SCENARIOS_DIR,
): Map<string, { id: string; name: string; avatarUpdatedAt?: number } | null> {
  const covers = new Map<
    string,
    { id: string; name: string; avatarUpdatedAt?: number } | null
  >();
  for (const { scenario, folder, slug } of scanScenariosWithFolders(dir)) {
    const coverPath = coverFileFor(scenario, folder, slug);
    covers.set(
      scenario.id,
      coverPath
        ? {
            id: scenario.id,
            name: scenario.name,
            ...(scenario.avatarUpdatedAt !== undefined
              ? { avatarUpdatedAt: scenario.avatarUpdatedAt }
              : {}),
          }
        : null,
    );
  }
  return covers;
}

/**
 * Resolve a linked Scenario Card's cover metadata for Priority #3 of
 * `resolvePlaythroughCover` (ADR-0004). Returns `null` when the scenario
 * does not exist or has no cover art on disk.
 */
export function resolveScenarioCover(
  id: string,
  dir: string = SCENARIOS_DIR,
): { id: string; name: string; avatarUpdatedAt?: number } | null {
  const hit = findScenarioWithFolder(id, dir);
  if (!hit) return null;
  const coverPath = coverFileFor(hit.scenario, hit.folder, hit.slug);
  if (!coverPath) return null;
  return {
    id: hit.scenario.id,
    name: hit.scenario.name,
    ...(hit.scenario.avatarUpdatedAt !== undefined
      ? { avatarUpdatedAt: hit.scenario.avatarUpdatedAt }
      : {}),
  };
}

/**
 * Resolve a playthrough's dual-source Scenario context (linked Scenario Card +
 * optional Local Story Hook) for auxiliary consumers (ADR-0004).
 * Accepts either a `scenariosDir` path string or an injectable lookup function.
 */
export function resolvePlaythroughScenarioText(
  playthrough: Pick<
    Playthrough,
    | "scenarioId"
    | "scenarioDescription"
    | "playerCharacter"
    | "characters"
    | "activeCharacters"
  >,
  scenariosDirOrLookup?: string | ((id: string) => ScenarioCard | null),
): string {
  const scenarioId = playthrough.scenarioId?.trim();
  const scenarioCard = scenarioId
    ? typeof scenariosDirOrLookup === "function"
      ? scenariosDirOrLookup(scenarioId)
      : getScenario(scenarioId, scenariosDirOrLookup)
    : null;
  const activeSet = new Set(playthrough.activeCharacters ?? []);
  const activeCastNames = playthrough.characters
    .filter((c) => activeSet.has(c.id))
    .map((c) => c.name);
  return composeScenarioContext(playthrough, scenarioCard, activeCastNames);
}
