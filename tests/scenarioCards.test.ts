import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildCcv2CardPayload,
  formatOriginalCcv2Reference,
} from "../src/engine/ccv2Interop";
import {
  buildScenarioCcv2Input,
  composeScenarioContext,
  copyCharacterToScenarioRecord,
  foldCcv2ToScenarioContent,
} from "../src/engine/scenarioCards";
import {
  type CharacterTemplate,
  PlaythroughCoverViewSchema,
  PlaythroughSchema,
  type ScenarioCard,
  ScenarioCardSchema,
  TurnSnapshotSchema,
} from "../src/schemas";
import {
  createMinimalPlaceholderPng,
  encodeWebpBlomChunk,
  ensurePngBytes,
  ensureWebpBytes,
  extractWebpBlomChunk,
  isWebpBuffer,
} from "../src/server/cards/cardMedia";
import { importEmbeddedCharacterBook } from "../src/server/cards/embeddedLorebook";
import {
  encodePngCharaChunk,
  extractCharaPayload,
  PNG_SIG,
  parseCharaJsonPayload,
} from "../src/server/characterCards/pngText";
import {
  exportScenarioPackage,
  importScenarioPackage,
} from "../src/server/scenarioCards/scenarioPackage";
import {
  cleanupBackupFiles,
  computeStorageBreakdown,
  createScenario,
  deleteScenario,
  deleteScenarioCover,
  duplicateScenario,
  getLorebook,
  getScenario,
  listScenarios,
  readScenarioCover,
  resolveScenarioCover,
  saveLorebook,
  saveScenario,
  saveScenarioCover,
  updateScenario,
} from "../src/server/store";
import { makePng } from "./helpers/pngBuilder";

const MINIMAL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

function makeMinimalWebp(): Buffer {
  const chunkPayload = Buffer.from([0x2f, 0x00, 0x00, 0x00]);
  const buf = Buffer.alloc(12 + 8 + chunkPayload.length);
  buf.write("RIFF", 0, 4, "ascii");
  buf.writeUInt32LE(buf.length - 8, 4);
  buf.write("WEBP", 8, 4, "ascii");
  buf.write("VP8L", 12, 4, "ascii");
  buf.writeUInt32LE(chunkPayload.length, 16);
  chunkPayload.copy(buf, 20);
  return buf;
}

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("Scenario Cards schemas & playthrough contracts", () => {
  it("parses minimal and full ScenarioCard records without .default() traps", () => {
    const minimal = ScenarioCardSchema.parse({
      id: "scen_1",
      name: "Lantern Harbor",
      content: "Mist hangs low over the brass piers.",
      tags: ["setting:coastal"],
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    expect(minimal.spec).toBeUndefined();
    expect(minimal.firstMes).toBeUndefined();
    expect(minimal.alternateGreetings).toBeUndefined();
    expect(minimal.linkedLorebookIds).toBeUndefined();
    expect(minimal.ccv2Content).toBeUndefined();
    expect(minimal.customPortrait).toBeUndefined();
    expect(minimal.avatarUpdatedAt).toBeUndefined();

    const full = ScenarioCardSchema.parse({
      id: "scen_2",
      name: "Glass Citadel",
      summary: "A vertical city of rain and bells.",
      content: "[Description]\nGlass towers.\n\n[Scenario]\nA festival begins.",
      tags: ["setting:fantasy"],
      creator: "architect",
      creatorNotes: "Keep the pacing atmospheric.",
      spec: "bobbinloom_scenario",
      specVersion: "1.0",
      cardVersion: "2.1",
      firstMes: "The rain chimes against the glass.",
      alternateGreetings: ["Night falls over the spire."],
      linkedLorebookIds: ["lb_citadel"],
      ccv2Content: "Glass towers.",
      ccv2Scenario: "A festival begins.",
      ccv2Personality: "Quietly ominous.",
      ccv2MesExample: "<START>\n{{char}}: The bell tolls.",
      ccv2CreatorNotes: "Original notes.",
      ccv2Tags: ["fantasy"],
      customPortrait: "glass-citadel.webp",
      profileImage: "profile.webp",
      avatarUpdatedAt: 1700000000000,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-02T00:00:00.000Z",
    });
    expect(full.spec).toBe("bobbinloom_scenario");
    expect(full.ccv2MesExample).toContain("The bell tolls.");
    expect(full.linkedLorebookIds).toEqual(["lb_citadel"]);
  });

  it("adds optional scenarioId to PlaythroughSchema while excluding it from TurnSnapshotSchema", () => {
    expect("scenarioId" in PlaythroughSchema.shape).toBe(true);
    expect("scenarioId" in TurnSnapshotSchema.shape).toBe(false);

    const cover = PlaythroughCoverViewSchema.parse({
      source: "scenario",
      scenario: {
        id: "scen_1",
        name: "Lantern Harbor",
        avatarUpdatedAt: 1700000001000,
      },
    });
    expect(cover.source).toBe("scenario");
    expect(cover.scenario?.id).toBe("scen_1");
  });
});

describe("Layer-1 pure Scenario Engine & CCv2 reference helpers", () => {
  it("folds CCv2 fields cleanly without heading clutter for single fields and labeled blocks for multiple", () => {
    expect(foldCcv2ToScenarioContent({})).toBe("");
    expect(
      foldCcv2ToScenarioContent({
        description: "  A quiet coastal town.  ",
        scenario: "   ",
      }),
    ).toBe("A quiet coastal town.");

    expect(
      foldCcv2ToScenarioContent({
        scenario: "Only a scenario premise here.",
      }),
    ).toBe("Only a scenario premise here.");

    // Whitespace-only mesExample must fall through to mes_example
    expect(
      foldCcv2ToScenarioContent({
        mesExample: "   ",
        mes_example: "<START>\n{{char}}: Hi",
      }),
    ).toBe("<START>\n{{char}}: Hi");

    const folded = foldCcv2ToScenarioContent({
      description: "An inverted gravity archipelago.",
      scenario: "The sky ferries are grounded by an eclipse.",
      personality: "Whimsical yet tense.",
      mes_example: "<START>\n{{char}}: Watch the tether lines, {{user}}.",
    });
    expect(folded).toContain("[Description]\nAn inverted gravity archipelago.");
    expect(folded).toContain(
      "[Scenario]\nThe sky ferries are grounded by an eclipse.",
    );
    expect(folded).toContain("[Personality]\nWhimsical yet tense.");
    expect(folded).toContain(
      "[Example Dialogue]\n<START>\n{{char}}: Watch the tether lines, {{user}}.",
    );
  });

  it("composes dual-source scenario context with distinct macro scopes and zero mutation", () => {
    const scenarioCard: Pick<ScenarioCard, "name" | "content"> = {
      name: "Clockwork Bazaar",
      content:
        "Welcome to {{char}}, {{user}}. Keep {{unknown_token}} untouched.",
    };
    const playthrough = {
      playerCharacter: { name: "Rowan" },
      scenarioDescription: "{{user}} meets {{char}} under the brass clock.",
    };

    const combined = composeScenarioContext(playthrough, scenarioCard, [
      "Lyra",
      "Bram",
    ]);
    expect(combined).toBe(
      "Welcome to Clockwork Bazaar, Rowan. Keep {{unknown_token}} untouched.\n\n[Local Story Hook]\nRowan meets Lyra, Bram under the brass clock.",
    );
    // Original objects remain unmutated
    expect(playthrough.scenarioDescription).toBe(
      "{{user}} meets {{char}} under the brass clock.",
    );
    expect(scenarioCard.content).toContain("{{char}}");

    // Scenario card only (no empty Local Story Hook wrapper)
    expect(
      composeScenarioContext(
        { playerCharacter: { name: "Rowan" }, scenarioDescription: "   " },
        scenarioCard,
        ["Lyra"],
      ),
    ).toBe(
      "Welcome to Clockwork Bazaar, Rowan. Keep {{unknown_token}} untouched.",
    );

    // Local Story Hook only (fallback cast name when empty)
    expect(
      composeScenarioContext(
        {
          playerCharacter: { name: "Rowan" },
          scenarioDescription: "{{user}} greets {{char}}.",
        },
        null,
        [],
      ),
    ).toBe("Rowan greets the characters.");

    // Neither present
    expect(
      composeScenarioContext(
        { playerCharacter: { name: "Rowan" }, scenarioDescription: "" },
        null,
        [],
      ),
    ).toBe("");

    // `player` fallback path alongside `playerCharacter`
    expect(
      composeScenarioContext(
        { player: { name: "Ada" } },
        scenarioCard,
        [],
      ),
    ).toBe(
      "Welcome to Clockwork Bazaar, Ada. Keep {{unknown_token}} untouched.",
    );
  });

  it("maps CharacterTemplate to ScenarioCard payload via copyCharacterToScenarioRecord", () => {
    const ccv2Char: CharacterTemplate = {
      id: "char_10",
      name: "Anthrostate",
      title: "Anthrostate World",
      version: 1,
      format: "ccv2",
      content: "A sprawling city-state world description.",
      summary: "Urban sandbox",
      startingClothing: [],
      scenario: "Arrival at Central Station.",
      personality: "Gritty noir atmosphere.",
      mesExample: "<START>\n{{char}}: Papers, please.",
      firstMes: "The train brakes hiss as {{user}} steps out.",
      alternateGreetings: ["Rain streaks the glass roof."],
      linkedLorebookIds: ["lb_city"],
      tags: ["Setting: Urban", "noir"],
      creator: "@WorldBuilder",
      creatorNotes: "Original creator note.",
      cardVersion: "1.4",
    };

    const mapped = copyCharacterToScenarioRecord(ccv2Char);
    expect(mapped.name).toBe("Anthrostate World");
    expect(mapped.content).toContain("[Description]");
    expect(mapped.content).toContain("[Scenario]");
    expect(mapped.content).toContain("[Personality]");
    expect(mapped.content).toContain("[Example Dialogue]");
    expect(mapped.firstMes).toBe(ccv2Char.firstMes);
    expect(mapped.alternateGreetings).toEqual(["Rain streaks the glass roof."]);
    expect(mapped.linkedLorebookIds).toEqual(["lb_city"]);
    expect(mapped.creator).toBe("worldbuilder");
    expect(mapped.creatorNotes).toBe("Original creator note.");
    expect(mapped.ccv2Content).toBe("A sprawling city-state world description.");
    expect(mapped.ccv2Scenario).toBe("Arrival at Central Station.");
    expect(mapped.ccv2Personality).toBe("Gritty noir atmosphere.");
    expect(mapped.ccv2MesExample).toBe("<START>\n{{char}}: Papers, please.");
    expect(mapped.ccv2CreatorNotes).toBe("Original creator note.");
    expect(mapped.ccv2Tags).toEqual(["Setting: Urban", "noir"]);
  });

  it("builds CCv2 payloads from ScenarioCards and formats all 8 preserved original CCv2 fields", () => {
    const card: ScenarioCard = {
      id: "scen_ref",
      name: "Sunken Archive",
      content: "Current edited scenario prose.",
      tags: ["mystery"],
      creator: "archivist",
      creatorNotes: "Edited notes.",
      cardVersion: "2.0",
      firstMes: "Water drips from the vaulted ceiling.",
      alternateGreetings: ["Torchlight flickers along the shelves."],
      ccv2Content: "Original description prose.",
      ccv2Scenario: "Original scenario setup.",
      ccv2Personality: "Original world tone.",
      ccv2MesExample: "<START>\n{{char}}: Tread softly.",
      ccv2CreatorNotes: "Original creator notes.",
      ccv2Tags: ["archive", "mystery"],
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };

    const ccv2Input = buildScenarioCcv2Input(card);
    const payload = buildCcv2CardPayload(ccv2Input, {
      lorebooks: [
        {
          name: "Archive Index",
          scanDepth: 2,
          caseSensitive: false,
          matchWholeWords: false,
          entries: {
            "0": {
              uid: 0,
              key: ["vault"],
              keysecondary: [],
              content: "The lower vault holds bronze scrolls.",
              comment: "Lower Vault",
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
            },
          },
        },
      ],
    });
    expect(payload.spec).toBe("chara_card_v2");
    expect(payload.data.name).toBe("Sunken Archive");
    expect(payload.data.description).toBe("Current edited scenario prose.");
    expect(payload.data.system_prompt).toBe("");
    expect(payload.data.post_history_instructions).toBe("");
    expect(payload.data.character_book?.name).toBe("Archive Index");

    const ref = formatOriginalCcv2Reference(card);
    expect(ref).toContain("Original description prose.");
    expect(ref).toContain("Original scenario setup.");
    expect(ref).toContain("Original world tone.");
    expect(ref).toContain("<START>\n{{char}}: Tread softly.");
    expect(ref).toContain("Water drips from the vaulted ceiling.");
    expect(ref).toContain("Torchlight flickers along the shelves.");
    expect(ref).toContain("Original creator notes.");
    expect(ref).toContain("archive, mystery");

    expect(formatOriginalCcv2Reference({})).toBe("");
  });

  it("enforces Layer-1 purity in src/engine/scenarioCards.ts (zero fs/fastify/react/runtime zod imports)", () => {
    const src = readFileSync(
      join(process.cwd(), "src", "engine", "scenarioCards.ts"),
      "utf8",
    );
    expect(src).not.toMatch(/from\s+["']node:fs["']/);
    expect(src).not.toMatch(/from\s+["']fastify["']/);
    expect(src).not.toMatch(/from\s+["']react["']/);
    expect(src).not.toMatch(/from\s+["']zod["']/);
  });
});

describe("Shared card media & embedded lorebook codecs", () => {
  it("round-trips WebP BLOM chunk and generates valid placeholder/transcoded image bytes", async () => {
    const webp = makeMinimalWebp();
    expect(isWebpBuffer(webp)).toBe(true);
    expect(isWebpBuffer(MINIMAL_PNG)).toBe(false);

    const payload = JSON.stringify({ spec: "bobbinloom_scenario", data: { name: "Test" } });
    const encoded = encodeWebpBlomChunk(webp, payload);
    const extracted = extractWebpBlomChunk(encoded);
    expect(extracted.jsonPayload).toBe(payload);
    expect(extracted.cleanWebpBytes.equals(webp)).toBe(true);

    const placeholderPng = await createMinimalPlaceholderPng();
    expect(placeholderPng.subarray(0, 8).equals(PNG_SIG)).toBe(true);

    const ensuredPng = await ensurePngBytes(MINIMAL_PNG);
    expect(ensuredPng.subarray(0, 8).equals(PNG_SIG)).toBe(true);

    const ensuredWebp = await ensureWebpBytes(placeholderPng);
    expect(isWebpBuffer(ensuredWebp)).toBe(true);
  });

  it("imports embedded character_book and deduplicates existing linked lorebooks by name", () => {
    const lorebooksDir = makeTempDir("bl-emb-lb-");
    const rawBook = {
      name: "Shared World Almanac",
      scan_depth: 3,
      entries: [
        {
          keys: ["harbor"],
          content: "The harbor gates lock at dusk.",
          comment: "Harbor Gates",
          enabled: true,
        },
      ],
    };

    const first = importEmbeddedCharacterBook(
      rawBook,
      "Harbor",
      undefined,
      lorebooksDir,
    );
    expect(first.importedLorebook?.name).toBe("Shared World Almanac");
    expect(first.importedLorebook?.entryCount).toBe(1);
    expect(first.linkedLorebookIds).toHaveLength(1);
    const firstId = first.linkedLorebookIds![0];
    expect(getLorebook(firstId, lorebooksDir)?.name).toBe(
      "Shared World Almanac",
    );

    // Re-importing with existingLinkedIds updates the same lorebook ID instead of creating a duplicate
    const second = importEmbeddedCharacterBook(
      rawBook,
      "Harbor",
      first.linkedLorebookIds,
      lorebooksDir,
    );
    expect(second.linkedLorebookIds).toEqual([firstId]);
    expect(second.importedLorebook?.id).toBe(firstId);
  });
});

describe("Scenario Store, Cover Art, Quarantine & Storage Breakdown", () => {
  it("supports folder-per-entity CRUD, rename, cover transcoding/resolution, duplicate, corrupt quarantine, and storage metrics", async () => {
    const root = makeTempDir("bl-scen-store-");
    const scenariosDir = join(root, "scenarios");

    const created = createScenario(
      {
        name: "Emerald Archipelago",
        summary: "Floating islands above an endless sea.",
        content: "Windships connect the archipelago.",
        tags: ["Setting: Sky", "adventure"],
        creator: "@SkyMapper",
      },
      scenariosDir,
    );
    expect(created.id).toMatch(/^scen_/);
    expect(created.tags).toContain("adventure");
    expect(created.creator).toBe("skymapper");
    expect(getScenario(created.id, scenariosDir)?.name).toBe(
      "Emerald Archipelago",
    );
    expect(listScenarios(scenariosDir)).toHaveLength(1);

    // Cover art save (PNG -> WebP transcode), read, resolve
    const withCover = await saveScenarioCover(
      created.id,
      MINIMAL_PNG,
      "png",
      scenariosDir,
    );
    expect(withCover).not.toBeNull();
    expect(withCover!.avatarUpdatedAt).toBeTypeOf("number");
    const coverRead = readScenarioCover(created.id, scenariosDir);
    expect(coverRead).not.toBeNull();
    expect(coverRead!.bytes.length).toBeGreaterThan(0);

    const resolved = resolveScenarioCover(created.id, scenariosDir);
    expect(resolved).toEqual({
      id: created.id,
      name: "Emerald Archipelago",
      avatarUpdatedAt: withCover!.avatarUpdatedAt,
    });

    // Rename moves folder & keeps cover readable
    const renamed = updateScenario(
      created.id,
      { name: "Sapphire Archipelago" },
      scenariosDir,
    );
    expect(renamed?.name).toBe("Sapphire Archipelago");
    expect(readScenarioCover(created.id, scenariosDir)).not.toBeNull();

    // Duplicate copies card + cover cleanly without lineage/parentId trees
    const dup = duplicateScenario(created.id, scenariosDir);
    expect(dup).not.toBeNull();
    expect(dup!.id).not.toBe(created.id);
    expect(dup!.name).toContain("Sapphire Archipelago");
    expect(readScenarioCover(dup!.id, scenariosDir)).not.toBeNull();
    expect(listScenarios(scenariosDir)).toHaveLength(2);

    // Delete cover clears cover cleanly
    const coverDeleted = deleteScenarioCover(created.id, scenariosDir);
    expect(coverDeleted).not.toBeNull();
    expect(readScenarioCover(created.id, scenariosDir)).toBeNull();
    expect(resolveScenarioCover(created.id, scenariosDir)).toBeNull();

    // Upsert via saveScenario
    const upserted = saveScenario(
      { ...coverDeleted!, summary: "Updated via upsert" },
      scenariosDir,
    );
    expect(getScenario(created.id, scenariosDir)?.summary).toBe(
      "Updated via upsert",
    );
    expect(upserted.summary).toBe("Updated via upsert");

    // Corrupt file gets quarantined to .bak on listScenarios without crashing
    const corruptFolder = join(scenariosDir, "broken-card");
    mkdirSync(corruptFolder, { recursive: true });
    writeFileSync(join(corruptFolder, "broken-card.json"), "{not-valid-json");
    const afterCorrupt = listScenarios(scenariosDir);
    expect(afterCorrupt).toHaveLength(2);
    const brokenEntries = readdirSync(corruptFolder);
    expect(brokenEntries.some((f) => f.includes(".bak"))).toBe(true);

    // Delete scenario quarantines its folder to .bak
    expect(deleteScenario(dup!.id, scenariosDir)).toBe(true);
    expect(getScenario(dup!.id, scenariosDir)).toBeNull();
    expect(
      readdirSync(scenariosDir).some((entry) => entry.includes(".bak")),
    ).toBe(true);

    // Storage breakdown includes scenarios category & scenario backups
    const breakdown = computeStorageBreakdown({
      settingsDir: root,
      scenariosDir,
    });
    expect(breakdown.categories.scenarios.count).toBeGreaterThanOrEqual(1);
    expect(breakdown.categories.scenarios.bytes).toBeGreaterThan(0);
    expect(
      breakdown.categories.backups.items.some(
        (b) => b.category === "scenarios",
      ),
    ).toBe(true);

    const cleaned = cleanupBackupFiles({
      settingsDir: root,
      scenariosDir,
    });
    expect(cleaned.removed).toBeGreaterThanOrEqual(1);
    expect(existsSync(join(scenariosDir))).toBe(true);
  });
});

describe("Scenario Package Import/Export (native + CCv2/CCv3)", () => {
  it("imports CCv2/CCv3 cards directly with folded prose, preserved backups, embedded lorebook, and strict security exclusion", async () => {
    const root = makeTempDir("bl-scen-pkg-ccv2-");
    const scenariosDir = join(root, "scenarios");
    const lorebooksDir = join(root, "lorebooks");

    const ccv3Card = {
      spec: "chara_card_v3",
      spec_version: "3.0",
      data: {
        name: "Reversed Roles Academy",
        description: "An academy with inverted social customs.",
        scenario: "Orientation morning in the courtyard.",
        personality: "Wry, lively, character-driven.",
        mes_example: "<START>\n{{char}}: Take a seat, {{user}}.",
        first_mes: "Welcome to {{char}}, {{user}}!",
        alternate_greetings: ["Rain pours outside the courtyard gates."],
        creator: "@AcademyAuthor",
        creator_notes: "Designed for sandbox play.",
        tags: ["academy", "role_reversal"],
        character_version: "1.2",
        system_prompt: "INJECTED SYSTEM PROMPT MUST BE DROPPED",
        post_history_instructions: "INJECTED PHI MUST BE DROPPED",
        character_book: {
          name: "Academy Handbook",
          scan_depth: 3,
          entries: [
            {
              keys: ["curfew"],
              content: "Dormitory curfew is at 10 PM.",
              comment: "Curfew Rule",
              enabled: true,
            },
          ],
        },
      },
    };
    const pngBytes = encodePngCharaChunk(
      MINIMAL_PNG,
      JSON.stringify(ccv3Card),
    );

    const imported = await importScenarioPackage(
      "academy.png",
      pngBytes,
      { scenariosDir, lorebooksDir },
    );

    expect(imported.created).toBe(true);
    expect(imported.record.spec).toBe("bobbinloom_scenario");
    expect(imported.record.name).toBe("Reversed Roles Academy");
    expect(imported.record.content).toContain("[Description]");
    expect(imported.record.content).toContain("[Scenario]");
    expect(imported.record.content).toContain("[Personality]");
    expect(imported.record.content).toContain("[Example Dialogue]");
    expect(imported.record.ccv2Content).toBe(
      "An academy with inverted social customs.",
    );
    expect(imported.record.ccv2Scenario).toBe(
      "Orientation morning in the courtyard.",
    );
    expect(imported.record.ccv2Personality).toBe(
      "Wry, lively, character-driven.",
    );
    expect(imported.record.ccv2MesExample).toBe(
      "<START>\n{{char}}: Take a seat, {{user}}.",
    );
    expect(imported.record.ccv2CreatorNotes).toBe("Designed for sandbox play.");
    expect(imported.record.ccv2Tags).toContain("academy");
    expect(imported.record.firstMes).toBe("Welcome to {{char}}, {{user}}!");
    expect(imported.record.alternateGreetings).toEqual([
      "Rain pours outside the courtyard gates.",
    ]);
    expect(imported.importedLorebook?.name).toBe("Academy Handbook");
    expect(imported.record.linkedLorebookIds).toEqual([
      imported.importedLorebook!.id,
    ]);
    // Security invariant: neither system_prompt nor post_history_instructions persisted anywhere
    const serialized = JSON.stringify(imported.record);
    expect(serialized).not.toContain("INJECTED SYSTEM PROMPT");
    expect(serialized).not.toContain("INJECTED PHI");
    // Cover extracted from PNG
    expect(readScenarioCover(imported.record.id, scenariosDir)).not.toBeNull();

    // Round-trip native WebP, PNG, JSON and CCv2 PNG / JSON exports
    const webpExport = await exportScenarioPackage(
      imported.record.id,
      { format: "webp" },
      { scenariosDir, lorebooksDir },
    );
    expect(webpExport).not.toBeNull();
    expect(webpExport!.actualFormat).toBe("webp");
    expect(isWebpBuffer(webpExport!.buffer)).toBe(true);

    const reimportedFromWebp = await importScenarioPackage(
      webpExport!.fileName,
      webpExport!.buffer,
      { scenariosDir, lorebooksDir },
    );
    expect(reimportedFromWebp.record.name).toBe("Reversed Roles Academy");
    expect(reimportedFromWebp.record.ccv2Scenario).toBe(
      "Orientation morning in the courtyard.",
    );

    const pngExport = await exportScenarioPackage(
      imported.record.id,
      { format: "png" },
      { scenariosDir, lorebooksDir },
    );
    expect(pngExport!.actualFormat).toBe("png");
    expect(pngExport!.buffer.subarray(0, 8).equals(PNG_SIG)).toBe(true);

    const ccv2PngExport = await exportScenarioPackage(
      imported.record.id,
      { format: "ccv2-png" },
      { scenariosDir, lorebooksDir },
    );
    expect(ccv2PngExport!.actualFormat).toBe("ccv2-png");
    const ccv2Extracted = parseCharaJsonPayload(
      extractCharaPayload(ccv2PngExport!.buffer)!,
    ) as {
      spec: string;
      data: {
        name: string;
        system_prompt: string;
        post_history_instructions: string;
        character_book?: { name?: string };
      };
    };
    expect(ccv2Extracted.spec).toBe("chara_card_v2");
    expect(ccv2Extracted.data.name).toBe("Reversed Roles Academy");
    expect(ccv2Extracted.data.system_prompt).toBe("");
    expect(ccv2Extracted.data.post_history_instructions).toBe("");
    expect(ccv2Extracted.data.character_book?.name).toBe("Academy Handbook");

    const ccv2JsonExport = await exportScenarioPackage(
      imported.record.id,
      { format: "ccv2-json" },
      { scenariosDir, lorebooksDir },
    );
    expect(ccv2JsonExport!.actualFormat).toBe("ccv2-json");
    const ccv2Json = JSON.parse(ccv2JsonExport!.buffer.toString("utf8")) as {
      spec: string;
      data: { character_book?: { name?: string } };
    };
    expect(ccv2Json.spec).toBe("chara_card_v2");
    expect(ccv2Json.data.character_book?.name).toBe("Academy Handbook");

    // Verify placeholder PNG works for ccv2-png even when scenario has no cover
    const bareScenario = createScenario(
      {
        name: "No Cover World",
        content: "Minimal prose.",
        linkedLorebookIds: [imported.importedLorebook!.id],
      },
      scenariosDir,
    );
    saveLorebook(
      imported.importedLorebook!.id,
      getLorebook(imported.importedLorebook!.id, lorebooksDir)!,
      lorebooksDir,
    );
    const bareNativeFallback = await exportScenarioPackage(
      bareScenario.id,
      { format: "webp" },
      { scenariosDir, lorebooksDir },
    );
    expect(bareNativeFallback!.actualFormat).toBe("json");

    const bareCcv2Png = await exportScenarioPackage(
      bareScenario.id,
      { format: "ccv2-png" },
      { scenariosDir, lorebooksDir },
    );
    expect(bareCcv2Png!.actualFormat).toBe("ccv2-png");
    expect(bareCcv2Png!.buffer.subarray(0, 8).equals(PNG_SIG)).toBe(true);
  });

  it("strips chara/ccv3 PNG metadata chunks from saved scenario cover bytes even when sharp transcode falls back to raw PNG", async () => {
    const root = makeTempDir("bl-scen-png-strip-");
    const scenariosDir = join(root, "scenarios");
    const lorebooksDir = join(root, "lorebooks");

    const payload = {
      spec: "chara_card_v3",
      spec_version: "3.0",
      data: {
        name: "Strip Security Check",
        description: "A secure scenario.",
        system_prompt: "SECRET_SYSTEM_PROMPT_PAYLOAD",
        post_history_instructions: "SECRET_PHI_PAYLOAD",
      },
    };
    // `makePng` omits IDAT so sharp fails to decode and transcodeToWebp falls back to saving PNG
    const syntheticCcv3Png = makePng(
      Buffer.from(JSON.stringify(payload), "utf8").toString("base64"),
      "tEXt",
      "ccv3",
    );

    const imported = await importScenarioPackage(
      "synthetic.png",
      syntheticCcv3Png,
      { scenariosDir, lorebooksDir },
    );
    const savedCover = readScenarioCover(imported.record.id, scenariosDir);
    expect(savedCover).not.toBeNull();
    expect(savedCover!.ext).toBe("png");
    expect(extractCharaPayload(savedCover!.bytes)).toBeNull();
    const rawCoverText = savedCover!.bytes.toString("latin1");
    expect(rawCoverText).not.toContain("SECRET_SYSTEM_PROMPT_PAYLOAD");
    expect(rawCoverText).not.toContain("SECRET_PHI_PAYLOAD");
    expect(rawCoverText).not.toContain("system_prompt");
    expect(rawCoverText).not.toContain("post_history_instructions");
  });
});
