import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { takeTurnSnapshot } from "../src/engine/engine";
import {
  ImageGenerationSettingsSchema,
  type Playthrough,
  type PromptConfig,
  type PromptPreset,
  type PromptPresetModule,
  type RegexScript,
  type StatePatch,
} from "../src/schemas";
import {
  AI_TASK_KEYS,
  type AiTaskKey,
  type TaskProviderOverrides,
} from "../src/schemas/settingsDefaults";
import { loadAppSettings, saveAppSettings } from "../src/server/appSettingsStore";
import { resolvePlaythroughPromptConfig } from "../src/server/promptConfigStore";
import { MockProvider } from "../src/server/provider";
import { ProviderManager } from "../src/server/providerManager";
import { playthroughRoutes } from "../src/server/routes/playthroughs";
import { turnRoutes } from "../src/server/routes/turns";
import { updatePlaythroughContextAction } from "../src/server/stateActions";
import {
  createPlaythroughRecord,
  getPlaythroughRecord,
  updatePlaythroughRecord,
} from "../src/server/store";
import { loadPresets, savePresets } from "../src/server/stores/presets";
import {
  commitPlaythroughTwoPhase,
  executeTurn,
  type TokenUsage,
} from "../src/server/turnActions";

const tempDirs: string[] = [];
const apps: FastifyInstance[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeModule(
  id: string,
  content: string,
  order: number,
  enabled = true,
): PromptPresetModule {
  return {
    id,
    name: `Module ${id}`,
    description: `Description for ${id}`,
    content,
    order,
    enabled,
    role: "system",
  };
}

function makeRegexScript(
  id: string,
  findRegex: string,
  replaceString: string,
  promptOnly = true,
): RegexScript {
  return {
    id,
    scriptName: `Script ${id}`,
    findRegex,
    replaceString,
    trimStrings: [],
    placement: [1, 2],
    disabled: false,
    markdownOnly: false,
    promptOnly,
    runOnEdit: false,
    substituteRegex: 0,
    minDepth: null,
    maxDepth: null,
  };
}

function makePreset(
  id: string,
  name: string,
  readonly: boolean,
  moduleContent: string,
  options?: {
    extraModules?: PromptPresetModule[];
    squashSystemMessages?: boolean;
    assistantPrefill?: string;
    regexScripts?: RegexScript[];
    positivePrefix?: string;
    sectionName?: string;
  },
): PromptPreset {
  return {
    id,
    name,
    readonly,
    modules: {
      turn: options?.extraModules ?? [makeModule(`${id}_sys`, moduleContent, 1)],
    },
    characterFormat: {
      sections: [
        {
          name: options?.sectionName ?? "Species",
          order: 1,
          instruction: `Describe ${name} species`,
          examples: ["Human", "Fox"],
          exampleBody: "",
          inline: true,
        },
      ],
    },
    imageGeneration: ImageGenerationSettingsSchema.parse({
      positivePrefix: options?.positivePrefix ?? `${id}_prefix`,
      negativePrefix: `${id}_neg`,
    }),
    ...(options?.squashSystemMessages !== undefined
      ? { squashSystemMessages: options.squashSystemMessages }
      : {}),
    ...(options?.assistantPrefill !== undefined
      ? { assistantPrefill: options.assistantPrefill }
      : {}),
    regexScripts: options?.regexScripts ?? [
      makeRegexScript(`${id}_rx`, `\\b${id}_old\\b`, `${id}_new`, true),
    ],
  };
}

function seedPresetFiles(
  settingsDir: string,
  readonlyPresets: PromptPreset[],
  userPresets: PromptPreset[],
): void {
  writeFileSync(
    join(settingsDir, "prompt-presets.json"),
    JSON.stringify(readonlyPresets, null, 2),
    "utf8",
  );
  savePresets(userPresets, settingsDir);
}

function assertTokenUsageInvariants(
  usage: TokenUsage,
  expectedContextWindow: number,
): void {
  expect(usage.contextWindow).toBe(expectedContextWindow);
  const breakdownValues = Object.values(usage.breakdown);
  expect(Object.keys(usage.breakdown)).toHaveLength(9);
  let sum = 0;
  for (const val of breakdownValues) {
    expect(Number.isFinite(val)).toBe(true);
    expect(val).toBeGreaterThanOrEqual(0);
    sum += val;
  }
  expect(usage.estimated).toBe(sum);
}

afterEach(async () => {
  while (apps.length > 0) {
    await apps.pop()!.close();
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("Phase 10B playthrough overrides, determinism & soak suite", () => {
  it("playthroughOverrideResolvers_DegenerateInputsPrototypeKeysEmptyRegistryAndCrossKindPoisoning_FallbackCleanly", () => {
    // Arrange: seeded presets + distinct Working Prompt Config
    const settingsDir = createTempDir("bl-p10b-unit-settings-");
    const defaultPreset = makePreset(
      "default",
      "Default",
      true,
      "SHIPPED_DEFAULT_SYS",
    );
    const noirPreset = makePreset("noir", "Noir", false, "SAVED_NOIR_SYS");
    seedPresetFiles(settingsDir, [defaultPreset], [noirPreset]);

    const workingConfig: PromptConfig = {
      modules: {
        turn: [makeModule("working_sys", "LIVE_WORKING_SCRATCHPAD", 1)],
      },
      characterFormat: {
        sections: [
          {
            name: "Species",
            order: 1,
            instruction: "Working spec",
            examples: ["Human"],
            exampleBody: "",
            inline: true,
          },
        ],
      },
      imageGeneration: ImageGenerationSettingsSchema.parse({
        positivePrefix: "working_prefix",
      }),
    };
    saveAppSettings(settingsDir, {
      activePresetId: "default",
      promptConfig: workingConfig,
    });

    // Act & Assert 1: Degenerate, valid padded, and prototype-key preset inputs
    const unpinnedInputs: Array<string | null | undefined> = [
      undefined,
      null,
      "",
      " \t\n ",
    ];
    for (const input of unpinnedInputs) {
      const resolved = resolvePlaythroughPromptConfig(settingsDir, input);
      expect(resolved.pinned).toBe(false);
      expect(resolved.missingPin).toBe(false);
      expect(resolved.promptConfig.modules.turn[0]?.content).toBe(
        "LIVE_WORKING_SCRATCHPAD",
      );
    }

    const paddedNoir = resolvePlaythroughPromptConfig(settingsDir, "  noir  ");
    expect(paddedNoir.pinned).toBe(true);
    expect(paddedNoir.missingPin).toBe(false);
    expect(paddedNoir.id).toBe("noir");
    expect(paddedNoir.promptConfig.modules.turn[0]?.content).toBe(
      "SAVED_NOIR_SYS",
    );

    for (const protoKey of ["__proto__", "constructor", "toString"]) {
      const resolved = resolvePlaythroughPromptConfig(settingsDir, protoKey);
      expect(resolved.pinned).toBe(false);
      expect(resolved.missingPin).toBe(true);
      expect(resolved.promptConfig.modules.turn[0]?.content).toBe(
        "LIVE_WORKING_SCRATCHPAD",
      );
    }

    // Fresh empty directory with missing or empty prompt-presets.json and no user-settings.json
    const trulyEmptyDir = createTempDir("bl-p10b-unit-missing-");
    const missingResolved = resolvePlaythroughPromptConfig(trulyEmptyDir, "noir");
    expect(missingResolved.pinned).toBe(false);
    expect(missingResolved.missingPin).toBe(true);
    expect(missingResolved.promptConfig).toEqual({ modules: { turn: [] } });
    expect(missingResolved.promptConfig.modules.turn).toEqual([]);

    const emptyDir = createTempDir("bl-p10b-unit-empty-");
    writeFileSync(join(emptyDir, "prompt-presets.json"), "[]", "utf8");
    const emptyResolved = resolvePlaythroughPromptConfig(emptyDir, "noir");
    expect(emptyResolved.pinned).toBe(false);
    expect(emptyResolved.missingPin).toBe(true);
    expect(emptyResolved.promptConfig).toEqual({ modules: { turn: [] } });
    expect(emptyResolved.promptConfig.modules.turn).toEqual([]);

    // Act & Assert 2: Empty-registry ProviderManager (0 connections / mock mode)
    const emptyRegDir = createTempDir("bl-p10b-unit-empty-reg-");
    const emptyManager = new ProviderManager(emptyRegDir);
    expect(
      emptyManager.resolvePlaythroughTextProviderId("deleted_conn"),
    ).toBeUndefined();
    const fallbackProvider = emptyManager.getPlaythroughProvider("deleted_conn");
    expect(fallbackProvider).toBeInstanceOf(MockProvider);
    expect(fallbackProvider.constructor.name).toBe("MockProvider");
    expect(emptyManager.getPlaythroughProviderConfig("deleted_conn")).toBeNull();
    expect(emptyManager.getPlaythroughContextWindow("deleted_conn")).toBe(
      32768,
    );
    expect(emptyManager.getPlaythroughMaxTokens("deleted_conn")).toBe(1200);
    expect(
      emptyManager.resolvePlaythroughTaskProviderId(
        "chapter",
        "deleted_conn",
        "also_deleted",
      ),
    ).toBeUndefined();

    // Act & Assert 3: Cross-kind & partial-poisoning precedence
    const regDir = createTempDir("bl-p10b-unit-reg-");
    const manager = new ProviderManager(regDir);
    const activeConn = manager.createConnection({
      id: "conn_active",
      label: "Active Text",
      baseUrl: "http://127.0.0.1:4101/v1",
      model: "model-active",
      kind: "text",
      contextWindow: 16384,
      maxTokens: 1024,
    });
    const pinnedConn = manager.createConnection({
      id: "conn_pinned",
      label: "Pinned Text",
      baseUrl: "http://127.0.0.1:4102/v1",
      model: "model-pinned",
      kind: "text",
      contextWindow: 32768,
      maxTokens: 2048,
    });
    const imageConn = manager.createConnection({
      id: "conn_image",
      label: "Image Endpoint",
      baseUrl: "http://127.0.0.1:4103/v1",
      model: "model-image",
      kind: "image",
      apiStyle: "openai",
      promptProviderId: "deleted_writer",
    });
    manager.setActiveConnection(activeConn.id);

    // Task unset: image explicit override is rejected; pinned playthrough text wins
    expect(
      manager.resolvePlaythroughTaskProviderId(
        "chapter",
        `  ${pinnedConn.id}  `,
        imageConn.id,
      ),
    ).toBe(pinnedConn.id);

    // Task set to deleted connection: still falls back cleanly to pinnedConn, not activeConn
    manager.setTaskProviderOverrides({ chapter: "deleted_task" });
    expect(
      manager.resolvePlaythroughTaskProviderId(
        "chapter",
        `  ${pinnedConn.id}  `,
        imageConn.id,
      ),
    ).toBe(pinnedConn.id);

    // Image prompt config with deleted writer or cross-kind self-reference falls back to pinnedConn
    const storedImageConn = manager.imageConnectionById(imageConn.id)!;
    const resolvedFromDeletedWriter = manager.resolveImagePromptConfig(
      storedImageConn,
      pinnedConn.id,
    );
    expect(resolvedFromDeletedWriter?.model).toBe(pinnedConn.model);
    expect(resolvedFromDeletedWriter?.providerId).toBe(pinnedConn.id);

    const resolvedFromCrossKindWriter = manager.resolveImagePromptConfig(
      { ...storedImageConn, promptProviderId: imageConn.id },
      pinnedConn.id,
    );
    expect(resolvedFromCrossKindWriter?.model).toBe(pinnedConn.model);
    expect(resolvedFromCrossKindWriter?.providerId).toBe(pinnedConn.id);
  });

  it("dualRunRegistryAndPresetChurn_ProducesBitIdenticalPrecedence_ZeroCrossKindLeaks_AndCloneIsolation", () => {
    const runChurnScenario = (seed: number) => {
      const dir = createTempDir(`bl-p10b-churn-${seed}-`);
      const rng = mulberry32(seed);
      const manager = new ProviderManager(dir);

      const textConns: Array<{
        id: string;
        logicalIndex: number;
        model: string;
      }> = [];
      const textIndexById = new Map<string, number>();
      const imageConns: Array<{
        id: string;
        logicalIndex: number;
        model: string;
      }> = [];

      const contextChoices = [4096, 8192, 16384, 32768, 65536];
      const maxTokenChoices = [512, 768, 1024, 1200, 1536, 2048];

      for (let i = 0; i < 8; i += 1) {
        const created = manager.createConnection({
          id: `churn_text_${i}`,
          label: `Churn Text ${i}`,
          baseUrl: `http://127.0.0.1:${5100 + i}/v1`,
          model: `text-model-${i}`,
          kind: "text",
          contextWindow:
            contextChoices[Math.floor(rng() * contextChoices.length)],
          maxTokens:
            maxTokenChoices[Math.floor(rng() * maxTokenChoices.length)],
        });
        textConns.push({ id: created.id, logicalIndex: i, model: created.model });
        textIndexById.set(created.id, i);
      }

      for (let i = 0; i < 3; i += 1) {
        const writerTarget =
          i % 2 === 0
            ? textConns[Math.floor(rng() * textConns.length)].id
            : null;
        const created = manager.createConnection({
          id: `churn_image_${i}`,
          label: `Churn Image ${i}`,
          baseUrl: `http://127.0.0.1:${6100 + i}/v1`,
          model: `image-model-${i}`,
          kind: "image",
          apiStyle: "openai",
          promptProviderId: writerTarget,
        });
        imageConns.push({
          id: created.id,
          logicalIndex: 100 + i,
          model: created.model,
        });
      }

      const allImageIds = new Set(imageConns.map((c) => c.id));
      const allImageModels = new Set(imageConns.map((c) => c.model));

      const defaultPreset = makePreset(
        "default",
        "Default",
        true,
        "DEFAULT_CHURN_SYS",
      );
      let userPresets: PromptPreset[] = [];
      for (let i = 0; i < 8; i += 1) {
        userPresets.push(
          makePreset(
            `preset_churn_${i}`,
            `Preset Churn ${i}`,
            false,
            `PRESET_SYS_${i}`,
            {
              positivePrefix: `pos_${i}`,
              sectionName: `Section_${i % 4}`,
            },
          ),
        );
      }
      seedPresetFiles(dir, [defaultPreset], userPresets);

      const workingConfig: PromptConfig = {
        modules: {
          turn: [makeModule("working_churn", "WORKING_CHURN_SYS", 1)],
        },
        characterFormat: {
          sections: [
            {
              name: "WorkingSection",
              order: 1,
              instruction: "Working instruction",
              examples: ["ExA"],
              exampleBody: "",
              inline: false,
            },
          ],
        },
        imageGeneration: ImageGenerationSettingsSchema.parse({
          positivePrefix: "working_pos",
        }),
        regexScripts: [
          makeRegexScript("working_rx", "alpha", "omega", true),
        ],
      };
      saveAppSettings(dir, {
        activePresetId: "default",
        promptConfig: workingConfig,
      });

      const survivingText = [...textConns];
      const survivingImage = [...imageConns];
      const deletedConnIds: string[] = [];
      const deletedPresetIds: string[] = [];

      // 10 deterministic churn steps deleting 4 connections and 4 user presets
      for (let step = 0; step < 10; step += 1) {
        if (survivingText.length > 0) {
          const activePick =
            survivingText[Math.floor(rng() * survivingText.length)];
          manager.setActiveConnection(activePick.id);
        }
        if (survivingImage.length > 0 && step % 5 === 0) {
          const activeImg =
            survivingImage[Math.floor(rng() * survivingImage.length)];
          manager.setActiveConnection(activeImg.id);
        }

        const taskPatch: TaskProviderOverrides = {};
        for (const task of AI_TASK_KEYS) {
          const roll = rng();
          if (roll < 0.5 && survivingText.length > 0) {
            taskPatch[task] =
              survivingText[Math.floor(rng() * survivingText.length)].id;
          } else if (roll < 0.75) {
            taskPatch[task] = null;
          } else if (roll < 0.9 && deletedConnIds.length > 0) {
            taskPatch[task] =
              deletedConnIds[Math.floor(rng() * deletedConnIds.length)];
          } else if (survivingImage.length > 0) {
            taskPatch[task] =
              survivingImage[Math.floor(rng() * survivingImage.length)].id;
          } else {
            taskPatch[task] = null;
          }
        }
        manager.setTaskProviderOverrides(taskPatch);

        // Delete 4 connections (3 text + 1 image across 4 steps)
        if (step % 2 === 0 && deletedConnIds.length < 4) {
          const deleteImg =
            deletedConnIds.length === 2 && survivingImage.length > 1;
          const pool = deleteImg ? survivingImage : survivingText;
          const idx = Math.floor(rng() * pool.length);
          const [removed] = pool.splice(idx, 1);
          manager.deleteConnection(removed.id);
          deletedConnIds.push(removed.id);
        }

        // Delete 4 user presets across 4 steps
        if (step % 2 === 1 && deletedPresetIds.length < 4 && userPresets.length > 1) {
          const idx = Math.floor(rng() * userPresets.length);
          const [removed] = userPresets.splice(idx, 1);
          deletedPresetIds.push(removed.id);
          savePresets(userPresets, dir);
        }
      }

      const pickConnProbe = (): string | null | undefined => {
        const roll = rng();
        if (roll < 0.35 && survivingText.length > 0) {
          const id = survivingText[Math.floor(rng() * survivingText.length)].id;
          return rng() < 0.3 ? `  ${id}  ` : id;
        }
        if (roll < 0.55 && deletedConnIds.length > 0) {
          return deletedConnIds[Math.floor(rng() * deletedConnIds.length)];
        }
        if (roll < 0.75 && imageConns.length > 0) {
          return imageConns[Math.floor(rng() * imageConns.length)].id;
        }
        const blanks = ["", "   ", null, undefined] as const;
        return blanks[Math.floor(rng() * blanks.length)];
      };

      const pickPresetProbe = (): string | null | undefined => {
        const roll = rng();
        if (roll < 0.45 && userPresets.length > 0) {
          const id = userPresets[Math.floor(rng() * userPresets.length)].id;
          return rng() < 0.3 ? ` ${id} ` : id;
        }
        if (roll < 0.65 && deletedPresetIds.length > 0) {
          return deletedPresetIds[Math.floor(rng() * deletedPresetIds.length)];
        }
        if (roll < 0.8) {
          return "default";
        }
        const blanks = ["", "  ", null, undefined] as const;
        return blanks[Math.floor(rng() * blanks.length)];
      };

      const probeMatrix = Array.from({ length: 10 }, () => {
        const ptTextId = pickConnProbe();
        const explicitId = pickConnProbe();
        const presetId = pickPresetProbe();

        const resolvedTextId = manager.resolvePlaythroughTextProviderId(ptTextId);
        const providerCfg = manager.getPlaythroughProviderConfig(ptTextId);
        const contextWindow = manager.getPlaythroughContextWindow(ptTextId);
        const maxTokens = manager.getPlaythroughMaxTokens(ptTextId);

        const taskResolutions = {} as Record<
          AiTaskKey,
          { logicalIndex: number | null; model: string | null }
        >;
        for (const task of AI_TASK_KEYS) {
          const taskId = manager.resolvePlaythroughTaskProviderId(
            task,
            ptTextId,
            explicitId,
          );
          const taskCfg = manager.resolvePlaythroughTaskProviderConfig(
            task,
            ptTextId,
            explicitId,
          );
          if (taskId !== undefined) {
            expect(allImageIds.has(taskId)).toBe(false);
          }
          if (taskCfg) {
            expect(allImageIds.has(taskCfg.providerId)).toBe(false);
            expect(allImageModels.has(taskCfg.model)).toBe(false);
          }
          taskResolutions[task] = {
            logicalIndex:
              taskId !== undefined ? (textIndexById.get(taskId) ?? -1) : null,
            model: taskCfg?.model ?? null,
          };
        }

        const sampleImage =
          survivingImage.length > 0
            ? manager.imageConnectionById(survivingImage[0].id)
            : null;
        const imgPromptCfg = manager.resolveImagePromptConfig(
          sampleImage,
          ptTextId,
        );
        if (imgPromptCfg) {
          expect(allImageIds.has(imgPromptCfg.providerId)).toBe(false);
          expect(allImageModels.has(imgPromptCfg.model)).toBe(false);
        }

        const promptRes = resolvePlaythroughPromptConfig(dir, presetId);

        return {
          resolvedTextLogicalIndex:
            resolvedTextId !== undefined
              ? (textIndexById.get(resolvedTextId) ?? -1)
              : null,
          effectiveModel: providerCfg?.model ?? null,
          contextWindow,
          maxTokens,
          taskResolutions,
          imagePromptLogicalIndex: imgPromptCfg
            ? (textIndexById.get(imgPromptCfg.providerId) ?? -1)
            : null,
          imagePromptModel: imgPromptCfg?.model ?? null,
          promptId: promptRes.id,
          promptPinned: promptRes.pinned,
          promptMissingPin: promptRes.missingPin,
          promptConfig: promptRes.promptConfig,
        };
      });

      // Explicit cross-kind leak sweep across all 10 image connection IDs
      for (const img of imageConns) {
        expect(manager.resolvePlaythroughTextProviderId(img.id)).toBeUndefined();
        for (const task of AI_TASK_KEYS) {
          const resolvedTaskId = manager.resolvePlaythroughTaskProviderId(
            task,
            img.id,
            img.id,
          );
          expect(allImageIds.has(resolvedTaskId ?? "")).toBe(false);
          expect(resolvedTaskId).not.toBe(img.id);
          const resolvedTaskCfg = manager.resolvePlaythroughTaskProviderConfig(
            task,
            img.id,
            img.id,
          );
          if (resolvedTaskCfg) {
            expect(allImageModels.has(resolvedTaskCfg.model)).toBe(false);
          }
        }
      }

      return {
        dir,
        probeMatrix,
        survivingPresetIds: userPresets.map((p) => p.id),
      };
    };

    // Act: Dual run with identical seed across two independent directories
    const runA = runChurnScenario(9001);
    const runB = runChurnScenario(9001);

    // Assert 1: 100% bit-identical resolution matrix across runs
    expect(runA.probeMatrix).toHaveLength(10);
    expect(runA.probeMatrix).toEqual(runB.probeMatrix);

    // Assert 2: 25 consecutive destructive mutations do not leak to disk or future calls
    const survivingPresetId = runA.survivingPresetIds[0]!;
    const presetsBefore = JSON.stringify(loadPresets(runA.dir));
    const workingBefore = JSON.stringify(
      loadAppSettings(runA.dir).promptConfig,
    );
    const baselinePinned = resolvePlaythroughPromptConfig(
      runA.dir,
      survivingPresetId,
    );
    const baselineWorking = resolvePlaythroughPromptConfig(runA.dir, null);

    for (let i = 0; i < 25; i += 1) {
      const targetId = i % 2 === 0 ? survivingPresetId : null;
      const res = resolvePlaythroughPromptConfig(runA.dir, targetId);
      res.promptConfig.modules.turn.push(
        makeModule(`dirty_${i}`, "DIRTY_CONTENT", 999, true),
      );
      if (res.promptConfig.modules.turn[0]) {
        res.promptConfig.modules.turn[0].content = "DIRTY_MOD";
      }
      if (res.promptConfig.regexScripts?.[0]) {
        res.promptConfig.regexScripts[0].findRegex = "DIRTY_REGEX";
      }
      res.promptConfig.regexScripts?.pop();
      if (res.promptConfig.characterFormat?.sections[0]) {
        res.promptConfig.characterFormat.sections[0].name = "DIRTY";
        res.promptConfig.characterFormat.sections[0].examples.push("DIRTY_EX");
      }
      if (res.promptConfig.imageGeneration) {
        res.promptConfig.imageGeneration.positivePrefix = "DIRTY";
        res.promptConfig.imageGeneration.negativePrefix = "DIRTY_NEG";
      }
    }

    expect(JSON.stringify(loadPresets(runA.dir))).toBe(presetsBefore);
    expect(JSON.stringify(loadAppSettings(runA.dir).promptConfig)).toBe(
      workingBefore,
    );
    expect(
      resolvePlaythroughPromptConfig(runA.dir, survivingPresetId),
    ).toEqual(baselinePinned);
    expect(resolvePlaythroughPromptConfig(runA.dir, null)).toEqual(
      baselineWorking,
    );
  }, 20_000);

  it("multiTurnPinChurnAndStarvedWindowSoak_ClampsTokenCalibration_AndPreservesBudgetAccounting", async () => {
    // Arrange: isolated Fastify harness + deterministic fetchImpl + 3 connections + 3 presets
    const root = createTempDir("bl-p10b-soak-");
    const dataDir = join(root, "playthroughs");
    const settingsDir = join(root, "data");
    const imagesDir = join(root, "images");
    const personasDir = join(root, "personas");
    const charactersDir = join(root, "characters");

    const rng = mulberry32(10101);
    const ratios = [0.2, 1.75, 9.5];
    let providerCallIndex = 0;
    const observedHistoryCounts: Array<{
      callIndex: number;
      historyCount: number;
    }> = [];

    const fetchImpl: typeof fetch = async (_input, init) => {
      const idx = providerCallIndex;
      providerCallIndex += 1;
      const bodyStr =
        typeof init?.body === "string"
          ? init.body
          : String(init?.body ?? "{}");
      const parsed = JSON.parse(bodyStr) as {
        messages?: Array<{ role: string; content: string }>;
      };
      const outgoing = parsed.messages ?? [];
      const nonSystem = outgoing.filter((m) => m.role !== "system");
      const historyCount = Math.max(0, nonSystem.length - 1);
      observedHistoryCounts.push({ callIndex: idx, historyCount });

      const totalChars = outgoing.reduce(
        (sum, m) => sum + m.content.length,
        0,
      );
      const roughEstimate = Math.max(1, Math.ceil(totalChars / 4));
      const ratio = ratios[idx % ratios.length];
      const promptTokens = Math.max(1, Math.round(roughEstimate * ratio));

      const wordTag = Math.floor(rng() * 10000);
      const assistantPayload = {
        narrative: `Soak reply #${idx} (${wordTag}): lanterns flicker along the stone quay while rain sweeps across the cobblestones.`,
        choices: [`Inspect quay ${idx}`, `Question watchman ${idx}`],
      };

      return new Response(
        JSON.stringify({
          choices: [
            {
              message: { content: JSON.stringify(assistantPayload) },
              finish_reason: "stop",
            },
          ],
          usage: {
            prompt_tokens: promptTokens,
            completion_tokens: 32,
          },
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        },
      );
    };

    const manager = new ProviderManager(settingsDir, process.env, fetchImpl);
    const connWide = manager.createConnection({
      id: "conn_wide",
      label: "Wide Window",
      baseUrl: "http://127.0.0.1:4201/v1",
      model: "model-wide",
      kind: "text",
      contextWindow: 65536,
      maxTokens: 1200,
    });
    const connTight = manager.createConnection({
      id: "conn_tight",
      label: "Tight Window",
      baseUrl: "http://127.0.0.1:4202/v1",
      model: "model-tight",
      kind: "text",
      contextWindow: 4096,
      maxTokens: 1024,
    });
    const connStarved = manager.createConnection({
      id: "conn_starved",
      label: "Starved Window",
      baseUrl: "http://127.0.0.1:4203/v1",
      model: "model-starved",
      kind: "text",
      contextWindow: 1024,
      maxTokens: 1500,
    });
    manager.setActiveConnection(connWide.id);

    const heavyParagraph = Array.from(
      { length: 25 },
      (_, w) => `word${w}`,
    ).join(" ");
    const heavyModules: PromptPresetModule[] = Array.from(
      { length: 24 },
      (_, m) => makeModule(`heavy_${m}`, `Section ${m}: ${heavyParagraph}`, m + 1),
    );

    const defaultPreset = makePreset("default", "Default", true, "DEFAULT_SYS");
    const heavyPreset = makePreset(
      "preset_heavy",
      "Heavy Preset",
      false,
      "HEAVY_UNUSED",
      {
        extraModules: heavyModules,
        assistantPrefill: "[Narrator]:",
        regexScripts: [
          makeRegexScript("rx_heavy", "\\s{2,}", " ", true),
        ],
      },
    );
    const leanPreset: PromptPreset = {
      id: "preset_lean",
      name: "Lean Preset",
      readonly: false,
      modules: { turn: [] },
      squashSystemMessages: false,
    };
    seedPresetFiles(settingsDir, [defaultPreset], [heavyPreset, leanPreset]);
    saveAppSettings(settingsDir, {
      activePresetId: "default",
      promptConfig: {
        modules: { turn: [makeModule("working_default", "WORKING_SYS", 1)] },
      },
    });

    const app = Fastify();
    apps.push(app);
    await app.register(playthroughRoutes, {
      dataDir,
      imagesDir,
      settingsDir,
      personasDir,
      charactersDir,
      manager,
    });
    await app.register(turnRoutes, {
      dataDir,
      imagesDir,
      settingsDir,
      manager,
    });

    const createRes = await app.inject({
      method: "POST",
      url: "/api/playthroughs",
      payload: { name: "Budget Calibration Soak" },
    });
    expect(createRes.statusCode).toBe(201);
    const createdPt = createRes.json() as Playthrough;

    const pinSchedule: Array<{
      turn: number;
      textProviderId: string | null;
      presetId: string | null;
    }> = [
      { turn: 1, textProviderId: connWide.id, presetId: "default" },
      { turn: 5, textProviderId: connTight.id, presetId: "preset_heavy" },
      { turn: 9, textProviderId: connStarved.id, presetId: "preset_heavy" },
      { turn: 13, textProviderId: connTight.id, presetId: "preset_lean" },
      { turn: 17, textProviderId: null, presetId: null },
    ];
    const scheduleByTurn = new Map(pinSchedule.map((p) => [p.turn, p]));

    let sawLowClamp = false;
    let sawHighClamp = false;
    let sawInterior = false;
    let sawStarvedDrop = false;

    for (let turn = 1; turn <= 20; turn += 1) {
      const pinChange = scheduleByTurn.get(turn);
      if (pinChange) {
        const ctxRes = await app.inject({
          method: "PUT",
          url: `/api/playthroughs/${createdPt.id}/context`,
          payload: {
            textProviderId: pinChange.textProviderId,
            presetId: pinChange.presetId,
          },
        });
        expect(ctxRes.statusCode).toBe(200);
        const ctxState = ctxRes.json() as Playthrough;

        const usageRes = await app.inject({
          method: "GET",
          url: `/api/playthroughs/${createdPt.id}/context-usage`,
        });
        expect(usageRes.statusCode).toBe(200);
        const usageBody = usageRes.json() as TokenUsage;
        assertTokenUsageInvariants(
          usageBody,
          manager.getPlaythroughContextWindow(ctxState.textProviderId),
        );
        if (turn === 9) {
          expect(usageBody.droppedHistoryMessages ?? 0).toBeGreaterThan(0);
        }
      }

      const padding = Array.from(
        { length: 12 },
        (_, k) => `clue_${turn}_${k}`,
      ).join(" ");
      const turnRes = await app.inject({
        method: "POST",
        url: "/api/turn",
        payload: {
          playthroughId: createdPt.id,
          input: `TURN_${turn}_USER: Search the dockyard ${padding}.`,
          suggestedChoicesEnabled: true,
        },
      });
      expect(turnRes.statusCode).toBe(200);
      const turnBody = turnRes.json() as {
        state: Playthrough;
        tokenUsage: TokenUsage;
      };

      const cal = turnBody.state.tokenCalibration;
      expect(cal).toBeDefined();
      expect(Number.isFinite(cal)).toBe(true);
      expect(cal!).toBeGreaterThanOrEqual(1);
      expect(cal!).toBeLessThanOrEqual(4);
      if (cal === 1) sawLowClamp = true;
      else if (cal === 4) sawHighClamp = true;
      else sawInterior = true;

      assertTokenUsageInvariants(
        turnBody.tokenUsage,
        manager.getPlaythroughContextWindow(turnBody.state.textProviderId),
      );

      if (turn >= 9 && turn <= 12) {
        expect(turnBody.tokenUsage.droppedHistoryMessages ?? 0).toBeGreaterThan(
          0,
        );
        sawStarvedDrop = true;
        const lastFetchCall =
          observedHistoryCounts[observedHistoryCounts.length - 1];
        expect(lastFetchCall?.historyCount).toBeGreaterThanOrEqual(2);
      }

      if (turn === 10 || turn === 20) {
        const headMsg = turnBody.state.messages.at(-1)!;
        const retryRes = await app.inject({
          method: "POST",
          url: `/api/playthroughs/${createdPt.id}/retry`,
          payload: {
            messageId: headMsg.id,
            mode: "swipe",
            suggestedChoicesEnabled: true,
          },
        });
        expect(retryRes.statusCode).toBe(200);
        const retryBody = retryRes.json() as {
          state: Playthrough;
          tokenUsage: TokenUsage;
        };
        const retryCal = retryBody.state.tokenCalibration;
        expect(Number.isFinite(retryCal)).toBe(true);
        expect(retryCal!).toBeGreaterThanOrEqual(1);
        expect(retryCal!).toBeLessThanOrEqual(4);
        assertTokenUsageInvariants(
          retryBody.tokenUsage,
          manager.getPlaythroughContextWindow(retryBody.state.textProviderId),
        );
        if (turn === 10) {
          expect(
            retryBody.tokenUsage.droppedHistoryMessages ?? 0,
          ).toBeGreaterThan(0);
          const retryFetchCall =
            observedHistoryCounts[observedHistoryCounts.length - 1];
          expect(retryFetchCall?.historyCount).toBeGreaterThanOrEqual(2);
        }

        const swipeRes = await app.inject({
          method: "POST",
          url: `/api/playthroughs/${createdPt.id}/swipe`,
          payload: {
            messageId: headMsg.id,
            index: 0,
          },
        });
        expect(swipeRes.statusCode).toBe(200);
        const swipeBody = swipeRes.json() as { state: Playthrough };
        expect(swipeBody.state.tokenCalibration).toBe(retryCal);
        expect(Number.isFinite(swipeBody.state.tokenCalibration)).toBe(true);
        expect(swipeBody.state.tokenCalibration!).toBeGreaterThanOrEqual(1);
        expect(swipeBody.state.tokenCalibration!).toBeLessThanOrEqual(4);
      }
    }

    expect(sawLowClamp).toBe(true);
    expect(sawInterior).toBe(true);
    expect(sawHighClamp).toBe(true);
    expect(sawStarvedDrop).toBe(true);
  }, 20_000);

  it("concurrentTwoPhasePinMerges_AndCrossPresetSwipeWalk_ZeroSpuriousConflictsAndExactReplay", async () => {
    const rng = mulberry32(4242);

    // ── Part A: 30 Concurrent Two-Phase Pin Merges ──
    const rootA = createTempDir("bl-p10b-partA-");
    const dataDirA = join(rootA, "playthroughs");
    const personasDirA = join(rootA, "personas");
    const charactersDirA = join(rootA, "characters");

    const ptA = createPlaythroughRecord(
      dataDirA,
      "Two-Phase Merge Soak",
      undefined,
      undefined,
      undefined,
      undefined,
      { personasDir: personasDirA, charactersDir: charactersDirA },
    );
    const seedExec = await executeTurn(
      ptA,
      "Seed opening turn.",
      new MockProvider(),
      true,
    );
    updatePlaythroughRecord(dataDirA, seedExec.state);

    const providerChoices: Array<string | null> = ["conn_a", null, "conn_b"];
    const presetChoices: Array<string | null> = [
      "preset_alpha",
      null,
      "preset_beta",
    ];

    for (let i = 0; i < 30; i += 1) {
      const baseline = getPlaythroughRecord(dataDirA, ptA.id)!;
      const nextState: Playthrough = structuredClone(baseline);
      const snap = takeTurnSnapshot(baseline);
      const now = new Date(Date.UTC(2026, 0, 1, 0, 0, i + 1)).toISOString();
      const uId = `msg_u_soak_${i}`;
      const aId = `msg_a_soak_${i}`;

      nextState.turn += 1;
      nextState.messages.push(
        {
          id: uId,
          role: "user",
          content: `Player action ${i}`,
          createdAt: now,
          turn: nextState.turn,
        },
        {
          id: aId,
          role: "assistant",
          content: `Assistant outcome ${i}`,
          createdAt: now,
          turn: nextState.turn,
        },
      );
      nextState.snapshots = {
        ...(nextState.snapshots ?? {}),
        [aId]: snap,
      };
      nextState.updatedAt = now;

      const textProviderId =
        providerChoices[Math.floor(rng() * providerChoices.length)];
      const presetId =
        presetChoices[Math.floor(rng() * presetChoices.length)];
      const authorNote =
        rng() < 0.25
          ? null
          : {
              content: `Concurrent author note #${i}`,
              depth: i % 5,
              enabled: i % 2 === 0,
            };

      const ctxOutcome = updatePlaythroughContextAction(dataDirA, ptA.id, {
        textProviderId,
        presetId,
        authorNote,
      });
      expect(ctxOutcome.ok).toBe(true);
      if (!ctxOutcome.ok) throw new Error(ctxOutcome.error);

      const commitOutcome = await commitPlaythroughTwoPhase(
        dataDirA,
        ptA.id,
        baseline,
        nextState,
        "soak turn",
      );
      expect(commitOutcome.ok).toBe(true);
      if (!commitOutcome.ok) throw new Error(commitOutcome.error);

      expect(commitOutcome.state.turn).toBe(baseline.turn + 1);
      expect(commitOutcome.state.textProviderId ?? null).toBe(
        ctxOutcome.state.textProviderId ?? null,
      );
      expect(commitOutcome.state.presetId ?? null).toBe(
        ctxOutcome.state.presetId ?? null,
      );
      expect(commitOutcome.state.authorNote).toEqual(
        ctxOutcome.state.authorNote,
      );

      const persisted = getPlaythroughRecord(dataDirA, ptA.id)!;
      expect(persisted.textProviderId ?? null).toBe(
        ctxOutcome.state.textProviderId ?? null,
      );
      expect(persisted.presetId ?? null).toBe(
        ctxOutcome.state.presetId ?? null,
      );
      expect(persisted.authorNote).toEqual(ctxOutcome.state.authorNote);
    }

    // ── Part B: 12-Candidate Cross-Preset Swipe Walk ──
    const rootB = createTempDir("bl-p10b-partB-");
    const dataDirB = join(rootB, "playthroughs");
    const settingsDirB = join(rootB, "data");
    const imagesDirB = join(rootB, "images");
    const personasDirB = join(rootB, "personas");
    const charactersDirB = join(rootB, "characters");

    let candidateGenIndex = 0;
    const observedSystemMarkers: string[] = [];
    const swipeFetchImpl: typeof fetch = async (_input, init) => {
      const k = candidateGenIndex;
      candidateGenIndex += 1;
      const rawReq =
        typeof init?.body === "string"
          ? init.body
          : String(init?.body ?? "{}");
      const reqJson = JSON.parse(rawReq) as {
        messages?: Array<{ role: string; content: string }>;
      };
      const sysText = (reqJson.messages ?? [])
        .filter((m) => m.role === "system")
        .map((m) => m.content)
        .join("\n");
      observedSystemMarkers.push(
        sysText.includes("BETA_SYSTEM_PROMPT")
          ? "BETA"
          : sysText.includes("ALPHA_SYSTEM_PROMPT")
            ? "ALPHA"
            : "OTHER",
      );
      const statePatch: StatePatch = {
        worldStateAdd: [
          {
            name: `WorldCondition_${k}`,
            description: `Active condition for candidate ${k}`,
          },
        ],
        characterAddSimple: [
          {
            name: `Traveler_${k}`,
            description: `Distinct NPC spawned in candidate ${k}`,
            storyRole: `Guide_${k}`,
          },
        ],
        memoryEvents: [
          {
            type: "discovery",
            summary: `Candidate ${k} uncovered clue #${k}`,
            importance: (k % 5) + 1,
            tags: [`cand_${k}`, `Guide_${k}`],
          },
        ],
      };

      const payload = {
        narrative: `Candidate_${k} narrative: the brass astrolabe clicks to notch ${k}.`,
        choices: [`Follow clue ${k}`, `Inspect astrolabe ${k}`],
        statePatch,
      };

      return new Response(
        JSON.stringify({
          choices: [
            {
              message: { content: JSON.stringify(payload) },
              finish_reason: "stop",
            },
          ],
          usage: {
            prompt_tokens: 180 + k * 7,
            completion_tokens: 45,
          },
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        },
      );
    };

    const managerB = new ProviderManager(
      settingsDirB,
      process.env,
      swipeFetchImpl,
    );
    const connA = managerB.createConnection({
      id: "conn_a",
      label: "Conn A",
      baseUrl: "http://127.0.0.1:4301/v1",
      model: "model-alpha",
      kind: "text",
      contextWindow: 32768,
      maxTokens: 1200,
    });
    managerB.setActiveConnection(connA.id);

    const defaultPresetB = makePreset(
      "default",
      "Default",
      true,
      "DEFAULT_B_SYS",
    );
    const presetAlpha = makePreset(
      "preset_alpha",
      "Preset Alpha",
      false,
      "ALPHA_SYSTEM_PROMPT",
    );
    const presetBeta = makePreset(
      "preset_beta",
      "Preset Beta",
      false,
      "BETA_SYSTEM_PROMPT",
    );
    seedPresetFiles(settingsDirB, [defaultPresetB], [presetAlpha, presetBeta]);
    saveAppSettings(settingsDirB, {
      activePresetId: "default",
      promptConfig: {
        modules: { turn: [makeModule("working_b", "WORKING_B", 1)] },
      },
    });

    const appB = Fastify();
    apps.push(appB);
    await appB.register(playthroughRoutes, {
      dataDir: dataDirB,
      imagesDir: imagesDirB,
      settingsDir: settingsDirB,
      personasDir: personasDirB,
      charactersDir: charactersDirB,
      manager: managerB,
    });
    await appB.register(turnRoutes, {
      dataDir: dataDirB,
      imagesDir: imagesDirB,
      settingsDir: settingsDirB,
      manager: managerB,
    });

    const createBRes = await appB.inject({
      method: "POST",
      url: "/api/playthroughs",
      payload: {
        name: "Cross-Preset Swipe Walk",
        textProviderId: connA.id,
        presetId: "preset_alpha",
      },
    });
    expect(createBRes.statusCode).toBe(201);
    const ptB = createBRes.json() as Playthrough;

    type CandidateCapture = {
      worldState: Playthrough["worldState"];
      characters: Playthrough["characters"];
      memoryEvents: Playthrough["memoryEvents"];
      lastContent: string;
    };
    const captures: CandidateCapture[] = [];

    const turn1Res = await appB.inject({
      method: "POST",
      url: "/api/turn",
      payload: {
        playthroughId: ptB.id,
        input: "Examine the brass astrolabe.",
        suggestedChoicesEnabled: true,
      },
    });
    expect(turn1Res.statusCode).toBe(200);
    const turn1Body = turn1Res.json() as { state: Playthrough };
    expect(turn1Body.state.textProviderId).toBe(connA.id);
    expect(turn1Body.state.presetId).toBe("preset_alpha");

    const headMessageId = turn1Body.state.messages.at(-1)!.id;
    captures.push({
      worldState: structuredClone(turn1Body.state.worldState),
      characters: structuredClone(turn1Body.state.characters),
      memoryEvents: structuredClone(turn1Body.state.memoryEvents),
      lastContent: turn1Body.state.messages.at(-1)!.content,
    });

    let lastPresetId = "preset_alpha";
    for (let k = 1; k < 12; k += 1) {
      const targetPreset = k % 2 === 1 ? "preset_beta" : "preset_alpha";
      lastPresetId = targetPreset;

      const ctxRes = await appB.inject({
        method: "PUT",
        url: `/api/playthroughs/${ptB.id}/context`,
        payload: { presetId: targetPreset },
      });
      expect(ctxRes.statusCode).toBe(200);
      const ctxState = ctxRes.json() as Playthrough;
      expect(ctxState.textProviderId).toBe(connA.id);
      expect(ctxState.presetId).toBe(targetPreset);

      const retryRes = await appB.inject({
        method: "POST",
        url: `/api/playthroughs/${ptB.id}/retry`,
        payload: {
          messageId: headMessageId,
          mode: "swipe",
          suggestedChoicesEnabled: true,
        },
      });
      expect(retryRes.statusCode).toBe(200);
      const retryBody = retryRes.json() as { state: Playthrough };
      expect(retryBody.state.textProviderId).toBe(connA.id);
      expect(retryBody.state.presetId).toBe(targetPreset);
      expect(retryBody.state.headSwipeState?.candidates).toHaveLength(k + 1);

      captures.push({
        worldState: structuredClone(retryBody.state.worldState),
        characters: structuredClone(retryBody.state.characters),
        memoryEvents: structuredClone(retryBody.state.memoryEvents),
        lastContent: retryBody.state.messages.at(-1)!.content,
      });
    }

    expect(captures).toHaveLength(12);
    expect(new Set(captures.map((c) => c.lastContent)).size).toBe(12);
    expect(observedSystemMarkers).toEqual(
      Array.from({ length: 12 }, (_, idx) => (idx % 2 === 0 ? "ALPHA" : "BETA")),
    );

    // Build a deterministic 30-hop walk visiting and revisiting all indices 0..11
    const firstPass = Array.from({ length: 12 }, (_, idx) => idx);
    for (let i = firstPass.length - 1; i > 0; i -= 1) {
      const j = Math.floor(rng() * (i + 1));
      [firstPass[i], firstPass[j]] = [firstPass[j], firstPass[i]];
    }
    const walkIndices: number[] = [...firstPass];
    while (walkIndices.length < 30) {
      walkIndices.push(Math.floor(rng() * 12));
    }

    for (const targetIdx of walkIndices) {
      const swipeRes = await appB.inject({
        method: "POST",
        url: `/api/playthroughs/${ptB.id}/swipe`,
        payload: {
          messageId: headMessageId,
          index: targetIdx,
        },
      });
      expect(swipeRes.statusCode).toBe(200);
      const swipeBody = swipeRes.json() as { state: Playthrough };
      const swiped = swipeBody.state;

      expect(swiped.textProviderId).toBe(connA.id);
      expect(swiped.presetId).toBe(lastPresetId);
      expect(swiped.headSwipeState?.activeIndex).toBe(targetIdx);

      const expected = captures[targetIdx];
      expect(swiped.worldState).toEqual(expected.worldState);
      expect(swiped.characters).toEqual(expected.characters);
      expect(swiped.memoryEvents).toEqual(expected.memoryEvents);
      expect(swiped.messages.at(-1)?.content).toBe(expected.lastContent);
    }
  }, 20_000);
});
