import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { EditorOperationPool } from "./editor-operation-pool.js";
import { prepareDesignEditorSource } from "./editor-source.js";
import { processDesignImage } from "./image-processor.js";

describe("full resolution editor source", () => {
  it("shrinks the oriented original before it enters the scratch editor and rejects stale sizes", async () => {
    const source = await sharp({
      create: { width: 1200, height: 600, channels: 3, background: "white" },
    })
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toBuffer();
    const size = { before: { width: 600, height: 1200 }, after: { width: 100, height: 201 } };
    const output = await prepareDesignEditorSource(source, [], undefined, size);
    expect(output).toMatchObject({ widthPx: 100, heightPx: 201, initialLayerKind: "regular" });
    expect(await sharp(output.bytes).metadata()).toMatchObject(size.after);
    await expect(
      prepareDesignEditorSource(source, [], undefined, {
        ...size,
        before: { width: 601, height: 1200 },
      }),
    ).rejects.toThrow(/尺寸/);
  });
  it("releases shared reservations after denied decode and malformed source", async () => {
    const pool = new EditorOperationPool(() => ({ totalBytes: 10000000, freeBytes: 9000000 }), {
      limitBytes: 10000,
      spareBytes: 100,
    });
    const source = await sharp({
      create: { width: 100, height: 100, channels: 4, background: "white" },
    })
      .png()
      .toBuffer();
    const original = Uint8Array.from(source);
    await expect(prepareDesignEditorSource(source, [], pool)).rejects.toMatchObject({
      code: "EDITOR_RESOURCE_LIMIT",
    });
    expect(pool.reservedBytes).toBe(0);
    expect(Uint8Array.from(source)).toEqual(original);
    await expect(prepareDesignEditorSource(new Uint8Array([1, 2, 3]), [], pool)).rejects.toThrow();
    expect(pool.reservedBytes).toBe(0);
  });
  it("normalizes every EXIF orientation including mirrors exactly once", async () => {
    const raw = Buffer.from(Array.from({ length: 8 * 4 * 3 }, (_, index) => index % 251));
    for (let orientation = 1; orientation <= 8; orientation++) {
      const source = await sharp(raw, { raw: { width: 8, height: 4, channels: 3 } })
        .withMetadata({ orientation })
        .jpeg()
        .toBuffer();
      const original = Buffer.from(source);
      const prepared = await prepareDesignEditorSource(source, []);
      const expected = await sharp(source).rotate().raw().toBuffer({ resolveWithObject: true });
      const actual = await sharp(prepared.bytes).raw().toBuffer({ resolveWithObject: true });
      expect(actual).toEqual(expected);
      expect((await sharp(prepared.bytes).metadata()).orientation).toBeUndefined();
      expect(source).toEqual(original);
    }
  });
  it("replays legacy coordinates without applying source EXIF a second time", async () => {
    const source = await sharp({
      create: { width: 20, height: 10, channels: 3, background: "red" },
    })
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer();
    const operations = [{ kind: "trim" as const, left: 5, top: 2, width: 8, height: 4 }];
    const expected = await processDesignImage(source, operations);
    const prepared = await prepareDesignEditorSource(source, operations);
    expect(prepared.widthPx).toBe(8);
    expect(prepared.heightPx).toBe(4);
    expect(await sharp(prepared.bytes).raw().toBuffer()).toEqual(
      await sharp(expected.bytes).raw().toBuffer(),
    );
  });
  it("keeps full resolution rather than the reduced preview size", async () => {
    const source = await sharp({
      create: { width: 2400, height: 10, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
    })
      .png()
      .toBuffer();
    const prepared = await prepareDesignEditorSource(source, []);
    expect(prepared.widthPx).toBe(2400);
    expect(prepared.initialLayerKind).toBe("regular");
    expect(prepared.mediaType).toBe("image/png");
    expect((await sharp(prepared.bytes).metadata()).hasAlpha).toBe(true);
  });
  it("opens opaque photos unlocked and normalizes grayscale PNG to RGB", async () => {
    const jpeg = await sharp({ create: { width: 4, height: 2, channels: 3, background: "red" } })
      .jpeg()
      .toBuffer();
    expect((await prepareDesignEditorSource(jpeg, [])).initialLayerKind).toBe("regular");
    const gray = await sharp({ create: { width: 4, height: 2, channels: 3, background: "gray" } })
      .greyscale()
      .png()
      .toBuffer();
    const prepared = await prepareDesignEditorSource(gray, []);
    expect((await sharp(prepared.bytes).metadata()).channels).toBe(3);
  });
});
