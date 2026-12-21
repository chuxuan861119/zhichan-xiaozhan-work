import { join } from "node:path";
import { drawingRuntimeRoot, harnessRunner } from "./resource-layout.js";

test("Harness uses a dedicated worker directory and the bundled Node outside app.asar", () => {
  for (const platform of ["win32", "darwin"]) {
    const binary = platform === "win32" ? "node.exe" : "node";
    expect(harnessRunner(true, platform, "/installed", "/out", "/dev/node")).toEqual({
      node: join("/installed", "cli/runtime", binary),
      dir: join("/installed", "harness"),
    });
    expect(harnessRunner(false, platform, "/installed", "/out", null)).toEqual({
      node: join("/out", "cli/runtime", binary),
      dir: join("/out", "harness"),
    });
    expect(harnessRunner(false, platform, "/installed", "/out", "/dev/node")).toEqual({
      node: "/dev/node",
      dir: join("/out", "harness"),
    });
  }
  expect(harnessRunner(false, "ohos", "/installed", "/out", null)).toBeUndefined();
});

test("GUI and automation use installed resources even when Harmony reports unpackaged", () => {
  for (const platform of ["openharmony", "ohos", "darwin", "win32"]) {
    expect(drawingRuntimeRoot(true, platform, "/installed", "/checkout")).toBe(
      join("/installed", "resources", "drawing-converter"),
    );
  }
  expect(drawingRuntimeRoot(false, "ohos", "/installed", "/checkout")).toBe(
    join("/installed", "resources", "drawing-converter"),
  );
  expect(drawingRuntimeRoot(false, "darwin", "/installed", "/checkout")).toBe(
    join("/checkout", "resources", "drawing-converter"),
  );
});
