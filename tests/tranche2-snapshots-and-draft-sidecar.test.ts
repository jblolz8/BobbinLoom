import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  restoreSnapshotState,
  stripSnapshotEmbeddings,
  takeTurnSnapshot,
} from "../src/engine/engine";
import { CURRENT_PLAYTHROUGH_VERSION } from "../src/server/dataMigrations";
import {
  createPlaythroughRecord,
  folderContainsId,
  getPlaythroughCacheGeneration,
  getPlaythroughRecord,
  getPlaythroughRecordAsync,
  invalidatePlaythroughCache,
  listPlaythroughRecords,
  playthroughDraftPath,
  playthroughFolderPath,
  playthroughPath,
  updatePlaythroughRecordAsync,
  writePlaythroughDraftAsync,
} from "../src/server/store";

const tempDirs: string[] = [];

function makeDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("Tranche 2 — snapshot embedding strip & draft.json sidecar isolation (ADR-0002)", () => {
  it("takeTurnSnapshot omits derived embeddings while restoreSnapshotState preserves live embeddings by event id", () => {
    const dir = makeDir("bl-t2-snap-");
    const pt = createPlaythroughRecord(dir, "Snapshot Embeddings");
    pt.turn = 1;
    const now = "2026-12-10T00:00:00.000Z";
    pt.memoryEvents = [
      {
        id: "ev_live",
        playthroughId: pt.id,
        branchId: pt.branchId,
        turn: 1,
        type: "plot",
        summary: "Found the silver key",
        importance: 4,
        tags: ["key"],
        embedding: [0.1, 0.2, 0.3],
        embeddingModel: "embed-v1",
        createdAt: now,
      },
    ];
    pt.memoryLayers = {
      recent: [],
      compressed: [
        {
          id: "ev_comp",
          playthroughId: pt.id,
          branchId: pt.branchId,
          turn: 1,
          type: "plot",
          summary: "Earlier oath",
          importance: 3,
          tags: [],
          embedding: [0.4, 0.5, 0.6],
          embeddingModel: "embed-v1",
          createdAt: now,
        },
      ],
    };

    const snap = takeTurnSnapshot(pt);
    expect(snap.memoryEvents[0]?.embedding).toBeUndefined();
    expect(snap.memoryEvents[0]?.embeddingModel).toBeUndefined();
    expect(snap.memoryLayers?.compressed[0]?.embedding).toBeUndefined();
    expect(snap.memoryLayers?.compressed[0]?.embeddingModel).toBeUndefined();

    // Live playthrough still retains its embeddings; mutating & restoring preserves them.
    pt.turn = 2;
    pt.memoryEvents.push({
      id: "ev_turn2",
      playthroughId: pt.id,
      branchId: pt.branchId,
      turn: 2,
      type: "plot",
      summary: "Temporary turn 2 event",
      importance: 2,
      tags: [],
      embedding: [0.9, 0.9, 0.9],
      embeddingModel: "embed-v1",
      createdAt: now,
    });

    restoreSnapshotState(pt, snap);
    expect(pt.turn).toBe(1);
    expect(pt.memoryEvents).toHaveLength(1);
    expect(pt.memoryEvents[0]?.embedding).toEqual([0.1, 0.2, 0.3]);
    expect(pt.memoryEvents[0]?.embeddingModel).toBe("embed-v1");
    expect(pt.memoryLayers?.compressed[0]?.embedding).toEqual([0.4, 0.5, 0.6]);
    expect(pt.memoryLayers?.compressed[0]?.embeddingModel).toBe("embed-v1");
  });

  it("loading a legacy bloated v2 playthrough strips snapshot embeddings on disk while keeping schemaVersion === 2", async () => {
    const dir = makeDir("bl-t2-repair-");
    const pt = createPlaythroughRecord(dir, "Legacy Bloated v2");
    const now = "2026-12-10T00:00:00.000Z";
    const snap = takeTurnSnapshot(pt);
    snap.memoryEvents = [
      {
        id: "ev_old",
        playthroughId: pt.id,
        branchId: pt.branchId,
        turn: 1,
        type: "plot",
        summary: "Legacy snap event",
        importance: 3,
        tags: [],
        embedding: [0.7, 0.8],
        embeddingModel: "legacy-embed",
        createdAt: now,
      },
    ];
    pt.snapshots = { msg_1: snap };
    // Write raw JSON directly to simulate a pre-Tranche-2 bloated save on disk
    writeFileSync(playthroughPath(dir, pt.id), JSON.stringify(pt, null, 2));

    const loaded = await getPlaythroughRecordAsync(dir, pt.id);
    expect(loaded).not.toBeNull();
    expect(loaded!.schemaVersion).toBe(CURRENT_PLAYTHROUGH_VERSION);
    expect(loaded!.schemaVersion).toBe(2);
    expect(loaded!.snapshots?.msg_1?.memoryEvents[0]?.embedding).toBeUndefined();
    expect(
      loaded!.snapshots?.msg_1?.memoryEvents[0]?.embeddingModel,
    ).toBeUndefined();

    // Verify disk file was repaired too
    const rawDisk = JSON.parse(
      readFileSync(playthroughPath(dir, pt.id), "utf8"),
    ) as { snapshots?: Record<string, { memoryEvents: Array<{ embedding?: unknown }> }> };
    expect(rawDisk.snapshots?.msg_1?.memoryEvents[0]?.embedding).toBeUndefined();
    expect(stripSnapshotEmbeddings(loaded!)).toBe(false);
  });

  it("writePlaythroughDraftAsync writes only draft.json without touching <id>.json or cache, survives stale writes, and is ignored on quarantine", async () => {
    const dir = makeDir("bl-t2-draft-");
    const pt = createPlaythroughRecord(dir, "Draft Isolation");
    const mainPath = playthroughPath(dir, pt.id);
    const draftPath = playthroughDraftPath(dir, pt.id);

    // Warm shelf cache
    expect(listPlaythroughRecords(dir).playthroughs).toHaveLength(1);
    const genBefore = getPlaythroughCacheGeneration();
    const rawBefore = readFileSync(mainPath, "utf8");
    const mtimeBefore = statSync(mainPath).mtimeMs;

    const updatedAt = await writePlaythroughDraftAsync(
      dir,
      pt.id,
      "Live draft keystroke",
    );
    expect(updatedAt).toBeTruthy();
    expect(existsSync(draftPath)).toBe(true);
    // Main <id>.json and shelf cache were untouched
    expect(readFileSync(mainPath, "utf8")).toBe(rawBefore);
    expect(statSync(mainPath).mtimeMs).toBe(mtimeBefore);
    expect(getPlaythroughCacheGeneration()).toBe(genBefore);

    // Single-record reads merge draft.json transparently
    const loaded = await getPlaythroughRecordAsync(dir, pt.id);
    expect(loaded?.draft).toBe("Live draft keystroke");
    expect(loaded?.draftUpdatedAt).toBe(updatedAt);

    // Concurrent write with a stale draft must not clobber newer draft.json
    const staleCopy = structuredClone(pt);
    staleCopy.name = "Renamed Concurrently";
    staleCopy.draft = "Stale draft";
    staleCopy.draftUpdatedAt = "2020-01-01T00:00:00.000Z";
    await updatePlaythroughRecordAsync(dir, staleCopy);

    const afterConcurrent = getPlaythroughRecord(dir, pt.id);
    expect(afterConcurrent?.name).toBe("Renamed Concurrently");
    expect(afterConcurrent?.draft).toBe("Live draft keystroke");
    expect(afterConcurrent?.draftUpdatedAt).toBe(updatedAt);

    // Main JSON still omits inline draft fields
    const mainJson = JSON.parse(readFileSync(mainPath, "utf8")) as {
      draft?: unknown;
      draftUpdatedAt?: unknown;
    };
    expect(mainJson.draft).toBeUndefined();
    expect(mainJson.draftUpdatedAt).toBeUndefined();

    // Missing playthrough returns null without creating a stray draft.json
    expect(
      await writePlaythroughDraftAsync(dir, "play_does_not_exist", "nope"),
    ).toBeNull();

    // Even if <id>.json is corrupt & quarantined, draft.json is never misread or quarantined
    writeFileSync(mainPath, "{corrupt json", "utf8");
    invalidatePlaythroughCache();
    const folder = playthroughFolderPath(dir, pt.id);
    expect(folderContainsId(folder, pt.id)).toBe(false);
    const listed = listPlaythroughRecords(dir);
    expect(listed.failures).toHaveLength(1);
    expect(listed.failures[0]?.id).toBe(pt.id);
    // Second uncached scan after <id>.json was quarantined must ignore draft.json cleanly (0 new failures!)
    invalidatePlaythroughCache();
    const listedAgain = listPlaythroughRecords(dir);
    expect(listedAgain.failures).toHaveLength(0);
    expect(existsSync(draftPath)).toBe(true);
  });
});
