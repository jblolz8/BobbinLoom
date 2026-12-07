import { existsSync, readdirSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import type { LorebookFile, LorebookSummary } from "../../schemas";
import { atomicWriteJson, readJsonFile } from "../persistence";
import { uniqueSlug } from "../slugs";
import { ensureStoreDir } from "./shared";

// ── Lorebook store ──

export const LOREBOOKS_DIR = join(process.cwd(), "data", "lorebooks");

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
  const actualPath = dir ? join(dir, `${id}.json`) : lorebookPath(id);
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
