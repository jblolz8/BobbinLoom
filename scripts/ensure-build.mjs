import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const CLIENT_INPUT_FILES = [
  "index.html",
  "package.json",
  "package-lock.json",
  "vite.config.ts",
  "tsconfig.json",
];

const CLIENT_INPUT_DIRS = [
  "src/client",
  "src/engine",
  "src/schemas",
  "public",
];

function findNewerFile(dirPath, thresholdMs, rootDir) {
  let entries;
  try {
    entries = readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries) {
    const full = join(dirPath, entry.name);
    if (entry.isDirectory()) {
      const hit = findNewerFile(full, thresholdMs, rootDir);
      if (hit) return hit;
    } else if (entry.isFile()) {
      try {
        if (statSync(full).mtimeMs > thresholdMs) {
          return relative(rootDir, full).replace(/\\/g, "/");
        }
      } catch {
        // Ignore transient stat failures on individual files
      }
    }
  }
  return null;
}

/**
 * Pure headless check determining whether the Vite production bundle (`dist/`)
 * is stale relative to client-relevant inputs (explicitly excluding `src/server/`
 * and `tests/` so server-only edits do not trigger redundant rebuilds).
 */
export function isClientBuildStale(rootDir, opts = {}) {
  if (
    opts.force === true ||
    opts.envForce === true ||
    process.env.FORCE_BUILD === "1" ||
    process.env.FORCE_BUILD === "true"
  ) {
    return { stale: true, reason: "forced" };
  }

  const distIndex = join(rootDir, "dist", "index.html");
  const distAssets = join(rootDir, "dist", "assets");

  if (!existsSync(distIndex)) {
    return { stale: true, reason: "dist/index.html missing" };
  }
  if (!existsSync(distAssets)) {
    return { stale: true, reason: "dist/assets missing" };
  }
  let assetEntries;
  try {
    assetEntries = readdirSync(distAssets);
  } catch {
    return { stale: true, reason: "dist/assets unreadable" };
  }
  if (assetEntries.length === 0) {
    return { stale: true, reason: "dist/assets empty" };
  }

  let distMtimeMs;
  try {
    distMtimeMs = statSync(distIndex).mtimeMs;
  } catch {
    return { stale: true, reason: "dist/index.html unreadable" };
  }

  for (const relFile of CLIENT_INPUT_FILES) {
    const full = join(rootDir, relFile);
    if (!existsSync(full)) continue;
    try {
      if (statSync(full).mtimeMs > distMtimeMs) {
        return { stale: true, reason: `input newer than dist: ${relFile}` };
      }
    } catch {
      return { stale: true, reason: `cannot stat ${relFile}` };
    }
  }

  for (const relDir of CLIENT_INPUT_DIRS) {
    const fullDir = join(rootDir, relDir);
    if (!existsSync(fullDir)) continue;
    const newer = findNewerFile(fullDir, distMtimeMs, rootDir);
    if (newer) {
      return { stale: true, reason: `input newer than dist: ${newer}` };
    }
  }

  return { stale: false, reason: "up-to-date" };
}

/**
 * Builds the Vite client bundle only when `isClientBuildStale` reports stale.
 * Spawns `node node_modules/vite/bin/vite.js build` directly to avoid Windows
 * `spawnSync("npm.cmd")` shell-quoting / `EINVAL` pitfalls on Node 20+.
 */
export function ensureClientBuild(rootDir, opts = {}) {
  const check = isClientBuildStale(rootDir, { force: opts.force });
  if (!check.stale) {
    return { rebuilt: false, reason: check.reason, status: 0 };
  }

  const runBuild =
    opts.spawnVite ??
    (() => {
      const viteBin = resolve(rootDir, "node_modules", "vite", "bin", "vite.js");
      if (!existsSync(viteBin)) {
        console.error(
          "[FAIL] Vite binary not found at node_modules/vite/bin/vite.js — run npm install first.",
        );
        return 1;
      }
      const res = spawnSync(process.execPath, [viteBin, "build"], {
        cwd: rootDir,
        stdio: "inherit",
      });
      if (res.error) {
        console.error(res.error);
        return 1;
      }
      return res.status ?? 1;
    });

  const status = runBuild();
  return { rebuilt: true, reason: check.reason, status };
}

const isDirectEntry =
  typeof process.argv[1] === "string" &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isDirectEntry) {
  const rootDir = resolve(fileURLToPath(import.meta.url), "..", "..");
  const force = process.argv.includes("--force");
  const outcome = ensureClientBuild(rootDir, { force });
  if (!outcome.rebuilt) {
    console.log(
      "Client bundle is up to date — skipping rebuild (pass --force or set FORCE_BUILD=1 to rebuild).",
    );
  }
  process.exit(outcome.status);
}
