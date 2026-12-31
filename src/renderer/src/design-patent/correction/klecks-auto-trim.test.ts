import { expect, it } from "vitest";
import { DEFAULT_AUTO_TRIM } from "../../../../shared/settings/design-auto-trim";
import { scanTrimEdges } from "./klecks-auto-trim";

it("trims ordinary opaque white margins by default without losing fine lines", async () => {
  const src = { width: 5, height: 4, data: new Uint8ClampedArray(80).fill(255) };
  src.data.set([254, 254, 254, 255], 0);
  src.data.set([0, 0, 0, 255], 24);
  src.data.set([220, 220, 220, 255], 52);
  expect(await scanTrimEdges(src, DEFAULT_AUTO_TRIM)).toEqual({
    left: 1,
    top: 1,
    width: 3,
    height: 2,
  });
  expect(await scanTrimEdges(src, { mode: "transparent", tolerance: 0 })).toMatchObject({
    width: 5,
    height: 4,
  });
  src.data.fill(255);
  expect(await scanTrimEdges(src, DEFAULT_AUTO_TRIM)).toBeNull();
});
it("keeps white artwork and faint pixels on a transparent margin in automatic mode", async () => {
  const src = { width: 5, height: 1, data: new Uint8ClampedArray(20) };
  src.data.set([255, 255, 255, 255, 0, 0, 0, 255, 255, 255, 255, 1], 4);
  expect(await scanTrimEdges(src, DEFAULT_AUTO_TRIM)).toEqual({
    left: 1,
    top: 0,
    width: 3,
    height: 1,
  });
});
it("transparent mode preserves faint pixels and never rescales content", async () => {
  const src = { width: 4, height: 2, data: new Uint8ClampedArray(32) };
  src.data.set([255, 255, 255, 255], 4);
  src.data.set([0, 0, 0, 1], 24);
  expect(
    await scanTrimEdges(src, {
      mode: "transparent",
      tolerance: 0,
    }),
  ).toEqual({ left: 1, top: 0, width: 2, height: 2 });
});
it("automatically detects solid border colors, including white, without a color setting", async () => {
  const src = { width: 5, height: 3, data: new Uint8ClampedArray(60) };
  for (let i = 0; i < 15; i++) src.data.set([255, 0, 0, 255], i * 4);
  src.data.set([0, 0, 0, 255], 24);
  src.data.set([0, 0, 0, 255], 32);
  expect(await scanTrimEdges(src, { mode: "solid", tolerance: 0 })).toEqual({
    left: 1,
    top: 1,
    width: 3,
    height: 1,
  });
  src.data.fill(255);
  expect(await scanTrimEdges(src, { mode: "solid", tolerance: 0 })).toBeNull();
});
it("ignores a marked corner and keeps the subject inside a different solid background", async () => {
  const src = { width: 7, height: 5, data: new Uint8ClampedArray(7 * 5 * 4) };
  for (let i = 0; i < 35; i++) src.data.set([45, 80, 110, 255], i * 4);
  src.data.set([0, 0, 0, 255], 0);
  src.data.set([0, 0, 0, 255], (2 * 7 + 3) * 4);
  expect(await scanTrimEdges(src, { mode: "solid", tolerance: 0 })).toEqual({
    left: 0,
    top: 0,
    width: 4,
    height: 3,
  });
});
