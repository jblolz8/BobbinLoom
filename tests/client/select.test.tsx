import { createRef } from "react";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SimpleSelect,
} from "../../src/client/components/base/Select/Select";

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
