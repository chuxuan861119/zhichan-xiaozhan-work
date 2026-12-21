// Synthetic DXF, no filesystem writes. Compare a stationary prefix with a moving last pick.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import init, { CadcraftSession } from "../../../resources/cadcraft/wasm/cadcraft.js";

await init({
  module_or_path: await readFile(
    new URL("../../../resources/cadcraft/wasm/cadcraft_bg.wasm", import.meta.url),
  ),
});
// Optional size for the cold-path/whole-drawing ceiling regression.
const rectangles = Number(process.argv[2] ?? 5000);
assert.ok(Number.isSafeInteger(rectangles) && rectangles >= 21 && rectangles <= 100000);
const shapes = Array.from({ length: rectangles }, (_, i) => {
  const x = (i % 100) * 12,
    y = Math.floor(i / 100) * 12;
  return [
    0,
    "LWPOLYLINE",
    5,
    (512 + i).toString(16),
    100,
    "AcDbEntity",
    8,
    0,
    100,
    "AcDbPolyline",
    90,
    4,
    70,
    1,
    ...[
      [x, y],
      [x + 10, y],
      [x + 10, y + 10],
      [x, y + 10],
    ].flatMap(([a, b]) => [10, a, 20, b]),
  ].join("\n");
});
const bytes = Buffer.from(
  "0\nSECTION\n2\nHEADER\n9\n$ACADVER\n1\nAC1015\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n" +
    shapes.join("\n") +
    "\n0\nENDSEC\n0\nEOF\n",
);
for (const count of [1, 8, 16]) {
  const s = new CadcraftSession();
  try {
    s.load_dxf(bytes);
    const measure = (last) => {
      const points = Array.from({ length: count }, (_, i) => [
        12 * (i === count - 1 ? last : i) + 4,
        4,
      ]);
      const start = performance.now();
      const preview = JSON.parse(
        s.execute(
          "bridge.preview_modify",
          JSON.stringify({
            command: "hatch",
            compact: true,
            params: {
              points,
              separate: count > 1,
              pattern: "ANSI31",
              scale: 1,
              angle: 0,
              style: "normal",
            },
          }),
        ),
      );
      assert.equal(preview.acceptedPointIndices.length, count);
      return Math.round(performance.now() - start);
    };
    const firstMs = measure(count - 1);
    const movingMs = Array.from({ length: 5 }, (_, i) => measure(count + i));
    console.log(JSON.stringify({ rectangles, picks: count, firstMs, movingMs }));
  } finally {
    s.free();
  }
}

// Keep a valid pick while the pointer travels through the gaps between closed shapes.
const session = new CadcraftSession();
try {
  session.load_dxf(bytes);
  const gapMs = [];
  for (let i = 0; i < 6; i++) {
    const start = performance.now();
    const preview = JSON.parse(
      session.execute(
        "bridge.preview_modify",
        JSON.stringify({
          command: "hatch",
          compact: true,
          params: {
            points: [
              [4, 4],
              [11 + i * 12, 4],
            ],
            separate: true,
            pattern: "ANSI31",
            scale: 1,
            angle: 0,
            style: "normal",
          },
        }),
      ),
    );
    gapMs.push(Math.round(performance.now() - start));
    assert.deepEqual(preview.acceptedPointIndices, [0]);
    assert.deepEqual(preview.rejectedPointIndices, [1]);
  }
  console.log(JSON.stringify({ rectangles, gapMs }));
} finally {
  session.free();
}
