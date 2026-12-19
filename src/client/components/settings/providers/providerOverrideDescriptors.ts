import type { AiTaskKey } from "../../../../schemas/settingsDefaults";
import type { ProviderRegistry } from "../../../api";
import type { IconName } from "../../base";

export type AiTaskOverrideDescriptor = {
  key: AiTaskKey;
  icon: IconName;
  label: string;
  ariaLabel: string;
  badgeLabel: string;
  badgeTitle: string;
};

/** Single data-driven source of truth for all 6 AI task provider overrides,
 *  shared between `ProviderOverridesPanel` rows and connection role badges. */
export const AI_TASK_OVERRIDE_DESCRIPTORS: readonly AiTaskOverrideDescriptor[] =
  [
    {
      key: "generation",
      icon: "Sparkles",
      label: "New Story Setup",
      ariaLabel: "New Story Setup Provider",
      badgeLabel: "New Story",
      badgeTitle:
        "Dedicated provider for New Story scenario and opening turn generation",
    },
    {
      key: "chapter",
      icon: "BookOpen",
      label: "Close Chapter & Summary",
      ariaLabel: "Close Chapter Provider",
      badgeLabel: "Close Chapter",
      badgeTitle:
        "Dedicated provider for Close Chapter summaries and opening turns",
    },
    {
      key: "character",
      icon: "UserPlus",
      label: "Character Creator & NPCs",
      ariaLabel: "Character Creator Provider",
      badgeLabel: "Character Creator",
      badgeTitle:
        "Dedicated provider for Character Creator and NPC sheet generation",
    },
    {
      key: "brainstorm",
      icon: "Bot",
      label: "AI Brainstorm Assistant",
      ariaLabel: "AI Brainstorm Assistant Provider",
      badgeLabel: "AI Brainstorm",
      badgeTitle: "Dedicated provider for AI Brainstorm Assistant",
    },
    {
      key: "characterConvert",
      icon: "RefreshCw",
      label: "Character Card Conversion",
      ariaLabel: "Character Card Conversion Provider",
      badgeLabel: "Card Conversion",
      badgeTitle: "Dedicated provider for Character Card Conversion",
    },
    {
      key: "tag",
      icon: "Tag",
      label: "AI Tagging (Playthroughs & Characters)",
      ariaLabel: "AI Tagging Provider",
      badgeLabel: "AI Tagging",
      badgeTitle:
        "Dedicated provider for AI Tagging (Playthroughs & Characters)",
    },
  ];

/** Read a task override id from `taskProviders` with legacy top-level fallback. */
export function getTaskOverrideId(
  registry: ProviderRegistry | null | undefined,
  key: AiTaskKey,
): string {
  if (!registry) return "";
  const fromMap = registry.taskProviders?.[key];
  if (fromMap !== undefined) return fromMap ?? "";
  if (key === "generation") return registry.generationTextProviderId ?? "";
  if (key === "chapter") return registry.chapterTextProviderId ?? "";
  if (key === "character") return registry.characterTextProviderId ?? "";
  if (key === "tag") return registry.tagTextProviderId ?? "";
  return "";
}
