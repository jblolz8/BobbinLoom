import { PNG_SIG, stripPngCharaChunks } from "../characterCards/pngText";
import { loadSharp, transcodeToPng, transcodeToWebp } from "../imageTranscode";

const WEBP_BLOM_FOURCC = "BLOM";

export function isWebpBuffer(bytes: Buffer): boolean {
  return (
    bytes.length >= 12 &&
    bytes.toString("ascii", 0, 4) === "RIFF" &&
    bytes.toString("ascii", 8, 12) === "WEBP"
  );
}

/**
 * Strip any embedded card metadata (`BLOM` WebP chunks or `chara`/`ccv3` PNG chunks)
 * before transcoding/persisting cover images so excluded fields like `system_prompt`
 * can never leak onto disk.
 */
export function stripEmbeddedCardMetadata(buffer: Buffer): Buffer {
  if (isWebpBuffer(buffer)) {
    return extractWebpBlomChunk(buffer).cleanWebpBytes;
  }
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(PNG_SIG)) {
    return stripPngCharaChunks(buffer);
  }
  return buffer;
}

/** Strip any existing `BLOM` chunk from a RIFF WebP buffer and return clean image bytes + extracted JSON string. */
export function extractWebpBlomChunk(webpBytes: Buffer): {
  jsonPayload: string | null;
  cleanWebpBytes: Buffer;
} {
  if (!isWebpBuffer(webpBytes)) {
    return { jsonPayload: null, cleanWebpBytes: webpBytes };
  }

  const keptChunks: Buffer[] = [];
  let foundPayload: string | null = null;
  let foundValidJson = false;
  let sawBlom = false;
  let needsRebuild = false;
  let offset = 12;

  while (offset + 8 <= webpBytes.length) {
    const fourCC = webpBytes.toString("ascii", offset, offset + 4);
    const chunkSize = webpBytes.readUInt32LE(offset + 4);
    const dataStart = offset + 8;
    const dataEnd = dataStart + chunkSize;
    const paddedSize = chunkSize + (chunkSize % 2);
    const nextOffset = dataStart + paddedSize;

    if (dataEnd > webpBytes.length) {
      needsRebuild = true;
      break;
    }

    if (fourCC === WEBP_BLOM_FOURCC) {
      sawBlom = true;
      const raw = webpBytes.subarray(dataStart, dataEnd).toString("utf8");
      if (raw.trim().length > 0) {
        try {
          // Support either raw UTF-8 JSON or base64-encoded JSON
          const decoded = raw.trim().startsWith("{")
            ? raw
            : Buffer.from(raw, "base64").toString("utf8");
          if (decoded.trim().length > 0) {
            let isValidObject = false;
            try {
              const parsed = JSON.parse(decoded) as unknown;
              isValidObject =
                typeof parsed === "object" &&
                parsed !== null &&
                !Array.isArray(parsed);
            } catch {
              isValidObject = false;
            }
            if (isValidObject) {
              foundPayload = decoded;
              foundValidJson = true;
            } else if (!foundValidJson) {
              foundPayload = decoded;
            }
          }
        } catch {
          // Ignore unreadable chunk rather than clobbering a prior valid payload
        }
      }
    } else {
      const sliceEnd = Math.min(nextOffset, webpBytes.length);
      keptChunks.push(webpBytes.subarray(offset, sliceEnd));
      if (sliceEnd < nextOffset) {
        needsRebuild = true;
        keptChunks.push(Buffer.from([0]));
      }
    }

    offset = nextOffset;
  }

  if (offset < webpBytes.length) {
    needsRebuild = true;
  }

  if (!sawBlom && !needsRebuild) {
    return { jsonPayload: null, cleanWebpBytes: webpBytes };
  }

  let bodyLength = 0;
  for (const chunk of keptChunks) {
    bodyLength += chunk.length;
  }
  const header = Buffer.alloc(12);
  header.write("RIFF", 0, 4, "ascii");
  header.writeUInt32LE(4 + bodyLength, 4);
  header.write("WEBP", 8, 4, "ascii");

  return {
    jsonPayload: foundPayload,
    cleanWebpBytes: Buffer.concat([header, ...keptChunks], 12 + bodyLength),
  };
}

/** Append a `BLOM` metadata chunk to a RIFF WebP buffer and update the RIFF container size. */
export function encodeWebpBlomChunk(
  webpBytes: Buffer,
  jsonPayload: string,
): Buffer {
  const { cleanWebpBytes } = extractWebpBlomChunk(webpBytes);
  if (!isWebpBuffer(cleanWebpBytes)) {
    throw new Error("Invalid WebP buffer");
  }

  const payloadBytes = Buffer.from(jsonPayload, "utf8");
  const padByte =
    payloadBytes.length % 2 === 1 ? Buffer.from([0]) : Buffer.alloc(0);
  const chunkHeader = Buffer.alloc(8);
  chunkHeader.write(WEBP_BLOM_FOURCC, 0, 4, "ascii");
  chunkHeader.writeUInt32LE(payloadBytes.length, 4);

  const combined = Buffer.concat([
    cleanWebpBytes,
    chunkHeader,
    payloadBytes,
    padByte,
  ]);
  combined.writeUInt32LE(combined.length - 8, 4);
  return combined;
}

export async function ensurePngBytes(imageBytes: Buffer): Promise<Buffer> {
  if (imageBytes.length >= 8 && imageBytes.subarray(0, 8).equals(PNG_SIG)) {
    return imageBytes;
  }
  return transcodeToPng(imageBytes);
}

export async function ensureWebpBytes(imageBytes: Buffer): Promise<Buffer> {
  if (isWebpBuffer(imageBytes)) {
    return imageBytes;
  }
  const transcoded = await transcodeToWebp(imageBytes, "webp", 90);
  if (isWebpBuffer(transcoded.bytes)) {
    return transcoded.bytes;
  }
  throw new Error("Could not encode portrait image to WebP");
}

export async function createMinimalPlaceholderPng(): Promise<Buffer> {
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
