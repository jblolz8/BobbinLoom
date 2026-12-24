import type { Dispatch, SetStateAction } from "react";
import { sortPlaythroughTags } from "../../../../../engine/playthroughTagTaxonomy";
import type { TagTaxonomyConfig } from "../../../../../engine/tagTaxonomy";
import {
  Button,
  FormGrid,
  Icon,
  Stack,
  TagInput,
  TextArea,
  TextInput,
} from "../../../base";
import type { ScenarioForm } from "./scenarioEditorForm";

export type ScenarioContentTabProps = {
  form: ScenarioForm;
  setForm: Dispatch<SetStateAction<ScenarioForm>>;
  allLibraryTags: string[];
  taxonomyConfig: TagTaxonomyConfig | null;
  onOpenEditTagsModal: () => void;
};

export function ScenarioContentTab({
  form,
  setForm,
  allLibraryTags,
  taxonomyConfig,
  onOpenEditTagsModal,
}: ScenarioContentTabProps) {
  const aiTagsButton = (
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
  );

  return (
    <Stack direction="column" align="stretch" gap="md" fullWidth>
      <FormGrid cols={2} gap="sm">
        <TextInput
          label="Scenario Name"
          value={form.name}
          placeholder="e.g. Sunken Archive of Glass"
          helperText="Shown in the Scenario Library and expands {{char}} inside Scenario prose and greetings."
          onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
        />
        <TextInput
          label="Creator / Author (Optional)"
          value={form.creator}
          placeholder="e.g. @author or Anonymous"
          helperText="Credit for the original scenario author or worldbuilder."
          onChange={(e) => setForm((f) => ({ ...f, creator: e.target.value }))}
        />
      </FormGrid>

      <TextInput
        label="Summary (Optional)"
        value={form.summary}
        placeholder="One-line premise blurb shown on gallery cards…"
        helperText="Short library description (not injected into the prompt; Scenario Content is the prompt body)."
        onChange={(e) => setForm((f) => ({ ...f, summary: e.target.value }))}
      />

      <TextArea
        label="Scenario Content"
        rows={8}
        autoGrow
        shrinkToContent
        minHeight="10rem"
        value={form.content}
        onChange={(e) => setForm((f) => ({ ...f, content: e.target.value }))}
        placeholder="Describe the world, rules, premise, factions, or tone in freeform Markdown or optional [Section] blocks. Supports {{user}} and {{char}} (resolves to the Scenario Name)…"
      />

      <TagInput
        label="Tags"
        taxonomy="playthrough"
        headerAction={aiTagsButton}
        value={form.tags}
        onChange={(tags) =>
          setForm((f) => ({
            ...f,
            tags: sortPlaythroughTags(tags, taxonomyConfig),
          }))
        }
        suggestions={allLibraryTags}
        chipSize="md"
        userConfig={taxonomyConfig}
        placeholder="Add tags (e.g. theme:fantasy, setting:academy, trope:slow_burn)…"
      />

      <TextArea
        label="Creator's Notes"
        rows={2}
        autoGrow
        shrinkToContent
        minHeight="3.5rem"
        value={form.creatorNotes}
        onChange={(e) =>
          setForm((f) => ({ ...f, creatorNotes: e.target.value }))
        }
        placeholder="Optional author commentary, recommended cast ideas, or play notes (not sent to the AI)…"
      />
    </Stack>
  );
}
