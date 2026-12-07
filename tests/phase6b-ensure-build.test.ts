import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface StaleCheckResult {
  stale: boolean;
  reason: string;
}

interface EnsureBuildResult {
  rebuilt: boolean;
  reason: string;
  status: number;
}

interface EnsureBuildModule {
  isClientBuildStale(
    rootDir: string,
    opts?: { force?: boolean; envForce?: boolean },
  ): StaleCheckResult;
  ensureClientBuild(
    rootDir: string,
    opts?: { force?: boolean; spawnVite?: () => number },
  ): EnsureBuildResult;
}

const ensureBuildUrl = pathToFileURL(
  resolve(process.cwd(), "scripts", "ensure-build.mjs"),
).href;
const { isClientBuildStale, ensureClientBuild } = (await import(
  ensureBuildUrl
)) as EnsureBuildModule;

const tempDirs: string[] = [];
let savedForceBuild: string | undefined;

function createTempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "bobbinloom-ensure-build-"));
  tempDirs.push(dir);
  return dir;
}

function writeFixtureFile(
  rootDir: string,
  relPath: string,
  content = "",
  mtimeSec?: number,
): string {
  const fullPath = join(rootDir, relPath);
  mkdirSync(dirname(fullPath), { recursive: true });
  writeFileSync(fullPath, content, "utf8");
  if (mtimeSec !== undefined) {
    utimesSync(fullPath, mtimeSec, mtimeSec);
  }
  return fullPath;
}

describe("scripts/ensure-build.mjs", () => {
  beforeEach(() => {
    savedForceBuild = process.env.FORCE_BUILD;
    delete process.env.FORCE_BUILD;
  });

  afterEach(() => {
    if (savedForceBuild === undefined) {
      delete process.env.FORCE_BUILD;
    } else {
      process.env.FORCE_BUILD = savedForceBuild;
    }
    vi.restoreAllMocks();
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it("ensureBuild_missingEmptyOrUnreadableDist_reportsExactStaleReasons", () => {
    const root = createTempRoot();
    writeFixtureFile(root, "index.html", "<!doctype html>", 1_700_000_000);
    writeFixtureFile(root, "package.json", "{}", 1_700_000_000);
    writeFixtureFile(
      root,
      "src/client/App.tsx",
      "export function App() { return null; }",
      1_700_000_000,
    );

    expect(isClientBuildStale(root)).toEqual({
      stale: true,
      reason: "dist/index.html missing",
    });

    writeFixtureFile(root, "dist/index.html", "<html></html>", 1_700_000_000);
    expect(isClientBuildStale(root)).toEqual({
      stale: true,
      reason: "dist/assets missing",
    });

    const distAssetsPath = join(root, "dist", "assets");
    mkdirSync(distAssetsPath, { recursive: true });
    expect(isClientBuildStale(root)).toEqual({
      stale: true,
      reason: "dist/assets empty",
    });

    rmSync(distAssetsPath, { recursive: true, force: true });
    writeFileSync(distAssetsPath, "not-a-directory", "utf8");
    expect(isClientBuildStale(root)).toEqual({
      stale: true,
      reason: "dist/assets unreadable",
    });
  });

  it("ensureBuild_mtimeBoundariesAndClientOnlyInputFiltering", () => {
    const root = createTempRoot();
    const t = 1_700_000_000;

    writeFixtureFile(root, "dist/index.html", "<html></html>", t);
    writeFixtureFile(root, "dist/assets/app.js", "console.log(1);", t);

    const clientInputs = [
      "index.html",
      "package.json",
      "package-lock.json",
      "vite.config.ts",
      "tsconfig.json",
      "src/client/components/App.tsx",
      "src/engine/engine.ts",
      "src/schemas/index.ts",
      "public/favicon.ico",
    ];
    for (const relPath of clientInputs) {
      writeFixtureFile(root, relPath, `// ${relPath}`, t);
    }

    expect(isClientBuildStale(root)).toEqual({
      stale: false,
      reason: "up-to-date",
    });

    writeFixtureFile(root, "src/server/index.ts", "export {};", t + 10);
    writeFixtureFile(root, "tests/foo.test.ts", "export {};", t + 10);
    writeFixtureFile(root, "docs/notes.md", "# notes", t + 10);

    expect(isClientBuildStale(root)).toEqual({
      stale: false,
      reason: "up-to-date",
    });

    const trackedClientInputs = [
      "src/client/components/App.tsx",
      "src/engine/engine.ts",
      "src/schemas/index.ts",
      "public/favicon.ico",
      "package.json",
    ];
    for (const relPath of trackedClientInputs) {
      const fullPath = join(root, relPath);
      utimesSync(fullPath, t + 20, t + 20);
      expect(isClientBuildStale(root)).toEqual({
        stale: true,
        reason: `input newer than dist: ${relPath}`,
      });
      utimesSync(fullPath, t - 10, t - 10);
    }

    expect(isClientBuildStale(root)).toEqual({
      stale: false,
      reason: "up-to-date",
    });
  });

  it("ensureBuild_forceFlagsSpawnViteInjectionAndMissingBinary", () => {
    const root = createTempRoot();
    const t = 1_700_000_000;
    writeFixtureFile(root, "dist/index.html", "<html></html>", t);
    writeFixtureFile(root, "dist/assets/app.js", "console.log(1);", t);
    writeFixtureFile(root, "src/client/App.tsx", "export {};", t);

    const prevForceBuild = process.env.FORCE_BUILD;
    try {
      delete process.env.FORCE_BUILD;

      process.env.FORCE_BUILD = "0";
      expect(isClientBuildStale(root)).toEqual({
        stale: false,
        reason: "up-to-date",
      });

      process.env.FORCE_BUILD = "false";
      expect(isClientBuildStale(root)).toEqual({
        stale: false,
        reason: "up-to-date",
      });

      process.env.FORCE_BUILD = "1";
      expect(isClientBuildStale(root)).toEqual({
        stale: true,
        reason: "forced",
      });

      process.env.FORCE_BUILD = "true";
      expect(isClientBuildStale(root)).toEqual({
        stale: true,
        reason: "forced",
      });

      delete process.env.FORCE_BUILD;

      expect(isClientBuildStale(root, { envForce: true })).toEqual({
        stale: true,
        reason: "forced",
      });
      expect(isClientBuildStale(root, { force: true })).toEqual({
        stale: true,
        reason: "forced",
      });

      const skippedSpawn = vi.fn(() => 0);
      expect(ensureClientBuild(root, { spawnVite: skippedSpawn })).toEqual({
        rebuilt: false,
        reason: "up-to-date",
        status: 0,
      });
      expect(skippedSpawn).not.toHaveBeenCalled();

      const failingSpawn = vi.fn(() => 2);
      expect(
        ensureClientBuild(root, { force: true, spawnVite: failingSpawn }),
      ).toEqual({
        rebuilt: true,
        reason: "forced",
        status: 2,
      });
      expect(failingSpawn).toHaveBeenCalledTimes(1);

      const staleRoot = createTempRoot();
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      expect(ensureClientBuild(staleRoot)).toEqual({
        rebuilt: true,
        reason: "dist/index.html missing",
        status: 1,
      });
      expect(errorSpy).toHaveBeenCalledTimes(1);
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining("node_modules/vite/bin/vite.js"),
      );
    } finally {
      if (prevForceBuild === undefined) {
        delete process.env.FORCE_BUILD;
      } else {
        process.env.FORCE_BUILD = prevForceBuild;
      }
    }
  });
});
