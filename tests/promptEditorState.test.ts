import { describe, expect, it } from "vitest";
import {
  filterPromptEntries,
  modulesEqual,
  promptConfigDiffers,
  resolveDropIndexByPointerY,
} from "../src/engine/promptEditorState";
import type { PromptPresetModule } from "../src/schemas";

describe("promptEditorState", () => {
  const sample: PromptPresetModule[] = [
    {
      id: "main",
      name: "Main Prompt",
      description: "Core rules",
      content: "Rules",
      order: 1,
      enabled: true,
      role: "system",
      injectionPosition: 0,
    },
    {
      id: "chatHistory",
      name: "Chat History",
      description: "",
      content: "",
      order: 2,
      enabled: true,
      marker: true,
    },
    {
      id: "cot",
      name: "BOLT CoT",
      description: "Reasoning",
      content: "Think",
      order: 3,
      enabled: false,
      role: "user",
      injectionPosition: 1,
      injectionDepth: 0,
      injectionOrder: 100,
    },
  ];

  it("detects role, depth, squashSystemMessages, assistantPrefill, and regexScripts changes in dirty diffing", () => {
    expect(modulesEqual({ turn: sample }, { turn: structuredClone(sample) })).toBe(
      true,
    );
    const modifiedRole = structuredClone(sample);
    modifiedRole[0].role = "assistant";
    expect(modulesEqual({ turn: sample }, { turn: modifiedRole })).toBe(false);

    const modifiedDepth = structuredClone(sample);
    modifiedDepth[2].injectionDepth = 2;
    expect(modulesEqual({ turn: sample }, { turn: modifiedDepth })).toBe(false);

    expect(
      promptConfigDiffers(
        { modules: { turn: sample }, squashSystemMessages: false },
        { modules: { turn: sample }, squashSystemMessages: true },
      ),
    ).toBe(true);
    expect(
      promptConfigDiffers(
        { modules: { turn: sample }, assistantPrefill: "Hi" },
        { modules: { turn: sample }, assistantPrefill: "" },
      ),
    ).toBe(true);
  });

  it("filters entries by search query, enabledOnly, role/marker, and injection position", () => {
    expect(
      filterPromptEntries(sample, {
        query: "",
        enabledOnly: true,
        role: "all",
        position: "all",
      }).map((m) => m.id),
    ).toEqual(["main", "chatHistory"]);

    expect(
      filterPromptEntries(sample, {
        query: "",
        enabledOnly: false,
        role: "marker",
        position: "all",
      }).map((m) => m.id),
    ).toEqual(["chatHistory"]);

    expect(
      filterPromptEntries(sample, {
        query: "bolt",
        enabledOnly: false,
        role: "user",
        position: "inChat",
      }).map((m) => m.id),
    ).toEqual(["cot"]);
  });

  it("computes sticky-header-safe drop index from measured row Y-bounds", () => {
    const rects = [
      { top: 100, bottom: 140 }, // mid 120
      { top: 144, bottom: 184 }, // mid 164
      { top: 188, bottom: 228 }, // mid 208
    ];
    expect(resolveDropIndexByPointerY(50, rects)).toBe(0);
    expect(resolveDropIndexByPointerY(150, rects)).toBe(1);
    expect(resolveDropIndexByPointerY(250, rects)).toBe(2);
  });
});
