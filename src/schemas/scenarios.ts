import { z } from "zod";

/**
 * Reusable worldbuilding, premise, and rules card (ADR-0004).
 * All optional interop & cover fields intentionally omit `.default()` so typed
 * literals and legacy/minimal records parse cleanly without Zod default traps.
 */
export const ScenarioCardSchema = z.object({
  id: z.string(),
  name: z.string(),
  summary: z.string().optional(),
  content: z.string(),
  tags: z.array(z.string()),
  creator: z.string().optional(),
  creatorNotes: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
  // Native & CCv2/CCv3 interop fields (optional, no `.default()` traps)
  spec: z.literal("bobbinloom_scenario").optional(),
  specVersion: z.string().optional(),
  cardVersion: z.string().optional(),
  firstMes: z.string().optional(),
  alternateGreetings: z.array(z.string()).optional(),
  linkedLorebookIds: z.array(z.string()).optional(),
  // Original CCv2/CCv3 backup fields for Brainstorm reference & compatibility export
  ccv2Content: z.string().optional(),
  ccv2Scenario: z.string().optional(),
  ccv2Personality: z.string().optional(),
  ccv2MesExample: z.string().optional(),
  ccv2CreatorNotes: z.string().optional(),
  ccv2Tags: z.array(z.string()).optional(),
  // Cover art bookkeeping (matching CharacterTemplateSchema conventions)
  customPortrait: z.string().optional(),
  profileImage: z.string().optional(),
  avatarUpdatedAt: z.number().optional(),
});
export type ScenarioCard = z.infer<typeof ScenarioCardSchema>;
