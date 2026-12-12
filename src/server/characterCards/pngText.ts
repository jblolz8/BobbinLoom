import { inflateSync } from "node:zlib";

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

/** Extract the base64 JSON payload stored under the `chara` keyword in a PNG's
 *  tEXt (or iTXt) chunk. Returns null when the PNG is invalid or has no card. */
export function extractCharaPayload(png: Buffer): string | null {
  if (png.length < 8 || !png.subarray(0, 8).equals(PNG_SIG)) return null;
  let offset = 8;
  while (offset + 8 <= png.length) {
    const len = png.readUInt32BE(offset);
    const type = png.toString("ascii", offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + len;
    if (dataEnd + 4 > png.length) return null; // truncated
    if (type === "IEND") return null;
    if (type === "tEXt" || type === "iTXt") {
      const data = png.subarray(dataStart, dataEnd);
      const nul = data.indexOf(0);
      if (nul > 0 && data.toString("latin1", 0, nul) === "chara") {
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
    }
    offset = dataEnd + 4; // skip CRC
  }
  return null;
}
