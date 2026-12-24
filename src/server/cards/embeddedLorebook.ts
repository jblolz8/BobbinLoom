import {
  convertCharacterBookToLorebook,
  type RawCharacterBook,
} from "../../engine/ccv2Interop";
import {
  getLorebook,
  saveLorebook,
  uniqueLorebookId,
} from "../stores/lorebooks";

export interface ImportedCardLorebookInfo {
  id: string;
  name: string;
  entryCount: number;
}

export interface ImportEmbeddedLorebookResult {
  linkedLorebookIds: string[] | undefined;
  importedLorebook?: ImportedCardLorebookInfo;
}

/**
 * Convert and persist an embedded CCv2/CCv3 `character_book` into the Lorebook
 * Library, deduplicating against already-linked lorebooks with the same name.
 * Shared by both Character Card and Scenario Card imports.
 */
export function importEmbeddedCharacterBook(
  rawBook: RawCharacterBook | undefined | null,
  fallbackName: string,
  existingLinkedIds?: readonly string[],
  lorebooksDir?: string,
): ImportEmbeddedLorebookResult {
  let importedLorebook: ImportedCardLorebookInfo | undefined;
  const linkedIds = new Set<string>(existingLinkedIds ?? []);

  if (rawBook) {
    const convertedBook = convertCharacterBookToLorebook(rawBook, fallbackName);
    if (convertedBook) {
      let existingLinkedMatchId: string | undefined;
      if (existingLinkedIds?.length) {
        for (const candidateId of existingLinkedIds) {
          const existingLb = getLorebook(candidateId, lorebooksDir);
          if (existingLb && existingLb.name === convertedBook.lorebook.name) {
            existingLinkedMatchId = candidateId;
            break;
          }
        }
      }
      const lbId =
        existingLinkedMatchId ??
        uniqueLorebookId(convertedBook.lorebook.name, lorebooksDir);
      saveLorebook(lbId, convertedBook.lorebook, lorebooksDir);
      linkedIds.add(lbId);
      importedLorebook = {
        id: lbId,
        name: convertedBook.lorebook.name,
        entryCount: convertedBook.entryCount,
      };
    }
  }

  return {
    linkedLorebookIds: linkedIds.size > 0 ? Array.from(linkedIds) : undefined,
    ...(importedLorebook ? { importedLorebook } : {}),
  };
}
