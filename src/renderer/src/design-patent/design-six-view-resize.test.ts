import { expect, test } from "vitest";
import { planSixViewResize, sixViewResizeDefaults } from "./design-six-view-resize";

const sources = [
  { kind: "front", viewId: "f", width: 100, height: 200 },
  { kind: "left", viewId: "l", width: 62, height: 200 },
  { kind: "top", viewId: "t", width: 101, height: 60 },
  { kind: "right", viewId: "l", width: 62, height: 200, omitted: true },
] as const;

test("does not flag proportional downscaling rounded to whole pixels as stretching", () => {
  const items = planSixViewResize(
    [
      { ...sources[0], width: 2408, height: 1640 },
      { ...sources[1], width: 6456, height: 1640 },
      { ...sources[2], width: 2408, height: 6456 },
    ],
    { width: 373, height: 254, depth: 1000 },
  );
  expect(items.map((item) => item.change)).toEqual(["scale", "scale", "scale"]);
});
test("uses the front width and height and the top image height as independent defaults", () => {
  expect(sixViewResizeDefaults(sources)).toMatchObject({
    width: { value: 100, kind: "front" },
    height: { value: 200, kind: "front" },
    depth: { value: 60, kind: "top" },
  });
  expect(sixViewResizeDefaults(sources.slice(1, 2)).depth).toEqual({ value: 62, kind: "left" });
  expect(sixViewResizeDefaults([]).width).toBeNull();
});

test("maps every real view and distinguishes a stretch from proportional scaling", () => {
  expect(planSixViewResize(sources, { width: 100, height: 200, depth: 60 })).toMatchObject([
    { viewId: "f", after: { width: 100, height: 200 }, change: "same" },
    { viewId: "l", after: { width: 60, height: 200 }, change: "stretch" },
    { viewId: "t", after: { width: 100, height: 60 }, change: "stretch" },
  ]);
  expect(planSixViewResize(sources, { width: 200, height: 400, depth: 120 })[0]?.change).toBe(
    "scale",
  );
  expect(() => planSixViewResize(sources, { width: 10000, height: 10000, depth: 1 })).toThrow();
  expect(() =>
    planSixViewResize([{ ...sources[0], width: null }], { width: 100, height: 200, depth: 60 }),
  ).toThrow();
});
