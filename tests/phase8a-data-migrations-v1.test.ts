import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createInitialPlaythrough } from "../src/engine/engine";
import type { CharacterInstance, Playthrough } from "../src/schemas";
import {
  CURRENT_PLAYTHROUGH_VERSION,
  migratePlaythrough,
} from "../src/server/dataMigrations";
import { getPlaythroughRecord } from "../src/server/stores/playthroughs";
import { truncateChat } from "../src/server/turnActions";

const FIXED_TS = "2025-01-01T00:00:00.000Z";
const tempDirs: string[] = [];

function createTempDataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "bobbinloom-phase8a-mig-"));
  tempDirs.push(dir);
  return dir;
}

function makeCharacter(
  id: string,
  name: string,
  playthroughId: string,
  branchId: string,
): CharacterInstance {
  return {
    id,
    playthroughId,
    branchId,
    name,
    storyRole: "Companion",
    mood: "neutral",
    towardPlayer: "neutral",
    memorySummary: `${name} remembers the journey.`,
    conditions: [],
    flags: [],
    clothing: [],
    createdAt: FIXED_TS,
    updatedAt: FIXED_TS,
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Phase 8a v1 -> v2 playthrough data migrations", () => {
  it("migratePlaythrough_V1ToV2FlagsQuestsActiveCharactersSnapshotsAndLegacyStripping", () => {
    const buildLegacyPayload = (
      schemaVersion?: 1,
    ): Record<string, unknown> => {
      const base = createInitialPlaythrough("V1 Legacy");
      const char1 = makeCharacter("char_1", "Mira", base.id, base.branchId);
      const char2 = makeCharacter("char_2", "Kael", base.id, base.branchId);
      const payload: Record<string, unknown> = {
        ...structuredClone(base),
        characters: [char1, char2],
        worldState: [
          { id: "ws_existing", name: "Existing", description: "Keep" },
        ],
        flags: ["met_innkeeper", 42, null, ""],
        quests: [
          { id: "", name: "Find Crypt", status: "active", summary: "North gate" },
          { id: "q_custom", name: "Idle", status: "", summary: null },
          { summary: "missing name" },
          null,
        ],
        npcs: [{ id: "npc_1", name: "Guard" }],
        locationCatalog: [{ id: "loc_1", name: "Gate" }],
        locationId: "loc_1",
        snapshots: {
          msg_a1: {
            turn: 1,
            playerCharacter: structuredClone(base.playerCharacter),
            characters: [structuredClone(char1)],
            characterTemplates: [],
            inventory: [],
            memoryEvents: [],
            lorebookIds: [],
            flags: ["snap_flag"],
            quests: [
              {
                id: "q_snap",
                name: "Clear Debris",
                status: "done",
                summary: "Cleared",
              },
            ],
          },
        },
      };
      delete payload.activeCharacters;
      if (schemaVersion !== undefined) {
        payload.schemaVersion = schemaVersion;
      } else {
        delete payload.schemaVersion;
      }
      return payload;
    };

    for (const versionVariant of [1, undefined] as const) {
      const res = migratePlaythrough(buildLegacyPayload(versionVariant));

      expect(res.ok).toBe(true);
      if (!res.ok) throw new Error(res.reason);

      expect(res.migratedFrom).toBe(1);
      expect(res.data.schemaVersion).toBe(CURRENT_PLAYTHROUGH_VERSION);
      expect(res.data.schemaVersion).toBe(2);
      expect(res.data.worldState).toEqual([
        { id: "ws_existing", name: "Existing", description: "Keep" },
        { id: "ws_mig_f_1", name: "met_innkeeper", description: "" },
        { id: "ws_mig_f_2", name: "", description: "" },
        {
          id: "ws_mig_q_3",
          name: "Find Crypt [active]",
          description: "North gate",
        },
        { id: "q_custom", name: "Idle", description: "" },
      ]);
      expect(res.data.activeCharacters).toEqual(["char_1", "char_2"]);

      for (const legacyKey of [
        "flags",
        "quests",
        "npcs",
        "locationCatalog",
        "locationId",
      ]) {
        expect(legacyKey in res.data).toBe(false);
      }

      const migratedSnap = res.data.snapshots?.msg_a1;
      expect(migratedSnap).toBeDefined();
      if (!migratedSnap) throw new Error("expected migrated snapshot msg_a1");
      expect(migratedSnap.activeCharacters).toEqual(["char_1"]);
      expect(migratedSnap.worldState).toEqual([
        { id: "ws_mig_f_1", name: "snap_flag", description: "" },
        {
          id: "q_snap",
          name: "Clear Debris [done]",
          description: "Cleared",
        },
      ]);
      expect("flags" in migratedSnap).toBe(false);
      expect("quests" in migratedSnap).toBe(false);
    }

    const withExplicitEmptyActive = buildLegacyPayload(1);
    withExplicitEmptyActive.activeCharacters = [];
    const emptyActiveRes = migratePlaythrough(withExplicitEmptyActive);

    expect(emptyActiveRes.ok).toBe(true);
    if (!emptyActiveRes.ok) throw new Error(emptyActiveRes.reason);
    expect(emptyActiveRes.data.activeCharacters).toEqual([]);
  });

  it("migratePlaythrough_VersionAndPrimitiveBoundaries", () => {
    const v0Payload: Record<string, unknown> = {
      ...structuredClone(createInitialPlaythrough("V0 Boundary")),
      schemaVersion: 0,
    };
    const v0Res = migratePlaythrough(v0Payload);
    expect(v0Res.ok).toBe(false);

    const vFloatPayload: Record<string, unknown> = {
      ...structuredClone(createInitialPlaythrough("V1.5 Boundary")),
      schemaVersion: 1.5,
    };
    const vFloatRes = migratePlaythrough(vFloatPayload);
    expect(vFloatRes.ok).toBe(true);
    if (!vFloatRes.ok) throw new Error(vFloatRes.reason);
    expect(vFloatRes.migratedFrom).toBe(1);
    expect(vFloatRes.data.schemaVersion).toBe(2);

    const vFuturePayload: Record<string, unknown> = {
      ...structuredClone(createInitialPlaythrough("V3 Boundary")),
      schemaVersion: 3,
    };
    expect(migratePlaythrough(vFuturePayload)).toEqual({
      ok: false,
      reason: "newer than supported",
    });

    for (const primitive of [null, [], 42]) {
      const res = migratePlaythrough(primitive);
      expect(res.ok).toBe(false);
    }
  });

  it("dataMigrations_LegacyFlatFileStorePromotionAndTruncateSnapshotRestore", () => {
    const tempDataDir = createTempDataDir();
    const base = createInitialPlaythrough("V1 Store Promotion");
    const playthroughId = "pt_v1_store";
    const char1 = makeCharacter("char_1", "Mira", playthroughId, base.branchId);
    const char2 = makeCharacter("char_2", "Kael", playthroughId, base.branchId);

    const u1 = {
      id: "msg_u1",
      role: "user" as const,
      content: "Look around",
      turn: 1,
      createdAt: FIXED_TS,
    };
    const a1 = {
      id: "msg_a1",
      role: "assistant" as const,
      content: "The gate is quiet.",
      turn: 1,
      createdAt: FIXED_TS,
    };
    const u2 = {
      id: "msg_u2",
      role: "user" as const,
      content: "Step toward the watchtower",
      turn: 2,
      createdAt: FIXED_TS,
    };
    const a2 = {
      id: "msg_a2",
      role: "assistant" as const,
      content: "A bell rings above the street.",
      turn: 2,
      createdAt: FIXED_TS,
    };

    const legacyV1: Record<string, unknown> = {
      ...structuredClone(base),
      schemaVersion: 1,
      id: playthroughId,
      turn: 2,
      characters: [char1, char2],
      flags: ["curfew_active"],
      quests: [
        {
          id: "q_guild",
          name: "Join Guild",
          status: "active",
          summary: "Speak to Vane",
        },
      ],
      messages: [u1, a1, u2, a2],
      snapshots: {
        [a2.id]: {
          turn: 1,
          playerCharacter: structuredClone(base.playerCharacter),
          characters: [structuredClone(char1)],
          characterTemplates: [],
          inventory: [],
          memoryEvents: [],
          lorebookIds: [],
          flags: ["snap_storm"],
          quests: [
            {
              id: "q_snap",
              name: "Clear Debris",
              status: "done",
              summary: "Done",
            },
          ],
        },
      },
    };
    delete legacyV1.activeCharacters;

    const legacyFlatPath = join(tempDataDir, `${playthroughId}.json`);
    const promotedFolderPath = join(
      tempDataDir,
      playthroughId,
      `${playthroughId}.json`,
    );
    writeFileSync(legacyFlatPath, JSON.stringify(legacyV1, null, 2), "utf8");

    const loaded = getPlaythroughRecord(tempDataDir, playthroughId);
    expect(loaded).not.toBeNull();
    expect(loaded?.schemaVersion).toBe(2);
    expect(existsSync(legacyFlatPath)).toBe(false);
    expect(existsSync(promotedFolderPath)).toBe(true);

    const truncateResult = truncateChat(tempDataDir, playthroughId, u2.id);
    expect(truncateResult.ok).toBe(true);
    if (!truncateResult.ok) throw new Error(truncateResult.error);

    expect(truncateResult.state.turn).toBe(1);
    expect(truncateResult.state.activeCharacters).toEqual(["char_1"]);
    expect(truncateResult.state.worldState.map((entry) => entry.name)).toEqual([
      "snap_storm",
      "Clear Debris [done]",
    ]);

    const reloaded = getPlaythroughRecord(tempDataDir, playthroughId);
    expect(reloaded).not.toBeNull();
    expect(reloaded?.schemaVersion).toBe(2);
    expect(reloaded?.snapshots).toEqual({});
    expect(reloaded).toEqual(truncateResult.state);
  });

  it("migratePlaythrough_LargeV1PayloadStressAndRepeatedIdempotency", () => {
    const base = createInitialPlaythrough("V1 Stress");
    const characters = Array.from({ length: 25 }, (_, i) =>
      makeCharacter(`char_${i}`, `Character ${i}`, base.id, base.branchId),
    );
    const flags = Array.from({ length: 200 }, (_, i) => `flag_${i}`);
    const quests = Array.from({ length: 200 }, (_, i) => {
      const quest: Record<string, unknown> = { name: `Quest ${i}` };
      if (i % 2 === 0) quest.id = `quest_explicit_${i}`;
      if (i % 3 !== 0) quest.status = i % 2 === 0 ? "active" : "done";
      if (i % 4 !== 0) quest.summary = `Summary for quest ${i}`;
      return quest;
    });

    const snapshots: Record<string, unknown> = {};
    for (let i = 0; i < 80; i++) {
      snapshots[`msg_${i}`] = {
        turn: i + 1,
        playerCharacter: structuredClone(base.playerCharacter),
        characters: Array.from({ length: 4 }, (_, c) =>
          makeCharacter(
            `snap_${i}_char_${c}`,
            `SnapChar ${i}-${c}`,
            base.id,
            base.branchId,
          ),
        ),
        characterTemplates: [],
        inventory: [],
        memoryEvents: [],
        lorebookIds: [],
        flags: Array.from({ length: 10 }, (_, f) => `snap_${i}_flag_${f}`),
        quests: Array.from({ length: 10 }, (_, q) => {
          const quest: Record<string, unknown> = {
            name: `SnapQuest ${i}-${q}`,
          };
          if (q % 2 === 0) quest.id = `snap_${i}_q_${q}`;
          if (q % 3 === 0) quest.status = "active";
          if (q % 2 === 1) quest.summary = `Snap summary ${i}-${q}`;
          return quest;
        }),
      };
    }

    const v1Raw: Record<string, unknown> = {
      ...structuredClone(base),
      schemaVersion: 1,
      characters,
      flags,
      quests,
      npcs: [{ id: "npc_1", name: "Warden" }],
      locationCatalog: [{ id: "loc_1", name: "Keep" }],
      locationId: "loc_1",
      snapshots,
    };
    delete v1Raw.activeCharacters;

    const first = migratePlaythrough(v1Raw);
    expect(first.ok).toBe(true);
    if (!first.ok) throw new Error(first.reason);

    expect(first.migratedFrom).toBe(1);
    expect(first.data.schemaVersion).toBe(CURRENT_PLAYTHROUGH_VERSION);
    expect(first.data.worldState).toHaveLength(400);
    expect(new Set(first.data.worldState.map((entry) => entry.id)).size).toBe(
      400,
    );
    expect(first.data.activeCharacters).toHaveLength(25);

    const migratedSnapshots = Object.values(first.data.snapshots ?? {});
    expect(migratedSnapshots).toHaveLength(80);
    for (const snap of migratedSnapshots) {
      expect(snap.worldState).toHaveLength(20);
      expect(snap.activeCharacters).toHaveLength(4);
    }

    const expectedJson = JSON.stringify(first.data);
    let current: Playthrough = first.data;
    for (let run = 0; run < 50; run++) {
      const next = migratePlaythrough(current);
      expect(next.ok).toBe(true);
      if (!next.ok) throw new Error(next.reason);
      expect(next.migratedFrom).toBeUndefined();
      expect(JSON.stringify(next.data)).toBe(expectedJson);
      current = next.data;
    }
  });

  it("BUG-099: v1->v2 migration returns ok:false cleanly on non-array worldState or null characters instead of throwing TypeError (migratePlaythrough_CorruptV1WorldStateOrNullCharacters_ReturnsFailureInsteadOfThrowing)", () => {
    const makeValidV1 = (): Record<string, unknown> => ({
      ...structuredClone(createInitialPlaythrough("Corrupt V1 Base")),
      schemaVersion: 1,
    });

    const makeValidSnapV1 = (
      v1: Record<string, unknown>,
    ): Record<string, unknown> => ({
      turn: 1,
      playerCharacter: structuredClone(v1.playerCharacter),
      characters: structuredClone(v1.characters),
      characterTemplates: [],
      inventory: [],
      memoryEvents: [],
      lorebookIds: [],
    });

    const snapBase = makeValidV1();
    const corruptCases: unknown[] = [
      { ...makeValidV1(), worldState: "corrupt", flags: ["x"] },
      { ...makeValidV1(), activeCharacters: undefined, characters: [null] },
      {
        ...snapBase,
        snapshots: {
          msg_1: {
            ...makeValidSnapV1(snapBase),
            activeCharacters: undefined,
            characters: [null],
          },
        },
      },
    ];

    for (const corrupt of corruptCases) {
      let res: ReturnType<typeof migratePlaythrough> | undefined;
      expect(() => {
        res = migratePlaythrough(corrupt);
      }).not.toThrow();
      expect(res).toEqual({
        ok: false,
        reason: expect.any(String),
      });
    }
  });
});
