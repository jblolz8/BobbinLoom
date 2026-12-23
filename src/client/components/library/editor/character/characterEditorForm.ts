import type { CharacterTemplate } from "../../../../../schemas";
import type { CharacterTemplateUpdate } from "../../../../api";

export type CharacterForm = {
  name: string;
  title: string;
  creator: string;
  cardVersion: string;
  creatorNotes: string;
  tags: string[];
  content: string;
  personality: string;
  mesExample: string;
  firstMes: string;
  alternateGreetings: string[];
  linkedLorebookIds: string[];
};

export type CharacterEditorTab = "sheet" | "interop" | "meta" | "diff";

export type CharacterDirtyFlags = {
  identityDirty: boolean;
  sheetDirty: boolean;
  interopDirty: boolean;
  metaDirty: boolean;
  isFormDirty: boolean;
};

export function arraysEqual(
  a: readonly string[],
  b: readonly string[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function blankCharacterForm(): CharacterForm {
  return {
    name: "",
    title: "",
    creator: "",
    cardVersion: "",
    creatorNotes: "",
    tags: [],
    content: "",
    personality: "",
    mesExample: "",
    firstMes: "",
    alternateGreetings: [],
    linkedLorebookIds: [],
  };
}

export function templateToCharacterForm(t: CharacterTemplate): CharacterForm {
  const distinctTitle =
    t.title && t.title.trim().toLowerCase() !== t.name.trim().toLowerCase()
      ? t.title.trim()
      : "";
  return {
    name: t.name,
    title: distinctTitle,
    creator: t.creator ?? "",
    cardVersion: t.cardVersion ?? "",
    creatorNotes: t.creatorNotes ?? "",
    tags: [...(t.tags ?? [])],
    content: t.content,
    personality: t.personality ?? "",
    mesExample: t.mesExample ?? "",
    firstMes: t.firstMes ?? "",
    alternateGreetings: [...(t.alternateGreetings ?? [])],
    linkedLorebookIds: [...(t.linkedLorebookIds ?? [])],
  };
}

export function buildTemplateSyncSignature(
  t: CharacterTemplate | null,
): string {
  return t
    ? JSON.stringify([
        t.id,
        t.version,
        t.format ?? "",
        t.content,
        t.creator ?? "",
        t.cardVersion ?? "",
        t.updatedAt ?? "",
        t.personality ?? "",
        t.mesExample ?? "",
        t.firstMes ?? "",
        t.alternateGreetings ?? [],
        t.linkedLorebookIds ?? [],
      ])
    : "new";
}

export function characterFormToUpdate(
  form: CharacterForm,
): CharacterTemplateUpdate {
  const trimmedTitle = form.title.trim();
  const trimmedName = form.name.trim();
  return {
    name: form.name,
    title:
      trimmedTitle && trimmedTitle.toLowerCase() !== trimmedName.toLowerCase()
        ? trimmedTitle
        : "",
    creator: form.creator.trim(),
    cardVersion: form.cardVersion.trim(),
    creatorNotes: form.creatorNotes,
    tags: form.tags,
    content: form.content,
    personality: form.personality,
    mesExample: form.mesExample,
    firstMes: form.firstMes,
    alternateGreetings: form.alternateGreetings
      .map((g) => g.trim())
      .filter(Boolean),
    linkedLorebookIds: Array.from(
      new Set(form.linkedLorebookIds.map((id) => id.trim()).filter(Boolean)),
    ),
  };
}

/**
 * Reconcile an external update for the same character ID (e.g. avatar upload/restore/delete
 * bumping `updatedAt`, or AI Convert/Reformat updating server `content`).
 * Preserves local dirty edits for every field, including `content` when the server's
 * `content` did not change, while still accepting server-side `content` updates.
 */
export function reconcileExternalTemplateForm(
  prev: CharacterForm,
  prevInit: CharacterForm,
  next: CharacterForm,
): CharacterForm {
  return {
    name: prev.name !== prevInit.name ? prev.name : next.name,
    title: prev.title !== prevInit.title ? prev.title : next.title,
    creator: prev.creator !== prevInit.creator ? prev.creator : next.creator,
    cardVersion:
      prev.cardVersion !== prevInit.cardVersion
        ? prev.cardVersion
        : next.cardVersion,
    creatorNotes:
      prev.creatorNotes !== prevInit.creatorNotes
        ? prev.creatorNotes
        : next.creatorNotes,
    content:
      prev.content !== prevInit.content && next.content === prevInit.content
        ? prev.content
        : next.content,
    tags: !arraysEqual(prev.tags, prevInit.tags) ? prev.tags : next.tags,
    personality:
      prev.personality !== prevInit.personality
        ? prev.personality
        : next.personality,
    mesExample:
      prev.mesExample !== prevInit.mesExample
        ? prev.mesExample
        : next.mesExample,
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

export function getCharacterDirtyFlags(
  form: CharacterForm,
  initialForm: CharacterForm,
): CharacterDirtyFlags {
  const identityDirty =
    form.name !== initialForm.name || form.title !== initialForm.title;
  const sheetDirty =
    form.creatorNotes !== initialForm.creatorNotes ||
    form.content !== initialForm.content ||
    !arraysEqual(form.tags, initialForm.tags);
  const interopDirty =
    form.personality !== initialForm.personality ||
    form.mesExample !== initialForm.mesExample ||
    form.firstMes !== initialForm.firstMes ||
    !arraysEqual(form.alternateGreetings, initialForm.alternateGreetings) ||
    !arraysEqual(form.linkedLorebookIds, initialForm.linkedLorebookIds);
  const metaDirty =
    form.creator !== initialForm.creator ||
    form.cardVersion !== initialForm.cardVersion;

  return {
    identityDirty,
    sheetDirty,
    interopDirty,
    metaDirty,
    isFormDirty: identityDirty || sheetDirty || interopDirty || metaDirty,
  };
}
