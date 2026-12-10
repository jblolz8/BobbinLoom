import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  COMPRESSED_EVENT_CAP,
  MEMORY_ROTATION_THRESHOLD,
  rotateMemoryEvents,
} from "../src/engine/contextBudgeting";
import {
  restoreSnapshotState,
  stripSnapshotEmbeddings,
  takeTurnSnapshot,
} from "../src/engine/engine";
import type { MemoryEvent, Playthrough } from "../src/schemas";
import { CURRENT_PLAYTHROUGH_VERSION } from "../src/server/dataMigrations";
import { saveImageBytes } from "../src/server/imageStore";
import {
  exportPlaythroughArchive,
  importPlaythroughArchive,
} from "../src/server/playthroughArchive/playthroughPackage";
import {
  crc32,
  decodeZip,
  encodeZip,
} from "../src/server/playthroughArchive/zip";
import {
  activeLockCount,
  branchPlaythroughRecord,
  createPlaythroughRecord,
  folderContainsId,
  getPlaythroughCacheGeneration,
  getPlaythroughRecordAsync,
  invalidatePlaythroughCache,
  listPlaythroughRecords,
  listPlaythroughSummaries,
  mutatePlaythroughAsync,
  playthroughDraftPath,
  playthroughFolderPath,
  playthroughImagesDir,
  playthroughPath,
  updatePlaythroughRecord,
  updatePlaythroughRecordAsync,
  writePlaythroughDraftAsync,
} from "../src/server/store";

const VALID_1X1_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

const tempDirs: string[] = [];

function makeTempDir(prefix = "bl-tranche2-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeUnitEmbedding(rng: () => number, dims = 64): number[] {
  const vec = new Array<number>(dims);
  let sumSq = 0;
  for (let i = 0; i < dims; i++) {
    const val = rng() * 2 - 1;
    vec[i] = val;
    sumSq += val * val;
  }
  if (sumSq === 0) {
    vec[0] = 1;
    return vec;
  }
  const invNorm = 1 / Math.sqrt(sumSq);
  for (let i = 0; i < dims; i++) {
    vec[i] *= invNorm;
  }
  return vec;
}

function makeMemoryEvent(
  id: string,
  playthroughId: string,
  branchId: string,
  turn: number,
  summary: string,
  extras?: Partial<MemoryEvent>,
): MemoryEvent {
  return {
    id,
    playthroughId,
    branchId,
    turn,
    type: "observation",
    summary,
    importance: 3,
    tags: ["test"],
    createdAt: "2026-12-10T00:00:00.000Z",
    ...extras,
  };
}

function makePngWithTextChunk(keyword: string, text: string): Buffer {
  const iendOffset = VALID_1X1_PNG.length - 12;
  const payload = Buffer.from(`${keyword}\0${text}`, "utf8");
  const typeAndPayload = Buffer.concat([Buffer.from("tEXt", "ascii"), payload]);
  const lengthBuf = Buffer.alloc(4);
  lengthBuf.writeUInt32BE(payload.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(typeAndPayload), 0);
  return Buffer.concat([
    VALID_1X1_PNG.subarray(0, iendOffset),
    lengthBuf,
    typeAndPayload,
    crcBuf,
    VALID_1X1_PNG.subarray(iendOffset),
  ]);
}

function collectAllEventsFromPlaythrough(pt: Playthrough): MemoryEvent[] {
  return [
    ...(pt.memoryEvents ?? []),
    ...(pt.memoryLayers?.recent ?? []),
    ...(pt.memoryLayers?.compressed ?? []),
  ];
}

function collectAllSnapshotEvents(pt: Playthrough): MemoryEvent[] {
  const out: MemoryEvent[] = [];
  for (const snap of Object.values(pt.snapshots ?? {})) {
    if (!snap) continue;
    out.push(...(snap.memoryEvents ?? []));
    out.push(...(snap.memoryLayers?.recent ?? []));
    out.push(...(snap.memoryLayers?.compressed ?? []));
  }
  return out;
}

function buildTimelineTreeWithBloatedChild(
  srcDataDir: string,
  label: string,
): {
  rootPt: Playthrough;
  img1Bytes: Buffer;
  img2Bytes: Buffer;
  img1File: string;
  img2File: string;
} {
  const rootPt = createPlaythroughRecord(srcDataDir, label);
  const img1Bytes = VALID_1X1_PNG;
  const img2Bytes = makePngWithTextChunk("variant", `${label}-shared-2`);
  const saved1 = saveImageBytes(
    img1Bytes,
    "image/png",
    playthroughImagesDir(srcDataDir, rootPt.id),
  );
  const saved2 = saveImageBytes(
    img2Bytes,
    "image/png",
    playthroughImagesDir(srcDataDir, rootPt.id),
  );
  expect(saved1.file).not.toBe(saved2.file);

  rootPt.cover = {
    file: saved1.file,
    updatedAt: "2026-12-10T00:00:00.000Z",
  };
  rootPt.galleryImages = [
    {
      file: saved2.file,
      label: "shared gallery",
      createdAt: "2026-12-10T00:00:00.000Z",
    },
  ];
  rootPt.messages = [
    {
      id: "m1",
      role: "assistant",
      content: "Turn 1",
      createdAt: "2026-12-10T00:01:00.000Z",
      turn: 1,
    },
    {
      id: "m2",
      role: "assistant",
      content: "Turn 2",
      createdAt: "2026-12-10T00:02:00.000Z",
      turn: 2,
    },
  ];
  rootPt.turn = 1;
  const snap1 = takeTurnSnapshot(rootPt);
  rootPt.turn = 2;
  const snap2 = takeTurnSnapshot(rootPt);
  rootPt.snapshots = { m1: snap1, m2: snap2 };
  updatePlaythroughRecord(srcDataDir, rootPt);

  const branch1 = branchPlaythroughRecord(srcDataDir, rootPt.id, "m1", "B1");
  const branch2 = branchPlaythroughRecord(srcDataDir, rootPt.id, "m2", "B2");
  expect(branch1).not.toBeNull();
  expect(branch2).not.toBeNull();

  // Inject raw legacy snapshot embeddings into branch1 on disk without re-opening via getPlaythroughRecord.
  const branch1DiskPath = playthroughPath(srcDataDir, branch1!.id);
  const rawBranch1 = JSON.parse(
    readFileSync(branch1DiskPath, "utf8"),
  ) as Playthrough;
  const bloatedChildEvent = makeMemoryEvent(
    "legacy_child_ev",
    branch1!.id,
    branch1!.branchId,
    1,
    "Legacy child snapshot event",
    {
      embedding: [0.77, 0.88],
      embeddingModel: "legacy-child",
    },
  );
  rawBranch1.snapshots = {
    m1: {
      ...rawBranch1.snapshots!.m1,
      memoryEvents: [{ ...bloatedChildEvent, id: "legacy_child_m" }],
      memoryLayers: {
        recent: [{ ...bloatedChildEvent, id: "legacy_child_r" }],
        compressed: [{ ...bloatedChildEvent, id: "legacy_child_c" }],
      },
    },
  };
  writeFileSync(
    branch1DiskPath,
    JSON.stringify(rawBranch1, null, 2),
    "utf8",
  );
  invalidatePlaythroughCache();

  return {
    rootPt,
    img1Bytes,
    img2Bytes,
    img1File: saved1.file,
    img2File: saved2.file,
  };
}

afterEach(() => {
  invalidatePlaythroughCache();
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("snapshot embedding micro-soak & revert boundaries", () => {
  it("150-turn multi-rotation embedding micro-soak bounds snapshot size, preserves unit-norm live vectors, and isolates live refs on revert", () => {
    const dir = makeTempDir("bl-soak-");
    const rng = mulberry32(20261211);
    let pt = createPlaythroughRecord(dir, "Embedding Soak");

    for (let t = 1; t <= 150; t++) {
      pt.turn = t;
      const ev = makeMemoryEvent(
        `mem_soak_${t}`,
        pt.id,
        pt.branchId,
        t,
        `Turn ${t} event summary`,
        {
          importance: 1 + Math.floor(rng() * 5),
          tags: [`tag_${t % 7}`],
          embedding: makeUnitEmbedding(rng, 64),
          embeddingModel: "embed-soak-v1",
          ...(t % 25 === 0 ? { pinned: true } : {}),
        },
      );
      pt.memoryEvents.push(ev);
      pt = rotateMemoryEvents(pt);
      pt.snapshots = {
        ...pt.snapshots,
        [`msg_${t}`]: takeTurnSnapshot(pt),
      };

      if (t === MEMORY_ROTATION_THRESHOLD || t === MEMORY_ROTATION_THRESHOLD * 2) {
        expect(pt.memoryEvents).toHaveLength(0);
        expect(pt.memoryLayers?.compressed).toHaveLength(COMPRESSED_EVENT_CAP);
      }
    }

    expect(Object.keys(pt.snapshots ?? {})).toHaveLength(150);
    expect(pt.memoryEvents).toHaveLength(150 - 2 * MEMORY_ROTATION_THRESHOLD);
    expect(pt.memoryLayers?.compressed).toHaveLength(COMPRESSED_EVENT_CAP);
    expect(pt.memoryLayers?.recent).toHaveLength(0);

    // Every historical snapshot holds 0 embeddings/models across all memory layers.
    for (let t = 1; t <= 150; t++) {
      const snap = pt.snapshots?.[`msg_${t}`];
      expect(snap).toBeDefined();
      for (const snapEv of [
        ...snap!.memoryEvents,
        ...(snap!.memoryLayers?.recent ?? []),
        ...(snap!.memoryLayers?.compressed ?? []),
      ]) {
        expect(snapEv.embedding).toBeUndefined();
        expect(snapEv.embeddingModel).toBeUndefined();
      }
    }

    // Every surviving live event retains a unit-norm 64-float vector and model provenance.
    const liveEvents = collectAllEventsFromPlaythrough(pt);
    expect(liveEvents.length).toBe(30 + COMPRESSED_EVENT_CAP);
    for (const liveEv of liveEvents) {
      expect(liveEv.embedding).toBeDefined();
      expect(liveEv.embedding).toHaveLength(64);
      expect(liveEv.embeddingModel).toBe("embed-soak-v1");
      const norm = Math.sqrt(
        liveEv.embedding!.reduce((sum, x) => sum + x * x, 0),
      );
      expect(Math.abs(norm - 1)).toBeLessThan(1e-6);
    }

    // Clone and bloat all 150 snapshots with legacy vectors, then strip idempotently.
    const bloated = structuredClone(pt);
    for (const snap of Object.values(bloated.snapshots ?? {})) {
      for (const layer of [
        snap.memoryEvents,
        snap.memoryLayers?.recent ?? [],
        snap.memoryLayers?.compressed ?? [],
      ]) {
        for (const snapEv of layer) {
          snapEv.embedding = makeUnitEmbedding(rng, 64);
          snapEv.embeddingModel = "legacy-embed";
        }
      }
    }

    const expectedLiveVectors = new Map<
      string,
      { vec: number[]; model: string | undefined }
    >();
    for (const liveEv of collectAllEventsFromPlaythrough(bloated)) {
      expectedLiveVectors.set(liveEv.id, {
        vec: [...liveEv.embedding!],
        model: liveEv.embeddingModel,
      });
    }

    const bloatedBytes = JSON.stringify(bloated.snapshots).length;
    expect(stripSnapshotEmbeddings(bloated)).toBe(true);
    expect(stripSnapshotEmbeddings(bloated)).toBe(false);
    const strippedBytes = JSON.stringify(bloated.snapshots).length;
    expect(strippedBytes).toBeLessThan(bloatedBytes * 0.25);

    for (const liveEv of collectAllEventsFromPlaythrough(bloated)) {
      const expected = expectedLiveVectors.get(liveEv.id)!;
      expect(liveEv.embedding).toEqual(expected.vec);
      expect(liveEv.embeddingModel).toBe(expected.model);
    }

    // Mutate half of surviving live summaries, then execute 24 seeded reverts in [1..150].
    const originalSnapshotsJson = JSON.stringify(pt.snapshots);
    const mutatedTemplate = structuredClone({ ...pt, snapshots: undefined });
    const survivingLive = collectAllEventsFromPlaythrough(mutatedTemplate);
    const mutatedIds = new Set<string>();
    const unchangedIds = new Set<string>();
    for (let i = 0; i < survivingLive.length; i++) {
      if (i % 2 === 0) {
        survivingLive[i].summary = `${survivingLive[i].summary} [edited]`;
        mutatedIds.add(survivingLive[i].id);
      } else {
        unchangedIds.add(survivingLive[i].id);
      }
    }

    let checkedUnchanged = 0;
    let checkedMutated = 0;

    for (let k = 0; k < 24; k++) {
      const targetTurn = 1 + Math.floor(rng() * 150);
      const attemptBody = structuredClone(mutatedTemplate);
      const attempt: Playthrough = {
        ...attemptBody,
        snapshots: pt.snapshots,
      };

      const preRefs = new Map<string, { ref: number[]; values: number[] }>();
      for (const liveEv of collectAllEventsFromPlaythrough(attempt)) {
        preRefs.set(liveEv.id, {
          ref: liveEv.embedding!,
          values: [...liveEv.embedding!],
        });
      }

      const snap = attempt.snapshots?.[`msg_${targetTurn}`];
      expect(snap).toBeDefined();
      restoreSnapshotState(attempt, snap);

      for (const restoredEv of collectAllEventsFromPlaythrough(attempt)) {
        if (unchangedIds.has(restoredEv.id)) {
          const pre = preRefs.get(restoredEv.id)!;
          expect(restoredEv.embedding).toBeDefined();
          expect(restoredEv.embedding).not.toBe(pre.ref);
          expect(restoredEv.embedding).toHaveLength(64);
          expect(
            restoredEv.embedding!.every((v, idx) =>
              Object.is(v, pre.values[idx]),
            ),
          ).toBe(true);
          expect(restoredEv.embeddingModel).toBe("embed-soak-v1");
          checkedUnchanged++;
        } else if (mutatedIds.has(restoredEv.id)) {
          expect(restoredEv.embedding).toBeUndefined();
          expect(restoredEv.embeddingModel).toBeUndefined();
          checkedMutated++;
        }
      }
    }

    expect(checkedUnchanged).toBeGreaterThan(0);
    expect(checkedMutated).toBeGreaterThan(0);
    expect(JSON.stringify(pt.snapshots)).toBe(originalSnapshotsJson);
  });

  it("restoreSnapshotState boundary cases: empty embedding [], missing embeddingModel, summary mismatch, and legacy undefined memoryLayers", () => {
    const dir = makeTempDir("bl-restore-bounds-");
    const pt = createPlaythroughRecord(dir, "Restore Boundary Cases");

    const snapEvEmpty = makeMemoryEvent(
      "ev_empty",
      pt.id,
      pt.branchId,
      1,
      "Empty vector summary",
    );
    const snapEvNoModel = makeMemoryEvent(
      "ev_nomodel",
      pt.id,
      pt.branchId,
      1,
      "Matching summary without model",
    );
    const snapEvMismatch = makeMemoryEvent(
      "ev_mismatch",
      pt.id,
      pt.branchId,
      1,
      "Original snapshot summary",
    );

    pt.turn = 1;
    pt.memoryEvents = [snapEvEmpty, snapEvNoModel, snapEvMismatch];
    const snap = takeTurnSnapshot(pt);
    snap.memoryLayers = undefined;

    // Advance live state with edge-case embedding configurations & future layers.
    pt.turn = 4;
    pt.memoryEvents = [
      makeMemoryEvent("ev_empty", pt.id, pt.branchId, 1, "Empty vector summary", {
        embedding: [],
        embeddingModel: "m1",
      }),
      makeMemoryEvent(
        "ev_nomodel",
        pt.id,
        pt.branchId,
        1,
        "Matching summary without model",
        {
          embedding: [0.5, 0.5],
        },
      ),
      makeMemoryEvent(
        "ev_mismatch",
        pt.id,
        pt.branchId,
        1,
        "Mutated live summary",
        {
          embedding: [0.2, 0.8],
          embeddingModel: "m1",
        },
      ),
    ];
    pt.memoryLayers = {
      recent: [
        makeMemoryEvent("ev_future_r", pt.id, pt.branchId, 3, "Future recent", {
          embedding: [0.1, 0.9],
          embeddingModel: "m1",
        }),
      ],
      compressed: [
        makeMemoryEvent(
          "ev_future_c",
          pt.id,
          pt.branchId,
          2,
          "Future compressed",
          {
            embedding: [0.9, 0.1],
            embeddingModel: "m1",
          },
        ),
      ],
    };

    restoreSnapshotState(pt, snap);

    const restoredEmpty = pt.memoryEvents.find((e) => e.id === "ev_empty")!;
    const restoredNoModel = pt.memoryEvents.find((e) => e.id === "ev_nomodel")!;
    const restoredMismatch = pt.memoryEvents.find(
      (e) => e.id === "ev_mismatch",
    )!;

    expect(restoredEmpty.embedding).toBeUndefined();
    expect(restoredEmpty.embeddingModel).toBeUndefined();

    expect(restoredNoModel.embedding).toEqual([0.5, 0.5]);
    expect(restoredNoModel.embeddingModel).toBeUndefined();

    expect(restoredMismatch.embedding).toBeUndefined();
    expect(restoredMismatch.embeddingModel).toBeUndefined();

    expect(pt.memoryLayers).toEqual({ recent: [], compressed: [] });
  });
});

describe("draft.json sidecar boundaries & concurrent multi-folder burst", () => {
  it("draft.json sidecar boundaries: clear-vs-stale write, exact timestamp tie, corrupt draft.json resilience, branch isolation, and folderContainsId", async () => {
    const dir = makeTempDir("bl-draft-bounds-");
    const pt = createPlaythroughRecord(dir, "Draft Boundary Run");

    // 1. Clear-vs-stale write: clearing draft must resist stale inline resurrection.
    await writePlaythroughDraftAsync(dir, pt.id, "Initial draft");
    await writePlaythroughDraftAsync(dir, pt.id, "");

    const staleWrite: Playthrough = {
      ...structuredClone(pt),
      draft: "Old resurrection",
      draftUpdatedAt: "2020-01-01T00:00:00.000Z",
    };
    await updatePlaythroughRecordAsync(dir, staleWrite);

    const afterStale = await getPlaythroughRecordAsync(dir, pt.id);
    expect(afterStale?.draft).toBe("");
    const rawPrimaryAfterStale = JSON.parse(
      readFileSync(playthroughPath(dir, pt.id), "utf8"),
    ) as Record<string, unknown>;
    expect("draft" in rawPrimaryAfterStale).toBe(false);
    expect("draftUpdatedAt" in rawPrimaryAfterStale).toBe(false);

    // 2. Exact timestamp tie (`incomingMs >= existingMs`) updates sidecar to incoming text.
    const tieTimestamp = "2026-12-10T00:00:00.000Z";
    writeFileSync(
      playthroughDraftPath(dir, pt.id),
      JSON.stringify({ draft: "A", draftUpdatedAt: tieTimestamp }, null, 2),
      "utf8",
    );
    await updatePlaythroughRecordAsync(dir, {
      ...structuredClone(pt),
      draft: "B",
      draftUpdatedAt: tieTimestamp,
    });
    const tieSidecar = JSON.parse(
      readFileSync(playthroughDraftPath(dir, pt.id), "utf8"),
    ) as { draft: string; draftUpdatedAt: string };
    expect(tieSidecar.draft).toBe("B");
    expect((await getPlaythroughRecordAsync(dir, pt.id))?.draft).toBe("B");

    // 3. Corrupt draft.json payloads never throw, never quarantine <id>.json, and return draft === undefined.
    for (const badPayload of ["{bad", "null", "[]", '{"draft":123}']) {
      writeFileSync(playthroughDraftPath(dir, pt.id), badPayload, "utf8");
      invalidatePlaythroughCache();
      const loaded = await getPlaythroughRecordAsync(dir, pt.id);
      expect(loaded).not.toBeNull();
      expect(loaded?.id).toBe(pt.id);
      expect(loaded?.draft).toBeUndefined();
      expect(existsSync(playthroughPath(dir, pt.id))).toBe(true);
      const list = listPlaythroughRecords(dir);
      expect(list.failures).toEqual([]);
      expect(list.playthroughs.map((p) => p.id)).toContain(pt.id);
    }

    // 4. Branch isolation: branching leaves branch without draft.json and preserves parent draft.json.
    const ptForBranch = (await getPlaythroughRecordAsync(dir, pt.id))!;
    ptForBranch.turn = 1;
    ptForBranch.messages.push({
      id: "a1",
      role: "assistant",
      content: "Branch checkpoint",
      createdAt: "2026-12-10T01:00:00.000Z",
      turn: 1,
    });
    ptForBranch.snapshots = {
      ...ptForBranch.snapshots,
      a1: takeTurnSnapshot(ptForBranch),
    };
    updatePlaythroughRecord(dir, ptForBranch);
    await writePlaythroughDraftAsync(dir, pt.id, "Parent active draft");

    const branch = branchPlaythroughRecord(dir, pt.id, "a1", "Forked");
    expect(branch).not.toBeNull();
    expect(branch!.draft).toBeUndefined();
    expect(existsSync(playthroughDraftPath(dir, branch!.id))).toBe(false);
    expect((await getPlaythroughRecordAsync(dir, branch!.id))?.draft).toBeUndefined();
    expect((await getPlaythroughRecordAsync(dir, pt.id))?.draft).toBe(
      "Parent active draft",
    );

    // 5. folderContainsId ignores draft.json, .bak, and .tmp.<pid>.<id> files.
    const synthId = "play_synthetic_only_artifacts";
    const synthFolder = playthroughFolderPath(dir, synthId);
    mkdirSync(synthFolder, { recursive: true });
    writeFileSync(
      join(synthFolder, "draft.json"),
      JSON.stringify({ id: synthId, draft: "x", draftUpdatedAt: tieTimestamp }),
      "utf8",
    );
    writeFileSync(
      join(synthFolder, `${synthId}.json.bak`),
      JSON.stringify({ id: synthId }),
      "utf8",
    );
    writeFileSync(
      join(synthFolder, `${synthId}.json.tmp.123.1`),
      JSON.stringify({ id: synthId }),
      "utf8",
    );
    expect(folderContainsId(synthFolder, synthId)).toBe(false);
  });

  it("Concurrent multi-folder draft burst & pagination preserves cache generation, zero leaked locks, and clean quarantine", async () => {
    const dir = makeTempDir("bl-burst-");
    const pts: Playthrough[] = [];

    for (let i = 0; i < 4; i++) {
      const p = createPlaythroughRecord(dir, `Burst Story ${i}`);
      p.snapshots = {};
      for (let s = 1; s <= 10; s++) {
        p.turn = s;
        p.snapshots[`msg_${s}`] = takeTurnSnapshot(p);
      }
      p.turn = 0;
      p.updatedAt = `2026-12-11T00:00:0${i}.000Z`;
      updatePlaythroughRecord(dir, p);
      pts.push(p);
    }

    const warm = listPlaythroughSummaries(dir, { page: 1, pageSize: 2 });
    expect(warm.total).toBe(4);
    expect(warm.playthroughs).toHaveLength(2);
    const genBefore = getPlaythroughCacheGeneration();

    const readResults: Array<Playthrough | null> = [];
    const concurrentOps: Array<Promise<unknown>> = [];

    for (let i = 0; i < 4; i++) {
      const id = pts[i].id;
      concurrentOps.push(writePlaythroughDraftAsync(dir, id, `draft-init-${i}`));
      concurrentOps.push(
        mutatePlaythroughAsync(dir, id, (current) => {
          if (!current) {
            throw new Error(`Missing playthrough ${id}`);
          }
          return {
            state: {
              ...current,
              turn: current.turn + 1,
            },
            result: current.turn + 1,
          };
        }),
      );
      concurrentOps.push(
        getPlaythroughRecordAsync(dir, id).then((rec) => {
          readResults.push(rec);
          return rec;
        }),
      );
      concurrentOps.push(
        writePlaythroughDraftAsync(dir, id, i === 3 ? "" : `draft-final-${i}`),
      );
    }

    expect(concurrentOps).toHaveLength(16);
    await Promise.all(concurrentOps);

    expect(getPlaythroughCacheGeneration()).toBe(genBefore + 4);
    expect(activeLockCount()).toBe(0);
    expect(readResults.every((r) => r !== null)).toBe(true);

    for (let i = 0; i < 4; i++) {
      const id = pts[i].id;
      const rawJson = JSON.parse(
        readFileSync(playthroughPath(dir, id), "utf8"),
      ) as Record<string, unknown>;
      expect("draft" in rawJson).toBe(false);
      expect("draftUpdatedAt" in rawJson).toBe(false);

      const loaded = await getPlaythroughRecordAsync(dir, id);
      expect(loaded?.turn).toBe(1);
      expect(loaded?.draft).toBe(i === 3 ? "" : `draft-final-${i}`);
    }

    const page1 = listPlaythroughSummaries(dir, { page: 1, pageSize: 2 });
    const page2 = listPlaythroughSummaries(dir, { page: 2, pageSize: 2 });
    expect(page1.total).toBe(4);
    expect(page2.total).toBe(4);
    expect(page1.failures).toEqual([]);
    expect(page2.failures).toEqual([]);
    expect(page1.playthroughs).toHaveLength(2);
    expect(page2.playthroughs).toHaveLength(2);

    const pagedIds = [
      ...page1.playthroughs.map((s) => s.id),
      ...page2.playthroughs.map((s) => s.id),
    ];
    expect(new Set(pagedIds).size).toBe(4);

    // Corrupt 1 <id>.json and verify quarantine behavior across two uncached scans.
    const corruptId = pts[0].id;
    writeFileSync(playthroughPath(dir, corruptId), "{corrupt-json", "utf8");

    invalidatePlaythroughCache();
    const scan1 = listPlaythroughRecords(dir);
    expect(scan1.failures).toHaveLength(1);
    expect(scan1.failures[0].id).toBe(corruptId);
    expect(scan1.playthroughs).toHaveLength(3);

    invalidatePlaythroughCache();
    const scan2 = listPlaythroughRecords(dir);
    expect(scan2.failures).toEqual([]);
    expect(scan2.playthroughs).toHaveLength(3);

    expect(existsSync(playthroughDraftPath(dir, corruptId))).toBe(true);
    const preservedDraft = JSON.parse(
      readFileSync(playthroughDraftPath(dir, corruptId), "utf8"),
    ) as { draft: string };
    expect(preservedDraft.draft).toBe("draft-final-0");
  });
});

describe("playthrough archive & timeline export contracts", () => {
  it("rejects 0-byte archive input", () => {
    const root = makeTempDir("bl-arch-empty-");
    const dataDir = join(root, "playthroughs");
    const imagesDir = join(root, "images");
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(imagesDir, { recursive: true });

    expect(() =>
      importPlaythroughArchive(Buffer.alloc(0), { dataDir, imagesDir }),
    ).toThrow(/empty/i);
  });

  it("imports bloated .blplay.zip and bare .json archives, strips snapshot embeddings, preserves live vectors & schemaVersion 2, migrates draft sidecar, and re-exports cleanly", () => {
    const root = makeTempDir("bl-arch-bloated-");
    const seedDir = join(root, "seed");
    const dataDir = join(root, "data");
    const imagesDir = join(root, "images");
    mkdirSync(seedDir, { recursive: true });
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(imagesDir, { recursive: true });

    const source = createPlaythroughRecord(seedDir, "Archive Source");
    source.schemaVersion = 2;
    source.turn = 1;
    source.messages = [
      {
        id: "msg_a1",
        role: "assistant",
        content: "Opening scene",
        createdAt: "2026-12-10T00:00:00.000Z",
        turn: 1,
      },
    ];
    source.memoryEvents = [
      makeMemoryEvent("live_m1", source.id, source.branchId, 1, "Live main", {
        embedding: [0.11, 0.22],
        embeddingModel: "embed-live",
      }),
    ];
    source.memoryLayers = {
      recent: [
        makeMemoryEvent(
          "live_r1",
          source.id,
          source.branchId,
          1,
          "Live recent",
          {
            embedding: [0.11, 0.22],
            embeddingModel: "embed-live",
          },
        ),
      ],
      compressed: [
        makeMemoryEvent(
          "live_c1",
          source.id,
          source.branchId,
          1,
          "Live compressed",
          {
            embedding: [0.11, 0.22],
            embeddingModel: "embed-live",
          },
        ),
      ],
    };

    const bloatedSnap = takeTurnSnapshot(source);
    bloatedSnap.memoryEvents = [
      makeMemoryEvent("snap_m_vec", source.id, source.branchId, 1, "Snap m1", {
        embedding: [0.99, 0.88],
        embeddingModel: "embed-legacy",
      }),
      makeMemoryEvent(
        "snap_m_empty",
        source.id,
        source.branchId,
        1,
        "Snap m empty",
        {
          embedding: [],
          embeddingModel: "",
        },
      ),
    ];
    bloatedSnap.memoryLayers = {
      recent: [
        makeMemoryEvent(
          "snap_r_vec",
          source.id,
          source.branchId,
          1,
          "Snap r1",
          {
            embedding: [0.99, 0.88],
            embeddingModel: "embed-legacy",
          },
        ),
        makeMemoryEvent(
          "snap_r_empty",
          source.id,
          source.branchId,
          1,
          "Snap r empty",
          {
            embedding: [],
            embeddingModel: "",
          },
        ),
      ],
      compressed: [
        makeMemoryEvent(
          "snap_c_vec",
          source.id,
          source.branchId,
          1,
          "Snap c1",
          {
            embedding: [0.99, 0.88],
            embeddingModel: "embed-legacy",
          },
        ),
        makeMemoryEvent(
          "snap_c_empty",
          source.id,
          source.branchId,
          1,
          "Snap c empty",
          {
            embedding: [],
            embeddingModel: "",
          },
        ),
      ],
    };
    source.snapshots = { msg_a1: bloatedSnap };
    source.draft = "Archive draft";
    source.draftUpdatedAt = "2026-12-10T01:00:00.000Z";

    const zipBuffer = encodeZip([
      {
        name: "manifest.json",
        data: Buffer.from(
          JSON.stringify({
            spec: "bobbinloom_playthrough",
            specVersion: 1,
            exportedAt: "2026-12-10T02:00:00.000Z",
            includeTimelines: false,
            rootPlaythroughId: source.id,
            entries: [
              {
                id: source.id,
                name: source.name,
                path: "playthrough.json",
                isRoot: true,
              },
            ],
          }),
          "utf8",
        ),
      },
      {
        name: "playthrough.json",
        data: Buffer.from(JSON.stringify(source), "utf8"),
      },
    ]);
    const bareJsonBuffer = Buffer.from(JSON.stringify(source), "utf8");

    const zipImported = importPlaythroughArchive(zipBuffer, {
      dataDir,
      imagesDir,
      fileName: "archive.blplay.zip",
    });
    const jsonImported = importPlaythroughArchive(bareJsonBuffer, {
      dataDir,
      imagesDir,
      fileName: "backup.json",
    });

    for (const imp of [zipImported.playthrough, jsonImported.playthrough]) {
      expect(imp.schemaVersion).toBe(CURRENT_PLAYTHROUGH_VERSION);
      expect(imp.id).not.toBe(source.id);
      expect(imp.branchId).not.toBe(source.branchId);
      expect(stripSnapshotEmbeddings(imp)).toBe(false);

      const snapEvents = collectAllSnapshotEvents(imp);
      expect(snapEvents).toHaveLength(6);
      for (const snapEv of snapEvents) {
        expect(snapEv.embedding).toBeUndefined();
        expect(snapEv.embeddingModel).toBeUndefined();
        expect(snapEv.playthroughId).toBe(imp.id);
        expect(snapEv.branchId).toBe(imp.branchId);
      }

      const liveEvents = collectAllEventsFromPlaythrough(imp);
      expect(liveEvents).toHaveLength(3);
      for (const liveEv of liveEvents) {
        expect(liveEv.embedding).toEqual([0.11, 0.22]);
        expect(liveEv.embeddingModel).toBe("embed-live");
        expect(liveEv.playthroughId).toBe(imp.id);
        expect(liveEv.branchId).toBe(imp.branchId);
      }

      expect(existsSync(playthroughDraftPath(dataDir, imp.id))).toBe(true);
      const draftSidecar = JSON.parse(
        readFileSync(playthroughDraftPath(dataDir, imp.id), "utf8"),
      ) as { draft: string };
      expect(draftSidecar.draft).toBe("Archive draft");

      const rawPersisted = JSON.parse(
        readFileSync(playthroughPath(dataDir, imp.id), "utf8"),
      ) as Record<string, unknown>;
      expect("draft" in rawPersisted).toBe(false);
      expect("draftUpdatedAt" in rawPersisted).toBe(false);
    }

    const reExported = exportPlaythroughArchive(zipImported.playthrough.id, {
      dataDir,
      imagesDir,
      includeTimelines: false,
    });
    expect(reExported).not.toBeNull();
    const decoded = decodeZip(reExported!.zip);
    const reExportedBuf = decoded.get("playthrough.json");
    expect(reExportedBuf).toBeDefined();
    const reExportedPt = JSON.parse(
      reExportedBuf!.toString("utf8"),
    ) as Playthrough;

    const reExportedLive = collectAllEventsFromPlaythrough(reExportedPt);
    expect(reExportedLive).toHaveLength(3);
    for (const ev of reExportedLive) {
      expect(ev.embedding).toEqual([0.11, 0.22]);
      expect(ev.embeddingModel).toBe("embed-live");
    }

    const reExportedSnap = collectAllSnapshotEvents(reExportedPt);
    expect(reExportedSnap).toHaveLength(6);
    for (const ev of reExportedSnap) {
      expect(ev.embedding).toBeUndefined();
      expect(ev.embeddingModel).toBeUndefined();
    }
  });

  it("exports and re-imports multi-branch timeline tree with shared deduplicated PNGs and stripped snapshot embeddings", () => {
    const root = makeTempDir("bl-arch-tree-");
    const srcDataDir = join(root, "src-data");
    const srcImagesDir = join(root, "src-images");
    const destDataDir = join(root, "dest-data");
    const destImagesDir = join(root, "dest-images");
    mkdirSync(srcDataDir, { recursive: true });
    mkdirSync(srcImagesDir, { recursive: true });
    mkdirSync(destDataDir, { recursive: true });
    mkdirSync(destImagesDir, { recursive: true });

    const { rootPt, img1Bytes, img2Bytes, img1File, img2File } =
      buildTimelineTreeWithBloatedChild(srcDataDir, "Timeline Root");

    const exported = exportPlaythroughArchive(rootPt.id, {
      dataDir: srcDataDir,
      imagesDir: srcImagesDir,
      includeTimelines: true,
    });
    expect(exported).not.toBeNull();
    expect(exported!.playthroughCount).toBe(3);
    expect(exported!.imageCount).toBe(2);

    const exportedImageEntries = [...decodeZip(exported!.zip).keys()].filter(
      (name) => name.startsWith("images/"),
    );
    expect(exportedImageEntries).toHaveLength(2);

    const imported = importPlaythroughArchive(exported!.zip, {
      dataDir: destDataDir,
      imagesDir: destImagesDir,
      fileName: exported!.fileName,
    });
    expect(imported.importedCount).toBe(3);

    const importedRecords = listPlaythroughRecords(destDataDir, {
      includeTimelineBranches: true,
    }).playthroughs;
    expect(importedRecords).toHaveLength(3);

    for (const rec of importedRecords) {
      expect(rec.schemaVersion).toBe(CURRENT_PLAYTHROUGH_VERSION);
      expect(stripSnapshotEmbeddings(rec)).toBe(false);
      for (const snapEv of collectAllSnapshotEvents(rec)) {
        expect(snapEv.embedding).toBeUndefined();
        expect(snapEv.embeddingModel).toBeUndefined();
      }

      const recImgDir = playthroughImagesDir(destDataDir, rec.id);
      const img1Path = join(recImgDir, img1File);
      const img2Path = join(recImgDir, img2File);
      expect(existsSync(img1Path)).toBe(true);
      expect(existsSync(img2Path)).toBe(true);
      expect(readFileSync(img1Path).equals(img1Bytes)).toBe(true);
      expect(readFileSync(img2Path).equals(img2Bytes)).toBe(true);
    }
  });

  it("BUG-106: exportPlaythroughArchive(includeTimelines: true) strips legacy snapshot embeddings on child branches", () => {
    const root = makeTempDir("bl-arch-child-strip-");
    const srcDataDir = join(root, "src-data");
    const srcImagesDir = join(root, "src-images");
    mkdirSync(srcDataDir, { recursive: true });
    mkdirSync(srcImagesDir, { recursive: true });

    const { rootPt } = buildTimelineTreeWithBloatedChild(
      srcDataDir,
      "Child Strip Root",
    );

    const exported = exportPlaythroughArchive(rootPt.id, {
      dataDir: srcDataDir,
      imagesDir: srcImagesDir,
      includeTimelines: true,
    });
    expect(exported).not.toBeNull();

    const zipEntries = decodeZip(exported!.zip);
    const ptJsonEntries = [...zipEntries.entries()].filter(
      ([name]) => name.startsWith("playthroughs/") && name.endsWith(".json"),
    );
    expect(ptJsonEntries).toHaveLength(3);

    const childEntries = ptJsonEntries.filter(
      ([name]) => name !== `playthroughs/${rootPt.id}.json`,
    );
    expect(childEntries).toHaveLength(2);

    for (const [, buf] of childEntries) {
      const childPt = JSON.parse(buf.toString("utf8")) as Playthrough;
      for (const snapEv of collectAllSnapshotEvents(childPt)) {
        expect(snapEv.embedding).toBeUndefined();
        expect(snapEv.embeddingModel).toBeUndefined();
      }
    }
  });
});
