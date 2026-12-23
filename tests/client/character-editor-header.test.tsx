import { TooltipProvider } from "@radix-ui/react-tooltip";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Card, CardBody } from "../../src/client/components/base";
import {
  CharacterEditorHeader,
  type CharacterEditorHeaderProps,
  type CharacterExportFormatKey,
} from "../../src/client/components/library/editor/character/CharacterEditorHeader";
import type { CharacterTemplate } from "../../src/schemas";

const savedTemplate: CharacterTemplate = {
  id: "c1",
  name: "Lyra",
  version: 1,
  content: "A cautious archivist.",
  summary: "Archivist of the sunken spire.",
  startingClothing: [],
  spec: "bobbinloom_chara",
};

const ccv2Template: CharacterTemplate = {
  id: "c2",
  name: "Vesper",
  version: 1,
  content: "Imported CCv2 character.",
  summary: "Wanderer.",
  startingClothing: [],
  format: "ccv2",
};

function makeProps(
  overrides: Partial<CharacterEditorHeaderProps> = {},
): CharacterEditorHeaderProps {
  return {
    editingId: null,
    editingIsCcv2: false,
    template: null,
    displayName: "",
    isDirty: false,
    canSave: true,
    saving: false,
    status: null,
    convertLoading: false,
    exporting: null,
    aiBrainstormOpen: false,
    aiLoading: false,
    aiMessageCount: 0,
    onBack: vi.fn(),
    onToggleAiBrainstorm: vi.fn(),
    onRequestConvert: vi.fn(),
    onExportNative: vi.fn(),
    onExportCcv2: vi.fn(),
    onSave: vi.fn(),
    ...overrides,
  };
}

function renderHeader(props: CharacterEditorHeaderProps) {
  return render(<CharacterEditorHeader {...props} />, {
    wrapper: TooltipProvider,
  });
}

afterEach(() => {
  cleanup();
});

describe("CharacterEditorHeader", () => {
  it("forwards ref to the sticky panel <header> element and renders a vertical leading Separator", () => {
    // Arrange
    const headerRef = createRef<HTMLElement>();

    // Act
    render(
      <TooltipProvider>
        <CharacterEditorHeader ref={headerRef} {...makeProps()} />
      </TooltipProvider>,
    );

    // Assert
    expect(headerRef.current).toBeInstanceOf(HTMLElement);
    expect(headerRef.current?.tagName).toBe("HEADER");
    expect(headerRef.current).toHaveClass(
      "base-header",
      "base-header--panel",
      "base-header--bordered",
      "base-header--sticky",
    );

    const leading = headerRef.current?.querySelector(".base-header__leading");
    const separator = screen.getByRole("separator");
    expect(leading).not.toBeNull();
    expect(leading).toContainElement(separator);
    expect(separator).toHaveAttribute("aria-orientation", "vertical");
    expect(separator).toHaveAttribute("data-orientation", "vertical");
    expect(separator).toHaveAttribute("data-spacing", "none");
    expect(separator).toHaveClass("h-[18px]", "self-center");
  });

  it("branches title, Export, Convert, and AI Assistant + message count badge across new, saved, CCv2, and orphan CCv2 states", () => {
    // Arrange
    const onToggleAiBrainstorm = vi.fn();
    const onRequestConvert = vi.fn();

    // Act — New card
    const { rerender } = renderHeader(
      makeProps({
        editingId: null,
        displayName: "Ignored",
        aiMessageCount: 0,
        aiBrainstormOpen: false,
        onToggleAiBrainstorm,
        onRequestConvert,
      }),
    );

    // Assert — New card
    expect(
      screen.getByRole("heading", { name: "New Character" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Export" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: /Convert to BL Format|Converting/ }),
    ).toBeNull();
    const newAiButton = screen.getByRole("button", { name: "AI Assistant" });
    expect(newAiButton).toHaveAttribute("title", "Open AI Brainstorm Assistant");
    expect(newAiButton.querySelector(".base-badge")).toBeNull();

    // Act — Saved card with blank displayName & positive count
    rerender(
      <CharacterEditorHeader
        {...makeProps({
          editingId: "c1",
          template: savedTemplate,
          displayName: "",
          aiMessageCount: 1,
          aiBrainstormOpen: true,
          onToggleAiBrainstorm,
          onRequestConvert,
        })}
      />,
    );

    // Assert — Saved card with blank displayName & positive count
    expect(
      screen.getByRole("heading", { name: "Edit: Untitled" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Export" })).toBeInTheDocument();
    const savedAiButton = screen.getByRole("button", { name: /AI Assistant/ });
    expect(savedAiButton).toHaveAttribute("title", "Hide AI Assistant");
    expect(savedAiButton.querySelector(".base-badge")).toHaveTextContent("1");
    fireEvent.click(savedAiButton);
    expect(onToggleAiBrainstorm).toHaveBeenCalledTimes(1);

    // Act — Saved card with negative count
    rerender(
      <CharacterEditorHeader
        {...makeProps({
          editingId: "c1",
          template: savedTemplate,
          displayName: "Lyra",
          aiMessageCount: -1,
          onToggleAiBrainstorm,
          onRequestConvert,
        })}
      />,
    );

    // Assert — Saved card with negative count
    expect(
      screen.getByRole("heading", { name: "Edit: Lyra" }),
    ).toBeInTheDocument();
    const negativeCountAiButton = screen.getByRole("button", {
      name: "AI Assistant",
    });
    expect(negativeCountAiButton.querySelector(".base-badge")).toBeNull();

    // Act — CCv2 card (idle)
    rerender(
      <CharacterEditorHeader
        {...makeProps({
          editingId: "c2",
          editingIsCcv2: true,
          template: ccv2Template,
          aiMessageCount: 4,
          convertLoading: false,
          onToggleAiBrainstorm,
          onRequestConvert,
        })}
      />,
    );

    // Assert — CCv2 card (idle)
    expect(screen.queryByRole("button", { name: /AI Assistant/ })).toBeNull();
    const convertButton = screen.getByRole("button", {
      name: "Convert to BL Format",
    });
    expect(convertButton).toBeEnabled();
    fireEvent.click(convertButton);
    expect(onRequestConvert).toHaveBeenCalledTimes(1);
    expect(onRequestConvert).toHaveBeenCalledWith(ccv2Template);

    // Act — CCv2 card (converting)
    rerender(
      <CharacterEditorHeader
        {...makeProps({
          editingId: "c2",
          editingIsCcv2: true,
          template: ccv2Template,
          aiMessageCount: 4,
          convertLoading: true,
          onToggleAiBrainstorm,
          onRequestConvert,
        })}
      />,
    );

    // Assert — CCv2 card (converting)
    const convertingButton = screen.getByRole("button", {
      name: "Converting…",
    });
    expect(convertingButton).toBeDisabled();

    // Act — Orphan CCv2 (no backing template)
    rerender(
      <CharacterEditorHeader
        {...makeProps({
          editingId: "c3",
          editingIsCcv2: true,
          template: null,
          onToggleAiBrainstorm,
          onRequestConvert,
        })}
      />,
    );

    // Assert — Orphan CCv2
    expect(
      screen.queryByRole("button", { name: /Convert to BL Format|Converting/ }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: /AI Assistant/ })).toBeNull();
  });

  it.each<
    [
      string,
      {
        saving: boolean;
        canSave: boolean;
        isDirty: boolean;
        exporting: CharacterExportFormatKey | null;
      },
      {
        saveDisabled: boolean;
        backDisabled: boolean;
        exportDisabled: boolean;
      },
    ]
  >([
    [
      "clean saved",
      { saving: false, canSave: true, isDirty: false, exporting: null },
      { saveDisabled: true, backDisabled: false, exportDisabled: false },
    ],
    [
      "missing required name",
      { saving: false, canSave: false, isDirty: true, exporting: null },
      { saveDisabled: true, backDisabled: false, exportDisabled: false },
    ],
    [
      "dirty & valid",
      { saving: false, canSave: true, isDirty: true, exporting: null },
      { saveDisabled: false, backDisabled: false, exportDisabled: false },
    ],
    [
      "saving in progress",
      { saving: true, canSave: true, isDirty: true, exporting: null },
      { saveDisabled: true, backDisabled: true, exportDisabled: true },
    ],
    [
      "exporting in progress",
      { saving: false, canSave: true, isDirty: true, exporting: "webp" },
      { saveDisabled: false, backDisabled: false, exportDisabled: true },
    ],
  ])(
    "enforces the Save, Back to List, and Export disabled matrix (%s)",
    (_label, flags, expected) => {
      // Arrange
      const props = makeProps({
        editingId: "c1",
        template: savedTemplate,
        ...flags,
      });

      // Act
      renderHeader(props);
      const saveButton = screen.getByRole("button", { name: "Save" });
      const backButton = screen.getByRole("button", { name: "Back to List" });
      const exportButton = screen.getByRole("button", { name: "Export" });

      // Assert
      if (expected.saveDisabled) {
        expect(saveButton).toBeDisabled();
      } else {
        expect(saveButton).toBeEnabled();
        fireEvent.click(saveButton);
        expect(props.onSave).toHaveBeenCalledTimes(1);
      }

      if (expected.backDisabled) {
        expect(backButton).toBeDisabled();
      } else {
        expect(backButton).toBeEnabled();
        fireEvent.click(backButton);
        expect(props.onBack).toHaveBeenCalledTimes(1);
      }

      if (expected.exportDisabled) {
        expect(exportButton).toBeDisabled();
      } else {
        expect(exportButton).toBeEnabled();
      }
    },
  );

  it("truncates verbose/adversarial status badges with maxWidth 260px and verbatim title alongside Unsaved badge", () => {
    // Arrange
    const longError =
      "Save failed: " +
      "E".repeat(300) +
      ' %s %n 100% <script>alert(1)</script> {{user}} "q"';
    const savedStatusText = 'Saved "Aria" 100%';

    // Act — Dirty with adversarial error status
    const { container, rerender } = renderHeader(
      makeProps({
        editingId: "c1",
        template: savedTemplate,
        isDirty: true,
        status: { text: longError, isError: true },
      }),
    );

    // Assert — Unsaved + truncated danger badge
    const unsavedBadge = container.querySelector(
      '.base-badge[data-variant="warning"]',
    );
    expect(unsavedBadge).not.toBeNull();
    expect(unsavedBadge).toHaveTextContent("Unsaved");

    const dangerBadge = container.querySelector<HTMLElement>(
      '.base-badge[data-variant="danger"]',
    );
    expect(dangerBadge).not.toBeNull();
    expect(dangerBadge).toHaveAttribute("data-truncate", "true");
    expect(dangerBadge?.style.maxWidth).toBe("260px");
    expect(dangerBadge?.title).toBe(longError);
    expect(dangerBadge?.textContent).toBe(longError);

    const innerSpans = dangerBadge?.querySelectorAll(":scope > span");
    const textSpan = innerSpans?.[innerSpans.length - 1];
    expect(textSpan).toHaveClass("text-ellipsis", "whitespace-nowrap");
    expect(textSpan?.textContent).toBe(longError);

    // Act — Clean with success status
    rerender(
      <CharacterEditorHeader
        {...makeProps({
          editingId: "c1",
          template: savedTemplate,
          isDirty: false,
          status: { text: savedStatusText, isError: false },
        })}
      />,
    );

    // Assert — No Unsaved badge; truncated success badge
    expect(
      container.querySelector('.base-badge[data-variant="warning"]'),
    ).toBeNull();
    const successBadge = container.querySelector<HTMLElement>(
      '.base-badge[data-variant="success"]',
    );
    expect(successBadge).not.toBeNull();
    expect(successBadge).toHaveAttribute("data-truncate", "true");
    expect(successBadge?.style.maxWidth).toBe("260px");
    expect(successBadge?.title).toBe(savedStatusText);
    expect(successBadge?.textContent).toBe(savedStatusText);

    // Act — Clean with no status
    rerender(
      <CharacterEditorHeader
        {...makeProps({
          editingId: "c1",
          template: savedTemplate,
          isDirty: false,
          status: null,
        })}
      />,
    );

    // Assert — Zero warning/danger/success status badges
    expect(
      container.querySelector(
        '.base-badge[data-variant="warning"], .base-badge[data-variant="danger"], .base-badge[data-variant="success"]',
      ),
    ).toBeNull();
  });
});

describe("Card.Body / CardBody ref forwarding", () => {
  it("forwards refs to the inner .base-card__body div (createRef and callback ref)", () => {
    // Arrange
    const objRef = createRef<HTMLDivElement>();
    let captured: HTMLDivElement | null = null;

    // Act — Compound Card.Body with object ref
    const { unmount } = render(
      <Card variant="elevated" padding="none">
        <Card.Body ref={objRef} padding="lg" gap="md">
          Body
        </Card.Body>
      </Card>,
    );

    // Assert — Object ref points to inner .base-card__body, not outer .base-card
    expect(objRef.current).toBeInstanceOf(HTMLDivElement);
    expect(objRef.current).toHaveClass(
      "base-card__body",
      "base-card--pad-lg",
      "base-card__body--gap-md",
    );
    expect(objRef.current).not.toHaveClass("base-card");
    expect(objRef.current?.parentElement).toHaveClass("base-card");

    unmount();

    // Act — Standalone CardBody with callback ref
    render(
      <CardBody
        ref={(el) => {
          captured = el;
        }}
        padding="sm"
      >
        Inner
      </CardBody>,
    );

    // Assert — Callback ref receives inner .base-card__body HTMLDivElement
    expect(captured).toBeInstanceOf(HTMLDivElement);
    expect(captured).toHaveClass("base-card__body", "base-card--pad-sm");
  });
});
