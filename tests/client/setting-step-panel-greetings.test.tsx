import { TooltipProvider } from "@radix-ui/react-tooltip";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../src/client/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/client/api")>();
  return {
    ...actual,
    getViewPreferences: vi.fn(async () => ({})),
    updateViewPreferences: vi.fn(async () => ({})),
  };
});

import {
  type GreetingCastOption,
  SettingStepPanel,
  type SettingStepPanelProps,
} from "../../src/client/components/views/CreateNewPlaythroughView/SettingStepPanel";
import { defaultSetupForm } from "../../src/client/components/views/CreateNewPlaythroughView/setupFormDefaults";
import { clampGreetingIndex } from "../../src/engine/ccv2Interop";
import type { CharacterTemplate } from "../../src/schemas";

const LONE_SURROGATE_RE =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

function makeTemplate(id: string, name: string): CharacterTemplate {
  return {
    id,
    name,
    version: 1,
    content: "Sheet",
    summary: "",
    startingClothing: [],
  };
}

function renderPanel(initialOverrides?: Partial<SettingStepPanelProps>) {
  const baseProps: SettingStepPanelProps = {
    lorebookLibrary: [],
    selectedLorebookIds: [],
    onToggleLorebookId: vi.fn(),
    cardSettings: [],
    setupForm: defaultSetupForm,
    onSetupFormChange: vi.fn(),
    textProviderOptions: [],
    onProviderChange: vi.fn(),
    characterProviderId: "",
    characterProviderOptions: [],
    onCharacterProviderChange: vi.fn(),
    providerChoiceError: null,
    genError: null,
    onGenerate: vi.fn(),
    onStartBlank: vi.fn(),
  };

  const renderElement = (overrides?: Partial<SettingStepPanelProps>) => (
    <TooltipProvider>
      <SettingStepPanel {...baseProps} {...overrides} />
    </TooltipProvider>
  );

  const result = render(renderElement(initialOverrides));

  return {
    ...result,
    rerenderPanel: (nextOverrides?: Partial<SettingStepPanelProps>) =>
      result.rerender(renderElement(nextOverrides)),
  };
}

describe("SettingStepPanel card greetings", () => {
  it("self-filters empty-greetings cast entries, handles stale selectedGreetingCastId, and enforces the 1 -> 2 usable-cast threshold with linked labels", () => {
    // Arrange
    const emptyA: GreetingCastOption = {
      template: makeTemplate("empty_a", "Empty Alpha"),
      greetings: [],
    };
    const emptyB: GreetingCastOption = {
      template: makeTemplate("empty_b", "Empty Beta"),
      greetings: [],
    };
    const validA: GreetingCastOption = {
      template: makeTemplate("valid_a", "Valid Alpha"),
      greetings: [
        "First greeting from Valid Alpha.",
        "Second greeting from Valid Alpha.",
      ],
    };
    const validB: GreetingCastOption = {
      template: makeTemplate("valid_b", "Valid Beta"),
      greetings: ["Only greeting from Valid Beta."],
    };

    // Act & Assert — Sub-case A: zero usable cast entries
    const { rerenderPanel } = renderPanel({
      greetingCastOptions: [emptyA, emptyB],
    });

    expect(screen.queryByText("Start from Card Greeting")).toBeNull();
    expect(
      screen.queryByRole("combobox", { name: "Greeting Character" }),
    ).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Card Greeting" })).toBeNull();

    // Act & Assert — Sub-case B: one usable cast entry with stale selectedGreetingCastId
    rerenderPanel({
      greetingCastOptions: [emptyA, emptyB, validA],
      selectedGreetingCastId: emptyA.template.id,
    });

    expect(
      screen.queryByRole("combobox", { name: "Greeting Character" }),
    ).toBeNull();
    const singleGreetingByLabel = screen.getByLabelText("Card Greeting");
    const singleGreetingByRole = screen.getByRole("combobox", {
      name: "Card Greeting",
    });
    expect(singleGreetingByLabel).toBe(singleGreetingByRole);
    expect(screen.getByText("2 greetings")).toBeInTheDocument();
    expect(screen.getByText(validA.greetings[0])).toBeInTheDocument();

    // Act & Assert — Sub-case C: two usable cast entries with distinct linked labels
    rerenderPanel({
      greetingCastOptions: [emptyA, validA, emptyB, validB],
      selectedGreetingCastId: emptyA.template.id,
    });

    const castTrigger = screen.getByLabelText("Greeting Character");
    const greetingTrigger = screen.getByLabelText("Card Greeting");
    expect(castTrigger).toBe(
      screen.getByRole("combobox", { name: "Greeting Character" }),
    );
    expect(greetingTrigger).toBe(
      screen.getByRole("combobox", { name: "Card Greeting" }),
    );
    expect(castTrigger.id).not.toBe("");
    expect(greetingTrigger.id).not.toBe("");
    expect(castTrigger.id).not.toBe(greetingTrigger.id);

    fireEvent.click(castTrigger);

    const castOptions = screen.getAllByRole("option");
    expect(castOptions).toHaveLength(2);
    expect(castOptions.map((el) => el.textContent)).toEqual([
      "Valid Alpha (2)",
      "Valid Beta (1)",
    ]);
  });

  it("formats greeting option snippets across whitespace collapse, 48-code-point & astral-emoji boundaries, blank greetings, and duplicate labels without split surrogates or React key warnings", () => {
    // Arrange
    const greetings = [
      "\t Hello\r\n   world\u00A0\n\tagain  ",
      "a".repeat(47),
      "a".repeat(48),
      "b".repeat(49),
      `${"c".repeat(47)}🐉`,
      `${"d".repeat(47)}🐉z`,
      "🐉".repeat(48),
      "🐉".repeat(49),
      `  ${"e".repeat(23)}\n\t  ${"f".repeat(24)}   `,
      `  ${"e".repeat(23)}\n\t  ${"f".repeat(24)}g   `,
      "",
      "   \t\r\n ",
      "Duplicate tavern opening.",
      "Duplicate tavern opening.",
    ];
    const castOption: GreetingCastOption = {
      template: makeTemplate("char_snippets", "Sera"),
      greetings,
    };
    const onSelectGreetingIndex = vi.fn();
    const consoleErrorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    try {
      renderPanel({
        greetingCastOptions: [castOption],
        selectedGreetingCastId: castOption.template.id,
        selectedGreetingIndex: 5,
        onSelectGreetingIndex,
        selectedPersonaName: "Rowan",
      });

      // Act
      fireEvent.click(screen.getByRole("combobox", { name: "Card Greeting" }));
      const options = screen.getAllByRole("option");
      const optionTexts = options.map((el) => el.textContent ?? "");

      // Assert
      expect(optionTexts).toEqual([
        "Greeting 1 — Hello world again",
        `Alternate 2 — ${"a".repeat(47)}`,
        `Alternate 3 — ${"a".repeat(48)}`,
        `Alternate 4 — ${"b".repeat(48)}…`,
        `Alternate 5 — ${"c".repeat(47)}🐉`,
        `Alternate 6 — ${"d".repeat(47)}🐉…`,
        `Alternate 7 — ${"🐉".repeat(48)}`,
        `Alternate 8 — ${"🐉".repeat(48)}…`,
        `Alternate 9 — ${"e".repeat(23)} ${"f".repeat(24)}`,
        `Alternate 10 — ${"e".repeat(23)} ${"f".repeat(24)}…`,
        "Alternate 11",
        "Alternate 12",
        "Alternate 13 — Duplicate tavern opening.",
        "Alternate 14 — Duplicate tavern opening.",
      ]);

      for (const text of optionTexts) {
        expect(LONE_SURROGATE_RE.test(text)).toBe(false);
      }

      fireEvent.click(options[13]);
      expect(onSelectGreetingIndex).toHaveBeenCalledTimes(1);
      expect(onSelectGreetingIndex).toHaveBeenCalledWith(13);

      expect(screen.getByText(greetings[5])).toBeInTheDocument();

      const duplicateKeyCalls = consoleErrorSpy.mock.calls.filter((args) =>
        args.some(
          (arg) =>
            typeof arg === "string" && /same key|duplicate key/i.test(arg),
        ),
      );
      expect(duplicateKeyCalls).toEqual([]);
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it("matches clampGreetingIndex parity across NaN, infinities, negative, signed zero, float, and overflow selectedGreetingIndex props", () => {
    // Arrange
    const greetings = ["Zero line", "One line", "Two line"];
    const castOption: GreetingCastOption = {
      template: makeTemplate("char_clamp", "Mira"),
      greetings,
    };
    const candidateIndices = [
      Number.NaN,
      Number.NEGATIVE_INFINITY,
      -1,
      -0,
      0,
      1.9,
      2,
      99,
      Number.POSITIVE_INFINITY,
    ];

    const { rerenderPanel } = renderPanel({
      greetingCastOptions: [castOption],
      selectedGreetingCastId: castOption.template.id,
      selectedGreetingIndex: candidateIndices[0],
    });

    // Act & Assert
    for (const idx of candidateIndices) {
      rerenderPanel({
        greetingCastOptions: [castOption],
        selectedGreetingCastId: castOption.template.id,
        selectedGreetingIndex: idx,
      });

      const expectedIdx = clampGreetingIndex(idx, greetings.length);
      const expectedLabel =
        expectedIdx === 0
          ? "Greeting 1 — Zero line"
          : expectedIdx === 1
            ? "Alternate 2 — One line"
            : "Alternate 3 — Two line";

      const trigger = screen.getByRole("combobox", { name: "Card Greeting" });
      expect(trigger.textContent).toBe(expectedLabel);
      expect(screen.getByText(greetings[expectedIdx])).toBeInTheDocument();
    }
  });

  it("updates macro preview on persona changes and recovers cleanly when active cast greetings shrink to empty and later return", () => {
    // Arrange
    const charA: GreetingCastOption = {
      template: makeTemplate("char_a", "Alpha"),
      greetings: ["Hello {{user}} from {{char}}"],
    };
    const charB: GreetingCastOption = {
      template: makeTemplate("char_b", "Beta"),
      greetings: ["First B", "Second B"],
    };

    const { rerenderPanel } = renderPanel({
      greetingCastOptions: [charA, charB],
      selectedGreetingCastId: "char_b",
      selectedGreetingIndex: 1,
      selectedPersonaName: "Rowan",
    });

    expect(
      screen.getByRole("combobox", { name: "Greeting Character" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("combobox", { name: "Card Greeting" }).textContent,
    ).toBe("Alternate 2 — Second B");
    expect(screen.getByText("Second B")).toBeInTheDocument();

    // Act & Assert — Switch to charA and verify macro expansion for Rowan
    rerenderPanel({
      greetingCastOptions: [charA, charB],
      selectedGreetingCastId: "char_a",
      selectedGreetingIndex: 0,
      selectedPersonaName: "Rowan",
    });
    expect(screen.getByText("Hello Rowan from Alpha")).toBeInTheDocument();

    // Act & Assert — Change persona name and verify preview updates
    rerenderPanel({
      greetingCastOptions: [charA, charB],
      selectedGreetingCastId: "char_a",
      selectedGreetingIndex: 0,
      selectedPersonaName: "Lyra",
    });
    expect(screen.getByText("Hello Lyra from Alpha")).toBeInTheDocument();
    expect(screen.queryByText("Hello Rowan from Alpha")).toBeNull();

    // Act & Assert — Switch back to charB, then shrink charB greetings to empty
    rerenderPanel({
      greetingCastOptions: [charA, charB],
      selectedGreetingCastId: "char_b",
      selectedGreetingIndex: 1,
      selectedPersonaName: "Lyra",
    });
    expect(screen.getByText("Second B")).toBeInTheDocument();

    rerenderPanel({
      greetingCastOptions: [charA, { template: charB.template, greetings: [] }],
      selectedGreetingCastId: "char_b",
      selectedGreetingIndex: 5,
      selectedPersonaName: "Lyra",
    });
    expect(
      screen.queryByRole("combobox", { name: "Greeting Character" }),
    ).toBeNull();
    expect(
      screen.getByRole("combobox", { name: "Card Greeting" }).textContent,
    ).toBe("Greeting 1 — Hello {{user}} from {{char}}");
    expect(screen.getByText("Hello Lyra from Alpha")).toBeInTheDocument();

    // Act & Assert — Shrink charA greetings to empty as well, then restore charB
    rerenderPanel({
      greetingCastOptions: [
        { template: charA.template, greetings: [] },
        { template: charB.template, greetings: [] },
      ],
      selectedGreetingCastId: "char_b",
      selectedGreetingIndex: 5,
      selectedPersonaName: "Lyra",
    });
    expect(screen.queryByText("Start from Card Greeting")).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Card Greeting" })).toBeNull();

    rerenderPanel({
      greetingCastOptions: [{ template: charA.template, greetings: [] }, charB],
      selectedGreetingCastId: "char_b",
      selectedGreetingIndex: 5,
      selectedPersonaName: "Lyra",
    });
    expect(screen.getByText("Start from Card Greeting")).toBeInTheDocument();
    expect(
      screen.queryByRole("combobox", { name: "Greeting Character" }),
    ).toBeNull();
    expect(
      screen.getByRole("combobox", { name: "Card Greeting" }).textContent,
    ).toBe("Alternate 2 — Second B");
    expect(screen.getByText("Second B")).toBeInTheDocument();
  });
});
