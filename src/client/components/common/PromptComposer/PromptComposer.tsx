import {
  forwardRef,
  memo,
  useState,
  type FocusEventHandler,
  type KeyboardEvent,
} from "react";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Icon,
  Stack,
  TextArea,
  type ButtonProps,
} from "../../base";
import "./PromptComposer.css";

export interface PromptComposerProps {
  value: string;
  onChange: (value: string) => void;
  onSend: () => void;
  onKeyDown?: (e: KeyboardEvent<HTMLTextAreaElement>) => void;
  onFocus?: FocusEventHandler<HTMLTextAreaElement>;
  loading: boolean;
  /** Override whether the textarea itself is disabled while `loading` (defaults to `loading`). */
  inputDisabled?: boolean;
  /** True when another playthrough mutation (edit/insert/swipe) is busy. */
  busy?: boolean;
  canContinue: boolean;
  onCancel: () => void;
  choicesEnabled?: boolean;
  choices?: string[];
  onChoiceClick?: (choice: string) => void;
  showComposer?: boolean;
  placeholder?: string;
  rows?: number;
  sendVariant?: ButtonProps["variant"];
  sendTitle?: string;
  cancelLabel?: string;
  // ── Optional Phase 9B Authoring Primitives ──
  impersonating?: boolean;
  onImpersonate?: () => void;
  onCancelImpersonate?: () => void;
  onInsertManualMessage?: (role: "user" | "assistant") => void;
  /** Disable only the manual Insert menu (e.g. while an image operation is busy). */
  insertDisabled?: boolean;
  oocDirective?: string;
  onOocDirectiveChange?: (value: string) => void;
}

export const PromptComposer = memo(
  forwardRef<HTMLTextAreaElement, PromptComposerProps>(function PromptComposer(
    {
      value,
      onChange,
      onSend,
      onKeyDown,
      onFocus,
      loading,
      inputDisabled,
      busy = false,
      canContinue,
      onCancel,
      choicesEnabled = false,
      choices = [],
      onChoiceClick,
      showComposer = true,
      placeholder = 'Plain text is action. "Quoted text" is dialogue.',
      rows = 1,
      sendVariant = "primary",
      sendTitle,
      cancelLabel = "Cancel",
      impersonating = false,
      onImpersonate,
      onCancelImpersonate,
      onInsertManualMessage,
      insertDisabled = false,
      oocDirective = "",
      onOocDirectiveChange,
    },
    ref,
  ) {
    const [oocOpen, setOocOpen] = useState(false);

    const isContinue = !value.trim() && canContinue;
    const isTextareaDisabled = inputDisabled ?? (loading || impersonating);
    const hasOoc = oocDirective.trim().length > 0;
    const hasAuthoringTools = Boolean(
      onImpersonate || onInsertManualMessage || onOocDirectiveChange,
    );
    const isAuthoringBusy = loading || busy || impersonating;

    return (
      <div className="prompt-composer">
        {choicesEnabled && choices.length > 0 && !loading ? (
          <div className="prompt-composer__choices choices">
            {choices.map((c) => (
              <Button
                key={c}
                size="sm"
                variant="secondary"
                className="prompt-composer__choice-btn choice-btn"
                onClick={() => onChoiceClick?.(c)}
              >
                {c}
              </Button>
            ))}
          </div>
        ) : null}

        {showComposer ? (
          <div
            className={`prompt-composer__card prompt-card-container${
              hasAuthoringTools ? " prompt-composer__card--authoring" : ""
            }`}
          >
            {onOocDirectiveChange && oocOpen ? (
              <div className="prompt-composer__ooc-bar">
                <span className="prompt-composer__ooc-tag">
                  <Icon name="Compass" size={12} />
                  <span>OOC</span>
                </span>
                <input
                  type="text"
                  className="prompt-composer__ooc-input"
                  value={oocDirective}
                  onChange={(e) => onOocDirectiveChange(e.target.value)}
                  placeholder="Director / OOC note (this turn only — not saved to transcript)"
                  aria-label="Director / OOC Note (this turn only)"
                  maxLength={4000}
                  disabled={isTextareaDisabled}
                />
                {oocDirective.length > 0 ? (
                  <Button
                    size="xs"
                    variant="ghost"
                    iconOnly
                    aria-label="Clear OOC note"
                    title="Clear OOC note"
                    disabled={isTextareaDisabled}
                    onClick={() => onOocDirectiveChange("")}
                  >
                    <Icon name="X" size={12} />
                  </Button>
                ) : null}
              </div>
            ) : null}

            <TextArea
              ref={ref}
              borderless
              value={value}
              onChange={(e) => onChange(e.target.value)}
              onKeyDown={onKeyDown}
              onFocus={onFocus}
              placeholder={placeholder}
              rows={rows}
              autoGrow
              autoGrowMax={110}
              disabled={isTextareaDisabled}
              className="prompt-composer__textarea prompt-card-textarea"
            />
            <div className="prompt-composer__footer prompt-card-footer">
              <div className="prompt-composer__hints prompt-card-hints">
                <span className="prompt-composer__hint-item">
                  <kbd className="prompt-composer__kbd">Enter ↵</kbd> send
                </span>
                <span className="prompt-composer__hint-dot">·</span>
                <span className="prompt-composer__hint-item">
                  <kbd className="prompt-composer__kbd">Shift + Enter</kbd> new
                  line
                </span>
              </div>
              <Stack
                direction="row"
                align="center"
                gap="xs"
                className="prompt-composer__actions prompt-card-actions"
              >
                {onOocDirectiveChange ? (
                  <Button
                    size="xs"
                    variant={hasOoc ? "secondary" : "ghost"}
                    className={`prompt-composer__tool-btn${
                      hasOoc ? " prompt-composer__tool-btn--active" : ""
                    }`}
                    aria-label="Toggle OOC director note"
                    aria-pressed={oocOpen}
                    data-active={hasOoc ? "true" : undefined}
                    title={
                      hasOoc
                        ? "One-shot OOC director note active for next turn"
                        : "Add a one-shot Director / OOC note for this turn only"
                    }
                    onClick={() => setOocOpen((open) => !open)}
                    leftIcon={<Icon name="Compass" size={13} />}
                  >
                    <span>OOC</span>
                    {hasOoc ? (
                      <span
                        className="prompt-composer__ooc-dot"
                        aria-hidden="true"
                      />
                    ) : null}
                  </Button>
                ) : null}

                {onImpersonate ? (
                  impersonating ? (
                    <Button
                      size="xs"
                      variant="danger"
                      className="prompt-composer__tool-btn"
                      aria-label="Cancel impersonate"
                      title="Cancel impersonate draft"
                      onClick={onCancelImpersonate}
                      leftIcon={<Icon name="Square" size={11} />}
                    >
                      Drafting…
                    </Button>
                  ) : (
                    <Button
                      size="xs"
                      variant="ghost"
                      className="prompt-composer__tool-btn"
                      disabled={loading || busy}
                      title="Draft an in-character reply for your character (uses current text as guidance if non-empty)"
                      onClick={onImpersonate}
                      leftIcon={<Icon name="Wand2" size={13} />}
                    >
                      Impersonate
                    </Button>
                  )
                ) : null}

                {onInsertManualMessage ? (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        size="xs"
                        variant="ghost"
                        className="prompt-composer__tool-btn"
                        aria-label="Insert message"
                        title="Insert composer text directly into the transcript without calling the AI"
                        disabled={!value.trim() || isAuthoringBusy || insertDisabled}
                        leftIcon={<Icon name="Plus" size={13} />}
                        rightIcon={<Icon name="ChevronDown" size={11} />}
                      >
                        Insert
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" side="top">
                      <DropdownMenuItem
                        icon="User"
                        onClick={() => onInsertManualMessage("user")}
                      >
                        Insert as User
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        icon="Bot"
                        onClick={() => onInsertManualMessage("assistant")}
                      >
                        Insert as Assistant
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                ) : null}

                {loading ? (
                  <Button
                    size="sm"
                    variant="danger"
                    className="cancel-btn"
                    onClick={onCancel}
                    leftIcon={<Icon name="Square" size={12} />}
                  >
                    {cancelLabel}
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    variant={sendVariant}
                    className="send-btn"
                    onClick={onSend}
                    disabled={impersonating || busy || (!value.trim() && !canContinue)}
                    leftIcon={
                      <Icon
                        name={isContinue ? "FastForward" : "Send"}
                        size={13}
                      />
                    }
                    title={
                      sendTitle ??
                      (isContinue
                        ? "Ask the AI to respond to your last message"
                        : undefined)
                    }
                  >
                    {isContinue ? "Continue" : "Send"}
                  </Button>
                )}
              </Stack>
            </div>
          </div>
        ) : null}
      </div>
    );
  }),
);

export default PromptComposer;
