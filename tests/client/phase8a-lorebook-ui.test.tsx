import * as RadixTooltip from "@radix-ui/react-tooltip";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/engine/lorebookScanner", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../src/engine/lorebookScanner")>();
  return {
    ...actual,
    scanLorebooks: vi.fn(actual.scanLorebooks),
  };
});

import type { TokenUsage } from "../../src/client/api";
import { ChatDebugAccordion } from "../../src/client/components/common/ChatMessageCard/ChatMessageCard";
import {
  LorebookEditor,
  type LorebookEditorProps,
} from "../../src/client/components/library/editor/lorebook/LorebookEditor";
import { LorebookScanTester } from "../../src/client/components/library/editor/lorebook/LorebookScanTester";
import { NumericDraftInput } from "../../src/client/components/library/editor/lorebook/NumericDraftInput";
import {
  blankLorebookEntry,
  findInvalidLorebookRegexKeys,
  joinLorebookKeys,
  mergeLorebookEntryDraft,
  parseNonNegativeInt,
  parseNullableNonNegativeInt,
  splitLorebookKeys,
} from "../../src/client/engine/lorebookEntries";
import { createInitialPlaythrough } from "../../src/engine/engine";
import * as lorebookScanner from "../../src/engine/lorebookScanner";
import type {
  ActivatedLorebookEntryInfo,
  ChatMessage,
  LorebookEntry,
  LorebookFile,
  Playthrough,
} from "../../src/schemas";

function getCheckboxByTitle(title: string): HTMLInputElement {
  const label = screen.getByText(title).closest("label");
  if (!label) {
    throw new Error(`Expected <label> for checkbox "${title}"`);
  }
  const input = label.querySelector<HTMLInputElement>('input[type="checkbox"]');
  if (!input) {
    throw new Error(`Expected checkbox input inside "${title}"`);
  }
  return input;
}

function getControlByLabelTitle<
  T extends HTMLInputElement | HTMLTextAreaElement,
>(title: string, selector: "input" | "textarea"): T {
  const label = screen.getByText(title).closest("label");
  if (!label) {
    throw new Error(`Expected <label> for "${title}"`);
  }
  const control = label.querySelector<T>(selector);
  if (!control) {
    throw new Error(`Expected ${selector} inside "${title}"`);
  }
  return control;
}

function makeActivation(uid: number): ActivatedLorebookEntryInfo {
  return {
    lorebookId: "lb_test",
    lorebookName: "Test Book",
    uid,
    comment: `Entry ${uid}`,
    source: "keyword",
    matchedKeys: [`key${uid}`],
    position: 0,
    recursionDepth: 0,
  };
}

function makeChatMessage(
  id: string,
  role: ChatMessage["role"],
  content: string,
  lorebookActivations?: ActivatedLorebookEntryInfo[],
): ChatMessage {
  return {
    id,
    role,
    content,
    createdAt: "2026-01-01T00:00:00.000Z",
    ...(lorebookActivations ? { lorebookActivations } : {}),
  };
}

function makeTokenUsage(
  activatedLorebookEntries: ActivatedLorebookEntryInfo[],
): TokenUsage {
  return {
    estimated: 1200,
    contextWindow: 8192,
    breakdown: {
      modules: 200,
      outputFormat: 100,
      lorebook: 150,
      storySoFar: 100,
      stateSummary: 100,
      chatHistory: 400,
      memoryEvents: 50,
      lorebookDepth: 50,
      userInput: 50,
    },
    activatedLorebookEntries,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

describe("Phase 8a lorebook UI & helpers", () => {
  it("lorebookEntries_PureHelpers_ModeAwareKeySplitJoinRegexValidationAndIntParsing", () => {
    // Plain mode splits on commas and line breaks
    expect(splitLorebookKeys("fire, ice\nwind", false)).toEqual([
      "fire",
      "ice",
      "wind",
    ]);

    // BUG-096: Regex mode splits on line breaks only so quantifiers like {1,3} stay intact
    expect(
      splitLorebookKeys("\\b\\d{1,3}\\b\r\n  \r\n(foo|bar)", true),
    ).toEqual(["\\b\\d{1,3}\\b", "(foo|bar)"]);
    expect(
      splitLorebookKeys("\\b\\d{1,3}\\b\r\n(foo|bar)", false),
    ).toEqual(["\\b\\d{1", "3}\\b", "(foo|bar)"]);

    // Joining keys uses newlines in regex mode or when any key contains a comma
    expect(joinLorebookKeys([], false)).toBe("");
    expect(joinLorebookKeys(["a", "b"], false)).toBe("a, b");
    expect(joinLorebookKeys(["a, b", "c"], false)).toBe("a, b\nc");
    expect(joinLorebookKeys(["\\d{1,3}", "ward"], true)).toBe(
      "\\d{1,3}\nward",
    );

    // Regex validation flags invalid patterns while preserving valid regex keys
    const invalid = findInvalidLorebookRegexKeys(["\\b\\d{1,3}\\b", "[unclosed"]);
    expect(invalid).toHaveLength(1);
    expect(invalid[0].key).toBe("[unclosed");
    expect(invalid[0].error.length).toBeGreaterThan(0);
    expect(findInvalidLorebookRegexKeys(["\\b\\d{1,3}\\b", ""])).toEqual([]);

    // Non-negative integer parsing treats "0" as valid and clamps/falls back cleanly
    expect(parseNonNegativeInt("0", 100)).toBe(0);
    expect(parseNonNegativeInt("", 100)).toBe(100);
    expect(parseNonNegativeInt("-5", 100)).toBe(0);
    expect(parseNonNegativeInt("999", 100, 100)).toBe(100);
    expect(parseNonNegativeInt("abc", 100)).toBe(100);

    // Nullable non-negative integer parsing returns null on blank/invalid
    expect(parseNullableNonNegativeInt("")).toBeNull();
    expect(parseNullableNonNegativeInt("   ")).toBeNull();
    expect(parseNullableNonNegativeInt("0")).toBe(0);
    expect(parseNullableNonNegativeInt("-3")).toBe(0);

    // Merging open entry draft produces a new copy without mutating the source book
    const originalEntry: LorebookEntry = {
      ...blankLorebookEntry(1),
      key: ["alpha"],
      content: "Original",
    };
    const book: LorebookFile = {
      name: "Helper Book",
      scanDepth: 2,
      caseSensitive: false,
      matchWholeWords: false,
      entries: { "1": originalEntry },
    };
    expect(mergeLorebookEntryDraft(book, null, null)).toBe(book);
    const draftEntry: LorebookEntry = {
      ...originalEntry,
      content: "Drafted",
    };
    const merged = mergeLorebookEntryDraft(book, draftEntry, 1);
    expect(merged).not.toBe(book);
    expect(merged.entries["1"].content).toBe("Drafted");
    expect(book.entries["1"].content).toBe("Original");
  });

  it("NumericDraftInput_EmptyDraftOnFocusZeroCommitBlurFallbackAndExternalPropSync", () => {
    const onCommit = vi.fn<(next: number) => void>();
    function ControlledNumericHarness({
      initialValue,
      externalOverride,
    }: {
      initialValue: number;
      externalOverride?: number;
    }) {
      const [val, setVal] = useState(initialValue);
      const effectiveValue = externalOverride ?? val;
      return (
        <NumericDraftInput
          label="Order"
          value={effectiveValue}
          fallback={100}
          min={0}
          max={500}
          onCommit={(next) => {
            onCommit(next);
            setVal(next);
          }}
        />
      );
    }

    const { rerender } = render(
      <ControlledNumericHarness initialValue={100} />,
    );

    const input = screen.getByLabelText("Order") as HTMLInputElement;
    expect(input.value).toBe("100");

    // Focus and clear to empty string: empty draft preserved without committing
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "" } });
    expect(input.value).toBe("");
    expect(onCommit).not.toHaveBeenCalled();

    // Typing "0" commits 0 live and updates controlled value while still focused
    fireEvent.change(input, { target: { value: "0" } });
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith(0);
    expect(input.value).toBe("0");

    // Clearing to "" then blurring snaps back to fallback 100 and commits 100
    onCommit.mockClear();
    fireEvent.change(input, { target: { value: "" } });
    expect(input.value).toBe("");
    expect(onCommit).not.toHaveBeenCalled();
    fireEvent.blur(input);
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith(100);
    expect(input.value).toBe("100");

    // Negative input clamps to 0 on commit
    onCommit.mockClear();
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "-5" } });
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith(0);
    fireEvent.blur(input);
    expect(input.value).toBe("0");

    // External prop update re-syncs draft while unfocused
    rerender(
      <ControlledNumericHarness initialValue={100} externalOverride={250} />,
    );
    expect(input.value).toBe("250");
  });

  it("LorebookEditor_RegexModeQuantifiersInlineWarningsBlankNameGuardSyncedExportAndStFields", () => {
    const initialEntry: LorebookEntry = {
      ...blankLorebookEntry(1),
      key: ["alpha"],
      useRegex: false,
      content: "Original",
      comment: "Rule One",
    };
    const initialBook: LorebookFile = {
      name: "Tome of Rules",
      scanDepth: 2,
      caseSensitive: false,
      matchWholeWords: false,
      entries: { "1": initialEntry },
    };
    const persistedJson = JSON.stringify(initialBook);
    const onSaveLorebook = vi.fn<LorebookEditorProps["onSaveLorebook"]>(
      async () => {},
    );
    const onExportLorebook = vi.fn<LorebookEditorProps["onExportLorebook"]>();
    const onDirtyChange = vi.fn<(dirty: boolean) => void>();

    function ControlledLorebookEditor() {
      const [lorebook, setLorebook] = useState<LorebookFile>(initialBook);
      return (
        <RadixTooltip.Provider>
          <LorebookEditor
            lorebookId="lb_test"
            lorebook={lorebook}
            persistedJson={persistedJson}
            variant="page"
            saving={false}
            status={null}
            onDismissStatus={vi.fn()}
            onChangeLorebook={setLorebook}
            onSaveLorebook={onSaveLorebook}
            onExportLorebook={onExportLorebook}
            onBackToLibrary={vi.fn()}
            onDirtyChange={onDirtyChange}
            initialEditingUid={1}
          />
        </RadixTooltip.Provider>
      );
    }

    render(<ControlledLorebookEditor />);

    // Scan tester is collapsed on mount -> 0 scanLorebooks calls
    expect(lorebookScanner.scanLorebooks).not.toHaveBeenCalled();

    // Toggle Regex ON -> Primary Keys label updates
    const regexCheckbox = getCheckboxByTitle("Regex");
    expect(regexCheckbox.checked).toBe(false);
    fireEvent.click(regexCheckbox);
    expect(regexCheckbox.checked).toBe(true);
    expect(screen.getByText("Keys (one regex per line)")).toBeInTheDocument();

    // Primary keys retain comma inside {1,3}; invalid secondary regex displays inline error
    const primaryKeysTextarea = getControlByLabelTitle<HTMLTextAreaElement>(
      "Keys (one regex per line)",
      "textarea",
    );
    const secondaryKeysTextarea = getControlByLabelTitle<HTMLTextAreaElement>(
      "Secondary Keys (one regex per line)",
      "textarea",
    );
    fireEvent.change(primaryKeysTextarea, {
      target: { value: "\\b\\d{1,3}\\b\nward" },
    });
    fireEvent.change(secondaryKeysTextarea, {
      target: { value: "[unclosed" },
    });

    expect(
      screen.getByText(/Invalid secondary regex key: "\[unclosed"/),
    ).toBeInTheDocument();
    expect(lorebookScanner.scanLorebooks).not.toHaveBeenCalled();

    // Clear secondary keys -> inline error disappears
    fireEvent.change(secondaryKeysTextarea, { target: { value: "" } });
    expect(screen.queryByText(/Invalid secondary regex/)).toBeNull();

    // Edit content and the 5 SillyTavern fields
    const contentTextarea = getControlByLabelTitle<HTMLTextAreaElement>(
      "Content",
      "textarea",
    );
    fireEvent.change(contentTextarea, {
      target: { value: "Unsaved draft content" },
    });

    const groupInput = getControlByLabelTitle<HTMLInputElement>(
      "Group",
      "input",
    );
    fireEvent.change(groupInput, { target: { value: "faction" } });

    const groupWeightInput = getControlByLabelTitle<HTMLInputElement>(
      "Group Weight",
      "input",
    );
    fireEvent.focus(groupWeightInput);
    fireEvent.change(groupWeightInput, { target: { value: "75" } });
    fireEvent.blur(groupWeightInput);

    const preventRecCheckbox = getCheckboxByTitle("Prevent Further Recursion");
    const excludeRecCheckbox = getCheckboxByTitle(
      "Non-Recursable (Exclude Recursion)",
    );
    const delayRecCheckbox = getCheckboxByTitle("Delay Until Recursion");

    fireEvent.click(preventRecCheckbox);
    fireEvent.click(excludeRecCheckbox);
    fireEvent.click(delayRecCheckbox);

    expect(preventRecCheckbox.checked).toBe(true);
    expect(excludeRecCheckbox.checked).toBe(true);
    expect(delayRecCheckbox.checked).toBe(true);
    expect(onDirtyChange).toHaveBeenCalledWith(true);

    // Export while unsaved merges active entry draft & all edited fields
    fireEvent.click(screen.getByRole("button", { name: "Export" }));
    expect(onExportLorebook).toHaveBeenCalledTimes(1);
    const exportedBook = onExportLorebook.mock.calls[0][0];
    expect(exportedBook.entries["1"]).toMatchObject({
      uid: 1,
      useRegex: true,
      key: ["\\b\\d{1,3}\\b", "ward"],
      keysecondary: [],
      content: "Unsaved draft content",
      group: "faction",
      groupWeight: 75,
      preventRecursion: true,
      excludeRecursion: true,
      delayUntilRecursion: true,
    });

    // Blank Lorebook Name disables both Save Lorebook and Save Entry
    const nameInput = screen.getByLabelText("Lorebook Name") as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: "   " } });
    const saveLorebookBtn = screen.getByRole("button", {
      name: "Save Lorebook",
    });
    const saveEntryBtn = screen.getByRole("button", { name: "Save Entry" });
    expect(saveLorebookBtn).toBeDisabled();
    expect(saveEntryBtn).toBeDisabled();

    // Restore name and save entry -> regex quantifier key stays intact
    fireEvent.change(nameInput, { target: { value: "Tome of Rules" } });
    expect(saveLorebookBtn).toBeEnabled();
    expect(saveEntryBtn).toBeEnabled();
    fireEvent.click(saveEntryBtn);

    expect(onSaveLorebook).toHaveBeenCalledTimes(1);
    const [savedBook, savedStatus] = onSaveLorebook.mock.calls[0];
    expect(savedBook.name).toBe("Tome of Rules");
    expect(savedBook.entries["1"].key).toEqual(["\\b\\d{1,3}\\b", "ward"]);
    expect(savedStatus).toBe("Entry #1 saved.");
  });

  it("LorebookScanTester_CollapsedSkipsScansAndExpandedScansLiveDraftWithMaxHops", () => {
    const book: LorebookFile = {
      name: "Scan Test Book",
      scanDepth: 2,
      caseSensitive: false,
      matchWholeWords: false,
      entries: {
        "1": {
          ...blankLorebookEntry(1),
          constant: true,
          content: "triggers hop1-key",
          comment: "Root Constant",
        },
        "2": {
          ...blankLorebookEntry(2),
          key: ["hop1-key"],
          delayUntilRecursion: true,
          content: "recursive payload",
          comment: "Hop One",
        },
        "3": {
          ...blankLorebookEntry(3),
          key: ["\\b\\d{1,3}\\b"],
          useRegex: true,
          content: "numeric match",
          comment: "Regex Rule",
        },
      },
    };

    const { rerender } = render(
      <LorebookScanTester lorebookId="lb_test" lorebook={book} />,
    );

    // Rerendering 3 times with mutated clones while collapsed must not scan
    rerender(
      <LorebookScanTester
        lorebookId="lb_test"
        lorebook={{ ...book, name: "Draft Clone 1" }}
      />,
    );
    rerender(
      <LorebookScanTester
        lorebookId="lb_test"
        lorebook={{
          ...book,
          entries: {
            ...book.entries,
            "1": { ...book.entries["1"], content: "triggers hop1-key edited" },
          },
        }}
      />,
    );
    rerender(<LorebookScanTester lorebookId="lb_test" lorebook={{ ...book }} />);

    expect(lorebookScanner.scanLorebooks).not.toHaveBeenCalled();

    // Expand Quick Lorebook Scan Tester
    const summaryText = screen.getByText("Quick Lorebook Scan Tester");
    const summary = summaryText.closest("summary") ?? summaryText;
    const details = summaryText.closest("details");
    expect(details).not.toBeNull();
    fireEvent.click(summary);
    if (
      details &&
      !screen.queryByText(
        "Sample Transcript (one message per line, newest last)",
      )
    ) {
      details.open = true;
      fireEvent(details, new Event("toggle"));
    }

    // Empty sample triggers constant (#1) and recursive hop 1 (#2)
    expect(lorebookScanner.scanLorebooks).toHaveBeenCalled();
    expect(screen.getByText("2 entries activated")).toBeInTheDocument();
    expect(
      screen.getByText("(constant entries activate even with empty input)"),
    ).toBeInTheDocument();
    expect(screen.getByText("#1 — Root Constant")).toBeInTheDocument();
    const hopOneHeading = screen.getByText("#2 — Hop One");
    expect(hopOneHeading).toBeInTheDocument();
    expect(within(hopOneHeading.parentElement!).getByText("hop 1")).toBeInTheDocument();

    // Typing "rolled 42" activates regex entry #3 alongside #1 and #2
    const sampleTextarea = getControlByLabelTitle<HTMLTextAreaElement>(
      "Sample Transcript (one message per line, newest last)",
      "textarea",
    );
    fireEvent.change(sampleTextarea, { target: { value: "rolled 42" } });
    expect(screen.getByText("3 entries activated")).toBeInTheDocument();
    expect(screen.getByText("#3 — Regex Rule")).toBeInTheDocument();

    // Setting Max Recursion Hops to "0" drops recursive entry #2 immediately
    const maxHopsInput = getControlByLabelTitle<HTMLInputElement>(
      "Max Recursion Hops",
      "input",
    );
    fireEvent.focus(maxHopsInput);
    fireEvent.change(maxHopsInput, { target: { value: "0" } });
    expect(screen.queryByText("#2 — Hop One")).toBeNull();
    expect(screen.getByText("2 entries activated")).toBeInTheDocument();
    expect(screen.getByText("#1 — Root Constant")).toBeInTheDocument();
    expect(screen.getByText("#3 — Regex Rule")).toBeInTheDocument();
  });

  it("ChatDebugAccordion_LorebookBadgeAndPatchJson_TurnBoundarySingularPluralAndTokenUsageFallback", () => {
    const emptyPatch = { applied: [], rejected: [], warnings: [] };
    const basePt: Playthrough = createInitialPlaythrough(
      "Debug Accordion Story",
    );

    // Case A: Turn-boundary isolation — latest assistant message has no activations
    const ptNoLeak: Playthrough = {
      ...basePt,
      messages: [
        makeChatMessage("a1", "assistant", "Turn 1", [makeActivation(1)]),
        makeChatMessage("u2", "user", "Next move"),
        makeChatMessage("a2", "assistant", "Turn 2"),
      ],
    };
    const { container: containerA } = render(
      <ChatDebugAccordion
        lastPatchInfo={emptyPatch}
        tokenUsage={null}
        playthrough={ptNoLeak}
        rawInput={null}
        rawOutput={null}
      />,
    );
    expect(screen.queryByText(/lorebook entr/i)).toBeNull();
    const triggerA = containerA.querySelector<HTMLButtonElement>(
      "button.base-accordion__trigger",
    );
    expect(triggerA).not.toBeNull();
    fireEvent.click(triggerA!);
    const codeA = containerA.querySelector("code")?.textContent ?? "";
    expect(codeA).toContain('"lorebooks": []');
    expect(JSON.parse(codeA).lorebooks).toEqual([]);
    cleanup();

    // Case B: Singular badge from latest assistant message
    const ptSingular: Playthrough = {
      ...basePt,
      messages: [
        makeChatMessage("a1", "assistant", "Turn 1", [makeActivation(1)]),
      ],
    };
    const { container: containerB } = render(
      <ChatDebugAccordion
        lastPatchInfo={emptyPatch}
        tokenUsage={null}
        playthrough={ptSingular}
        rawInput={null}
        rawOutput={null}
      />,
    );
    expect(screen.getByText("1 lorebook entry")).toBeInTheDocument();
    const triggerB = containerB.querySelector<HTMLButtonElement>(
      "button.base-accordion__trigger",
    );
    expect(triggerB).not.toBeNull();
    fireEvent.click(triggerB!);
    const codeB = containerB.querySelector("code")?.textContent ?? "";
    expect(codeB).toContain('"uid": 1');
    expect(JSON.parse(codeB).lorebooks).toHaveLength(1);
    cleanup();

    // Case C: Plural badge fallback to tokenUsage.activatedLorebookEntries when messages are empty
    const ptEmpty: Playthrough = {
      ...basePt,
      messages: [],
    };
    const { container: containerC } = render(
      <ChatDebugAccordion
        lastPatchInfo={emptyPatch}
        tokenUsage={makeTokenUsage([makeActivation(1), makeActivation(2)])}
        playthrough={ptEmpty}
        rawInput={null}
        rawOutput={null}
      />,
    );
    expect(screen.getByText("2 lorebook entries")).toBeInTheDocument();
    const triggerC = containerC.querySelector<HTMLButtonElement>(
      "button.base-accordion__trigger",
    );
    expect(triggerC).not.toBeNull();
    fireEvent.click(triggerC!);
    const codeC = containerC.querySelector("code")?.textContent ?? "";
    expect(codeC).toContain('"uid": 1');
    expect(codeC).toContain('"uid": 2');
    expect(
      JSON.parse(codeC).lorebooks.map(
        (entry: ActivatedLorebookEntryInfo) => entry.uid,
      ),
    ).toEqual([1, 2]);
  });
});
