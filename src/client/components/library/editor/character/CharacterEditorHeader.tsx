import { forwardRef } from "react";
import type { CharacterTemplate } from "../../../../../schemas";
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

export type CharacterExportFormatKey =
  | "webp"
  | "png"
  | "json"
  | "ccv2-png"
  | "ccv2-json";

export type CharacterEditorHeaderProps = {
  editingId: string | null;
  editingIsCcv2: boolean;
  template: CharacterTemplate | null;
  displayName: string;
  isDirty: boolean;
  canSave: boolean;
  saving: boolean;
  status: EditorStatus | null;
  convertLoading: boolean;
  exporting: CharacterExportFormatKey | null;
  copyingToScenarios?: boolean;
  aiBrainstormOpen: boolean;
  aiLoading: boolean;
  aiMessageCount: number;
  onBack: () => void;
  onToggleAiBrainstorm: () => void;
  onRequestConvert: (template: CharacterTemplate) => void;
  onCopyToScenarios?: () => void;
  onExportNative: (format: "webp" | "png" | "json") => void;
  onExportCcv2: (format: "png" | "json") => void;
  onSave: () => void;
};

export const CharacterEditorHeader = forwardRef<
  HTMLElement,
  CharacterEditorHeaderProps
>(function CharacterEditorHeader(
  {
    editingId,
    editingIsCcv2,
    template,
    displayName,
    isDirty,
    canSave,
    saving,
    status,
    convertLoading,
    exporting,
    copyingToScenarios = false,
    aiBrainstormOpen,
    aiLoading,
    aiMessageCount,
    onBack,
    onToggleAiBrainstorm,
    onRequestConvert,
    onCopyToScenarios,
    onExportNative,
    onExportCcv2,
    onSave,
  },
  ref,
) {
  const headerBadge =
    isDirty || status ? (
      <Stack inline direction="row" align="center" gap="xs" wrap>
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
    ) : undefined;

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
            title="Return to Character Library"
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
      title={editingId ? `Edit: ${displayName || "Untitled"}` : "New Character"}
      badge={headerBadge}
      actions={
        <Stack direction="row" align="center" justify="end" gap="xs" wrap>
          {editingIsCcv2 && template ? (
            <Button
              type="button"
              size="sm"
              variant="primary"
              leftIcon="Sparkles"
              onClick={() => onRequestConvert(template)}
              disabled={convertLoading}
              className="whitespace-nowrap shrink-0"
            >
              {convertLoading ? "Converting…" : "Convert to BL Format"}
            </Button>
          ) : !editingIsCcv2 ? (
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
          ) : null}

          {editingId && onCopyToScenarios ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              leftIcon="Compass"
              onClick={onCopyToScenarios}
              disabled={saving || copyingToScenarios}
              isLoading={copyingToScenarios}
              title="Create a non-destructive copy of this character in the Scenario Library"
              className="whitespace-nowrap shrink-0"
            >
              Copy to Scenarios
            </Button>
          ) : null}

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
                  title="Export character card"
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
                  onClick={() => onExportNative("webp")}
                >
                  WebP (.webp)
                </DropdownMenuItem>
                <DropdownMenuItem
                  icon="Image"
                  disabled={exporting !== null}
                  onClick={() => onExportNative("png")}
                >
                  PNG (.png)
                </DropdownMenuItem>
                <DropdownMenuItem
                  icon="FileJson"
                  disabled={exporting !== null}
                  onClick={() => onExportNative("json")}
                >
                  JSON (.json)
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuLabel>SillyTavern Interop</DropdownMenuLabel>
                <DropdownMenuItem
                  icon="Download"
                  disabled={exporting !== null}
                  onClick={() => onExportCcv2("png")}
                >
                  Export CCv2 (.png)
                </DropdownMenuItem>
                <DropdownMenuItem
                  icon="FileJson"
                  disabled={exporting !== null}
                  onClick={() => onExportCcv2("json")}
                >
                  Export CCv2 (.json)
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}

          <Tooltip
            content={!isDirty ? "No changes to save" : "Save character card"}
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
