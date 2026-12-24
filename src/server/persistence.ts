import { randomUUID } from "node:crypto";
import {
  closeSync,
  copyFileSync,
  type Dirent,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import {
  mkdir,
  open,
  readFile,
  rename,
  unlink,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";

const CRLF = Buffer.from("\r\n");

/** True when a file or directory entry name is a quarantined backup (`.bak` or `.bak.<timestamp>`). */
export function isBackupEntryName(name: string): boolean {
  return name.endsWith(".bak") || /\.bak\.[^/\\]+$/.test(name);
}

/** True when a file or directory entry name is an in-flight/stale atomic-write temp artifact
 *  (both legacy `*.tmp` and PID/UUID-scoped `*.tmp.<pid>.<id>`). */
export function isTempEntryName(name: string): boolean {
  return /\.tmp(?:\.\d+\.[a-z0-9-]+)?$/i.test(name);
}

function uniqueTmpPath(path: string): string {
  return `${path}.tmp.${process.pid}.${randomUUID()}`;
}

const EOL_PROBE_BYTES = 4096;

/** EOL used by the file already at `path`: CRLF when its first 4 KB contain one, LF
 *  otherwise (including when the file is missing or unreadable). Reading only a
 *  bounded prefix avoids loading multi-MB playthrough JSONs twice per save while
 *  preserving repo-tracked CRLF files (`data/prompt-presets.json`). */
function existingEol(path: string): string {
  let fd: number | undefined;
  try {
    fd = openSync(path, "r");
    const buf = Buffer.allocUnsafe(EOL_PROBE_BYTES);
    const bytesRead = readSync(fd, buf, 0, EOL_PROBE_BYTES, 0);
    return buf.subarray(0, bytesRead).includes(CRLF) ? "\r\n" : "\n";
  } catch {
    return "\n";
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        /* ignore close errors */
      }
    }
  }
}

async function existingEolAsync(path: string): Promise<string> {
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(path, "r");
    const buf = Buffer.allocUnsafe(EOL_PROBE_BYTES);
    const { bytesRead } = await handle.read(buf, 0, EOL_PROBE_BYTES, 0);
    return buf.subarray(0, bytesRead).includes(CRLF) ? "\r\n" : "\n";
  } catch {
    return "\n";
  } finally {
    if (handle) {
      await handle.close().catch(() => {});
    }
  }
}

/** Write JSON to `path` atomically: serialize with 2-space indent (identical
 *  bytes to the writeFileSync calls it replaces), write to a unique `.tmp.*` sibling,
 *  then rename over the target. Rename is atomic on the same filesystem
 *  (Windows renameSync overwrites via MoveFileEx REPLACE_EXISTING). No fsync —
 *  a crash may leave a stale `.tmp.*`, never a corrupt final file. */
export function atomicWriteJson(path: string, data: unknown): void {
  atomicWriteText(path, JSON.stringify(data, null, 2));
}

/** Write plain text to `path` atomically (unique tmp + rename), keeping the file's
 *  existing line endings so an app write can never silently re-style a tracked
 *  file. New files get LF. */
export function atomicWriteText(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const eol = existingEol(path);
  const body = eol === "\n" ? text : text.replace(/\r?\n/g, eol);
  const tmp = uniqueTmpPath(path);
  try {
    writeFileSync(tmp, body, "utf8");
    renameSync(tmp, path);
  } catch (err) {
    try {
      unlinkSync(tmp);
    } catch {
      // best-effort cleanup of partial temp file
    }
    throw err;
  }
}

/** Write raw bytes to `path` atomically (unique tmp + rename). */
export function atomicWriteFile(path: string, data: Buffer): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = uniqueTmpPath(path);
  try {
    writeFileSync(tmp, data);
    renameSync(tmp, path);
  } catch (err) {
    try {
      unlinkSync(tmp);
    } catch {
      // best-effort cleanup of partial temp file
    }
    throw err;
  }
}

/** Async counterpart of `atomicWriteJson` using `node:fs/promises` + unique `.tmp.*` sibling. */
export async function atomicWriteJsonAsync(
  path: string,
  data: unknown,
): Promise<void> {
  await atomicWriteTextAsync(path, JSON.stringify(data, null, 2));
}

/** Async counterpart of `atomicWriteText` preserving existing CRLF/LF line endings. */
export async function atomicWriteTextAsync(
  path: string,
  text: string,
): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const eol = await existingEolAsync(path);
  const body = eol === "\n" ? text : text.replace(/\r?\n/g, eol);
  const tmp = uniqueTmpPath(path);
  try {
    await writeFile(tmp, body, "utf8");
    await rename(tmp, path);
  } catch (err) {
    try {
      await unlink(tmp);
    } catch {
      // best-effort cleanup of partial temp file
    }
    throw err;
  }
}

/** Async counterpart of `atomicWriteFile` using `node:fs/promises` + unique `.tmp.*` sibling. */
export async function atomicWriteFileAsync(
  path: string,
  data: Buffer,
): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tmp = uniqueTmpPath(path);
  try {
    await writeFile(tmp, data);
    await rename(tmp, path);
  } catch (err) {
    try {
      await unlink(tmp);
    } catch {
      // best-effort cleanup of partial temp file
    }
    throw err;
  }
}

/** Format a timestamp suffix like `.bak.20260808-101530`. */
export function timestampSuffix(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}` +
    `-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
  );
}

/** path + suffix, or a timestamped (and collision-suffixed) variant when taken. */
function nextSuffixPath(path: string, suffix: string): string {
  const plain = path + suffix;
  if (!existsSync(plain)) return plain;
  const base = `${plain}.${timestampSuffix()}`;
  if (!existsSync(base)) return base;
  let counter = 1;
  while (existsSync(`${base}.${counter}`)) {
    counter += 1;
  }
  return `${base}.${counter}`;
}

/** Copy `path` to `path + ".bak"` (timestamped if the plain `.bak` already
 *  exists). Returns the backup path, or null on failure. Never deletes. */
export function backupFile(path: string): string | null {
  try {
    if (!existsSync(path)) return null;
    const backup = nextSuffixPath(path, ".bak");
    copyFileSync(path, backup);
    return backup;
  } catch {
    return null;
  }
}

/** Rename `path` to `path + ".bak"` (timestamped if the plain `.bak` already
 *  exists). Returns the new path, or null on failure. Quarantine NEVER deletes
 *  — the data always survives as a sidecar for manual recovery. */
export function quarantineFile(path: string, _reason: string): string | null {
  try {
    if (!existsSync(path)) return null;
    const backup = nextSuffixPath(path, ".bak");
    renameSync(path, backup);
    return backup;
  } catch {
    return null;
  }
}

/** Timestamped `.bak` rename of a directory (quarantine-style, never deletes). */
export function quarantineFolder(dir: string): string | null {
  try {
    if (!existsSync(dir)) return null;
    const target = nextSuffixPath(dir, ".bak");
    renameSync(dir, target);
    return target;
  } catch {
    return null;
  }
}

/** Remove stale `*.tmp` and `*.tmp.<pid>.<uuid>` files in `dir` and its active
 *  non-backup subdirectories (leftovers from crashed atomic writes). Call at
 *  startup or explicit maintenance — NOT inside per-write hot paths where sibling
 *  async writers may hold active temp files. */
export function cleanupStaleTmp(dir: string): void {
  let entries: Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (isBackupEntryName(entry.name)) continue;
    const entryPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      cleanupStaleTmp(entryPath);
    } else if (entry.isFile() && isTempEntryName(entry.name)) {
      try {
        unlinkSync(entryPath);
      } catch {
        // ignore per-file failures — best effort cleanup
      }
    }
  }
}

export type ReadJsonResult =
  | { ok: true; data: unknown }
  | { ok: false; reason: string };

/** Read + parse a JSON file with discriminated failure reasons:
 *  "missing" vs "unparseable: <error message>". */
export function readJsonFile(path: string): ReadJsonResult {
  if (!existsSync(path)) return { ok: false, reason: "missing" };
  try {
    const raw = readFileSync(path, "utf8");
    return { ok: true, data: JSON.parse(raw) as unknown };
  } catch (e) {
    return {
      ok: false,
      reason: `unparseable: ${e instanceof Error ? e.message : String(e)}`,
    };
  }
}

/** Async counterpart of `readJsonFile` using `node:fs/promises`. */
export async function readJsonFileAsync(path: string): Promise<ReadJsonResult> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === "ENOENT") {
      return { ok: false, reason: "missing" };
    }
    return {
      ok: false,
      reason: `unparseable: ${e instanceof Error ? e.message : String(e)}`,
    };
  }
  try {
    return { ok: true, data: JSON.parse(raw) as unknown };
  } catch (e) {
    return {
      ok: false,
      reason: `unparseable: ${e instanceof Error ? e.message : String(e)}`,
    };
  }
}
