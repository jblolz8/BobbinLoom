import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TextArea } from "../../src/client/components/base/TextArea/TextArea";

class MockResizeObserver {
  static instances: MockResizeObserver[] = [];

  readonly callback: ResizeObserverCallback;
  readonly observed: Element[] = [];
  disconnected = false;

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    MockResizeObserver.instances.push(this);
  }

  observe(target: Element): void {
    this.observed.push(target);
  }

  unobserve(): void {}

  disconnect(): void {
    this.disconnected = true;
  }

  static reset(): void {
    MockResizeObserver.instances = [];
  }

  static trigger(target: Element, height: number, width = 600): void {
    for (const instance of MockResizeObserver.instances) {
      if (!instance.disconnected && instance.observed.includes(target)) {
        const entry = {
          target,
          contentRect: {
            width,
            height,
            top: 0,
            left: 0,
            right: width,
            bottom: height,
            x: 0,
            y: 0,
            toJSON: () => ({}),
          },
          borderBoxSize: [{ blockSize: height, inlineSize: width }],
          contentBoxSize: [{ blockSize: height, inlineSize: width }],
          devicePixelContentBoxSize: [{ blockSize: height, inlineSize: width }],
        } as unknown as ResizeObserverEntry;
        instance.callback([entry], instance as unknown as ResizeObserver);
      }
    }
  }
}

function mockHeightProps(
  el: HTMLTextAreaElement,
  dims: { scrollHeight: number; clientHeight?: number; offsetHeight?: number },
) {
  Object.defineProperty(el, "scrollHeight", {
    configurable: true,
    get: () => dims.scrollHeight,
  });
  if (dims.clientHeight !== undefined) {
    Object.defineProperty(el, "clientHeight", {
      configurable: true,
      get: () => dims.clientHeight,
    });
  }
  if (dims.offsetHeight !== undefined) {
    Object.defineProperty(el, "offsetHeight", {
      configurable: true,
      get: () => dims.offsetHeight,
    });
  }
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  MockResizeObserver.reset();
});

describe("TextArea opt-in shrinkToContent & manual resize override", () => {
  it("preserves baseline floor behavior when autoGrow is used WITHOUT shrinkToContent", () => {
    const { rerender } = render(
      <TextArea
        label="Legacy AutoGrow"
        rows={10}
        autoGrow
        value="Initial"
        onChange={() => {}}
      />,
    );
    const el = screen.getByLabelText("Legacy AutoGrow") as HTMLTextAreaElement;

    // Simulate baseline clientHeight of 240px and short content scrollHeight of 60px
    mockHeightProps(el, { scrollHeight: 60, clientHeight: 240 });
    rerender(
      <TextArea
        label="Legacy AutoGrow"
        rows={10}
        autoGrow
        value="Short"
        onChange={() => {}}
      />,
    );
    expect(el.style.height).toBe("240px");
    expect(el.style.overflowY).toBe("hidden");
  });

  it("shrinks smoothly down to minHeight floor when shrinkToContent is enabled and grows unboundedly with no scrollbar", () => {
    vi.stubGlobal("ResizeObserver", MockResizeObserver);

    const dims = { scrollHeight: 32, clientHeight: 240, offsetHeight: 240 };
    const { rerender } = render(
      <TextArea
        label="Sheet Content"
        rows={4}
        autoGrow
        shrinkToContent
        minHeight="6rem"
        value=""
        onChange={() => {}}
      />,
    );
    const el = screen.getByLabelText("Sheet Content") as HTMLTextAreaElement;
    mockHeightProps(el, dims);

    // Trigger recalculation on value change -> should shrink to 6rem (96px), NOT stay at 240px
    rerender(
      <TextArea
        label="Sheet Content"
        rows={4}
        autoGrow
        shrinkToContent
        minHeight="6rem"
        value="a"
        onChange={() => {}}
      />,
    );
    expect(el.style.minHeight).toBe("6rem");
    expect(el.style.height).toBe("96px");
    expect(el.style.overflowY).toBe("hidden");

    // Expand content to 420px -> grows unboundedly with hidden overflow
    dims.scrollHeight = 420;
    rerender(
      <TextArea
        label="Sheet Content"
        rows={4}
        autoGrow
        shrinkToContent
        minHeight="6rem"
        value={"Line\n".repeat(25)}
        onChange={() => {}}
      />,
    );
    expect(el.style.height).toBe("420px");
    expect(el.style.overflowY).toBe("hidden");

    // Clear content -> shrinks cleanly back down to 96px floor
    dims.scrollHeight = 28;
    rerender(
      <TextArea
        label="Sheet Content"
        rows={4}
        autoGrow
        shrinkToContent
        minHeight="6rem"
        value=""
        onChange={() => {}}
      />,
    );
    expect(el.style.height).toBe("96px");
    expect(el.style.overflowY).toBe("hidden");
  });

  it("respects manual drag shorter than scrollHeight (flipping overflowY to auto) and resumes unbounded auto-grow when dragged back or content shrinks", () => {
    vi.stubGlobal("ResizeObserver", MockResizeObserver);

    const dims = { scrollHeight: 420, clientHeight: 420, offsetHeight: 420 };
    const { rerender } = render(
      <TextArea
        label="Resizable Sheet"
        rows={4}
        autoGrow
        shrinkToContent
        minHeight={96}
        value="Long content"
        onChange={() => {}}
      />,
    );
    const el = screen.getByLabelText("Resizable Sheet") as HTMLTextAreaElement;
    mockHeightProps(el, dims);

    rerender(
      <TextArea
        label="Resizable Sheet"
        rows={4}
        autoGrow
        shrinkToContent
        minHeight={96}
        value="Long content updated"
        onChange={() => {}}
      />,
    );
    expect(el.style.height).toBe("420px");
    expect(el.style.overflowY).toBe("hidden");

    // User manually drags resize handle shorter than scrollHeight (160px < 420px)
    act(() => {
      el.style.height = "160px";
      dims.offsetHeight = 160;
      dims.clientHeight = 160;
      MockResizeObserver.trigger(el, 160);
      fireEvent.pointerUp(el);
    });
    expect(el.style.height).toBe("160px");
    expect(el.style.overflowY).toBe("auto");

    // Typing more while manually resized preserves manual height and keeps overflowY: "auto"
    dims.scrollHeight = 480;
    rerender(
      <TextArea
        label="Resizable Sheet"
        rows={4}
        autoGrow
        shrinkToContent
        minHeight={96}
        value="Long content updated even more"
        onChange={() => {}}
      />,
    );
    expect(el.style.height).toBe("160px");
    expect(el.style.overflowY).toBe("auto");

    // User drags back up to >= scrollHeight (500px >= 480px) -> resumes auto-grow with overflowY: "hidden"
    act(() => {
      el.style.height = "500px";
      dims.offsetHeight = 500;
      dims.clientHeight = 500;
      MockResizeObserver.trigger(el, 500);
      fireEvent.pointerUp(el);
    });
    expect(el.style.height).toBe("480px");
    expect(el.style.overflowY).toBe("hidden");

    // Drag short again (180px < 480px), then shrink content below manual height (120px <= 180px) -> resumes auto-grow
    act(() => {
      el.style.height = "180px";
      dims.offsetHeight = 180;
      dims.clientHeight = 180;
      MockResizeObserver.trigger(el, 180);
    });
    expect(el.style.overflowY).toBe("auto");

    dims.scrollHeight = 120;
    rerender(
      <TextArea
        label="Resizable Sheet"
        rows={4}
        autoGrow
        shrinkToContent
        minHeight={96}
        value="Much shorter"
        onChange={() => {}}
      />,
    );
    expect(el.style.height).toBe("120px");
    expect(el.style.overflowY).toBe("hidden");
  });
});
