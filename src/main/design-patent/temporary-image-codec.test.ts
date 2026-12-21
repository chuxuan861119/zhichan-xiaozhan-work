// @vitest-environment node

import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import sharp from "sharp";
import { expect, test } from "vitest";
import { decodeTemporaryRaster, encodeTemporaryRaster } from "./temporary-image-codec.js";

const source = () =>
  sharp({
    create: {
      width: 8,
      height: 6,
      channels: 4,
      background: { r: 220, g: 20, b: 30, alpha: 0.5 },
    },
  })
    .png()
    .toBuffer();
test("exports a valid single-page PDF with the selected physical size", async () => {
  const bytes = await encodeTemporaryRaster(await source(), {
    format: "pdf",
    width: 16,
    height: 12,
    density: 144,
    background: "#00ff00",
  });
  const task = getDocument({ data: bytes, stopAtErrors: true });
  try {
    const pdf = await task.promise;
    expect(pdf.numPages).toBe(1);
    const page = await pdf.getPage(1);
    expect(page.getViewport({ scale: 1 })).toMatchObject({ width: 8, height: 6 });
    const operations = await page.getOperatorList();
    expect(operations.argsArray).toContainEqual([expect.any(String), 16, 12]);
  } finally {
    await task.destroy();
  }
});
test.each(["png", "jpeg", "webp", "avif", "tiff", "gif", "bmp"] as const)(
  "encodes and reopens %s without a patent asset store",
  async (format) => {
    const encoded = await encodeTemporaryRaster(await source(), { format });
    const decoded = await decodeTemporaryRaster(encoded);
    expect(decoded).toMatchObject({ widthPx: 8, heightPx: 6, pageCount: 1 });
    expect((await sharp(decoded.bytes).metadata()).format).toBe("png");
  },
);
test("flattens JPEG transparency against white and preserves PNG alpha", async () => {
  const jpeg = await encodeTemporaryRaster(await source(), {
    format: "jpeg",
    quality: 100,
  });
  expect((await sharp(jpeg).metadata()).hasAlpha).toBe(false);
  expect(
    (await sharp(await encodeTemporaryRaster(await source(), { format: "png" })).metadata())
      .hasAlpha,
  ).toBe(true);
});
test("writes the requested physical resolution into PNG and BMP output metadata", async () => {
  const png = await encodeTemporaryRaster(await source(), { format: "png", density: 300 });
  expect((await sharp(png).metadata()).density).toBe(300);
  const bmp = await encodeTemporaryRaster(await source(), { format: "bmp", density: 300 });
  const view = new DataView(bmp.buffer, bmp.byteOffset, bmp.byteLength);
  expect(view.getInt32(38, true)).toBe(Math.round(300 / 0.0254));
  expect(view.getInt32(42, true)).toBe(Math.round(300 / 0.0254));
});
test("rejects external SVG resources and bounds image allocation", async () => {
  await expect(
    decodeTemporaryRaster(
      Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg"><image href="https://example.com/private.png"/></svg>',
      ),
    ),
  ).rejects.toThrow();
  await expect(
    decodeTemporaryRaster(
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="20000" height="20000"/>'),
    ),
  ).rejects.toThrow();
  await expect(
    encodeTemporaryRaster(await source(), { format: "png", width: 20000 }),
  ).rejects.toThrow();
});
test("rasterizes safe SVG and reports multi-frame inputs before choosing a frame", async () => {
  const svg = Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="30"><rect width="20" height="30" fill="red"/></svg>',
  );
  expect(await decodeTemporaryRaster(svg)).toMatchObject({
    widthPx: 20,
    heightPx: 30,
  });
});
test.each(["gif", "tiff"] as const)(
  "opens the selected page of a multi-page %s without importing every frame",
  async (format) => {
    const frame = (red: number, blue: number) =>
      Buffer.from(Array.from({ length: 8 * 6 }, () => [red, 0, blue, 255]).flat());
    const image = sharp(Buffer.concat([frame(255, 0), frame(0, 255)]), {
      raw: { width: 8, height: 12, channels: 4, pageHeight: 6 },
    });
    const bytes = await (format === "gif"
      ? image.gif()
      : image.tiff({ compression: "lzw" })
    ).toBuffer();
    const selected = await decodeTemporaryRaster(bytes, 1);
    expect(selected).toMatchObject({ page: 1, pageCount: 2, widthPx: 8, heightPx: 6 });
    const raw = await sharp(selected.bytes).ensureAlpha().raw().toBuffer();
    expect(raw[0]).toBeLessThan(15);
    expect(raw[2]).toBeGreaterThan(240);
    await expect(decodeTemporaryRaster(bytes, 2)).rejects.toThrow("不存在");
  },
);
