import type { ScenarioCard } from "../../../../../schemas";
import type { ScenarioCardUpdate } from "../../../../api";
import { arraysEqual } from "../character/characterEditorForm";

export type ScenarioForm = {
  name: string;
  summary: string;
  content: string;
  creator: string;
  creatorNotes: string;
  cardVersion: string;
  tags: string[];
  firstMes: string;
  alternateGreetings: string[];
  linkedLorebookIds: string[];
};

export type ScenarioEditorTab = "content" | "greetings" | "meta" | "diff";

export type ScenarioDirtyFlags = {
  contentDirty: boolean;
  greetingsDirty: boolean;
  metaDirty: boolean;
  isFormDirty: boolean;
};

export function blankScenarioForm(): ScenarioForm {
  return {
    name: "",
    summary: "",
    content: "",
    creator: "",
    creatorNotes: "",
    cardVersion: "",
    tags: [],
    firstMes: "",
    alternateGreetings: [],
    linkedLorebookIds: [],
  };
}

export function scenarioToForm(card: ScenarioCard): ScenarioForm {
  return {
    name: card.name,
    summary: card.summary ?? "",
    content: card.content ?? "",
    creator: card.creator ?? "",
    creatorNotes: card.creatorNotes ?? "",
    cardVersion: card.cardVersion ?? "",
    tags: [...(card.tags ?? [])],
    firstMes: card.firstMes ?? "",
    alternateGreetings: [...(card.alternateGreetings ?? [])],
    linkedLorebookIds: [...(card.linkedLorebookIds ?? [])],
  };
}

export function scenarioFormToUpdate(form: ScenarioForm): ScenarioCardUpdate {
  return {
    name: form.name.trim(),
    summary: form.summary.trim(),
    content: form.content,
    creator: form.creator.trim(),
    creatorNotes: form.creatorNotes,
    cardVersion: form.cardVersion.trim(),
    tags: form.tags,
    firstMes: form.firstMes,
    alternateGreetings: form.alternateGreetings
      .map((g) => g.trim())
      .filter(Boolean),
    linkedLorebookIds: Array.from(
      new Set(form.linkedLorebookIds.map((id) => id.trim()).filter(Boolean)),
    ),
  };
}

export function buildScenarioSyncSignature(card: ScenarioCard | null): string {
  return card
    ? JSON.stringify([
        card.id,
        card.name,
        card.summary ?? "",
        card.content,
        card.creator ?? "",
        card.creatorNotes ?? "",
        card.cardVersion ?? "",
        card.tags ?? [],
        card.firstMes ?? "",
        card.alternateGreetings ?? [],
        card.linkedLorebookIds ?? [],
        card.customPortrait ?? "",
        card.avatarUpdatedAt ?? 0,
        card.updatedAt ?? "",
      ])
    : "new";
}

export function reconcileExternalScenarioForm(
  prev: ScenarioForm,
  prevInit: ScenarioForm,
  next: ScenarioForm,
): ScenarioForm {
  return {
    name: prev.name !== prevInit.name ? prev.name : next.name,
    summary: prev.summary !== prevInit.summary ? prev.summary : next.summary,
    content:
      prev.content !== prevInit.content && next.content === prevInit.content
        ? prev.content
        : next.content,
    creator: prev.creator !== prevInit.creator ? prev.creator : next.creator,
    creatorNotes:
      prev.creatorNotes !== prevInit.creatorNotes
        ? prev.creatorNotes
        : next.creatorNotes,
    cardVersion:
      prev.cardVersion !== prevInit.cardVersion
        ? prev.cardVersion
        : next.cardVersion,
    tags: !arraysEqual(prev.tags, prevInit.tags) ? prev.tags : next.tags,
    firstMes:
      prev.firstMes !== prevInit.firstMes ? prev.firstMes : next.firstMes,
    alternateGreetings: !arraysEqual(
      prev.alternateGreetings,
      prevInit.alternateGreetings,
    )
      ? prev.alternateGreetings
      : next.alternateGreetings,
    linkedLorebookIds: !arraysEqual(
      prev.linkedLorebookIds,
      prevInit.linkedLorebookIds,
    )
      ? prev.linkedLorebookIds
      : next.linkedLorebookIds,
  };
}

export function getScenarioDirtyFlags(
  form: ScenarioForm,
  initialForm: ScenarioForm,
): ScenarioDirtyFlags {
  const contentDirty =
    form.name !== initialForm.name ||
    form.summary !== initialForm.summary ||
    form.content !== initialForm.content ||
    form.creator !== initialForm.creator ||
    form.creatorNotes !== initialForm.creatorNotes ||
    !arraysEqual(form.tags, initialForm.tags);

  const greetingsDirty =
    form.firstMes !== initialForm.firstMes ||
    !arraysEqual(form.alternateGreetings, initialForm.alternateGreetings) ||
    !arraysEqual(form.linkedLorebookIds, initialForm.linkedLorebookIds);

  const metaDirty = form.cardVersion !== initialForm.cardVersion;

  return {
    contentDirty,
    greetingsDirty,
    metaDirty,
    isFormDirty: contentDirty || greetingsDirty || metaDirty,
  };
}

export function hasScenarioOriginalCcv2(
  card: ScenarioCard | null | undefined,
): boolean {
  if (!card) return false;
  return Boolean(
    card.ccv2Content?.trim() ||
      card.ccv2Scenario?.trim() ||
      card.ccv2Personality?.trim() ||
      card.ccv2MesExample?.trim() ||
      card.ccv2CreatorNotes?.trim() ||
      (card.ccv2Tags && card.ccv2Tags.length > 0),
  );
}

/** Rough token estimate matching server prompt builder (`Math.ceil(chars / 4)`). */
export function estimateScenarioTokens(content: string): number {
  const trimmedLen = content.trim().length;
  if (trimmedLen === 0) return 0;
  return Math.ceil(trimmedLen / 4);
}
