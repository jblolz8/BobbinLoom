import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createInitialPlaythrough } from "../src/engine/engine";
import { saveImageBytes } from "../src/server/imageStore";
import {
  exportPlaythroughArchive,
  type ImportPlaythroughArchiveResult,
} from "../src/server/playthroughArchive/playthroughPackage";
import { encodeZip } from "../src/server/playthroughArchive/zip";
import { playthroughArchiveRoutes } from "../src/server/routes/playthroughArchive";
import {
  branchPlaythroughRecord,
  listPlaythroughRecords,
  listPlaythroughTimelines,
  playthroughImagesDir,
  updatePlaythroughRecord,
} from "../src/server/store";

const updateSpyState = { failOnCall: -1, calls: 0 };

vi.mock("../src/server/store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/server/store")>();
  return {
    ...actual,
    updatePlaythroughRecord: vi.fn(
      (...args: Parameters<typeof actual.updatePlaythroughRecord>) => {
        updateSpyState.calls += 1;
        if (
          updateSpyState.failOnCall > 0 &&
          updateSpyState.calls === updateSpyState.failOnCall
        ) {
          const err = new Error(
            "ENOSPC: no space left on device",
          ) as NodeJS.ErrnoException;
          err.code = "ENOSPC";
          throw err;
        }
        return actual.updatePlaythroughRecord(...args);
      },
    ),
  };
});

const tempDirs: string[] = [];
const apps: FastifyInstance[] = [];

beforeEach(() => {
  updateSpyState.failOnCall = -1;
  updateSpyState.calls = 0;
});

afterEach(async () => {
  for (const app of apps) {
    await app.close();
  }
  apps.length = 0;

  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
  tempDirs.length = 0;
});

describe("playthrough archive import validation & rollback", () => {
  it("rejects Pass 1 duplicate branchId with 400 and leaves existing store records and folders untouched", async () => {
    const { dataDir, imagesDir } = createTempWorkspace();
    const app = await createTestApp(dataDir, imagesDir);

    const baseline = createInitialPlaythrough("Baseline Story");
    updatePlaythroughRecord(dataDir, baseline);

    const ptA = createInitialPlaythrough("Imported Root");
    const ptB = createInitialPlaythrough("Duplicate Branch");
    ptB.branchId = ptA.branchId;

    const manifest = {
      spec: "bobbinloom_playthrough",
      specVersion: 1,
      exportedAt: "2026-01-01T00:00:00.000Z",
      includeTimelines: true,
      rootPlaythroughId: ptA.id,
      entries: [
        {
          id: ptA.id,
          name: ptA.name,
          path: `playthroughs/${ptA.id}.json`,
          isRoot: true,
        },
        {
          id: ptB.id,
          name: ptB.name,
          path: `playthroughs/${ptB.id}.json`,
          isRoot: false,
        },
      ],
    };

    const duplicateBranchZip = encodeZip([
      {
        name: "manifest.json",
        data: Buffer.from(JSON.stringify(manifest), "utf8"),
      },
      {
        name: `playthroughs/${ptA.id}.json`,
        data: Buffer.from(JSON.stringify(ptA), "utf8"),
      },
      {
        name: `playthroughs/${ptB.id}.json`,
        data: Buffer.from(JSON.stringify(ptB), "utf8"),
      },
    ]);

    const res = await app.inject({
      method: "POST",
      url: "/api/playthroughs/import",
      headers: {
        "content-type": "application/zip",
        "x-file-name": "duplicate-branch.blplay.zip",
      },
      payload: duplicateBranchZip,
    });

    expect(res.statusCode).toBe(400);
    expect((res.json() as { error: string }).error).toMatch(
      /duplicate branch id/i,
    );

    const stored = listPlaythroughRecords(dataDir, {
      includeTimelineBranches: true,
    });
    expect(stored.playthroughs).toHaveLength(1);
    expect(stored.playthroughs[0].id).toBe(baseline.id);
    expect(readdirSync(dataDir)).toEqual([baseline.id]);
  });

  it("rolls back already-persisted folders and invalidates cache when Pass 2 fails mid-tree with ENOSPC", async () => {
    const { dataDir, imagesDir } = createTempWorkspace();
    const app = await createTestApp(dataDir, imagesDir);
    const { root, b1, b2, zip } = buildAndExportThreeNodeTree(
      dataDir,
      imagesDir,
    );

    // Prime the store cache before simulating a mid-import disk full error.
    const primed = listPlaythroughRecords(dataDir, {
      includeTimelineBranches: true,
    });
    expect(primed.playthroughs).toHaveLength(3);
    const originalIds = primed.playthroughs.map((p) => p.id).sort();
    const foldersBefore = readdirSync(dataDir).sort();
    expect(foldersBefore).toEqual([root.id, b1.id, b2.id].sort());

    updateSpyState.calls = 0;
    updateSpyState.failOnCall = 2;

    const res = await app.inject({
      method: "POST",
      url: "/api/playthroughs/import",
      headers: {
        "content-type": "application/zip",
        "x-file-name": "tree-rollback.timelines.blplay.zip",
      },
      payload: zip,
    });

    expect(res.statusCode).toBe(400);
    expect((res.json() as { error: string }).error).toMatch(/ENOSPC/i);
    expect(updateSpyState.calls).toBe(2);

    // Both imported record #1 (fully persisted) and record #2 (image folder created)
    // must be rolled back, leaving only the original 3 folders.
    expect(readdirSync(dataDir).sort()).toEqual(foldersBefore);

    const after = listPlaythroughRecords(dataDir, {
      includeTimelineBranches: true,
    });
    expect(after.playthroughs).toHaveLength(3);
    expect(after.playthroughs.map((p) => p.id).sort()).toEqual(originalIds);
  });

  it("recovers cleanly on immediate retry after mid-import rollback", async () => {
    const { dataDir, imagesDir } = createTempWorkspace();
    const app = await createTestApp(dataDir, imagesDir);
    const { root, b1, b2, imgFile, imageBytes, zip } =
      buildAndExportThreeNodeTree(dataDir, imagesDir);

    const primed = listPlaythroughRecords(dataDir, {
      includeTimelineBranches: true,
    });
    expect(primed.playthroughs).toHaveLength(3);

    // First attempt fails mid-tree with ENOSPC on the second imported record.
    updateSpyState.calls = 0;
    updateSpyState.failOnCall = 2;

    const failedRes = await app.inject({
      method: "POST",
      url: "/api/playthroughs/import",
      headers: {
        "content-type": "application/zip",
        "x-file-name": "tree-retry.timelines.blplay.zip",
      },
      payload: zip,
    });
    expect(failedRes.statusCode).toBe(400);
    expect((failedRes.json() as { error: string }).error).toMatch(/ENOSPC/i);

    // Immediately retry the exact same 3-node ZIP with disk writes restored.
    updateSpyState.calls = 0;
    updateSpyState.failOnCall = -1;

    const retryRes = await app.inject({
      method: "POST",
      url: "/api/playthroughs/import",
      headers: {
        "content-type": "application/zip",
        "x-file-name": "tree-retry.timelines.blplay.zip",
      },
      payload: zip,
    });

    expect(retryRes.statusCode).toBe(201);
    const body = retryRes.json() as ImportPlaythroughArchiveResult;
    expect(body.importedCount).toBe(3);
    expect(body.imageCount).toBe(3);
    expect(body.warnings).toEqual([]);

    const importedTimeline = listPlaythroughTimelines(
      dataDir,
      body.playthrough.id,
    );
    expect(importedTimeline).toHaveLength(3);

    const [importedRoot, importedB1, importedB2] = importedTimeline;
    expect(importedRoot.id).toBe(body.playthrough.id);
    expect(importedRoot.isTimelineBranch).toBeUndefined();
    expect(importedB1.parentBranchId).toBe(importedRoot.branchId);
    expect(importedB1.rootPlaythroughId).toBe(importedRoot.id);
    expect(importedB2.parentBranchId).toBe(importedB1.branchId);
    expect(importedB2.rootPlaythroughId).toBe(importedRoot.id);

    const originalSet = new Set([root.id, b1.id, b2.id]);
    for (const pt of importedTimeline) {
      expect(originalSet.has(pt.id)).toBe(false);
      const diskImagePath = join(playthroughImagesDir(dataDir, pt.id), imgFile);
      expect(existsSync(diskImagePath)).toBe(true);
      expect(readFileSync(diskImagePath)).toEqual(imageBytes);
    }

    expect(
      listPlaythroughRecords(dataDir, { includeTimelineBranches: true })
        .playthroughs,
    ).toHaveLength(6);
    expect(readdirSync(dataDir)).toHaveLength(6);
  });
});

function createTempWorkspace(): {
  root: string;
  dataDir: string;
  imagesDir: string;
} {
  const root = mkdtempSync(join(tmpdir(), "bobbinloom-archive-rollback-"));
  tempDirs.push(root);
  const dataDir = join(root, "playthroughs");
  const imagesDir = join(root, "legacy-images");
  mkdirSync(dataDir, { recursive: true });
  return { root, dataDir, imagesDir };
}

async function createTestApp(
  dataDir: string,
  imagesDir: string,
): Promise<FastifyInstance> {
  const app = Fastify();
  await app.register(playthroughArchiveRoutes, { dataDir, imagesDir });
  await app.ready();
  apps.push(app);
  return app;
}

function buildAndExportThreeNodeTree(dataDir: string, imagesDir: string) {
  const now = "2026-01-01T00:00:00.000Z";
  const imageBytes = Buffer.from("synthetic-webp-image-payload");

  const root = createInitialPlaythrough("Tree Root");
  const { file: imgFile } = saveImageBytes(
    imageBytes,
    "image/webp",
    playthroughImagesDir(dataDir, root.id),
  );

  root.turn = 2;
  root.messages = [
    {
      id: "msg_t1",
      role: "assistant",
      content: "Opening scene with art.",
      createdAt: now,
      turn: 1,
      images: [
        {
          file: imgFile,
          prompt: "opening scene",
          providerId: "test",
          model: "test",
          createdAt: now,
        },
      ],
    },
    {
      id: "msg_t2_user",
      role: "user",
      content: "Continue.",
      createdAt: now,
      turn: 2,
    },
    {
      id: "msg_t2_assistant",
      role: "assistant",
      content: "Second turn.",
      createdAt: now,
      turn: 2,
    },
  ];
  updatePlaythroughRecord(dataDir, root);

  const b1 = branchPlaythroughRecord(dataDir, root.id, "msg_t1", "Branch 1");
  if (!b1) {
    throw new Error("Expected B1 branch creation to succeed");
  }

  b1.turn = 2;
  b1.messages.push(
    {
      id: "msg_b1_u2",
      role: "user",
      content: "Explore B1.",
      createdAt: now,
      turn: 2,
    },
    {
      id: "msg_b1_a2",
      role: "assistant",
      content: "B1 second turn.",
      createdAt: now,
      turn: 2,
    },
  );
  updatePlaythroughRecord(dataDir, b1);

  const b2 = branchPlaythroughRecord(dataDir, b1.id, "msg_b1_a2", "Branch 2");
  if (!b2) {
    throw new Error("Expected B2 branch creation to succeed");
  }

  const exported = exportPlaythroughArchive(root.id, {
    dataDir,
    imagesDir,
    includeTimelines: true,
  });
  if (!exported) {
    throw new Error("Expected 3-node timeline archive export to succeed");
  }

  return { root, b1, b2, imgFile, imageBytes, zip: exported.zip };
}
