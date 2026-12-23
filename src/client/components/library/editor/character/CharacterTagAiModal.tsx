import {
  sortTags,
  type TagTaxonomyConfig,
} from "../../../../../engine/tagTaxonomy";
import { suggestCharacterTags } from "../../../../api";
import {
  EditTagsModal,
  type EditTagsAiContextOption,
} from "../../../common";

export type CharacterTagAiModalProps = {
  entityName: string;
  content: string;
  creatorNotes?: string;
  tags: string[];
  ccv2Content?: string;
  ccv2CreatorNotes?: string;
  scenario?: string;
  originalTags: string[];
  allLibraryTags: string[];
  taxonomyConfig: TagTaxonomyConfig | null;
  busy?: boolean;
  error?: string | null;
  sortOnSave?: boolean;
  onSaveTags: (tags: string[]) => void;
  onClose: () => void;
};

export function CharacterTagAiModal({
  entityName,
  content,
  creatorNotes = "",
  tags,
  ccv2Content,
  ccv2CreatorNotes,
  scenario,
  originalTags,
  allLibraryTags,
  taxonomyConfig,
  busy = false,
  error = null,
  sortOnSave = true,
  onSaveTags,
  onClose,
}: CharacterTagAiModalProps) {
  const trimmedContent = content.trim();
  const trimmedNotes = creatorNotes.trim();
  const hasOriginalSheetOrScenario = Boolean(
    (ccv2Content?.trim() && ccv2Content.trim() !== trimmedContent) ||
      scenario?.trim(),
  );

  const contextOptions: EditTagsAiContextOption[] = [
    {
      id: "content",
      icon: "FileText",
      title: "Character Sheet / Description",
      description:
        "Personality, appearance, background, and traits from the character sheet.",
      defaultChecked: true,
    },
    {
      id: "creatorNotes",
      icon: "MessageSquare",
      title: "Creator's Notes / Comment",
      description: "Author commentary, backstory notes, and usage context.",
      defaultChecked: Boolean(trimmedNotes || ccv2CreatorNotes?.trim()),
    },
    ...(hasOriginalSheetOrScenario
      ? [
          {
            id: "originalCard",
            icon: "BookOpen" as const,
            title: "Original CCv2 Sheet & Scenario",
            description:
              "Include the raw imported CCv2 description and scenario text.",
            defaultChecked: true,
          },
        ]
      : []),
    ...(originalTags.length > 0
      ? [
          {
            id: "originalTags",
            icon: "Tag" as const,
            title: "Original CCv2 Tags",
            description:
              "Include the card's original imported CCv2 tags on the Edit Tags with AI prompt.",
            defaultChecked: true,
          },
        ]
      : []),
  ];

  const resolvedName = entityName.trim() || "New Character";

  return (
    <EditTagsModal
      entityName={resolvedName}
      taxonomy="character"
      userConfig={taxonomyConfig}
      initialTags={tags}
      originalTags={originalTags.length > 0 ? originalTags : undefined}
      restoreOriginalLabel="Restore CCv2 Tags"
      libraryTags={allLibraryTags}
      busy={busy}
      error={error}
      contextOptions={contextOptions}
      onSuggestAiTags={async ({
        providerId,
        currentTags,
        guidance,
        selectedContext,
        signal,
      }) => {
        const contentParts: string[] = [];
        if (selectedContext.content ?? true) {
          if (trimmedContent) {
            contentParts.push(trimmedContent);
          }
        }
        if (selectedContext.originalCard) {
          if (ccv2Content?.trim() && ccv2Content.trim() !== trimmedContent) {
            contentParts.push(
              `[Original CCv2 Description]\n${ccv2Content.trim()}`,
            );
          }
          if (scenario?.trim()) {
            contentParts.push(`[Scenario]\n${scenario.trim()}`);
          }
        }
        const effectiveContent = contentParts.join("\n\n");

        const effectiveCreatorNotes = selectedContext.creatorNotes
          ? [
              trimmedNotes,
              ccv2CreatorNotes?.trim() &&
              ccv2CreatorNotes.trim() !== trimmedNotes
                ? `[Original CCv2 Creator Notes]\n${ccv2CreatorNotes.trim()}`
                : undefined,
            ]
              .filter(Boolean)
              .join("\n\n") || undefined
          : undefined;

        const guidanceParts: string[] = [];
        if (guidance?.trim()) {
          guidanceParts.push(guidance.trim());
        }
        if (selectedContext.originalTags && originalTags.length > 0) {
          guidanceParts.push(
            `Original imported CCv2 tags on this card: ${originalTags.join(", ")}. Evaluate which of these original tags (or standardized BobbinLoom equivalents) remain accurate and worth keeping.`,
          );
        }

        const res = await suggestCharacterTags(
          {
            providerId,
            name: entityName.trim() || "Character",
            content: effectiveContent,
            creatorNotes: effectiveCreatorNotes,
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
        onSaveTags(sortOnSave ? sortTags(nextTags, taxonomyConfig) : nextTags);
      }}
      onClose={onClose}
    />
  );
}
