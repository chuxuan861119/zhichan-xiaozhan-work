// @vitest-environment node

import { type PixelData, readPsd, writePsdBuffer } from "ag-psd";
import sharp from "sharp";
import { expect, test } from "vitest";
import { validateEditorPsdLayout } from "../../shared/patent/design-editor-psd.js";
import { inspectTemporaryPsd } from "../../shared/patent/temporary-psd-profile.js";
import { decodeTemporaryPsd, encodeTemporaryPsd } from "./temporary-psd-codec.js";

const pixels = (w: number, h: number, r: number): PixelData => ({
  width: w,
  height: h,
  data: new Uint8ClampedArray(Array.from({ length: w * h }, () => [r, 0, 0, 255]).flat()),
});
const grayMask = (values: number[]): PixelData => ({
  width: 3,
  height: 2,
  data: new Uint8ClampedArray(values.flatMap((value) => [value, value, value, 255])),
});

test("reopens PSD exports with editable raster masks independent of layer offsets", async () => {
  const mask = grayMask([0, 63, 255, 255, 128, 0]);
  const input = writePsdBuffer({
    width: 4,
    height: 4,
    imageData: pixels(4, 4, 50),
    children: [
      {
        name: "隐藏效果",
        imageData: pixels(3, 2, 200),
        left: -1,
        top: 1,
        mask: {
          imageData: mask,
          left: -2,
          top: 2,
          defaultColor: 255,
          disabled: true,
          positionRelativeToLayer: false,
        },
      },
      {
        name: "链接效果",
        imageData: pixels(4, 4, 30),
        mask: {
          imageData: mask,
          left: 2,
          top: -1,
          defaultColor: 0,
          positionRelativeToLayer: true,
        },
      },
    ],
  });
  const project = await decodeTemporaryPsd(input);
  const expected = [
    { x: -2, y: 2, width: 3, height: 2, outside: 255, enabled: false, linked: false },
    { x: 2, y: -1, width: 3, height: 2, outside: 0, enabled: true, linked: true },
  ];
  expect(project.metadata.layers.map((layer) => layer.mask)).toEqual(expected);
  expect(project.backings).toHaveLength(1);
  validateEditorPsdLayout(project.psd, { width: 4, height: 4 }, 2, expected);
  expect(readPsd(project.psd, { useImageData: true }).children?.[0]?.mask?.imageData).toMatchObject(
    mask,
  );
  const composite = await sharp({ create: { width: 4, height: 4, channels: 4, background: "red" } })
    .png()
    .toBuffer();
  const exported = await encodeTemporaryPsd({ project, composite, suggestedName: "masked.psd" });
  const reopened = await decodeTemporaryPsd(exported);
  expect(reopened.metadata.layers.map((layer) => layer.mask)).toEqual(expected);
  expect(
    readPsd(reopened.psd, { useImageData: true }).children?.[1]?.mask?.imageData,
  ).toMatchObject(mask);
});

test("bounds raster mask channel geometry and rejects unrepresented mask effects", async () => {
  const mask = grayMask([0, 63, 255, 255, 128, 0]);
  const make = (options: { userMaskDensity?: number; userMaskFeather?: number } = {}) =>
    writePsdBuffer(
      {
        width: 4,
        height: 4,
        imageData: pixels(4, 4, 50),
        children: [{ imageData: pixels(4, 4, 200), mask: { imageData: mask, ...options } }],
      },
      { compress: true },
    );
  const valid = make();
  const profile = inspectTemporaryPsd(valid);
  expect(profile.zipSegments.some((segment) => segment.rawLength === 6)).toBe(true);
  expect(profile.estimatedBytes).toBeGreaterThan(4 * 4 * 2 * 4 * 12 + valid.length * 3);
  await expect(decodeTemporaryPsd(valid)).resolves.toHaveProperty("metadata.layers.0.mask");
  await expect(decodeTemporaryPsd(make({ userMaskDensity: 0.5 }))).rejects.toThrow();
  await expect(decodeTemporaryPsd(make({ userMaskFeather: 1.5 }))).rejects.toThrow();

  const malformed = Buffer.from(valid);
  let offset = 26;
  offset += 4 + malformed.readUInt32BE(offset); // Color mode data.
  offset += 4 + malformed.readUInt32BE(offset); // Image resources.
  offset += 4 + 4 + 2 + 16; // Layer sections, layer count and layer bounds.
  offset += 2 + malformed.readUInt16BE(offset) * 6 + 12 + 4; // Channels, flags and extra length.
  expect(malformed.readUInt32BE(offset)).toBe(20);
  malformed.writeInt32BE(10001, offset + 16); // Mask right.
  expect(() => inspectTemporaryPsd(malformed)).toThrow();
  malformed.writeInt32BE(2, offset + 16); // Smaller mask rectangle than the ZIP channel.
  await expect(decodeTemporaryPsd(malformed)).rejects.toThrow("解压尺寸超过图层声明");
});

test("imports basic layers and roundtrips names visibility opacity locks and off-canvas pixels", async () => {
  const input = writePsdBuffer({
    width: 4,
    height: 4,
    imageData: pixels(4, 4, 50),
    children: [
      { name: "底图", imageData: pixels(4, 4, 50) },
      {
        name: "外部图层",
        imageData: pixels(3, 2, 200),
        left: -1,
        top: 1,
        hidden: true,
        opacity: 0.5,
        protected: { position: true, transparency: true },
      },
    ],
  });
  expect(inspectTemporaryPsd(input)).toMatchObject({ width: 4, height: 4, layerCount: 2 });
  const project = await decodeTemporaryPsd(input);
  expect(await sharp(project.composite).metadata()).toMatchObject({
    format: "png",
    width: 4,
    height: 4,
  });
  expect(project.metadata.layers).toHaveLength(2);
  expect(project.metadata.layers[1]?.properties).toMatchObject({
    name: "外部图层",
    isVisible: false,
    opacity: expect.closeTo(0.5, 2),
    hostLocks: { position: true, alpha: true },
  });
  expect(project.backings).toHaveLength(1);
  expect(project.metadata.layers[1]?.backing).toMatchObject({ x: -1, y: 1, width: 3, height: 2 });
  validateEditorPsdLayout(project.psd, { width: 4, height: 4 }, 2);
  const composite = await sharp({ create: { width: 4, height: 4, channels: 4, background: "red" } })
    .png()
    .toBuffer();
  const exported = await encodeTemporaryPsd({
    project,
    composite,
    suggestedName: "test.psd",
    density: 300,
  });
  const reopened = readPsd(exported, { useImageData: true, skipThumbnail: true });
  expect(reopened.imageResources?.resolutionInfo?.horizontalResolution).toBe(300);
  expect(reopened.children?.[1]).toMatchObject({
    name: "外部图层",
    left: -1,
    top: 1,
    hidden: true,
    protected: { position: true, transparency: true },
  });
  expect(reopened.children?.[1]?.imageData?.width).toBe(3);
  expect((await decodeTemporaryPsd(exported)).backings).toHaveLength(1);
});
test("rejects unsupported structure rather than dropping a layer or mask", async () => {
  const grouped = writePsdBuffer({
    width: 4,
    height: 4,
    imageData: pixels(4, 4, 0),
    children: [{ name: "group", children: [{ imageData: pixels(4, 4, 30) }] }],
  });
  await expect(decodeTemporaryPsd(grouped)).rejects.toThrow();
  const oversized = writePsdBuffer({
    width: 4,
    height: 4,
    imageData: pixels(4, 4, 0),
    children: [{ imageData: pixels(4, 4, 30) }],
  });
  oversized.writeUInt32BE(20000, 18);
  expect(() => inspectTemporaryPsd(oversized)).toThrow();
});
test("accepts neutral Photoshop layer flags and preserves a fully transparent layer", async () => {
  const empty = pixels(4, 4, 0);
  empty.data.fill(0);
  const input = writePsdBuffer({
    width: 4,
    height: 4,
    imageData: pixels(4, 4, 20),
    children: [
      {
        name: "normal",
        imageData: pixels(4, 4, 20),
        blendInteriorElements: true,
        transparencyShapesLayer: true,
        fillOpacity: 1,
        knockout: false,
      },
      { name: "empty", imageData: empty },
    ],
  });
  const project = await decodeTemporaryPsd(input);
  expect(project.metadata.layers.map((item) => item.properties.name)).toEqual(["normal", "empty"]);
});
test("accepts ZIP-compressed raster layers but bounds their decoded size before the PSD decoder", async () => {
  const input = writePsdBuffer(
    {
      width: 64,
      height: 64,
      imageData: pixels(64, 64, 10),
      children: [{ imageData: pixels(64, 64, 20) }],
    },
    { compress: true },
  );
  expect(inspectTemporaryPsd(input).zipSegments.length).toBeGreaterThan(0);
  expect((await decodeTemporaryPsd(input)).metadata.layers).toHaveLength(1);
  const forged = Buffer.from(input);
  let p = 26;
  p += 4 + forged.readUInt32BE(p);
  p += 4 + forged.readUInt32BE(p);
  p += 4 + 4 + 2;
  forged.writeInt32BE(1, p + 8);
  forged.writeInt32BE(1, p + 12);
  await expect(decodeTemporaryPsd(forged)).rejects.toThrow("解压尺寸超过图层声明");
});
