import { deflateRawSync, inflateRawSync } from "node:zlib";

const LOCAL_HEADER_SIG = 0x04034b50;
const CENTRAL_HEADER_SIG = 0x02014b50;
const EOCD_SIG = 0x06054b50;
const METHOD_STORE = 0;
const METHOD_DEFLATE = 8;
const FLAG_UTF8 = 0x0800;

/** Precomputed 256-entry IEEE 802.3 CRC-32 lookup table (fast on multi-MB archives). */
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export interface ZipWriteEntry {
  name: string;
  data: Buffer;
  /** When false, forces STORE (method 0 — ideal for already-compressed WebP/PNG/JPG).
   *  Defaults to true (DEFLATE method 8 when it actually shrinks the payload). */
  compress?: boolean;
}

export interface ZipDecodeLimits {
  maxEntries?: number;
  maxUncompressedBytes?: number;
}

const DEFAULT_MAX_ENTRIES = 2000;
const DEFAULT_MAX_UNCOMPRESSED_BYTES = 300 * 1024 * 1024;

function dosDateTime(date: Date): { time: number; date: number } {
  const year = Math.max(1980, date.getFullYear());
  const dosTime =
    ((date.getHours() & 0x1f) << 11) |
    ((date.getMinutes() & 0x3f) << 5) |
    ((date.getSeconds() >> 1) & 0x1f);
  const dosDate =
    (((year - 1980) & 0x7f) << 9) |
    (((date.getMonth() + 1) & 0x0f) << 5) |
    (date.getDate() & 0x1f);
  return { time: dosTime, date: dosDate };
}

/** Reject unsafe ZIP entry paths (zip-slip, absolute paths, backslashes, NUL bytes). */
export function assertSafeZipEntryName(name: string): string {
  if (!name || name.includes("\0")) {
    throw new Error("Invalid archive entry name");
  }
  if (name.includes("\\") || name.startsWith("/") || /^[a-zA-Z]:/.test(name)) {
    throw new Error(`Unsafe archive path: ${name}`);
  }
  const segments = name.split("/");
  for (const seg of segments) {
    if (seg === "..") {
      throw new Error(`Path traversal rejected in archive entry: ${name}`);
    }
  }
  return name;
}

/**
 * Pure zero-dependency standard ZIP encoder.
 * Uses STORE (method 0) for binary images and DEFLATE (method 8) for text/JSON.
 */
export function encodeZip(entries: readonly ZipWriteEntry[]): Buffer {
  const { time, date } = dosDateTime(new Date());
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const safeName = assertSafeZipEntryName(entry.name);
    const nameBuf = Buffer.from(safeName, "utf8");
    const raw = entry.data;
    const checksum = crc32(raw);

    let method = METHOD_STORE;
    let body = raw;
    if (entry.compress !== false && raw.length > 0) {
      const deflated = deflateRawSync(raw);
      if (deflated.length < raw.length) {
        method = METHOD_DEFLATE;
        body = deflated;
      }
    }

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(LOCAL_HEADER_SIG, 0);
    localHeader.writeUInt16LE(20, 4); // version needed (2.0)
    localHeader.writeUInt16LE(FLAG_UTF8, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(time, 10);
    localHeader.writeUInt16LE(date, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(body.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28); // extra len

    localParts.push(localHeader, nameBuf, body);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(CENTRAL_HEADER_SIG, 0);
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(FLAG_UTF8, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(time, 12);
    centralHeader.writeUInt16LE(date, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(body.length, 20);
    centralHeader.writeUInt32LE(raw.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30); // extra len
    centralHeader.writeUInt16LE(0, 32); // comment len
    centralHeader.writeUInt16LE(0, 34); // disk start
    centralHeader.writeUInt16LE(0, 36); // internal attrs
    centralHeader.writeUInt32LE(0, 38); // external attrs
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + body.length;
  }

  const centralDirBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(EOCD_SIG, 0);
  eocd.writeUInt16LE(0, 4); // disk number
  eocd.writeUInt16LE(0, 6); // cd start disk
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDirBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20); // comment length

  return Buffer.concat([...localParts, centralDirBuf, eocd]);
}

export function isZipBuffer(buf: Buffer): boolean {
  return (
    buf.length >= 4 &&
    buf[0] === 0x50 &&
    buf[1] === 0x4b &&
    (buf[2] === 0x03 || buf[2] === 0x05) &&
    (buf[3] === 0x04 || buf[3] === 0x06)
  );
}

/**
 * Pure zero-dependency ZIP decoder with Central Directory pre-validation,
 * zip-slip rejection, symlink rejection, CRC-32 verification, and zip-bomb
 * entry/size limits.
 */
export function decodeZip(
  buf: Buffer,
  limits?: ZipDecodeLimits,
): Map<string, Buffer> {
  const maxEntries = limits?.maxEntries ?? DEFAULT_MAX_ENTRIES;
  const maxUncompressedBytes =
    limits?.maxUncompressedBytes ?? DEFAULT_MAX_UNCOMPRESSED_BYTES;

  if (buf.length < 22) {
    throw new Error("Archive is truncated or not a valid ZIP file");
  }

  // Locate End of Central Directory (EOCD) scanning backwards (max 64KB comment).
  const minPos = Math.max(0, buf.length - 65557);
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= minPos; i--) {
    if (buf.readUInt32LE(i) === EOCD_SIG) {
      const commentLen = buf.readUInt16LE(i + 20);
      if (i + 22 + commentLen === buf.length) {
        eocdOffset = i;
        break;
      }
    }
  }
  if (eocdOffset === -1) {
    throw new Error("Invalid ZIP archive: missing End of Central Directory");
  }

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const centralDirSize = buf.readUInt32LE(eocdOffset + 12);
  const centralDirOffset = buf.readUInt32LE(eocdOffset + 16);

  if (
    totalEntries === 0xffff ||
    centralDirSize === 0xffffffff ||
    centralDirOffset === 0xffffffff
  ) {
    throw new Error("ZIP64 archives are not supported");
  }
  if (totalEntries > maxEntries) {
    throw new Error(
      `Archive contains too many entries (${totalEntries} > limit ${maxEntries})`,
    );
  }
  if (centralDirOffset + centralDirSize > eocdOffset) {
    throw new Error("Invalid ZIP archive: central directory out of bounds");
  }

  // Pass 1: Validate all Central Directory headers & enforce size/path limits BEFORE extraction.
  interface ParsedEntryMeta {
    name: string;
    method: number;
    crc: number;
    compressedSize: number;
    uncompressedSize: number;
    localHeaderOffset: number;
    isDirectory: boolean;
  }
  const metas: ParsedEntryMeta[] = [];
  let declaredTotalUncompressed = 0;
  let pos = centralDirOffset;

  for (let i = 0; i < totalEntries; i++) {
    if (pos + 46 > centralDirOffset + centralDirSize) {
      throw new Error("Invalid ZIP archive: truncated central directory entry");
    }
    if (buf.readUInt32LE(pos) !== CENTRAL_HEADER_SIG) {
      throw new Error("Invalid ZIP archive: bad central directory signature");
    }

    const flags = buf.readUInt16LE(pos + 8);
    if ((flags & 0x0001) !== 0) {
      throw new Error("Encrypted ZIP archives are not supported");
    }
    const method = buf.readUInt16LE(pos + 10);
    const crc = buf.readUInt32LE(pos + 16);
    const compressedSize = buf.readUInt32LE(pos + 20);
    const uncompressedSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const externalAttrs = buf.readUInt32LE(pos + 38);
    const localHeaderOffset = buf.readUInt32LE(pos + 42);

    const nameEnd = pos + 46 + nameLen;
    if (nameEnd + extraLen + commentLen > centralDirOffset + centralDirSize) {
      throw new Error("Invalid ZIP archive: entry metadata out of bounds");
    }

    const name = buf.subarray(pos + 46, nameEnd).toString("utf8");
    assertSafeZipEntryName(name);

    // Reject UNIX symlinks (mode 0120000).
    const unixMode = (externalAttrs >>> 16) & 0o170000;
    if (unixMode === 0o120000) {
      throw new Error(`Symbolic links are not allowed in archive: ${name}`);
    }

    if (method !== METHOD_STORE && method !== METHOD_DEFLATE) {
      throw new Error(
        `Unsupported ZIP compression method (${method}) for ${name}`,
      );
    }

    declaredTotalUncompressed += uncompressedSize;
    if (declaredTotalUncompressed > maxUncompressedBytes) {
      throw new Error(
        `Archive uncompressed size exceeds limit (${maxUncompressedBytes} bytes)`,
      );
    }

    metas.push({
      name,
      method,
      crc,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
      isDirectory: name.endsWith("/"),
    });

    pos = nameEnd + extraLen + commentLen;
  }

  // Pass 2: Extract & verify each file entry against real byte bounds and CRC-32.
  const out = new Map<string, Buffer>();
  let actualTotalUncompressed = 0;

  for (const meta of metas) {
    if (meta.isDirectory) continue;

    const lh = meta.localHeaderOffset;
    if (lh + 30 > centralDirOffset) {
      throw new Error(`Invalid ZIP archive: local header out of bounds for ${meta.name}`);
    }
    if (buf.readUInt32LE(lh) !== LOCAL_HEADER_SIG) {
      throw new Error(`Invalid ZIP archive: bad local header signature for ${meta.name}`);
    }

    const localNameLen = buf.readUInt16LE(lh + 26);
    const localExtraLen = buf.readUInt16LE(lh + 28);
    const dataStart = lh + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + meta.compressedSize;
    if (dataEnd > centralDirOffset) {
      throw new Error(`Invalid ZIP archive: entry data out of bounds for ${meta.name}`);
    }

    const compressedSlice = buf.subarray(dataStart, dataEnd);
    let extracted: Buffer;

    if (meta.method === METHOD_STORE) {
      if (compressedSlice.length !== meta.uncompressedSize) {
        throw new Error(`Size mismatch for stored entry ${meta.name}`);
      }
      // Zero-copy read-only view into the archive buffer to avoid doubling peak RAM
      // on large (up to 250 MiB) image-heavy archives.
      extracted = compressedSlice;
    } else {
      const remainingBudget = maxUncompressedBytes - actualTotalUncompressed;
      const maxOutput = Math.min(meta.uncompressedSize + 1, remainingBudget + 1);
      try {
        extracted = inflateRawSync(compressedSlice, {
          maxOutputLength: Math.max(0, maxOutput),
        });
      } catch (err) {
        throw new Error(
          `Failed to decompress archive entry ${meta.name}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      if (extracted.length !== meta.uncompressedSize) {
        throw new Error(
          `Decompressed size mismatch for ${meta.name} (expected ${meta.uncompressedSize}, got ${extracted.length})`,
        );
      }
    }

    actualTotalUncompressed += extracted.length;
    if (actualTotalUncompressed > maxUncompressedBytes) {
      throw new Error(
        `Archive uncompressed size exceeds limit (${maxUncompressedBytes} bytes)`,
      );
    }

    const actualCrc = crc32(extracted);
    if (actualCrc !== meta.crc) {
      throw new Error(
        `CRC-32 checksum mismatch for ${meta.name} (archive may be corrupted)`,
      );
    }

    out.set(meta.name, extracted);
  }

  return out;
}
