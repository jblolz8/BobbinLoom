import { createRef, useState } from "react";
import { TooltipProvider } from "@radix-ui/react-tooltip";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Modal } from "../../src/client/components/base/Modal/Modal";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  SimpleSelect,
} from "../../src/client/components/base/Select/Select";
import {
  resetDialogStack,
  topDialogId,
} from "../../src/client/engine/dialogStack";

const BASIC_OPTIONS = [
  { value: "a", label: "Alpha" },
  { value: "b", label: "Beta" },
];

function StackedModalHarness({
  outerClose,
  middleClose,
  topClose,
  onTopValueChange,
  topDismissDisabled,
}: {
  outerClose: () => void;
  middleClose: () => void;
  topClose: () => void;
  onTopValueChange: (value: string) => void;
  topDismissDisabled: boolean;
}) {
  const [outerOpen, setOuterOpen] = useState(true);
  const [middleOpen, setMiddleOpen] = useState(true);
  const [topOpen, setTopOpen] = useState(true);
  const [middleValue, setMiddleValue] = useState("a");
  const [topValue, setTopValue] = useState("a");

  return (
    <>
      <Modal
        open={outerOpen}
        ariaLabel="Outer Modal"
        onClose={() => {
          outerClose();
          setOuterOpen(false);
        }}
      >
        <p>Outer content</p>
      </Modal>
      <Modal
        open={middleOpen}
        ariaLabel="Middle Modal"
        onClose={() => {
          middleClose();
          setMiddleOpen(false);
        }}
      >
        <SimpleSelect
          label="Middle Select"
          value={middleValue}
          onChange={setMiddleValue}
          options={BASIC_OPTIONS}
        />
      </Modal>
      <Modal
        open={topOpen}
        ariaLabel="Top Modal"
        dismissDisabled={topDismissDisabled}
        onClose={() => {
          topClose();
          setTopOpen(false);
        }}
      >
        <SimpleSelect
          label="Top Select"
          value={topValue}
          onChange={(next) => {
            setTopValue(next);
            onTopValueChange(next);
          }}
          options={BASIC_OPTIONS}
        />
      </Modal>
    </>
  );
}

describe("Select & SimpleSelect (React 19 ref + EMPTY_VALUE_SENTINEL DOM contract)", () => {
  it("renders the empty-string option label without leaking the internal sentinel", () => {
    const onChange = vi.fn();
    render(
      <SimpleSelect
        aria-label="Provider override"
        value=""
        onChange={onChange}
        placeholder="Pick one"
        options={[
          { value: "", label: "Follow active" },
          { value: "conn-1", label: "OpenRouter" },
        ]}
      />,
    );

    const trigger = screen.getByRole("combobox", { name: "Provider override" });
    expect(trigger).toHaveTextContent("Follow active");
    expect(trigger.textContent).not.toContain("__bl_empty_option__");
  });

  it("forwards ComponentRef to the underlying trigger button in React 19", () => {
    const triggerRef = createRef<HTMLButtonElement>();
    render(
      <Select value="a" onValueChange={() => {}}>
        <SelectTrigger ref={triggerRef} aria-label="Test select">
          <SelectValue />
        </SelectTrigger>
      </Select>,
    );

    expect(triggerRef.current).toBeInstanceOf(HTMLButtonElement);
    expect(triggerRef.current).toBe(
      screen.getByRole("combobox", { name: "Test select" }),
    );
  });
});

describe("SimpleSelect label/id accessibility contract", () => {
  it("associates <label htmlFor> with unique auto IDs, custom IDs, wrapped metadata, aria-label overrides, and label-less helper text", () => {
    const onChange = vi.fn();
    render(
      <TooltipProvider>
        <SimpleSelect
          label="Greeting Character"
          value="a"
          onChange={onChange}
          options={BASIC_OPTIONS}
        />
        <SimpleSelect
          label="Card Greeting"
          value="b"
          onChange={onChange}
          options={BASIC_OPTIONS}
        />
        <SimpleSelect
          id="custom-greeting-select"
          label="Custom Greeting"
          labelIcon="MessageSquare"
          tooltip="Helpful tip"
          dirty={true}
          helperText="Pick opening"
          rightElement={<button type="button">Info</button>}
          value="a"
          onChange={onChange}
          options={BASIC_OPTIONS}
        />
        <SimpleSelect
          label="Use Existing Card Scenario"
          aria-label="Choose a card scenario"
          value="a"
          onChange={onChange}
          options={BASIC_OPTIONS}
        />
        <SimpleSelect
          helperText="Pick later"
          aria-label="Unlabelled Select"
          value="a"
          onChange={onChange}
          options={BASIC_OPTIONS}
        />
      </TooltipProvider>,
    );

    const firstLabel = screen.getByText("Greeting Character");
    const secondLabel = screen.getByText("Card Greeting");
    const firstTrigger = screen.getByLabelText("Greeting Character");
    const secondTrigger = screen.getByLabelText("Card Greeting");

    expect(firstLabel.tagName).toBe("LABEL");
    expect(secondLabel.tagName).toBe("LABEL");
    expect(firstLabel.getAttribute("for")).toBeTruthy();
    expect(secondLabel.getAttribute("for")).toBeTruthy();
    expect(firstLabel).toHaveAttribute("for", firstTrigger.id);
    expect(secondLabel).toHaveAttribute("for", secondTrigger.id);
    expect(firstTrigger.id).not.toBe(secondTrigger.id);
    expect(
      screen.getByRole("combobox", { name: "Greeting Character" }),
    ).toBe(firstTrigger);
    expect(screen.getByRole("combobox", { name: "Card Greeting" })).toBe(
      secondTrigger,
    );

    const thirdLabel = screen.getByText("Custom Greeting");
    const thirdTrigger = screen.getByLabelText("Custom Greeting");

    expect(thirdLabel.tagName).toBe("LABEL");
    expect(thirdTrigger.id).toBe("custom-greeting-select");
    expect(thirdLabel).toHaveAttribute("for", "custom-greeting-select");
    expect(screen.getByRole("combobox", { name: "Custom Greeting" })).toBe(
      thirdTrigger,
    );
    expect(screen.getByText("Modified")).toBeInTheDocument();
    expect(screen.getByText("Pick opening")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Info" })).toBeInTheDocument();

    const fourthLabel = screen.getByText("Use Existing Card Scenario");
    const fourthTrigger = screen.getByRole("combobox", {
      name: "Choose a card scenario",
    });

    expect(fourthLabel.tagName).toBe("LABEL");
    expect(fourthLabel).toHaveAttribute("for", fourthTrigger.id);

    const fifthTrigger = screen.getByRole("combobox", {
      name: "Unlabelled Select",
    });
    const fifthContainer = fifthTrigger.closest(".base-form-field");

    expect(fifthContainer).not.toBeNull();
    expect(fifthContainer?.querySelector("label")).toBeNull();
    expect(screen.getByText("Pick later")).toBeInTheDocument();
    expect(fifthTrigger.id).not.toBe("");
  });

  it("keeps <label htmlFor> and trigger id synchronized across dynamic id prop transitions and error/label toggles", () => {
    const onChange = vi.fn();
    const renderPair = ({
      firstId,
      firstLabel,
      firstError,
      showSecond = true,
    }: {
      firstId?: string;
      firstLabel?: string;
      firstError?: string;
      showSecond?: boolean;
    }) => (
      <>
        <SimpleSelect
          id={firstId}
          label={firstLabel}
          error={firstError}
          value="a"
          onChange={onChange}
          options={BASIC_OPTIONS}
        />
        {showSecond && (
          <SimpleSelect
            label="Second"
            value="b"
            onChange={onChange}
            options={BASIC_OPTIONS}
          />
        )}
      </>
    );

    const { rerender } = render(renderPair({ firstLabel: "First" }));

    const initialFirstTrigger = screen.getByLabelText("First");
    const initialSecondTrigger = screen.getByLabelText("Second");
    const firstAutoId = initialFirstTrigger.id;
    const secondAutoId = initialSecondTrigger.id;

    expect(firstAutoId).not.toBe("");
    expect(secondAutoId).not.toBe("");
    expect(firstAutoId).not.toBe(secondAutoId);

    rerender(renderPair({ firstId: "custom-first", firstLabel: "First" }));
    expect(screen.getByLabelText("First").id).toBe("custom-first");
    expect(screen.getByText("First")).toHaveAttribute("for", "custom-first");
    expect(screen.getByLabelText("Second").id).toBe(secondAutoId);
    expect(screen.getByText("Second")).toHaveAttribute("for", secondAutoId);

    rerender(renderPair({ firstId: "renamed-first", firstLabel: "First" }));
    expect(screen.getByLabelText("First").id).toBe("renamed-first");
    expect(screen.getByText("First")).toHaveAttribute("for", "renamed-first");

    rerender(
      renderPair({
        firstId: undefined,
        firstLabel: undefined,
        firstError: "Required",
      }),
    );
    const alert = screen.getByRole("alert");
    const firstField = alert.closest(".base-form-field");
    const firstTriggerWithError =
      firstField?.querySelector<HTMLButtonElement>('[role="combobox"]');

    expect(alert).toHaveTextContent("Required");
    expect(screen.queryByLabelText("First")).toBeNull();
    expect(firstField).not.toBeNull();
    expect(firstField?.querySelector("label")).toBeNull();
    expect(firstTriggerWithError?.id).toBe(firstAutoId);

    rerender(
      renderPair({
        firstId: undefined,
        firstLabel: "First",
        firstError: undefined,
        showSecond: false,
      }),
    );
    expect(screen.queryByLabelText("Second")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByLabelText("First").id).toBe(firstAutoId);
    expect(screen.getByText("First")).toHaveAttribute("for", firstAutoId);
  });
});

describe("Select & SimpleSelect Escape dismissal inside Modal and stacked dialogStack", () => {
  beforeEach(() => {
    resetDialogStack();
  });

  afterEach(() => {
    resetDialogStack();
  });

  it("dismisses an open SimpleSelect on first Escape without closing its enclosing Modal, honors consumer onEscapeKeyDown, ignores non-Escape keys, and respects defaultPrevented", () => {
    const windowEscapeSpy = vi.fn();
    const handleWindowKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        windowEscapeSpy(event);
      }
    };
    window.addEventListener("keydown", handleWindowKeyDown);

    try {
      // Part A: SimpleSelect inside Modal
      const onClose = vi.fn();
      const firstRender = render(
        <Modal open onClose={onClose} ariaLabel="Host Modal">
          <SimpleSelect
            label="Choice"
            value="a"
            onChange={vi.fn()}
            options={BASIC_OPTIONS}
          />
        </Modal>,
      );

      const hostModal = screen.getByRole("dialog", { name: "Host Modal" });
      const trigger = screen.getByLabelText("Choice");
      fireEvent.click(trigger);

      const listbox = screen.getByRole("listbox");
      for (const key of ["ArrowDown", "Tab", "a", "Esc"]) {
        fireEvent.keyDown(listbox, { key });
      }
      expect(onClose).not.toHaveBeenCalled();
      expect(hostModal).toBeInTheDocument();

      fireEvent.keyDown(listbox, { key: "Escape" });
      expect(screen.queryByRole("listbox")).toBeNull();
      expect(trigger).toHaveAttribute("aria-expanded", "false");
      expect(windowEscapeSpy).not.toHaveBeenCalled();
      expect(onClose).not.toHaveBeenCalled();
      expect(
        screen.getByRole("dialog", { name: "Host Modal" }),
      ).toBeInTheDocument();

      fireEvent.keyDown(document.body, { key: "Escape" });
      expect(onClose).toHaveBeenCalledTimes(1);
      firstRender.unmount();

      // Part B: consumer onEscapeKeyDown calling e.preventDefault()
      const guardedClose = vi.fn();
      const consumerEscape = vi.fn();
      const secondRender = render(
        <Modal open onClose={guardedClose} ariaLabel="Guarded Modal">
          <Select defaultValue="a">
            <SelectTrigger aria-label="Guarded">
              <SelectValue />
            </SelectTrigger>
            <SelectContent
              onEscapeKeyDown={(event) => {
                consumerEscape();
                event.preventDefault();
              }}
            >
              <SelectItem value="a">Alpha</SelectItem>
            </SelectContent>
          </Select>
        </Modal>,
      );

      fireEvent.click(screen.getByRole("combobox", { name: "Guarded" }));
      const guardedListbox = screen.getByRole("listbox");
      windowEscapeSpy.mockClear();

      fireEvent.keyDown(guardedListbox, { key: "Escape" });
      expect(consumerEscape).toHaveBeenCalledTimes(1);
      expect(screen.getByRole("listbox")).toBeInTheDocument();
      expect(windowEscapeSpy).not.toHaveBeenCalled();
      expect(guardedClose).not.toHaveBeenCalled();
      secondRender.unmount();

      // Part C: Modal event.defaultPrevented guard
      const preventedClose = vi.fn();
      const thirdRender = render(
        <Modal open onClose={preventedClose} ariaLabel="Prevented Modal" />,
      );
      const preventEscape = (event: KeyboardEvent) => {
        event.preventDefault();
      };
      document.body.addEventListener("keydown", preventEscape);
      try {
        fireEvent.keyDown(document.body, { key: "Escape" });
      } finally {
        document.body.removeEventListener("keydown", preventEscape);
      }
      expect(preventedClose).not.toHaveBeenCalled();
      thirdRender.unmount();
    } finally {
      window.removeEventListener("keydown", handleWindowKeyDown);
    }
  });

  it("unwinds stacked Modals with SimpleSelects top-down across repeated Escape cycles, dismissDisabled toggles, and cleans up dialogStack without leaking listeners", () => {
    const outerClose = vi.fn();
    const middleClose = vi.fn();
    const topClose = vi.fn();
    const onTopValueChange = vi.fn();
    const getCounts = () => [
      outerClose.mock.calls.length,
      middleClose.mock.calls.length,
      topClose.mock.calls.length,
    ];

    const { rerender } = render(
      <StackedModalHarness
        outerClose={outerClose}
        middleClose={middleClose}
        topClose={topClose}
        onTopValueChange={onTopValueChange}
        topDismissDisabled={false}
      />,
    );

    const middleTrigger = screen.getByLabelText("Middle Select");
    const topTrigger = screen.getByLabelText("Top Select");

    expect(middleTrigger.id).not.toBe("");
    expect(topTrigger.id).not.toBe("");
    expect(middleTrigger.id).not.toBe(topTrigger.id);

    for (let cycle = 0; cycle < 3; cycle++) {
      fireEvent.click(topTrigger);
      const listbox = screen.getByRole("listbox");
      for (const key of ["Tab", "ArrowDown", "a"]) {
        fireEvent.keyDown(listbox, { key });
      }
      fireEvent.keyDown(listbox, { key: "Escape" });
      expect(screen.queryByRole("listbox")).toBeNull();
      expect(topTrigger).toHaveAttribute("aria-expanded", "false");
      expect(getCounts()).toEqual([0, 0, 0]);
    }

    fireEvent.click(topTrigger);
    fireEvent.click(screen.getByRole("option", { name: "Beta" }));
    expect(onTopValueChange).toHaveBeenCalledWith("b");
    expect(topTrigger).toHaveTextContent("Beta");
    expect(screen.queryByRole("listbox")).toBeNull();

    fireEvent.click(topTrigger);
    rerender(
      <StackedModalHarness
        outerClose={outerClose}
        middleClose={middleClose}
        topClose={topClose}
        onTopValueChange={onTopValueChange}
        topDismissDisabled={true}
      />,
    );

    fireEvent.keyDown(screen.getByRole("listbox"), { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(topTrigger).toHaveAttribute("aria-expanded", "false");
    expect(getCounts()).toEqual([0, 0, 0]);

    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(getCounts()).toEqual([0, 0, 0]);
    expect(
      screen.getByRole("dialog", { name: "Top Modal" }),
    ).toBeInTheDocument();

    rerender(
      <StackedModalHarness
        outerClose={outerClose}
        middleClose={middleClose}
        topClose={topClose}
        onTopValueChange={onTopValueChange}
        topDismissDisabled={false}
      />,
    );

    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(getCounts()).toEqual([0, 0, 1]);
    expect(screen.queryByRole("dialog", { name: "Top Modal" })).toBeNull();
    expect(
      screen.getByRole("dialog", { name: "Middle Modal" }),
    ).toBeInTheDocument();

    fireEvent.click(middleTrigger);
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(middleTrigger).toHaveAttribute("aria-expanded", "false");
    expect(getCounts()).toEqual([0, 0, 1]);

    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(getCounts()).toEqual([0, 1, 1]);
    expect(screen.queryByRole("dialog", { name: "Middle Modal" })).toBeNull();
    expect(
      screen.getByRole("dialog", { name: "Outer Modal" }),
    ).toBeInTheDocument();

    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(getCounts()).toEqual([1, 1, 1]);
    expect(screen.queryByRole("dialog", { name: "Outer Modal" })).toBeNull();

    expect(topDialogId()).toBeNull();

    fireEvent.keyDown(document.body, { key: "Escape" });
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(getCounts()).toEqual([1, 1, 1]);
  });
});
