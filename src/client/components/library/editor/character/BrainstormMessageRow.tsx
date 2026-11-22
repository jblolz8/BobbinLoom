import { memo, useEffect, useRef, useState } from "react";
import type { TagTaxonomyConfig } from "../../../../../engine/tagTaxonomy";
import {
  Badge,
  Button,
  Card,
  Icon,
  ModelBadge,
  Separator,
  Stack,
  StatusMessage,
  TagChip,
  Text,
  TextArea,
} from "../../../base";
import { MarkdownView } from "../../../common";
import type {
  ProposedSectionChange,
  CharacterBrainstormResult,
} from "../../../../api";
import {
  brainstormSectionAppliedKey,
  type BrainstormChatMessage,
  type BrainstormFieldKey,
} from "../../../../../engine/brainstorm";

export interface BrainstormMessageRowProps {
  message: BrainstormChatMessage;
  characterName: string;
  taxonomyConfig?: TagTaxonomyConfig | null;
  isLastAssistant: boolean;
  loading: boolean;
  onEditMessage: (messageId: string, text: string) => void;
  onRevertAndRetry: (messageId: string) => void;
  onRegenerate: (messageId: string) => void;
  onApplySection: (section: ProposedSectionChange, messageId: string) => void;
  onApplyField: (
    field: BrainstormFieldKey,
    proposed: NonNullable<CharacterBrainstormResult["proposedChanges"]>,
    messageId: string,
  ) => void;
  onApplyAll: (
    proposed: CharacterBrainstormResult["proposedChanges"],
    messageId: string,
  ) => void;
}

export const BrainstormMessageRow = memo(function BrainstormMessageRow({
  message: msg,
  characterName,
  taxonomyConfig,
  isLastAssistant,
  loading,
  onEditMessage,
  onRevertAndRetry,
  onRegenerate,
  onApplySection,
  onApplyField,
  onApplyAll,
}: BrainstormMessageRowProps) {
  const [editing, setEditing] = useState(false);
  const [editDraft, setEditDraft] = useState("");
  const [copyStatus, setCopyStatus] = useState<"ok" | "fail" | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    },
    [],
  );

  async function handleCopy() {
    let ok = false;
    try {
      await navigator.clipboard.writeText(msg.content ?? "");
      ok = true;
    } catch {
      ok = false;
    }
    setCopyStatus(ok ? "ok" : "fail");
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => setCopyStatus(null), 1600);
  }

  function startEdit() {
    setEditing(true);
    setEditDraft(msg.content);
  }

  function commitEdit() {
    const text = editDraft.trim();
    setEditing(false);
    if (!text) return;
    onEditMessage(msg.id, text);
  }

  const isUser = msg.role === "user";

  return (
    <div
      style={{
        display: "flex",
        flexDirection: isUser ? "row-reverse" : "row",
        gap: "10px",
        alignItems: "flex-start",
        width: "100%",
      }}
    >
      <div
        style={{
          width: 26,
          height: 26,
          borderRadius: "50%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          flexShrink: 0,
          background: isUser ? "var(--accent-base)" : "var(--ai-accent)",
          color: isUser ? "var(--accent-text)" : "#ffffff",
          boxShadow: isUser
            ? undefined
            : "0 2px 6px var(--ai-accent-translucent)",
        }}
      >
        <Icon name={isUser ? "User" : "Sparkles"} size={14} />
      </div>

      <div
        style={{
          maxWidth: "88%",
          minWidth: 0,
          flex: "0 1 auto",
          padding: "10px 14px",
          borderRadius: 12,
          borderTopLeftRadius: isUser ? 12 : 3,
          borderTopRightRadius: isUser ? 3 : 12,
          fontSize: "0.85rem",
          lineHeight: 1.5,
          wordBreak: "break-word",
          background: isUser ? "var(--chat-user-bg)" : "var(--ai-bubble-bg)",
          border: isUser
            ? "1px solid var(--chat-user-border)"
            : "1px solid var(--ai-bubble-border)",
          color: isUser ? "var(--chat-user-text)" : "var(--ai-bubble-text)",
        }}
      >
        <Stack direction="column" align="stretch" gap="sm">
          {editing ? (
            <Stack direction="column" align="stretch" gap="xs">
              <TextArea
                value={editDraft}
                onChange={(e) => setEditDraft(e.target.value)}
                rows={3}
                autoGrow
                size="sm"
                aria-label="Edit this message"
              />
              <Stack direction="row" justify="end" gap="xs">
                <Button
                  variant="primary"
                  size="xs"
                  leftIcon={<Icon name="Check" size={12} />}
                  onClick={commitEdit}
                  disabled={!editDraft.trim() || loading}
                >
                  Save
                </Button>
                <Button
                  variant="secondary"
                  size="xs"
                  onClick={() => setEditing(false)}
                >
                  Cancel
                </Button>
              </Stack>
            </Stack>
          ) : (
            <MarkdownView content={msg.content} />
          )}

          {/* Proposed Changes Card */}
          {msg.proposedChanges ? (
            <Card
              variant="elevated"
              padding="sm"
              style={{
                borderColor: "var(--ai-accent-translucent)",
              }}
            >
              {(() => {
                const proposed = msg.proposedChanges!;
                const applied = msg.appliedChanges ?? {};
                const isAllFlagged = Boolean(applied.all);
                const hasTagsProposal = Array.isArray(proposed.tags);
                const isNameApplied = Boolean(applied.name) || isAllFlagged;
                const isTagsApplied = Boolean(applied.tags) || isAllFlagged;
                const isNotesApplied =
                  Boolean(applied.creatorNotes) || isAllFlagged;
                const isFullApplied =
                  Boolean(applied.fullContent) || isAllFlagged;

                const sectionCount = proposed.sections?.length ?? 0;
                const totalProposedItems =
                  sectionCount +
                  (proposed.name ? 1 : 0) +
                  (hasTagsProposal ? 1 : 0) +
                  (proposed.creatorNotes ? 1 : 0) +
                  (proposed.fullContent ? 1 : 0);

                // When fullContent is applied, the entire sheet was replaced so section buttons
                // are not required to be individually marked for "all applied".
                const allSectionsApplied =
                  sectionCount === 0 ||
                  isFullApplied ||
                  (proposed.sections ?? []).every(
                    (sec) =>
                      Boolean(applied[brainstormSectionAppliedKey(sec.header)]) ||
                      isAllFlagged,
                  );
                const allItemsApplied =
                  isAllFlagged ||
                  (allSectionsApplied &&
                    (!proposed.name || isNameApplied) &&
                    (!hasTagsProposal || isTagsApplied) &&
                    (!proposed.creatorNotes || isNotesApplied) &&
                    (!proposed.fullContent || isFullApplied));

                const applySingleField = (field: BrainstormFieldKey) => {
                  onApplyField(field, proposed, msg.id);
                };

                return (
                  <Stack direction="column" align="stretch" gap="sm">
                    <Stack direction="row" justify="between" align="center">
                      <Badge
                        variant="info"
                        size="xs"
                        leftIcon={<Icon name="Sliders" size={11} />}
                      >
                        Proposed Sheet Updates
                      </Badge>
                    </Stack>

                    {/* Sections */}
                    {proposed.sections && proposed.sections.length > 0 ? (
                      <Stack direction="column" align="stretch" gap="xs">
                        {proposed.sections.map((sec, sIdx) => {
                          const isApplied =
                            Boolean(
                              applied[brainstormSectionAppliedKey(sec.header)],
                            ) ||
                            isAllFlagged ||
                            isFullApplied;
                          return (
                            <Card
                              key={`${sec.header}-${sIdx}`}
                              variant="panel"
                              padding="xs"
                            >
                              <Stack
                                direction="column"
                                align="stretch"
                                gap="xs"
                              >
                                <Stack
                                  direction="row"
                                  justify="between"
                                  align="center"
                                  gap="xs"
                                  wrap
                                >
                                  <Stack
                                    direction="row"
                                    align="center"
                                    gap="xs"
                                  >
                                    <Text
                                      size="xs"
                                      weight="bold"
                                      tone="accent"
                                    >
                                      [{sec.header}]
                                    </Text>
                                    {msg.newSections?.includes(sec.header) ? (
                                      <Badge
                                        variant="accent"
                                        size="xs"
                                        pill
                                        title="This section is not part of the format — applying it adds it to the end of the sheet"
                                      >
                                        New section
                                      </Badge>
                                    ) : null}
                                  </Stack>
                                  <Button
                                    variant={
                                      isApplied ? "primary" : "secondary"
                                    }
                                    size="xs"
                                    leftIcon={
                                      <Icon
                                        name={isApplied ? "Check" : "Plus"}
                                        size={11}
                                      />
                                    }
                                    onClick={() => onApplySection(sec, msg.id)}
                                    disabled={isApplied}
                                    title={
                                      isApplied
                                        ? "Section applied to draft"
                                        : `Apply [${sec.header}] to sheet`
                                    }
                                  >
                                    {isApplied
                                      ? "Applied"
                                      : `Apply [${sec.header}]`}
                                  </Button>
                                </Stack>
                                <pre
                                  style={{
                                    margin: 0,
                                    fontFamily: "inherit",
                                    fontSize: "0.76rem",
                                    color: "var(--text-secondary)",
                                    whiteSpace: "pre-wrap",
                                    wordBreak: "break-word",
                                    background: "var(--bg-surface-elevated)",
                                    padding: "6px 8px",
                                    borderRadius: 6,
                                    border: "1px solid var(--border-subtle)",
                                    maxHeight: 140,
                                    overflowY: "auto",
                                  }}
                                >
                                  {sec.body}
                                </pre>
                              </Stack>
                            </Card>
                          );
                        })}
                      </Stack>
                    ) : null}

                    {/* Rename */}
                    {proposed.name ? (
                      <Card variant="panel" padding="xs">
                        <Stack
                          direction="row"
                          justify="between"
                          align="center"
                          gap="xs"
                          wrap
                        >
                          <Stack direction="column" align="stretch" gap="2xs">
                            <Text size="xs" weight="semibold" tone="muted">
                              Character Name:
                            </Text>
                            <Stack
                              direction="row"
                              align="baseline"
                              gap="xs"
                              wrap
                            >
                              <Text size="xs" weight="semibold">
                                {proposed.name}
                              </Text>
                              <Text size="xs" tone="muted">
                                currently &ldquo;
                                {characterName || "unnamed"}
                                &rdquo;
                              </Text>
                            </Stack>
                          </Stack>
                          <Button
                            variant={isNameApplied ? "primary" : "secondary"}
                            size="xs"
                            leftIcon={
                              <Icon
                                name={isNameApplied ? "Check" : "Plus"}
                                size={11}
                              />
                            }
                            onClick={() => applySingleField("name")}
                            disabled={isNameApplied}
                            title={
                              isNameApplied
                                ? "Character name applied to draft"
                                : "Apply proposed character name"
                            }
                          >
                            {isNameApplied ? "Applied" : "Apply Name"}
                          </Button>
                        </Stack>
                      </Card>
                    ) : null}

                    {/* Tags (full-list replacement, including empty array to clear) */}
                    {hasTagsProposal ? (
                      <Card variant="panel" padding="xs">
                        <Stack direction="column" align="stretch" gap="xs">
                          <Stack
                            direction="row"
                            justify="between"
                            align="center"
                            gap="xs"
                            wrap
                          >
                            <Text size="xs" weight="semibold" tone="muted">
                              Tags ({proposed.tags!.length}):
                            </Text>
                            <Button
                              variant={isTagsApplied ? "primary" : "secondary"}
                              size="xs"
                              leftIcon={
                                <Icon
                                  name={isTagsApplied ? "Check" : "Plus"}
                                  size={11}
                                />
                              }
                              onClick={() => applySingleField("tags")}
                              disabled={isTagsApplied}
                              title={
                                isTagsApplied
                                  ? "Tags applied to draft"
                                  : proposed.tags!.length === 0
                                    ? "Clear all tags on this character"
                                    : "Replace draft tags with proposed tag list"
                              }
                            >
                              {isTagsApplied
                                ? "Applied"
                                : proposed.tags!.length === 0
                                  ? "Clear Tags"
                                  : "Apply Tags"}
                            </Button>
                          </Stack>
                          {proposed.tags!.length > 0 ? (
                            <Stack direction="row" gap="2xs" wrap>
                              {proposed.tags!.map((tag) => (
                                <TagChip
                                  key={tag}
                                  tag={tag}
                                  userConfig={taxonomyConfig}
                                  size="sm"
                                />
                              ))}
                            </Stack>
                          ) : (
                            <Text size="xs" tone="muted" italic>
                              Clears all tags on the character draft.
                            </Text>
                          )}
                        </Stack>
                      </Card>
                    ) : null}

                    {/* Creator Notes */}
                    {proposed.creatorNotes ? (
                      <Card variant="panel" padding="xs">
                        <Stack direction="column" align="stretch" gap="xs">
                          <Stack
                            direction="row"
                            justify="between"
                            align="center"
                            gap="xs"
                            wrap
                          >
                            <Text size="xs" weight="semibold" tone="muted">
                              Creator&apos;s Notes:
                            </Text>
                            <Button
                              variant={isNotesApplied ? "primary" : "secondary"}
                              size="xs"
                              leftIcon={
                                <Icon
                                  name={isNotesApplied ? "Check" : "Plus"}
                                  size={11}
                                />
                              }
                              onClick={() => applySingleField("creatorNotes")}
                              disabled={isNotesApplied}
                              title={
                                isNotesApplied
                                  ? "Creator's Notes applied to draft"
                                  : "Apply proposed Creator's Notes"
                              }
                            >
                              {isNotesApplied ? "Applied" : "Apply Notes"}
                            </Button>
                          </Stack>
                          <Text size="xs" tone="secondary" italic>
                            {proposed.creatorNotes}
                          </Text>
                        </Stack>
                      </Card>
                    ) : null}

                    {/* Full Content Rewrite */}
                    {proposed.fullContent ? (
                      <StatusMessage
                        variant="banner"
                        tone="warn"
                        icon="TriangleAlert"
                      >
                        <Stack direction="column" align="stretch" gap="xs">
                          <Stack
                            direction="row"
                            justify="between"
                            align="center"
                            gap="xs"
                            wrap
                          >
                            <Text size="xs">
                              Rewrites the <strong>entire sheet</strong> — the
                              current content is replaced
                            </Text>
                            <Button
                              variant={isFullApplied ? "primary" : "secondary"}
                              size="xs"
                              leftIcon={
                                <Icon
                                  name={isFullApplied ? "Check" : "Plus"}
                                  size={11}
                                />
                              }
                              onClick={() => applySingleField("fullContent")}
                              disabled={isFullApplied}
                              title={
                                isFullApplied
                                  ? "Rewritten sheet applied to draft"
                                  : "Replace sheet content with rewritten sheet"
                              }
                            >
                              {isFullApplied ? "Applied" : "Apply Rewrite"}
                            </Button>
                          </Stack>
                          <details>
                            <summary
                              style={{
                                cursor: "pointer",
                                fontSize: "0.75rem",
                                color: "var(--text-secondary)",
                              }}
                            >
                              Preview the rewritten sheet
                            </summary>
                            <pre
                              style={{
                                margin: "4px 0 0",
                                fontFamily: "inherit",
                                fontSize: "0.76rem",
                                color: "var(--text-secondary)",
                                whiteSpace: "pre-wrap",
                                wordBreak: "break-word",
                                background: "var(--bg-surface-elevated)",
                                padding: "6px 8px",
                                borderRadius: 6,
                                border: "1px solid var(--border-subtle)",
                                maxHeight: 160,
                                overflowY: "auto",
                              }}
                            >
                              {proposed.fullContent}
                            </pre>
                          </details>
                        </Stack>
                      </StatusMessage>
                    ) : null}

                    {/* Unmapped headers */}
                    {msg.unmappedHeaders && msg.unmappedHeaders.length > 0 ? (
                      <Stack direction="row" align="center" gap="xs">
                        <Icon name="AlertCircle" size={12} />
                        <Text size="xs" tone="muted">
                          Not on this sheet, so left out:{" "}
                          {msg.unmappedHeaders
                            .map((header) => `[${header}]`)
                            .join(", ")}
                        </Text>
                      </Stack>
                    ) : null}

                    {/* Apply All Action */}
                    {totalProposedItems > 1 ? (
                      <>
                        <Separator spacing="none" />
                        <Stack direction="row" justify="end">
                          <Button
                            variant="primary"
                            size="xs"
                            leftIcon={
                              <Icon
                                name={allItemsApplied ? "CheckCheck" : "Check"}
                                size={13}
                              />
                            }
                            onClick={() => onApplyAll(proposed, msg.id)}
                            disabled={allItemsApplied}
                          >
                            {allItemsApplied
                              ? "All Changes Applied"
                              : "Apply All Proposed Changes"}
                          </Button>
                        </Stack>
                      </>
                    ) : null}
                  </Stack>
                );
              })()}
            </Card>
          ) : null}

          {/* Message actions */}
          {editing ? null : (
            <Stack direction="row" gap="2xs" wrap align="center">
              <Button
                variant="ghost"
                size="xs"
                leftIcon={
                  <Icon
                    name={copyStatus === "ok" ? "Check" : "Copy"}
                    size={11}
                  />
                }
                onClick={() => {
                  void handleCopy();
                }}
                title="Copy this message"
              >
                {copyStatus === "ok"
                  ? "Copied"
                  : copyStatus === "fail"
                    ? "Copy failed"
                    : "Copy"}
              </Button>

              {isUser ? (
                <Button
                  variant="ghost"
                  size="xs"
                  leftIcon={<Icon name="Pencil" size={11} />}
                  onClick={startEdit}
                  disabled={loading}
                  title="Edit this message — anything after it is dropped"
                >
                  Edit
                </Button>
              ) : isLastAssistant ? (
                <Button
                  variant="ghost"
                  size="xs"
                  leftIcon={<Icon name="RefreshCw" size={11} />}
                  onClick={() => onRegenerate(msg.id)}
                  disabled={loading}
                  title="Ask again and replace this reply"
                >
                  Regenerate
                </Button>
              ) : (
                <Button
                  variant="ghost"
                  size="xs"
                  leftIcon={<Icon name="Undo2" size={11} />}
                  onClick={() => onRevertAndRetry(msg.id)}
                  disabled={loading}
                  title="Go back to the question this answered and ask it again"
                >
                  Revert &amp; Retry
                </Button>
              )}
            </Stack>
          )}

          {msg.role === "assistant" && msg.model ? (
            <div>
              <ModelBadge model={msg.model} />
            </div>
          ) : null}
        </Stack>
      </div>
    </div>
  );
});
