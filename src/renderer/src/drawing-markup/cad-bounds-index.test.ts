import { expect, test } from "vitest";
import { type CadBounds, cadBoundsIndex } from "./cad-bounds-index";

test("indexed candidates match a stable linear search including huge bounds and off-page queries", () => {
  let seed = 19;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
  const boxes: CadBounds[] = Array.from({ length: 3000 }, () => {
    const x = random() * 2000 - 1000,
      y = random() * 2000 - 1000;
    return [x, y, x + random() * 10, y + random() * 10];
  });
  boxes.push([-1e6, 0, 1e6, 0], [-1e5, -1e5, 1e5, 1e5], [0, 0, 0, 0]);
  const query = cadBoundsIndex(boxes, (b) => b);
  for (let i = 0; i < 300; i++) {
    const p = { x: random() * 5000 - 2500, y: random() * 5000 - 2500 };
    const r = i % 10 === 0 ? 1e8 : random() * 10;
    expect(query(p, r)).toEqual(
      boxes.filter((b) => p.x >= b[0] - r && p.x <= b[2] + r && p.y >= b[1] - r && p.y <= b[3] + r),
    );
  }
  expect(query({ x: 0, y: 0 }, 0)).toEqual(
    boxes.filter((b) => b[0] <= 0 && b[2] >= 0 && b[1] <= 0 && b[3] >= 0),
  );
});

test("empty, collinear and non-finite external geometry cannot cause an unbounded grid walk", () => {
  expect(cadBoundsIndex([], () => [0, 0, 0, 0])({ x: 0, y: 0 }, 1)).toEqual([]);
  const boxes: CadBounds[] = [
    [0, 0, 0, 0],
    [1, 0, 1, 0],
    [NaN, 0, NaN, 0],
  ];
  expect(cadBoundsIndex(boxes, (b) => b)({ x: 0, y: 0 }, 0.5)).toEqual([boxes[0]]);
  const flat: CadBounds[] = Array.from({ length: 1000 }, (_, i) => [i, 0, i, 0]);
  expect(cadBoundsIndex(flat, (b) => b)({ x: 500, y: 0 }, 0)).toEqual([flat[500]]);
});
