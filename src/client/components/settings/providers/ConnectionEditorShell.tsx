import type { FormEvent, MouseEvent, ReactNode } from "react";
import type { ProviderKind } from "../../../../schemas";
import {
  Badge,
  Button,
  Card,
  FormGrid,
  FormSection,
  Separator,
  Stack,
  StatusMessage,
  Text,
} from "../../base";

export type EditorStatusMessage = {
  kind: "ok" | "err" | "warn";
  text: string;
  detail?: string;
} | null;

export type ConnectionEditorShellProps = {
  kind: ProviderKind;
  mode: "create" | "edit";
  /** Display title (connection label in edit mode, or fallback for create). */
  title: string;
  /** Whether the edited connection currently holds the active slot for its kind. */
  isActive: boolean;
  /** True in create mode when there are 0 existing connections of this kind (server auto-activates #1). */
  isFirstOfKind: boolean;
  /** Override role badges rendered in the sticky header (edit mode). */
  overrideBadges?: ReactNode;
  /** True when this connection is assigned to at least one task/embedding/image override. */
  hasOverrides?: boolean;
  dirty: boolean;
  busy: boolean;
  testingConnection?: boolean;
  testingResponse?: boolean;
  /** Slot 1 of Setup Row 1 (Chat Completion Source or Image API Style). */
  sourceControl: ReactNode;
  /** Slot 2 of Setup Row 1 (Connection Name). */
  nameControl: ReactNode;
  /** Slot 1 of Setup Row 2 (Base URL). */
  baseUrlControl: ReactNode;
  /** Slot 2 of Setup Row 2 (API Key). */
  apiKeyControl: ReactNode;
  /** Attached Model / Checkpoint row (input + Fetch models + fetched select + status). */
  modelControl: ReactNode;
  /** Inline connection-test feedback inside the Connection & Endpoint section. */
  connectionTestStatus?: EditorStatusMessage;
  onDismissConnectionTestStatus?: () => void;
  onTestConnection: (e: MouseEvent) => void;
  /** Save / persistence status banner shown above the commit footer. */
  footerStatus?: EditorStatusMessage;
  onDismissFooterStatus?: () => void;
  onSubmit: (e: FormEvent) => void;
  onSaveAndActivate: () => void;
  onActivate: () => void;
  onCancel: () => void;
  onDelete: () => void;
  /** Editor-specific body sections (Core Generation / Canvas, Accordions, Live Response Test). */
  children: ReactNode;
};

/**
 * Unified Direction A shell shared by Text and Image connection editors.
 *
 * Layout contract:
 * - Sticky header: `← List`, title, `Active` / `Inactive` / `New Connection` badge,
 *   all assigned override role badges, `Unsaved` pill when dirty, and a calm
 *   cue when editing an inactive connection assigned to overrides.
 * - Full-width 2-up setup rows (`Source/API Style + Name`, `Base URL + API Key`)
 *   that stack cleanly below 640px, followed by an attached Model/Checkpoint row
 *   and inline `Test connection` diagnostic control.
 * - Commit footer aligned with `docs/settings-and-interface.md` (confirming
 *   actions left, Delete in edit mode, **Cancel last** on the right):
 *   - create + first of kind: single primary `Save & Activate` | `Cancel`
 *   - create + 2nd+: primary `Save & Activate` + secondary `Save` | `Cancel`
 *   - edit + inactive + clean: primary `Activate` + disabled secondary `Save` + `Delete` | `Cancel`
 *   - edit + inactive + dirty: primary `Save & Activate` + enabled secondary `Save` + `Delete` | `Cancel`
 *   - edit + active: primary `Save` (disabled when clean) + `Delete` | `Cancel`
 */
export function ConnectionEditorShell({
  kind,
  mode,
  title,
  isActive,
  isFirstOfKind,
  overrideBadges,
  hasOverrides = false,
  dirty,
  busy,
  testingConnection = false,
  testingResponse = false,
  sourceControl,
  nameControl,
  baseUrlControl,
  apiKeyControl,
  modelControl,
  connectionTestStatus = null,
  onDismissConnectionTestStatus,
  onTestConnection,
  footerStatus = null,
  onDismissFooterStatus,
  onSubmit,
  onSaveAndActivate,
  onActivate,
  onCancel,
  onDelete,
  children,
}: ConnectionEditorShellProps) {
  const anyBusy = busy || testingConnection || testingResponse;
  const displayTitle =
    title.trim() ||
    (mode === "create"
      ? kind === "image"
        ? "New Image Provider"
        : "New Text Provider"
      : "Edit Connection");

  function handleFormSubmit(e: FormEvent) {
    e.preventDefault();
    if (anyBusy) return;
    if (mode === "edit" && !dirty) return;
    if (mode === "create" && isFirstOfKind) {
      onSaveAndActivate();
      return;
    }
    onSubmit(e);
  }

  return (
    <form noValidate onSubmit={handleFormSubmit} className="min-w-0">
      <Card variant="elevated" padding="md" className="min-w-0">
      <Stack direction="column" align="stretch" gap="sm">
        {/* 1. Sticky Editor Header */}
        <div className="sticky top-0 z-10 -mx-4 -mt-4 border-b border-border-subtle bg-elevated px-4 py-2.5 rounded-t-card">
          <Stack direction="column" align="stretch" gap="2xs">
            <Stack
              direction="row"
              align="center"
              justify="between"
              gap="xs"
              wrap
            >
              <Stack direction="row" align="center" gap="xs" wrap>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={onCancel}
                >
                  ← List
                </Button>
                <Text
                  as="h3"
                  size="md"
                  weight="semibold"
                  tone="primary"
                  className="m-0"
                >
                  {displayTitle}
                </Text>
                {mode === "create" ? (
                  <Badge variant="info" size="xs">
                    New Connection
                  </Badge>
                ) : isActive ? (
                  <Badge variant="accent" size="xs" leftIcon="Check">
                    Active
                  </Badge>
                ) : (
                  <Badge variant="neutral" size="xs">
                    Inactive
                  </Badge>
                )}
                {dirty && (
                  <Badge variant="warning" size="xs" pill>
                    Unsaved
                  </Badge>
                )}
              </Stack>
              {mode === "edit" && overrideBadges && (
                <Stack direction="row" align="center" gap="2xs" wrap>
                  {overrideBadges}
                </Stack>
              )}
            </Stack>
            {mode === "edit" && !isActive && hasOverrides && (
              <Text as="p" size="2xs" tone="muted" className="m-0">
                Used by overrides — Save keeps Active slot unchanged
              </Text>
            )}
          </Stack>
        </div>

        {/* 2. Connection & Endpoint Section (2-up setup rows + Model + inline Test connection) */}
        <FormSection
          icon="Plug"
          title="Connection & Endpoint"
          action={
            <Button
              type="button"
              variant="secondary"
              size="xs"
              onClick={onTestConnection}
              disabled={anyBusy}
              isLoading={testingConnection}
              leftIcon="Activity"
            >
              Test connection
            </Button>
          }
        >
          <Stack direction="column" align="stretch" gap="xs">
            <FormGrid cols={2} gap="sm">
              {sourceControl}
              {nameControl}
            </FormGrid>

            <FormGrid cols={2} gap="sm">
              {baseUrlControl}
              {apiKeyControl}
            </FormGrid>

            {modelControl}

            {connectionTestStatus && (
              <StatusMessage
                variant="inline"
                tone={connectionTestStatus.kind}
                onDismiss={onDismissConnectionTestStatus}
              >
                {connectionTestStatus.text}
              </StatusMessage>
            )}
          </Stack>
        </FormSection>

        {/* 3. Editor-specific Sections */}
        {children}

        {/* 4. Commit Footer (Confirming actions left, Delete in edit, Cancel last on right) */}
        <Stack direction="column" align="stretch" gap="xs">
          <Separator spacing="xs" />
          {footerStatus && (
            <StatusMessage
              variant="banner"
              tone={footerStatus.kind}
              detail={footerStatus.detail}
              autoCollapseDetail
              onDismiss={onDismissFooterStatus}
            >
              {footerStatus.text}
            </StatusMessage>
          )}

          <Stack
            direction="row"
            align="center"
            justify="between"
            gap="sm"
            wrap
          >
            <Stack direction="row" align="center" gap="xs" wrap>
              {mode === "create" ? (
                isFirstOfKind ? (
                  <Button
                    type="submit"
                    variant="primary"
                    size="sm"
                    disabled={anyBusy}
                    isLoading={busy}
                    leftIcon="Zap"
                  >
                    Save &amp; Activate
                  </Button>
                ) : (
                  <>
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      disabled={anyBusy}
                      isLoading={busy}
                      leftIcon="Zap"
                      onClick={onSaveAndActivate}
                    >
                      Save &amp; Activate
                    </Button>
                    <Button
                      type="submit"
                      variant="secondary"
                      size="sm"
                      disabled={anyBusy}
                      leftIcon="Save"
                    >
                      Save
                    </Button>
                  </>
                )
              ) : !isActive ? (
                <>
                  {dirty ? (
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      disabled={anyBusy}
                      isLoading={busy}
                      leftIcon="Zap"
                      onClick={onSaveAndActivate}
                    >
                      Save &amp; Activate
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      disabled={anyBusy}
                      isLoading={busy}
                      leftIcon="Zap"
                      onClick={onActivate}
                    >
                      Activate
                    </Button>
                  )}
                  <Button
                    type="submit"
                    variant="secondary"
                    size="sm"
                    disabled={anyBusy || !dirty}
                    leftIcon="Save"
                  >
                    Save
                  </Button>
                  <Button
                    type="button"
                    variant="danger"
                    size="sm"
                    disabled={anyBusy}
                    onClick={onDelete}
                    leftIcon="Trash2"
                  >
                    Delete
                  </Button>
                </>
              ) : (
                <>
                  <Button
                    type="submit"
                    variant="primary"
                    size="sm"
                    disabled={anyBusy || !dirty}
                    isLoading={busy}
                    leftIcon="Save"
                  >
                    Save
                  </Button>
                  <Button
                    type="button"
                    variant="danger"
                    size="sm"
                    disabled={anyBusy}
                    onClick={onDelete}
                    leftIcon="Trash2"
                  >
                    Delete
                  </Button>
                </>
              )}
            </Stack>

            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={onCancel}
              leftIcon="X"
            >
              Cancel
            </Button>
          </Stack>
        </Stack>
      </Stack>
      </Card>
    </form>
  );
}
