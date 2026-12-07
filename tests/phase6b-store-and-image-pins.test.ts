import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Playthrough, TurnSnapshot } from "../src/schemas";
import {
  imageFilePath,
  isPendingImagePinned,
  pinPendingImage,
  saveImageBytes,
  sweepOrphanImages,
  sweepOrphansWithStats,
  unpinPendingImage,
} from "../src/server/imageStore";
import { atomicWriteJson, quarantineFolder } from "../src/server/persistence";
import {
  activeLockCount,
  branchPlaythroughRecord,
  createCharacterTemplateRecord,
  createPlaythroughRecord,
  deletePlaythroughRecordAsync,
  findFolderContainingId,
  getPlaythroughCacheGeneration,
  getPlaythroughRecord,
  getPlaythroughRecordAsync,
  invalidatePlaythroughCache,
  legacyFlatPlaythroughPath,
  listCharacterTemplates,
  listPlaythroughRecords,
  listPlaythroughSummaries,
  mutatePlaythroughAsync,
  playthroughFolderPath,
  playthroughImagesDir,
  playthroughPath,
  updatePlaythroughRecord,
  withPlaythroughLock,
} from "../src/server/store";

const tempDirs: string[] = [];

function createTempWorkspace(prefix: string): {
  root: string;
  dataDir: string;
  charsDir: string;
  personasDir: string;
  imagesDir: string;
} {
  const root = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(root);
  const dataDir = join(root, "playthroughs");
  const charsDir = join(root, "characters");
  const personasDir = join(root, "personas");
  const imagesDir = join(root, "images");
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(charsDir, { recursive: true });
  mkdirSync(personasDir, { recursive: true });
  mkdirSync(imagesDir, { recursive: true });
  return { root, dataDir, charsDir, personasDir, imagesDir };
}

function createDeferred<T = void>(): {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
} {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function setupDeleteFixpointFixture(
  dataDir: string,
  personasDir: string,
  charactersDir: string,
): {
  root: Playthrough;
  branch1: Playthrough;
  turn1MsgId: string;
} {
  const seedRoot = createPlaythroughRecord(
    dataDir,
    "Root Timeline",
    undefined,
    [],
    undefined,
    undefined,
    { personasDir, charactersDir },
  );
  rmSync(playthroughFolderPath(dataDir, seedRoot.id), {
    recursive: true,
    force: true,
  });

  const baseSnapshot: TurnSnapshot = {
    turn: 1,
    activeCharacters: [],
    worldState: [],
    playerCharacter: seedRoot.playerCharacter,
    characters: [],
    characterTemplates: [],
    inventory: seedRoot.inventory,
    itemCatalog: seedRoot.itemCatalog,
    memoryEvents: [],
    memoryLayers: { recent: [], compressed: [] },
    lorebookIds: [],
    chapters: [],
    storyMetaSummaries: [],
    currentChapterStartedAtTurn: 1,
  };

  const root: Playthrough = {
    ...seedRoot,
    id: "play_a_root",
    turn: 2,
    messages: [
      {
        id: "msg_u1",
        role: "user",
        content: "Turn 1 prompt",
        createdAt: "2026-01-01T00:01:00.000Z",
        turn: 1,
      },
      {
        id: "msg_a1",
        role: "assistant",
        content: "Turn 1 reply",
        createdAt: "2026-01-01T00:01:05.000Z",
        turn: 1,
      },
      {
        id: "msg_u2",
        role: "user",
        content: "Turn 2 prompt",
        createdAt: "2026-01-01T00:02:00.000Z",
        turn: 2,
      },
      {
        id: "msg_a2",
        role: "assistant",
        content: "Turn 2 reply",
        createdAt: "2026-01-01T00:02:05.000Z",
        turn: 2,
      },
    ],
    snapshots: {
      msg_a1: structuredClone(baseSnapshot),
      msg_a2: structuredClone(baseSnapshot),
    },
  };
  updatePlaythroughRecord(dataDir, root);

  const rawBranch1 = branchPlaythroughRecord(
    dataDir,
    root.id,
    "msg_a2",
    "Branch One",
  );
  if (!rawBranch1) {
    throw new Error("Expected branchPlaythroughRecord to create Branch One");
  }
  rmSync(playthroughFolderPath(dataDir, rawBranch1.id), {
    recursive: true,
    force: true,
  });

  const branch1: Playthrough = {
    ...rawBranch1,
    id: "play_m_branch1",
  };
  updatePlaythroughRecord(dataDir, branch1);

  return { root, branch1, turn1MsgId: "msg_a1" };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("phase 6b store hardening and image pins", () => {
  it("store_quarantineAndTempFolderIsolation_hidesDeletedBackupsFromAllReaders", () => {
    const { dataDir, charsDir, personasDir, imagesDir } = createTempWorkspace(
      "bobbinloom-p6b-quarantine-",
    );

    const pt = createPlaythroughRecord(
      dataDir,
      "Quarantine Run",
      undefined,
      [],
      undefined,
      undefined,
      { personasDir, charactersDir: charsDir },
    );
    const { file: imgFile } = saveImageBytes(
      Buffer.from("quarantined-image-bytes"),
      "image/png",
      playthroughImagesDir(dataDir, pt.id),
    );
    const char = createCharacterTemplateRecord("Elena", charsDir);

    expect(findFolderContainingId(dataDir, pt.id)).toBe(
      playthroughFolderPath(dataDir, pt.id),
    );
    expect(imageFilePath(imgFile, imagesDir, dataDir)).toBe(
      join(playthroughImagesDir(dataDir, pt.id), imgFile),
    );
    const charFolder = findFolderContainingId(charsDir, char.id);
    expect(charFolder).not.toBeNull();
    if (!charFolder) {
      throw new Error("Expected character folder before quarantine");
    }

    const ptBak = quarantineFolder(playthroughFolderPath(dataDir, pt.id));
    expect(ptBak).toBe(join(dataDir, `${pt.id}.bak`));
    if (!ptBak) {
      throw new Error("Expected playthrough folder quarantine to succeed");
    }

    for (const suffix of [
      ".bak.20260101-000000",
      ".tmp",
      ".tmp.9999.abcd-ef01",
    ]) {
      cpSync(ptBak, join(dataDir, `${pt.id}${suffix}`), { recursive: true });
    }

    const charBak = quarantineFolder(charFolder);
    expect(charBak).not.toBeNull();
    if (!charBak) {
      throw new Error("Expected character folder quarantine to succeed");
    }
    for (const suffix of [
      ".bak.20260101-000000",
      ".tmp",
      ".tmp.9999.abcd-ef01",
    ]) {
      cpSync(charBak, `${charFolder}${suffix}`, { recursive: true });
    }

    invalidatePlaythroughCache();

    const listedPlaythroughs = listPlaythroughRecords(dataDir, {
      includeTimelineBranches: true,
    });
    expect(listedPlaythroughs.playthroughs).toEqual([]);
    expect(listedPlaythroughs.failures).toEqual([]);
    expect(findFolderContainingId(dataDir, pt.id)).toBeNull();
    expect(findFolderContainingId(charsDir, char.id)).toBeNull();
    expect(listCharacterTemplates(charsDir)).toEqual([]);
    expect(imageFilePath(imgFile, imagesDir, dataDir)).toBeNull();
  });

  it("store_mutatePlaythroughAsync_noOpInvalidMissingReentrancyAndConcurrentBurst", async () => {
    const { dataDir, charsDir, personasDir } = createTempWorkspace(
      "bobbinloom-p6b-mutate-",
    );

    let missingCurrent: Playthrough | null | undefined;
    const missingResult = await mutatePlaythroughAsync(
      dataDir,
      "play_missing",
      (current) => {
        missingCurrent = current;
        return { result: null };
      },
    );
    expect(missingCurrent).toBeNull();
    expect(missingResult).toBeNull();
    expect(existsSync(playthroughFolderPath(dataDir, "play_missing"))).toBe(
      false,
    );
    expect(activeLockCount()).toBe(0);

    const pt = createPlaythroughRecord(
      dataDir,
      "Mutate Target",
      undefined,
      [],
      undefined,
      undefined,
      { personasDir, charactersDir: charsDir },
    );
    const filePath = playthroughPath(dataDir, pt.id);
    const initialBytes = readFileSync(filePath);
    const genAfterCreate = getPlaythroughCacheGeneration();

    const noopResult = await mutatePlaythroughAsync(
      dataDir,
      pt.id,
      (current) => {
        expect(current?.id).toBe(pt.id);
        return { result: "noop" };
      },
    );
    expect(noopResult).toBe("noop");
    expect(getPlaythroughCacheGeneration()).toBe(genAfterCreate);
    expect(readFileSync(filePath)).toEqual(initialBytes);
    expect(activeLockCount()).toBe(0);

    await expect(
      mutatePlaythroughAsync(dataDir, pt.id, (current) => {
        if (!current) {
          throw new Error("Expected current playthrough");
        }
        return {
          state: { ...current, schemaVersion: 0 },
          result: "invalid",
        };
      }),
    ).rejects.toThrow(/refusing to persist invalid playthrough/);
    expect(getPlaythroughCacheGeneration()).toBe(genAfterCreate);
    expect(readFileSync(filePath)).toEqual(initialBytes);
    expect(activeLockCount()).toBe(0);

    await expect(
      mutatePlaythroughAsync(dataDir, pt.id, async () => {
        await mutatePlaythroughAsync(dataDir, pt.id, () => ({
          result: "nested",
        }));
        return { result: "outer" };
      }),
    ).rejects.toThrow(/Re-entrant lock acquisition detected/);
    expect(getPlaythroughCacheGeneration()).toBe(genAfterCreate);
    expect(readFileSync(filePath)).toEqual(initialBytes);
    expect(activeLockCount()).toBe(0);

    const startTurn = pt.turn;
    const startGen = getPlaythroughCacheGeneration();
    const expectedTags = Array.from({ length: 18 }, (_, i) => `tag-${i}`);

    const tasks = Array.from({ length: 30 }, (_, i) => {
      if (i < 18) {
        return mutatePlaythroughAsync(dataDir, pt.id, (current) => {
          if (!current) {
            throw new Error("Expected current playthrough during burst");
          }
          return {
            state: {
              ...current,
              turn: current.turn + 1,
              tags: [...(current.tags ?? []), `tag-${i}`],
            },
            result: "mutated" as const,
          };
        });
      }
      if (i < 24) {
        return mutatePlaythroughAsync(dataDir, pt.id, () => ({
          result: "noop" as const,
        }));
      }
      if (i < 27) {
        return mutatePlaythroughAsync(dataDir, pt.id, () => {
          throw new Error(`intentional-error-${i}`);
        });
      }
      return mutatePlaythroughAsync(dataDir, pt.id, (current) => {
        if (!current) {
          throw new Error("Expected current playthrough for invalid case");
        }
        return {
          state: { ...current, schemaVersion: 0 },
          result: "invalid" as const,
        };
      });
    });

    let burstSettled = false;
    const burstPromise = Promise.allSettled(tasks).finally(() => {
      burstSettled = true;
    });

    while (!burstSettled) {
      const summaries = listPlaythroughSummaries(dataDir);
      expect(summaries.failures).toEqual([]);
      expect(summaries.playthroughs).toHaveLength(1);
      await new Promise<void>((resolve) => setImmediate(resolve));
    }

    const settled = await burstPromise;
    const fulfilled = settled.filter((r) => r.status === "fulfilled");
    const rejected = settled.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(24);
    expect(rejected).toHaveLength(6);

    const finalRecord = await getPlaythroughRecordAsync(dataDir, pt.id);
    expect(finalRecord).not.toBeNull();
    expect(finalRecord?.turn).toBe(startTurn + 18);
    for (const tag of expectedTags) {
      expect(finalRecord?.tags).toContain(tag);
    }

    const finalSummaries = listPlaythroughSummaries(dataDir);
    expect(finalSummaries.playthroughs[0]?.turn).toBe(startTurn + 18);
    for (const tag of expectedTags) {
      expect(finalSummaries.playthroughs[0]?.tags).toContain(tag);
    }
    expect(getPlaythroughCacheGeneration()).toBe(startGen + 18);
    expect(activeLockCount()).toBe(0);
  });

  it("store_getPlaythroughRecordAsync_migrationCacheCoherenceAndConcurrentDelete", async () => {
    const { dataDir, charsDir, personasDir } = createTempWorkspace(
      "bobbinloom-p6b-get-async-",
    );

    const seedOne = createPlaythroughRecord(
      dataDir,
      "Legacy One",
      undefined,
      [],
      undefined,
      undefined,
      { personasDir, charactersDir: charsDir },
    );
    rmSync(playthroughFolderPath(dataDir, seedOne.id), {
      recursive: true,
      force: true,
    });

    // Prime the list cache before placing the legacy flat file directly on disk.
    expect(listPlaythroughSummaries(dataDir).playthroughs).toEqual([]);

    const flatPathOne = legacyFlatPlaythroughPath(dataDir, seedOne.id);
    atomicWriteJson(flatPathOne, seedOne);
    const genBeforeMigrate = getPlaythroughCacheGeneration();

    const migrated = await getPlaythroughRecordAsync(dataDir, seedOne.id);
    expect(migrated?.id).toBe(seedOne.id);
    expect(existsSync(playthroughPath(dataDir, seedOne.id))).toBe(true);
    expect(existsSync(flatPathOne)).toBe(false);
    expect(getPlaythroughCacheGeneration()).toBe(genBeforeMigrate + 1);
    expect(
      listPlaythroughSummaries(dataDir).playthroughs.map((s) => s.id),
    ).toEqual([seedOne.id]);

    const seedTwo = createPlaythroughRecord(
      dataDir,
      "Legacy Two",
      undefined,
      [],
      undefined,
      undefined,
      { personasDir, charactersDir: charsDir },
    );
    rmSync(playthroughFolderPath(dataDir, seedTwo.id), {
      recursive: true,
      force: true,
    });
    const flatPathTwo = legacyFlatPlaythroughPath(dataDir, seedTwo.id);
    atomicWriteJson(flatPathTwo, seedTwo);

    const lockEntered = createDeferred<void>();
    const releaseGate = createDeferred<void>();
    const holdLock = withPlaythroughLock(dataDir, seedTwo.id, async () => {
      lockEntered.resolve();
      await releaseGate.promise;
    });
    await lockEntered.promise;
    expect(activeLockCount()).toBe(1);

    const concurrentRead = getPlaythroughRecordAsync(dataDir, seedTwo.id);

    // Ensure the pre-lock async read completes and queues on withPlaythroughLock
    // before the flat file is deleted.
    await readFile(flatPathTwo, "utf8");
    await readFile(flatPathTwo, "utf8");
    await readFile(flatPathTwo, "utf8");

    unlinkSync(flatPathTwo);
    releaseGate.resolve();
    await holdLock;

    const readResult = await concurrentRead;
    expect(readResult).toBeNull();
    expect(existsSync(playthroughPath(dataDir, seedTwo.id))).toBe(false);
    expect(existsSync(playthroughFolderPath(dataDir, seedTwo.id))).toBe(false);
    expect(activeLockCount()).toBe(0);
  });

  it("store_deletePlaythroughRecordAsync_fixpointRetryOnConcurrentBranch", async () => {
    // Case A: deleteBranches = false promotes B2 (turn 1) and reparents B1 (turn 2)
    {
      const { dataDir, charsDir, personasDir } = createTempWorkspace(
        "bobbinloom-p6b-del-reparent-",
      );
      const { root, branch1, turn1MsgId } = setupDeleteFixpointFixture(
        dataDir,
        personasDir,
        charsDir,
      );
      expect(branch1.branchId).not.toBe(root.branchId);

      const lockEntered = createDeferred<void>();
      const gate = createDeferred<void>();
      const holdBranchLock = withPlaythroughLock(
        dataDir,
        branch1.id,
        async () => {
          lockEntered.resolve();
          await gate.promise;
        },
      );
      await lockEntered.promise;
      expect(activeLockCount()).toBe(1);

      const delPromise = deletePlaythroughRecordAsync(dataDir, root.id, {
        deleteBranches: false,
      });

      while (activeLockCount() < 2) {
        await new Promise<void>((resolve) => setImmediate(resolve));
      }

      const branch2 = branchPlaythroughRecord(
        dataDir,
        root.id,
        turn1MsgId,
        "Earlier Branch",
      );
      expect(branch2).not.toBeNull();
      expect(branch2?.createdFromTurn).toBe(1);
      if (!branch2) {
        throw new Error("Expected Earlier Branch to be created");
      }

      gate.resolve();
      await holdBranchLock;
      expect(await delPromise).toBe(true);
      expect(activeLockCount()).toBe(0);

      expect(existsSync(playthroughFolderPath(dataDir, root.id))).toBe(false);

      const promoted = getPlaythroughRecord(dataDir, branch2.id);
      expect(promoted).not.toBeNull();
      expect(promoted?.isTimelineBranch).toBe(false);
      expect(promoted?.rootPlaythroughId).toBeUndefined();
      expect(promoted?.parentBranchId).toBeUndefined();
      expect(promoted?.createdFromTurn).toBeUndefined();

      const reparented = getPlaythroughRecord(dataDir, branch1.id);
      expect(reparented).not.toBeNull();
      expect(reparented?.rootPlaythroughId).toBe(branch2.id);
      expect(reparented?.parentBranchId).toBe(branch2.branchId);
    }

    // Case B: deleteBranches = true removes root, B1, and concurrently added B2
    {
      const { dataDir, charsDir, personasDir } = createTempWorkspace(
        "bobbinloom-p6b-del-cascade-",
      );
      const { root, branch1, turn1MsgId } = setupDeleteFixpointFixture(
        dataDir,
        personasDir,
        charsDir,
      );

      const lockEntered = createDeferred<void>();
      const gate = createDeferred<void>();
      const holdBranchLock = withPlaythroughLock(
        dataDir,
        branch1.id,
        async () => {
          lockEntered.resolve();
          await gate.promise;
        },
      );
      await lockEntered.promise;
      expect(activeLockCount()).toBe(1);

      const delPromise = deletePlaythroughRecordAsync(dataDir, root.id, {
        deleteBranches: true,
      });

      while (activeLockCount() < 2) {
        await new Promise<void>((resolve) => setImmediate(resolve));
      }

      const branch2 = branchPlaythroughRecord(
        dataDir,
        root.id,
        turn1MsgId,
        "Earlier Branch",
      );
      expect(branch2).not.toBeNull();
      if (!branch2) {
        throw new Error("Expected Earlier Branch to be created");
      }

      gate.resolve();
      await holdBranchLock;
      expect(await delPromise).toBe(true);
      expect(activeLockCount()).toBe(0);

      expect(existsSync(playthroughFolderPath(dataDir, root.id))).toBe(false);
      expect(existsSync(playthroughFolderPath(dataDir, branch1.id))).toBe(
        false,
      );
      expect(existsSync(playthroughFolderPath(dataDir, branch2.id))).toBe(
        false,
      );
      expect(
        listPlaythroughRecords(dataDir, { includeTimelineBranches: true })
          .playthroughs,
      ).toEqual([]);
    }
  });

  it("imageStore_pendingPinRefCountingBoundariesLiveMutateBarrierAndConcurrentSweeps", async () => {
    const { root, dataDir, charsDir, personasDir, imagesDir } =
      createTempWorkspace("bobbinloom-p6b-image-pins-");

    // 1. Unbalanced unpins never underflow subsequent pin
    const underflowFile = `${"a".repeat(64)}.png`;
    unpinPendingImage(underflowFile);
    unpinPendingImage(underflowFile);
    unpinPendingImage(underflowFile);
    expect(isPendingImagePinned(underflowFile)).toBe(false);
    try {
      pinPendingImage(underflowFile);
      expect(isPendingImagePinned(underflowFile)).toBe(true);
    } finally {
      unpinPendingImage(underflowFile);
    }
    expect(isPendingImagePinned(underflowFile)).toBe(false);

    // 2. 0-byte valid-hash orphan & non-directory file at playthroughImagesDir
    const ptBroken = createPlaythroughRecord(
      dataDir,
      "Broken Images Path",
      undefined,
      [],
      undefined,
      undefined,
      { personasDir, charactersDir: charsDir },
    );
    writeFileSync(playthroughImagesDir(dataDir, ptBroken.id), "not-a-dir");
    const { file: zeroByteFile } = saveImageBytes(
      Buffer.alloc(0),
      "image/png",
      imagesDir,
    );
    const zeroStats = sweepOrphansWithStats(dataDir, imagesDir);
    expect(zeroStats).toEqual({ removed: 1, freedBytes: 0 });
    expect(existsSync(join(imagesDir, zeroByteFile))).toBe(false);

    // 3. Shared-hash double-pin refcounting
    const sharedPayload = Buffer.from("shared-hash-png-payload");
    const { file: sharedFile } = saveImageBytes(
      sharedPayload,
      "image/png",
      imagesDir,
    );
    let sharedPinCount = 0;
    try {
      pinPendingImage(sharedFile);
      sharedPinCount += 1;
      pinPendingImage(sharedFile);
      sharedPinCount += 1;

      unpinPendingImage(sharedFile);
      sharedPinCount -= 1;
      expect(isPendingImagePinned(sharedFile)).toBe(true);

      const pinnedSweep = sweepOrphansWithStats(dataDir, imagesDir);
      expect(pinnedSweep).toEqual({ removed: 0, freedBytes: 0 });
      expect(existsSync(join(imagesDir, sharedFile))).toBe(true);

      unpinPendingImage(sharedFile);
      sharedPinCount -= 1;
      expect(isPendingImagePinned(sharedFile)).toBe(false);

      const releasedSweep = sweepOrphansWithStats(dataDir, imagesDir);
      expect(releasedSweep).toEqual({
        removed: 1,
        freedBytes: sharedPayload.byteLength,
      });
      expect(existsSync(join(imagesDir, sharedFile))).toBe(false);
    } finally {
      while (sharedPinCount > 0) {
        unpinPendingImage(sharedFile);
        sharedPinCount -= 1;
      }
    }

    // 4. Live mutatePlaythroughAsync barrier: sweep mid-flight & post-commit
    const ptLive = createPlaythroughRecord(
      dataDir,
      "Live Mutate Pin Barrier",
      undefined,
      [],
      undefined,
      undefined,
      { personasDir, charactersDir: charsDir },
    );
    const ptLiveImagesDir = playthroughImagesDir(dataDir, ptLive.id);
    const { file: liveFile } = saveImageBytes(
      Buffer.from("live-gallery-image"),
      "image/png",
      ptLiveImagesDir,
    );
    const enteredMutate = createDeferred<void>();
    const allowCommit = createDeferred<void>();
    let livePinned = false;
    try {
      pinPendingImage(liveFile);
      livePinned = true;

      const mutatePromise = mutatePlaythroughAsync(
        dataDir,
        ptLive.id,
        async (current) => {
          enteredMutate.resolve();
          await allowCommit.promise;
          if (!current) {
            throw new Error("Expected live playthrough during barrier");
          }
          return {
            state: {
              ...current,
              galleryImages: [
                ...(current.galleryImages ?? []),
                {
                  file: liveFile,
                  label: "Pinned Upload",
                  createdAt: "2026-01-01T00:00:00.000Z",
                },
              ],
            },
            result: liveFile,
          };
        },
      );

      await enteredMutate.promise;
      const midSweep = sweepOrphansWithStats(dataDir, imagesDir);
      expect(midSweep).toEqual({ removed: 0, freedBytes: 0 });
      expect(existsSync(join(ptLiveImagesDir, liveFile))).toBe(true);

      allowCommit.resolve();
      expect(await mutatePromise).toBe(liveFile);
    } finally {
      if (livePinned) {
        unpinPendingImage(liveFile);
        livePinned = false;
      }
    }

    expect(isPendingImagePinned(liveFile)).toBe(false);
    const postCommitSweep = sweepOrphansWithStats(dataDir, imagesDir);
    expect(postCommitSweep).toEqual({ removed: 0, freedBytes: 0 });
    expect(existsSync(join(ptLiveImagesDir, liveFile))).toBe(true);

    // 5. 12 overlapping async pin/unpin/throw-with-finally tasks across 6 distinct files
    const concurrentDir = join(root, "concurrent-images");
    const concurrentFiles = Array.from(
      { length: 6 },
      (_, i) =>
        saveImageBytes(
          Buffer.from(`concurrent-payload-${i}`),
          "image/png",
          concurrentDir,
        ).file,
    );

    const earlyGate = createDeferred<void>();
    const lateGate = createDeferred<void>();
    const earlyTasks: Promise<string>[] = [];
    const lateTasks: Promise<string>[] = [];

    try {
      for (let idx = 0; idx < concurrentFiles.length; idx += 1) {
        const file = concurrentFiles[idx];
        const earlyEntered = createDeferred<void>();
        const lateEntered = createDeferred<void>();

        const earlyTask = (async () => {
          pinPendingImage(file);
          try {
            earlyEntered.resolve();
            await earlyGate.promise;
            if (idx % 2 === 0) {
              throw new Error(`task-abort-${idx}`);
            }
            return file;
          } finally {
            unpinPendingImage(file);
          }
        })();

        const lateTask = (async () => {
          pinPendingImage(file);
          try {
            lateEntered.resolve();
            await lateGate.promise;
            return file;
          } finally {
            unpinPendingImage(file);
          }
        })();

        earlyTasks.push(earlyTask);
        lateTasks.push(lateTask);
        await Promise.all([earlyEntered.promise, lateEntered.promise]);
      }

      // All 12 tasks hold pins (2 per file): repeated sweeps remove nothing.
      expect(sweepOrphanImages([], concurrentDir)).toBe(0);
      expect(sweepOrphanImages([], concurrentDir)).toBe(0);
      expect(readdirSync(concurrentDir).sort()).toEqual(
        [...concurrentFiles].sort(),
      );

      earlyGate.resolve();
      const earlySettled = await Promise.allSettled(earlyTasks);
      expect(earlySettled.filter((r) => r.status === "rejected")).toHaveLength(
        3,
      );
      expect(earlySettled.filter((r) => r.status === "fulfilled")).toHaveLength(
        3,
      );

      // Late tasks still pin every file (refcount = 1): sweeps still preserve all 6.
      for (const file of concurrentFiles) {
        expect(isPendingImagePinned(file)).toBe(true);
      }
      expect(sweepOrphanImages([], concurrentDir)).toBe(0);
      expect(readdirSync(concurrentDir).sort()).toEqual(
        [...concurrentFiles].sort(),
      );

      lateGate.resolve();
      const lateSettled = await Promise.allSettled(lateTasks);
      expect(lateSettled.every((r) => r.status === "fulfilled")).toBe(true);

      for (const file of concurrentFiles) {
        expect(isPendingImagePinned(file)).toBe(false);
      }
      expect(sweepOrphanImages([], concurrentDir)).toBe(6);
      expect(readdirSync(concurrentDir)).toEqual([]);
    } finally {
      earlyGate.resolve();
      lateGate.resolve();
      await Promise.allSettled([...earlyTasks, ...lateTasks]);
      for (const file of concurrentFiles) {
        while (isPendingImagePinned(file)) {
          unpinPendingImage(file);
        }
      }
    }
  });
});
