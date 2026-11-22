import { memo, useCallback, useEffect, useRef, useState } from "react";
import type { BrainstormRestoredDraft } from "../../../../hooks/useCharacterBrainstorm";
import { PromptComposer } from "../../../common";

export type { BrainstormRestoredDraft };

export interface BrainstormComposerProps {
  loading: boolean;
  onSendMessage: (text: string) => Promise<void> | void;
  onCancel: () => void;
  /** When a send turn is cancelled or fails, restores the prompt if the user has not typed something else. */
  restoredDraft?: BrainstormRestoredDraft | null;
}

export const BrainstormComposer = memo(function BrainstormComposer({
  loading,
  onSendMessage,
  onCancel,
  restoredDraft,
}: BrainstormComposerProps) {
  const [inputText, setInputText] = useState("");
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const lastRestoredTokenRef = useRef<number>(0);

  useEffect(() => {
    if (
      !restoredDraft ||
      restoredDraft.token === lastRestoredTokenRef.current
    ) {
      return;
    }
    lastRestoredTokenRef.current = restoredDraft.token;
    setInputText((prev) => (prev.trim() ? prev : restoredDraft.text));
    inputRef.current?.focus();
  }, [restoredDraft]);

  const handleSend = useCallback(() => {
    const text = inputText.trim();
    if (!text || loading) return;
    setInputText("");
    void onSendMessage(text);
    inputRef.current?.focus();
  }, [inputText, loading, onSendMessage]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        handleSend();
      }
    },
    [handleSend],
  );

  return (
    <div
      style={{
        padding: "10px 12px",
        background: "var(--bg-surface-elevated)",
        borderTop: "1px solid var(--border-subtle)",
        flexShrink: 0,
      }}
    >
      <PromptComposer
        ref={inputRef}
        value={inputText}
        onChange={setInputText}
        onSend={handleSend}
        onKeyDown={handleKeyDown}
        loading={loading}
        inputDisabled={false}
        canContinue={false}
        onCancel={onCancel}
        rows={2}
        sendVariant="ai"
        placeholder="Ask for ideas, section edits (e.g. 'Update [Likes] to include tea brewing'), or dialogue…"
        sendTitle="Send message (Enter)"
      />
    </div>
  );
});
