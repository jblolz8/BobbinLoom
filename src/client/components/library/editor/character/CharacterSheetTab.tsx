import type { Dispatch, SetStateAction } from "react";
import type { CharacterFormat } from "../../../../../schemas";
import { formatSections } from "../../../../../engine/characterFormat";
import {
  CHARACTER_SHEET_EXAMPLE,
  joinContentSections,
} from "../../../../../engine/characterSections";
import type { TagTaxonomyConfig } from "../../../../../engine/tagTaxonomy";
import type { Preset } from "../../../../api";
import {
  Badge,
  Button,
  Icon,
  SimpleSelect,
  Stack,
  TagInput,
  TextArea,
} from "../../../base";
import type { CharacterForm } from "./characterEditorForm";

/** Build a calm section-header skeleton from the active format for blank cards. */
export function buildBlankFormatTemplate(format?: CharacterFormat): string {
  return joinContentSections(
    formatSections(format).map((section) => ({
      header: section.name,
      body: "",
      inline: section.inline,
    })),
  );
}

export type CharacterSheetTabProps = {
  editingId: string | null;
  editingIsCcv2: boolean;
  form: CharacterForm;
  setForm: Dispatch<SetStateAction<CharacterForm>>;
  allLibraryTags: string[];
  taxonomyConfig: TagTaxonomyConfig | null;
  presetOptions: Preset[];
  targetFormatId: string | null;
  onTargetFormatChange: (formatId: string) => void;
  targetFormat: CharacterFormat;
  formatAligned: boolean;
  convertLoading: boolean;
  onRequestReformat: (currentContent: string) => void;
  onOpenEditTagsModal: () => void;
};

export function CharacterSheetTab({
  editingId,
  editingIsCcv2,
  form,
  setForm,
  allLibraryTags,
  taxonomyConfig,
  presetOptions,
  targetFormatId,
  onTargetFormatChange,
  targetFormat,
  formatAligned,
  convertLoading,
  onRequestReformat,
  onOpenEditTagsModal,
}: CharacterSheetTabProps) {
  const showFormatToolbar =
    presetOptions.length > 0 || (!editingIsCcv2 && editingId && !formatAligned);

  const aiTagsButton = !editingIsCcv2 ? (
    <Button
      type="button"
      variant="ai"
      size="xs"
      onClick={onOpenEditTagsModal}
      leftIcon={<Icon name="Sparkles" size={13} />}
      title="Open Edit Tags & AI Tag Suggestions modal"
    >
      Edit Tags by AI
    </Button>
  ) : undefined;

  const showInsertTemplatePill = !editingIsCcv2 && !form.content.trim();
  const contentInputId = "character-sheet-content";

  return (
    <Stack direction="column" align="stretch" gap="md" fullWidth>
      {showFormatToolbar ? (
        <Stack
          direction="row"
          align="center"
          justify="between"
          gap="xs"
          wrap
          fullWidth
        >
          <Stack direction="row" align="center" gap="xs" wrap>
            {presetOptions.length > 0 ? (
              <SimpleSelect<string>
                size="sm"
                value={targetFormatId ?? (presetOptions[0]?.id || "")}
                onChange={onTargetFormatChange}
                aria-label="Target Character Format"
                options={presetOptions.map((p) => ({
                  value: p.id,
                  label: `Format: ${p.name}`,
                }))}
              />
            ) : null}

            {!editingIsCcv2 && editingId && !formatAligned ? (
              <Button
                type="button"
                variant="ai"
                size="sm"
                onClick={() => onRequestReformat(form.content)}
                disabled={convertLoading}
                title="Restructure this sheet to match the selected format, with a preview before applying"
                leftIcon={
                  <Icon name="Sparkles" size={14} pulse={convertLoading} />
                }
              >
                {convertLoading
                  ? "Updating…"
                  : "Update into Newer Format with AI"}
              </Button>
            ) : null}
          </Stack>
        </Stack>
      ) : null}

      <TextArea
        label={
          <Stack direction="row" align="center" gap="xs">
            <span>Creator&apos;s Notes</span>
            {editingIsCcv2 ? (
              <Badge variant="outline" size="xs" pill>
                Read-only CCv2 sheet
              </Badge>
            ) : null}
          </Stack>
        }
        rows={2}
        autoGrow
        shrinkToContent
        minHeight="3.5rem"
        value={form.creatorNotes}
        onChange={(e) =>
          setForm((f) => ({
            ...f,
            creatorNotes: e.target.value,
          }))
        }
        placeholder="Optional notes from the creator (e.g. usage guidelines, character background, tags)..."
        disabled={editingIsCcv2}
      />

      <TagInput
        label="Tags"
        headerAction={aiTagsButton}
        value={form.tags}
        onChange={(tags) => setForm((f) => ({ ...f, tags }))}
        suggestions={allLibraryTags}
        sortOnChange
        chipSize="md"
        disabled={editingIsCcv2}
        userConfig={taxonomyConfig}
        placeholder="Add tags (e.g. species:elf, rating:sfw)…"
      />

      <TextArea
        id={contentInputId}
        label={
          <Stack direction="row" align="center" gap="xs">
            <span>Content (full character sheet)</span>
            {editingIsCcv2 ? (
              <Badge variant="outline" size="xs" pill>
                Read-only CCv2 sheet
              </Badge>
            ) : null}
          </Stack>
        }
        headerAction={
          showInsertTemplatePill ? (
            <Button
              type="button"
              variant="secondary"
              size="xs"
              onClick={() =>
                setForm((f) => ({
                  ...f,
                  content: buildBlankFormatTemplate(targetFormat),
                }))
              }
              title="Insert section headers from the active character format"
            >
              + Insert format template
            </Button>
          ) : undefined
        }
        rows={4}
        autoGrow
        shrinkToContent
        minHeight="6rem"
        value={form.content}
        onChange={(e) =>
          setForm((f) => ({
            ...f,
            content: e.target.value,
          }))
        }
        placeholder={CHARACTER_SHEET_EXAMPLE}
        disabled={editingIsCcv2}
      />
    </Stack>
  );
}
