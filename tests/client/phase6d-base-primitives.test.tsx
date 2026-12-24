import { TooltipProvider } from "@radix-ui/react-tooltip";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  Accordion,
  type AccordionSize,
  type AccordionVariant,
} from "../../src/client/components/base/Accordion/Accordion";
import {
  AvatarBadge,
  type AvatarBadgeSize,
} from "../../src/client/components/base/AvatarBadge/AvatarBadge";
import {
  CharacterAvatar,
  type CharacterAvatarVariant,
} from "../../src/client/components/base/CharacterAvatar/CharacterAvatar";
import {
  ColorSwatchPair,
  ColorSwatchPicker,
  SwatchBadge,
  ThemePreviewSurface,
} from "../../src/client/components/base/ColorSwatch/ColorSwatch";
import { CoverArt } from "../../src/client/components/base/CoverArt/CoverArt";
import {
  StatusMessage,
  type StatusMessageTone,
} from "../../src/client/components/base/StatusMessage/StatusMessage";
import { TagRow } from "../../src/client/components/base/TagRow/TagRow";

class MockResizeObserver {
  static instances: MockResizeObserver[] = [];

  readonly callback: ResizeObserverCallback;
  readonly observed: Element[] = [];
  disconnected = false;
  readonly observeSpy = vi.fn((target: Element) => {
    this.observed.push(target);
  });
  readonly unobserveSpy = vi.fn();
  readonly disconnectSpy = vi.fn(() => {
    this.disconnected = true;
  });

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    MockResizeObserver.instances.push(this);
  }

  observe(target: Element): void {
    this.observeSpy(target);
  }

  unobserve(target: Element): void {
    this.unobserveSpy(target);
  }

  disconnect(): void {
    this.disconnectSpy();
  }

  static reset(): void {
    MockResizeObserver.instances = [];
  }

  static triggerAll(): void {
    for (const instance of MockResizeObserver.instances) {
      if (!instance.disconnected && instance.observed.length > 0) {
        instance.callback([], instance as unknown as ResizeObserver);
      }
    }
  }
}

function getTagRowCounts(row: HTMLElement): {
  visible: number;
  hidden: number;
} {
  const visible = Array.from(row.children).filter((child) =>
    child.classList.contains("color-tag-chip"),
  ).length;
  const overflowBadge = row.querySelector<HTMLElement>(
    '[aria-label*="more items:"]',
  );
  const hidden = overflowBadge
    ? Number.parseInt((overflowBadge.textContent ?? "").replace("+", ""), 10)
    : 0;
  return { visible, hidden };
}

function requireElement<T extends Element>(el: T | null, label: string): T {
  if (!el) {
    throw new Error(`Expected element to exist: ${label}`);
  }
  return el;
}

describe("Phase 6D Base Primitives", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    MockResizeObserver.reset();
  });

  it("Accordion_VariantsControlledUncontrolledAndActionIsolation", () => {
    const variants: readonly AccordionVariant[] = [
      "default",
      "elevated",
      "panel",
      "ghost",
    ];
    const sizes: readonly AccordionSize[] = ["sm", "md"];

    for (const variant of variants) {
      for (const size of sizes) {
        const { container, unmount } = render(
          <Accordion
            variant={variant}
            size={size}
            title={`Section ${variant}-${size}`}
          >
            <div>Body {variant}</div>
          </Accordion>,
        );
        const root = requireElement(
          container.querySelector<HTMLElement>(".base-accordion"),
          `accordion ${variant}-${size}`,
        );
        expect(root).toHaveAttribute("data-variant", variant);
        expect(root).toHaveAttribute("data-size", size);
        expect(root).not.toHaveAttribute("data-open");
        unmount();
      }
    }

    const onAction = vi.fn();
    const onUncontrolledChange = vi.fn();

    const { container, unmount: unmountUncontrolled } = render(
      <TooltipProvider>
        <Accordion
          variant="elevated"
          size="sm"
          title="Diagnostic Headers"
          titleTone="subtle"
          monoTitle
          icon="Settings"
          tooltip="Raw HTTP headers"
          description="Inspect outgoing request metadata"
          summary={<span data-testid="acc-summary">3 headers cached</span>}
          badge={<span data-testid="acc-badge">Beta</span>}
          action={
            <button type="button" onClick={onAction}>
              Copy
            </button>
          }
          onOpenChange={onUncontrolledChange}
        >
          <div>Expanded header payload</div>
        </Accordion>
      </TooltipProvider>,
    );

    const root = requireElement(
      container.querySelector<HTMLElement>(".base-accordion"),
      "uncontrolled accordion root",
    );
    const trigger = within(root).getByRole("button", {
      name: /Diagnostic Headers/i,
    });
    const titleSpan = requireElement(
      root.querySelector<HTMLElement>(".base-accordion__title"),
      "accordion title span",
    );

    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).toHaveAttribute("aria-controls");
    expect(root).not.toHaveAttribute("data-open");
    expect(root.querySelector("svg")).toBeInTheDocument();
    expect(titleSpan).toHaveClass("font-mono", "opacity-75");
    expect(screen.getByText("Inspect outgoing request metadata")).toBeVisible();
    expect(screen.getByTestId("acc-summary")).toBeVisible();
    expect(screen.getByTestId("acc-badge")).toBeVisible();
    expect(
      within(root).getByRole("img", { name: "More information" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("region")).toBeNull();
    expect(screen.queryByText("Expanded header payload")).toBeNull();

    // Clicking action while collapsed must fire action without toggling accordion
    fireEvent.click(within(root).getByRole("button", { name: "Copy" }));
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(onUncontrolledChange).not.toHaveBeenCalled();
    expect(trigger).toHaveAttribute("aria-expanded", "false");

    // Uncontrolled open
    fireEvent.click(trigger);
    expect(onUncontrolledChange).toHaveBeenCalledWith(true);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(root).toHaveAttribute("data-open", "true");
    expect(titleSpan).toHaveClass("opacity-100");
    const region = screen.getByRole("region");
    const controlsId = trigger.getAttribute("aria-controls");
    expect(controlsId).toBeTruthy();
    expect(region).toHaveAttribute("id", controlsId);
    expect(region).toHaveAttribute("aria-labelledby", trigger.id);
    expect(within(region).getByText("Expanded header payload")).toBeVisible();

    // Clicking action while expanded must not collapse accordion
    fireEvent.click(within(root).getByRole("button", { name: "Copy" }));
    expect(onAction).toHaveBeenCalledTimes(2);
    expect(onUncontrolledChange).toHaveBeenCalledTimes(1);
    expect(trigger).toHaveAttribute("aria-expanded", "true");

    // Uncontrolled close
    fireEvent.click(trigger);
    expect(onUncontrolledChange).toHaveBeenLastCalledWith(false);
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(root).not.toHaveAttribute("data-open");
    expect(screen.queryByRole("region")).toBeNull();
    expect(screen.getByTestId("acc-summary")).toBeVisible();
    unmountUncontrolled();

    // Custom ReactNode icon & controlled mode without self-mutating
    const onControlledChange = vi.fn();
    const controlled = render(
      <Accordion
        open={false}
        onOpenChange={onControlledChange}
        icon={<span data-testid="custom-acc-icon">*</span>}
        title="Controlled Section"
      >
        <div>Controlled body</div>
      </Accordion>,
    );

    expect(controlled.getByTestId("custom-acc-icon")).toBeInTheDocument();
    const controlledTrigger = controlled.getByRole("button", {
      name: /Controlled Section/i,
    });
    expect(controlledTrigger).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(controlledTrigger);
    expect(onControlledChange).toHaveBeenCalledWith(true);
    expect(controlledTrigger).toHaveAttribute("aria-expanded", "false");
    expect(controlled.queryByText("Controlled body")).toBeNull();

    controlled.rerender(
      <Accordion
        open={true}
        onOpenChange={onControlledChange}
        icon={<span data-testid="custom-acc-icon">*</span>}
        title="Controlled Section"
      >
        <div>Controlled body</div>
      </Accordion>,
    );
    expect(controlledTrigger).toHaveAttribute("aria-expanded", "true");
    expect(controlled.getByText("Controlled body")).toBeVisible();
    fireEvent.click(controlledTrigger);
    expect(onControlledChange).toHaveBeenLastCalledWith(false);
    expect(controlledTrigger).toHaveAttribute("aria-expanded", "true");
    expect(controlled.getByText("Controlled body")).toBeVisible();
  });

  it("StatusMessage_TonesAutoCollapseBoundaryDisclosureResetAndInlineBugProbe", () => {
    const tones: readonly StatusMessageTone[] = ["neutral", "ok", "warn", "err"];

    for (const variant of ["banner", "inline"] as const) {
      for (const tone of tones) {
        const { unmount } = render(
          <StatusMessage variant={variant} tone={tone}>
            {`${variant}-${tone}`}
          </StatusMessage>,
        );
        const status = screen.getByRole("status");
        expect(status).toHaveAttribute("aria-live", "polite");
        expect(status).toHaveAttribute("data-variant", variant);
        expect(status).toHaveAttribute("data-tone", tone);
        expect(status.querySelector("svg")).toBeInTheDocument();
        unmount();
      }
    }

    const onDismiss = vi.fn();
    const bannerControls = render(
      <StatusMessage
        tone="warn"
        sticky
        loading
        onDismiss={onDismiss}
      >
        Syncing workspace
      </StatusMessage>,
    );
    const stickyStatus = bannerControls.getByRole("status");
    expect(stickyStatus).toHaveAttribute("data-sticky", "true");
    expect(stickyStatus).toHaveClass("sticky");
    expect(stickyStatus.querySelector(".animate-spin")).toBeInTheDocument();
    fireEvent.click(
      within(stickyStatus).getByRole("button", { name: "Dismiss status" }),
    );
    expect(onDismiss).toHaveBeenCalledTimes(1);
    bannerControls.unmount();

    const noIcon = render(<StatusMessage icon={false}>Plain message</StatusMessage>);
    expect(noIcon.getByRole("status").querySelector("svg")).toBeNull();
    noIcon.unmount();

    const customIcon = render(
      <StatusMessage icon={<span data-testid="custom-status-icon">!</span>}>
        Custom icon message
      </StatusMessage>,
    );
    expect(customIcon.getByTestId("custom-status-icon")).toBeInTheDocument();
    customIcon.unmount();

    // Boundary table for autoCollapseDetail
    const exact96 = "a".repeat(96);
    const exact97 = "b".repeat(97);
    const padded96 = `   ${"c".repeat(96)}   `;
    const padded97 = `   ${"d".repeat(97)}   `;

    const boundaryCases: Array<{
      label: string;
      content: ReactNode;
      detail?: string;
      expectedSummary: string;
      expectedDetail: string | null;
      expectedCompact: boolean;
    }> = [
      {
        label: "exact 96-char string stays uncollapsed",
        content: exact96,
        expectedSummary: exact96,
        expectedDetail: null,
        expectedCompact: true,
      },
      {
        label: "97-char string truncates to 93 chars plus ellipsis",
        content: exact97,
        expectedSummary: `${"b".repeat(93)}…`,
        expectedDetail: exact97,
        expectedCompact: true,
      },
      {
        label: "multi-line collapses to first line",
        content: "First summary line\nSecond stack line\nThird stack line",
        expectedSummary: "First summary line",
        expectedDetail: "First summary line\nSecond stack line\nThird stack line",
        expectedCompact: true,
      },
      {
        label: "padded 96-char whitespace trims and stays uncollapsed",
        content: padded96,
        expectedSummary: "c".repeat(96),
        expectedDetail: null,
        expectedCompact: true,
      },
      {
        label: "padded 97-char whitespace trims before truncating",
        content: padded97,
        expectedSummary: `${"d".repeat(93)}…`,
        expectedDetail: "d".repeat(97),
        expectedCompact: true,
      },
      {
        label: "ReactNode children ignore autoCollapseDetail",
        content: <span data-testid="react-node-msg">{"e".repeat(110)}</span>,
        expectedSummary: "e".repeat(110),
        expectedDetail: null,
        expectedCompact: false,
      },
      {
        label: "explicit detail takes precedence over autoCollapseDetail",
        content: "f".repeat(110),
        detail: "Explicit trace payload",
        expectedSummary: "f".repeat(110),
        expectedDetail: "Explicit trace payload",
        expectedCompact: true,
      },
    ];

    for (const testCase of boundaryCases) {
      const { container, unmount } = render(
        <StatusMessage
          variant="banner"
          autoCollapseDetail
          detail={testCase.detail}
        >
          {testCase.content}
        </StatusMessage>,
      );
      const status = screen.getByRole("status");
      if (testCase.expectedCompact) {
        expect(status, testCase.label).toHaveAttribute("data-compact", "true");
      } else {
        expect(status, testCase.label).not.toHaveAttribute("data-compact");
      }
      expect(status.textContent, testCase.label).toContain(
        testCase.expectedSummary,
      );

      const detailsButton = within(status).queryByRole("button", {
        name: "Details",
      });
      if (testCase.expectedDetail === null) {
        expect(detailsButton, testCase.label).toBeNull();
        expect(container.querySelector("pre"), testCase.label).toBeNull();
      } else {
        expect(detailsButton, testCase.label).not.toBeNull();
        fireEvent.click(detailsButton!);
        const pre = requireElement(
          container.querySelector("pre"),
          `${testCase.label} <pre>`,
        );
        expect(pre.textContent).toBe(testCase.expectedDetail);
        expect(
          within(status).getByRole("button", { name: "Hide" }),
        ).toBeInTheDocument();
      }
      unmount();
    }

    // Disclosure toggle and reset behavior (sticky preserves; tone/detail/children reset)
    const disclosure = render(
      <StatusMessage tone="neutral" detail="Initial detail" sticky={false}>
        Initial summary
      </StatusMessage>,
    );
    fireEvent.click(disclosure.getByRole("button", { name: "Details" }));
    expect(disclosure.container.querySelector("pre")?.textContent).toBe(
      "Initial detail",
    );
    expect(
      disclosure.getByRole("button", { name: "Hide" }),
    ).toBeInTheDocument();

    // Toggling sticky must preserve expanded state
    disclosure.rerender(
      <StatusMessage tone="neutral" detail="Initial detail" sticky={true}>
        Initial summary
      </StatusMessage>,
    );
    expect(disclosure.container.querySelector("pre")?.textContent).toBe(
      "Initial detail",
    );
    expect(
      disclosure.getByRole("button", { name: "Hide" }),
    ).toBeInTheDocument();

    // Changing tone must reset disclosure
    disclosure.rerender(
      <StatusMessage tone="warn" detail="Initial detail" sticky={true}>
        Initial summary
      </StatusMessage>,
    );
    expect(disclosure.container.querySelector("pre")).toBeNull();
    expect(
      disclosure.getByRole("button", { name: "Details" }),
    ).toBeInTheDocument();

    // Re-expand then change detail -> resets
    fireEvent.click(disclosure.getByRole("button", { name: "Details" }));
    expect(disclosure.container.querySelector("pre")).not.toBeNull();
    disclosure.rerender(
      <StatusMessage tone="warn" detail="Updated detail" sticky={true}>
        Initial summary
      </StatusMessage>,
    );
    expect(disclosure.container.querySelector("pre")).toBeNull();
    expect(
      disclosure.getByRole("button", { name: "Details" }),
    ).toBeInTheDocument();

    // Re-expand then change children -> resets
    fireEvent.click(disclosure.getByRole("button", { name: "Details" }));
    expect(disclosure.container.querySelector("pre")).not.toBeNull();
    disclosure.rerender(
      <StatusMessage tone="warn" detail="Updated detail" sticky={true}>
        Updated summary
      </StatusMessage>,
    );
    expect(disclosure.container.querySelector("pre")).toBeNull();
    expect(
      disclosure.getByRole("button", { name: "Details" }),
    ).toBeInTheDocument();
    disclosure.unmount();
  });

  it("StatusMessage_InlineAutoCollapseDetailDoesNotSilentlyDiscardContent_BugProbe", () => {
    // Inline variant + autoCollapseDetail with >96-char string
    // must not silently truncate/discard content without a disclosure mechanism.
    const longInlineMessage = "z".repeat(120);
    render(
      <StatusMessage variant="inline" autoCollapseDetail>
        {longInlineMessage}
      </StatusMessage>,
    );
    const inlineStatus = screen.getByRole("status");
    const hasUntruncatedText = (inlineStatus.textContent ?? "").includes(
      longInlineMessage,
    );
    const inlineDetailsBtn = within(inlineStatus).queryByRole("button", {
      name: /details/i,
    });
    expect(hasUntruncatedText || inlineDetailsBtn !== null).toBe(true);
    if (inlineDetailsBtn) {
      fireEvent.click(inlineDetailsBtn);
      expect(inlineStatus.textContent).toContain(longInlineMessage);
    }
  });

  it("AvatarBadge_ShapesSizesFallbackResetNegativeSizeAndKeyboardProbe", () => {
    const shapes = ["global", "square", "rounded", "circle"] as const;
    const expectedShapeClass: Record<(typeof shapes)[number], string> = {
      global: "rounded-avatar",
      square: "rounded-[2px]",
      rounded: "rounded-surface",
      circle: "rounded-full",
    };

    for (const shape of shapes) {
      const { container, unmount } = render(
        <AvatarBadge name="Test" shape={shape} />,
      );
      const badge = requireElement(
        container.firstElementChild as HTMLElement | null,
        `avatar shape ${shape}`,
      );
      expect(badge).toHaveAttribute("data-shape", shape);
      expect(badge).toHaveClass(expectedShapeClass[shape]);
      unmount();
    }

    const sizeExpectations: Array<{ size: AvatarBadgeSize; px: number }> = [
      { size: "xs", px: 24 },
      { size: "sm", px: 30 },
      { size: "md", px: 36 },
      { size: "lg", px: 44 },
      { size: "xl", px: 60 },
    ];
    for (const { size, px } of sizeExpectations) {
      const { container, unmount } = render(
        <AvatarBadge name="Size" size={size} />,
      );
      const badge = requireElement(
        container.firstElementChild as HTMLElement | null,
        `avatar size ${String(size)}`,
      );
      expect(badge).toHaveAttribute("data-size", String(size));
      expect(badge.style.width).toBe(`${px}px`);
      expect(badge.style.height).toBe(`${px}px`);
      expect(badge.style.minWidth).toBe(`${px}px`);
      expect(badge.style.minHeight).toBe(`${px}px`);
      unmount();
    }

    const customSize = render(<AvatarBadge name="Custom" size={52} />);
    const customBadge = requireElement(
      customSize.container.firstElementChild as HTMLElement | null,
      "custom numeric size avatar",
    );
    expect(customBadge).not.toHaveAttribute("data-size");
    expect(customBadge.style.width).toBe("52px");
    expect(customBadge.style.height).toBe("52px");
    customSize.unmount();

    // img error -> initial letter fallback -> reset when src changes
    const imgFlow = render(<AvatarBadge src="/first.png" name="alice" />);
    const initialImg = imgFlow.getByRole("img", { name: "alice" });
    expect(initialImg).toHaveAttribute("src", "/first.png");
    fireEvent.error(initialImg);
    expect(imgFlow.queryByRole("img")).toBeNull();
    expect(imgFlow.getByText("A")).toBeInTheDocument();

    imgFlow.rerender(<AvatarBadge src="/second.png" name="alice" />);
    const resetImg = imgFlow.getByRole("img", { name: "alice" });
    expect(resetImg).toHaveAttribute("src", "/second.png");
    imgFlow.unmount();

    // Custom icon fallback overrides initial letter
    const iconFallback = render(
      <AvatarBadge src="/broken-icon.png" name="alice" icon="Bot" />,
    );
    fireEvent.error(iconFallback.getByRole("img", { name: "alice" }));
    expect(iconFallback.queryByText("A")).toBeNull();
    expect(iconFallback.container.querySelector("svg")).toBeInTheDocument();
    iconFallback.unmount();

    // Whitespace-only name renders default "User" icon instead of empty space
    const wsFallback = render(
      <AvatarBadge src="/broken-ws.png" name="   " />,
    );
    fireEvent.error(wsFallback.getByRole("img"));
    expect(wsFallback.container.querySelector("svg")).toBeInTheDocument();
    expect(wsFallback.container.textContent).toBe("");
    wsFallback.unmount();

    // Interactive role/tabIndex and click handling
    const onBadgeClick = vi.fn();
    const interactive = render(
      <AvatarBadge name="Interactive" onClick={onBadgeClick} />,
    );
    const interactiveBtn = interactive.getByRole("button");
    expect(interactiveBtn).toHaveAttribute("tabindex", "0");
    fireEvent.click(interactiveBtn);
    expect(onBadgeClick).toHaveBeenCalledTimes(1);
    interactive.unmount();
  });

  it("AvatarBadge_InteractiveRoleButtonRespondsToEnterAndSpaceKeys_BugProbe", () => {
    const onBadgeClick = vi.fn();
    const interactive = render(
      <AvatarBadge name="Interactive" onClick={onBadgeClick} />,
    );
    const interactiveBtn = interactive.getByRole("button");
    fireEvent.keyDown(interactiveBtn, { key: "Enter" });
    expect(onBadgeClick).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(interactiveBtn, { key: " " });
    expect(onBadgeClick).toHaveBeenCalledTimes(2);
  });

  it("AvatarBadge_NegativeNumericSizeClampsToPositiveDimensions_BugProbe", () => {
    const negativeSize = render(<AvatarBadge name="Neg" size={-20} />);
    const negBadge = requireElement(
      negativeSize.container.firstElementChild as HTMLElement | null,
      "negative size avatar",
    );
    expect(Number.parseFloat(negBadge.style.width)).toBeGreaterThan(0);
    expect(Number.parseFloat(negBadge.style.height)).toBeGreaterThan(0);
  });

  it("CharacterAvatar_VariantsUrlsFallbackResetAndWhitespaceTrimProbe", () => {
    const variants: Array<{
      variant: CharacterAvatarVariant;
      markerClass: string;
    }> = [
      { variant: "portrait", markerClass: "card-portrait-avatar" },
      { variant: "list", markerClass: "card-list-avatar" },
      { variant: "grid", markerClass: "card-grid-thumb" },
      { variant: "chip", markerClass: "selected-cast-avatar" },
      { variant: "cover-tile", markerClass: "cover-art-tile-img" },
      { variant: "custom", markerClass: "size-11" },
    ];

    for (const { variant, markerClass } of variants) {
      const { container, unmount } = render(
        <CharacterAvatar
          template={{ id: "c-var", name: "Lyra" }}
          variant={variant}
          size={variant === "custom" ? 48 : undefined}
        />,
      );
      const img = screen.getByRole("img", { name: "Lyra" });
      expect(img).toHaveAttribute("data-variant", variant);
      expect(img).toHaveClass("library-avatar", markerClass);
      if (variant === "custom") {
        expect(img.style.width).toBe("48px");
        expect(img.style.height).toBe("48px");
      }
      fireEvent.error(img);
      const placeholder = requireElement(
        container.querySelector<HTMLElement>(".avatar-placeholder"),
        `placeholder ${variant}`,
      );
      expect(placeholder).toHaveAttribute("data-variant", variant);
      expect(placeholder).toHaveClass(markerClass);
      expect(placeholder.textContent).toBe("L");
      unmount();
    }

    // URL generation: persona, template, avatarFile (+ playthroughId)
    const personaPortrait = render(
      <CharacterAvatar
        persona={{ id: "p-1", name: "Hero", avatarUpdatedAt: 101 }}
        variant="portrait"
      />,
    );
    expect(personaPortrait.getByRole("img", { name: "Hero" })).toHaveAttribute(
      "src",
      "/api/personas/p-1/avatar?t=101",
    );
    personaPortrait.unmount();

    const personaList = render(
      <CharacterAvatar
        persona={{ id: "p-1", name: "Hero", avatarUpdatedAt: 101 }}
        variant="list"
      />,
    );
    expect(personaList.getByRole("img", { name: "Hero" })).toHaveAttribute(
      "src",
      "/api/personas/p-1/avatar?type=profile&t=101",
    );
    personaList.unmount();

    const templateTitle = render(
      <CharacterAvatar
        template={{
          id: "c-1",
          name: "Lyra",
          title: "The Bard",
          avatarUpdatedAt: 202,
        }}
        variant="portrait"
      />,
    );
    expect(
      templateTitle.getByRole("img", { name: "The Bard" }),
    ).toHaveAttribute("src", "/api/characters/c-1/avatar?t=202");
    templateTitle.unmount();

    const templateOriginal = render(
      <CharacterAvatar
        template={{ id: "c-1", name: "Lyra" }}
        variant="grid"
        type="original"
      />,
    );
    expect(templateOriginal.getByRole("img", { name: "Lyra" })).toHaveAttribute(
      "src",
      "/api/characters/c-1/avatar?type=original",
    );
    templateOriginal.unmount();

    const playthroughOverride = render(
      <CharacterAvatar
        template={{ id: "c-1", name: "Lyra" }}
        avatarFile="deadbeef.png"
        playthroughId="pt-9"
      />,
    );
    expect(
      playthroughOverride.getByRole("img", { name: "Lyra" }),
    ).toHaveAttribute("src", "/api/images/deadbeef.png?playthroughId=pt-9");
    playthroughOverride.unmount();

    // No-entity placeholder
    const noEntity = render(<CharacterAvatar alt="Guest" />);
    expect(noEntity.queryByRole("img")).toBeNull();
    const noEntityPlaceholder = requireElement(
      noEntity.container.querySelector<HTMLElement>(".avatar-placeholder"),
      "no-entity placeholder",
    );
    expect(noEntityPlaceholder).toHaveAttribute("aria-label", "Guest");
    expect(noEntityPlaceholder.textContent).toBe("G");
    noEntity.unmount();

    // img error -> placeholder -> reset on template.id, avatarUpdatedAt, and avatarFile changes
    const resetFlow = render(
      <CharacterAvatar
        template={{ id: "t-1", name: "Alpha", avatarUpdatedAt: 1 }}
      />,
    );
    fireEvent.error(resetFlow.getByRole("img", { name: "Alpha" }));
    expect(
      resetFlow.container.querySelector(".avatar-placeholder")?.textContent,
    ).toBe("A");

    // Reset on template.id change
    resetFlow.rerender(
      <CharacterAvatar
        template={{ id: "t-2", name: "Beta", avatarUpdatedAt: 1 }}
      />,
    );
    const afterIdImg = resetFlow.getByRole("img", { name: "Beta" });
    expect(afterIdImg).toHaveAttribute(
      "src",
      "/api/characters/t-2/avatar?t=1",
    );
    fireEvent.error(afterIdImg);
    expect(
      resetFlow.container.querySelector(".avatar-placeholder")?.textContent,
    ).toBe("B");

    // Reset on avatarUpdatedAt change
    resetFlow.rerender(
      <CharacterAvatar
        template={{ id: "t-2", name: "Beta", avatarUpdatedAt: 2 }}
      />,
    );
    const afterTimestampImg = resetFlow.getByRole("img", { name: "Beta" });
    expect(afterTimestampImg).toHaveAttribute(
      "src",
      "/api/characters/t-2/avatar?t=2",
    );
    fireEvent.error(afterTimestampImg);
    expect(
      resetFlow.container.querySelector(".avatar-placeholder")?.textContent,
    ).toBe("B");

    // Reset on avatarFile change
    resetFlow.rerender(
      <CharacterAvatar
        template={{ id: "t-2", name: "Beta", avatarUpdatedAt: 2 }}
        avatarFile="portrait-v1.png"
      />,
    );
    const afterAvatarFileImg = resetFlow.getByRole("img", { name: "Beta" });
    expect(afterAvatarFileImg).toHaveAttribute(
      "src",
      "/api/images/portrait-v1.png",
    );
    fireEvent.error(afterAvatarFileImg);
    expect(
      resetFlow.container.querySelector(".avatar-placeholder")?.textContent,
    ).toBe("B");

    resetFlow.rerender(
      <CharacterAvatar
        template={{ id: "t-2", name: "Beta", avatarUpdatedAt: 2 }}
        avatarFile="portrait-v2.png"
      />,
    );
    expect(resetFlow.getByRole("img", { name: "Beta" })).toHaveAttribute(
      "src",
      "/api/images/portrait-v2.png",
    );
    resetFlow.unmount();
  });

  it("CharacterAvatar_LeadingAndOnlyWhitespaceNamesTrimBeforeInitial_BugProbe", () => {
    const leadingWs = render(
      <CharacterAvatar persona={{ id: "p1", name: "   Aria" }} />,
    );
    fireEvent.error(leadingWs.getByRole("img"));
    expect(
      leadingWs.container.querySelector(".avatar-placeholder")?.textContent,
    ).toBe("A");
    leadingWs.unmount();

    const onlyWs = render(
      <CharacterAvatar persona={{ id: "p2", name: "   " }} />,
    );
    fireEvent.error(onlyWs.getByRole("img"));
    expect(
      onlyWs.container.querySelector(".avatar-placeholder")?.textContent,
    ).toBe("?");
  });

  it("ColorSwatchPicker_PresetClickNativeInputAndCaseInsensitiveSync", () => {
    const onChange = vi.fn();
    const presets = ["#ff00aa", "#00cc88", "#3b82f6"] as const;

    const picker = render(
      <ColorSwatchPicker
        value="#FF00AA"
        onChange={onChange}
        presets={presets}
        inputTitle="Accent hex"
      />,
    );

    const activePreset = picker.getByRole("button", {
      name: "Select color #ff00aa",
    });
    const secondPreset = picker.getByRole("button", {
      name: "Select color #00cc88",
    });
    const thirdPreset = picker.getByRole("button", {
      name: "Select color #3b82f6",
    });

    // Uppercase value matches lowercase preset
    expect(activePreset).toHaveAttribute("data-active", "true");
    expect(activePreset).toHaveClass("ring-2", "ring-primary");
    expect(secondPreset).not.toHaveAttribute("data-active");
    expect(secondPreset).not.toHaveClass("ring-2");
    expect(thirdPreset).not.toHaveAttribute("data-active");

    // Clicking preset calls onChange(swatch)
    fireEvent.click(secondPreset);
    expect(onChange).toHaveBeenCalledWith("#00cc88");

    // Native <input type="color"> change calls onChange
    const nativeInput = picker.getByTitle("Accent hex") as HTMLInputElement;
    expect(nativeInput.type).toBe("color");
    fireEvent.change(nativeInput, { target: { value: "#123456" } });
    expect(onChange).toHaveBeenCalledWith("#123456");

    // Syncs active state when value updates
    picker.rerender(
      <ColorSwatchPicker
        value="#00cc88"
        onChange={onChange}
        presets={presets}
        inputTitle="Accent hex"
      />,
    );
    expect(secondPreset).toHaveAttribute("data-active", "true");
    expect(secondPreset).toHaveClass("ring-2", "ring-primary");
    expect(activePreset).not.toHaveAttribute("data-active");
    picker.unmount();

    // ColorSwatchPair (with and without lightColor), SwatchBadge, ThemePreviewSurface
    const pairDefault = render(<ColorSwatchPair darkColor="#1e293b" />);
    const pairDefaultRoot = requireElement(
      pairDefault.container.firstElementChild as HTMLElement | null,
      "ColorSwatchPair default",
    );
    expect(pairDefaultRoot).toHaveAttribute(
      "title",
      "Dark: #1e293b | Light: #1e293b",
    );
    const defaultDots = pairDefaultRoot.querySelectorAll<HTMLElement>("span");
    expect(defaultDots).toHaveLength(2);
    expect(
      defaultDots[0].style.getPropertyValue("--swatch-color").trim(),
    ).toBe("#1e293b");
    expect(
      defaultDots[1].style.getPropertyValue("--swatch-color").trim(),
    ).toBe("#1e293b");
    pairDefault.unmount();

    const pairCustom = render(
      <ColorSwatchPair
        darkColor="#111111"
        lightColor="#eeeeee"
        title="Custom pair"
      />,
    );
    const pairCustomRoot = requireElement(
      pairCustom.container.firstElementChild as HTMLElement | null,
      "ColorSwatchPair custom",
    );
    expect(pairCustomRoot).toHaveAttribute("title", "Custom pair");
    const customDots = pairCustomRoot.querySelectorAll<HTMLElement>("span");
    expect(
      customDots[0].style.getPropertyValue("--swatch-color").trim(),
    ).toBe("#111111");
    expect(
      customDots[1].style.getPropertyValue("--swatch-color").trim(),
    ).toBe("#eeeeee");
    pairCustom.unmount();

    const badge = render(<SwatchBadge color="#e11d48">Crimson</SwatchBadge>);
    const badgeEl = badge.getByText("Crimson");
    expect(badgeEl.style.getPropertyValue("--swatch-color").trim()).toBe(
      "#e11d48",
    );
    badge.unmount();

    const darkPreview = render(
      <ThemePreviewSurface theme="dark" label="Dark Mode">
        <span>Dark sample</span>
      </ThemePreviewSurface>,
    );
    const darkSurface = requireElement(
      darkPreview.container.firstElementChild as HTMLElement | null,
      "ThemePreviewSurface dark",
    );
    expect(darkSurface).toHaveAttribute("data-theme", "dark");
    expect(darkSurface).not.toHaveAttribute("data-theme-preview");
    expect(darkPreview.getByText("Dark Mode")).toBeInTheDocument();
    expect(darkPreview.getByText("Dark sample")).toBeInTheDocument();
    darkPreview.unmount();

    const lightPreview = render(
      <ThemePreviewSurface theme="light" label="Light Mode">
        <span>Light sample</span>
      </ThemePreviewSurface>,
    );
    const lightSurface = requireElement(
      lightPreview.container.firstElementChild as HTMLElement | null,
      "ThemePreviewSurface light",
    );
    expect(lightSurface).toHaveAttribute("data-theme", "light");
    expect(lightSurface).toHaveAttribute("data-theme-preview", "light");
    expect(lightPreview.getByText("Light Mode")).toBeInTheDocument();
    expect(lightPreview.getByText("Light sample")).toBeInTheDocument();
  });

  it("TagRow_LargeArrayMultiRowPackingResizeChurnWrapAllAndNarrowMountProbe", () => {
    const tags = Array.from({ length: 64 }, (_, i) => `tag-${i + 1}`);
    let containerWidth = 280;

    vi.stubGlobal("ResizeObserver", MockResizeObserver);

    const clientWidthOwner: Element = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "clientWidth",
    )
      ? HTMLElement.prototype
      : Element.prototype;

    vi.spyOn(clientWidthOwner, "clientWidth", "get").mockImplementation(
      function (this: Element) {
        if (this.classList?.contains("base-tag-row")) {
          return containerWidth;
        }
        return 0;
      },
    );
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(
      function (this: HTMLElement) {
        if (this.hasAttribute?.("data-tag-measure")) {
          return 50;
        }
        return 0;
      },
    );

    const view = render(
      <TooltipProvider>
        <TagRow tags={tags} maxRows={1} />
      </TooltipProvider>,
    );
    const row = requireElement(
      view.container.querySelector<HTMLElement>(".base-tag-row"),
      "TagRow container",
    );

    // Initial width 280: 4 chips (4*50 + 4*4 + 36 = 252 <= 280; 5th would need 306 > 280)
    expect(getTagRowCounts(row)).toEqual({ visible: 4, hidden: 60 });

    // Resize churn across widths preserving visible + hidden === 64
    const resizeCases: Array<{
      width: number;
      expectedVisible: number;
      expectedHidden: number;
    }> = [
      { width: 420, expectedVisible: 7, expectedHidden: 57 },
      { width: 120, expectedVisible: 1, expectedHidden: 63 },
      { width: 340, expectedVisible: 5, expectedHidden: 59 },
      { width: 200, expectedVisible: 3, expectedHidden: 61 },
    ];
    for (const step of resizeCases) {
      containerWidth = step.width;
      act(() => {
        MockResizeObserver.triggerAll();
      });
      const counts = getTagRowCounts(row);
      expect(counts.visible + counts.hidden).toBe(64);
      expect(counts).toEqual({
        visible: step.expectedVisible,
        hidden: step.expectedHidden,
      });
    }

    // Multi-row packing: width 270 -> maxRows 1 -> 2 -> 3 (5 items per row; 4 -> 9 -> 14)
    containerWidth = 270;
    act(() => {
      MockResizeObserver.triggerAll();
    });
    expect(row).not.toHaveAttribute("data-wrap");
    expect(getTagRowCounts(row)).toEqual({ visible: 4, hidden: 60 });

    view.rerender(
      <TooltipProvider>
        <TagRow tags={tags} maxRows={2} />
      </TooltipProvider>,
    );
    expect(row).toHaveAttribute("data-wrap", "true");
    const twoRows = getTagRowCounts(row);
    expect(twoRows.visible + twoRows.hidden).toBe(64);
    expect(twoRows).toEqual({ visible: 9, hidden: 55 });

    view.rerender(
      <TooltipProvider>
        <TagRow tags={tags} maxRows={3} />
      </TooltipProvider>,
    );
    expect(row).toHaveAttribute("data-wrap", "true");
    const threeRows = getTagRowCounts(row);
    expect(threeRows.visible + threeRows.hidden).toBe(64);
    expect(threeRows).toEqual({ visible: 14, hidden: 50 });

    // wrapAll toggle shows all 64 tags and unmounts .base-tag-row__measure
    view.rerender(
      <TooltipProvider>
        <TagRow tags={tags} maxRows={3} wrapAll />
      </TooltipProvider>,
    );
    expect(row).toHaveAttribute("data-wrap", "true");
    expect(getTagRowCounts(row)).toEqual({ visible: 64, hidden: 0 });
    expect(view.container.querySelector(".base-tag-row__measure")).toBeNull();

    view.rerender(
      <TooltipProvider>
        <TagRow tags={tags} maxRows={3} wrapAll={false} />
      </TooltipProvider>,
    );
    expect(
      view.container.querySelector(".base-tag-row__measure"),
    ).not.toBeNull();
    const afterUnwrap = getTagRowCounts(row);
    expect(afterUnwrap.visible + afterUnwrap.hidden).toBe(64);
    expect(afterUnwrap).toEqual({ visible: 14, hidden: 50 });

    // Unmount calls ResizeObserver.disconnect()
    const activeObserver =
      MockResizeObserver.instances[MockResizeObserver.instances.length - 1];
    view.unmount();
    expect(activeObserver.disconnectSpy).toHaveBeenCalledTimes(1);
    expect(
      MockResizeObserver.instances.every((instance) => instance.disconnected),
    ).toBe(true);

    // Candidate bug probe: narrow-container initial mount must reflect measured fit count (1 + 63),
    // not be clamped upward to resolvedInitialMax (4 + 60) by TagRow.tsx:106-113 useEffect.
    containerWidth = 120;
    const narrowMount = render(
      <TooltipProvider>
        <TagRow tags={tags} maxRows={1} />
      </TooltipProvider>,
    );
    const narrowRow = requireElement(
      narrowMount.container.querySelector<HTMLElement>(".base-tag-row"),
      "narrow TagRow container",
    );
    expect(getTagRowCounts(narrowRow)).toEqual({ visible: 1, hidden: 63 });
  });

  it("TagRow_NarrowContainerTagsUpdateDoesNotClampVisibleCountUpward_BugProbe", () => {
    const initialTags = Array.from({ length: 10 }, (_, i) => `tag-${i + 1}`);
    const updatedTags = Array.from({ length: 11 }, (_, i) => `tag-${i + 1}`);
    const containerWidth = 120;

    vi.stubGlobal("ResizeObserver", MockResizeObserver);

    const clientWidthOwner: Element = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "clientWidth",
    )
      ? HTMLElement.prototype
      : Element.prototype;

    vi.spyOn(clientWidthOwner, "clientWidth", "get").mockImplementation(
      function (this: Element) {
        if (this.classList?.contains("base-tag-row")) {
          return containerWidth;
        }
        return 0;
      },
    );
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(
      function (this: HTMLElement) {
        if (this.hasAttribute?.("data-tag-measure")) {
          return 50;
        }
        return 0;
      },
    );

    const view = render(
      <TooltipProvider>
        <TagRow tags={initialTags} maxRows={1} />
      </TooltipProvider>,
    );
    const row = requireElement(
      view.container.querySelector<HTMLElement>(".base-tag-row"),
      "narrow TagRow container",
    );
    expect(getTagRowCounts(row)).toEqual({ visible: 1, hidden: 9 });

    // Rerender with an updated tags array while already mounted on client:
    // useLayoutEffect measures 1 fitting chip, then TagRow.tsx:106-113 useEffect must NOT clamp visibleCount upward to 4.
    view.rerender(
      <TooltipProvider>
        <TagRow tags={updatedTags} maxRows={1} />
      </TooltipProvider>,
    );
    expect(getTagRowCounts(row)).toEqual({ visible: 1, hidden: 10 });
  });

  it("CoverArt_RendersSoloScenarioCoverEmptyFallbackAndAdversarialAltStrings", () => {
    // 1. Empty / null cover -> placeholder
    const empty = render(<CoverArt cover={null} />);
    expect(empty.getByRole("img", { name: "No cover art yet" })).toHaveClass(
      "cover-art-empty",
    );
    empty.unmount();

    // 2. Malformed scenario cover with missing scenario object -> placeholder (no crash)
    const malformed = render(
      <CoverArt cover={{ source: "scenario" }} />,
    );
    expect(
      malformed.getByRole("img", { name: "No cover art yet" }),
    ).toHaveClass("cover-art-empty");
    malformed.unmount();

    // 3. Populated solo scenario cover -> solo .cover-art-main with scenario cover URL, never cast collage
    const populated = render(
      <CoverArt
        cover={{
          source: "scenario",
          scenario: {
            id: "scen_glass_spire",
            name: "Glass Spire",
            avatarUpdatedAt: 1712345678,
          },
        }}
      />,
    );
    const img = populated.getByRole("img", { name: "Glass Spire" });
    expect(img).toHaveClass("cover-art-main");
    expect(img).toHaveAttribute(
      "src",
      "/api/scenarios/scen_glass_spire/cover?t=1712345678",
    );
    expect(populated.container.querySelector(".cover-art-collage")).toBeNull();
    populated.unmount();

    // 4. Adversarial scenario name string renders safely with exact alt text
    const adversarialName = "%s %n 100% <script>alert(1)</script>";
    const adversarial = render(
      <CoverArt
        cover={{
          source: "scenario",
          scenario: {
            id: "scen_adv",
            name: adversarialName,
          },
        }}
      />,
    );
    const advImg = adversarial.getByRole("img", { name: adversarialName });
    expect(advImg).toHaveAttribute("src", "/api/scenarios/scen_adv/cover");
    expect(adversarial.container.querySelector("script")).toBeNull();
    adversarial.unmount();
  });
});
