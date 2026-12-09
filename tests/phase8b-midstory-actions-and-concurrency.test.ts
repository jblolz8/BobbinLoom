import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { DEMO_TEMPLATE, ITEMS } from "../src/engine/demoData";
import {
  createInitialPlaythrough,
  takeTurnSnapshot,
} from "../src/engine/playthroughFactory";
import {
  type CharacterInstance,
  type CharacterTemplate,
  InventoryActionSchema,
  type Item,
  type Playthrough,
} from "../src/schemas";
import { saveImageBytes } from "../src/server/imageStore";
import {
  addCharacterFromLibraryAction,
  inventoryAction,
} from "../src/server/midStoryActions";
import {
  MockProvider,
  type ProviderTurn,
  type TurnProvider,
} from "../src/server/provider";
import type { ProviderManager } from "../src/server/providerManager";
import { characterRoutes } from "../src/server/routes/characters";
import { imageRoutes } from "../src/server/routes/images";
import { playthroughRoutes } from "../src/server/routes/playthroughs";
import { turnRoutes } from "../src/server/routes/turns";
import {
  activeLockCount,
  createBlankPlaythroughRecord,
  createCharacterTemplateRecord,
  createPlaythroughRecord,
  getPlaythroughRecord,
  mutatePlaythroughAsync,
  playthroughImagesDir,
  saveCharacterTemplateRecord,
  updatePlaythroughRecord,
} from "../src/server/store";
import {
  hasConcurrentGameplayStateConflict,
  retryAssistantTurn,
  truncateChat,
} from "../src/server/turnActions";

const tempDirs: string[] = [];
const openApps: FastifyInstance[] = [];

function makeTempDir(prefix = "bl-midstory-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (openApps.length) {
    const app = openApps.pop();
    if (app) await app.close();
  }
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
};

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeControlledProvider(
  overrides: Partial<TurnProvider> = {},
): TurnProvider {
  const base = new MockProvider();
  return {
    generateTurn: (input, state, choicesEnabled, promptConfig, signal) =>
      base.generateTurn(input, state, choicesEnabled, promptConfig, signal),
    generateScenarioSeed: (preferences, lorebookIds, signal, format) =>
      base.generateScenarioSeed(preferences, lorebookIds, signal, format),
    summarizeChapter: (transcript, signal) =>
      base.summarizeChapter(transcript, signal),
    compactStorySoFar: (input, signal) => base.compactStorySoFar(input, signal),
    embedTexts: (texts, signal) => base.embedTexts(texts, signal),
    generateCharacterSheet: (npc, storyContext, signal, format) =>
      base.generateCharacterSheet(npc, storyContext, signal, format),
    refineCharacterSheet: (
      currentContent,
      originalCardContent,
      feedback,
      storyContext,
      signal,
      format,
    ) =>
      base.refineCharacterSheet(
        currentContent,
        originalCardContent,
        feedback,
        storyContext,
        signal,
        format,
      ),
    reformatCharacterSheet: (currentContent, format, signal, feedback) =>
      base.reformatCharacterSheet(currentContent, format, signal, feedback),
    suggestCharacterTags: (character, libraryTags, signal) =>
      base.suggestCharacterTags(character, libraryTags, signal),
    suggestPlaythroughTags: (playthrough, signal) =>
      base.suggestPlaythroughTags(playthrough, signal),
    brainstormCharacter: (input, signal) =>
      base.brainstormCharacter(input, signal),
    generateNewCharacter: (input, signal) =>
      base.generateNewCharacter(input, signal),
    ...overrides,
  };
}

function makeStubManager(provider: TurnProvider): ProviderManager {
  const stub = {
    getProvider: () => provider,
    getContextWindow: () => 65536,
    getMaxTokens: () => 1200,
    characterTextProviderId: () => null,
    chapterTextProviderId: () => null,
    generationTextProviderId: () => null,
    tagTextProviderId: () => null,
    getTagProvider: () => provider,
    getEmbeddingProvider: () => null,
    activeEmbeddingModel: () => null,
  };
  return stub as unknown as ProviderManager;
}

function makeIsolatedDirs(rootDir: string) {
  const dataDir = join(rootDir, "playthroughs");
  const imagesDir = join(rootDir, "images");
  const charactersDir = join(rootDir, "characters");
  const settingsDir = join(rootDir, "settings");
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(imagesDir, { recursive: true });
  mkdirSync(charactersDir, { recursive: true });
  mkdirSync(settingsDir, { recursive: true });
  return { dataDir, imagesDir, charactersDir, settingsDir };
}

async function createTestApp(rootDir: string, provider: TurnProvider) {
  const { dataDir, imagesDir, charactersDir, settingsDir } =
    makeIsolatedDirs(rootDir);
  const manager = makeStubManager(provider);
  const app = Fastify();
  openApps.push(app);
  await app.register(turnRoutes, { dataDir, settingsDir, manager });
  await app.register(playthroughRoutes, {
    dataDir,
    imagesDir,
    charactersDir,
    settingsDir,
    manager,
  });
  await app.register(characterRoutes, {
    dataDir,
    charactersDir,
    settingsDir,
    providerManager: manager,
  });
  await app.register(imageRoutes, {
    dataDir,
    imagesDir,
    charactersDir,
    settingsDir,
    manager,
  });
  await app.ready();
  return { app, dataDir, imagesDir, charactersDir, settingsDir };
}

function makeCharacterInstance(
  id: string,
  name: string,
  playthroughId: string,
  branchId: string,
  templateId?: string,
): CharacterInstance {
  const now = "2026-01-01T00:00:00.000Z";
  return {
    id,
    ...(templateId ? { templateId } : {}),
    playthroughId,
    branchId,
    name,
    storyRole: "Companion",
    mood: "neutral",
    towardPlayer: "neutral",
    memorySummary: `${name} memory`,
    conditions: [],
    flags: [],
    clothing: [],
    createdAt: now,
    updatedAt: now,
  };
}

function seedThirtyCharacters(pt: Playthrough): void {
  const templates: CharacterTemplate[] = [];
  const characters: CharacterInstance[] = [];
  for (let i = 0; i < 30; i += 1) {
    const tplId = `tpl_scale_${i}`;
    const tpl: CharacterTemplate = {
      ...structuredClone(DEMO_TEMPLATE),
      id: tplId,
      name: `Cast Member ${i}`,
    };
    templates.push(tpl);
    characters.push(
      makeCharacterInstance(`inst_scale_${i}`, tpl.name, pt.id, pt.branchId, tplId),
    );
  }
  pt.characterTemplates = templates;
  pt.characters = characters;
  pt.activeCharacters = characters.map((c) => c.id);
}

describe("Phase 8B mid-story actions & turn-commit concurrency", () => {
  it("inventoryAction_crudValidationCatalogClampingPruningAndSnapshotImmutability", async () => {
    const itemsBefore = structuredClone(ITEMS);
    const rootDir = makeTempDir();
    const { app, dataDir, imagesDir } = await createTestApp(
      rootDir,
      makeControlledProvider(),
    );
    const now = "2026-01-01T00:00:00.000Z";

    // 1. Legacy record (itemCatalog: undefined)
    const ptLegacy = createPlaythroughRecord(dataDir, "Legacy Save");
    delete ptLegacy.itemCatalog;
    ptLegacy.inventory = [{ itemId: "potion", quantity: 2 }];
    ptLegacy.turn = 1;
    ptLegacy.messages = [
      {
        id: "msg_legacy_1",
        role: "assistant",
        content: "Legacy opening scene.",
        turn: 1,
        createdAt: now,
      },
    ];
    ptLegacy.snapshots = { msg_legacy_1: takeTurnSnapshot(ptLegacy) };
    updatePlaythroughRecord(dataDir, ptLegacy);
    const legacySnapClone = structuredClone(ptLegacy.snapshots.msg_legacy_1);

    // 2. Blank record (itemCatalog: [], inventory: [])
    const ptBlank = createBlankPlaythroughRecord(dataDir, "Blank Save");
    expect(ptBlank.itemCatalog).toEqual([]);
    expect(ptBlank.inventory).toEqual([]);

    // 3. Default record (starter ITEMS cloned) with seeded historical snapshot
    const ptDefault = createPlaythroughRecord(dataDir, "Default Save");
    ptDefault.turn = 1;
    ptDefault.messages = [
      {
        id: "msg_u1",
        role: "user",
        content: "Check supplies.",
        turn: 1,
        createdAt: now,
      },
      {
        id: "msg_1",
        role: "assistant",
        content: "You inspect your pack.",
        turn: 1,
        createdAt: now,
      },
    ];
    ptDefault.snapshots = { msg_1: takeTurnSnapshot(ptDefault) };
    updatePlaythroughRecord(dataDir, ptDefault);
    const defaultSnapClone = structuredClone(ptDefault.snapshots.msg_1);

    // Direct inventoryAction on ptBlank: clean catalog, non-stackable clamping, pruning
    const blankAdd = await inventoryAction(dataDir, ptBlank.id, {
      action: "add",
      name: "Brass Key",
      type: "key",
      stackable: false,
      quantity: 5,
    });
    expect(blankAdd.ok).toBe(true);
    if (blankAdd.ok) {
      expect(blankAdd.state.itemCatalog).toHaveLength(1);
      expect(blankAdd.state.itemCatalog?.[0]).toEqual({
        id: "item_brass_key",
        name: "Brass Key",
        type: "key",
        description: "",
        stackable: false,
      });
      expect(blankAdd.state.inventory).toEqual([
        { itemId: "item_brass_key", quantity: 1 },
      ]);
    }
    const blankRemove = await inventoryAction(dataDir, ptBlank.id, {
      action: "remove",
      itemId: "item_brass_key",
    });
    expect(blankRemove.ok).toBe(true);
    if (blankRemove.ok) {
      expect(blankRemove.state.inventory).toEqual([]);
      expect(blankRemove.state.itemCatalog).toEqual([]);
    }

    // Direct inventoryAction on ptLegacy: hydrates starter ITEMS + item_rope
    const legacyAdd = await inventoryAction(dataDir, ptLegacy.id, {
      action: "add",
      name: "Rope",
      quantity: 2,
    });
    expect(legacyAdd.ok).toBe(true);
    if (legacyAdd.ok) {
      expect(legacyAdd.state.itemCatalog?.map((i) => i.id)).toEqual([
        ...ITEMS.map((i) => i.id),
        "item_rope",
      ]);
      expect(legacyAdd.state.inventory).toEqual([
        { itemId: "potion", quantity: 2 },
        { itemId: "item_rope", quantity: 2 },
      ]);
      expect(legacyAdd.state.snapshots?.msg_legacy_1).toEqual(legacySnapClone);
    }

    // Slug fallback chain on ptDefault: "🧪", "???", "---"
    const slug1 = await inventoryAction(dataDir, ptDefault.id, {
      action: "add",
      name: "🧪",
    });
    const slug2 = await inventoryAction(dataDir, ptDefault.id, {
      action: "add",
      name: "???",
    });
    const slug3 = await inventoryAction(dataDir, ptDefault.id, {
      action: "add",
      name: "---",
    });
    expect(slug1.ok && slug2.ok && slug3.ok).toBe(true);
    if (slug3.ok) {
      expect(slug3.state.inventory.map((r) => r.itemId)).toEqual([
        "potion",
        "town_map",
        "item_custom",
        "item_custom_2",
        "item_custom_3",
      ]);
    }

    // Direct validation & atomicity
    expect(
      InventoryActionSchema.safeParse({ action: "add", name: "   " }).success,
    ).toBe(false);
    const nanRes = await inventoryAction(dataDir, ptDefault.id, {
      action: "add",
      name: "NaN Item",
      quantity: Number.NaN,
    });
    expect(nanRes).toEqual({
      ok: false,
      status: 400,
      error: "Quantity must be at least 1",
    });
    const infRes = await inventoryAction(dataDir, ptDefault.id, {
      action: "add",
      name: "Inf Item",
      quantity: Number.POSITIVE_INFINITY,
    });
    expect(infRes).toEqual({
      ok: false,
      status: 400,
      error: "Quantity must be at least 1",
    });
    const zeroRes = await inventoryAction(dataDir, ptDefault.id, {
      action: "add",
      name: "Zero Item",
      quantity: 0,
    });
    expect(zeroRes).toEqual({
      ok: false,
      status: 400,
      error: "Quantity must be at least 1",
    });

    const partialFailEdit = await inventoryAction(dataDir, ptDefault.id, {
      action: "edit",
      itemId: "potion",
      quantity: 9,
      name: "   ",
    });
    expect(partialFailEdit).toEqual({
      ok: false,
      status: 400,
      error: "Item name cannot be empty",
    });
    const afterFailedEdit = getPlaythroughRecord(dataDir, ptDefault.id);
    expect(
      afterFailedEdit?.inventory.find((r) => r.itemId === "potion")?.quantity,
    ).toBe(1);

    // HTTP POST /api/playthroughs/:id/inventory-action validation rows -> 400
    const invalidPayloads: Record<string, unknown>[] = [
      { action: "add", name: "   " },
      { action: "add", name: "Zero", quantity: 0 },
      { action: "add", name: "Negative", quantity: -1 },
      { action: "add", name: "Decimal", quantity: 1.5 },
      { action: "add", name: "OverCap", quantity: 1_000_000 },
      { action: "edit", itemId: "", name: "Renamed" },
      { action: "edit", itemId: "potion", name: "   " },
    ];
    for (const payload of invalidPayloads) {
      const badRes = await app.inject({
        method: "POST",
        url: `/api/playthroughs/${ptDefault.id}/inventory-action`,
        payload,
      });
      expect(badRes.statusCode).toBe(400);
    }

    // Valid max quantity 999_999 -> 200
    const maxQtyRes = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${ptDefault.id}/inventory-action`,
      payload: {
        action: "add",
        name: "Gold Coin",
        stackable: true,
        quantity: 999_999,
      },
    });
    expect(maxQtyRes.statusCode).toBe(200);
    expect(
      (maxQtyRes.json() as Playthrough).inventory.find(
        (r) => r.itemId === "item_gold_coin",
      )?.quantity,
    ).toBe(999_999);

    // Add "Healing Herb" (stackable: true, quantity: 3), toggle stackable: false without quantity -> clamps to 1
    const herbAddRes = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${ptDefault.id}/inventory-action`,
      payload: {
        action: "add",
        name: "Healing Herb",
        stackable: true,
        quantity: 3,
      },
    });
    expect(herbAddRes.statusCode).toBe(200);
    expect(
      (herbAddRes.json() as Playthrough).inventory.find(
        (r) => r.itemId === "item_healing_herb",
      )?.quantity,
    ).toBe(3);

    const herbUnstackRes = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${ptDefault.id}/inventory-action`,
      payload: {
        action: "edit",
        itemId: "item_healing_herb",
        stackable: false,
      },
    });
    expect(herbUnstackRes.statusCode).toBe(200);
    const herbAfterEdit = herbUnstackRes.json() as Playthrough;
    expect(
      herbAfterEdit.inventory.find((r) => r.itemId === "item_healing_herb")
        ?.quantity,
    ).toBe(1);
    expect(
      herbAfterEdit.itemCatalog?.find((i) => i.id === "item_healing_herb")
        ?.stackable,
    ).toBe(false);

    // Edit non-stackable starter "town_map" with quantity: 9 -> clamps to 1
    const mapEditRes = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${ptDefault.id}/inventory-action`,
      payload: { action: "edit", itemId: "town_map", quantity: 9 },
    });
    expect(mapEditRes.statusCode).toBe(200);
    expect(
      (mapEditRes.json() as Playthrough).inventory.find(
        (r) => r.itemId === "town_map",
      )?.quantity,
    ).toBe(1);

    // Remove custom "item_healing_herb" -> pruned from catalog; re-add reclaims ID
    const herbRemoveRes = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${ptDefault.id}/inventory-action`,
      payload: { action: "remove", itemId: "item_healing_herb" },
    });
    expect(herbRemoveRes.statusCode).toBe(200);
    const afterHerbRemove = herbRemoveRes.json() as Playthrough;
    expect(
      afterHerbRemove.inventory.some((r) => r.itemId === "item_healing_herb"),
    ).toBe(false);
    expect(
      afterHerbRemove.itemCatalog?.some(
        (i) => i.id === "item_healing_herb",
      ),
    ).toBe(false);

    const herbReAddRes = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${ptDefault.id}/inventory-action`,
      payload: {
        action: "add",
        name: "Healing Herb",
        stackable: true,
        quantity: 2,
      },
    });
    expect(herbReAddRes.statusCode).toBe(200);
    expect(
      (herbReAddRes.json() as Playthrough).inventory.some(
        (r) => r.itemId === "item_healing_herb",
      ),
    ).toBe(true);

    // Remove starter "potion" -> removed from inventory, retained in itemCatalog
    const potionRemoveRes = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${ptDefault.id}/inventory-action`,
      payload: { action: "remove", itemId: "potion" },
    });
    expect(potionRemoveRes.statusCode).toBe(200);
    const afterPotionRemove = potionRemoveRes.json() as Playthrough;
    expect(
      afterPotionRemove.inventory.some((r) => r.itemId === "potion"),
    ).toBe(false);
    expect(
      afterPotionRemove.itemCatalog?.some((i) => i.id === "potion"),
    ).toBe(true);

    // Verify historical snapshot & global ITEMS immutability, then truncateChat rewind
    const persistedBeforeTruncate = getPlaythroughRecord(dataDir, ptDefault.id);
    expect(persistedBeforeTruncate?.snapshots?.msg_1).toEqual(defaultSnapClone);
    expect(ITEMS).toEqual(itemsBefore);

    const rewound = truncateChat(dataDir, ptDefault.id, "msg_1", imagesDir);
    expect(rewound.ok).toBe(true);
    if (rewound.ok) {
      expect(rewound.state.inventory).toEqual(defaultSnapClone.inventory);
      expect(rewound.state.itemCatalog).toEqual(defaultSnapClone.itemCatalog);
    }
    expect(activeLockCount()).toBe(0);
  });

  it("addCharacterFromLibraryAction_andRoute_deduplicatesNamesRejectsCcv2AndDuplicatesAndPreservesSnapshots", async () => {
    const rootDir = makeTempDir();
    const { app, dataDir, charactersDir } = await createTestApp(
      rootDir,
      makeControlledProvider(),
    );

    const tplCcv2 = saveCharacterTemplateRecord(
      {
        id: "char_ccv2_lib",
        name: "CCv2 Card",
        version: 1,
        content: "Raw CCv2 sheet",
        summary: "Unconverted CCv2 card",
        startingClothing: [],
        format: "ccv2",
      },
      charactersDir,
    );
    const tplMira = createCharacterTemplateRecord("Mira", charactersDir);
    const tplKael = createCharacterTemplateRecord("Kael", charactersDir);
    const tplBlankName = createCharacterTemplateRecord("   ", charactersDir);

    const pt = createBlankPlaythroughRecord(dataDir, "Library Cast Test");
    const cExisting1 = makeCharacterInstance(
      "inst_mira_1",
      "Mira",
      pt.id,
      pt.branchId,
      "tpl_existing_1",
    );
    const cExisting2 = makeCharacterInstance(
      "inst_mira_2",
      "  MIRA (2) ",
      pt.id,
      pt.branchId,
      "tpl_existing_2",
    );
    pt.characters = [cExisting1, cExisting2];
    pt.activeCharacters = [cExisting1.id, cExisting2.id];
    pt.turn = 1;
    pt.messages = [
      {
        id: "msg_1",
        role: "assistant",
        content: "Opening scene.",
        turn: 1,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ];
    pt.snapshots = { msg_1: takeTurnSnapshot(pt) };
    updatePlaythroughRecord(dataDir, pt);
    const snapClone = structuredClone(pt.snapshots.msg_1);

    const blankTplRes = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/characters/from-library`,
      payload: { templateId: "   " },
    });
    expect(blankTplRes.statusCode).toBe(400);

    const missingTplRes = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/characters/from-library`,
      payload: { templateId: "missing" },
    });
    expect(missingTplRes.statusCode).toBe(404);

    const ccv2Res = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/characters/from-library`,
      payload: { templateId: tplCcv2.id },
    });
    expect(ccv2Res.statusCode).toBe(400);
    expect((ccv2Res.json() as { error: string }).error).toMatch(/ccv2/i);

    const miraRes = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/characters/from-library`,
      payload: { templateId: tplMira.id, inScene: false },
    });
    expect(miraRes.statusCode).toBe(200);
    const afterMira = miraRes.json() as Playthrough;
    const miraInstance = afterMira.characters.find(
      (c) => c.templateId === tplMira.id,
    );
    expect(miraInstance).toBeDefined();
    expect(miraInstance?.name).toBe("Mira (3)");
    expect(afterMira.activeCharacters).not.toContain(miraInstance?.id);
    expect(
      afterMira.characterTemplates.some((t) => t.id === tplMira.id),
    ).toBe(true);

    const dupMiraRes = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/characters/from-library`,
      payload: { templateId: tplMira.id },
    });
    expect(dupMiraRes.statusCode).toBe(409);
    expect((dupMiraRes.json() as { error: string }).error).toBe(
      "This library character is already in the playthrough.",
    );

    const kaelRes = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/characters/from-library`,
      payload: { templateId: tplKael.id },
    });
    expect(kaelRes.statusCode).toBe(200);
    const afterKael = kaelRes.json() as Playthrough;
    const kaelInstance = afterKael.characters.find(
      (c) => c.templateId === tplKael.id,
    );
    expect(kaelInstance?.name).toBe("Kael");
    expect(afterKael.activeCharacters).toContain(kaelInstance?.id);

    const blankNameRes = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/characters/from-library`,
      payload: { templateId: tplBlankName.id },
    });
    expect(blankNameRes.statusCode).toBe(200);
    const afterBlankName = blankNameRes.json() as Playthrough;
    const blankNameInstance = afterBlankName.characters.find(
      (c) => c.templateId === tplBlankName.id,
    );
    expect(blankNameInstance?.name).toBe("Unnamed Character");

    const persisted = getPlaythroughRecord(dataDir, pt.id);
    expect(persisted?.snapshots?.msg_1).toEqual(snapClone);
    expect(activeLockCount()).toBe(0);
  });

  it("midStoryActions_concurrentMutexSoak20InterleavedOps_preservesInvariantsAndSnapshots", async () => {
    const itemsBefore = structuredClone(ITEMS);
    const rootDir = makeTempDir();
    const { dataDir, charactersDir } = makeIsolatedDirs(rootDir);

    const pt = createPlaythroughRecord(dataDir, "Mutex Soak");
    const prefix48 = "a".repeat(48);
    const seededItems: Item[] = [];
    for (let i = 1; i <= 10; i += 1) {
      const id = i === 1 ? "item_custom" : `item_custom_${i}`;
      seededItems.push({
        id,
        name: `Custom ${i}`,
        type: "misc",
        description: "",
        stackable: true,
      });
    }
    seededItems.push(
      {
        id: `item_${prefix48}`,
        name: prefix48,
        type: "misc",
        description: "",
        stackable: true,
      },
      {
        id: `item_${prefix48}_2`,
        name: prefix48,
        type: "misc",
        description: "",
        stackable: true,
      },
      {
        id: "item_removable_custom",
        name: "Removable Custom",
        type: "misc",
        description: "",
        stackable: true,
      },
    );
    pt.itemCatalog = [...structuredClone(ITEMS), ...seededItems];
    pt.inventory = [
      { itemId: "potion", quantity: 2 },
      { itemId: "town_map", quantity: 1 },
      ...seededItems.map((item) => ({
        itemId: item.id,
        quantity: item.id === "item_custom_2" || item.id === "item_custom_3" ? 4 : 2,
      })),
    ];

    // 20 pre-existing Guard / guard (2) .. Guard (20) characters
    const guardChars: CharacterInstance[] = [];
    for (let i = 1; i <= 20; i += 1) {
      const name =
        i === 1 ? "Guard" : i % 2 === 0 ? `guard (${i})` : `Guard (${i})`;
      guardChars.push(
        makeCharacterInstance(
          `inst_pre_guard_${i}`,
          name,
          pt.id,
          pt.branchId,
          `tpl_pre_guard_${i}`,
        ),
      );
    }
    pt.characters = guardChars;
    pt.activeCharacters = guardChars.map((c) => c.id);

    // 5 historical TurnSnapshots
    pt.snapshots = {};
    pt.messages = [];
    for (let s = 1; s <= 5; s += 1) {
      pt.turn = s;
      const msgId = `msg_snap_${s}`;
      pt.messages.push({
        id: msgId,
        role: "assistant",
        content: `Snapshot turn ${s}`,
        turn: s,
        createdAt: "2026-01-01T00:00:00.000Z",
      });
      pt.snapshots[msgId] = takeTurnSnapshot(pt);
    }
    updatePlaythroughRecord(dataDir, pt);
    const snapshotsBaseline = structuredClone(pt.snapshots);

    // Library templates for concurrent soak
    saveCharacterTemplateRecord(
      {
        id: "tpl_race",
        name: "Race Hero",
        version: 1,
        content: "[Species]: Human",
        summary: "",
        startingClothing: [],
      },
      charactersDir,
    );
    const guardTemplateInputs = [
      { id: "tpl_guard_1", name: "Guard", inScene: true },
      { id: "tpl_guard_2", name: "guard", inScene: false },
      { id: "tpl_guard_3", name: "  GUARD  ", inScene: true },
      { id: "tpl_guard_4", name: "Guard", inScene: false },
      { id: "tpl_guard_5", name: "guard", inScene: true },
      { id: "tpl_guard_6", name: "Guard", inScene: false },
    ] as const;
    for (const g of guardTemplateInputs) {
      saveCharacterTemplateRecord(
        {
          id: g.id,
          name: g.name,
          version: 1,
          content: "[Species]: Human",
          summary: "",
          startingClothing: [],
        },
        charactersDir,
      );
    }

    // 20 interleaved concurrent operations
    const invPromises = [
      inventoryAction(dataDir, pt.id, {
        action: "add",
        name: "a".repeat(47),
        quantity: 1,
      }),
      inventoryAction(dataDir, pt.id, {
        action: "add",
        name: prefix48,
        quantity: 1,
      }),
      inventoryAction(dataDir, pt.id, {
        action: "add",
        name: `${prefix48}x`,
        quantity: 1,
      }),
      inventoryAction(dataDir, pt.id, {
        action: "add",
        name: `${prefix48}y`,
        quantity: 1,
      }),
      inventoryAction(dataDir, pt.id, {
        action: "add",
        name: "???",
        quantity: 2,
      }),
      inventoryAction(dataDir, pt.id, {
        action: "edit",
        itemId: "item_custom_2",
        stackable: false,
      }),
      inventoryAction(dataDir, pt.id, {
        action: "edit",
        itemId: "item_custom_3",
        stackable: false,
        quantity: 8,
      }),
      inventoryAction(dataDir, pt.id, {
        action: "edit",
        itemId: "item_custom_4",
        quantity: 6,
      }),
      inventoryAction(dataDir, pt.id, {
        action: "remove",
        itemId: "item_removable_custom",
      }),
      inventoryAction(dataDir, pt.id, {
        action: "remove",
        itemId: "potion",
      }),
    ];

    const racePromises = [0, 1, 2, 3].map(() =>
      addCharacterFromLibraryAction(
        dataDir,
        pt.id,
        { templateId: "tpl_race", inScene: true },
        { charactersDir },
      ),
    );

    const guardPromises = guardTemplateInputs.map((g) =>
      addCharacterFromLibraryAction(
        dataDir,
        pt.id,
        { templateId: g.id, inScene: g.inScene },
        { charactersDir },
      ),
    );

    // Interleave all 20 calls in a single Promise.all
    const [invResults, raceResults, guardResults] = await Promise.all([
      Promise.all(invPromises),
      Promise.all(racePromises),
      Promise.all(guardPromises),
    ]);

    expect(activeLockCount()).toBe(0);
    for (const r of invResults) expect(r.ok).toBe(true);
    for (const r of guardResults) expect(r.ok).toBe(true);

    const raceOk = raceResults.filter((r) => r.ok);
    const raceConflict = raceResults.filter((r) => !r.ok);
    expect(raceOk).toHaveLength(1);
    expect(raceConflict).toHaveLength(3);
    for (const failure of raceConflict) {
      if (!failure.ok) expect(failure.status).toBe(409);
    }

    const persisted = getPlaythroughRecord(dataDir, pt.id);
    expect(persisted).not.toBeNull();
    if (!persisted) return;

    // Strictly unique item IDs across inventory & itemCatalog
    const invIds = persisted.inventory.map((r) => r.itemId);
    expect(new Set(invIds).size).toBe(invIds.length);
    const catIds = (persisted.itemCatalog ?? []).map((i) => i.id);
    expect(new Set(catIds).size).toBe(catIds.length);

    expect(invIds).toContain(`item_${"a".repeat(47)}`);
    for (const suffix of ["", "_2", "_3", "_4", "_5"]) {
      expect(invIds).toContain(`item_${prefix48}${suffix}`);
    }
    expect(invIds).toContain("item_custom_11");
    expect(invIds).not.toContain("item_removable_custom");
    expect(catIds).not.toContain("item_removable_custom");
    expect(invIds).not.toContain("potion");
    expect(catIds).toContain("potion");

    expect(
      persisted.inventory.find((r) => r.itemId === "item_custom_2")?.quantity,
    ).toBe(1);
    expect(
      persisted.inventory.find((r) => r.itemId === "item_custom_3")?.quantity,
    ).toBe(1);
    expect(
      persisted.inventory.find((r) => r.itemId === "item_custom_4")?.quantity,
    ).toBe(6);

    // Strictly unique character names, 1 Race Hero, Guard (21)..Guard (26), no dup activeCharacters
    const raceInstances = persisted.characters.filter(
      (c) => c.templateId === "tpl_race",
    );
    expect(raceInstances).toHaveLength(1);
    expect(persisted.activeCharacters).toContain(raceInstances[0].id);

    const addedGuards = persisted.characters.filter((c) =>
      c.templateId?.startsWith("tpl_guard_"),
    );
    expect(addedGuards).toHaveLength(6);
    expect(new Set(addedGuards.map((c) => c.name.toLowerCase()))).toEqual(
      new Set([
        "guard (21)",
        "guard (22)",
        "guard (23)",
        "guard (24)",
        "guard (25)",
        "guard (26)",
      ]),
    );
    for (const g of guardTemplateInputs) {
      const inst = persisted.characters.find((c) => c.templateId === g.id);
      expect(inst).toBeDefined();
      if (g.inScene) {
        expect(persisted.activeCharacters).toContain(inst?.id);
      } else {
        expect(persisted.activeCharacters).not.toContain(inst?.id);
      }
    }

    expect(
      new Set(persisted.characters.map((c) => c.name.toLowerCase())).size,
    ).toBe(persisted.characters.length);
    expect(new Set(persisted.activeCharacters).size).toBe(
      persisted.activeCharacters.length,
    );

    expect(persisted.snapshots).toEqual(snapshotsBaseline);
    expect(ITEMS).toEqual(itemsBefore);
  });

  it("hasConcurrentGameplayStateConflict_evaluatesGameplayVsPortraitAndScaleDiffs", () => {
    const baseline = createInitialPlaythrough("Conflict Matrix");
    seedThirtyCharacters(baseline);

    // Portrait-only diff -> false
    const portraitDiff = structuredClone(baseline);
    const portraitFile = `${"a".repeat(64)}.png`;
    portraitDiff.characters[0].avatarFile = portraitFile;
    portraitDiff.characters[0].avatars = [
      {
        file: portraitFile,
        turn: 1,
        prompt: "Portrait",
        providerId: "",
        model: "",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ];
    portraitDiff.characters[0].updatedAt = "2026-06-01T00:00:00.000Z";
    expect(hasConcurrentGameplayStateConflict(portraitDiff, baseline)).toBe(
      false,
    );

    // activeCharacters: undefined vs [] -> false; reordered -> true
    const activeUndef = structuredClone(baseline);
    (activeUndef as unknown as { activeCharacters?: string[] }).activeCharacters =
      undefined;
    const activeEmpty = structuredClone(baseline);
    activeEmpty.activeCharacters = [];
    expect(
      hasConcurrentGameplayStateConflict(activeUndef, activeEmpty),
    ).toBe(false);

    const activeReordered = structuredClone(baseline);
    activeReordered.activeCharacters = [
      baseline.characters[1].id,
      baseline.characters[0].id,
    ];
    const activeBase = structuredClone(baseline);
    activeBase.activeCharacters = [
      baseline.characters[0].id,
      baseline.characters[1].id,
    ];
    expect(
      hasConcurrentGameplayStateConflict(activeReordered, activeBase),
    ).toBe(true);

    // itemCatalog: undefined vs [] -> true
    const catUndef = structuredClone(baseline);
    delete catUndef.itemCatalog;
    const catEmpty = structuredClone(baseline);
    catEmpty.itemCatalog = [];
    expect(hasConcurrentGameplayStateConflict(catUndef, catEmpty)).toBe(true);

    // Reordered characters -> true
    const charsReordered = structuredClone(baseline);
    [charsReordered.characters[0], charsReordered.characters[1]] = [
      charsReordered.characters[1],
      charsReordered.characters[0],
    ];
    expect(hasConcurrentGameplayStateConflict(charsReordered, baseline)).toBe(
      true,
    );

    // Length mismatch -> true
    const charsLengthMismatch = structuredClone(baseline);
    charsLengthMismatch.characters.pop();
    expect(
      hasConcurrentGameplayStateConflict(charsLengthMismatch, baseline),
    ).toBe(true);

    // Tail characters[29].mood diff -> true
    const tailMoodDiff = structuredClone(baseline);
    tailMoodDiff.characters[29].mood = "furious";
    expect(hasConcurrentGameplayStateConflict(tailMoodDiff, baseline)).toBe(
      true,
    );
  });

  it("commitTurnExecution_safeMergeUnderScale30Chars50Messages_preservesConcurrentPortraitsImagesAndDraft", async () => {
    const rootDir = makeTempDir();
    const entered = createDeferred<void>();
    const release = createDeferred<ProviderTurn>();
    const provider = makeControlledProvider({
      async generateTurn() {
        entered.resolve();
        return release.promise;
      },
    });
    const { app, dataDir } = await createTestApp(rootDir, provider);

    const pt = createPlaythroughRecord(dataDir, "Safe Merge Scale");
    seedThirtyCharacters(pt);
    const now = "2026-01-01T00:00:00.000Z";
    pt.messages = [];
    for (let i = 0; i < 50; i += 1) {
      pt.messages.push({
        id: `m_${i}`,
        role: i % 2 === 0 ? "user" : "assistant",
        content: `Scale message ${i}`,
        turn: Math.floor(i / 2) + 1,
        createdAt: now,
      });
    }
    pt.turn = 25;
    updatePlaythroughRecord(dataDir, pt);

    const ptImagesDir = playthroughImagesDir(dataDir, pt.id);
    const c0PortraitFile = saveImageBytes(
      Buffer.from("c0-portrait-bytes"),
      "image/png",
      ptImagesDir,
    ).file;
    const msgImgFile = saveImageBytes(
      Buffer.from("msg-img-bytes"),
      "image/png",
      ptImagesDir,
    ).file;

    const turnPromise = app.inject({
      method: "POST",
      url: "/api/turn",
      payload: {
        playthroughId: pt.id,
        input: "Proceed carefully.",
        suggestedChoicesEnabled: false,
      },
    });
    await entered.promise;

    // Concurrent bulk portrait updates across all 30 chars + image attachments across 50 msgs
    await mutatePlaythroughAsync(dataDir, pt.id, (fresh) => {
      if (!fresh) return { result: null };
      for (let i = 0; i < fresh.characters.length; i += 1) {
        const ch = fresh.characters[i];
        ch.updatedAt = "2026-05-01T00:00:00.000Z";
        if (i > 0) {
          const file = `${String(i).padStart(64, "b")}.png`;
          ch.avatarFile = file;
          ch.avatars = [
            {
              file,
              turn: 25,
              prompt: `Bulk portrait ${i}`,
              providerId: "",
              model: "",
              createdAt: now,
            },
          ];
        }
      }
      for (let i = 0; i < fresh.messages.length; i += 1) {
        fresh.messages[i].images = [
          {
            file: msgImgFile,
            prompt: `Attached ${i}`,
            providerId: "",
            model: "",
            createdAt: now,
          },
        ];
      }
      return { state: fresh, result: fresh };
    });

    // Real HTTP portrait call for characters[0]
    const portraitRes = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/characters/${pt.characters[0].id}/portrait`,
      payload: { file: c0PortraitFile, label: "C0 Live Portrait" },
    });
    expect(portraitRes.statusCode).toBe(200);

    // Draft update
    const draftRes = await app.inject({
      method: "PUT",
      url: `/api/playthroughs/${pt.id}/draft`,
      payload: { content: "Scale concurrent draft" },
    });
    expect(draftRes.statusCode).toBe(200);

    release.resolve({
      turn: {
        narrative: "Turn 26 completes cleanly.",
        statePatch: undefined,
      },
    });
    const turnRes = await turnPromise;
    expect(turnRes.statusCode).toBe(200);

    const persisted = getPlaythroughRecord(dataDir, pt.id);
    expect(persisted).not.toBeNull();
    if (!persisted) return;

    expect(persisted.turn).toBe(26);
    expect(persisted.draft).toBe("Scale concurrent draft");
    expect(persisted.characters[0].avatarFile).toBe(c0PortraitFile);
    expect(
      persisted.characters[0].avatars?.some((a) => a.file === c0PortraitFile),
    ).toBe(true);
    for (let i = 1; i < 30; i += 1) {
      const expectedFile = `${String(i).padStart(64, "b")}.png`;
      expect(persisted.characters[i].avatarFile).toBe(expectedFile);
      expect(
        persisted.characters[i].avatars?.some((a) => a.file === expectedFile),
      ).toBe(true);
    }
    for (let i = 0; i < 50; i += 1) {
      const msg = persisted.messages[i];
      expect(msg.images).toHaveLength(1);
      expect(msg.images?.[0].file).toBe(msgImgFile);
    }
    expect(activeLockCount()).toBe(0);
  });

  it("commitTurnExecution_conflictingMidStoryEditsOnTurnAndStream_returns409AndThenSequentialTurnSucceeds", async () => {
    const rootDir = makeTempDir();
    let pauseGate: {
      entered: Deferred<void>;
      release: Deferred<ProviderTurn>;
    } | null = null;

    const provider = makeControlledProvider({
      async generateTurn(input) {
        if (pauseGate) {
          const gate = pauseGate;
          pauseGate = null;
          gate.entered.resolve();
          return gate.release.promise;
        }
        return {
          turn: {
            narrative: `Committed narrative for ${input.raw}`,
            statePatch: undefined,
          },
        };
      },
    });
    const { app, dataDir, charactersDir } = await createTestApp(
      rootDir,
      provider,
    );

    const pt = createPlaythroughRecord(dataDir, "Conflict Turn & Stream");
    seedThirtyCharacters(pt);
    pt.turn = 1;
    pt.messages = [
      {
        id: "m0",
        role: "assistant",
        content: "Opening scene.",
        turn: 1,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ];
    updatePlaythroughRecord(dataDir, pt);

    const tplCompanion = createCharacterTemplateRecord(
      "Lyra Companion",
      charactersDir,
    );

    // Run 1: Conflicting inventory edit on POST /api/turn -> 409
    {
      const gate1 = {
        entered: createDeferred<void>(),
        release: createDeferred<ProviderTurn>(),
      };
      pauseGate = gate1;

      const turn1Promise = app.inject({
        method: "POST",
        url: "/api/turn",
        payload: {
          playthroughId: pt.id,
          input: "Search the cellar",
          suggestedChoicesEnabled: false,
        },
      });
      await gate1.entered.promise;

      const invRes = await app.inject({
        method: "POST",
        url: `/api/playthroughs/${pt.id}/inventory-action`,
        payload: { action: "add", name: "Lantern Oil", quantity: 2 },
      });
      expect(invRes.statusCode).toBe(200);

      gate1.release.resolve({
        turn: { narrative: "Stale inventory race", statePatch: undefined },
      });
      const turn1Res = await turn1Promise;
      expect(turn1Res.statusCode).toBe(409);
      expect((turn1Res.json() as { error: string }).error).toBe(
        "Playthrough state changed while generating; please retry",
      );

      const afterRun1 = getPlaythroughRecord(dataDir, pt.id);
      expect(afterRun1?.turn).toBe(1);
      expect(
        afterRun1?.inventory.some((r) => r.itemId === "item_lantern_oil"),
      ).toBe(true);
      expect(activeLockCount()).toBe(0);
    }

    // Run 2: Conflicting tail characters[29].mood edit on POST /api/turn -> 409
    {
      const gate2 = {
        entered: createDeferred<void>(),
        release: createDeferred<ProviderTurn>(),
      };
      pauseGate = gate2;

      const turn2Promise = app.inject({
        method: "POST",
        url: "/api/turn",
        payload: {
          playthroughId: pt.id,
          input: "Address the crowd",
          suggestedChoicesEnabled: false,
        },
      });
      await gate2.entered.promise;

      const tailCharId = pt.characters[29].id;
      const moodRes = await app.inject({
        method: "PUT",
        url: `/api/playthroughs/${pt.id}/characters/${tailCharId}`,
        payload: { mood: "suspicious" },
      });
      expect(moodRes.statusCode).toBe(200);

      gate2.release.resolve({
        turn: { narrative: "Stale mood race", statePatch: undefined },
      });
      const turn2Res = await turn2Promise;
      expect(turn2Res.statusCode).toBe(409);
      expect((turn2Res.json() as { error: string }).error).toBe(
        "Playthrough state changed while generating; please retry",
      );

      const afterRun2 = getPlaythroughRecord(dataDir, pt.id);
      expect(afterRun2?.turn).toBe(1);
      expect(afterRun2?.characters[29].mood).toBe("suspicious");
      expect(activeLockCount()).toBe(0);
    }

    // Run 3: Conflicting player & library-cast edits on POST /api/turn/stream -> SSE error 409
    {
      const baseUrl = await app.listen({ port: 0, host: "127.0.0.1" });
      const gate3 = {
        entered: createDeferred<void>(),
        release: createDeferred<ProviderTurn>(),
      };
      pauseGate = gate3;

      const streamFetchPromise = fetch(`${baseUrl}/api/turn/stream`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          playthroughId: pt.id,
          input: "Streamed conflict move",
          suggestedChoicesEnabled: false,
        }),
      });
      await gate3.entered.promise;

      const playerRes = await app.inject({
        method: "PUT",
        url: `/api/playthroughs/${pt.id}/player`,
        payload: { name: "Captain Lyra" },
      });
      expect(playerRes.statusCode).toBe(200);

      const libRes = await app.inject({
        method: "POST",
        url: `/api/playthroughs/${pt.id}/characters/from-library`,
        payload: { templateId: tplCompanion.id, inScene: true },
      });
      expect(libRes.statusCode).toBe(200);

      gate3.release.resolve({
        turn: { narrative: "Stale stream race", statePatch: undefined },
      });
      const streamRes = await streamFetchPromise;
      const sseBody = await streamRes.text();

      expect(streamRes.status).toBe(200);
      expect(sseBody).toContain("event: error");
      expect(sseBody).toContain('"status":409');
      expect(sseBody).not.toContain("event: done");

      const afterRun3 = getPlaythroughRecord(dataDir, pt.id);
      expect(afterRun3?.turn).toBe(1);
      expect(afterRun3?.playerCharacter.name).toBe("Captain Lyra");
      expect(
        afterRun3?.characters.some((c) => c.templateId === tplCompanion.id),
      ).toBe(true);
      expect(activeLockCount()).toBe(0);
    }

    // Subsequent sequential POST /api/turn commits 200 with all prior mid-story edits preserved
    const finalTurnRes = await app.inject({
      method: "POST",
      url: "/api/turn",
      payload: {
        playthroughId: pt.id,
        input: "Proceed cleanly",
        suggestedChoicesEnabled: false,
      },
    });
    expect(finalTurnRes.statusCode).toBe(200);

    const finalPersisted = getPlaythroughRecord(dataDir, pt.id);
    expect(finalPersisted?.turn).toBe(2);
    expect(
      finalPersisted?.inventory.some((r) => r.itemId === "item_lantern_oil"),
    ).toBe(true);
    expect(finalPersisted?.characters[29].mood).toBe("suspicious");
    expect(finalPersisted?.playerCharacter.name).toBe("Captain Lyra");
    expect(
      finalPersisted?.characters.some((c) => c.templateId === tplCompanion.id),
    ).toBe(true);
    expect(activeLockCount()).toBe(0);
  });

  it("BUG-100: hasConcurrentGameplayStateConflict detects worldState mutations so concurrent world-state-action edits return 409 on turn commit", async () => {
    const rootDir = makeTempDir();
    const entered = createDeferred<void>();
    const release = createDeferred<ProviderTurn>();
    const provider = makeControlledProvider({
      async generateTurn() {
        entered.resolve();
        return release.promise;
      },
    });
    const { app, dataDir } = await createTestApp(rootDir, provider);

    const pt = createPlaythroughRecord(dataDir, "WorldState Concurrency");
    pt.worldState = [{ id: "ws_1", name: "Clear Sky", description: "" }];
    updatePlaythroughRecord(dataDir, pt);

    const turnPromise = app.inject({
      method: "POST",
      url: "/api/turn",
      payload: {
        playthroughId: pt.id,
        input: "Look at the horizon.",
        suggestedChoicesEnabled: false,
      },
    });
    await entered.promise;

    const wsDeleteRes = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/world-state-action`,
      payload: { action: "delete", worldStateId: "ws_1" },
    });
    expect(wsDeleteRes.statusCode).toBe(200);

    release.resolve({
      turn: {
        narrative: "Clouds roll across the plain.",
        statePatch: undefined,
      },
    });
    const turnRes = await turnPromise;

    expect(turnRes.statusCode).toBe(409);
    const persisted = getPlaythroughRecord(dataDir, pt.id);
    expect(persisted).not.toBeNull();
    if (!persisted) return;
    expect(persisted.worldState.some((w) => w.id === "ws_1")).toBe(false);
    expect(activeLockCount()).toBe(0);
  });

  it("BUG-101: retryAssistantTurn checks hasConcurrentGameplayStateConflict so mid-retry inventory/player/cast edits return 409 instead of being clobbered", async () => {
    const rootDir = makeTempDir();
    let pauseGate: {
      entered: Deferred<void>;
      release: Deferred<ProviderTurn>;
    } | null = null;
    const provider = makeControlledProvider({
      async generateTurn(input) {
        if (pauseGate) {
          const gate = pauseGate;
          pauseGate = null;
          gate.entered.resolve();
          return gate.release.promise;
        }
        return {
          turn: {
            narrative: `Initial reply for ${input.raw}`,
            statePatch: undefined,
          },
        };
      },
    });
    const { app, dataDir, imagesDir } = await createTestApp(rootDir, provider);

    const pt = createPlaythroughRecord(dataDir, "Retry Inventory Conflict");
    const firstTurnRes = await app.inject({
      method: "POST",
      url: "/api/turn",
      payload: {
        playthroughId: pt.id,
        input: "Set up camp.",
        suggestedChoicesEnabled: false,
      },
    });
    expect(firstTurnRes.statusCode).toBe(200);
    const firstState = (firstTurnRes.json() as { state: Playthrough }).state;
    const assistantMsg = firstState.messages.at(-1);
    expect(assistantMsg?.role).toBe("assistant");
    if (!assistantMsg) return;

    const retryGate = {
      entered: createDeferred<void>(),
      release: createDeferred<ProviderTurn>(),
    };
    pauseGate = retryGate;

    const retryPromise = retryAssistantTurn(
      dataDir,
      pt.id,
      assistantMsg.id,
      provider,
      false,
      65536,
      undefined,
      undefined,
      imagesDir,
    );
    await retryGate.entered.promise;

    const invRes = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/inventory-action`,
      payload: { action: "add", name: "Survival Ration", quantity: 2 },
    });
    expect(invRes.statusCode).toBe(200);

    retryGate.release.resolve({
      turn: {
        narrative: "Regenerated camp narrative.",
        statePatch: undefined,
      },
    });
    const retryOutcome = await retryPromise;

    expect(retryOutcome.ok).toBe(false);
    if (!retryOutcome.ok) {
      expect(retryOutcome.status).toBe(409);
    }
    const persisted = getPlaythroughRecord(dataDir, pt.id);
    expect(persisted).not.toBeNull();
    if (!persisted) return;
    expect(
      persisted.inventory.some(
        (item) => item.itemId === "item_survival_ration",
      ),
    ).toBe(true);
    expect(activeLockCount()).toBe(0);
  });
});
