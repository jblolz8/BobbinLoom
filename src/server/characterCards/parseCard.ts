import type { RawCharacterBook } from "../../engine/ccv2Interop";
import { extractCharaPayload, PNG_SIG, parseCharaJsonPayload } from "./pngText";

export interface ParsedCard {
  name: string;
  description: string;
  personality: string;
  mesExample?: string;
  firstMes?: string;
  alternateGreetings?: string[];
  scenario: string;
  creator: string;
  creatorNotes: string;
  tags: string[];
  characterVersion: string;
  characterBook?: RawCharacterBook;
}
/** Parse a CCv2/CCv3/V1 card from raw bytes. Throws Error with a readable message on failure.
 *  Security invariant: `system_prompt` and `post_history_instructions` are deliberately never extracted. */
export function parseCard(fileName: string, bytes: Buffer): ParsedCard {
  const isPng = bytes.length >= 8 && bytes.subarray(0, 8).equals(PNG_SIG);
  let raw: unknown;
  if (isPng) {
    const payload = extractCharaPayload(bytes);
    if (!payload)
      throw new Error(
        "PNG has no embedded `chara` card data (or is not a valid PNG).",
      );
    // Real CCv2/CCv3 cards base64-encode the card JSON inside the `ccv3`/`chara` chunk.
    // Try base64 first, then fall back to raw JSON for non-conforming cards.
    raw = parseCharaJsonPayload(payload);
    if (raw === undefined) throw new Error("Card data is not valid JSON.");
  } else {
    try {
      raw = JSON.parse(bytes.toString("utf8"));
    } catch {
      throw new Error("Card data is not valid JSON.");
    }
  }
  if (typeof raw !== "object" || raw === null) {
    throw new Error("Card JSON has no `data` object.");
  }
  const spec = (raw as { spec?: string }).spec;
  let data: Record<string, unknown>;

  if (spec !== undefined) {
    // Spec'd card: V2/V3 nest fields under `data`.
    const nested = (raw as { data?: unknown }).data;
    if (!nested || typeof nested !== "object") {
      throw new Error("Card JSON has no `data` object.");
    }
    if (spec !== "chara_card_v2" && spec !== "chara_card_v3") {
      throw new Error(
        `Unsupported card spec "${String(spec)}" — expected chara_card_v2.`,
      );
    }
    data = nested as Record<string, unknown>;
  } else {
    // V1 (TavernAI / pygmalion-era) card: flat object, no `spec`, no `data`
    // wrapper. The top-level object IS the field map (matches SillyTavern's
    // `jsonData.spec === undefined` → v1 import gate).
    data = raw as Record<string, unknown>;
  }

  const str = (v: unknown): string => (typeof v === "string" ? v : "");
  const name = str(data.name).trim();
  if (!name) throw new Error("Card has no name.");

  // V1 used `creatorcomment` before `creator_notes` was standardized.
  const creatorNotes =
    str(data.creator_notes) ||
    str((data as { creatorcomment?: unknown }).creatorcomment);

  // V1 allowed tags as a comma-separated string; V2/V3 use an array.
  const rawTags = data.tags;
  const tags = Array.isArray(rawTags)
    ? rawTags.filter((t): t is string => typeof t === "string")
    : typeof rawTags === "string"
      ? rawTags
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean)
      : [];

  const rawAlts = data.alternate_greetings;
  const alternateGreetings = Array.isArray(rawAlts)
    ? rawAlts
        .filter((g): g is string => typeof g === "string")
        .map((g) => g.trim())
        .filter(Boolean)
    : [];

  const rawBook = data.character_book;
  const characterBook: RawCharacterBook | undefined =
    rawBook && typeof rawBook === "object" && !Array.isArray(rawBook)
      ? (rawBook as RawCharacterBook)
      : undefined;

  return {
    name,
    description: str(data.description),
    personality: str(data.personality),
    mesExample: str(data.mes_example),
    firstMes: str(data.first_mes),
    alternateGreetings,
    scenario: str(data.scenario),
    creator: str(data.creator),
    creatorNotes,
    tags,
    characterVersion: str(data.character_version).trim(),
    ...(characterBook ? { characterBook } : {}),
  };
}
