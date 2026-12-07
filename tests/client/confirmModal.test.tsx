import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ConfirmModal } from "../../src/client/components/common/ConfirmModal/ConfirmModal";

function ConfirmModalHarness({
  onConfirm,
  onSecondary,
  isLoading = false,
}: {
  onConfirm: () => void;
  onSecondary?: () => void;
  isLoading?: boolean;
}) {
  const [open, setOpen] = useState(false);

  return (
    <div>
      <button type="button" onClick={() => setOpen(true)}>
        Open Confirm
      </button>
      {open && (
        <ConfirmModal
          title="Delete Chapter?"
          message="This removes the archived chapter."
          confirmLabel="Delete"
          cancelLabel="Keep"
          danger
          isLoading={isLoading}
          onConfirm={onConfirm}
          onCancel={() => setOpen(false)}
          secondaryActions={
            onSecondary ? (
              <button type="button" onClick={onSecondary}>
                Archive Instead
              </button>
            ) : undefined
          }
        />
      )}
    </div>
  );
}

describe("ConfirmModal (DOM / Portal / Focus contract)", () => {
  it("mounts via portal into document.body and focuses Cancel first, then restores trigger focus on close", () => {
    const onConfirm = vi.fn();
    render(<ConfirmModalHarness onConfirm={onConfirm} />);

    const trigger = screen.getByRole("button", { name: "Open Confirm" });
    trigger.focus();
    fireEvent.click(trigger);

    const dialog = screen.getByRole("dialog");
    expect(document.body.contains(dialog)).toBe(true);

    const cancelButton = screen.getByRole("button", { name: "Keep" });
    expect(document.activeElement).toBe(cancelButton);

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("blocks Escape dismissal while isLoading is true", () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();

    render(
      <ConfirmModal
        title="Working..."
        message="Please wait"
        confirmLabel="Delete"
        cancelLabel="Cancel"
        isLoading
        onConfirm={onConfirm}
        onCancel={onCancel}
      />,
    );

    fireEvent.keyDown(document, { key: "Escape" });
    expect(onCancel).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Delete" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
  });

  it("fires confirm and secondary actions independently", () => {
    const onConfirm = vi.fn();
    const onSecondary = vi.fn();
    render(
      <ConfirmModalHarness onConfirm={onConfirm} onSecondary={onSecondary} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Open Confirm" }));

    fireEvent.click(screen.getByRole("button", { name: "Archive Instead" }));
    expect(onSecondary).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });
});
