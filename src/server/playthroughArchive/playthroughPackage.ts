import { randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import {
  remapPlaythroughIdentity,
  remapPlaythroughImageRefs,
  repairMemoryEventTurns,
  stripSnapshotEmbeddings,
} from "../../engine/engine";
import { PlaythroughSchema, type Playthrough } from "../../schemas";
import { migratePlaythrough } from "../dataMigrations";
import {
  imageFilePath,
  isValidImageFileName,
  mimeForFile,
  saveImageBytes,
} from "../imageStore";
import { slugify } from "../slugs";
import {
  collectPlaythroughImageRefs,
  getPlaythroughRecord,
  invalidatePlaythroughCache,
  linkOrCopyFile,
  listPlaythroughTimelines,
  listScenarios,
  playthroughFolderPath,
  playthroughImagesDir,
  updatePlaythroughRecord,
} from "../store";
import { decodeZip, encodeZip, isZipBuffer, type ZipWriteEntry } from "./zip";

export const PLAYTHROUGH_ARCHIVE_SPEC = "bobbinloom_playthrough";
export const PLAYTHROUGH_ARCHIVE_SPEC_VERSION = 1;

const ArchiveManifestSchema = z.object({
  spec: z.literal(PLAYTHROUGH_ARCHIVE_SPEC),
  specVersion: z.number().int().min(1),
  exportedAt: z.string(),
  includeTimelines: z.boolean(),
  rootPlaythroughId: z.string(),
  entries: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      path: z.string(),
      isRoot: z.boolean().optional(),
    }),
  ),
  warnings: z.array(z.string()).optional(),
});

export type PlaythroughArchiveManifest = z.infer<typeof ArchiveManifestSchema>;

export interface PlaythroughArchiveDirs {
  dataDir: string;
  imagesDir: string;
  /** Optional scenario library dir for non-fatal missing-scenario warnings on import. */
  scenariosDir?: string;
}

export interface ExportPlaythroughArchiveResult {
  zip: Buffer;
  fileName: string;
  playthroughCount: number;
  imageCount: number;
  warnings: string[];
}

export interface ImportPlaythroughArchiveResult {
  /** Primary (root) imported playthrough ready to open. */
  playthrough: Playthrough;
  /** Total playthrough records imported (1 for standalone, N for timeline tree). */
  importedCount: number;
  /** Distinct image files written across imported playthrough folders. */
  imageCount: number;
  /** Non-fatal warnings (e.g. referenced images missing from archive). */
  warnings: string[];
}

function sortRecordsRootFirst(records: readonly Playthrough[]): Playthrough[] {
  return [...records].sort((a, b) => {
    const aIsRoot = !a.isTimelineBranch && !a.parentBranchId ? 0 : 1;
    const bIsRoot = !b.isTimelineBranch && !b.parentBranchId ? 0 : 1;
    if (aIsRoot !== bIsRoot) return aIsRoot - bIsRoot;
    const aSelfRoot = a.rootPlaythroughId === a.id ? 0 : 1;
    const bSelfRoot = b.rootPlaythroughId === b.id ? 0 : 1;
    if (aSelfRoot !== bSelfRoot) return aSelfRoot - bSelfRoot;
    const turnDiff = (a.createdFromTurn ?? 0) - (b.createdFromTurn ?? 0);
    if (turnDiff !== 0) return turnDiff;
    return a.createdAt.localeCompare(b.createdAt);
  });
}

export function buildArchiveFileName(
  name: string,
  includeTimelines: boolean,
): string {
  const slug = slugify(name) || "playthrough";
  return includeTimelines
    ? `${slug}.timelines.blplay.zip`
    : `${slug}.blplay.zip`;
}

/**
 * Bundle a single playthrough (or its entire Timeline Tree when
 * `includeTimelines` is true) plus all referenced image files into a zero-dep
 * portable `.blplay.zip` archive.
 */
export function exportPlaythroughArchive(
  id: string,
  opts: PlaythroughArchiveDirs & { includeTimelines?: boolean },
): ExportPlaythroughArchiveResult | null {
  const primary = getPlaythroughRecord(opts.dataDir, id);
  if (!primary) return null;

  let records: Playthrough[];
  let includeTimelines = Boolean(opts.includeTimelines);

  if (includeTimelines) {
    const family = listPlaythroughTimelines(opts.dataDir, id);
    if (family.length > 1) {
      records = sortRecordsRootFirst(family);
    } else {
      records = [primary];
      includeTimelines = false;
    }
  } else {
    records = [primary];
  }

  const zipEntries: ZipWriteEntry[] = [];
  const manifestEntries: PlaythroughArchiveManifest["entries"] = [];
  const warnings: string[] = [];
  const addedImages = new Set<string>();

  for (let i = 0; i < records.length; i++) {
    const pt = records[i];
    // Strip legacy historical snapshot embeddings on every exported branch (ADR-0002 / BUG-106).
    stripSnapshotEmbeddings(pt);
    const entryPath = includeTimelines
      ? `playthroughs/${pt.id}.json`
      : "playthrough.json";
    manifestEntries.push({
      id: pt.id,
      name: pt.name,
      path: entryPath,
      isRoot: i === 0,
    });
    zipEntries.push({
      name: entryPath,
      data: Buffer.from(JSON.stringify(pt, null, 2), "utf8"),
      compress: true,
    });

    for (const file of collectPlaythroughImageRefs(pt)) {
      if (addedImages.has(file)) continue;
      if (!isValidImageFileName(file)) {
        warnings.push(`Skipped invalid image reference: ${file}`);
        continue;
      }
      const diskPath = imageFilePath(file, opts.imagesDir, opts.dataDir, pt.id);
      if (!diskPath) {
        warnings.push(`Missing referenced image omitted from archive: ${file}`);
        continue;
      }
      try {
        const bytes = readFileSync(diskPath);
        zipEntries.push({
          name: `images/${file}`,
          data: bytes,
          compress: false, // Already-compressed WebP/PNG/JPG — STORE (method 0)
        });
        addedImages.add(file);
      } catch {
        warnings.push(`Failed to read referenced image: ${file}`);
      }
    }
  }

  const rootRecord = records[0];
  const manifest: PlaythroughArchiveManifest = {
    spec: PLAYTHROUGH_ARCHIVE_SPEC,
    specVersion: PLAYTHROUGH_ARCHIVE_SPEC_VERSION,
    exportedAt: new Date().toISOString(),
    includeTimelines,
    rootPlaythroughId: rootRecord.id,
    entries: manifestEntries,
    ...(warnings.length > 0 ? { warnings } : {}),
  };

  const orderedEntries: ZipWriteEntry[] = [
    {
      name: "manifest.json",
      data: Buffer.from(JSON.stringify(manifest, null, 2), "utf8"),
      compress: true,
    },
    ...zipEntries,
  ];

  return {
    zip: encodeZip(orderedEntries),
    fileName: buildArchiveFileName(rootRecord.name, includeTimelines),
    playthroughCount: records.length,
    imageCount: addedImages.size,
    warnings,
  };
}

function parseAndValidatePlaythrough(raw: unknown, label: string): Playthrough {
  const migrated = migratePlaythrough(raw);
  if (!migrated.ok) {
    throw new Error(`Invalid playthrough data (${label}): ${migrated.reason}`);
  }
  const validated = PlaythroughSchema.safeParse(migrated.data);
  if (!validated.success) {
    const details = validated.error.issues
      .slice(0, 5)
      .map((i) => `${i.path.join(".") || "root"}: ${i.message}`)
      .join("; ");
    throw new Error(`Invalid playthrough schema (${label}): ${details}`);
  }
  const pt = validated.data;
  repairMemoryEventTurns(pt);
  stripSnapshotEmbeddings(pt);
  return pt;
}

/**
 * Import a `.blplay.zip` playthrough archive (single story or Timeline Tree)
 * OR a bare `.json` playthrough backup into `dataDir`.
 *
 * Always mints fresh `play_` and `branch_` IDs across root, characters,
 * memory events, memory layers, and snapshots so re-importing never collides
 * with or overwrites existing local playthroughs.
 */
export function importPlaythroughArchive(
  bytes: Buffer,
  opts: PlaythroughArchiveDirs & { fileName?: string },
): ImportPlaythroughArchiveResult {
  if (!bytes || bytes.length === 0) {
    throw new Error("Import file is empty");
  }

  const warnings: string[] = [];
  const rawRecords: Playthrough[] = [];
  const imageBuffers = new Map<string, Buffer>();
  let preserveTreeLineage = false;

  if (isZipBuffer(bytes)) {
    const entries = decodeZip(bytes);
    const manifestBuf = entries.get("manifest.json");

    // Collect validated images under `images/<sha256>.<ext>`
    for (const [entryName, entryData] of entries) {
      if (!entryName.startsWith("images/")) continue;
      const base = entryName.slice("images/".length);
      if (base.includes("/") || !isValidImageFileName(base)) {
        warnings.push(`Ignored unexpected image entry: ${entryName}`);
        continue;
      }
      imageBuffers.set(base, entryData);
    }

    if (manifestBuf) {
      let manifestRaw: unknown;
      try {
        manifestRaw = JSON.parse(manifestBuf.toString("utf8"));
      } catch {
        throw new Error("Archive manifest.json is not valid JSON");
      }
      const parsedManifest = ArchiveManifestSchema.safeParse(manifestRaw);
      if (!parsedManifest.success) {
        throw new Error("Archive manifest.json is invalid or unsupported");
      }
      const manifest = parsedManifest.data;
      if (manifest.entries.length === 0) {
        throw new Error("Archive contains no playthrough records");
      }

      // Put the designated root entry first so remapping identifies the primary root cleanly.
      const orderedManifestEntries = [...manifest.entries].sort((a, b) => {
        const aRoot =
          a.isRoot || a.id === manifest.rootPlaythroughId ? 0 : 1;
        const bRoot =
          b.isRoot || b.id === manifest.rootPlaythroughId ? 0 : 1;
        return aRoot - bRoot;
      });

      for (const item of orderedManifestEntries) {
        const jsonBuf = entries.get(item.path);
        if (!jsonBuf) {
          throw new Error(`Archive is missing playthrough entry: ${item.path}`);
        }
        let parsedJson: unknown;
        try {
          parsedJson = JSON.parse(jsonBuf.toString("utf8"));
        } catch {
          throw new Error(`Archive entry ${item.path} is not valid JSON`);
        }
        rawRecords.push(parseAndValidatePlaythrough(parsedJson, item.path));
      }
      preserveTreeLineage =
        manifest.includeTimelines && rawRecords.length > 1;
    } else {
      // Fallback for hand-zipped playthrough archives without manifest.json
      const direct = entries.get("playthrough.json");
      if (direct) {
        let parsedJson: unknown;
        try {
          parsedJson = JSON.parse(direct.toString("utf8"));
        } catch {
          throw new Error("Archive playthrough.json is not valid JSON");
        }
        rawRecords.push(
          parseAndValidatePlaythrough(parsedJson, "playthrough.json"),
        );
      } else {
        const jsonPaths = [...entries.keys()].filter(
          (k) => k.endsWith(".json") && !k.startsWith("images/"),
        );
        if (jsonPaths.length === 0) {
          throw new Error("Archive contains no playthrough JSON file");
        }
        for (const p of jsonPaths) {
          let parsedJson: unknown;
          try {
            parsedJson = JSON.parse(entries.get(p)!.toString("utf8"));
          } catch {
            throw new Error(`Archive entry ${p} is not valid JSON`);
          }
          rawRecords.push(parseAndValidatePlaythrough(parsedJson, p));
        }
        preserveTreeLineage = rawRecords.length > 1;
        if (preserveTreeLineage) {
          const ordered = sortRecordsRootFirst(rawRecords);
          rawRecords.splice(0, rawRecords.length, ...ordered);
        }
      }
    }
  } else {
    // Bare JSON playthrough recovery
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(bytes.toString("utf8"));
    } catch {
      throw new Error(
        "File is neither a valid .blplay.zip archive nor a valid playthrough JSON file",
      );
    }
    rawRecords.push(
      parseAndValidatePlaythrough(
        parsedJson,
        opts.fileName ?? "playthrough.json",
      ),
    );
  }

  // Pass 1: Mint fresh IDs & branch IDs for every imported record (rejecting duplicates).
  const idMap = new Map<string, string>();
  const branchIdMap = new Map<string, string>();
  for (const pt of rawRecords) {
    if (idMap.has(pt.id)) {
      throw new Error(`Archive contains duplicate playthrough id: ${pt.id}`);
    }
    if (branchIdMap.has(pt.branchId)) {
      throw new Error(
        `Archive contains duplicate branch id: ${pt.branchId}`,
      );
    }
    idMap.set(pt.id, `play_${randomUUID()}`);
    branchIdMap.set(pt.branchId, `branch_${randomUUID()}`);
  }

  const rootNewId = idMap.get(rawRecords[0].id)!;
  const persisted: Playthrough[] = [];
  const createdIds: string[] = [];
  const writtenFiles = new Set<string>();
  /** Hash & write each archive image once, then hardlink/copy into shared sibling branches. */
  const writtenImageCache = new Map<
    string,
    { savedFile: string; diskPath: string }
  >();

  // Pass 2: Remap identities, write/link referenced images into each playthrough's
  // per-playthrough `images/` folder, and persist via `updatePlaythroughRecord`.
  // On any mid-loop failure, roll back every created folder and invalidate cache.
  try {
    for (let i = 0; i < rawRecords.length; i++) {
      const rawPt = rawRecords[i];
      const newId = idMap.get(rawPt.id)!;
      const newBranchId = branchIdMap.get(rawPt.branchId)!;
      createdIds.push(newId);

      let remapped = remapPlaythroughIdentity(rawPt, {
        newId,
        newBranchId,
        preserveLineage: preserveTreeLineage,
        ...(preserveTreeLineage
          ? { branchIdMap, rootPlaythroughId: rootNewId }
          : {}),
      });

      // If tree import, ensure the designated root never carries dangling branch flags.
      if (preserveTreeLineage && i === 0) {
        delete remapped.parentBranchId;
        delete remapped.isTimelineBranch;
        delete remapped.createdFromTurn;
        remapped.rootPlaythroughId = newId;
      }

      const ptImagesDir = playthroughImagesDir(opts.dataDir, newId);
      const fileRenameMap = new Map<string, string>();

      for (const refFile of collectPlaythroughImageRefs(remapped)) {
        const cached = writtenImageCache.get(refFile);
        if (cached) {
          linkOrCopyFile(cached.diskPath, join(ptImagesDir, cached.savedFile));
          writtenFiles.add(`${newId}/${cached.savedFile}`);
          if (cached.savedFile !== refFile) {
            fileRenameMap.set(refFile, cached.savedFile);
          }
          continue;
        }

        const imgBuf = imageBuffers.get(refFile);
        if (!imgBuf) {
          if (isZipBuffer(bytes)) {
            warnings.push(
              `Referenced image "${refFile}" was not present in the archive`,
            );
          }
          continue;
        }
        const saved = saveImageBytes(imgBuf, mimeForFile(refFile), ptImagesDir);
        const savedDiskPath = join(ptImagesDir, saved.file);
        writtenImageCache.set(refFile, {
          savedFile: saved.file,
          diskPath: savedDiskPath,
        });
        writtenFiles.add(`${newId}/${saved.file}`);
        if (saved.file !== refFile) {
          fileRenameMap.set(refFile, saved.file);
        }
      }

      if (fileRenameMap.size > 0) {
        remapped = remapPlaythroughImageRefs(remapped, fileRenameMap);
      }

      updatePlaythroughRecord(opts.dataDir, remapped);
      persisted.push(remapped);
    }

    // Non-fatal check for linked Scenario Cards absent from the local Scenario Library (ADR-0004).
    // Preserves `scenarioId` verbatim so Journal -> Setup can show the missing-scenario indicator.
    const checkedScenarioIds = new Set<string>();
    const referencedScenarioIds: string[] = [];
    for (const pt of persisted) {
      const scenarioId = pt.scenarioId?.trim();
      if (!scenarioId || checkedScenarioIds.has(scenarioId)) continue;
      checkedScenarioIds.add(scenarioId);
      referencedScenarioIds.push(scenarioId);
    }
    if (referencedScenarioIds.length > 0) {
      const existingScenarioIds = new Set(
        listScenarios(opts.scenariosDir).map((s) => s.id),
      );
      for (const scenarioId of referencedScenarioIds) {
        if (!existingScenarioIds.has(scenarioId)) {
          warnings.push(
            `Linked scenario card "${scenarioId}" was not found in the local Scenario Library; attach, swap, or detach it in Journal → Setup.`,
          );
        }
      }
    }
  } catch (err) {
    for (const id of createdIds) {
      try {
        rmSync(playthroughFolderPath(opts.dataDir, id), {
          recursive: true,
          force: true,
        });
      } catch {
        /* best-effort rollback */
      }
    }
    invalidatePlaythroughCache();
    throw err;
  }

  return {
    playthrough: persisted[0],
    importedCount: persisted.length,
    imageCount: writtenFiles.size,
    warnings,
  };
}
