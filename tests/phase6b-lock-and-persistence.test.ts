import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  atomicWriteFileAsync,
  atomicWriteJsonAsync,
  atomicWriteTextAsync,
  cleanupStaleTmp,
  isBackupEntryName,
  isTempEntryName,
  readJsonFileAsync,
} from "../src/server/persistence";
import {
  activeLockCount,
  createKeyedMutex,
  playthroughLockKey,
  withPlaythroughLock,
  withPlaythroughLocks,
} from "../src/server/playthroughLock";
import { ensureStoreDir } from "../src/server/stores/shared";

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "bobbinloom-phase6b-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

type Deferred<T = void> = {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: unknown) => void;
};

function createDeferred<T = void>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function yieldMicrotasks(count: number): Promise<void> {
  for (let i = 0; i < count; i += 1) {
    await Promise.resolve();
  }
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("phase6b lock and persistence", () => {
  it("playthroughLock_fifoDistinctParallelismReentrancyBoundaryKeysAndPathAliases", async () => {
    const mutex = createKeyedMutex();

    // 1. FIFO ordering on the same key with middle task rejecting "boom"
    const gate1 = createDeferred();
    const fifoOrder: string[] = [];
    const p1 = mutex.withLock("fifo", async () => {
      fifoOrder.push("t1-start");
      await gate1.promise;
      fifoOrder.push("t1-end");
      return "r1";
    });
    const p2 = mutex.withLock("fifo", async () => {
      fifoOrder.push("t2");
      throw new Error("boom");
    });
    const p3 = mutex.withLock("fifo", () => {
      fifoOrder.push("t3");
      return "r3";
    });

    await yieldMicrotasks(2);
    expect(fifoOrder).toEqual(["t1-start"]);
    gate1.resolve();

    const [s1, s2, s3] = await Promise.allSettled([p1, p2, p3]);
    expect(fifoOrder).toEqual(["t1-start", "t1-end", "t2", "t3"]);
    expect(s1).toEqual({ status: "fulfilled", value: "r1" });
    expect(s2.status).toBe("rejected");
    if (s2.status === "rejected") {
      expect(s2.reason).toBeInstanceOf(Error);
      if (s2.reason instanceof Error) {
        expect(s2.reason.message).toBe("boom");
      }
    }
    expect(s3).toEqual({ status: "fulfilled", value: "r3" });

    // 2. Distinct-key cross-handshake parallelism
    const enteredA = createDeferred();
    const enteredB = createDeferred();
    const releaseHandshake = createDeferred();
    const pA = mutex.withLock("alpha", async () => {
      enteredA.resolve();
      await enteredB.promise;
      await releaseHandshake.promise;
      return "A";
    });
    const pB = mutex.withLock("beta", async () => {
      enteredB.resolve();
      await enteredA.promise;
      await releaseHandshake.promise;
      return "B";
    });

    await Promise.all([enteredA.promise, enteredB.promise]);
    expect(mutex.activeCount()).toBe(2);
    releaseHandshake.resolve();
    await expect(Promise.all([pA, pB])).resolves.toEqual(["A", "B"]);

    // 3. Empty withLocks and boundary keys ("", "__proto__", "constructor")
    await expect(mutex.withLocks([], () => "empty-locks-ok")).resolves.toBe(
      "empty-locks-ok",
    );

    const protoOwnNamesBefore = Object.getOwnPropertyNames(Object.prototype);
    const bEmpty = createDeferred();
    const bProto = createDeferred();
    const bCtor = createDeferred();
    const pEmpty = mutex.withLock("", async () => {
      bEmpty.resolve();
      await bProto.promise;
      return "empty";
    });
    const pProto = mutex.withLock("__proto__", async () => {
      bProto.resolve();
      await bCtor.promise;
      return "proto";
    });
    const pCtor = mutex.withLock("constructor", async () => {
      bCtor.resolve();
      await bEmpty.promise;
      return "ctor";
    });

    await expect(Promise.all([pEmpty, pProto, pCtor])).resolves.toEqual([
      "empty",
      "proto",
      "ctor",
    ]);
    expect(Object.getOwnPropertyNames(Object.prototype)).toEqual(
      protoOwnNamesBefore,
    );

    // 4. Opposite/duplicate multi-key sets never deadlock
    const lockDir = tempDir();
    const multiEvents: string[] = [];
    let multiConcurrent = 0;
    let multiMax = 0;
    const pMulti1 = withPlaythroughLocks(
      lockDir,
      ["b", "a", "b", "a"],
      async () => {
        multiConcurrent += 1;
        multiMax = Math.max(multiMax, multiConcurrent);
        multiEvents.push("m1-enter");
        await yieldMicrotasks(3);
        multiEvents.push("m1-exit");
        multiConcurrent -= 1;
        return "m1";
      },
    );
    const pMulti2 = withPlaythroughLocks(lockDir, ["a", "b"], async () => {
      multiConcurrent += 1;
      multiMax = Math.max(multiMax, multiConcurrent);
      multiEvents.push("m2-enter");
      await yieldMicrotasks(2);
      multiEvents.push("m2-exit");
      multiConcurrent -= 1;
      return "m2";
    });

    await expect(Promise.all([pMulti1, pMulti2])).resolves.toEqual([
      "m1",
      "m2",
    ]);
    expect(multiMax).toBe(1);
    expect(multiEvents).toEqual(["m1-enter", "m1-exit", "m2-enter", "m2-exit"]);

    // 5. Re-entrancy fails loudly while distinct-key nesting succeeds
    await expect(
      mutex.withLock("reent", () => mutex.withLock("reent", () => "fail")),
    ).rejects.toThrow(/Re-entrant lock acquisition detected/);

    await expect(
      mutex.withLocks(["y", "x"], () => mutex.withLock("x", () => "fail")),
    ).rejects.toThrow(/Re-entrant lock acquisition detected/);

    await expect(
      mutex.withLock("x", () => mutex.withLocks(["y", "x"], () => "fail")),
    ).rejects.toThrow(/Re-entrant lock acquisition detected/);

    await expect(
      mutex.withLock("y", () => mutex.withLocks(["x", "y"], () => "fail")),
    ).rejects.toThrow(/Re-entrant lock acquisition detected/);

    await expect(
      mutex.withLock("nest-a", () =>
        mutex.withLock("nest-b", () => "nested-ok"),
      ),
    ).resolves.toBe("nested-ok");

    // 6. Path normalization serializes alias path with canonical dir
    const aliasDir = join(lockDir, ".", "sub", "..");
    expect(playthroughLockKey(aliasDir, "pt-norm")).toBe(
      playthroughLockKey(lockDir, "pt-norm"),
    );

    const aliasGate = createDeferred();
    const aliasOrder: string[] = [];
    const pAlias1 = withPlaythroughLock(lockDir, "pt-norm", async () => {
      aliasOrder.push("alias1-enter");
      await aliasGate.promise;
      aliasOrder.push("alias1-exit");
      return 1;
    });
    const pAlias2 = withPlaythroughLock(aliasDir, "pt-norm", () => {
      aliasOrder.push("alias2");
      return 2;
    });

    await yieldMicrotasks(2);
    expect(aliasOrder).toEqual(["alias1-enter"]);
    expect(activeLockCount()).toBe(1);
    aliasGate.resolve();

    await expect(Promise.all([pAlias1, pAlias2])).resolves.toEqual([1, 2]);
    expect(aliasOrder).toEqual(["alias1-enter", "alias1-exit", "alias2"]);

    // 7. Full map drain on both mutexes
    expect(mutex.activeCount()).toBe(0);
    expect(activeLockCount()).toBe(0);
  });

  it("playthroughLock_seededMicroSoak_maintainsFifoExclusionAndDrainsMap", async () => {
    const rng = mulberry32(0x6b010001);
    const mutex = createKeyedMutex();

    // Part A: 80 single-key FIFO tasks with ~25% sync/async rejections
    const startedSeq: number[] = [];
    const singleShouldReject: boolean[] = [];
    let singleActive = 0;
    let singleMax = 0;
    const singleTasks: Promise<number>[] = [];

    for (let i = 0; i < 80; i += 1) {
      const shouldReject = rng() < 0.25;
      const syncThrow = rng() < 0.5;
      const ticks = Math.floor(rng() * 3);
      singleShouldReject.push(shouldReject);

      if (shouldReject && syncThrow) {
        singleTasks.push(
          mutex.withLock("soak-single", () => {
            startedSeq.push(i);
            singleActive += 1;
            singleMax = Math.max(singleMax, singleActive);
            try {
              throw new Error(`soak-single-sync-fail-${i}`);
            } finally {
              singleActive -= 1;
            }
          }),
        );
      } else {
        singleTasks.push(
          mutex.withLock("soak-single", async () => {
            startedSeq.push(i);
            singleActive += 1;
            singleMax = Math.max(singleMax, singleActive);
            try {
              await yieldMicrotasks(ticks);
              if (shouldReject) {
                throw new Error(`soak-single-async-fail-${i}`);
              }
              return i;
            } finally {
              singleActive -= 1;
            }
          }),
        );
      }
    }

    const singleResults = await Promise.allSettled(singleTasks);
    expect(startedSeq).toEqual(Array.from({ length: 80 }, (_, idx) => idx));
    expect(singleMax).toBe(1);
    expect(singleActive).toBe(0);
    for (let i = 0; i < 80; i += 1) {
      const res = singleResults[i];
      if (singleShouldReject[i]) {
        expect(res.status).toBe("rejected");
      } else {
        expect(res).toEqual({ status: "fulfilled", value: i });
      }
    }
    expect(mutex.activeCount()).toBe(0);

    // Part B: 160 mixed single/multi-key tasks across 6 keys + 4 re-entrancy probes
    const soakKeys = ["k0", "k1", "k2", "k3", "k4", "k5"];
    const concurrent = new Map<string, number>(soakKeys.map((k) => [k, 0]));
    const maxConcurrent = new Map<string, number>(soakKeys.map((k) => [k, 0]));
    const mixedShouldReject: boolean[] = [];
    const mixedTasks: Promise<number>[] = [];
    const probeTasks: Promise<void>[] = [];
    const probeErrors: unknown[] = [];

    for (let i = 0; i < 160; i += 1) {
      const keyCount = 1 + Math.floor(rng() * 3);
      const picked: string[] = [];
      for (let j = 0; j < keyCount; j += 1) {
        picked.push(soakKeys[Math.floor(rng() * soakKeys.length)]);
      }
      const uniqueKeys = Array.from(new Set(picked));
      const rawKeys =
        uniqueKeys.length > 1 && rng() < 0.5
          ? [...uniqueKeys].reverse().concat(uniqueKeys[0])
          : picked;
      const shouldReject = rng() < 0.2;
      const ticks = Math.floor(rng() * 3);
      mixedShouldReject.push(shouldReject);

      const runner = async (): Promise<number> => {
        for (const k of uniqueKeys) {
          const next = (concurrent.get(k) ?? 0) + 1;
          concurrent.set(k, next);
          maxConcurrent.set(k, Math.max(maxConcurrent.get(k) ?? 0, next));
        }
        try {
          await yieldMicrotasks(ticks);
          if (shouldReject) {
            throw new Error(`soak-mixed-fail-${i}`);
          }
          return i;
        } finally {
          for (const k of uniqueKeys) {
            concurrent.set(k, (concurrent.get(k) ?? 0) - 1);
          }
        }
      };

      if (rawKeys.length === 1) {
        mixedTasks.push(mutex.withLock(rawKeys[0], runner));
      } else {
        mixedTasks.push(mutex.withLocks(rawKeys, runner));
      }

      if (i === 20) {
        probeTasks.push(
          mutex.withLock("k1", async () => {
            const next = (concurrent.get("k1") ?? 0) + 1;
            concurrent.set("k1", next);
            maxConcurrent.set(
              "k1",
              Math.max(maxConcurrent.get("k1") ?? 0, next),
            );
            try {
              await mutex.withLock("k1", () => {});
            } catch (err) {
              probeErrors.push(err);
            } finally {
              concurrent.set("k1", (concurrent.get("k1") ?? 0) - 1);
            }
          }),
        );
      } else if (i === 60) {
        probeTasks.push(
          mutex.withLocks(["k3", "k1"], async () => {
            for (const k of ["k1", "k3"]) {
              const next = (concurrent.get(k) ?? 0) + 1;
              concurrent.set(k, next);
              maxConcurrent.set(k, Math.max(maxConcurrent.get(k) ?? 0, next));
            }
            try {
              await mutex.withLock("k3", () => {});
            } catch (err) {
              probeErrors.push(err);
            } finally {
              for (const k of ["k1", "k3"]) {
                concurrent.set(k, (concurrent.get(k) ?? 0) - 1);
              }
            }
          }),
        );
      } else if (i === 100) {
        probeTasks.push(
          mutex.withLock("k0", async () => {
            const next = (concurrent.get("k0") ?? 0) + 1;
            concurrent.set("k0", next);
            maxConcurrent.set(
              "k0",
              Math.max(maxConcurrent.get("k0") ?? 0, next),
            );
            try {
              // Sorted inner acquisition checks "k0" first
              await mutex.withLocks(["k4", "k0"], () => {});
            } catch (err) {
              probeErrors.push(err);
            } finally {
              concurrent.set("k0", (concurrent.get("k0") ?? 0) - 1);
            }
          }),
        );
      } else if (i === 140) {
        probeTasks.push(
          mutex.withLocks(["k5", "k2"], async () => {
            for (const k of ["k2", "k5"]) {
              const next = (concurrent.get(k) ?? 0) + 1;
              concurrent.set(k, next);
              maxConcurrent.set(k, Math.max(maxConcurrent.get(k) ?? 0, next));
            }
            try {
              // Sorted inner acquisition checks "k2" first
              await mutex.withLocks(["k4", "k2"], () => {});
            } catch (err) {
              probeErrors.push(err);
            } finally {
              for (const k of ["k2", "k5"]) {
                concurrent.set(k, (concurrent.get(k) ?? 0) - 1);
              }
            }
          }),
        );
      }
    }

    const [mixedResults, probeResults] = await Promise.all([
      Promise.allSettled(mixedTasks),
      Promise.allSettled(probeTasks),
    ]);

    for (let i = 0; i < 160; i += 1) {
      const res = mixedResults[i];
      if (mixedShouldReject[i]) {
        expect(res.status).toBe("rejected");
      } else {
        expect(res).toEqual({ status: "fulfilled", value: i });
      }
    }
    for (const res of probeResults) {
      expect(res.status).toBe("fulfilled");
    }
    expect(probeErrors).toHaveLength(4);
    for (const err of probeErrors) {
      expect(err).toBeInstanceOf(Error);
      if (err instanceof Error) {
        expect(err.message).toMatch(/Re-entrant lock acquisition detected/);
      }
    }
    for (const k of soakKeys) {
      expect(maxConcurrent.get(k)).toBe(1);
      expect(concurrent.get(k)).toBe(0);
    }

    // Part C: 16 path-alias tasks via withPlaythroughLock / withPlaythroughLocks
    const soakDir = tempDir();
    const aliases = [
      soakDir,
      join(soakDir, ".", "sub", ".."),
      join(soakDir, "a", "b", "..", ".."),
    ];
    const ptActive = new Map<string, number>([
      ["pt-alpha", 0],
      ["pt-beta", 0],
    ]);
    const ptMax = new Map<string, number>([
      ["pt-alpha", 0],
      ["pt-beta", 0],
    ]);
    const aliasTasks: Promise<number>[] = [];
    const aliasShouldReject: boolean[] = [];

    for (let i = 0; i < 16; i += 1) {
      const dirAlias = aliases[Math.floor(rng() * aliases.length)];
      const mode = Math.floor(rng() * 3);
      const ids =
        mode === 0
          ? ["pt-alpha"]
          : mode === 1
            ? ["pt-beta"]
            : ["pt-beta", "pt-alpha", "pt-beta"];
      const uniqueIds = Array.from(new Set(ids));
      const shouldReject = rng() < 0.2;
      const ticks = 1 + Math.floor(rng() * 2);
      aliasShouldReject.push(shouldReject);

      const runner = async (): Promise<number> => {
        for (const id of uniqueIds) {
          const next = (ptActive.get(id) ?? 0) + 1;
          ptActive.set(id, next);
          ptMax.set(id, Math.max(ptMax.get(id) ?? 0, next));
        }
        try {
          await yieldMicrotasks(ticks);
          if (shouldReject) {
            throw new Error(`soak-alias-fail-${i}`);
          }
          return i;
        } finally {
          for (const id of uniqueIds) {
            ptActive.set(id, (ptActive.get(id) ?? 0) - 1);
          }
        }
      };

      if (ids.length === 1) {
        aliasTasks.push(withPlaythroughLock(dirAlias, ids[0], runner));
      } else {
        aliasTasks.push(withPlaythroughLocks(dirAlias, ids, runner));
      }
    }

    const aliasResults = await Promise.allSettled(aliasTasks);
    for (let i = 0; i < 16; i += 1) {
      const res = aliasResults[i];
      if (aliasShouldReject[i]) {
        expect(res.status).toBe("rejected");
      } else {
        expect(res).toEqual({ status: "fulfilled", value: i });
      }
    }
    expect(ptMax.get("pt-alpha")).toBe(1);
    expect(ptMax.get("pt-beta")).toBe(1);
    expect(ptActive.get("pt-alpha")).toBe(0);
    expect(ptActive.get("pt-beta")).toBe(0);

    expect(mutex.activeCount()).toBe(0);
    expect(activeLockCount()).toBe(0);
  });

  it("persistence_4KbEolProbeBoundaryAndAsyncJsonErrors", async () => {
    const dir = tempDir();
    const payload = "line1\nline2\n";

    // 1. 0-byte empty file -> LF
    const emptyFile = join(dir, "empty.txt");
    writeFileSync(emptyFile, "", "utf8");
    await atomicWriteTextAsync(emptyFile, payload);
    expect(readFileSync(emptyFile, "utf8")).toBe("line1\nline2\n");

    // 2. 4096-byte CR-only at byte 4095 -> LF
    const crOnlyBoundary = join(dir, "cr-4096.txt");
    writeFileSync(crOnlyBoundary, `${"x".repeat(4095)}\r`, "utf8");
    await atomicWriteTextAsync(crOnlyBoundary, payload);
    expect(readFileSync(crOnlyBoundary, "utf8")).toBe("line1\nline2\n");

    // 3. CRLF at [4094, 4095] -> CRLF preserved
    const crlfInsideProbe = join(dir, "crlf-4094-4095.txt");
    writeFileSync(crlfInsideProbe, `${"x".repeat(4094)}\r\n`, "utf8");
    await atomicWriteTextAsync(crlfInsideProbe, payload);
    expect(readFileSync(crlfInsideProbe, "utf8")).toBe("line1\r\nline2\r\n");

    // 4. CRLF straddling [4095, 4096] -> LF (LF byte sits outside 4096-byte probe)
    const crlfStraddling = join(dir, "crlf-straddle-4095-4096.txt");
    writeFileSync(crlfStraddling, `${"x".repeat(4095)}\r\n`, "utf8");
    await atomicWriteTextAsync(crlfStraddling, payload);
    expect(readFileSync(crlfStraddling, "utf8")).toBe("line1\nline2\n");

    // 5. Normal existing CRLF file -> CRLF preserved
    const normalCrlf = join(dir, "normal-crlf.txt");
    writeFileSync(normalCrlf, "first\r\nsecond\r\n", "utf8");
    await atomicWriteTextAsync(normalCrlf, payload);
    expect(readFileSync(normalCrlf, "utf8")).toBe("line1\r\nline2\r\n");

    // readJsonFileAsync cases
    const validJson = join(dir, "valid.json");
    writeFileSync(validJson, '{"hello":"world","count":3}', "utf8");
    expect(await readJsonFileAsync(validJson)).toEqual({
      ok: true,
      data: { hello: "world", count: 3 },
    });

    const missingJson = join(dir, "does-not-exist.json");
    expect(await readJsonFileAsync(missingJson)).toEqual({
      ok: false,
      reason: "missing",
    });

    const zeroByteJson = join(dir, "zero.json");
    writeFileSync(zeroByteJson, "", "utf8");
    const zeroRes = await readJsonFileAsync(zeroByteJson);
    expect(zeroRes.ok).toBe(false);
    if (!zeroRes.ok) {
      expect(zeroRes.reason.startsWith("unparseable:")).toBe(true);
    }

    const truncatedJson = join(dir, "truncated.json");
    writeFileSync(truncatedJson, '{"broken": [1, 2', "utf8");
    const truncRes = await readJsonFileAsync(truncatedJson);
    expect(truncRes.ok).toBe(false);
    if (!truncRes.ok) {
      expect(truncRes.reason.startsWith("unparseable:")).toBe(true);
    }

    const dirAsJson = join(dir, "subdir-not-file");
    mkdirSync(dirAsJson);
    const eisdirRes = await readJsonFileAsync(dirAsJson);
    expect(eisdirRes.ok).toBe(false);
    if (!eisdirRes.ok) {
      expect(eisdirRes.reason.startsWith("unparseable:")).toBe(true);
    }
  });

  it("persistence_tempBackupRegexAndCleanupStaleTmpSafety", () => {
    const backupCases: Array<[string, boolean]> = [
      ["playthrough.json.bak", true],
      ["playthrough.json.bak.20260808-101530", true],
      ["playthrough.json.bak.20260101T000000Z", true],
      [".bak", true],
      ["playthrough.json.backup", false],
      ["foo.bak.dir/bar", false],
      ["a.json", false],
      ["a.bak.", false],
      ["foo.bak\\bar", false],
    ];
    for (const [name, expected] of backupCases) {
      expect(isBackupEntryName(name)).toBe(expected);
    }

    const tempCases: Array<[string, boolean]> = [
      ["file.json.tmp", true],
      ["file.json.tmp.1234.abc-def-09", true],
      [".tmp", true],
      ["file.json.TMP.999.ABCD-01", true],
      ["file.json.tmp.notpid.abc", false],
      ["file.json.tmp2", false],
      ["file.json.bak", false],
      ["file.json.tmp.1234", false],
      ["file.json.tmp.1234.", false],
    ];
    for (const [name, expected] of tempCases) {
      expect(isTempEntryName(name)).toBe(expected);
    }

    // 60-entry temp dir: 30 removable temp files + 30 preserved entries
    const dir = tempDir();
    const removedNames: string[] = [];
    const preservedNames: string[] = [];

    for (let i = 0; i < 15; i += 1) {
      const legacy = `legacy-${String(i).padStart(2, "0")}.json.tmp`;
      writeFileSync(join(dir, legacy), "stale", "utf8");
      removedNames.push(legacy);

      const scoped = `scoped-${String(i).padStart(2, "0")}.json.tmp.12345.a1b2c3d4-${i}`;
      writeFileSync(join(dir, scoped), "stale", "utf8");
      removedNames.push(scoped);
    }

    for (let i = 0; i < 14; i += 1) {
      const jsonName = `keep-${String(i).padStart(2, "0")}.json`;
      writeFileSync(join(dir, jsonName), `{"i":${i}}`, "utf8");
      preservedNames.push(jsonName);
    }

    for (let i = 0; i < 10; i += 1) {
      const bakName =
        i < 5 ? `backup-${i}.json.bak` : `backup-${i}.json.bak.20260808-101530`;
      writeFileSync(join(dir, bakName), "bak", "utf8");
      preservedNames.push(bakName);
    }

    for (let i = 0; i < 5; i += 1) {
      const notPidName = `notpid-${i}.json.tmp.notpid.abc`;
      writeFileSync(join(dir, notPidName), "keep", "utf8");
      preservedNames.push(notPidName);
    }

    const tmpSubdir = "dir.tmp";
    mkdirSync(join(dir, tmpSubdir));
    writeFileSync(join(dir, tmpSubdir, "inner.txt"), "inside", "utf8");
    preservedNames.push(tmpSubdir);

    expect(readdirSync(dir)).toHaveLength(60);

    cleanupStaleTmp(dir);

    const remaining = readdirSync(dir);
    expect(remaining).toHaveLength(30);
    for (const name of removedNames) {
      expect(existsSync(join(dir, name))).toBe(false);
    }
    for (const name of preservedNames) {
      expect(existsSync(join(dir, name))).toBe(true);
    }
    expect(statSync(join(dir, tmpSubdir)).isDirectory()).toBe(true);
    expect(readFileSync(join(dir, tmpSubdir, "inner.txt"), "utf8")).toBe(
      "inside",
    );
  });

  it("persistence_concurrentSiblingWritesAndForcedFailureCleanup", async () => {
    type ExpectedWrite =
      | {
          path: string;
          kind: "json";
          eol: "\r\n" | "\n";
          expectedData: unknown;
          expectedText: string;
        }
      | {
          path: string;
          kind: "text";
          eol: "\r\n" | "\n";
          expectedText: string;
        }
      | {
          path: string;
          kind: "file";
          expectedBuf: Buffer;
        };

    const dir = tempDir();
    const writes: Promise<void>[] = [];
    const expectedFiles: ExpectedWrite[] = [];

    // 48 concurrent writes: 16 JSON + 16 text + 16 binary (24 CRLF + 24 LF)
    for (let i = 0; i < 48; i += 1) {
      const isCrlf = i % 2 === 0;
      const eol: "\r\n" | "\n" = isCrlf ? "\r\n" : "\n";
      const seedEol = isCrlf ? "\r\n" : "\n";

      if (i < 16) {
        const filePath = join(dir, `item-${String(i).padStart(2, "0")}.json`);
        if (isCrlf || i % 4 === 1) {
          writeFileSync(
            filePath,
            `{${seedEol}  "seed": ${i}${seedEol}}`,
            "utf8",
          );
        }
        const data = { index: i, nested: { mode: isCrlf ? "crlf" : "lf" } };
        expectedFiles.push({
          path: filePath,
          kind: "json",
          eol,
          expectedData: data,
          expectedText: JSON.stringify(data, null, 2).replace(/\r?\n/g, eol),
        });
        writes.push(atomicWriteJsonAsync(filePath, data));
      } else if (i < 32) {
        const filePath = join(dir, `note-${String(i).padStart(2, "0")}.txt`);
        if (isCrlf || i % 4 === 1) {
          writeFileSync(filePath, `head${seedEol}tail${seedEol}`, "utf8");
        }
        const inputText = `alpha-${i}\nbeta-${i}\n`;
        expectedFiles.push({
          path: filePath,
          kind: "text",
          eol,
          expectedText: isCrlf ? `alpha-${i}\r\nbeta-${i}\r\n` : inputText,
        });
        writes.push(atomicWriteTextAsync(filePath, inputText));
      } else {
        const filePath = join(dir, `blob-${String(i).padStart(2, "0")}.bin`);
        if (isCrlf || i % 4 === 1) {
          writeFileSync(filePath, Buffer.from(`seed-${i}${seedEol}`, "utf8"));
        }
        const buf = Buffer.from(`bin-${i}${eol}row2${eol}`, "utf8");
        expectedFiles.push({
          path: filePath,
          kind: "file",
          expectedBuf: buf,
        });
        writes.push(atomicWriteFileAsync(filePath, buf));
      }

      if (i % 6 === 0) {
        ensureStoreDir(dir);
      }
    }

    // Interleave remaining ensureStoreDir calls while async writes are in flight
    const dirChecks: Promise<void>[] = [];
    for (let k = 0; k < 8; k += 1) {
      dirChecks.push(
        Promise.resolve().then(() => {
          ensureStoreDir(dir);
        }),
      );
    }

    await Promise.all([...writes, ...dirChecks]);

    for (const item of expectedFiles) {
      if (item.kind === "file") {
        const actualBuf = readFileSync(item.path);
        expect(actualBuf.equals(item.expectedBuf)).toBe(true);
      } else {
        const raw = readFileSync(item.path, "utf8");
        expect(raw).toBe(item.expectedText);
        if (item.eol === "\r\n") {
          expect(raw).toContain("\r\n");
          expect(raw.replace(/\r\n/g, "")).not.toContain("\n");
        } else {
          expect(raw).toContain("\n");
          expect(raw).not.toContain("\r");
        }
        if (item.kind === "json") {
          expect(JSON.parse(raw)).toEqual(item.expectedData);
        }
      }
    }

    const dirEntries = readdirSync(dir);
    expect(dirEntries).toHaveLength(48);
    expect(dirEntries.filter((name) => isTempEntryName(name))).toEqual([]);

    // 4 forced-failure writes where target path is an existing subdirectory
    const failDir = tempDir();
    const sub0 = join(failDir, "target-dir-0");
    const sub1 = join(failDir, "target-dir-1");
    const sub2 = join(failDir, "target-dir-2");
    const sub3 = join(failDir, "target-dir-3");
    mkdirSync(sub0);
    mkdirSync(sub1);
    mkdirSync(sub2);
    mkdirSync(sub3);
    writeFileSync(join(sub3, "keep.txt"), "intact", "utf8");

    const failureResults = await Promise.allSettled([
      atomicWriteJsonAsync(sub0, { fail: true }),
      atomicWriteTextAsync(sub1, "fail\ntext"),
      atomicWriteFileAsync(sub2, Buffer.from("fail-bytes", "utf8")),
      atomicWriteJsonAsync(sub3, [1, 2, 3]),
    ]);

    for (const res of failureResults) {
      expect(res.status).toBe("rejected");
    }

    const failEntries = readdirSync(failDir);
    expect(failEntries.filter((name) => isTempEntryName(name))).toEqual([]);
    expect(failEntries.sort()).toEqual([
      "target-dir-0",
      "target-dir-1",
      "target-dir-2",
      "target-dir-3",
    ]);
    for (const sub of [sub0, sub1, sub2, sub3]) {
      expect(statSync(sub).isDirectory()).toBe(true);
    }
    expect(readFileSync(join(sub3, "keep.txt"), "utf8")).toBe("intact");
  });
});
