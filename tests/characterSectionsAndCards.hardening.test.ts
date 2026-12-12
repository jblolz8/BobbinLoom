import { describe, expect, it } from "vitest";
import {
  buildCharacterFamilyTree,
  type CharacterFamilyNode,
  type CharacterSortOption,
  filterLibraryEntries,
  groupByLineage,
  type SortDirection,
} from "../src/engine/characterCards";
import {
  buildFormatExample,
  DEFAULT_CHARACTER_FORMAT,
  ensureAllSections,
  isFormatAligned,
  normalizedContentSectionNames,
} from "../src/engine/characterFormat";
import {
  addSectionItem,
  applySectionChanges,
  CHARACTER_SHEET_EXAMPLE,
  type ContentSection,
  joinContentSections,
  parseSectionItems,
  removeContentSection,
  removeSectionItem,
  renameContentSection,
  replaceSectionItem,
  splitContentSections,
} from "../src/engine/characterSections";
import type { CharacterTemplate } from "../src/schemas";

describe("characterSections & characterCards hardening", () => {
  describe("splitContentSections_crlfLineEndings_preservesInlineAndBlockHeaders", () => {
    type CrlfCase = {
      label: string;
      input: string;
      expectedInline: ContentSection[];
      expectedBodyTrimmed?: string;
      expectedLikes?: string;
    };

    it.each<CrlfCase>([
      {
        label: "inline headers followed by block header",
        input:
          "[Species]: Human\r\n[Gender]: Female\r\n\r\n[Body]\r\n- Height: 5'7\"\r\n",
        expectedInline: [
          { header: "Species", body: "Human", inline: true },
          { header: "Gender", body: "Female", inline: true },
        ],
        expectedBodyTrimmed: "- Height: 5'7\"",
      },
      {
        label: "block header before inline header",
        input: "[Body]\r\n- Tall\r\n\r\n[Species]: Elf\r\n[Likes]\r\n- Tea\r\n",
        expectedInline: [{ header: "Species", body: "Elf", inline: true }],
        expectedLikes: "- Tea",
      },
      {
        label: "empty inline header followed by block header",
        input: "[Species]: \r\n[Body]\r\n- Lean\r\n",
        expectedInline: [{ header: "Species", body: "", inline: true }],
      },
    ])(
      "preserves CRLF inline and block headers without CR leaks ($label)",
      ({ input, expectedInline, expectedBodyTrimmed, expectedLikes }) => {
        const parsed = splitContentSections(input);

        expect(parsed.preamble).toBe("");
        for (const sec of parsed.sections) {
          expect(sec.header).not.toContain("\r");
          expect(sec.body).not.toContain("\r");
        }
        for (const inlineSec of expectedInline) {
          expect(parsed.sections).toContainEqual(inlineSec);
        }

        if (expectedBodyTrimmed !== undefined) {
          const bodySec = parsed.sections.find((s) => s.header === "Body");
          expect(bodySec).toBeDefined();
          expect(bodySec?.inline).toBeUndefined();
          expect(bodySec?.body.trimEnd()).toBe(expectedBodyTrimmed);
        }

        if (expectedLikes !== undefined) {
          const likesSec = parsed.sections.find((s) => s.header === "Likes");
          expect(likesSec).toBeDefined();
          expect(likesSec?.body.trimEnd()).toBe(expectedLikes);
        }
      },
    );

    it("aligns full 10-section CRLF sheet without synthesizing duplicate stubs", () => {
      const crlfSheet = buildFormatExample(DEFAULT_CHARACTER_FORMAT).replace(
        /\n/g,
        "\r\n",
      );

      expect(isFormatAligned(crlfSheet, DEFAULT_CHARACTER_FORMAT)).toBe(true);

      const ensured = ensureAllSections(crlfSheet, DEFAULT_CHARACTER_FORMAT);
      expect(ensured).not.toContain("(not established)");

      const parsed = splitContentSections(ensured);
      expect(parsed.preamble).toBe("");
      expect(
        parsed.sections.filter((s) => s.header.toLowerCase() === "species"),
      ).toHaveLength(1);
      expect(
        parsed.sections.filter((s) => s.header.toLowerCase() === "gender"),
      ).toHaveLength(1);
    });
  });

  it("addAndReplaceSectionItem_normalizeLeadingBulletsAndStubsWithoutDoublingDashes", () => {
    const likesDoc = "[Species]: Elf\n\n[Likes]\n- Reading";

    // Case 1: duplicate with leading "- "
    const dupRes = addSectionItem(likesDoc, "Likes", "- Reading");
    expect(dupRes.applied).toBe(true);
    expect(dupRes.content).toBe(likesDoc);
    expect(dupRes.content).not.toContain("- - Reading");

    // Case 2: new item with leading "- "
    const addBulletRes = addSectionItem(likesDoc, "Likes", "- Stargazing");
    expect(addBulletRes.applied).toBe(true);
    expect(addBulletRes.content).not.toContain("- - ");
    const addedItems = parseSectionItems(addBulletRes.content);
    expect(addedItems).toContain("Reading");
    expect(addedItems).toContain("Stargazing");

    // Case 3: bulleted stub section
    const stubDoc = "[Species]: Elf\n\n[Personality]\n- (not established)";
    const stubRes = addSectionItem(stubDoc, "Personality", "Calm");
    expect(stubRes.applied).toBe(true);
    expect(stubRes.content).toContain("- Calm");
    expect(stubRes.content).not.toContain("(not established)");

    // Case 4: replace with leading "- "
    const repRes = replaceSectionItem(
      likesDoc,
      "Likes",
      "- Reading",
      "- Quiet mornings",
    );
    expect(repRes.applied).toBe(true);
    expect(repRes.content).toContain("- Quiet mornings");
    expect(repRes.content).not.toContain("- - ");
    const likesSection = splitContentSections(repRes.content).sections.find(
      (s) => s.header === "Likes",
    );
    expect(likesSection).toBeDefined();
    expect(parseSectionItems(likesSection?.body ?? "")).toEqual([
      "Quiet mornings",
    ]);
  });

  it("characterSections_preambleRoundTripMutations_preserveFirstSectionHeader", () => {
    const preamble = "A weathered ranger from the northern ridge.";
    const initial = `${preamble}\n\n[Species]: Elf\n[Gender]: Female\n\n[Personality]\n- Alert`;

    const step1 = applySectionChanges(initial, [
      { header: "Likes", body: "- Pine tea" },
    ]);
    expect(step1).toContain(`${preamble}\n\n[Species]: Elf`);
    expect(splitContentSections(step1).preamble).toBe(preamble);

    const step2 = renameContentSection(step1, "Personality", "Temperament");
    const step3 = removeContentSection(step2, "Gender");
    const step4 = ensureAllSections(step3, DEFAULT_CHARACTER_FORMAT);

    const parsed4 = splitContentSections(step4);
    expect(parsed4.preamble).toBe(preamble);

    const speciesSec = parsed4.sections.find(
      (s) => s.header.toLowerCase() === "species",
    );
    expect(speciesSec?.body).toBe("Elf");

    const temperamentSec = parsed4.sections.find(
      (s) => s.header.toLowerCase() === "temperament",
    );
    expect(temperamentSec?.body).toBe("- Alert");

    const likesSec = parsed4.sections.find(
      (s) => s.header.toLowerCase() === "likes",
    );
    expect(likesSec?.body).toBe("- Pine tea");

    const normNames = normalizedContentSectionNames(step4);
    expect(normNames).toContain("species");
    expect(normNames).toContain("temperament");
    expect(normNames).toContain("likes");

    let loopContent = step4;
    for (let i = 0; i < 50; i++) {
      const split = splitContentSections(loopContent);
      expect(split.preamble).toBe(parsed4.preamble);
      expect(split.sections).toEqual(parsed4.sections);
      loopContent = joinContentSections(split.sections, split.preamble);
    }
    const finalSplit = splitContentSections(loopContent);
    expect(finalSplit.preamble).toBe(parsed4.preamble);
    expect(finalSplit.sections).toEqual(parsed4.sections);
  });

  it("renameContentSection_targetHeaderAlreadyExists_doesNotCreateDuplicateHeaders", () => {
    const content =
      "[Species]: Elf\n\n[Lore]\n- Ancient forest\n\n[Quirks]\n- Hums softly";
    const renamed = renameContentSection(content, "Lore", "Quirks");
    const headers = splitContentSections(renamed).sections.map((s) =>
      s.header.trim().toLowerCase(),
    );
    expect(new Set(headers).size).toBe(headers.length);
  });

  it("characterSections_microSoak1000Ops_preventsDuplicateHeadersAndDrift", () => {
    const rng = mulberry32(1337);
    const canonicalBlockHeaders = [
      "Body",
      "Appearance",
      "Clothing",
      "Personality",
      "Communication - Public",
      "Communication - Private",
      "Likes",
      "Dislikes",
    ] as const;
    const customHeaders = ["Lore", "Inventory", "Quirks"] as const;
    const bulletTargetHeaders: readonly string[] = [
      ...canonicalBlockHeaders,
      ...customHeaders,
    ];

    let content = CHARACTER_SHEET_EXAMPLE;

    for (let step = 0; step < 1000; step++) {
      if (step % 10 === 9) {
        content = ensureAllSections(content, DEFAULT_CHARACTER_FORMAT);
        expect(isFormatAligned(content, DEFAULT_CHARACTER_FORMAT)).toBe(true);
      } else {
        const op = Math.floor(rng() * 6);
        const parsedBefore = splitContentSections(content);
        const existingCustom = parsedBefore.sections
          .map((s) => s.header)
          .filter((h) =>
            customHeaders.some((c) => c.toLowerCase() === h.toLowerCase()),
          );

        if (op === 0) {
          if (rng() < 0.4) {
            const target = pickRandom(customHeaders, rng);
            content = applySectionChanges(content, [
              {
                header: target,
                body: `- Detail ${step} alpha\n- Detail ${step} beta`,
              },
            ]);
          } else {
            const allCanonical = [
              "Species",
              "Gender",
              ...canonicalBlockHeaders,
            ];
            const target = pickRandom(allCanonical, rng);
            const body =
              target === "Species" || target === "Gender"
                ? `Value_${step % 7}`
                : `- Trait ${step}\n- Trait ${step + 1}`;
            content = applySectionChanges(content, [{ header: target, body }]);
          }
        } else if (op === 1) {
          const target = pickRandom(bulletTargetHeaders, rng);
          content = addSectionItem(
            content,
            target,
            `Soak item ${step} marker ${Math.floor(rng() * 5)}`,
          ).content;
        } else if (op === 2) {
          const populated = parsedBefore.sections.filter(
            (s) =>
              bulletTargetHeaders.some(
                (h) => h.toLowerCase() === s.header.toLowerCase(),
              ) && parseSectionItems(s.body).length > 0,
          );
          if (populated.length > 0) {
            const sec = pickRandom(populated, rng);
            const fromItem = pickRandom(parseSectionItems(sec.body), rng);
            content = replaceSectionItem(
              content,
              sec.header,
              fromItem,
              `Replaced ${step}`,
            ).content;
          } else {
            const target = pickRandom(bulletTargetHeaders, rng);
            content = addSectionItem(
              content,
              target,
              `Fallback item ${step}`,
            ).content;
          }
        } else if (op === 3) {
          const populated = parsedBefore.sections.filter(
            (s) =>
              bulletTargetHeaders.some(
                (h) => h.toLowerCase() === s.header.toLowerCase(),
              ) && parseSectionItems(s.body).length > 0,
          );
          if (populated.length > 0) {
            const sec = pickRandom(populated, rng);
            const targetItem = pickRandom(parseSectionItems(sec.body), rng);
            content = removeSectionItem(
              content,
              sec.header,
              targetItem,
            ).content;
          } else {
            const target = pickRandom(bulletTargetHeaders, rng);
            content = addSectionItem(
              content,
              target,
              `Fallback item ${step}`,
            ).content;
          }
        } else if (op === 4) {
          const unusedCustom = customHeaders.filter(
            (c) =>
              !existingCustom.some((h) => h.toLowerCase() === c.toLowerCase()),
          );
          if (existingCustom.length > 0 && unusedCustom.length > 0) {
            const fromHeader = pickRandom(existingCustom, rng);
            const toHeader = pickRandom(unusedCustom, rng);
            content = renameContentSection(content, fromHeader, toHeader);
          } else {
            const target = pickRandom(customHeaders, rng);
            content = applySectionChanges(content, [
              { header: target, body: `- Custom seed ${step}` },
            ]);
          }
        } else {
          const target =
            existingCustom.length > 0
              ? pickRandom(existingCustom, rng)
              : pickRandom(customHeaders, rng);
          content = removeContentSection(content, target);
        }
      }

      const parsed = splitContentSections(content);
      const normalizedHeaders = parsed.sections.map((s) =>
        s.header.trim().toLowerCase(),
      );
      expect(new Set(normalizedHeaders).size).toBe(normalizedHeaders.length);
      expect(content).not.toContain("\n\n\n");

      const joinedOnce = joinContentSections(parsed.sections, parsed.preamble);
      const reparsed = splitContentSections(joinedOnce);
      const joinedTwice = joinContentSections(
        reparsed.sections,
        reparsed.preamble,
      );
      expect(joinedTwice).toBe(joinedOnce);
    }
  });

  it("characterCards_deepHierarchyCyclesAndShuffledLineages_areOrderIndependent", () => {
    // Subtest A: 500-generation deep chain
    const deepChain: CharacterTemplate[] = Array.from({ length: 500 }, (_, i) =>
      makeTemplate({
        id: `gen_${i}`,
        name: `Gen_${String(i).padStart(3, "0")}`,
        title: `Gen_${String(i).padStart(3, "0")}`,
        parentId: i === 0 ? undefined : `gen_${i - 1}`,
      }),
    );

    const fromRoot = buildCharacterFamilyTree("gen_0", deepChain);
    const fromMid = buildCharacterFamilyTree("gen_250", deepChain);
    const fromLeaf = buildCharacterFamilyTree("gen_499", deepChain);

    for (const info of [fromRoot, fromMid, fromLeaf]) {
      expect(info).not.toBeNull();
      if (info) {
        expect(info.root.id).toBe("gen_0");
        expect(info.members).toHaveLength(500);
        expect(info.members[499].id).toBe("gen_499");
        expect(maxTreeDepth(info.tree)).toBe(499);
      }
    }
    expect(fromRoot?.descendantIds.size).toBe(499);
    expect(fromMid?.descendantIds.size).toBe(249);
    expect(fromLeaf?.descendantIds.size).toBe(0);

    // Subtest B: 150 records across 50 lineages + disconnected 4-node cycle
    const versionPattern = [3, 4, 5, 2, 1] as const;
    const tagBuckets: ReadonlyArray<string[]> = [
      ["high_elf", "ranger"],
      ["wood-elf", "scholar"],
      ["human", "knight"],
      ["elf_mage", "noble"],
    ];

    type LineageMeta = {
      lineageId: string;
      versionCount: number;
      firstVersionId: string;
      latestVersionId: string;
    };
    const lineageMetas: LineageMeta[] = [];
    const baseRecords: CharacterTemplate[] = [];

    for (let i = 0; i < 50; i++) {
      const versionCount = versionPattern[i % versionPattern.length];
      const lineageId = `lin_${String(i).padStart(2, "0")}`;
      const pad = String(i).padStart(2, "0");
      const useEpochLatestId = i % 4 === 0;
      const omitTimestamps = i % 4 === 0 || i === 47 || i === 49;

      const versionId = (v: number): string =>
        useEpochLatestId && v === versionCount
          ? `char_${1700000000000 + i * 10000 + v * 100}`
          : `card_${pad}_v${v}`;

      let parentId: string | undefined;
      if (i === 0) {
        parentId = undefined;
      } else if (i === 1) {
        parentId = lineageMetas[0].firstVersionId;
      } else if (i === 2) {
        parentId = lineageMetas[0].lineageId;
      } else if (i === 3 || i === 5) {
        parentId = lineageMetas[1].latestVersionId;
      } else if (i === 4) {
        parentId = lineageMetas[1].firstVersionId;
      } else if (i === 6) {
        parentId = lineageMetas[5].firstVersionId;
      } else if (i === 7) {
        parentId = lineageMetas[5].lineageId;
      } else if (i === 8) {
        parentId = lineageMetas[6].latestVersionId;
      } else if (i === 9) {
        parentId = lineageMetas[7].latestVersionId;
      } else if (i % 5 === 0) {
        parentId = undefined;
      } else {
        const p = i - 1 - (i % 3);
        const parentMeta = lineageMetas[p];
        if (i % 3 === 1 && parentMeta.versionCount >= 2) {
          parentId = parentMeta.firstVersionId;
        } else if (i % 3 === 2) {
          parentId = parentMeta.lineageId;
        } else {
          parentId = parentMeta.latestVersionId;
        }
      }

      for (let v = 1; v <= versionCount; v++) {
        const id = versionId(v);
        baseRecords.push(
          makeTemplate({
            id,
            lineageId,
            parentId,
            name: `Char_${pad}`,
            title: `Lineage_${pad}`,
            version: v,
            creator: i % 2 === 0 ? "alice" : "bob",
            format: i % 3 === 0 ? "ccv2" : undefined,
            tags: [...tagBuckets[i % tagBuckets.length]],
            createdAt: omitTimestamps
              ? undefined
              : new Date(1700000000000 + i * 86400000 + v * 1000).toISOString(),
            updatedAt: omitTimestamps
              ? undefined
              : new Date(
                  1700500000000 + (49 - i) * 86400000 + v * 1000,
                ).toISOString(),
          }),
        );
      }

      lineageMetas.push({
        lineageId,
        versionCount,
        firstVersionId: versionId(1),
        latestVersionId: versionId(versionCount),
      });
    }

    expect(baseRecords).toHaveLength(150);

    const cycleNodes: CharacterTemplate[] = [
      makeTemplate({
        id: "c0",
        name: "Cycle_00",
        title: "Cycle_00",
        parentId: "c3",
        creator: "bob",
        tags: ["cycle"],
      }),
      makeTemplate({
        id: "c1",
        name: "Cycle_01",
        title: "Cycle_01",
        parentId: "c0",
        creator: "bob",
        tags: ["cycle"],
      }),
      makeTemplate({
        id: "c2",
        name: "Cycle_02",
        title: "Cycle_02",
        parentId: "c1",
        creator: "bob",
        tags: ["cycle"],
      }),
      makeTemplate({
        id: "c3",
        name: "Cycle_03",
        title: "Cycle_03",
        parentId: "c2",
        creator: "bob",
        tags: ["cycle"],
      }),
    ];

    const allRecords = [...baseRecords, ...cycleNodes];
    const perm1 = shuffleArray(allRecords, mulberry32(1337));
    const perm2 = shuffleArray(allRecords, mulberry32(7331));

    const sortByOptions: CharacterSortOption[] = [
      "name",
      "createdAt",
      "updatedAt",
    ];
    const sortDirections: SortDirection[] = ["asc", "desc"];
    for (const sortBy of sortByOptions) {
      for (const sortDirection of sortDirections) {
        const keys1 = groupByLineage(perm1, sortBy, sortDirection).map(
          (g) => g.key,
        );
        const keys2 = groupByLineage(perm2, sortBy, sortDirection).map(
          (g) => g.key,
        );
        expect(keys1).toHaveLength(54);
        expect(keys1).toEqual(keys2);
      }
    }

    const query = "tag:*elf* -format:ccv2 creator:alice";
    const expectedFilteredIds = allRecords
      .filter(
        (e) =>
          (e.tags ?? []).some((t) => t.toLowerCase().includes("elf")) &&
          e.format !== "ccv2" &&
          (e.creator ?? "").toLowerCase().includes("alice"),
      )
      .map((e) => e.id)
      .sort();
    expect(expectedFilteredIds.length).toBeGreaterThan(0);

    const filtered1 = filterLibraryEntries(perm1, query)
      .map((e) => e.id)
      .sort();
    const filtered2 = filterLibraryEntries(perm2, query)
      .map((e) => e.id)
      .sort();
    expect(filtered1).toEqual(expectedFilteredIds);
    expect(filtered2).toEqual(expectedFilteredIds);

    const midFocusId = lineageMetas[5].latestVersionId;
    const midTree1 = buildCharacterFamilyTree(midFocusId, perm1);
    const midTree2 = buildCharacterFamilyTree(midFocusId, perm2);
    expect(midTree1).not.toBeNull();
    expect(midTree2).not.toBeNull();
    expect(midTree1?.root.id).toBe(lineageMetas[0].latestVersionId);
    expect(midTree1?.root.id).toBe(midTree2?.root.id);
    expect(midTree1?.members.map((m) => m.id)).toEqual(
      midTree2?.members.map((m) => m.id),
    );
    expect([...(midTree1?.descendantIds ?? [])].sort()).toEqual(
      [...(midTree2?.descendantIds ?? [])].sort(),
    );
    expect(midTree1?.descendantIds.size).toBeGreaterThanOrEqual(4);

    for (const perm of [perm1, perm2]) {
      const cycleTree = buildCharacterFamilyTree("c0", perm);
      expect(cycleTree).not.toBeNull();
      expect(cycleTree?.members).toHaveLength(4);
      expect(cycleTree?.descendantIds.size).toBe(3);
    }
  });
});

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pickRandom<T>(items: readonly T[], rng: () => number): T {
  return items[Math.floor(rng() * items.length)];
}

function shuffleArray<T>(items: readonly T[], rng: () => number): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function maxTreeDepth(root: CharacterFamilyNode): number {
  let max = root.depth;
  const stack: CharacterFamilyNode[] = [root];
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node) continue;
    if (node.depth > max) max = node.depth;
    for (const child of node.children) {
      stack.push(child);
    }
  }
  return max;
}

function makeTemplate(
  overrides: Partial<CharacterTemplate> = {},
): CharacterTemplate {
  return {
    id: "char_template_default",
    name: "Default",
    version: 1,
    content: "[Species]: Human\n[Gender]: Female",
    summary: "",
    startingClothing: [],
    spec: "bobbinloom_chara",
    specVersion: "1.0",
    tags: [],
    extensions: {},
    ...overrides,
  };
}
