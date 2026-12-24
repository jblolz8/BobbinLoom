import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  brainstormDraftPath,
  brainstormSessionPath,
  deleteBrainstormSession,
  readBrainstormDraft,
  readBrainstormSession,
  writeBrainstormDraft,
  writeBrainstormDraftAsync,
  writeBrainstormSession,
} from "../src/server/brainstormSessions";
import { buildBrainstormSession } from "../src/engine/brainstorm";
import {
  characterFolderForId,
  computeStorageBreakdown,
  createCharacterTemplateRecord,
  createScenario,
  deleteCharacterTemplateRecord,
  deleteScenario,
  duplicateCharacterTemplateRecord,
  duplicateScenario,
  listCharacterTemplates,
  listScenarios,
  scenarioFolderForId,
  updateCharacterTemplateRecord,
  updateScenario,
} from "../src/server/store";

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "bobbinloom-brainstorm-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

const MESSAGES = [
  { id: "1", role: "user" as const, content: "give her a hobby" },
  { id: "2", role: "assistant" as const, content: "she could brew tea" },
];

describe("the on-disk brainstorm session", () => {
  it("keeps the session in a subfolder of the character's own folder", () => {
    const dir = tempDir();
    const created = createCharacterTemplateRecord("Session Path", dir);
    const folder = characterFolderForId(created.id, dir);
    expect(folder).not.toBeNull();

    const file = brainstormSessionPath(folder!);
    expect(dirname(file)).toBe(join(folder!, "brainstorm"));
    expect(basename(file)).toBe("session.json");
  });

  it("writes a session to disk and reads the same messages back", () => {
    const dir = tempDir();
    const created = createCharacterTemplateRecord("Session Round Trip", dir);
    const session = buildBrainstormSession(MESSAGES);

    expect(writeBrainstormSession(created.id, session, dir)).toEqual(session);

    const read = readBrainstormSession(created.id, dir);
    expect(read?.messages).toEqual(session.messages);
    expect(
      existsSync(brainstormSessionPath(characterFolderForId(created.id, dir)!)),
    ).toBe(true);
  });

  it("reads a character that has never been brainstormed as no session at all", () => {
    const dir = tempDir();
    const created = createCharacterTemplateRecord("Never Brainstormed", dir);

    // No session is null rather than an empty one: the panel must be able to tell that apart.
    expect(readBrainstormSession(created.id, dir)).toBeNull();
    expect(readBrainstormSession("char_not_in_this_store", dir)).toBeNull();
  });

  it("reads a file holding junk as no session instead of throwing", () => {
    const dir = tempDir();
    const created = createCharacterTemplateRecord("Junk Session", dir);
    const file = brainstormSessionPath(characterFolderForId(created.id, dir)!);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "not json", "utf8");

    expect(readBrainstormSession(created.id, dir)).toBeNull();
  });

  it("deletes the session once, then reports there was nothing to remove", () => {
    const dir = tempDir();
    const created = createCharacterTemplateRecord("Delete Session", dir);
    const file = brainstormSessionPath(characterFolderForId(created.id, dir)!);
    writeBrainstormSession(created.id, buildBrainstormSession(MESSAGES), dir);

    expect(deleteBrainstormSession(created.id, dir)).toBe(true);
    expect(existsSync(file)).toBe(false);
    expect(deleteBrainstormSession(created.id, dir)).toBe(false);
  });

  it("leaves the character records alone when a session is written", () => {
    const dir = tempDir();
    const created = createCharacterTemplateRecord("Untouched Record", dir);
    const before = listCharacterTemplates(dir);
    const folder = characterFolderForId(created.id, dir)!;

    writeBrainstormSession(created.id, buildBrainstormSession(MESSAGES), dir);

    const after = listCharacterTemplates(dir);
    expect(after.map((t) => t.id)).toEqual(before.map((t) => t.id));
    expect(after.find((t) => t.id === created.id)?.name).toBe(
      "Untouched Record",
    );
    // A session stored as a sibling `*.json` would have been read as a record version, failed
    // validation and been quarantined to `.bak` — the subfolder is what keeps that from happening.
    expect(readdirSync(folder).filter((f) => f.endsWith(".bak"))).toEqual([]);
  });

  it("does not resolve quarantined .bak character folders after deletion", () => {
    const dir = tempDir();
    const created = createCharacterTemplateRecord("Quarantine Guard", dir);
    writeBrainstormSession(created.id, buildBrainstormSession(MESSAGES), dir);
    expect(characterFolderForId(created.id, dir)).not.toBeNull();

    expect(deleteCharacterTemplateRecord(created.id, dir)).toBe(true);

    // The folder now lives at `<slug>.bak/` — characterFolderForId and session APIs must ignore it.
    expect(characterFolderForId(created.id, dir)).toBeNull();
    expect(readBrainstormSession(created.id, dir)).toBeNull();
    expect(
      writeBrainstormSession(created.id, buildBrainstormSession(MESSAGES), dir),
    ).toBeNull();
  });

  it("counts brainstorm/session.json in storage jsonBytes without inflating versionFilesCount", () => {
    const dir = tempDir();
    const empty = tempDir();
    const created = createCharacterTemplateRecord("Storage Metrics", dir);

    const before = computeStorageBreakdown({
      charactersDir: dir,
      playthroughsDir: empty,
      personasDir: empty,
      lorebooksDir: empty,
      imagesDir: empty,
      settingsDir: empty,
    });
    const beforeItem = before.largestCharacters.find((i) =>
      i.name === "Storage Metrics",
    )!;

    writeBrainstormSession(created.id, buildBrainstormSession(MESSAGES), dir);

    const after = computeStorageBreakdown({
      charactersDir: dir,
      playthroughsDir: empty,
      personasDir: empty,
      lorebooksDir: empty,
      imagesDir: empty,
      settingsDir: empty,
    });
    const afterItem = after.largestCharacters.find((i) =>
      i.name === "Storage Metrics",
    )!;

    expect(afterItem.jsonBytes).toBeGreaterThan(beforeItem.jsonBytes);
    expect(afterItem.versionCount).toBe(beforeItem.versionCount);
  });

  it("shares the exact same session store cleanly for Scenario Cards without corrupting scenario listings or resolving quarantined .bak folders", () => {
    const scenariosDir = tempDir();
    const created = createScenario(
      {
        name: "Sunken Citadel",
        content: "Flooded vaults beneath the reefs.",
      },
      scenariosDir,
    );
    const folder = scenarioFolderForId(created.id, scenariosDir);
    expect(folder).not.toBeNull();

    const session = buildBrainstormSession(MESSAGES);
    expect(writeBrainstormSession(created.id, session, scenariosDir)).toEqual(
      session,
    );
    expect(existsSync(brainstormSessionPath(folder!))).toBe(true);

    const read = readBrainstormSession(created.id, scenariosDir);
    expect(read?.messages).toEqual(session.messages);

    // Scenario listings stay clean and free of quarantined .bak files.
    expect(listScenarios(scenariosDir).map((s) => s.id)).toEqual([created.id]);
    expect(readdirSync(folder!).filter((f) => f.endsWith(".bak"))).toEqual([]);

    // Delete session removes file cleanly.
    expect(deleteBrainstormSession(created.id, scenariosDir)).toBe(true);
    expect(readBrainstormSession(created.id, scenariosDir)).toBeNull();
    expect(deleteBrainstormSession(created.id, scenariosDir)).toBe(false);

    // Re-write then delete the scenario: quarantined .bak folder must be ignored.
    writeBrainstormSession(created.id, session, scenariosDir);
    expect(deleteScenario(created.id, scenariosDir)).toBe(true);
    expect(readBrainstormSession(created.id, scenariosDir)).toBeNull();
    expect(
      writeBrainstormSession(created.id, session, scenariosDir),
    ).toBeNull();
  });

  it("preserves scenario brainstorm session isolation across rename, duplicate, delete, and recycled slug", () => {
    const scenariosDir = tempDir();

    // 1. Create scenario A and write its brainstorm session.
    const scenA = createScenario(
      { name: "Harbor Alpha", content: "Foggy docks." },
      scenariosDir,
    );
    const msgsA = [
      { id: "a1", role: "user" as const, content: "Add docks" },
      { id: "a2", role: "assistant" as const, content: "Added fog" },
    ];
    writeBrainstormSession(
      scenA.id,
      buildBrainstormSession(msgsA),
      scenariosDir,
    );

    // 2. Rename scenario A (triggers moveScenarioFolder) and verify session moved intact.
    expect(
      updateScenario(scenA.id, { name: "Harbor Renamed" }, scenariosDir),
    ).not.toBeNull();
    expect(existsSync(join(scenariosDir, "harbor-alpha"))).toBe(false);
    expect(
      existsSync(brainstormSessionPath(join(scenariosDir, "harbor-renamed"))),
    ).toBe(true);
    expect(readBrainstormSession(scenA.id, scenariosDir)?.messages).toEqual(
      msgsA,
    );

    // 3. Duplicate scenario A -> B must start with no session and stay isolated.
    const scenB = duplicateScenario(scenA.id, scenariosDir)!;
    expect(scenB).not.toBeNull();
    expect(readBrainstormSession(scenB.id, scenariosDir)).toBeNull();

    const msgsB = [{ id: "b1", role: "user" as const, content: "Copy branch" }];
    writeBrainstormSession(
      scenB.id,
      buildBrainstormSession(msgsB),
      scenariosDir,
    );
    expect(readBrainstormSession(scenA.id, scenariosDir)?.messages).toEqual(
      msgsA,
    );
    expect(readBrainstormSession(scenB.id, scenariosDir)?.messages).toEqual(
      msgsB,
    );

    // 4. Delete scenario A -> quarantined .bak is ignored while B stays intact.
    expect(deleteScenario(scenA.id, scenariosDir)).toBe(true);
    expect(readBrainstormSession(scenA.id, scenariosDir)).toBeNull();
    expect(
      writeBrainstormSession(
        scenA.id,
        buildBrainstormSession(msgsA),
        scenariosDir,
      ),
    ).toBeNull();
    expect(deleteBrainstormSession(scenA.id, scenariosDir)).toBe(false);
    expect(readBrainstormSession(scenB.id, scenariosDir)?.messages).toEqual(
      msgsB,
    );

    // 5. Recreate scenario C with the recycled slug -> zero ghost leakage from A's .bak.
    const scenC = createScenario(
      { name: "Harbor Renamed", content: "Fresh harbor." },
      scenariosDir,
    );
    expect(readBrainstormSession(scenC.id, scenariosDir)).toBeNull();

    const msgsC = [
      { id: "c1", role: "user" as const, content: "Fresh thread" },
    ];
    writeBrainstormSession(
      scenC.id,
      buildBrainstormSession(msgsC),
      scenariosDir,
    );
    expect(readBrainstormSession(scenB.id, scenariosDir)?.messages).toEqual(
      msgsB,
    );
    expect(readBrainstormSession(scenC.id, scenariosDir)?.messages).toEqual(
      msgsC,
    );
  });
});

describe("the isolated brainstorm/draft.json sidecar", () => {
  it("stores draft.json beside session.json without touching session.json or corrupting card listings", () => {
    const dir = tempDir();
    const created = createCharacterTemplateRecord("Draft Sidecar", dir);
    const folder = characterFolderForId(created.id, dir)!;

    const draftFile = brainstormDraftPath(folder);
    expect(dirname(draftFile)).toBe(join(folder, "brainstorm"));
    expect(basename(draftFile)).toBe("draft.json");

    expect(readBrainstormDraft(created.id, dir)).toBeNull();
    expect(readBrainstormDraft("char_nonexistent", dir)).toBeNull();

    const written = writeBrainstormDraft(created.id, "Unsent prompt", dir);
    expect(written).not.toBeNull();
    expect(written!.draft).toBe("Unsent prompt");
    expect(Number.isFinite(Date.parse(written!.draftUpdatedAt))).toBe(true);
    expect(existsSync(draftFile)).toBe(true);
    // Writing a draft must NEVER create or require session.json
    expect(existsSync(brainstormSessionPath(folder))).toBe(false);
    expect(readBrainstormSession(created.id, dir)).toBeNull();
    expect(readBrainstormDraft(created.id, dir)).toEqual(written);

    // Listings stay completely clean
    expect(listCharacterTemplates(dir).map((t) => t.id)).toEqual([created.id]);
    expect(readdirSync(folder).filter((f) => f.endsWith(".bak"))).toEqual([]);
  });

  it("persists empty string drafts (not unlinking draft.json) with strictly monotonic timestamps and tolerates corrupt JSON", async () => {
    const dir = tempDir();
    const created = createCharacterTemplateRecord("Empty Draft Semantics", dir);
    const folder = characterFolderForId(created.id, dir)!;

    const first = await writeBrainstormDraftAsync(created.id, "First text", dir);
    const cleared = await writeBrainstormDraftAsync(created.id, "", dir);

    expect(first).not.toBeNull();
    expect(cleared).not.toBeNull();
    expect(cleared!.draft).toBe("");
    expect(existsSync(brainstormDraftPath(folder))).toBe(true);
    expect(Date.parse(cleared!.draftUpdatedAt)).toBeGreaterThan(
      Date.parse(first!.draftUpdatedAt),
    );
    expect(readBrainstormDraft(created.id, dir)).toEqual(cleared);

    // Corrupt JSON on disk returns null without throwing
    writeFileSync(brainstormDraftPath(folder), "{bad json", "utf8");
    expect(readBrainstormDraft(created.id, dir)).toBeNull();
  });

  it("leaves draft.json untouched when deleteBrainstormSession clears session.json", () => {
    const dir = tempDir();
    const created = createCharacterTemplateRecord("Keep Draft On Reset", dir);
    writeBrainstormSession(created.id, buildBrainstormSession(MESSAGES), dir);
    const draft = writeBrainstormDraft(created.id, "Still typing...", dir);

    expect(deleteBrainstormSession(created.id, dir)).toBe(true);
    expect(readBrainstormSession(created.id, dir)).toBeNull();
    expect(readBrainstormDraft(created.id, dir)).toEqual(draft);
  });

  it("carries draft.json across folder rename, quarantines on delete, and never copies draft.json on duplicate (Characters & Scenarios)", () => {
    // Characters
    const charsDir = tempDir();
    const charA = createCharacterTemplateRecord("Draft Char Alpha", charsDir);
    const charDraft = writeBrainstormDraft(charA.id, "Char draft text", charsDir);
    expect(charDraft).not.toBeNull();

    // Rename character folder
    expect(
      updateCharacterTemplateRecord(charA.id, { name: "Draft Char Renamed" }, charsDir),
    ).not.toBeNull();
    expect(readBrainstormDraft(charA.id, charsDir)).toEqual(charDraft);

    // Duplicate character must start with empty/no draft
    const charDup = duplicateCharacterTemplateRecord(charA.id, charsDir)!;
    expect(charDup).not.toBeNull();
    expect(readBrainstormDraft(charDup.id, charsDir)).toBeNull();

    // Delete character quarantines folder -> read/write return null
    expect(deleteCharacterTemplateRecord(charA.id, charsDir)).toBe(true);
    expect(readBrainstormDraft(charA.id, charsDir)).toBeNull();
    expect(writeBrainstormDraft(charA.id, "Should fail", charsDir)).toBeNull();

    // Scenarios
    const scensDir = tempDir();
    const scenA = createScenario({ name: "Draft Scen Alpha", content: "World" }, scensDir);
    const scenDraft = writeBrainstormDraft(scenA.id, "Scen draft text", scensDir);
    expect(scenDraft).not.toBeNull();

    expect(updateScenario(scenA.id, { name: "Draft Scen Renamed" }, scensDir)).not.toBeNull();
    expect(readBrainstormDraft(scenA.id, scensDir)).toEqual(scenDraft);

    const scenDup = duplicateScenario(scenA.id, scensDir)!;
    expect(scenDup).not.toBeNull();
    expect(readBrainstormDraft(scenDup.id, scensDir)).toBeNull();

    expect(deleteScenario(scenA.id, scensDir)).toBe(true);
    expect(readBrainstormDraft(scenA.id, scensDir)).toBeNull();
    expect(writeBrainstormDraft(scenA.id, "Should fail", scensDir)).toBeNull();
  });

  it("serializes concurrent writeBrainstormDraftAsync calls per entity in invocation order", async () => {
    const dir = tempDir();
    const created = createCharacterTemplateRecord("Concurrent Draft", dir);

    const writes = [
      writeBrainstormDraftAsync(created.id, "one", dir),
      writeBrainstormDraftAsync(created.id, "two", dir),
      writeBrainstormDraftAsync(created.id, "", dir),
    ];
    const results = await Promise.all(writes);
    expect(results.every((r) => r !== null)).toBe(true);
    expect(Date.parse(results[1]!.draftUpdatedAt)).toBeGreaterThan(
      Date.parse(results[0]!.draftUpdatedAt),
    );
    expect(Date.parse(results[2]!.draftUpdatedAt)).toBeGreaterThan(
      Date.parse(results[1]!.draftUpdatedAt),
    );
    expect(readBrainstormDraft(created.id, dir)).toEqual(results[2]);
  });

  const runDraftRecoveryBoundaryCase = async ({
    rawJson,
    expectReadNull,
    expectGreaterThanEpoch0,
  }: {
    rawJson: string;
    expectReadNull: boolean;
    expectGreaterThanEpoch0: boolean;
  }) => {
    // Arrange
    const dir = tempDir();
    const created = createCharacterTemplateRecord("Draft Recovery", dir);
    const folder = characterFolderForId(created.id, dir)!;
    const draftFile = brainstormDraftPath(folder);
    mkdirSync(dirname(draftFile), { recursive: true });
    writeFileSync(draftFile, rawJson, "utf8");

    // Act & Assert
    if (expectReadNull) {
      expect(readBrainstormDraft(created.id, dir)).toBeNull();
    }

    const saved = await writeBrainstormDraftAsync(
      created.id,
      "recovered",
      dir,
    );
    expect(saved).not.toBeNull();
    expect(saved!.draft).toBe("recovered");
    expect(Number.isFinite(Date.parse(saved!.draftUpdatedAt))).toBe(true);
    if (expectGreaterThanEpoch0) {
      expect(Date.parse(saved!.draftUpdatedAt)).toBeGreaterThan(0);
    }
    expect(readBrainstormDraft(created.id, dir)).toEqual(saved);
  };

  it.each([
    {
      label: "empty-timestamp",
      rawJson: JSON.stringify({
        draft: "old",
        draftUpdatedAt: "",
      }),
      expectReadNull: true,
      expectGreaterThanEpoch0: false,
    },
    {
      label: "non-string-draft",
      rawJson: JSON.stringify({
        draft: 123,
        draftUpdatedAt: "2026-12-25T10:00:00.000Z",
      }),
      expectReadNull: true,
      expectGreaterThanEpoch0: false,
    },
    {
      label: "json-null-root",
      rawJson: "null",
      expectReadNull: true,
      expectGreaterThanEpoch0: false,
    },
    {
      label: "json-array-root",
      rawJson: "[]",
      expectReadNull: true,
      expectGreaterThanEpoch0: false,
    },
    {
      label: "unix-epoch-zero",
      rawJson: JSON.stringify({
        draft: "old",
        draftUpdatedAt: "1970-01-01T00:00:00.000Z",
      }),
      expectReadNull: false,
      expectGreaterThanEpoch0: true,
    },
  ])(
    "writeBrainstormDraft_MaxDateAndCorruptTimestampShapes_RecoversWithoutRangeError ($label)",
    runDraftRecoveryBoundaryCase,
  );

  it("BUG-214: writeBrainstormDraft_MaxDateAndCorruptTimestampShapes_RecoversWithoutRangeError (max-date)", async () => {
    await runDraftRecoveryBoundaryCase({
      rawJson: JSON.stringify({
        draft: "old",
        draftUpdatedAt: "+275760-09-13T00:00:00.000Z",
      }),
      expectReadNull: false,
      expectGreaterThanEpoch0: false,
    });
  });

  it("BUG-215: writeBrainstormDraft_MaxDateAndCorruptTimestampShapes_RecoversWithoutRangeError (unparseable-timestamp)", async () => {
    await runDraftRecoveryBoundaryCase({
      rawJson: JSON.stringify({
        draft: "old",
        draftUpdatedAt: "not-a-timestamp",
      }),
      expectReadNull: true,
      expectGreaterThanEpoch0: false,
    });
  });

  it("writeBrainstormDraftAsync_FrozenClockFutureSkewBurstAndCollidingDirIds_PreservesStrictMonotonicityAndZeroTmpLeaks", async () => {
    // Arrange
    const primaryDir = tempDir();
    const dirA = tempDir();
    const dirB = tempDir();

    const primary = createCharacterTemplateRecord("Primary Burst", primaryDir);
    const primaryFolder = characterFolderForId(primary.id, primaryDir)!;

    const colliding = createCharacterTemplateRecord("Colliding Draft", dirA);
    const folderA = characterFolderForId(colliding.id, dirA)!;
    const folderB = join(dirB, basename(folderA));
    cpSync(folderA, folderB, { recursive: true });
    expect(characterFolderForId(colliding.id, dirB)).toBe(folderB);

    const FIXED_NOW_MS = 1798192800000;
    const primaryDraftFile = brainstormDraftPath(primaryFolder);
    mkdirSync(dirname(primaryDraftFile), { recursive: true });
    writeFileSync(
      primaryDraftFile,
      JSON.stringify({
        draft: "skewed",
        draftUpdatedAt: new Date(FIXED_NOW_MS + 60_000).toISOString(),
      }),
      "utf8",
    );

    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(FIXED_NOW_MS);
    try {
      // Act
      const primaryWrites = Array.from({ length: 24 }, (_, i) =>
        writeBrainstormDraftAsync(
          primary.id,
          i === 23 ? "" : `burst-${i}`,
          primaryDir,
        ),
      );
      const dirAWrites = Array.from({ length: 8 }, (_, i) =>
        writeBrainstormDraftAsync(colliding.id, `dirA-${i}`, dirA),
      );
      const dirBWrites = Array.from({ length: 8 }, (_, i) =>
        writeBrainstormDraftAsync(colliding.id, `dirB-${i}`, dirB),
      );

      const [primaryResults, dirAResults, dirBResults] = await Promise.all([
        Promise.all(primaryWrites),
        Promise.all(dirAWrites),
        Promise.all(dirBWrites),
      ]);

      // Assert
      expect(primaryResults).toHaveLength(24);
      for (let i = 0; i < 24; i++) {
        const result = primaryResults[i];
        expect(result).not.toBeNull();
        expect(Date.parse(result!.draftUpdatedAt)).toBe(
          FIXED_NOW_MS + 60_001 + i,
        );
      }
      expect(readBrainstormDraft(primary.id, primaryDir)).toEqual(
        primaryResults[23],
      );
      expect(primaryResults[23]!.draft).toBe("");
      expect(readdirSync(join(primaryFolder, "brainstorm"))).toEqual([
        "draft.json",
      ]);

      expect(dirAResults).toHaveLength(8);
      expect(dirBResults).toHaveLength(8);
      for (let i = 0; i < 8; i++) {
        expect(dirAResults[i]).not.toBeNull();
        expect(dirBResults[i]).not.toBeNull();
        if (i > 0) {
          expect(Date.parse(dirAResults[i]!.draftUpdatedAt)).toBeGreaterThan(
            Date.parse(dirAResults[i - 1]!.draftUpdatedAt),
          );
          expect(Date.parse(dirBResults[i]!.draftUpdatedAt)).toBeGreaterThan(
            Date.parse(dirBResults[i - 1]!.draftUpdatedAt),
          );
        }
      }
      expect(readBrainstormDraft(colliding.id, dirA)).toEqual(dirAResults[7]);
      expect(readBrainstormDraft(colliding.id, dirA)?.draft).toBe("dirA-7");
      expect(readBrainstormDraft(colliding.id, dirB)).toEqual(dirBResults[7]);
      expect(readBrainstormDraft(colliding.id, dirB)?.draft).toBe("dirB-7");
      expect(readdirSync(join(folderA, "brainstorm"))).toEqual(["draft.json"]);
      expect(readdirSync(join(folderB, "brainstorm"))).toEqual(["draft.json"]);
    } finally {
      nowSpy.mockRestore();
    }
  });
});
