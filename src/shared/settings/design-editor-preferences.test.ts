import { expect, it } from "vitest";
import {
  DesignEditorPreferencesSchema,
  DEFAULT_DESIGN_EDITOR_PREFERENCES as defaults,
} from "./design-editor-preferences.js";

it("hydrates legacy fill defaults and persists only bounded tool preferences", () => {
  const { fill: _fill, ...legacy } = defaults;
  expect(DesignEditorPreferencesSchema.parse(legacy).fill).toEqual(defaults.fill);
  expect(
    DesignEditorPreferencesSchema.safeParse({
      ...defaults,
      fill: { ...defaults.fill, opacity: 101 },
    }).success,
  ).toBe(false);
});
it("hydrates independent bucket controls from older preferences", () => {
  const { bucket: _bucket, ...legacy } = defaults;
  expect(DesignEditorPreferencesSchema.parse(legacy).bucket).toEqual(defaults.bucket);
  expect(
    DesignEditorPreferencesSchema.safeParse({
      ...defaults,
      bucket: { ...defaults.bucket, tolerance: 256 },
    }).success,
  ).toBe(false);
});
it("hydrates legacy preferences with safe independent magic wand defaults", () => {
  const { magicWand: _wand, ...legacy } = defaults;
  expect(DesignEditorPreferencesSchema.parse(legacy).magicWand).toEqual({
    tolerance: 32,
    contiguous: true,
    antiAlias: true,
    sampleSize: 1,
    sampleAllLayers: false,
    mode: "replace",
  });
  expect(
    DesignEditorPreferencesSchema.safeParse({
      ...defaults,
      magicWand: { ...defaults.magicWand, tolerance: 256 },
    }).success,
  ).toBe(false);
});
it("hydrates legacy color range settings without saving sampled image colors", () => {
  const { colorRange: _range, ...legacy } = defaults;
  expect(DesignEditorPreferencesSchema.parse(legacy).colorRange).toEqual(defaults.colorRange);
  expect(
    DesignEditorPreferencesSchema.safeParse({
      ...defaults,
      colorRange: { ...defaults.colorRange, samples: [{ r: 1, g: 2, b: 3 }] },
    }).success,
  ).toBe(false);
});
it("shows Move transform controls for legacy settings and preserves an explicit opt-out", () => {
  const { showTransformControls: _controls, ...legacy } = defaults;
  expect(DesignEditorPreferencesSchema.parse(legacy).showTransformControls).toBe(true);
  expect(
    DesignEditorPreferencesSchema.parse({ ...defaults, showTransformControls: false })
      .showTransformControls,
  ).toBe(false);
});
it("enables wheel zoom by default while preserving an explicit opt-out", () => {
  expect(defaults.navigation.wheel).toBe(true);
  const saved = { ...defaults, navigation: { ...defaults.navigation, wheel: false } };
  expect(DesignEditorPreferencesSchema.parse(saved).navigation.wheel).toBe(false);
});
it("hydrates independent whitespace defaults and persists only valid options", () => {
  const { whitespace: _whitespace, ...legacy } = defaults;
  expect(DesignEditorPreferencesSchema.parse(legacy).whitespace).toEqual(defaults.whitespace);
  const settings = {
    ...defaults,
    whitespace: { ...defaults.whitespace, trim: false, pad: true, left: 31, color: "transparent" },
  };
  expect(
    DesignEditorPreferencesSchema.parse(JSON.parse(JSON.stringify(settings))).whitespace,
  ).toEqual(settings.whitespace);
  expect(
    DesignEditorPreferencesSchema.safeParse({
      ...defaults,
      whitespace: { ...defaults.whitespace, left: 2001 },
    }).success,
  ).toBe(false);
});
it("accepts bounded tool-only preferences and rejects image drafts and invalid parameters", () => {
  expect(DesignEditorPreferencesSchema.safeParse(defaults).success).toBe(true);
  for (const value of [
    { ...defaults, crop: { left: 1 } },
    { ...defaults, brush: { ...defaults.brush, size: Infinity } },
    {
      ...defaults,
      selections: {
        ...defaults.selections,
        rectangle: { ...defaults.selections.rectangle, feather: -1 },
      },
    },
  ])
    expect(DesignEditorPreferencesSchema.safeParse(value).success).toBe(false);
});
