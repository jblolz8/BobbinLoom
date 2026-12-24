import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_IMAGE_GENERATION_SETTINGS } from "../src/engine/imageDefaults";
import {
  applyCardGreetingToPlaythrough,
  createBlankPlaythrough,
  createInitialPlaythrough,
  parseUserInput,
  restoreSnapshotState,
  takeTurnSnapshot,
} from "../src/engine/engine";
import { evaluatePromptMacros } from "../src/engine/macros";
import { ENGINE_MARKER_IDS } from "../src/engine/promptTimeline";
import {
  formatPlaythroughAsMarkdown,
  formatPlaythroughAsText,
} from "../src/engine/storyExport";
import type {
  CharacterTemplate,
  Playthrough,
  PromptConfig,
  PromptPresetModule,
  ScenarioCard,
  ScenarioPreferences,
  ScenarioSeed,
} from "../src/schemas";
import { resolvePlaythroughCover } from "../src/server/coverResolver";
import { saveImageBytes } from "../src/server/imageStore";
import { OpenAICompatibleProvider } from "../src/server/openAiCompatibleProvider";
import {
  exportPlaythroughArchive,
  importPlaythroughArchive,
} from "../src/server/playthroughArchive/playthroughPackage";
import { buildApp } from "../src/server/index";
import type { TurnProvider } from "../src/server/provider";
import {
  buildCharacterPortraitPromptContext,
  buildImageStateBlock,
} from "../src/server/provider/imageContext";
import { buildImpersonateMessages } from "../src/server/provider/impersonate";
import { assembleTurnPrompt } from "../src/server/provider/promptBuilder";
import { ProviderManager } from "../src/server/providerManager";
import { imageRoutes } from "../src/server/routes/images";
import { playthroughArchiveRoutes } from "../src/server/routes/playthroughArchive";
import { playthroughRoutes } from "../src/server/routes/playthroughs";
import {
  buildFleshOutStoryContext,
  updatePlaythroughContextAction,
} from "../src/server/stateActions";
import {
  branchPlaythroughRecord,
  createScenario,
  getPlaythroughRecord,
  importCharacterCard,
  resolvePlaythroughScenarioText,
  saveScenarioCover,
  updatePlaythroughRecord,
} from "../src/server/store";
import {
  buildOpeningPrompt,
  mergeConcurrentPlaythroughEdits,
} from "../src/server/turnActions";

const PNG_1X1 = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360606060000000050001a5f645400000000049454e44ae426082",
  "hex",
);

const tempDirs: string[] = [];

function makeTempRoot(prefix = "bl-scenario-wiring-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeMarker(
  id: string,
  order: number,
  enabled = true,
): PromptPresetModule {
  return {
    id,
    name: id,
    description: "",
    content: "",
    order,
    enabled,
    role: "system",
    marker: true,
  };
}

function makeScenarioCard(overrides: Partial<ScenarioCard> = {}): ScenarioCard {
  const now = "2026-04-01T00:00:00.000Z";
  return {
    id: "scen_glass_spire",
    name: "Glass Spire",
    summary: "Floating crystal city above the clouds.",
    content:
      "Welcome to {{char}}, {{user}}. Literal markers {{unknownRule}} and {{roll::1d6}} and {{trim}} stay untouched.",
    tags: ["setting:sky_city", "theme:fantasy"],
    firstMes: "{{char}} opens its gates to {{user}} at dawn.",
    alternateGreetings: [
      "At midnight, {{char}} hums with resonance for {{user}}.",
      "Storm clouds gather over {{char}} as {{user}} arrives.",
    ],
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeCastPlaythrough(): Playthrough {
  const tpl: CharacterTemplate = {
    id: "tpl_lyra",
    name: "Lyra",
    version: 1,
    content: "[Species]: Elf\n[Appearance]\n- Hair: Silver braid",
    summary: "Sky cartographer",
    startingClothing: [],
  };
  const pt = createBlankPlaythrough(
    "Spire Run",
    {
      id: "pers_1",
      name: "Rowan",
      description: "Courier.",
      bodyType: "lean",
      appearance: "Windbreaker.",
      initialClothing: [],
      isDefault: true,
    },
    [tpl],
  );
  pt.scenarioId = "scen_glass_spire";
  pt.scenarioDescription = "{{user}} meets {{char}} at the lower dock.";
  return pt;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("Tranche 1.2 — Criterion 1: Shielded {{scenario}} Macro & Dual-Source compiledScenario", () => {
  it("shields {{scenario}} against 8-pass double-evaluation, avoids unknown macro warnings, and guarantees byte-identical output across marker, inline macro, and fallback runtime block", () => {
    const scenarioCard = makeScenarioCard();
    const pt = makeCastPlaythrough();
    const getScenario = (id: string) =>
      id === scenarioCard.id ? scenarioCard : null;

    const expectedScenario =
      "Welcome to Glass Spire, Rowan. Literal markers {{unknownRule}} and {{roll::1d6}} and {{trim}} stay untouched." +
      "\n\n[Local Story Hook]\n" +
      "Rowan meets Lyra at the lower dock.";

    // 1. Direct macro bus check: {{scenario}} must not re-evaluate {{setvar}}, {{roll}}, {{char}}, {{unknownRule}}, or {{trim}}
    const macroEval = evaluatePromptMacros(
      [
        {
          id: "m1",
          enabled: true,
          content: "HEADER\n{{trim}}\n{{scenario}}{{setvar::after::ok}}",
        },
      ],
      {
        userName: "Rowan",
        charName: "Lyra",
        scenario: `${expectedScenario} {{setvar::trap::BAD}}`,
        rng: () => 0.5,
      },
    );

    expect(macroEval.emittedSurfaces.has("scenario")).toBe(true);
    expect(macroEval.unknownMacros).toEqual([]);
    expect(macroEval.variables.has("trap")).toBe(false);
    expect(macroEval.variables.get("after")).toBe("ok");
    expect(macroEval.resolvedContentById.get("m1")).toBe(
      `HEADER${expectedScenario} {{setvar::trap::BAD}}`,
    );

    // 1b. setvar -> getvar round-trip of {{scenario}} preserves literal {{unknown}}, {{roll}}, {{trim}}, {{setvar}} without double-evaluation or sentinel leaks
    const roundTripScenario =
      "World {{unknownRule}} roll={{roll::1d6}} trim={{trim}} trap={{setvar::trap2::BAD}}";
    const varRoundTrip = evaluatePromptMacros(
      [
        {
          id: "capture",
          enabled: true,
          content: "{{setvar::s::{{scenario}}}}",
        },
        {
          id: "read_and_copy",
          enabled: true,
          content: "A={{getvar::s}}{{setvar::s2::{{getvar::s}}}}",
        },
        {
          id: "read_s2",
          enabled: true,
          content: "B={{getvar::s2}}",
        },
      ],
      {
        userName: "Rowan",
        charName: "Lyra",
        scenario: roundTripScenario,
        rng: () => 0.5,
      },
    );
    expect(varRoundTrip.emittedSurfaces.has("scenario")).toBe(true);
    expect(varRoundTrip.unknownMacros).toEqual([]);
    expect(varRoundTrip.variables.has("trap2")).toBe(false);
    expect(varRoundTrip.variables.get("s")).toBe(roundTripScenario);
    expect(varRoundTrip.variables.get("s2")).toBe(roundTripScenario);
    expect(varRoundTrip.resolvedContentById.get("read_and_copy")).toBe(
      `A=${roundTripScenario}`,
    );
    expect(varRoundTrip.resolvedContentById.get("read_s2")).toBe(
      `B=${roundTripScenario}`,
    );
    expect(varRoundTrip.resolvedContentById.get("read_and_copy")).not.toContain(
      "\uE000",
    );
    expect(varRoundTrip.resolvedContentById.get("read_s2")).not.toContain(
      "\uE000",
    );

    // 2. Byte-identical comparison across the 3 prompt surfaces + dedup under emittedSurfaces.has("scenario")
    const input = parseUserInput("Look up at the towers.");

    const markerConfig: PromptConfig = {
      squashSystemMessages: false,
      modules: {
        turn: [
          makeMarker(ENGINE_MARKER_IDS.SCENARIO, 1),
          makeMarker(ENGINE_MARKER_IDS.CHAT_HISTORY, 2),
          makeMarker(ENGINE_MARKER_IDS.WORLD_RUNTIME_STATE, 3),
          makeMarker(ENGINE_MARKER_IDS.OUTPUT_FORMAT, 4),
        ],
      },
    };
    const inlineMacroConfig: PromptConfig = {
      squashSystemMessages: false,
      modules: {
        turn: [
          {
            id: "custom_scen",
            name: "Custom Scenario",
            description: "",
            content: "{{scenario}}",
            order: 1,
            enabled: true,
            role: "system",
          },
          makeMarker(ENGINE_MARKER_IDS.CHAT_HISTORY, 2),
          makeMarker(ENGINE_MARKER_IDS.WORLD_RUNTIME_STATE, 3),
          makeMarker(ENGINE_MARKER_IDS.OUTPUT_FORMAT, 4),
        ],
      },
    };
    const fallbackConfig: PromptConfig = {
      squashSystemMessages: false,
      modules: {
        turn: [
          makeMarker(ENGINE_MARKER_IDS.CHAT_HISTORY, 1),
          makeMarker(ENGINE_MARKER_IDS.WORLD_RUNTIME_STATE, 2),
          makeMarker(ENGINE_MARKER_IDS.OUTPUT_FORMAT, 3),
        ],
      },
    };

    const markerRes = assembleTurnPrompt(
      input,
      pt,
      false,
      [],
      undefined,
      markerConfig,
      { getScenario },
    );
    const inlineRes = assembleTurnPrompt(
      input,
      pt,
      false,
      [],
      undefined,
      inlineMacroConfig,
      { getScenario },
    );
    const fallbackRes = assembleTurnPrompt(
      input,
      pt,
      false,
      [],
      undefined,
      fallbackConfig,
      { getScenario },
    );

    const markerText = markerRes.messages[0]?.content;
    const inlineText = inlineRes.messages[0]?.content;
    const runtimeMsgFallback = fallbackRes.messages.find((m) =>
      m.content.includes("CURRENT STATE"),
    )?.content;
    const fallbackExtracted = runtimeMsgFallback
      ?.split("SCENARIO\n")[1]
      ?.split("\n\nCURRENT STATE")[0];

    expect(markerText).toBe(expectedScenario);
    expect(inlineText).toBe(expectedScenario);
    expect(fallbackExtracted).toBe(expectedScenario);

    // Inline macro must NOT emit unknown-macro warnings for literal {{unknownRule}} inside scenario
    expect(inlineRes.warnings ?? []).toEqual([]);

    // Deduplication: World & Runtime State omits SCENARIO when emitted via marker or {{scenario}}
    const markerRuntime = markerRes.messages.find((m) =>
      m.content.includes("CURRENT STATE"),
    )?.content;
    const inlineRuntime = inlineRes.messages.find((m) =>
      m.content.includes("CURRENT STATE"),
    )?.content;
    expect(markerRuntime).not.toContain("SCENARIO\n");
    expect(inlineRuntime).not.toContain("SCENARIO\n");

    // Graceful degradation when scenarioId is missing on disk: only Local Story Hook renders
    const missingRes = assembleTurnPrompt(
      input,
      pt,
      false,
      [],
      undefined,
      markerConfig,
      { getScenario: () => null },
    );
    expect(missingRes.messages[0]?.content).toBe(
      "Rowan meets Lyra at the lower dock.",
    );
  });

  it("injects getScenario out-of-band via ProviderManager -> OpenAICompatibleProvider without altering TurnProvider signatures (ADR-0003)", async () => {
    const root = makeTempRoot();
    const settingsDir = join(root, "settings");
    const scenariosDir = join(root, "scenarios");
    const savedScenario = createScenario(
      {
        name: "Amber Vault",
        content: "Rules of {{char}} for {{user}}: gravity halves at dusk.",
      },
      scenariosDir,
    );

    let capturedBody: { messages?: Array<{ role: string; content: string }> } =
      {};
    const stubFetch: typeof fetch = vi.fn(async (_url, init) => {
      capturedBody = JSON.parse(String(init?.body ?? "{}"));
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({ narrative: "Dust floats upward." }),
              },
              finish_reason: "stop",
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const manager = new ProviderManager(
      settingsDir,
      {},
      stubFetch,
      scenariosDir,
    );
    const conn = manager.createConnection({
      kind: "text",
      label: "Stub Text",
      baseUrl: "https://example.test/v1",
      model: "stub-model",
      apiKey: "sk-test",
    });
    manager.setActiveConnection(conn.id);

    const provider = manager.getPlaythroughProvider(null);
    expect(provider).toBeInstanceOf(OpenAICompatibleProvider);

    const pt = createBlankPlaythrough("Vault Run");
    pt.playerCharacter.name = "Ada";
    pt.scenarioId = savedScenario.id;

    await provider.generateTurn(
      parseUserInput("Step inside."),
      pt,
      false,
      {
        modules: {
          turn: [
            makeMarker(ENGINE_MARKER_IDS.SCENARIO, 1),
            makeMarker(ENGINE_MARKER_IDS.CHAT_HISTORY, 2),
            makeMarker(ENGINE_MARKER_IDS.WORLD_RUNTIME_STATE, 3),
            makeMarker(ENGINE_MARKER_IDS.OUTPUT_FORMAT, 4),
          ],
        },
        squashSystemMessages: false,
      },
    );

    const combined = (capturedBody.messages ?? [])
      .map((m) => m.content)
      .join("\n");
    expect(combined).toContain(
      "Rules of Amber Vault for Ada: gravity halves at dusk.",
    );
  });
});

describe("Tranche 1.2 — Criterion 2: Playthrough Creation, Scenario Greetings, Generate, Context Update & Concurrent Merge", () => {
  it("applyCardGreetingToPlaythrough supports 0-cast scenario greetings, pre-expands {{char}}->scenario.name and {{user}}->player, and seeds turn-0 headSwipeState", () => {
    const scenario = makeScenarioCard();
    const pt = createBlankPlaythrough(
      "Solo Spire",
      {
        id: "p1",
        name: "Rowan",
        description: "Explorer",
        bodyType: "average",
        appearance: "Cloak",
        initialClothing: [],
        isDefault: true,
      },
      [],
    );
    expect(pt.characters).toHaveLength(0);

    const res = applyCardGreetingToPlaythrough(
      pt,
      { source: "scenario", scenarioId: scenario.id, greetingIndex: 1 },
      scenario,
    );
    expect(res).toEqual({ ok: true });
    expect(pt.messages).toHaveLength(1);
    expect(pt.messages[0]?.turn).toBe(0);
    expect(pt.messages[0]?.content).toBe(
      "At midnight, Glass Spire hums with resonance for Rowan.",
    );
    expect(pt.headSwipeState).toBeDefined();
    expect(pt.headSwipeState?.activeIndex).toBe(1);
    expect(pt.headSwipeState?.candidates).toHaveLength(3);
    expect(pt.headSwipeState?.candidates[0]?.message.content).toBe(
      "Glass Spire opens its gates to Rowan at dawn.",
    );
    expect(pt.headSwipeState?.candidates[2]?.message.content).toBe(
      "Storm clouds gather over Glass Spire as Rowan arrives.",
    );

    // Reject missing scenario or empty greetings
    const missingRes = applyCardGreetingToPlaythrough(
      pt,
      { source: "scenario", scenarioId: "scen_missing" },
      null,
    );
    expect(missingRes.ok).toBe(false);

    const emptyScenario = makeScenarioCard({
      id: "scen_empty",
      firstMes: "",
      alternateGreetings: [],
    });
    const emptyRes = applyCardGreetingToPlaythrough(
      pt,
      { source: "scenario", scenarioId: emptyScenario.id },
      emptyScenario,
    );
    expect(emptyRes.ok).toBe(false);
  });

  it("POST /api/playthroughs accepts scenarioId, tags, and scenario cardGreeting; PUT & PATCH /context support attach/swap/detach and refresh /context-usage", async () => {
    const root = makeTempRoot();
    const dataDir = join(root, "playthroughs");
    const imagesDir = join(root, "images");
    const charactersDir = join(root, "characters");
    const scenariosDir = join(root, "scenarios");
    const settingsDir = join(root, "settings");
    const personasDir = join(root, "personas");

    const scenA = createScenario(
      {
        name: "Sunken Archive",
        content:
          "Vast flooded shelves under {{char}} where {{user}} hunts forbidden charts. ".repeat(
            12,
          ),
        firstMes: "Water drips across {{char}} as {{user}} lights a lantern.",
        alternateGreetings: [
          "The bell of {{char}} tolls softly for {{user}}.",
        ],
      },
      scenariosDir,
    );
    const scenB = createScenario(
      {
        name: "Cinder Market",
        content: "Ash and brass stalls of {{char}}.",
      },
      scenariosDir,
    );

    const app = await buildApp({
      logger: false,
      serveStatic: false,
      dataDir,
      imagesDir,
      charactersDir,
      scenariosDir,
      settingsDir,
      personasDir,
    });

    // Create 0-cast blank playthrough with scenarioId + tags + scenario greeting
    const createRes = await app.inject({
      method: "POST",
      url: "/api/playthroughs",
      payload: {
        name: "Archive Dive",
        blank: true,
        castIds: [],
        scenarioId: scenA.id,
        tags: ["theme:mystery", "setting:ruins"],
        cardGreeting: {
          source: "scenario",
          scenarioId: scenA.id,
          greetingIndex: 1,
        },
      },
    });
    expect(createRes.statusCode).toBe(201);
    const created = createRes.json() as Playthrough;
    expect(created.scenarioId).toBe(scenA.id);
    expect(created.tags).toEqual(["theme:mystery", "setting:ruins"]);
    expect(created.messages).toHaveLength(1);
    expect(created.messages[0]?.content).toContain("The bell of Sunken Archive");
    expect(created.headSwipeState?.candidates).toHaveLength(2);
    expect(created.headSwipeState?.activeIndex).toBe(1);

    // Context usage reflects the attached large scenario card
    const usageAttached = (
      await app.inject({
        method: "GET",
        url: `/api/playthroughs/${created.id}/context-usage`,
      })
    ).json() as { estimated: number };

    // Swap scenario via PATCH /api/playthroughs/:id/context
    const swapRes = await app.inject({
      method: "PATCH",
      url: `/api/playthroughs/${created.id}/context`,
      payload: { scenarioId: scenB.id },
    });
    expect(swapRes.statusCode).toBe(200);
    expect((swapRes.json() as Playthrough).scenarioId).toBe(scenB.id);

    // Detach scenario via PUT with null
    const detachNullRes = await app.inject({
      method: "PUT",
      url: `/api/playthroughs/${created.id}/context`,
      payload: { scenarioId: null },
    });
    expect(detachNullRes.statusCode).toBe(200);
    expect((detachNullRes.json() as Playthrough).scenarioId).toBeUndefined();

    const usageDetached = (
      await app.inject({
        method: "GET",
        url: `/api/playthroughs/${created.id}/context-usage`,
      })
    ).json() as { estimated: number };
    expect(usageAttached.estimated).toBeGreaterThan(usageDetached.estimated);

    // Re-attach then detach via empty string ""
    const reattach = updatePlaythroughContextAction(dataDir, created.id, {
      scenarioId: scenA.id,
    });
    expect(reattach.ok && reattach.state.scenarioId).toBe(scenA.id);
    const detachEmpty = updatePlaythroughContextAction(dataDir, created.id, {
      scenarioId: "",
    });
    expect(detachEmpty.ok && detachEmpty.state.scenarioId).toBeUndefined();

    await app.close();
  });

  it("POST /api/playthroughs/generate pre-composes Scenario Card + Local Story Hook into ScenarioPreferences.setting, passes composed text to buildOpeningPrompt, and persists scenarioId + tags", async () => {
    const root = makeTempRoot();
    const dataDir = join(root, "playthroughs");
    const imagesDir = join(root, "images");
    const charactersDir = join(root, "characters");
    const scenariosDir = join(root, "scenarios");
    const settingsDir = join(root, "settings");
    const personasDir = join(root, "personas");

    const scen = createScenario(
      {
        name: "Orbital Foundry",
        content: "{{char}} orbits a red dwarf where {{user}} repairs hulls.",
      },
      scenariosDir,
    );

    let receivedPrefs: ScenarioPreferences | null = null;
    let receivedOpeningPrompt = "";
    const fakeSeed: ScenarioSeed = {
      character: { name: "", content: "" },
      startingWorldState: [
        { name: "Low Oxygen", description: "Reserve tanks at 40%." },
      ],
      items: [],
      additionalCharacters: [],
      openingText: "Warning strobes flash across the dock.",
    };

    const fakeProvider: TurnProvider = {
      async generateScenarioSeed(prefs) {
        receivedPrefs = prefs;
        return fakeSeed;
      },
      async generateTurn(input) {
        receivedOpeningPrompt = input.raw;
        return {
          turn: { narrative: "The airlock hisses open." },
        };
      },
      async summarizeChapter() {
        throw new Error("unused");
      },
      async compactStorySoFar() {
        throw new Error("unused");
      },
      async generateCharacterSheet() {
        throw new Error("unused");
      },
      async refineCharacterSheet() {
        throw new Error("unused");
      },
      async reformatCharacterSheet() {
        throw new Error("unused");
      },
      async suggestCharacterTags() {
        throw new Error("unused");
      },
      async brainstormCharacter() {
        throw new Error("unused");
      },
    };

    const fakeManager = new ProviderManager(settingsDir, {}, fetch, scenariosDir);
    vi.spyOn(fakeManager, "getProvider").mockReturnValue(fakeProvider);

    const app = Fastify();
    await app.register(playthroughRoutes, {
      dataDir,
      imagesDir,
      charactersDir,
      scenariosDir,
      settingsDir,
      personasDir,
      manager: fakeManager,
    });

    const genRes = await app.inject({
      method: "POST",
      url: "/api/playthroughs/generate",
      payload: {
        name: "Hull Breach",
        scenarioId: scen.id,
        setting: "A freighter just collided with Bay 4.",
        tags: ["setting:scifi", "theme:survival"],
        openingMode: "fleshedOut",
        allowAdditionalCharacters: false,
      },
    });
    expect(genRes.statusCode).toBe(201);
    const body = genRes.json() as { state: Playthrough };
    expect(body.state.scenarioId).toBe(scen.id);
    expect(body.state.scenarioDescription).toBe(
      "A freighter just collided with Bay 4.",
    );
    expect(body.state.tags).toEqual(["theme:survival", "setting:scifi"]);

    expect(receivedPrefs).not.toBeNull();
    expect(receivedPrefs!.setting).toContain(
      "Orbital Foundry orbits a red dwarf where John Bobbin repairs hulls.",
    );
    expect(receivedPrefs!.setting).toContain("[Local Story Hook]");
    expect(receivedPrefs!.setting).toContain(
      "A freighter just collided with Bay 4.",
    );

    expect(receivedOpeningPrompt).toContain(
      "Orbital Foundry orbits a red dwarf",
    );
    expect(receivedOpeningPrompt).toContain(
      "A freighter just collided with Bay 4.",
    );

    await app.close();
  });

  it("mergeConcurrentPlaythroughEdits preserves mid-turn scenarioId attach/swap/detach and snapshots never overwrite scenarioId", () => {
    const baseline = createBlankPlaythrough("Concurrent Scenario");
    baseline.scenarioId = "scen_old";

    const nextState = structuredClone(baseline);
    nextState.turn = 1;

    // 1. Mid-turn swap on disk
    const onDiskSwap = structuredClone(baseline);
    onDiskSwap.scenarioId = "scen_new";
    mergeConcurrentPlaythroughEdits(onDiskSwap, nextState, baseline);
    expect(nextState.scenarioId).toBe("scen_new");

    // 2. Mid-turn detach on disk
    const nextForDetach = structuredClone(baseline);
    const onDiskDetach = structuredClone(baseline);
    delete onDiskDetach.scenarioId;
    mergeConcurrentPlaythroughEdits(onDiskDetach, nextForDetach, baseline);
    expect(nextForDetach.scenarioId).toBeUndefined();

    // 3. Snapshots exclude scenarioId: restoring an older snapshot preserves current scenarioId
    const snap = takeTurnSnapshot(baseline);
    expect("scenarioId" in snap).toBe(false);
    const live = structuredClone(baseline);
    live.scenarioId = "scen_swapped_midstory";
    restoreSnapshotState(live, snap);
    expect(live.scenarioId).toBe("scen_swapped_midstory");
  });
});

describe("Tranche 1.2 — Criterion 3: Auxiliary scenarioDescription Consumers via resolvePlaythroughScenarioText", () => {
  it("routes resolvePlaythroughScenarioText, impersonate, imageContext, stateActions, suggest-tags, buildOpeningPrompt, and storyExport through dual-source Scenario + Local Hook", async () => {
    const root = makeTempRoot();
    const dataDir = join(root, "playthroughs");
    const imagesDir = join(root, "images");
    const scenariosDir = join(root, "scenarios");
    const settingsDir = join(root, "settings");

    const scen = createScenario(
      {
        name: "Verdant Ring",
        content: "{{char}} is a bioluminescent canopy ruled by {{user}}.",
      },
      scenariosDir,
    );

    const pt = makeCastPlaythrough();
    pt.scenarioId = scen.id;
    pt.scenarioDescription = "Night falls over {{char}} and {{user}}.";
    pt.messages.push({
      id: "msg_1",
      role: "assistant",
      content: "Lantern spores drift through the canopy.",
      createdAt: pt.createdAt,
      turn: 1,
    });
    updatePlaythroughRecord(dataDir, pt);

    const expected =
      "Verdant Ring is a bioluminescent canopy ruled by Rowan.\n\n[Local Story Hook]\nNight falls over Lyra and Rowan.";

    // 1. Helper directly
    expect(resolvePlaythroughScenarioText(pt, scenariosDir)).toBe(expected);

    // 2. Impersonate
    const impMsgs = buildImpersonateMessages(pt, "Look around", 32768, 1024, scenariosDir);
    expect(impMsgs[0]?.content).toContain(`SCENARIO:\n${expected}`);

    // 3. Image context (scene + solo portrait with includeStoryContext)
    expect(buildImageStateBlock(pt, scenariosDir)).toContain(
      `Setting: ${expected}`,
    );
    const portraitCtx = buildCharacterPortraitPromptContext(
      pt,
      pt.characters[0]!,
      DEFAULT_IMAGE_GENERATION_SETTINGS,
      { includeStoryContext: true, scenariosDir },
    );
    expect(portraitCtx.input.stateSummary).toContain(expected);

    // 4. Flesh-out story context in stateActions
    const fleshCtx = buildFleshOutStoryContext(pt, pt.characters[0]!, 4000, {
      scenariosDir,
    });
    expect(fleshCtx).toContain(`Setting: ${expected}`);

    // 5. buildOpeningPrompt
    const openingPrompt = buildOpeningPrompt(
      resolvePlaythroughScenarioText(pt, scenariosDir),
      {
        character: { name: "", content: "" },
        startingWorldState: [],
        items: [],
        additionalCharacters: [],
        openingText: "",
      },
    );
    expect(openingPrompt).toContain(`World context: ${expected}`);

    // 6. Pure storyExport with scenarioCard / resolvedScenarioText + server route
    const mdPure = formatPlaythroughAsMarkdown(pt, { scenarioCard: scen });
    const txtPure = formatPlaythroughAsText(pt, {
      resolvedScenarioText: expected,
    });
    expect(mdPure).toContain(expected);
    expect(txtPure).toContain(expected);

    const archiveApp = Fastify();
    await archiveApp.register(playthroughArchiveRoutes, {
      dataDir,
      imagesDir,
      scenariosDir,
    });
    const exportStoryRes = await archiveApp.inject({
      method: "GET",
      url: `/api/playthroughs/${pt.id}/export-story?format=md`,
    });
    expect(exportStoryRes.statusCode).toBe(200);
    expect(exportStoryRes.body).toContain(expected);
    await archiveApp.close();

    // 7. Tag suggestion route
    let capturedTagStoryContext = "";
    const tagManager = new ProviderManager(settingsDir, {}, fetch, scenariosDir);
    vi.spyOn(tagManager, "getTagProvider").mockReturnValue({
      async suggestPlaythroughTags(input: { storyContext: string }) {
        capturedTagStoryContext = input.storyContext;
        return ["setting:forest"];
      },
    } as unknown as TurnProvider);

    const ptApp = Fastify();
    await ptApp.register(playthroughRoutes, {
      dataDir,
      imagesDir,
      scenariosDir,
      settingsDir,
      manager: tagManager,
    });
    const tagRes = await ptApp.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/suggest-tags`,
      payload: {},
    });
    expect(tagRes.statusCode).toBe(200);
    expect(capturedTagStoryContext).toContain(`[Scenario / Premise]\n${expected}`);
    await ptApp.close();
  });

  it("POST /api/playthroughs/:id/characters/:characterId/portrait/generate forwards isolated scenariosDir when includeStoryContext is true", async () => {
    const root = makeTempRoot("bl-portrait-scen-");
    const dataDir = join(root, "playthroughs");
    const imagesDir = join(root, "images");
    const scenariosDir = join(root, "scenarios");
    const settingsDir = join(root, "settings");

    const scen = createScenario(
      {
        name: "Saffron Observatory",
        content: "{{char}} sits under amber domes observed by {{user}}.",
      },
      scenariosDir,
    );

    const pt = makeCastPlaythrough();
    pt.scenarioId = scen.id;
    pt.scenarioDescription = "Golden dust floats around {{char}}.";
    pt.messages.push({
      id: "msg_portrait_1",
      role: "assistant",
      content: "Lyra adjusts the brass telescope.",
      createdAt: pt.createdAt,
      turn: 1,
    });
    updatePlaythroughRecord(dataDir, pt);

    let capturedTextPromptBody = "";
    const stubFetch: typeof fetch = vi.fn(async (url, init) => {
      const target = String(url);
      if (target.includes("/chat/completions")) {
        capturedTextPromptBody = String(init?.body ?? "");
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    prompt: "1girl, solo, upper body, silver braid, amber dome",
                    negative_prompt: "lowres",
                  }),
                },
                finish_reason: "stop",
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          data: [{ b64_json: PNG_1X1.toString("base64") }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const manager = new ProviderManager(
      settingsDir,
      {},
      stubFetch,
      scenariosDir,
    );
    const textConn = manager.createConnection({
      kind: "text",
      label: "Portrait Writer",
      baseUrl: "https://text.example.test/v1",
      model: "writer-model",
      apiKey: "sk-text",
    });
    manager.setActiveConnection(textConn.id);
    const imgConn = manager.createConnection({
      kind: "image",
      label: "Portrait Renderer",
      baseUrl: "https://img.example.test/v1",
      model: "img-model",
      apiStyle: "openai",
      apiKey: "sk-img",
    });
    manager.setActiveConnection(imgConn.id);

    const app = Fastify();
    await app.register(imageRoutes, {
      dataDir,
      imagesDir,
      settingsDir,
      scenariosDir,
      manager,
      fetchImpl: stubFetch,
    });

    const res = await app.inject({
      method: "POST",
      url: `/api/playthroughs/${pt.id}/characters/${pt.characters[0]!.id}/portrait/generate`,
      payload: { includeStoryContext: true },
    });
    expect(res.statusCode).toBe(200);
    expect(capturedTextPromptBody).toContain(
      "Saffron Observatory sits under amber domes observed by Rowan.",
    );
    expect(capturedTextPromptBody).toContain("[Local Story Hook]");
    expect(capturedTextPromptBody).toContain(
      "Golden dust floats around Lyra.",
    );

    await app.close();
  });
});

describe("Tranche 1.2 — Criterion 4: Cover Priority #3 (Solo Linked Scenario Card Cover)", () => {
  it("resolves Priority #3 solo scenario cover below manual/latest and above cast collage, falling through cleanly when missing or artless", async () => {
    const root = makeTempRoot();
    const dataDir = join(root, "playthroughs");
    const imagesDir = join(root, "images");
    const charactersDir = join(root, "characters");
    const scenariosDir = join(root, "scenarios");

    const scenWithArt = createScenario(
      { name: "Neon Bastion", content: "Cyber spires." },
      scenariosDir,
    );
    const updatedScen = await saveScenarioCover(
      scenWithArt.id,
      PNG_1X1,
      "png",
      scenariosDir,
    );
    expect(updatedScen?.avatarUpdatedAt).toBeDefined();

    const scenNoArt = createScenario(
      { name: "Dry Wastes", content: "Dust." },
      scenariosDir,
    );

    const charWithArt = importCharacterCard(
      {
        name: "Kael",
        description: "[Species]: Human",
        personality: "",
        scenario: "",
        creator: "test",
        creatorNotes: "",
        tags: [],
        characterVersion: "1",
      },
      PNG_1X1,
      "png",
      charactersDir,
    ).record;

    const pt = createBlankPlaythrough("Cover Priority", undefined, [charWithArt]);
    pt.scenarioId = scenWithArt.id;
    updatePlaythroughRecord(dataDir, pt);

    // Priority #3 beats Priority #4 cast collage and returns solo scenario cover (no characters field)
    const cache = new Map<
      string,
      { id: string; name: string; avatarUpdatedAt?: number } | null
    >();
    const scenCover = resolvePlaythroughCover(pt, {
      imagesDir,
      dataDir,
      charactersDir,
      scenariosDir,
      scenarioCoverCache: cache,
    });
    expect(scenCover).toEqual({
      source: "scenario",
      scenario: {
        id: scenWithArt.id,
        name: "Neon Bastion",
        avatarUpdatedAt: updatedScen?.avatarUpdatedAt,
      },
    });
    expect(cache.get(scenWithArt.id)?.id).toBe(scenWithArt.id);

    // Priority #2 latest image beats Priority #3 scenario cover
    const latestImg = saveImageBytes(PNG_1X1, "image/png", imagesDir).file;
    pt.galleryImages = [
      { file: latestImg, createdAt: "2026-04-01T00:00:00.000Z" },
    ];
    expect(
      resolvePlaythroughCover(pt, {
        imagesDir,
        dataDir,
        charactersDir,
        scenariosDir,
      }),
    ).toEqual({ source: "latest", file: latestImg });

    // Priority #1 manual beats Priority #2 and #3
    const manualImg = saveImageBytes(
      Buffer.concat([PNG_1X1, Buffer.from("m")]),
      "image/png",
      imagesDir,
    ).file;
    pt.cover = { file: manualImg, updatedAt: "2026-04-01T00:00:00.000Z" };
    expect(
      resolvePlaythroughCover(pt, {
        imagesDir,
        dataDir,
        charactersDir,
        scenariosDir,
      }),
    ).toEqual({ source: "manual", file: manualImg });

    // Fall through to Priority #4 cast collage when scenario has no cover art
    delete pt.cover;
    delete pt.galleryImages;
    pt.scenarioId = scenNoArt.id;
    expect(
      resolvePlaythroughCover(pt, {
        imagesDir,
        dataDir,
        charactersDir,
        scenariosDir,
      })?.source,
    ).toBe("cast");

    // Fall through to Priority #4 cast collage when scenarioId is missing/deleted
    pt.scenarioId = "scen_deleted_from_disk";
    expect(
      resolvePlaythroughCover(pt, {
        imagesDir,
        dataDir,
        charactersDir,
        scenariosDir,
      })?.source,
    ).toBe("cast");

    // GET /api/playthroughs wires scenariosDir + scenarioCoverCache
    pt.scenarioId = scenWithArt.id;
    updatePlaythroughRecord(dataDir, pt);
    const app = Fastify();
    await app.register(playthroughRoutes, {
      dataDir,
      imagesDir,
      charactersDir,
      scenariosDir,
    });
    const listRes = await app.inject({ method: "GET", url: "/api/playthroughs" });
    expect(listRes.statusCode).toBe(200);
    const listed = (
      listRes.json() as { playthroughs: Array<{ id: string; cover: unknown }> }
    ).playthroughs.find((p) => p.id === pt.id);
    expect(listed?.cover).toEqual({
      source: "scenario",
      scenario: {
        id: scenWithArt.id,
        name: "Neon Bastion",
        avatarUpdatedAt: updatedScen?.avatarUpdatedAt,
      },
    });
    await app.close();
  });
});

describe("Tranche 1.2 — Criterion 5: .blplay.zip Archive Import Resilience", () => {
  it("imports non-fatally when linked scenarioId is absent, preserves scenarioId, deduplicates warnings across branches, and emits zero warning when scenario exists", async () => {
    const root = makeTempRoot();
    const srcDataDir = join(root, "src-data");
    const srcImagesDir = join(root, "src-images");
    const dstDataDir = join(root, "dst-data");
    const dstImagesDir = join(root, "dst-images");
    const emptyScenariosDir = join(root, "empty-scenarios");
    const populatedScenariosDir = join(root, "populated-scenarios");

    const scen = createScenario(
      { name: "Clockwork Sea", content: "Gears beneath the tide." },
      populatedScenariosDir,
    );

    const pt = createInitialPlaythrough("Clockwork Voyage");
    pt.scenarioId = scen.id;
    pt.messages.push({
      id: "msg_turn1",
      role: "assistant",
      content: "The brass keel groans.",
      createdAt: pt.createdAt,
      turn: 1,
    });
    updatePlaythroughRecord(srcDataDir, pt);
    branchPlaythroughRecord(srcDataDir, pt.id, "msg_turn1", "Alt Hull");

    const exported = exportPlaythroughArchive(pt.id, {
      dataDir: srcDataDir,
      imagesDir: srcImagesDir,
      includeTimelines: true,
    });
    expect(exported).not.toBeNull();
    expect(exported!.playthroughCount).toBe(2);

    // 1. Import into environment missing the Scenario Card -> succeeds, preserves scenarioId, emits 1 deduped warning
    const missingImport = importPlaythroughArchive(exported!.zip, {
      dataDir: dstDataDir,
      imagesDir: dstImagesDir,
      scenariosDir: emptyScenariosDir,
    });
    expect(missingImport.importedCount).toBe(2);
    expect(missingImport.playthrough.scenarioId).toBe(scen.id);
    const reloaded = getPlaythroughRecord(
      dstDataDir,
      missingImport.playthrough.id,
    );
    expect(reloaded?.scenarioId).toBe(scen.id);
    const scenarioWarnings = missingImport.warnings.filter((w) =>
      w.includes(scen.id),
    );
    expect(scenarioWarnings).toHaveLength(1);

    // 2. Import via route when Scenario Card DOES exist -> zero missing-scenario warnings
    const app = Fastify();
    await app.register(playthroughArchiveRoutes, {
      dataDir: dstDataDir,
      imagesDir: dstImagesDir,
      scenariosDir: populatedScenariosDir,
    });
    const res = await app.inject({
      method: "POST",
      url: "/api/playthroughs/import",
      headers: { "content-type": "application/zip" },
      payload: exported!.zip,
    });
    expect(res.statusCode).toBe(201);
    const routeResult = res.json() as {
      playthrough: Playthrough;
      warnings: string[];
    };
    expect(routeResult.playthrough.scenarioId).toBe(scen.id);
    expect(routeResult.warnings.filter((w) => w.includes(scen.id))).toEqual([]);
    await app.close();
  });
});
