import { describe, expect, it } from "vitest";
import {
  type ActivatedEntry,
  type CollectedLorebookEntry,
  compileLorebookRegexKey,
  collectLorebookEntries,
  DEFAULT_MAX_LOREBOOK_RECURSION_DEPTH,
  type LorebookInput,
  MAX_LOREBOOK_RECURSION_DEPTH,
  makeLorebookTimingKey,
  pruneLorebookTimingStates,
  scanLorebooks,
  toActivatedLorebookEntryInfo,
  updateLorebookTimingRecord,
  updateTimingStates,
  validateLorebookRegexKey,
} from "../src/engine/lorebookScanner";
import type {
  EntryTimingState,
  LorebookEntry,
  LorebookFile,
} from "../src/schemas";

function makeEntry(
  overrides: Partial<LorebookEntry> & { uid: number },
): LorebookEntry {
  return {
    key: [],
    keysecondary: [],
    content: "",
    comment: "",
    constant: false,
    selective: false,
    selectiveLogic: 0,
    scanDepth: null,
    caseSensitive: false,
    matchWholeWords: false,
    useRegex: false,
    useProbability: false,
    probability: 100,
    sticky: 0,
    cooldown: 0,
    delay: 0,
    order: 100,
    position: 0,
    depth: 4,
    disable: false,
    group: "",
    groupWeight: 100,
    preventRecursion: false,
    excludeRecursion: false,
    delayUntilRecursion: false,
    ...overrides,
  };
}

function makeBook(
  name: string,
  entries: LorebookEntry[] | Record<string, LorebookEntry>,
  extra: Partial<LorebookFile> & Record<string, unknown> = {},
): LorebookFile {
  const entryRecord: Record<string, LorebookEntry> = Array.isArray(entries)
    ? Object.fromEntries(entries.map((entry) => [String(entry.uid), entry]))
    : entries;

  return {
    name,
    scanDepth: 2,
    caseSensitive: false,
    matchWholeWords: false,
    entries: entryRecord,
    ...extra,
  } as LorebookFile & Record<string, unknown>;
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffleWithRng<T>(items: readonly T[], rng: () => number): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

describe("lorebookScanner Phase 8a suite", () => {
  it("scanLorebooks_BoundedRecursionGroupsAndCompositeTiming_RespectsFlagsPriorityAndBookIsolation", () => {
    // Arrange
    expect(makeLorebookTimingKey("book-a", 1)).toBe("book-a:1");
    expect(makeLorebookTimingKey(undefined, 1)).toBe("1");

    const bookA = makeBook(
      "Book A",
      [
        makeEntry({
          uid: 1,
          key: ["ember"],
          content: "leads to obsidian-key",
          sticky: 2,
          group: "faction",
          groupWeight: 10,
          order: 10,
        }),
        makeEntry({
          uid: 2,
          key: ["ember", "obsidian-key"],
          content: "triggers depth2-key",
          delayUntilRecursion: true,
          sticky: 2,
          order: 20,
        }),
        makeEntry({
          uid: 3,
          key: ["obsidian-key"],
          content: "blocked by excludeRecursion",
          excludeRecursion: true,
          order: 30,
        }),
        makeEntry({
          uid: 4,
          key: ["depth2-key"],
          content: "stops before depth3-key",
          preventRecursion: true,
          order: 40,
        }),
        makeEntry({
          uid: 5,
          key: ["depth3-key"],
          content: "unreachable after preventRecursion",
          order: 50,
        }),
        makeEntry({
          uid: 6,
          key: ["ember"],
          content: "constant contender",
          constant: true,
          group: "faction",
          groupWeight: 999,
          order: 60,
        }),
      ],
      { recursiveScanning: true, maxRecursionSteps: 2 },
    );

    const bookB = makeBook(
      "Book B",
      [
        makeEntry({
          uid: 1,
          key: ["unrelated-key"],
          content: "isolated uid 1",
          sticky: 3,
          order: 15,
        }),
        makeEntry({
          uid: 7,
          key: ["obsidian-key"],
          content: "cross-book group contender",
          group: "faction",
          groupWeight: 500,
          order: 25,
        }),
      ],
      { recursiveScanning: true },
    );

    const timingStates: Record<string, EntryTimingState> = {
      "book-a:1": {
        lastActivatedAt: 0,
        stickyCount: 1,
        cooldownRemaining: 0,
        delayRemaining: 0,
      },
    };
    const messages = [{ role: "user", content: "ember" }];
    const collectedEntries = collectLorebookEntries([
      { id: "book-a", lorebook: bookA },
      { id: "book-b", lorebook: bookB },
    ]);

    // Act
    const activated = scanLorebooks({
      collectedEntries,
      messages,
      timingStates,
      rng: () => 0.1,
    });
    const nextRecord = updateLorebookTimingRecord(
      collectedEntries,
      activated,
      timingStates,
      1,
    );
    const pruned = pruneLorebookTimingStates(
      {
        ...nextRecord,
        "book-b:1": {
          lastActivatedAt: 0,
          stickyCount: 2,
          cooldownRemaining: 0,
          delayRemaining: 0,
        },
      },
      ["book-a"],
      (id) => (id === "book-a" ? bookA : null),
    );

    // Assert
    expect(
      activated.map((a) => [a.timingKey, a.activationSource, a.recursionDepth]),
    ).toEqual([
      ["book-a:1", "sticky", 0],
      ["book-a:2", "recursion", 1],
      ["book-a:4", "recursion", 2],
    ]);

    const bookA2 = activated.find((a) => a.timingKey === "book-a:2");
    expect(bookA2?.matchedKeys).toEqual(["obsidian-key"]);
    expect(bookA2?.recursionDepth).toBe(1);

    const activeKeys = new Set(activated.map((a) => a.timingKey));
    for (const absentKey of [
      "book-a:3",
      "book-a:5",
      "book-a:6",
      "book-b:1",
      "book-b:7",
    ]) {
      expect(activeKeys.has(absentKey)).toBe(false);
    }

    expect(nextRecord["book-a:2"]).toEqual({
      lastActivatedAt: 1,
      stickyCount: 2,
      cooldownRemaining: 0,
      delayRemaining: 0,
    });
    expect(nextRecord["book-a:1"]).toBeUndefined();
    expect("book-a:1" in nextRecord).toBe(false);

    expect(pruned["book-a:2"]).toEqual({
      lastActivatedAt: 1,
      stickyCount: 2,
      cooldownRemaining: 0,
      delayRemaining: 0,
    });
    expect(pruned["book-b:1"]).toBeUndefined();
  });

  it("scanLorebooks_BoundaryClampingRngRegexPruningAndSanitization_DeterministicMatrix", () => {
    // 1. Recursion depth clamping & cyclic topology
    expect(DEFAULT_MAX_LOREBOOK_RECURSION_DEPTH).toBe(3);
    expect(MAX_LOREBOOK_RECURSION_DEPTH).toBe(10);

    const cyclicEntries: LorebookEntry[] = Array.from({ length: 13 }, (_, k) =>
      makeEntry({
        uid: k,
        key: [`hop_${k}`],
        content: k < 12 ? `hop_${k} hop_${k + 1}` : "hop_12 hop_0",
        matchWholeWords: true,
        order: 10 + k,
      }),
    );
    const cyclicBook = makeBook("Cyclic Book", cyclicEntries, {
      recursiveScanning: true,
    });
    const cyclicCollected = collectLorebookEntries([
      { id: "cyclic", lorebook: cyclicBook },
    ]);

    const depthSweep: Array<number | undefined> = [
      0,
      -5,
      2,
      3,
      undefined,
      Number.NaN,
      4,
      9,
      10,
      11,
      99,
    ];
    const observedCounts = depthSweep.map((maxRecursionDepth) => {
      const res = scanLorebooks({
        collectedEntries: cyclicCollected,
        messages: [{ role: "user", content: "hop_0" }],
        maxRecursionDepth,
      });
      const uniqueKeys = new Set(res.map((r) => r.timingKey));
      expect(uniqueKeys.size).toBe(res.length);
      if (
        maxRecursionDepth !== undefined &&
        Number.isFinite(maxRecursionDepth) &&
        maxRecursionDepth >= 10
      ) {
        expect(Math.max(...res.map((r) => r.recursionDepth ?? 0))).toBe(10);
      }
      return res.length;
    });
    expect(observedCounts).toEqual([1, 1, 3, 4, 4, 4, 5, 10, 11, 11, 11]);

    // Book-level recursiveScanning: false & recursiveScan: false clamp hops to 0
    for (const flag of [
      { recursiveScanning: false },
      { recursiveScan: false },
    ] as const) {
      const noRecBook = makeBook(
        "No Recursion",
        [
          makeEntry({ uid: 1, key: ["alpha"], content: "beta", order: 1 }),
          makeEntry({ uid: 2, key: ["beta"], content: "gamma", order: 2 }),
        ],
        flag,
      );
      const res = scanLorebooks({
        books: [{ id: "no-rec", lorebook: noRecBook }],
        messages: [{ role: "user", content: "alpha" }],
        maxRecursionDepth: 5,
      });
      expect(res.map((r) => [r.timingKey, r.recursionDepth])).toEqual([
        ["no-rec:1", 0],
      ]);
    }

    // Cross-book cutoff: Book A (maxRecursionSteps: 2) stops before hop 3 while Book B (5) continues
    const cutoffBookA = makeBook(
      "Cutoff A",
      [
        makeEntry({
          uid: 0,
          key: ["a_0"],
          content: "a_1",
          matchWholeWords: true,
          order: 1,
        }),
        makeEntry({
          uid: 1,
          key: ["a_1"],
          content: "a_2",
          matchWholeWords: true,
          order: 2,
        }),
        makeEntry({
          uid: 2,
          key: ["a_2"],
          content: "a_3",
          matchWholeWords: true,
          order: 3,
        }),
        makeEntry({
          uid: 3,
          key: ["a_3"],
          content: "a_4",
          matchWholeWords: true,
          order: 4,
        }),
      ],
      { recursiveScanning: true, maxRecursionSteps: 2 },
    );
    const cutoffBookB = makeBook(
      "Cutoff B",
      [
        makeEntry({
          uid: 0,
          key: ["b_0"],
          content: "b_1",
          matchWholeWords: true,
          order: 10,
        }),
        makeEntry({
          uid: 1,
          key: ["b_1"],
          content: "b_2",
          matchWholeWords: true,
          order: 11,
        }),
        makeEntry({
          uid: 2,
          key: ["b_2"],
          content: "b_3 a_3",
          matchWholeWords: true,
          order: 12,
        }),
        makeEntry({
          uid: 3,
          key: ["b_3"],
          content: "b_4",
          matchWholeWords: true,
          order: 13,
        }),
        makeEntry({
          uid: 4,
          key: ["b_4"],
          content: "b_5",
          matchWholeWords: true,
          order: 14,
        }),
        makeEntry({
          uid: 5,
          key: ["b_5"],
          content: "b_6",
          matchWholeWords: true,
          order: 15,
        }),
      ],
      { recursiveScanning: true, maxRecursionSteps: 5 },
    );
    const cutoffRes = scanLorebooks({
      books: [
        { id: "cut-a", lorebook: cutoffBookA },
        { id: "cut-b", lorebook: cutoffBookB },
      ],
      messages: [{ role: "user", content: "a_0 b_0" }],
      maxRecursionDepth: 10,
    });
    expect(cutoffRes.map((r) => [r.timingKey, r.recursionDepth])).toEqual([
      ["cut-a:0", 0],
      ["cut-a:1", 1],
      ["cut-a:2", 2],
      ["cut-b:0", 0],
      ["cut-b:1", 1],
      ["cut-b:2", 2],
      ["cut-b:3", 3],
      ["cut-b:4", 4],
      ["cut-b:5", 5],
    ]);

    // 2. RNG & probability boundaries
    const probMessages = [{ role: "user", content: "prob-trigger" }];
    const prob50 = [
      makeEntry({
        uid: 1,
        key: ["prob-trigger"],
        useProbability: true,
        probability: 50,
      }),
    ];
    expect(
      scanLorebooks({
        entries: prob50,
        messages: probMessages,
        rng: () => -0.5,
      }).length,
    ).toBe(1);
    expect(
      scanLorebooks({
        entries: prob50,
        messages: probMessages,
        rng: () => Number.NaN,
      }).length,
    ).toBe(1);
    expect(
      scanLorebooks({
        entries: prob50,
        messages: probMessages,
        rng: () => 0.499999,
      }).length,
    ).toBe(1);
    expect(
      scanLorebooks({
        entries: prob50,
        messages: probMessages,
        rng: () => 0.5,
      }).length,
    ).toBe(0);

    const prob100 = [
      makeEntry({
        uid: 1,
        key: ["prob-trigger"],
        useProbability: true,
        probability: 100,
      }),
    ];
    const prob99 = [
      makeEntry({
        uid: 2,
        key: ["prob-trigger"],
        useProbability: true,
        probability: 99,
      }),
    ];
    for (const highRng of [() => 1, () => 1.5]) {
      expect(
        scanLorebooks({ entries: prob100, messages: probMessages, rng: highRng })
          .length,
      ).toBe(1);
      expect(
        scanLorebooks({ entries: prob99, messages: probMessages, rng: highRng })
          .length,
      ).toBe(0);
    }

    const prob0 = [
      makeEntry({
        uid: 3,
        key: ["prob-trigger"],
        useProbability: true,
        probability: 0,
      }),
    ];
    expect(
      scanLorebooks({
        entries: prob0,
        messages: probMessages,
        rng: () => 0,
      }).length,
    ).toBe(0);

    // 3. Inclusion group degeneracies
    const twoZeroWeights = scanLorebooks({
      entries: [
        makeEntry({
          uid: 1,
          key: ["grp"],
          group: "zero-w",
          groupWeight: 0,
          order: 10,
        }),
        makeEntry({
          uid: 2,
          key: ["grp"],
          group: "zero-w",
          groupWeight: -10,
          order: 20,
        }),
      ],
      messages: [{ role: "user", content: "grp" }],
      rng: () => 1,
    });
    expect(twoZeroWeights.map((a) => a.entry.uid)).toEqual([2]);

    const threeZeroWeights = scanLorebooks({
      entries: [
        makeEntry({
          uid: 1,
          key: ["grp"],
          group: "zero-w",
          groupWeight: 0,
          order: 10,
        }),
        makeEntry({
          uid: 2,
          key: ["grp"],
          group: "zero-w",
          groupWeight: -10,
          order: 20,
        }),
        makeEntry({
          uid: 3,
          key: ["grp"],
          group: "zero-w",
          groupWeight: Number.NaN,
          order: 30,
        }),
      ],
      messages: [{ role: "user", content: "grp" }],
      rng: () => 1,
    });
    expect(threeZeroWeights.map((a) => a.entry.uid)).toEqual([3]);

    const whitespaceGroup = scanLorebooks({
      entries: [
        makeEntry({ uid: 1, key: ["grp"], group: "   ", order: 10 }),
        makeEntry({ uid: 2, key: ["grp"], group: "   ", order: 20 }),
      ],
      messages: [{ role: "user", content: "grp" }],
    });
    expect(whitespaceGroup.map((a) => a.entry.uid)).toEqual([1, 2]);

    // 4. Regex & scanDepth: 0
    expect(compileLorebookRegexKey("[unclosed", false)).toBeNull();
    expect(compileLorebookRegexKey("   ", false)).toBeNull();
    expect(compileLorebookRegexKey("kni\\w+", false)?.flags).toBe("i");
    expect(compileLorebookRegexKey("kni\\w+", true)?.flags).toBe("");

    const invalidRegexScan = scanLorebooks({
      entries: [
        makeEntry({
          uid: 1,
          key: ["[unclosed", "   ", ""],
          useRegex: true,
        }),
      ],
      messages: [{ role: "user", content: "literal [unclosed text" }],
    });
    expect(invalidRegexScan).toEqual([]);

    const invalidErr = validateLorebookRegexKey("[unclosed");
    expect(typeof invalidErr).toBe("string");
    expect((invalidErr ?? "").length).toBeGreaterThan(0);
    expect(validateLorebookRegexKey("\\b\\d{1,3}\\b")).toBeNull();

    const emptyMsgScan = scanLorebooks({
      entries: [
        makeEntry({ uid: 1, constant: true, order: 1 }),
        makeEntry({ uid: 2, key: ["anything"], order: 2 }),
      ],
      messages: [],
    });
    expect(emptyMsgScan.map((a) => [a.entry.uid, a.activationSource])).toEqual([
      [1, "constant"],
    ]);

    const fiveMessages = [
      { role: "user", content: "ancient-relic at index 0" },
      { role: "assistant", content: "turn 1" },
      { role: "user", content: "turn 2" },
      { role: "assistant", content: "turn 3" },
      { role: "user", content: "turn 4" },
    ];
    const scanDepthZeroRes = scanLorebooks({
      entries: [
        makeEntry({
          uid: 1,
          key: ["ancient-relic"],
          scanDepth: 0,
          order: 1,
        }),
        makeEntry({
          uid: 2,
          key: ["ancient-relic"],
          scanDepth: 2,
          order: 2,
        }),
      ],
      messages: fiveMessages,
    });
    expect(scanDepthZeroRes.map((a) => a.entry.uid)).toEqual([1]);

    // 5. pruneLorebookTimingStates & toActivatedLorebookEntryInfo
    const stateSample: EntryTimingState = {
      lastActivatedAt: 1,
      stickyCount: 1,
      cooldownRemaining: 0,
      delayRemaining: 0,
    };
    const nsBookA = makeBook("Namespaced A", [makeEntry({ uid: 1 })]);
    const rawPruneInput: Record<string, EntryTimingState> = {
      "ns:book_a:1": stateSample,
      "book_a:999": stateSample,
      ":42": stateSample,
      "1": stateSample,
      "book_b:1": stateSample,
    };
    const prunedMulti = pruneLorebookTimingStates(
      rawPruneInput,
      ["ns:book_a"],
      (id) => (id === "ns:book_a" ? nsBookA : null),
    );
    expect(Object.keys(prunedMulti).sort()).toEqual(["1", "ns:book_a:1"]);
    expect(pruneLorebookTimingStates(rawPruneInput, [])).toEqual({});

    const sanitizedA = toActivatedLorebookEntryInfo({
      entry: makeEntry({
        uid: 10,
        position: 99,
        depth: 7,
        comment: null as unknown as string,
        group: "   ",
      }),
      matchedKeys: ["k1"],
      activationSource: "keyword",
      recursionDepth: Number.NaN,
      lorebookId: "lb-a",
      lorebookName: "Book A",
    });
    expect(sanitizedA).toEqual({
      lorebookId: "lb-a",
      lorebookName: "Book A",
      uid: 10,
      comment: "",
      source: "keyword",
      matchedKeys: ["k1"],
      position: 0,
      recursionDepth: 0,
    });
    expect("depth" in sanitizedA).toBe(false);
    expect("group" in sanitizedA).toBe(false);

    const sanitizedB = toActivatedLorebookEntryInfo({
      entry: makeEntry({
        uid: 11,
        position: 4,
        depth: Number.NaN,
        comment: "In-chat depth fallback",
        group: "  trimmed-group  ",
      }),
      matchedKeys: ["[constant]"],
      activationSource: "constant",
      recursionDepth: 2,
    });
    expect(sanitizedB).toEqual({
      lorebookId: "",
      lorebookName: "",
      uid: 11,
      comment: "In-chat depth fallback",
      source: "constant",
      matchedKeys: ["[constant]"],
      position: 4,
      depth: 4,
      recursionDepth: 2,
      group: "trimmed-group",
    });
  });

  it("scanLorebooks_SeededInclusionGroupsAndRegex_OrderIndependentDeterminism", () => {
    // Arrange: 3 books x 30 entries = 90 entries
    const book1Entries: LorebookEntry[] = [
      makeEntry({
        uid: 1,
        key: ["faction-call"],
        group: "faction",
        groupWeight: 10,
        order: 10,
      }),
      makeEntry({
        uid: 2,
        key: ["tier-never"],
        sticky: 2,
        group: "priority_tier",
        groupWeight: 1,
        order: 11,
      }),
      makeEntry({
        uid: 3,
        key: ["cross-p0"],
        useProbability: true,
        probability: 50,
        group: "cross_hop",
        groupWeight: 50,
        order: 12,
      }),
      makeEntry({
        uid: 4,
        key: ["emit-hop1"],
        content: "cross-hop1-key",
        order: 13,
      }),
      makeEntry({
        uid: 5,
        key: ["kni\\w{2,4}"],
        useRegex: true,
        order: 14,
      }),
      makeEntry({
        uid: 6,
        key: ["prob-call"],
        useProbability: true,
        probability: 25,
        order: 15,
      }),
      makeEntry({
        uid: 7,
        key: ["prob-call"],
        useProbability: true,
        probability: 75,
        order: 16,
      }),
      ...Array.from({ length: 23 }, (_, idx) =>
        makeEntry({
          uid: 8 + idx,
          key: [`unused-b1-${8 + idx}`],
          order: 200 + idx,
        }),
      ),
    ];

    const book2Entries: LorebookEntry[] = [
      makeEntry({
        uid: 1,
        key: ["faction-call"],
        group: "faction",
        groupWeight: 30,
        order: 20,
      }),
      makeEntry({
        uid: 2,
        constant: true,
        group: "priority_tier",
        groupWeight: 500,
        order: 21,
      }),
      makeEntry({
        uid: 3,
        key: ["cross-hop1-key"],
        group: "cross_hop",
        groupWeight: 50,
        order: 22,
      }),
      ...Array.from({ length: 27 }, (_, idx) =>
        makeEntry({
          uid: 4 + idx,
          key: [`unused-b2-${4 + idx}`],
          order: 300 + idx,
        }),
      ),
    ];

    const book3Entries: LorebookEntry[] = [
      makeEntry({
        uid: 1,
        key: ["faction-call"],
        group: "faction",
        groupWeight: 60,
        order: 30,
      }),
      makeEntry({
        uid: 2,
        key: ["tier-call"],
        group: "priority_tier",
        groupWeight: 999,
        order: 31,
      }),
      ...Array.from({ length: 28 }, (_, idx) =>
        makeEntry({
          uid: 3 + idx,
          key: [`unused-b3-${3 + idx}`],
          order: 400 + idx,
        }),
      ),
    ];

    const toNonNumericRecord = (list: readonly LorebookEntry[]) =>
      Object.fromEntries(list.map((entry) => [`e_${entry.uid}`, entry]));

    const canonicalBooks: LorebookInput[] = [
      {
        id: "det-book-1",
        lorebook: makeBook("Det Book 1", toNonNumericRecord(book1Entries)),
      },
      {
        id: "det-book-2",
        lorebook: makeBook("Det Book 2", toNonNumericRecord(book2Entries)),
      },
      {
        id: "det-book-3",
        lorebook: makeBook("Det Book 3", toNonNumericRecord(book3Entries)),
      },
    ];

    const shuffleRng = mulberry32(9999);
    const shuffledBooks: LorebookInput[] = shuffleWithRng(
      [
        {
          id: "det-book-1",
          lorebook: makeBook(
            "Det Book 1",
            toNonNumericRecord(shuffleWithRng(book1Entries, shuffleRng)),
          ),
        },
        {
          id: "det-book-2",
          lorebook: makeBook(
            "Det Book 2",
            toNonNumericRecord(shuffleWithRng(book2Entries, shuffleRng)),
          ),
        },
        {
          id: "det-book-3",
          lorebook: makeBook(
            "Det Book 3",
            toNonNumericRecord(shuffleWithRng(book3Entries, shuffleRng)),
          ),
        },
      ],
      shuffleRng,
    );

    const collectedA = collectLorebookEntries(canonicalBooks);
    const collectedB = collectLorebookEntries(shuffledBooks);
    expect(collectedA.length).toBe(90);
    expect(collectedB.length).toBe(90);

    const messages = [
      {
        role: "user",
        content:
          "faction-call tier-call cross-p0 emit-hop1 knights prob-call",
      },
    ];
    const timingStates: Record<string, EntryTimingState> = {
      "det-book-1:2": {
        lastActivatedAt: 0,
        stickyCount: 2,
        cooldownRemaining: 0,
        delayRemaining: 0,
      },
    };

    const project = (entries: ActivatedEntry[]) =>
      entries.map((a) => ({
        timingKey: a.timingKey,
        activationSource: a.activationSource,
        recursionDepth: a.recursionDepth,
        matchedKeys: a.matchedKeys,
      }));

    // Act
    const rngA = mulberry32(1337);
    const rngB = mulberry32(1337);
    const runA: ReturnType<typeof project>[] = [];
    const runB: ReturnType<typeof project>[] = [];

    const factionCounts = {
      "det-book-1:1": 0,
      "det-book-2:1": 0,
      "det-book-3:1": 0,
    };
    let priorityStickyWins = 0;
    let regexMatches = 0;

    for (let i = 0; i < 300; i += 1) {
      const resA = scanLorebooks({
        collectedEntries: collectedA,
        messages,
        timingStates,
        rng: rngA,
      });
      const resB = scanLorebooks({
        collectedEntries: collectedB,
        messages,
        timingStates,
        rng: rngB,
      });

      const projA = project(resA);
      const projB = project(resB);
      runA.push(projA);
      runB.push(projB);

      // Mutual exclusion: <= 1 winner per group
      const groupCounts = new Map<string, number>();
      for (const item of resA) {
        const g = item.entry.group.trim();
        if (g) groupCounts.set(g, (groupCounts.get(g) ?? 0) + 1);
      }
      for (const count of groupCounts.values()) {
        expect(count).toBeLessThanOrEqual(1);
      }

      const factionWinner = resA.find(
        (a) => a.entry.group === "faction",
      )?.timingKey;
      if (
        factionWinner === "det-book-1:1" ||
        factionWinner === "det-book-2:1" ||
        factionWinner === "det-book-3:1"
      ) {
        factionCounts[factionWinner] += 1;
      }

      const tierWinner = resA.find((a) => a.entry.group === "priority_tier");
      if (
        tierWinner?.timingKey === "det-book-1:2" &&
        tierWinner.activationSource === "sticky"
      ) {
        priorityStickyWins += 1;
      }

      if (resA.some((a) => a.timingKey === "det-book-1:5")) {
        regexMatches += 1;
      }
    }

    // Assert
    expect(runB).toEqual(runA);
    expect(priorityStickyWins).toBe(300);
    expect(regexMatches).toBe(300);
    expect(
      factionCounts["det-book-1:1"] +
        factionCounts["det-book-2:1"] +
        factionCounts["det-book-3:1"],
    ).toBe(300);
    expect(Math.abs(factionCounts["det-book-1:1"] - 30)).toBeLessThanOrEqual(35);
    expect(Math.abs(factionCounts["det-book-2:1"] - 90)).toBeLessThanOrEqual(35);
    expect(Math.abs(factionCounts["det-book-3:1"] - 180)).toBeLessThanOrEqual(
      35,
    );
  });

  it("scanLorebooks_MultiTurnCompositeTimingSoak_IsolatesBooksCyclesAndMigratesLegacyBareKeys", () => {
    // Arrange
    const bookA = makeBook("Book A", [
      makeEntry({ uid: 1, key: ["ping"], sticky: 3, cooldown: 0, order: 10 }),
      makeEntry({ uid: 2, key: ["ping"], sticky: 0, cooldown: 2, order: 20 }),
    ]);
    const bookB = makeBook("Book B", [
      makeEntry({ uid: 1, key: ["ping"], sticky: 1, cooldown: 0, order: 15 }),
      makeEntry({ uid: 10, key: ["never"], sticky: 2, cooldown: 0, order: 25 }),
    ]);
    const bookC = makeBook("Book C", [
      makeEntry({ uid: 1, key: ["other"], sticky: 0, cooldown: 0, order: 30 }),
    ]);

    const collectedAll = collectLorebookEntries([
      { id: "book_a", lorebook: bookA },
      { id: "book_b", lorebook: bookB },
      { id: "book_c", lorebook: bookC },
    ]);
    const collectedAC: CollectedLorebookEntry[] = collectLorebookEntries([
      { id: "book_a", lorebook: bookA },
      { id: "book_c", lorebook: bookC },
    ]);

    let timing: Record<string, EntryTimingState> = {
      "10": {
        lastActivatedAt: 0,
        stickyCount: 2,
        cooldownRemaining: 0,
        delayRemaining: 0,
      },
    };
    const messages = [{ role: "user", content: "ping" }];

    const counts: Record<string, { keyword: number; sticky: number }> = {
      "book_a:1": { keyword: 0, sticky: 0 },
      "book_a:2": { keyword: 0, sticky: 0 },
      "book_b:1": { keyword: 0, sticky: 0 },
      "book_b:10": { keyword: 0, sticky: 0 },
      "book_c:1": { keyword: 0, sticky: 0 },
    };

    // Also verify legacy Map<number, EntryTimingState> updater parity on Turn 1 -> Turn 2
    const flatAEntries = Object.values(bookA.entries);
    const flatTurn1 = scanLorebooks({ entries: flatAEntries, messages });
    let flatMap = updateTimingStates(flatAEntries, flatTurn1, new Map(), 1);
    expect(flatMap.get(1)?.stickyCount).toBe(3);
    expect(flatMap.get(2)?.cooldownRemaining).toBe(2);
    const flatTurn2 = scanLorebooks({
      entries: flatAEntries,
      messages,
      timingStates: flatMap,
    });
    flatMap = updateTimingStates(flatAEntries, flatTurn2, flatMap, 2);
    expect(flatMap.get(1)?.stickyCount).toBe(2);
    expect(flatMap.get(2)?.cooldownRemaining).toBe(1);

    // Act: Turns 1..150 with all 3 books
    for (let t = 1; t <= 150; t += 1) {
      const activated = scanLorebooks({
        collectedEntries: collectedAll,
        messages,
        timingStates: timing,
      });
      for (const a of activated) {
        const key = a.timingKey ?? "";
        if (a.activationSource === "keyword") counts[key].keyword += 1;
        if (a.activationSource === "sticky") counts[key].sticky += 1;
      }

      timing = updateLorebookTimingRecord(collectedAll, activated, timing, t);

      if (t === 1) {
        const legacyHit = activated.find((a) => a.timingKey === "book_b:10");
        expect(legacyHit?.activationSource).toBe("sticky");
        expect(timing["book_b:10"]).toEqual({
          lastActivatedAt: 0,
          stickyCount: 1,
          cooldownRemaining: 0,
          delayRemaining: 0,
        });
        expect("10" in timing).toBe(false);
      }
    }

    // Detach book_b at Turn 150
    timing = pruneLorebookTimingStates(
      timing,
      ["book_a", "book_c"],
      (id) => (id === "book_a" ? bookA : id === "book_c" ? bookC : null),
    );
    expect(Object.keys(timing).some((k) => k.startsWith("book_b:"))).toBe(
      false,
    );

    // Act: Turns 151..300 with only [book_a, book_c]
    for (let t = 151; t <= 300; t += 1) {
      const activated = scanLorebooks({
        collectedEntries: collectedAC,
        messages,
        timingStates: timing,
      });
      for (const a of activated) {
        const key = a.timingKey ?? "";
        if (a.activationSource === "keyword") counts[key].keyword += 1;
        if (a.activationSource === "sticky") counts[key].sticky += 1;
      }
      timing = updateLorebookTimingRecord(collectedAC, activated, timing, t);
    }

    // Assert
    expect(Object.keys(timing).some((k) => k.startsWith("book_b:"))).toBe(
      false,
    );
    expect(counts["book_a:1"]).toEqual({ keyword: 75, sticky: 225 });
    expect(counts["book_a:2"]).toEqual({ keyword: 100, sticky: 0 });
    expect(counts["book_b:1"]).toEqual({ keyword: 75, sticky: 75 });
    expect(counts["book_b:10"]).toEqual({ keyword: 0, sticky: 2 });
    expect(counts["book_c:1"]).toEqual({ keyword: 0, sticky: 0 });
  });

  it("BUG-097: delay > 0 timing state retains delayRemaining: 0 once elapsed so entry activates on subsequent turns (scanLorebooks_DelayGreaterThanZero_ActivatesAfterDelayTurnsElapse)", () => {
    // Arrange
    const bookDelay = makeBook("Delay Book", [
      makeEntry({
        uid: 1,
        key: ["dragon"],
        delay: 2,
        sticky: 0,
        cooldown: 0,
      }),
    ]);
    const collected = collectLorebookEntries([
      { id: "book_delay", lorebook: bookDelay },
    ]);
    const messages = [{ role: "user", content: "dragon" }];
    let timing: Record<string, EntryTimingState> | undefined;

    // Act
    const perTurnActivations: ActivatedEntry[][] = [];
    for (let t = 1; t <= 4; t += 1) {
      const activated = scanLorebooks({
        collectedEntries: collected,
        messages,
        timingStates: timing,
      });
      perTurnActivations.push(activated);
      timing = updateLorebookTimingRecord(collected, activated, timing, t);
    }

    // Assert
    expect(perTurnActivations[0]).toHaveLength(0);
    expect(perTurnActivations[1]).toHaveLength(0);
    expect(perTurnActivations[2]).toHaveLength(1);
    expect(perTurnActivations[2][0].timingKey).toBe("book_delay:1");
    expect(perTurnActivations[2][0].activationSource).toBe("keyword");
    expect(perTurnActivations[3]).toHaveLength(1);
    expect(perTurnActivations[3][0].timingKey).toBe("book_delay:1");
    expect(perTurnActivations[3][0].activationSource).toBe("keyword");
  });

  it("BUG-098: checkTiming allows active sticky entries even when cooldown > 0 is also set (scanLorebooks_StickyWithCooldown_RemainsActiveDuringStickyBeforeCooldownBlocks)", () => {
    // Arrange
    const bookSc = makeBook("Sticky Cooldown Book", [
      makeEntry({
        uid: 1,
        key: ["dragon"],
        sticky: 2,
        cooldown: 2,
      }),
    ]);
    const collected = collectLorebookEntries([
      { id: "book_sc", lorebook: bookSc },
    ]);

    // Act: Turn 1 triggers via keyword
    const turn1 = scanLorebooks({
      collectedEntries: collected,
      messages: [{ role: "user", content: "dragon" }],
    });
    expect(turn1).toHaveLength(1);
    expect(turn1[0].timingKey).toBe("book_sc:1");
    expect(turn1[0].activationSource).toBe("keyword");

    const timing = updateLorebookTimingRecord(collected, turn1, undefined, 1);
    expect(timing["book_sc:1"]).toEqual({
      lastActivatedAt: 1,
      stickyCount: 2,
      cooldownRemaining: 2,
      delayRemaining: 0,
    });

    // Act: Turn 2 without keyword should still activate via sticky
    const turn2 = scanLorebooks({
      collectedEntries: collected,
      messages: [{ role: "user", content: "quiet street" }],
      timingStates: timing,
    });

    // Assert
    expect(turn2).toHaveLength(1);
    expect(turn2[0].timingKey).toBe("book_sc:1");
    expect(turn2[0].activationSource).toBe("sticky");
  });
});
