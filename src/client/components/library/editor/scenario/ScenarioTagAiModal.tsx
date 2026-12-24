import { sortPlaythroughTags } from "../../../../../engine/playthroughTagTaxonomy";
import type { TagTaxonomyConfig } from "../../../../../engine/tagTaxonomy";
import { suggestScenarioTags } from "../../../../api";
import {
  EditTagsModal,
  type EditTagsAiContextOption,
} from "../../../common";

export type ScenarioTagAiModalProps = {
  entityName: string;
  summary?: string;
  content: string;
  creatorNotes?: string;
  tags: string[];
  originalTags: string[];
  allLibraryTags: string[];
  taxonomyConfig: TagTaxonomyConfig | null;
  busy?: boolean;
  error?: string | null;
  sortOnSave?: boolean;
  onSaveTags: (tags: string[]) => void;
  onClose: () => void;
};

export function ScenarioTagAiModal({
  entityName,
  summary = "",
  content,
  creatorNotes = "",
  tags,
  originalTags,
  allLibraryTags,
  taxonomyConfig,
  busy = false,
  error = null,
  sortOnSave = true,
  onSaveTags,
  onClose,
}: ScenarioTagAiModalProps) {
  const trimmedSummary = summary.trim();
  const trimmedContent = content.trim();
  const trimmedNotes = creatorNotes.trim();

  const contextOptions: EditTagsAiContextOption[] = [
    {
      id: "content",
      icon: "FileText",
      title: "Scenario Content",
      description:
        "Worldbuilding, premise, rules, factions, and tone from the Scenario Card body.",
      defaultChecked: true,
    },
    ...(trimmedSummary
      ? [
          {
            id: "summary",
            icon: "AlignLeft" as const,
            title: "Summary Blurb",
            description: "Short gallery summary describing the premise.",
            defaultChecked: true,
          },
        ]
      : []),
    {
      id: "creatorNotes",
      icon: "MessageSquare",
      title: "Creator's Notes",
      description: "Author notes, play advice, and framing guidelines.",
      defaultChecked: Boolean(trimmedNotes),
    },
    ...(originalTags.length > 0
      ? [
          {
            id: "originalTags",
            icon: "Tag" as const,
            title: "Original CCv2 Tags",
            description:
              "Include the card's original imported CCv2 tags as hints.",
            defaultChecked: true,
          },
        ]
      : []),
  ];

  const resolvedName = entityName.trim() || "New Scenario";

  return (
    <EditTagsModal
      entityName={resolvedName}
      taxonomy="playthrough"
      userConfig={taxonomyConfig}
      initialTags={tags}
      originalTags={originalTags.length > 0 ? originalTags : undefined}
      restoreOriginalLabel="Restore CCv2 Tags"
      libraryTags={allLibraryTags}
      busy={busy}
      error={error}
      subtitle="Assign themes, settings, and tropes — these pre-seed new playthroughs using this Scenario."
      aiDescription="Choose which scenario fields the AI should review to suggest canonical Theme, Setting, and Trope tags grounded in your library taxonomy."
      contextOptions={contextOptions}
      onSuggestAiTags={async ({
        providerId,
        currentTags,
        guidance,
        selectedContext,
        signal,
      }) => {
        const guidanceParts: string[] = [];
        if (guidance?.trim()) {
          guidanceParts.push(guidance.trim());
        }
        if (selectedContext.originalTags && originalTags.length > 0) {
          guidanceParts.push(
            `Original imported CCv2 tags on this scenario: ${originalTags.join(", ")}. Evaluate which remain accurate.`,
          );
        }

        const res = await suggestScenarioTags(
          {
            providerId,
            name: entityName.trim() || "Scenario",
            summary: selectedContext.summary ? trimmedSummary : undefined,
            content: (selectedContext.content ?? true) ? trimmedContent : "",
            creatorNotes: selectedContext.creatorNotes
              ? trimmedNotes || undefined
              : undefined,
            currentTags,
            guidance:
              guidanceParts.length > 0 ? guidanceParts.join("\n\n") : undefined,
            libraryTags: allLibraryTags,
          },
          { signal },
        );
        return res.tags;
      }}
      onSave={(nextTags) => {
        onSaveTags(
          sortOnSave ? sortPlaythroughTags(nextTags, taxonomyConfig) : nextTags,
        );
      }}
      onClose={onClose}
    />
  );
}
