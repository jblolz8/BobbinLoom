import { describe, expect, it } from "vitest";
import {
  assertSafeZipEntryName,
  crc32,
  decodeZip,
  encodeZip,
  isZipBuffer,
} from "../src/server/playthroughArchive/zip";

describe("playthroughArchive/zip", () => {
  it("computes standard IEEE 802.3 CRC-32", () => {
    expect(crc32(Buffer.from("123456789", "utf8"))).toBe(0xcbf43926);
    expect(crc32(Buffer.alloc(0))).toBe(0x00000000);
  });

  it("round-trips STORE and DEFLATE entries with UTF-8 filenames", () => {
    const jsonPayload = Buffer.from(
      JSON.stringify({ story: "Café Adventure — ★", repeated: "hello ".repeat(200) }),
      "utf8",
    );
    const binaryPayload = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xde, 0xad, 0xbe, 0xef,
    ]);

    const zip = encodeZip([
      { name: "manifest.json", data: jsonPayload, compress: true },
      { name: "images/café_thumb.png", data: binaryPayload, compress: false },
      { name: "empty.txt", data: Buffer.alloc(0), compress: true },
    ]);

    expect(isZipBuffer(zip)).toBe(true);
    expect(isZipBuffer(Buffer.from('{"id":"play_1"}', "utf8"))).toBe(false);

    const decoded = decodeZip(zip);
    expect(decoded.size).toBe(3);
    expect(decoded.get("manifest.json")?.equals(jsonPayload)).toBe(true);
    expect(decoded.get("images/café_thumb.png")?.equals(binaryPayload)).toBe(true);
    expect(decoded.get("empty.txt")?.length).toBe(0);
  });

  it("detects CRC-32 corruption on decode", () => {
    const zip = encodeZip([
      { name: "data.bin", data: Buffer.from("0123456789abcdef"), compress: false },
    ]);
    // Corrupt one byte inside the stored payload (after 30-byte header + 8-byte filename)
    const tampered = Buffer.from(zip);
    tampered[38] ^= 0xff;
    expect(() => decodeZip(tampered)).toThrow(/CRC-32/i);
  });

  it("rejects zip-slip and unsafe entry names on encode and decode", () => {
    expect(() => assertSafeZipEntryName("../evil.json")).toThrow(/traversal/i);
    expect(() => assertSafeZipEntryName("a/../../evil.json")).toThrow(/traversal/i);
    expect(() => assertSafeZipEntryName("/etc/passwd")).toThrow(/Unsafe/i);
    expect(() => assertSafeZipEntryName("images\\foo.png")).toThrow(/Unsafe/i);
    expect(() => assertSafeZipEntryName("C:foo.png")).toThrow(/Unsafe/i);
    expect(() => assertSafeZipEntryName("bad\0name")).toThrow(/Invalid/i);

    // Craft a ZIP whose central directory filename is rewritten to "../x.json"
    const zip = encodeZip([
      { name: "safe123456", data: Buffer.from("ok"), compress: false },
    ]);
    const evil = Buffer.from(zip);
    const cdSigIdx = evil.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    expect(cdSigIdx).toBeGreaterThan(0);
    evil.write("../x.json!", cdSigIdx + 46, "utf8");
    expect(() => decodeZip(evil)).toThrow(/traversal/i);
  });

  it("rejects UNIX symbolic link entries", () => {
    const zip = encodeZip([
      { name: "link.txt", data: Buffer.from("/etc/passwd"), compress: false },
    ]);
    const withSymlink = Buffer.from(zip);
    const cdSigIdx = withSymlink.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    expect(cdSigIdx).toBeGreaterThan(0);
    // Set UNIX symlink mode (0120777) in upper 16 bits of external attributes (offset 38)
    withSymlink.writeUInt32LE((0o120777 << 16) >>> 0, cdSigIdx + 38);
    expect(() => decodeZip(withSymlink)).toThrow(/Symbolic links/i);
  });

  it("enforces maxEntries and maxUncompressedBytes limits (including zip-bomb detection)", () => {
    const manyZip = encodeZip([
      { name: "a.txt", data: Buffer.from("a") },
      { name: "b.txt", data: Buffer.from("b") },
      { name: "c.txt", data: Buffer.from("c") },
    ]);
    expect(() => decodeZip(manyZip, { maxEntries: 2 })).toThrow(/too many entries/i);

    // Highly compressible payload (64 KiB of zeroes compresses to ~100 bytes)
    const bombPayload = Buffer.alloc(64 * 1024, 0x41);
    const bombZip = encodeZip([{ name: "bomb.json", data: bombPayload, compress: true }]);
    expect(() => decodeZip(bombZip, { maxUncompressedBytes: 1024 })).toThrow(
      /exceeds limit/i,
    );

    // Also spoof declared uncompressedSize down to 16 bytes to verify inflateRawSync maxOutputLength catches it
    const spoofed = Buffer.from(bombZip);
    const cdSigIdx = spoofed.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    spoofed.writeUInt32LE(16, cdSigIdx + 24);
    expect(() => decodeZip(spoofed, { maxUncompressedBytes: 1024 })).toThrow();
  });
});
