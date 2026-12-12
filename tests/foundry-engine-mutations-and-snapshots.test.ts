import { describe, expect, it } from "vitest";
import { ITEMS } from "../src/engine/demoData";
import {
  createBlankPlaythrough,
  createInitialPlaythrough,
  restoreSnapshotState,
  takeTurnSnapshot,
} from "../src/engine/playthroughFactory";
import { applyStatePatch } from "../src/engine/stateMutations";
import type { Playthrough } from "../src/schemas";

const GENERATED_ID_RE = /^(play|branch|inst|ws|mem)_[0-9a-z-]+$/i;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function normalizeIdValue(
  value: string,
  idMap: Map<string, string>,
  counters: Record<string, number>,
): string {
  const match = GENERATED_ID_RE.exec(value);
  if (!match) return value;
  const existing = idMap.get(value);
  if (existing) return existing;
  const prefix = match[1].toLowerCase();
  const nextNum = counters[prefix] ?? 0;
  counters[prefix] = nextNum + 1;
  const replacement = `${prefix}_${nextNum}`;
  idMap.set(value, replacement);
  return replacement;
}

function normalizePlaythrough(pt: Playthrough): unknown {
  const idMap = new Map<string, string>();
  const counters: Record<string, number> = {};

  const visit = (node: unknown, keyName?: string): unknown => {
    if (
      (keyName === "createdAt" || keyName === "updatedAt") &&
      typeof node === "string"
    ) {
      return "<timestamp>";
    }
    if (typeof node === "string") {
      return normalizeIdValue(node, idMap, counters);
    }
    if (Array.isArray(node)) {
      return node.map((item) => visit(item));
    }
    if (node !== null && typeof node === "object") {
      const out: Record<string, unknown> = {};
      for (const [key, val] of Object.entries(node)) {
        out[key] = visit(val, key);
      }
      return out;
    }
    return node;
  };

  return visit(pt);
}

interface SoakCheckpoint {
  ref: Playthrough;
  frozen: Playthrough;
}

interface SoakStepCounts {
  applied: number;
  rejected: number;
  warnings: number;
}

interface SoakResult {
  finalState: Playthrough;
  checkpoints: SoakCheckpoint[];
  stepCounts: SoakStepCounts[];
}

function runSoak(seed: number): SoakResult {
  const rng = mulberry32(seed);
  const nextInt = (maxExclusive: number): number =>
    Math.floor(rng() * maxExclusive);
  const pick = <T>(arr: readonly T[]): T => arr[nextInt(arr.length)];

  let current = createInitialPlaythrough("Soak");
  current.itemCatalog = structuredClone(ITEMS);
  current.inventory = [{ itemId: "potion", quantity: 2 }];
  current.snapshots = {};

  const checkpoints: SoakCheckpoint[] = [];
  const stepCounts: SoakStepCounts[] = [];

  const moods = ["calm", "guarded", "curious", "tense"] as const;
  const attitudes = ["neutral", "friendly", "wary", "trusting"] as const;
  const charConditions = ["tired", "alert", "chilled", "focused"] as const;
  const charFlags = [
    "met_player",
    "shared_camp",
    "holds_clue",
    "on_watch",
  ] as const;
  const charClothingSlots = [
    "Head",
    "Torso",
    "Hands",
    "Feet",
    "Cloak",
  ] as const;
  const playerClothingSlots = ["Head", "Torso", "Hands", "Feet"] as const;
  const playerConditions = ["energized", "winded", "soaked", "sharp"] as const;
  const playerFlags = [
    "explored_gate",
    "spoke_mira",
    "heard_rumor",
    "found_cache",
  ] as const;
  const storyRoles = ["Scout", "Merchant", "Bard"] as const;
  const itemTypes = ["consumable", "misc", "key item"] as const;
  const memoryTypes = ["event", "dialogue", "discovery"] as const;

  for (let step = 0; step < 300; step++) {
    let patch: unknown;

    if (step % 29 === 14) {
      patch = {
        worldStateAdd: [`Valid Mist ${step}`],
        inventoryAdd: "not-an-array",
      };
    } else if (step % 31 === 17) {
      patch = JSON.parse(
        '{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}},"worldStateAdd":["ProtoProbe"]}',
      );
    } else {
      const catalog = current.itemCatalog ?? ITEMS;
      const op = nextInt(14);

      switch (op) {
        case 0: {
          const item = pick(catalog);
          patch = {
            inventoryAdd: [{ itemId: item.id, quantity: 1 + nextInt(3) }],
          };
          break;
        }
        case 1: {
          if (current.inventory.length > 0) {
            const inv = pick(current.inventory);
            patch = {
              inventoryRemove: [
                { itemId: inv.itemId, quantity: 1 + nextInt(3) },
              ],
            };
          } else {
            patch = {
              inventoryAdd: [{ itemId: ITEMS[0].id, quantity: 1 }],
            };
          }
          break;
        }
        case 2: {
          if (catalog.length < 20) {
            patch = {
              itemAdd: [
                {
                  id: `soak_item_${step}`,
                  name: `Soak Item ${step}`,
                  type: pick(itemTypes),
                  description: `Generated item ${step}`,
                  quantity: 1 + nextInt(3),
                },
              ],
            };
          } else {
            const existing = pick(catalog);
            patch = {
              itemUpdate: [
                {
                  itemId: existing.id,
                  description: `Refreshed item ${step}`,
                },
              ],
            };
          }
          break;
        }
        case 3: {
          const existing = pick(catalog);
          patch = {
            itemUpdate: [
              {
                itemId: existing.id,
                description: `Updated desc ${step}`,
              },
            ],
          };
          break;
        }
        case 4: {
          patch = {
            worldStateAdd:
              nextInt(2) === 0
                ? [`Realm_${step}`]
                : [
                    {
                      name: `Realm_${step}`,
                      description: `State description ${step}`,
                    },
                  ],
          };
          break;
        }
        case 5: {
          if (current.worldState.length > 0) {
            const last = current.worldState[current.worldState.length - 1];
            patch = {
              worldStateUpdate: [
                { id: last.name, description: `Revised_${step}` },
              ],
              ...(current.worldState.length > 5
                ? { worldStateRemove: [current.worldState[0].name] }
                : {}),
            };
          } else {
            patch = { worldStateAdd: [`FallbackState_${step}`] };
          }
          break;
        }
        case 6: {
          const target = pick(current.characters);
          patch = {
            characterMood: [{ characterId: target.name, mood: pick(moods) }],
            characterTowardPlayer: [
              { characterId: target.name, towardPlayer: pick(attitudes) },
            ],
          };
          break;
        }
        case 7: {
          const target = pick(current.characters);
          patch = {
            characterConditionsAdd: [
              {
                characterId: target.name,
                conditions: [pick(charConditions)],
              },
            ],
            ...(target.conditions.length > 0
              ? {
                  characterConditionsRemove: [
                    {
                      characterId: target.name,
                      conditions: [pick(target.conditions)],
                    },
                  ],
                }
              : {}),
          };
          break;
        }
        case 8: {
          const target = pick(current.characters);
          patch = {
            characterFlagsAdd: [
              { characterId: target.name, flags: [pick(charFlags)] },
            ],
            ...(target.flags.length > 0
              ? {
                  characterFlagsRemove: [
                    {
                      characterId: target.name,
                      flags: [pick(target.flags)],
                    },
                  ],
                }
              : {}),
          };
          break;
        }
        case 9: {
          const target = pick(current.characters);
          patch = {
            characterClothingAdd: [
              {
                characterId: target.name,
                items: [
                  { slot: pick(charClothingSlots), name: `Char Garb ${step}` },
                ],
              },
            ],
            ...(target.clothing.length > 1
              ? {
                  characterClothingRemove: [
                    {
                      characterId: target.name,
                      slots: [pick(target.clothing).slot],
                    },
                  ],
                }
              : {}),
          };
          break;
        }
        case 10: {
          if (current.characters.length < 8 && nextInt(3) === 0) {
            patch = {
              characterAddSimple: [
                {
                  name: `Traveler_${step}`,
                  description: `Travels road ${step}`,
                  storyRole: pick(storyRoles),
                },
              ],
            };
          } else {
            const target = pick(current.characters);
            const isActive = current.activeCharacters.includes(target.id);
            if (isActive && current.activeCharacters.length > 1) {
              patch = { characterExitScene: [target.name] };
            } else if (!isActive) {
              patch = { characterEnterScene: [target.name] };
            } else {
              patch = {
                characterMood: [
                  { characterId: target.name, mood: pick(moods) },
                ],
              };
            }
          }
          break;
        }
        case 11: {
          patch = {
            playerConditionsAdd: [pick(playerConditions)],
            ...(current.playerCharacter.conditions.length > 0
              ? {
                  playerConditionsRemove: [
                    pick(current.playerCharacter.conditions),
                  ],
                }
              : {}),
          };
          break;
        }
        case 12: {
          patch = {
            playerFlagsAdd: [pick(playerFlags)],
            ...(current.playerCharacter.flags.length > 0
              ? { playerFlagsRemove: [pick(current.playerCharacter.flags)] }
              : {}),
          };
          break;
        }
        default: {
          const includeCharRef =
            current.characters.length > 0 && nextInt(2) === 0;
          patch = {
            playerClothingAdd: [
              {
                slot: pick(playerClothingSlots),
                name: `Player Gear ${step}`,
              },
            ],
            memoryEvents: [
              {
                type: pick(memoryTypes),
                summary: `Step ${step} note`,
                importance: 1 + nextInt(5),
                tags: ["soak"],
                ...(includeCharRef
                  ? { characterInstanceId: pick(current.characters).name }
                  : {}),
              },
            ],
          };
          break;
        }
      }
    }

    const res = applyStatePatch(current, patch);
    current = res.state;
    stepCounts.push({
      applied: res.applied.length,
      rejected: res.rejected.length,
      warnings: res.warnings.length,
    });

    for (const inv of current.inventory) {
      expect(Number.isFinite(inv.quantity)).toBe(true);
      expect(Number.isInteger(inv.quantity)).toBe(true);
      expect(inv.quantity).toBeGreaterThanOrEqual(1);
    }

    const inventoryIds = current.inventory.map((inv) => inv.itemId);
    expect(new Set(inventoryIds).size).toBe(inventoryIds.length);

    const catalogIds = (current.itemCatalog ?? []).map((item) => item.id);
    expect(new Set(catalogIds).size).toBe(catalogIds.length);

    const playerSlots = current.playerCharacter.clothing.map((item) =>
      item.slot.toLowerCase(),
    );
    expect(new Set(playerSlots).size).toBe(playerSlots.length);

    for (const character of current.characters) {
      const charSlots = character.clothing.map((item) =>
        item.slot.toLowerCase(),
      );
      expect(new Set(charSlots).size).toBe(charSlots.length);
    }

    if ((step + 1) % 30 === 0) {
      checkpoints.push({
        ref: current,
        frozen: structuredClone(current),
      });
    }
  }

  return { finalState: current, checkpoints, stepCounts };
}

type QuantityBoundaryRow = {
  op: "inventoryAdd" | "inventoryRemove";
  quantity: number;
  presentInitially: boolean;
  label: string;
};

const NON_FINITE_QUANTITY_ROWS: QuantityBoundaryRow[] = [
  {
    op: "inventoryAdd",
    quantity: Number.NaN,
    presentInitially: true,
    label: "NaN",
  },
  {
    op: "inventoryAdd",
    quantity: Number.POSITIVE_INFINITY,
    presentInitially: true,
    label: "Infinity",
  },
  {
    op: "inventoryRemove",
    quantity: Number.NaN,
    presentInitially: true,
    label: "NaN",
  },
];

const NON_POSITIVE_OR_FRACTIONAL_QUANTITY_ROWS: QuantityBoundaryRow[] = [
  { op: "inventoryAdd", quantity: 0, presentInitially: true, label: "0" },
  { op: "inventoryAdd", quantity: -0, presentInitially: true, label: "-0" },
  { op: "inventoryAdd", quantity: -3, presentInitially: true, label: "-3" },
  { op: "inventoryAdd", quantity: 1.5, presentInitially: true, label: "1.5" },
  { op: "inventoryAdd", quantity: -2, presentInitially: false, label: "-2" },
  { op: "inventoryRemove", quantity: 0, presentInitially: true, label: "0" },
  { op: "inventoryRemove", quantity: -5, presentInitially: true, label: "-5" },
  {
    op: "inventoryRemove",
    quantity: 1.5,
    presentInitially: true,
    label: "1.5",
  },
];

describe("foundry engine mutations and snapshots", () => {
  it("applyStatePatch_legacyUndefinedItemCatalog_preservesStarterItemsAndRejectsDuplicateIds", () => {
    const legacyPt = createInitialPlaythrough("Legacy Catalog");
    delete legacyPt.itemCatalog;
    const before = structuredClone(legacyPt);

    const noop = applyStatePatch(legacyPt, {});
    expect(noop.applied).toEqual([]);
    expect(noop.rejected).toEqual([]);
    expect(noop.warnings).toEqual([]);
    expect(legacyPt).toEqual(before);

    const res = applyStatePatch(legacyPt, {
      itemAdd: [
        {
          id: "silver_key",
          name: "Silver Key",
          type: "key item",
          description: "Opens vault",
          quantity: 1,
          stackable: false,
        },
        {
          id: ITEMS[0].id,
          name: "Shadow Potion",
          type: "consumable",
          description: "Dup",
          quantity: 1,
        },
      ],
      itemUpdate: [
        {
          itemId: ITEMS[1].id,
          description: "Updated map notes",
        },
      ],
    });

    const catalogIds = res.state.itemCatalog?.map((item) => item.id) ?? [];
    expect(catalogIds).toContain("silver_key");
    for (const starter of ITEMS) {
      expect(catalogIds).toContain(starter.id);
    }
    expect(
      res.state.inventory.find((entry) => entry.itemId === "silver_key")
        ?.quantity,
    ).toBe(1);
    expect(res.rejected).toContain("item already exists: potion");
    expect(
      res.state.itemCatalog?.find((item) => item.id === ITEMS[1].id)
        ?.description,
    ).toBe("Updated map notes");

    const initialPotionQty =
      legacyPt.inventory.find((entry) => entry.itemId === ITEMS[0].id)
        ?.quantity ?? 0;
    const followUp = applyStatePatch(res.state, {
      inventoryAdd: [{ itemId: ITEMS[0].id, quantity: 1 }],
    });
    expect(followUp.rejected).toEqual([]);
    expect(
      followUp.state.inventory.find((entry) => entry.itemId === ITEMS[0].id)
        ?.quantity,
    ).toBe(initialPotionQty + 1);

    const blankPt = createBlankPlaythrough("Blank Catalog");
    expect(blankPt.itemCatalog).toEqual([]);
    const blankRes = applyStatePatch(blankPt, {
      itemAdd: [
        {
          id: "silver_key",
          name: "Silver Key",
          type: "key item",
          description: "Opens vault",
          quantity: 1,
        },
      ],
    });
    expect(blankRes.rejected).toEqual([]);
    expect(blankRes.state.itemCatalog?.map((item) => item.id)).toEqual([
      "silver_key",
    ]);
  });

  it.each(NON_FINITE_QUANTITY_ROWS)(
    "applyStatePatch_inventoryQuantityBoundaries_rejectsNonFinite ($op quantity=$label present=$presentInitially)",
    ({ op, quantity, presentInitially }) => {
      const pt = createInitialPlaythrough("Qty Boundary");
      pt.itemCatalog = structuredClone(ITEMS);
      pt.inventory = presentInitially
        ? [{ itemId: "potion", quantity: 2 }]
        : [];
      const expectedInventory = structuredClone(pt.inventory);

      const res = applyStatePatch(pt, {
        [op]: [{ itemId: "potion", quantity }],
      });

      expect(res.rejected.length).toBeGreaterThan(0);
      expect(res.applied).toEqual([]);
      expect(res.state.inventory).toEqual(expectedInventory);
    },
  );

  it.each(NON_POSITIVE_OR_FRACTIONAL_QUANTITY_ROWS)(
    "applyStatePatch_inventoryQuantityBoundaries_rejectsNonPositiveAndFractional ($op quantity=$label present=$presentInitially)",
    ({ op, quantity, presentInitially }) => {
      const pt = createInitialPlaythrough("Qty Boundary");
      pt.itemCatalog = structuredClone(ITEMS);
      pt.inventory = presentInitially
        ? [{ itemId: "potion", quantity: 2 }]
        : [];
      const expectedInventory = structuredClone(pt.inventory);

      const res = applyStatePatch(pt, {
        [op]: [{ itemId: "potion", quantity }],
      });

      expect(res.rejected.length).toBeGreaterThan(0);
      expect(res.applied).toEqual([]);
      expect(res.state.inventory).toEqual(expectedInventory);
    },
  );

  it("applyStatePatch_playerClothingSlotCasing_deduplicatesCaseInsensitivelyLikeCharacters", () => {
    const pt = createInitialPlaythrough("Clothing Casing");
    pt.playerCharacter.clothing = [{ slot: "Head", name: "Wool Cap" }];

    const afterAdd = applyStatePatch(pt, {
      playerClothingAdd: [{ slot: "head", name: "Iron Helm" }],
    });
    expect(afterAdd.rejected).toEqual([]);
    expect(afterAdd.state.playerCharacter.clothing).toHaveLength(1);
    expect(afterAdd.state.playerCharacter.clothing[0]?.name).toBe("Iron Helm");

    const afterSetState = applyStatePatch(afterAdd.state, {
      playerClothingSetState: [{ slot: "HEAD", state: "dented" }],
    });
    expect(afterSetState.rejected).toEqual([]);
    expect(afterSetState.state.playerCharacter.clothing).toHaveLength(1);
    expect(afterSetState.state.playerCharacter.clothing[0]?.state).toBe(
      "dented",
    );

    const afterRemove = applyStatePatch(afterSetState.state, {
      playerClothingRemove: [{ slot: "HeAd" }],
    });
    expect(afterRemove.rejected).toEqual([]);
    expect(afterRemove.state.playerCharacter.clothing).toHaveLength(0);
  });

  it("applyStatePatch_seeded300StepSoak_preservesInvariantsPrototypeSafetyAndDeterminism", () => {
    const protoPropsBefore = Object.getOwnPropertyNames(Object.prototype)
      .slice()
      .sort();

    const runA = runSoak(0x57a7e300);
    const runB = runSoak(0x57a7e300);

    expect(runA.checkpoints).toHaveLength(10);
    for (const checkpoint of runA.checkpoints) {
      expect(checkpoint.ref).toEqual(checkpoint.frozen);
      expect(JSON.stringify(checkpoint.ref)).toBe(
        JSON.stringify(checkpoint.frozen),
      );
    }
    for (const checkpoint of runB.checkpoints) {
      expect(checkpoint.ref).toEqual(checkpoint.frozen);
      expect(JSON.stringify(checkpoint.ref)).toBe(
        JSON.stringify(checkpoint.frozen),
      );
    }

    expect(runA.stepCounts).toHaveLength(300);
    expect(runA.stepCounts).toEqual(runB.stepCounts);
    expect(normalizePlaythrough(runA.finalState)).toEqual(
      normalizePlaythrough(runB.finalState),
    );

    expect(Object.getOwnPropertyNames(Object.prototype).slice().sort()).toEqual(
      protoPropsBefore,
    );
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("restoreSnapshotState_detachedLorebooks_prunesStaleTimingStatesAgainstLiveLorebookIds", () => {
    const pt = createInitialPlaythrough("Timing Prune");
    pt.lorebookIds = ["lb_keep", "lb_detach"];
    pt.lorebookTimingStates = {
      "lb_keep:1": {
        lastActivatedAt: 1,
        stickyCount: 2,
        cooldownRemaining: 0,
        delayRemaining: 0,
      },
      "lb_detach:2": {
        lastActivatedAt: 1,
        stickyCount: 1,
        cooldownRemaining: 3,
        delayRemaining: 0,
      },
      "10": {
        lastActivatedAt: 1,
        stickyCount: 1,
        cooldownRemaining: 0,
        delayRemaining: 0,
      },
    };

    const snap = takeTurnSnapshot(pt);

    const partialTarget = structuredClone(pt);
    partialTarget.lorebookIds = ["lb_keep"];
    delete partialTarget.lorebookTimingStates?.["lb_detach:2"];
    restoreSnapshotState(partialTarget, snap);
    expect(snap.lorebookTimingStates?.["lb_keep:1"]).toBeDefined();
    if (snap.lorebookTimingStates?.["lb_keep:1"]) {
      snap.lorebookTimingStates["lb_keep:1"].stickyCount = 99;
    }

    expect(partialTarget.lorebookIds).toEqual(["lb_keep"]);
    expect(partialTarget.lorebookTimingStates).toBeDefined();
    expect(partialTarget.lorebookTimingStates?.["lb_keep:1"]?.stickyCount).toBe(
      2,
    );
    expect(partialTarget.lorebookTimingStates?.["10"]).toBeDefined();
    expect(
      Object.hasOwn(partialTarget.lorebookTimingStates ?? {}, "lb_detach:2"),
    ).toBe(false);

    const emptyTarget = structuredClone(pt);
    emptyTarget.lorebookIds = [];
    emptyTarget.lorebookTimingStates = undefined;
    restoreSnapshotState(emptyTarget, snap);

    expect(emptyTarget.lorebookIds).toEqual([]);
    expect(emptyTarget.lorebookTimingStates).toBeUndefined();
  });
});
