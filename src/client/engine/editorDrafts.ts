import type {
  CharacterInstance,
  ClothingItem,
  PlayerPersona,
  Playthrough,
} from "../../schemas";
import type { CharacterEditPayload } from "../api/characters";

export type EditorStatus = {
  text: string;
  isError: boolean;
};

export type DetailedCharacterEditorForm = {
  name: string;
  storyRole: string;
  summary: string;
  inScene: boolean;
  content: string;
  clothing: ClothingItem[];
  mood: string;
  towardPlayer: string;
  memorySummary: string;
  conditions: string[];
  flags: string[];
};

export function instanceToDetailedCharacterForm(
  char: CharacterInstance,
  playthrough: Playthrough,
  inSceneOverride?: boolean,
): DetailedCharacterEditorForm {
  const tpl = playthrough.characterTemplates.find(
    (t) => t.id === char.templateId,
  );
  const activeInScene =
    inSceneOverride ?? (playthrough.activeCharacters ?? []).includes(char.id);
  return {
    name: char.name,
    storyRole: char.storyRole ?? "",
    summary: tpl?.summary ?? char.description ?? "",
    inScene: activeInScene,
    content: tpl?.content ?? "",
    clothing: [...(char.clothing ?? [])],
    mood: char.mood ?? "",
    towardPlayer: char.towardPlayer ?? "",
    memorySummary: char.memorySummary ?? "",
    conditions: [...(char.conditions ?? [])],
    flags: [...(char.flags ?? [])],
  };
}

/**
 * Convert `DetailedCharacterEditor` form state into the wire `PUT` payload.
 *
 * Emits explicit trimmed strings (including `""`) for optional text fields so
 * clearing a field persists to the server instead of being stripped by
 * `JSON.stringify` as `undefined` (`BUG-060`).
 */
export function detailedCharacterFormToPayload(
  form: DetailedCharacterEditorForm,
  options?: {
    readOnlySheet?: boolean;
    parsedClothing?: ClothingItem[];
  },
): CharacterEditPayload {
  const trimmedName = form.name.trim();
  const trimmedRole = form.storyRole.trim();
  const trimmedSummary = form.summary.trim();
  const trimmedMood = form.mood.trim();
  const trimmedToward = form.towardPlayer.trim();
  const trimmedMemory = form.memorySummary.trim();

  const payload: CharacterEditPayload = {
    name: trimmedName || undefined,
    storyRole: trimmedRole,
    summary: trimmedSummary,
    description: trimmedSummary,
    inScene: form.inScene,
    mood: trimmedMood,
    towardPlayer: trimmedToward,
    memorySummary: trimmedMemory,
    conditions: form.conditions,
    flags: form.flags,
  };

  if (!options?.readOnlySheet) {
    payload.content = form.content;
  }
  if (options?.parsedClothing !== undefined) {
    payload.clothing = options.parsedClothing;
  }

  return payload;
}

/**
 * Produce a clean post-save form baseline matching what was persisted on the
 * server (trimmed scalar fields + newly parsed structured clothing).
 */
export function normalizeDetailedCharacterForm(
  form: DetailedCharacterEditorForm,
  parsedClothing?: ClothingItem[],
): DetailedCharacterEditorForm {
  return {
    ...form,
    name: form.name.trim() || form.name,
    storyRole: form.storyRole.trim(),
    summary: form.summary.trim(),
    mood: form.mood.trim(),
    towardPlayer: form.towardPlayer.trim(),
    memorySummary: form.memorySummary.trim(),
    clothing: parsedClothing ? [...parsedClothing] : [...form.clothing],
    conditions: [...form.conditions],
    flags: [...form.flags],
  };
}

export type PersonaDirtyFields = Pick<
  PlayerPersona,
  "name" | "description" | "bodyType" | "appearance" | "isDefault"
>;

/**
 * True when any editable persona field differs from its baseline (or is
 * populated/toggled while creating a brand-new persona).
 */
export function isPersonaFormDirty(
  form: PersonaDirtyFields,
  initialForm: PersonaDirtyFields,
  clothingText: string,
  initialClothingText: string,
  isNew: boolean,
): boolean {
  if (isNew) {
    return (
      form.name.trim().length > 0 ||
      form.description.trim().length > 0 ||
      form.bodyType.trim().length > 0 ||
      form.appearance.trim().length > 0 ||
      clothingText.trim().length > 0 ||
      Boolean(form.isDefault)
    );
  }
  return (
    form.name.trim() !== initialForm.name.trim() ||
    form.description !== initialForm.description ||
    form.bodyType !== initialForm.bodyType ||
    form.appearance !== initialForm.appearance ||
    clothingText.trim() !== initialClothingText.trim()
  );
}

/**
 * Parse an optional integer seed field (`""` -> `undefined`, `"0"` -> `0`,
 * `"-1"` -> `-1`). Rejects decimals, non-numeric text, and unsafe integers.
 */
export function parseOptionalSeed(raw: string): {
  value: number | undefined;
  error: string | null;
} {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { value: undefined, error: null };
  }
  if (!/^-?\d+$/.test(trimmed)) {
    return {
      value: undefined,
      error: "Seed must be a whole integer (e.g. 0, -1, or 424242).",
    };
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed)) {
    return {
      value: undefined,
      error: "Seed integer is out of supported range.",
    };
  }
  return { value: parsed === 0 ? 0 : parsed, error: null };
}
