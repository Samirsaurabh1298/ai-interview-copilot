import { describe, it, expect } from "vitest";
import zlib from "node:zlib";
import { ZipIngestError, ZipIngestService } from "./zip-ingest.js";

describe("Loop 15.1.0 I-4: ZipIngestService Bounded Decompression & Bomb Defense", () => {
  it("I-4: rejects an archive whose real inflated size exceeds the limit even if headers lie", () => {
    const raw = zlib.deflateRawSync(Buffer.alloc(32 * 1024 * 1024)); // 32 MiB of zeros
    const name = Buffer.from("src/index.ts");

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(raw.length, 18);
    lh.writeUInt32LE(1000, 22);
    lh.writeUInt16LE(name.length, 26);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(8, 10);
    cd.writeUInt32LE(raw.length, 20);
    cd.writeUInt32LE(1000, 24);
    cd.writeUInt16LE(name.length, 28);

    const local = Buffer.concat([lh, name, raw]);
    const central = Buffer.concat([cd, name]);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(1, 8);
    eocd.writeUInt16LE(1, 10);
    eocd.writeUInt32LE(central.length, 12);
    eocd.writeUInt32LE(local.length, 16);

    const zip = Buffer.concat([local, central, eocd]);

    const before = process.memoryUsage().rss;
    expect(() => new ZipIngestService().parseAndValidateZip(zip)).toThrow(ZipIngestError);
    expect(process.memoryUsage().rss - before).toBeLessThan(64 * 1024 * 1024);
  });

  it("I-4: rejects an entry whose actual inflated size disagrees with header uncompressedSize (ZIP_SIZE_MISMATCH)", () => {
    const actual = Buffer.from("export const a = 1;\nexport const b = 2;\n", "utf8");
    const raw = zlib.deflateRawSync(actual);
    const name = Buffer.from("src/mismatch.ts");

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(raw.length, 18);
    lh.writeUInt32LE(10, 22); // lied: claims 10 bytes instead of actual.length
    lh.writeUInt16LE(name.length, 26);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(8, 10);
    cd.writeUInt32LE(raw.length, 20);
    cd.writeUInt32LE(10, 24);
    cd.writeUInt16LE(name.length, 28);

    const local = Buffer.concat([lh, name, raw]);
    const central = Buffer.concat([cd, name]);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(1, 8);
    eocd.writeUInt16LE(1, 10);
    eocd.writeUInt32LE(central.length, 12);
    eocd.writeUInt32LE(local.length, 16);

    const zip = Buffer.concat([local, central, eocd]);

    expect(() => new ZipIngestService().parseAndValidateZip(zip)).toThrowError(
      expect.objectContaining({ code: "ZIP_SIZE_MISMATCH" })
    );
  });
});
