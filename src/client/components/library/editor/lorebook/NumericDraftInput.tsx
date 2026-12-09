import { useEffect, useState } from "react";
import { parseNonNegativeInt } from "../../../../engine/lorebookEntries";
import { TextInput } from "../../../base";

export interface NumericDraftInputProps {
  label: string;
  value: number;
  fallback: number;
  min?: number;
  max?: number;
  size?: "sm" | "md";
  helperText?: string;
  onCommit: (next: number) => void;
}

/**
 * Controlled numeric input that preserves an empty draft while focused so
 * backspacing doesn't immediately snap back to defaults, updates live on valid
 * numeric input, commits fallback on blur, and re-syncs on external prop updates.
 */
export function NumericDraftInput({
  label,
  value,
  fallback,
  min = 0,
  max,
  size = "sm",
  helperText,
  onCommit,
}: NumericDraftInputProps) {
  const [draft, setDraft] = useState(() => String(value));
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) {
      setDraft(String(value));
    }
  }, [value, focused]);

  return (
    <TextInput
      label={label}
      type="number"
      min={min}
      max={max}
      value={draft}
      onFocus={() => setFocused(true)}
      onChange={(e) => {
        const raw = e.target.value;
        setDraft(raw);
        if (raw.trim() !== "") {
          const parsed = parseNonNegativeInt(raw, fallback, max);
          if (parsed !== value) onCommit(parsed);
        }
      }}
      onBlur={() => {
        setFocused(false);
        const committed = parseNonNegativeInt(draft, fallback, max);
        setDraft(String(committed));
        if (committed !== value) onCommit(committed);
      }}
      size={size}
      helperText={helperText}
    />
  );
}
