import { describe, expect, it } from "vitest";
import {
  assertSafeZipEntryName,
  decodeZip,
  encodeZip,
  isZipBuffer,
  type ZipDecodeLimits,
  type ZipWriteEntry,
} from "../src/server/playthroughArchive/zip";

describe("playthroughArchive ZIP boundary & security limits", () => {
  it("handles empty archives, exact maxEntries/maxUncompressedBytes limits, valid vs truncated trailing comments, and degenerate entry names", () => {
    const empty = encodeZip([]);
    expect(empty.length).toBe(22);
    expect(empty.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    expect(isZipBuffer(empty)).toBe(true);
    expect(decodeZip(empty).size).toBe(0);

    const threeEntries: ZipWriteEntry[] = [
      { name: "one.txt", data: Buffer.from("1") },
      { name: "two.txt", data: Buffer.from("22") },
      { name: "three.txt", data: Buffer.from("333") },
    ];
    const threeEntryZip = encodeZip(threeEntries);
    const exactEntryLimit: ZipDecodeLimits = { maxEntries: 3 };
    expect(decodeZip(threeEntryZip, exactEntryLimit).size).toBe(3);
    expect(() => decodeZip(threeEntryZip, { maxEntries: 2 })).toThrow(
      /too many entries/i,
    );

    const payload64 = Buffer.alloc(64, 0x61);
    const payload64Zip = encodeZip([{ name: "exact64.txt", data: payload64 }]);
    const exactSizeLimit: ZipDecodeLimits = { maxUncompressedBytes: 64 };
    const decoded64 = decodeZip(payload64Zip, exactSizeLimit);
    expect(decoded64.get("exact64.txt")).toEqual(payload64);
    expect(() =>
      decodeZip(payload64Zip, { maxUncompressedBytes: 63 }),
    ).toThrow(/exceeds limit/i);

    const commentBase = encodeZip([
      { name: "note.txt", data: Buffer.from("hi") },
    ]);
    const { eocdOffset } = locateZipOffsets(commentBase);
    const withComment = Buffer.concat([commentBase, Buffer.from("hello")]);
    withComment.writeUInt16LE(5, eocdOffset + 20);
    expect(decodeZip(withComment).get("note.txt")).toEqual(Buffer.from("hi"));

    const truncatedComment = withComment.subarray(0, withComment.length - 1);
    expect(() => decodeZip(truncatedComment)).toThrow(
      /missing End of Central Directory/i,
    );

    expect(() => assertSafeZipEntryName("")).toThrow(
      /Invalid archive entry name/i,
    );
    expect(() => assertSafeZipEntryName("..")).toThrow(/Path traversal/i);
  });

  it("rejects truncated buffers, encrypted entries, ZIP64 sentinels, unsupported methods, and out-of-bounds local headers", () => {
    expect(() => decodeZip(Buffer.alloc(0))).toThrow(
      /truncated or not a valid ZIP/i,
    );
    expect(() => decodeZip(Buffer.alloc(21))).toThrow(
      /truncated or not a valid ZIP/i,
    );

    const baseZip = encodeZip([
      { name: "entry.txt", data: Buffer.from("payload"), compress: false },
    ]);
    const { eocdOffset, centralDirOffset, cdOffsets } =
      locateZipOffsets(baseZip);
    const cdOffset = cdOffsets[0];

    const encryptedZip = withPatchedZip(baseZip, (copy) => {
      copy.writeUInt16LE(copy.readUInt16LE(cdOffset + 8) | 0x0001, cdOffset + 8);
    });
    expect(() => decodeZip(encryptedZip)).toThrow(/Encrypted ZIP/i);

    const zip64EntriesZip = withPatchedZip(baseZip, (copy) => {
      copy.writeUInt16LE(0xffff, eocdOffset + 10);
    });
    expect(() => decodeZip(zip64EntriesZip)).toThrow(/ZIP64/i);

    const zip64CdSizeZip = withPatchedZip(baseZip, (copy) => {
      copy.writeUInt32LE(0xffffffff, eocdOffset + 12);
    });
    expect(() => decodeZip(zip64CdSizeZip)).toThrow(/ZIP64/i);

    const zip64CdOffsetZip = withPatchedZip(baseZip, (copy) => {
      copy.writeUInt32LE(0xffffffff, eocdOffset + 16);
    });
    expect(() => decodeZip(zip64CdOffsetZip)).toThrow(/ZIP64/i);

    const unsupportedMethodZip = withPatchedZip(baseZip, (copy) => {
      copy.writeUInt16LE(99, cdOffset + 10);
    });
    expect(() => decodeZip(unsupportedMethodZip)).toThrow(
      /Unsupported ZIP compression method \(99\)/i,
    );

    const outOfBoundsLocalHeaderZip = withPatchedZip(baseZip, (copy) => {
      copy.writeUInt32LE(centralDirOffset, cdOffset + 42);
    });
    expect(() => decodeZip(outOfBoundsLocalHeaderZip)).toThrow(
      /local header out of bounds/i,
    );
  });

  it("enforces DEFAULT_MAX_ENTRIES = 2000 boundary and ignores embedded PK\\x05\\x06 payloads", () => {
    const entries2001 = buildStoreEntries(2001);
    const zip1999 = encodeZip(entries2001.slice(0, 1999));
    const zip2000 = encodeZip(entries2001.slice(0, 2000));
    const zip2001 = encodeZip(entries2001);

    expect(decodeZip(zip1999).size).toBe(1999);
    const decoded2000 = decodeZip(zip2000);
    expect(decoded2000.size).toBe(2000);
    expect(decoded2000.get("e0.bin")).toEqual(Buffer.from([0]));
    expect(decoded2000.get("e1999.bin")).toEqual(Buffer.from([1999 & 0xff]));

    expect(() => decodeZip(zip2001)).toThrow(
      /too many entries \(2001 > limit 2000\)/i,
    );
    expect(decodeZip(zip2001, { maxEntries: 2001 }).size).toBe(2001);

    const fakeEocd = Buffer.from([
      0x50, 0x4b, 0x05, 0x06, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
      0,
    ]);
    const payloadWithPrefixAndSuffix = Buffer.concat([
      Buffer.from("head-"),
      fakeEocd,
      Buffer.from("-tail"),
    ]);
    const embeddedEocdZip = encodeZip([
      { name: "fake-eocd-1.bin", data: fakeEocd, compress: false },
      {
        name: "fake-eocd-2.bin",
        data: payloadWithPrefixAndSuffix,
        compress: false,
      },
    ]);

    const decodedEmbedded = decodeZip(embeddedEocdZip);
    expect(decodedEmbedded.size).toBe(2);
    expect(decodedEmbedded.get("fake-eocd-1.bin")).toEqual(fakeEocd);
    expect(decodedEmbedded.get("fake-eocd-2.bin")).toEqual(
      payloadWithPrefixAndSuffix,
    );
  });

  it("enforces multi-entry decompression budgets (including Pass 2 CD-spoofed DEFLATE) and the exact 65535-byte EOCD comment scan horizon", () => {
    const chunkPayload = Buffer.from("A".repeat(256));
    const entries16: ZipWriteEntry[] = Array.from({ length: 16 }, (_, i) => ({
      name: `chunk-${i}.txt`,
      data: chunkPayload,
      compress: true,
    }));
    const zip16 = encodeZip(entries16);

    const decoded16 = decodeZip(zip16, { maxUncompressedBytes: 4096 });
    expect(decoded16.size).toBe(16);
    for (let i = 0; i < 16; i++) {
      expect(decoded16.get(`chunk-${i}.txt`)).toEqual(chunkPayload);
    }

    expect(() => decodeZip(zip16, { maxUncompressedBytes: 4095 })).toThrow(
      /exceeds limit/i,
    );

    const { cdOffsets } = locateZipOffsets(zip16);
    const lastCdOffset = cdOffsets[15];
    const spoofedZip = withPatchedZip(zip16, (copy) => {
      copy.writeUInt32LE(1, lastCdOffset + 24);
    });
    expect(() =>
      decodeZip(spoofedZip, { maxUncompressedBytes: 4095 }),
    ).toThrow(/Failed to decompress|Decompressed size mismatch|exceeds limit/i);

    const horizonBase = encodeZip([
      { name: "ok.txt", data: Buffer.from("ok") },
    ]);
    const { eocdOffset } = locateZipOffsets(horizonBase);
    const maxCommentZip = Buffer.concat([
      horizonBase,
      Buffer.alloc(65535, 0x20),
    ]);
    maxCommentZip.writeUInt16LE(65535, eocdOffset + 20);
    expect(decodeZip(maxCommentZip).get("ok.txt")).toEqual(Buffer.from("ok"));

    const overHorizonZip = Buffer.concat([maxCommentZip, Buffer.from([0x20])]);
    expect(() => decodeZip(overHorizonZip)).toThrow(
      /missing End of Central Directory/i,
    );
  });
});

function locateZipOffsets(zip: Buffer): {
  eocdOffset: number;
  centralDirOffset: number;
  cdOffsets: number[];
} {
  const eocdOffset = zip.length - 22;
  const totalEntries = zip.readUInt16LE(eocdOffset + 10);
  const centralDirOffset = zip.readUInt32LE(eocdOffset + 16);
  const cdOffsets: number[] = [];
  let pos = centralDirOffset;
  for (let i = 0; i < totalEntries; i++) {
    cdOffsets.push(pos);
    const nameLen = zip.readUInt16LE(pos + 28);
    const extraLen = zip.readUInt16LE(pos + 30);
    const commentLen = zip.readUInt16LE(pos + 32);
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return { eocdOffset, centralDirOffset, cdOffsets };
}

function withPatchedZip(zip: Buffer, mutate: (copy: Buffer) => void): Buffer {
  const copy = Buffer.from(zip);
  mutate(copy);
  return copy;
}

function buildStoreEntries(count: number): ZipWriteEntry[] {
  return Array.from({ length: count }, (_, i) => ({
    name: `e${i}.bin`,
    data: Buffer.from([i & 0xff]),
    compress: false,
  }));
}
