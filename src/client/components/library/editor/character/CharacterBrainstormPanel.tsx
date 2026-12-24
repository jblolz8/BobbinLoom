import { memo, useEffect, useMemo, useRef } from "react";
import type {
  BrainstormChatMessage,
  BrainstormFieldKey,
  BrainstormProposal,
} from "../../../../../engine/brainstorm";
import type { TagTaxonomyConfig } from "../../../../../engine/tagTaxonomy";
import type {
  BrainstormDraftController,
  BrainstormDraftSyncQueue,
  BrainstormRestoredDraft,
  BrainstormServerDraftSnapshot,
} from "../../../../engine/brainstormDrafts";
import { formatDuration } from "../../../../engine/displayFormat";
import { useElapsed } from "../../../../hooks/useElapsed";
import {
  Button,
  Card,
  Header,
  Icon,
  Spinner,
  Stack,
  StatusMessage,
  Text,
} from "../../../base";
import type { ProposedSectionChange } from "../../../../api";
import { BrainstormComposer } from "./BrainstormComposer";
import { BrainstormMessageRow } from "./BrainstormMessageRow";

export type { BrainstormChatMessage };
export type BrainstormApplyableField = BrainstormFieldKey;

export type CharacterBrainstormPanelProps = {
  characterName: string;
  entityType?: "character" | "scenario";
  editingId?: string | null;
  entityLabel?: string;
  taxonomy?: "character" | "playthrough";
  /** Whether the card has an original CCv2 copy at all — the setting is only meaningful with one. */
  hasOriginalCcv2: boolean;
  includeOriginalCcv2: boolean;
  taxonomyConfig?: TagTaxonomyConfig | null;
  onOpenSettings: () => void;
  messages: BrainstormChatMessage[];
  onSendMessage: (text: string) => Promise<void>;
  onEditMessage: (messageId: string, text: string) => void;
  onRevertAndRetry: (messageId: string) => void;
  onRegenerate: (messageId: string) => void;
  onApplySection: (section: ProposedSectionChange, messageId: string) => void;
  onApplyField: (
    field: BrainstormFieldKey,
    proposed: BrainstormProposal,
    messageId: string,
  ) => void;
  onApplyAll: (
    proposed: BrainstormProposal | undefined,
    messageId: string,
  ) => void;
  onClearChat: () => void;
  onClose: () => void;
  loading: boolean;
  loadingStartedAt?: number | null;
  restoredDraft?: BrainstormRestoredDraft | null;
  draftController?: BrainstormDraftController;
  serverDraft?: BrainstormServerDraftSnapshot | null;
  draftSyncQueue?: BrainstormDraftSyncQueue;
  tryConsumeServerDraftToken?: (loadToken: number) => boolean;
  tryConsumeRestoredDraftToken?: (token: number) => boolean;
  error: string | null;
  onCancel: () => void;
};

/** Isolated timer bubble so 200ms elapsed ticks never re-render the chat message list. */
const BrainstormLoadingBubble = memo(function BrainstormLoadingBubble({
  startedAt,
  onCancel,
}: {
  startedAt: number | null;
  onCancel: () => void;
}) {
  const elapsedMs = useElapsed(startedAt, startedAt !== null);
  const elapsedLabel = formatDuration(elapsedMs);

  return (
    <Stack direction="row" gap="sm" align="start">
      <div
        style={{
          width: 26,
          height: 26,
          borderRadius: "50%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          flexShrink: 0,
          background: "var(--ai-accent)",
          color: "#ffffff",
          boxShadow: "0 2px 6px var(--ai-accent-translucent)",
        }}
      >
        <Icon name="Sparkles" size={14} pulse />
      </div>
      <Card
        variant="panel"
        padding="sm"
        style={{
          background: "var(--ai-bubble-bg)",
          borderColor: "var(--ai-bubble-border)",
        }}
      >
        <Stack direction="row" align="center" gap="sm">
          <Spinner size={14} />
          <Text as="span" size="xs" tone="accent" italic>
            Brainstorming ideas…{elapsedLabel ? ` (${elapsedLabel})` : ""}
          </Text>
          <Button
            variant="secondary"
            size="xs"
            onClick={onCancel}
            title="Cancel generation"
          >
            Cancel
          </Button>
        </Stack>
      </Card>
    </Stack>
  );
});

export const CharacterBrainstormPanel = memo(function CharacterBrainstormPanel({
  characterName,
  entityType = "character",
  editingId = null,
  entityLabel = entityType === "scenario" ? "Scenario" : "Character",
  taxonomy = entityType === "scenario" ? "playthrough" : "character",
  hasOriginalCcv2,
  includeOriginalCcv2,
  taxonomyConfig,
  onOpenSettings,
  messages,
  onSendMessage,
  onEditMessage,
  onRevertAndRetry,
  onRegenerate,
  onApplySection,
  onApplyField,
  onApplyAll,
  onClearChat,
  onClose,
  loading,
  loadingStartedAt = null,
  restoredDraft = null,
  draftController,
  serverDraft = null,
  draftSyncQueue,
  tryConsumeServerDraftToken,
  tryConsumeRestoredDraftToken,
  error,
  onCancel,
}: CharacterBrainstormPanelProps) {
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const prevCountRef = useRef(messages.length);
  const prevLastIdRef = useRef<string | null>(
    messages.length > 0 ? messages[messages.length - 1]!.id : null,
  );
  const prevLoadingRef = useRef(loading);

  // Guarded auto-scroll: scroll to bottom ONLY when a new message is appended or
  // generation begins — never when toggling `appliedChanges` or editing an earlier message.
  useEffect(() => {
    const count = messages.length;
    const lastId = count > 0 ? messages[count - 1]!.id : null;
    const appended =
      count > prevCountRef.current ||
      (count > 0 && lastId !== prevLastIdRef.current);
    const startedLoading = loading && !prevLoadingRef.current;

    prevCountRef.current = count;
    prevLastIdRef.current = lastId;
    prevLoadingRef.current = loading;

    if (!appended && !startedLoading) return;

    const container = scrollContainerRef.current;
    const nearBottom =
      !container ||
      container.scrollHeight - container.scrollTop - container.clientHeight <
        220;

    if (startedLoading || nearBottom) {
      messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [messages, loading]);

  const lastAssistantId = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i]!.role === "assistant") return messages[i]!.id;
    }
    return null;
  }, [messages]);

  return (
    <Card
      variant="elevated"
      padding="none"
      fullWidth
      style={{
        display: "flex",
        flexDirection: "column",
        height: "100%",
        maxHeight: "100%",
        minHeight: 0,
        overflow: "hidden",
        borderColor: "var(--ai-accent-translucent)",
      }}
    >
      {/* ── Header ── */}
      <div
        style={{
          padding: "10px 14px",
          background: "var(--bg-surface-elevated)",
          borderBottom: "1px solid var(--border-subtle)",
          flexShrink: 0,
        }}
      >
        <Header
          variant="panel"
          icon={<Icon name="Sparkles" size={16} />}
          title="AI Brainstorm Assistant"
          subtitle={`Co-editing \u201c${characterName || entityLabel}\u201d`}
          actions={
            <Stack direction="row" align="center" gap="xs">
              <Button
                variant="ghost"
                size="xs"
                iconOnly
                onClick={onOpenSettings}
                title="AI Brainstorm Assistant settings"
                aria-label="AI Brainstorm Assistant settings"
                style={{ position: "relative" }}
              >
                <Icon name="Settings" size={14} />
                {hasOriginalCcv2 && includeOriginalCcv2 ? (
                  <span
                    aria-hidden="true"
                    style={{
                      position: "absolute",
                      top: 4,
                      right: 4,
                      width: 6,
                      height: 6,
                      borderRadius: "50%",
                      background: "var(--accent-highlight, var(--accent-base))",
                    }}
                  />
                ) : null}
              </Button>

              {messages.length > 0 ? (
                <Button
                  variant="ghost"
                  size="xs"
                  iconOnly
                  onClick={onClearChat}
                  disabled={loading}
                  title="Clear brainstorming chat session"
                  aria-label="Clear chat session"
                >
                  <Icon name="RotateCcw" size={14} />
                </Button>
              ) : null}

              <Button
                variant="ghost"
                size="xs"
                iconOnly
                onClick={onClose}
                title="Close AI Assistant panel"
                aria-label="Close AI Assistant panel"
              >
                <Icon name="X" size={16} />
              </Button>
            </Stack>
          }
        />
      </div>

      {/* ── Chat Message List ── */}
      <div
        ref={scrollContainerRef}
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: "auto",
          padding: "14px",
          display: "flex",
          flexDirection: "column",
        }}
      >
        {messages.length === 0 ? (
          <Stack
            direction="column"
            align="stretch"
            gap="md"
            style={{ margin: "auto 0", padding: "8px 0" }}
          >
            <Card variant="elevated" padding="md">
              <Stack direction="column" align="center" gap="xs">
                <span
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    color: "var(--ai-accent)",
                    margin: "0 auto 4px",
                  }}
                >
                  <Icon name="Sparkles" size={28} />
                </span>
                <Text as="h3" size="md" weight="bold" align="center">
                  Brainstorm &amp; Refine
                </Text>
                <Text size="xs" tone="secondary" align="center">
                  {entityType === "scenario"
                    ? "Ask for worldbuilding ideas, premise hooks, greetings, or section edits. Proposed changes can be applied directly to your scenario card with one click."
                    : "Ask for creative ideas, personality tweaks, backstory expansion, or surgical section edits. Proposed changes can be applied directly to your character sheet with one click."}
                </Text>
              </Stack>
            </Card>
          </Stack>
        ) : (
          <Stack
            direction="column"
            align="stretch"
            fullWidth
            gap="md"
            role="log"
            aria-live="polite"
            aria-label="Brainstorm conversation"
          >
            {messages.map((msg) => (
              <BrainstormMessageRow
                key={msg.id}
                message={msg}
                characterName={msg.proposedChanges?.name ? characterName : ""}
                entityType={entityType}
                taxonomy={taxonomy}
                taxonomyConfig={taxonomyConfig}
                isLastAssistant={msg.id === lastAssistantId}
                loading={loading}
                onEditMessage={onEditMessage}
                onRevertAndRetry={onRevertAndRetry}
                onRegenerate={onRegenerate}
                onApplySection={onApplySection}
                onApplyField={onApplyField}
                onApplyAll={onApplyAll}
              />
            ))}

            {loading ? (
              <BrainstormLoadingBubble
                startedAt={loadingStartedAt}
                onCancel={onCancel}
              />
            ) : null}

            <div ref={messagesEndRef} />
          </Stack>
        )}
      </div>

      {error ? (
        <div style={{ padding: "0 14px 8px", flexShrink: 0 }}>
          <StatusMessage variant="banner" tone="err" icon="AlertCircle">
            {error}
          </StatusMessage>
        </div>
      ) : null}

      {/* ── Input Footer (isolated composer) ── */}
      <BrainstormComposer
        loading={loading}
        onSendMessage={onSendMessage}
        onCancel={onCancel}
        restoredDraft={restoredDraft}
        draftController={draftController}
        entityType={entityType}
        editingId={editingId}
        serverDraft={serverDraft}
        draftSyncQueue={draftSyncQueue}
        tryConsumeServerDraftToken={tryConsumeServerDraftToken}
        tryConsumeRestoredDraftToken={tryConsumeRestoredDraftToken}
      />
    </Card>
  );
});
