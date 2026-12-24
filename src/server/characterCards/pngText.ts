import { inflateSync } from "node:zlib";
import { crc32 } from "../playthroughArchive/zip";

/** PNG signature bytes (0x89 'P' 'N' 'G' CR LF 0x1A LF). Exported for the
 *  import route's PNG/JSON sniffing. */
export const PNG_SIG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);

/** Decode a PNG `chara` payload as JSON — tries standard base64-encoded UTF-8
 *  JSON first, then falls back to raw UTF-8 JSON for non-conforming cards.
 *  Returns `undefined` when neither candidate parses as valid JSON. */
export function parseCharaJsonPayload(payload: string): unknown | undefined {
  const candidates = [Buffer.from(payload, "base64").toString("utf8"), payload];
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate);
    } catch {
      // try next candidate
    }
  }
  return undefined;
}

function decodeTextChunk(type: string, data: Buffer, nul: number): string | null {
  if (type === "tEXt") return data.toString("latin1", nul + 1);
  // iTXt: keyword\0 compressionFlag(1) compressionMethod(1) lang\0 translated\0 text
  let i = nul + 1;
  if (i + 2 > data.length) return null;
  const compressionFlag = data[i];
  const compressionMethod = data[i + 1];
  if (compressionFlag !== 0 && compressionFlag !== 1) return null;
  if (compressionMethod !== 0) return null;
  i += 2;
  const langEnd = data.indexOf(0, i);
  if (langEnd < 0) return null;
  i = langEnd + 1;
  const transEnd = data.indexOf(0, i);
  if (transEnd < 0) return null;
  const textBytes = data.subarray(transEnd + 1);
  if (compressionFlag === 1) {
    try {
      return inflateSync(textBytes).toString("utf8");
    } catch {
      return null;
    }
  }
  return textBytes.toString("utf8");
}

/** Extract the base64 JSON payload stored under the `ccv3` (preferred per CCv3
 *  spec) or `chara` keyword in a PNG's tEXt/iTXt chunks. Returns null when the
 *  PNG is invalid or has no card. */
export function extractCharaPayload(png: Buffer): string | null {
  if (png.length < 8 || !png.subarray(0, 8).equals(PNG_SIG)) return null;
  let ccv3Payload: string | null = null;
  let charaPayload: string | null = null;
  let offset = 8;
  while (offset + 8 <= png.length) {
    const len = png.readUInt32BE(offset);
    const type = png.toString("ascii", offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + len;
    if (dataEnd + 4 > png.length) return null; // truncated
    if (type === "IEND") break;
    if (type === "tEXt" || type === "iTXt") {
      const data = png.subarray(dataStart, dataEnd);
      const nul = data.indexOf(0);
      if (nul > 0) {
        const keyword = data.toString("latin1", 0, nul);
        if (
          keyword === "ccv3" &&
          (ccv3Payload === null || ccv3Payload.trim().length === 0)
        ) {
          const decoded = decodeTextChunk(type, data, nul);
          if (decoded !== null && (ccv3Payload === null || decoded.trim().length > 0)) {
            ccv3Payload = decoded;
          }
        } else if (
          keyword === "chara" &&
          (charaPayload === null || charaPayload.trim().length === 0)
        ) {
          const decoded = decodeTextChunk(type, data, nul);
          if (decoded !== null && (charaPayload === null || decoded.trim().length > 0)) {
            charaPayload = decoded;
          }
        }
      }
    }
    offset = dataEnd + 4; // skip CRC
  }
  if (ccv3Payload && ccv3Payload.trim().length > 0) return ccv3Payload;
  if (charaPayload && charaPayload.trim().length > 0) return charaPayload;
  return ccv3Payload ?? charaPayload;
}

function rebuildPngWithoutCharaChunks(
  pngBytes: Buffer,
  insertBeforeIend?: Buffer,
): Buffer {
  const chunks: Buffer[] = [pngBytes.subarray(0, 8)];
  let offset = 8;
  let inserted = false;
  while (offset + 8 <= pngBytes.length) {
    const len = pngBytes.readUInt32BE(offset);
    const type = pngBytes.toString("ascii", offset + 4, offset + 8);
    const totalChunkLen = 8 + len + 4;
    if (offset + totalChunkLen > pngBytes.length) break;

    if (type === "tEXt" || type === "iTXt") {
      const data = pngBytes.subarray(offset + 8, offset + 8 + len);
      const nul = data.indexOf(0);
      if (nul > 0) {
        const kw = data.toString("latin1", 0, nul);
        if (kw === "chara" || kw === "ccv3") {
          offset += totalChunkLen;
          continue;
        }
      }
    }

    if (insertBeforeIend && type === "IEND" && !inserted) {
      chunks.push(insertBeforeIend);
      inserted = true;
    }
    chunks.push(pngBytes.subarray(offset, offset + totalChunkLen));
    offset += totalChunkLen;
  }

  if (insertBeforeIend && !inserted) {
    chunks.push(insertBeforeIend);
  }
  return Buffer.concat(chunks);
}

/** Strip any `chara` or `ccv3` tEXt/iTXt chunks from a PNG buffer so card metadata
 *  (including excluded `system_prompt` / `post_history_instructions`) never leaks
 *  into stored cover art when image transcoding falls back to raw PNG bytes. */
export function stripPngCharaChunks(pngBytes: Buffer): Buffer {
  if (pngBytes.length < 8 || !pngBytes.subarray(0, 8).equals(PNG_SIG)) {
    return pngBytes;
  }
  return rebuildPngWithoutCharaChunks(pngBytes);
}

/** Inject a `tEXt` chunk (`chara\0<base64>`) immediately before `IEND` in a PNG buffer,
 *  stripping any pre-existing `chara` or `ccv3` tEXt/iTXt chunks so stale card metadata
 *  cannot shadow the newly embedded payload. */
export function encodePngCharaChunk(
  pngBytes: Buffer,
  jsonPayload: string,
): Buffer {
  if (pngBytes.length < 8 || !pngBytes.subarray(0, 8).equals(PNG_SIG)) {
    throw new Error("Invalid PNG buffer");
  }
  const keyword = Buffer.from("chara\0", "latin1");
  const base64Text = Buffer.from(
    Buffer.from(jsonPayload, "utf8").toString("base64"),
    "latin1",
  );
  const chunkData = Buffer.concat([keyword, base64Text]);
  const chunkType = Buffer.from("tEXt", "ascii");
  const chunkLen = Buffer.alloc(4);
  chunkLen.writeUInt32BE(chunkData.length, 0);
  const chunkCrc = Buffer.alloc(4);
  chunkCrc.writeUInt32BE(crc32(Buffer.concat([chunkType, chunkData])), 0);
  const textChunk = Buffer.concat([chunkLen, chunkType, chunkData, chunkCrc]);

  return rebuildPngWithoutCharaChunks(pngBytes, textChunk);
}
