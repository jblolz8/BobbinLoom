import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createBlankPlaythrough, parseUserInput } from "../src/engine/engine";
import { ENGINE_MARKER_IDS } from "../src/engine/promptTimeline";
import type { Playthrough, PromptConfig, ScenarioCard } from "../src/schemas";
import type { ProviderTurn, TurnProvider } from "../src/server/provider";
import { assembleTurnPrompt } from "../src/server/provider/promptBuilder";
import { updatePlaythroughContextAction } from "../src/server/stateActions";
import {
  getPlaythroughRecord,
  updatePlaythroughRecord,
} from "../src/server/store";
import {
  executeTurn,
  mergeConcurrentPlaythroughEdits,
  retryAssistantTurn,
  revertAction,
  selectHeadSwipeAction,
  truncateChat,
} from "../src/server/turnActions";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeIsolatedDirs(): { dataDir: string; imagesDir: string } {
  const root = makeTempDir("bl-scen-turn-");
  const dataDir = join(root, "playthroughs");
  const imagesDir = join(root, "images");
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(imagesDir, { recursive: true });
  return { dataDir, imagesDir };
}

function createStubProvider(
  onGenerateTurn: (callIndex: number) => Promise<ProviderTurn> | ProviderTurn,
): TurnProvider {
  let callIndex = 0;
  return {
    async generateTurn(): Promise<ProviderTurn> {
      const idx = callIndex;
      callIndex += 1;
      return onGenerateTurn(idx);
    },
    async generateScenarioSeed() {
      throw new Error("Not implemented in test stub");
    },
    async summarizeChapter() {
      throw new Error("Not implemented in test stub");
    },
    async compactStorySoFar() {
      throw new Error("Not implemented in test stub");
    },
    async generateCharacterSheet() {
      throw new Error("Not implemented in test stub");
    },
    async refineCharacterSheet() {
      throw new Error("Not implemented in test stub");
    },
    async reformatCharacterSheet() {
      throw new Error("Not implemented in test stub");
    },
    async suggestCharacterTags() {
      throw new Error("Not implemented in test stub");
    },
    async brainstormCharacter() {
      throw new Error("Not implemented in test stub");
    },
  };
}

function makeScenarioCard(
  id: string,
  name: string,
  content: string,
  timestamp: string,
): ScenarioCard {
  return {
    id,
    name,
    content,
    tags: [],
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

function makeScenarioPromptConfig(): PromptConfig {
  return {
    modules: {
      turn: [
        {
          id: ENGINE_MARKER_IDS.SCENARIO,
          name: "Scenario",
          description: "Scenario marker",
          content: "",
          order: 1,
          enabled: true,
          marker: true,
        },
        {
          id: ENGINE_MARKER_IDS.CHAT_HISTORY,
          name: "Chat History",
          description: "Chat history marker",
          content: "",
          order: 2,
          enabled: true,
          marker: true,
        },
        {
          id: ENGINE_MARKER_IDS.WORLD_RUNTIME_STATE,
          name: "World & Runtime State",
          description: "World runtime state marker",
          content: "",
          order: 3,
          enabled: true,
          marker: true,
        },
        {
          id: ENGINE_MARKER_IDS.OUTPUT_FORMAT,
          name: "Output Format",
          description: "Output format marker",
          content: "",
          order: 4,
          enabled: true,
          marker: true,
        },
      ],
    },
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

describe("Scenario turn lifecycle hardening", () => {
  it("playthroughScenarioId_ConcurrentAttachSwapDetachDuringRetryAndHeadSwipe_PreservesLiveLink", async () => {
    // Arrange
    const { dataDir, imagesDir } = makeIsolatedDirs();
    const blank = createBlankPlaythrough("Concurrent Scenario Lifecycle");
    expect(blank.scenarioId).toBeUndefined();
    updatePlaythroughRecord(dataDir, blank);

    const turn1Provider = createStubProvider(() => ({
      turn: { narrative: "Turn 1 take 0 narrative.", choices: ["Wait"] },
    }));
    const turn1 = await executeTurn(
      blank,
      "Begin the journey.",
      turn1Provider,
      false,
    );
    const pt = turn1.state;
    updatePlaythroughRecord(dataDir, pt);

    const msgA1 = pt.messages.find((m) => m.role === "assistant");
    expect(msgA1).toBeDefined();
    if (!msgA1) throw new Error("Expected Turn 1 assistant message");
    expect(pt.snapshots?.[msgA1.id]).toBeDefined();
    expect("scenarioId" in (pt.snapshots?.[msgA1.id] ?? {})).toBe(false);

    // Step 1: concurrent attach during swipe retry
    const attachProvider = createStubProvider(() => {
      const ctx = updatePlaythroughContextAction(dataDir, pt.id, {
        scenarioId: "scen_A",
      });
      expect(ctx.ok).toBe(true);
      return {
        turn: { narrative: "Turn 1 take 1 narrative.", choices: ["Proceed"] },
      };
    });
    const step1 = await retryAssistantTurn(
      dataDir,
      pt.id,
      msgA1.id,
      attachProvider,
      false,
      65536,
      undefined,
      undefined,
      imagesDir,
      undefined,
      undefined,
      undefined,
      undefined,
      { mode: "swipe" },
    );
    expect(step1.ok).toBe(true);
    if (!step1.ok) throw new Error(step1.error);
    expect(step1.state.scenarioId).toBe("scen_A");
    expect(step1.state.headSwipeState?.candidates.length).toBe(2);
    expect(step1.state.headSwipeState?.activeIndex).toBe(1);
    expect(getPlaythroughRecord(dataDir, pt.id)?.scenarioId).toBe("scen_A");

    // Step 2: concurrent swap during second swipe retry
    const swapProvider = createStubProvider(() => {
      const ctx = updatePlaythroughContextAction(dataDir, pt.id, {
        scenarioId: "scen_B",
      });
      expect(ctx.ok).toBe(true);
      return {
        turn: { narrative: "Turn 1 take 2 narrative.", choices: ["Retreat"] },
      };
    });
    const step2 = await retryAssistantTurn(
      dataDir,
      pt.id,
      msgA1.id,
      swapProvider,
      false,
      65536,
      undefined,
      undefined,
      imagesDir,
      undefined,
      undefined,
      undefined,
      undefined,
      { mode: "swipe" },
    );
    expect(step2.ok).toBe(true);
    if (!step2.ok) throw new Error(step2.error);
    expect(step2.state.scenarioId).toBe("scen_B");
    expect(step2.state.headSwipeState?.candidates.length).toBe(3);

    // Step 3: rewind head swipe to take 0 captured when scenarioId was undefined
    const step3 = await selectHeadSwipeAction(dataDir, pt.id, msgA1.id, 0);
    expect(step3.ok).toBe(true);
    expect(getPlaythroughRecord(dataDir, pt.id)?.scenarioId).toBe("scen_B");

    // Step 4: concurrent detach during replace retry
    const detachProvider = createStubProvider(() => {
      const ctx = updatePlaythroughContextAction(dataDir, pt.id, {
        scenarioId: null,
      });
      expect(ctx.ok).toBe(true);
      return {
        turn: { narrative: "Turn 1 replaced narrative.", choices: ["Inspect"] },
      };
    });
    const step4 = await retryAssistantTurn(
      dataDir,
      pt.id,
      msgA1.id,
      detachProvider,
      false,
      65536,
      undefined,
      undefined,
      imagesDir,
      undefined,
      undefined,
      undefined,
      undefined,
      { mode: "replace" },
    );
    expect(step4.ok).toBe(true);
    if (!step4.ok) throw new Error(step4.error);
    expect(step4.state.scenarioId).toBeUndefined();
    expect(step4.state.headSwipeState).toBeUndefined();
    expect(getPlaythroughRecord(dataDir, pt.id)?.scenarioId).toBeUndefined();
  });

  it("playthroughScenarioId_ChapterRevertAndTruncateChat_PreservesLiveScenarioAcrossDiskReload", async () => {
    // Arrange
    const { dataDir, imagesDir } = makeIsolatedDirs();
    const now = new Date().toISOString();
    const scenA = makeScenarioCard(
      "scen_A",
      "Amber Citadel",
      "SCEN_A_UNIQUE_SENTINEL: The Amber Citadel watches the coast.",
      now,
    );
    const scenC = makeScenarioCard(
      "scen_C",
      "Crimson Foundry",
      "SCEN_C_UNIQUE_SENTINEL: The Crimson Foundry burns beneath the ice.",
      now,
    );

    const blank = createBlankPlaythrough("Revert and Truncate Scenario");
    const provider = createStubProvider((idx) => ({
      turn: { narrative: `Narrative for turn ${idx + 1}.` },
    }));

    const turn1 = await executeTurn(blank, "Open chapter one.", provider, false);
    const pt = turn1.state;
    const msgA1 = pt.messages.find((m) => m.role === "assistant");
    expect(msgA1).toBeDefined();
    if (!msgA1) throw new Error("Expected Turn 1 assistant message");

    pt.scenarioId = scenA.id;
    const turn1MessageIds = pt.messages.map((m) => m.id);
    for (const msg of pt.messages) {
      msg.chapterId = "chap_1";
      msg.hidden = true;
    }
    pt.chapters = [
      {
        id: "chap_1",
        name: "Chapter 1",
        shortDescription: "Opening scene",
        fullSummary: "The story opened in the citadel.",
        turnRange: { start: 1, end: 1 },
        messageIds: turn1MessageIds,
        memoryEventIds: [],
        createdAt: now,
      },
    ];
    pt.currentChapterStartedAtTurn = 2;
    updatePlaythroughRecord(dataDir, pt);

    // Run Turn 2 while scenarioId === "scen_A" so Turn 2's snapshot predates the swap
    const turn2 = await executeTurn(
      pt,
      "Advance into turn two.",
      provider,
      false,
    );
    const ptAfterTurn2 = turn2.state;
    const msgA2 = ptAfterTurn2.messages[ptAfterTurn2.messages.length - 1];
    expect(msgA2.role).toBe("assistant");
    expect(ptAfterTurn2.scenarioId).toBe(scenA.id);
    expect(ptAfterTurn2.snapshots?.[msgA2.id]).toBeDefined();
    expect("scenarioId" in (ptAfterTurn2.snapshots?.[msgA2.id] ?? {})).toBe(
      false,
    );
    updatePlaythroughRecord(dataDir, ptAfterTurn2);

    // Swap live scenario to scen_C before reverting Chapter 1
    const swapOutcome = updatePlaythroughContextAction(dataDir, pt.id, {
      scenarioId: scenC.id,
    });
    expect(swapOutcome.ok).toBe(true);

    // Act & Assert: chapter revert preserves scen_C
    const reverted = revertAction(
      dataDir,
      pt.id,
      { kind: "chapter", chapterId: "chap_1" },
      imagesDir,
    );
    expect(reverted.ok).toBe(true);
    const reloadedAfterRevert = getPlaythroughRecord(dataDir, pt.id);
    expect(reloadedAfterRevert?.scenarioId).toBe(scenC.id);
    if (!reloadedAfterRevert) throw new Error("Expected reloaded playthrough");

    const assembled = assembleTurnPrompt(
      parseUserInput("Continue onward."),
      reloadedAfterRevert,
      false,
      [],
      { contextWindow: 65536, reserveOutputTokens: 1200 },
      makeScenarioPromptConfig(),
      {
        getScenario: (id) => {
          if (id === scenA.id) return scenA;
          if (id === scenC.id) return scenC;
          return null;
        },
      },
    );
    const compiledPrompt = assembled.messages.map((m) => m.content).join("\n");
    expect(compiledPrompt).toContain(scenC.content);
    expect(compiledPrompt).not.toContain(scenA.content);

    // Act & Assert: truncateChat back through Turn 1 assistant message preserves scen_C
    const truncated = truncateChat(dataDir, pt.id, msgA1.id, imagesDir);
    expect(truncated.ok).toBe(true);
    expect(getPlaythroughRecord(dataDir, pt.id)?.scenarioId).toBe(scenC.id);
  });

  it("mergeConcurrentPlaythroughEdits_AttachSwapDetachAndBaselineParity", () => {
    // Case 1: concurrent attach from undefined
    const attachBaseline = createBlankPlaythrough("Merge Attach");
    delete attachBaseline.scenarioId;
    const attachOnDisk: Playthrough = {
      ...structuredClone(attachBaseline),
      scenarioId: "scen_attach",
    };
    const attachNext = structuredClone(attachBaseline);
    delete attachNext.scenarioId;

    mergeConcurrentPlaythroughEdits(attachOnDisk, attachNext, attachBaseline);
    expect(attachNext.scenarioId).toBe("scen_attach");

    // Case 2: no concurrent change on disk preserves nextState scenarioId
    const unchangedBaseline: Playthrough = {
      ...createBlankPlaythrough("Merge Unchanged"),
      scenarioId: "scen_same",
    };
    const unchangedOnDisk = structuredClone(unchangedBaseline);
    const unchangedNext: Playthrough = {
      ...structuredClone(unchangedBaseline),
      scenarioId: "scen_next",
    };

    mergeConcurrentPlaythroughEdits(
      unchangedOnDisk,
      unchangedNext,
      unchangedBaseline,
    );
    expect(unchangedNext.scenarioId).toBe("scen_next");

    // Case 3: concurrent detach to undefined deletes scenarioId key
    const detachBaseline: Playthrough = {
      ...createBlankPlaythrough("Merge Detach"),
      scenarioId: "scen_old",
    };
    const detachOnDisk = structuredClone(detachBaseline);
    delete detachOnDisk.scenarioId;
    const detachNext = structuredClone(detachBaseline);

    mergeConcurrentPlaythroughEdits(detachOnDisk, detachNext, detachBaseline);
    expect(detachNext.scenarioId).toBeUndefined();
    expect("scenarioId" in detachNext).toBe(false);
  });
});
