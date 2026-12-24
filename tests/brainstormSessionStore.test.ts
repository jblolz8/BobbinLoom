import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  brainstormSessionPath,
  deleteBrainstormSession,
  readBrainstormSession,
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
  duplicateScenario,
  listCharacterTemplates,
  listScenarios,
  scenarioFolderForId,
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
