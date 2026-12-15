import { readFileSync } from "node:fs";
import { buildCcv2CardPayload } from "../../engine/ccv2Interop";
import { displayTitle } from "../../engine/characterCards";
import { sanitizeFilenameSlug } from "../../engine/promptEditorState";
import type { LorebookFile } from "../../schemas";
import { loadSharp, transcodeToPng } from "../imageTranscode";
import {
  CHARACTERS_DIR,
  getCharacterAvatarPath,
  getCharacterTemplate,
  getLorebook,
  LOREBOOKS_DIR,
} from "../store";
import { encodePngCharaChunk, PNG_SIG } from "./pngText";

export type ExportCcv2Options = {
  format: "png" | "json";
  includeLorebooks?: boolean;
};

export type ExportedCcv2Card = {
  buffer: Buffer;
  mimeType: "image/png" | "application/json";
  fileName: string;
  actualFormat: "png" | "json";
};

async function createMinimalPlaceholderPng(): Promise<Buffer> {
  const sharp = loadSharp();
  return sharp({
    create: {
      width: 400,
      height: 600,
      channels: 4,
      background: { r: 26, g: 34, b: 52, alpha: 1 },
    },
  })
    .png()
    .toBuffer();
}

async function resolveCardPngImage(
  id: string,
  charactersDir: string,
): Promise<Buffer> {
  const portraitPath = getCharacterAvatarPath(id, "portrait", charactersDir);
  if (portraitPath) {
    const rawBytes = readFileSync(portraitPath);
    if (rawBytes.length >= 8 && rawBytes.subarray(0, 8).equals(PNG_SIG)) {
      return rawBytes;
    }
    return transcodeToPng(rawBytes);
  }
  return createMinimalPlaceholderPng();
}

/**
 * Export any character card (BobbinLoom-native, converted, or CCv2) as a
 * standard `chara_card_v2` `.png` or `.json` file.
 */
export async function exportCharacterCcv2(
  id: string,
  options: ExportCcv2Options,
  dirs?: { charactersDir?: string; lorebooksDir?: string },
): Promise<ExportedCcv2Card | null> {
  const charactersDir = dirs?.charactersDir ?? CHARACTERS_DIR;
  const lorebooksDir = dirs?.lorebooksDir ?? LOREBOOKS_DIR;
  const record = getCharacterTemplate(id, charactersDir);
  if (!record) return null;

  const includeLorebooks = options.includeLorebooks !== false;
  const linkedLorebooks: LorebookFile[] = [];
  if (includeLorebooks && record.linkedLorebookIds?.length) {
    for (const lbId of record.linkedLorebookIds) {
      const lb = getLorebook(lbId, lorebooksDir);
      if (lb) linkedLorebooks.push(lb);
    }
  }

  const payload = buildCcv2CardPayload(record, {
    lorebooks: linkedLorebooks,
  });
  const slug = sanitizeFilenameSlug(displayTitle(record), "character");

  if (options.format === "json") {
    return {
      buffer: Buffer.from(JSON.stringify(payload, null, 2), "utf8"),
      mimeType: "application/json",
      fileName: `${slug}.ccv2.json`,
      actualFormat: "json",
    };
  }

  const pngBase = await resolveCardPngImage(id, charactersDir);
  const encoded = encodePngCharaChunk(pngBase, JSON.stringify(payload));
  return {
    buffer: encoded,
    mimeType: "image/png",
    fileName: `${slug}.ccv2.png`,
    actualFormat: "png",
  };
}
