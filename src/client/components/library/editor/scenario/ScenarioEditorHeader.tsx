import { forwardRef } from "react";
import type { ScenarioExportFormat } from "../../../../api";
import type { EditorStatus } from "../../../../engine/editorDrafts";
import {
  Badge,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Header,
  Icon,
  Separator,
  Stack,
  Tooltip,
} from "../../../base";

export type ScenarioEditorHeaderProps = {
  editingId: string | null;
  displayName: string;
  estimatedTokens: number;
  isDirty: boolean;
  canSave: boolean;
  saving: boolean;
  status: EditorStatus | null;
  exporting: ScenarioExportFormat | null;
  aiBrainstormOpen: boolean;
  aiLoading: boolean;
  aiMessageCount: number;
  onBack: () => void;
  onToggleAiBrainstorm: () => void;
  onExport: (format: ScenarioExportFormat) => void;
  onSave: () => void;
};

export const ScenarioEditorHeader = forwardRef<
  HTMLElement,
  ScenarioEditorHeaderProps
>(function ScenarioEditorHeader(
  {
    editingId,
    displayName,
    estimatedTokens,
    isDirty,
    canSave,
    saving,
    status,
    exporting,
    aiBrainstormOpen,
    aiLoading,
    aiMessageCount,
    onBack,
    onToggleAiBrainstorm,
    onExport,
    onSave,
  },
  ref,
) {
  const headerBadge = (
    <Stack inline direction="row" align="center" gap="xs" wrap>
      <Tooltip content="Estimated prompt tokens for Scenario Content">
        <Badge variant="neutral" size="xs" pill>
          ~{estimatedTokens.toLocaleString()} tok
        </Badge>
      </Tooltip>
      {isDirty ? (
        <Badge variant="warning" size="xs" pill>
          Unsaved
        </Badge>
      ) : null}
      {status ? (
        <Badge
          variant={status.isError ? "danger" : "success"}
          size="xs"
          pill
          truncate
          maxWidth={260}
          title={status.text}
          leftIcon={status.isError ? "AlertCircle" : "Check"}
        >
          {status.text}
        </Badge>
      ) : null}
    </Stack>
  );

  return (
    <Header
      ref={ref}
      variant="panel"
      sticky
      bordered
      leading={
        <Stack inline direction="row" align="center" gap="sm">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            leftIcon="ArrowLeft"
            onClick={onBack}
            disabled={saving}
            title="Return to Scenario Library"
            className="whitespace-nowrap shrink-0"
          >
            Back to List
          </Button>
          <Separator
            orientation="vertical"
            spacing="none"
            className="h-[18px] self-center"
          />
        </Stack>
      }
      title={editingId ? `Edit: ${displayName || "Untitled"}` : "New Scenario"}
      badge={headerBadge}
      actions={
        <Stack direction="row" align="center" justify="end" gap="xs" wrap>
          <Button
            type="button"
            variant="ai"
            size="sm"
            onClick={onToggleAiBrainstorm}
            leftIcon={<Icon name="Sparkles" size={14} pulse={aiLoading} />}
            title={
              aiBrainstormOpen
                ? "Hide AI Assistant"
                : "Open AI Brainstorm Assistant"
            }
            className="whitespace-nowrap shrink-0"
          >
            <span>AI Assistant</span>
            {aiMessageCount > 0 ? (
              <Badge variant="neutral" size="xs" pill>
                {aiMessageCount}
              </Badge>
            ) : null}
          </Button>

          {editingId ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  leftIcon="Download"
                  rightIcon="ChevronDown"
                  disabled={saving || exporting !== null}
                  isLoading={exporting !== null}
                  title="Export scenario card"
                  className="whitespace-nowrap shrink-0"
                >
                  Export
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuLabel>BobbinLoom Native</DropdownMenuLabel>
                <DropdownMenuItem
                  icon="FileImage"
                  disabled={exporting !== null}
                  onClick={() => onExport("webp")}
                >
                  WebP (.webp)
                </DropdownMenuItem>
                <DropdownMenuItem
                  icon="Image"
                  disabled={exporting !== null}
                  onClick={() => onExport("png")}
                >
                  PNG (.png)
                </DropdownMenuItem>
                <DropdownMenuItem
                  icon="FileJson"
                  disabled={exporting !== null}
                  onClick={() => onExport("json")}
                >
                  JSON (.json)
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuLabel>SillyTavern Interop</DropdownMenuLabel>
                <DropdownMenuItem
                  icon="Download"
                  disabled={exporting !== null}
                  onClick={() => onExport("ccv2-png")}
                >
                  Export CCv2 (.png)
                </DropdownMenuItem>
                <DropdownMenuItem
                  icon="FileJson"
                  disabled={exporting !== null}
                  onClick={() => onExport("ccv2-json")}
                >
                  Export CCv2 (.json)
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}

          <Tooltip
            content={!isDirty ? "No changes to save" : "Save scenario card"}
          >
            <Button
              type="button"
              variant="primary"
              size="sm"
              leftIcon="Check"
              onClick={onSave}
              disabled={saving || !canSave || !isDirty}
              isLoading={saving}
              className="whitespace-nowrap shrink-0"
            >
              Save
            </Button>
          </Tooltip>
        </Stack>
      }
    />
  );
});
