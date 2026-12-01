import { expect, test } from "vitest";
import { cadLinePathBounds, cadSvgViewport } from "./cad-svg-viewport";

test("flat path bounds retain relative vertices, implicit pairs and closing subpaths", () => {
  expect(cadLinePathBounds("M10 20 30 40h-50v60z l5 -3 M100 200L110 220")).toEqual([
    -20, 17, 110, 220,
  ]);
  expect(cadLinePathBounds("m1e2 -2e1 l-4 3 20 -5")).toEqual([96, -22, 116, -17]);
});
test.each([
  "M0 0A10 10 0 0 1 20 0",
  "M0 0Q10 20 30 40",
  "M0 0C1 2 3 4 5 6",
  "M0",
  "L1 2",
  "M0 0L1e999 0",
])("unknown or malformed path cannot be clipped by incomplete bounds: %s", (path) => {
  expect(cadLinePathBounds(path)).toBeNull();
});

test.each([
  '<g transform="rotate(45)"><path d="M100 0L110 0"/></g>',
  '<style>path:nth-child(2){stroke:red}</style><path d="M100 0L110 0"/>',
  '<path id="source" d="M100 0L110 0"/><use href="#source"/>',
  '<path filter="url(#blur)" d="M100 0L110 0"/>',
  '<path style="stroke-width:100" d="M100 0L110 0"/>',
  '<path stroke-miterlimit="100" d="M100 0L110 0"/>',
])("unrecognized SVG geometry/style uses the complete source: %s", (body) => {
  const root = new DOMParser().parseFromString(
    `<svg xmlns="http://www.w3.org/2000/svg">${body}</svg>`,
    "image/svg+xml",
  ).documentElement;
  expect(cadSvgViewport(root, (node) => new XMLSerializer().serializeToString(node))).toBeNull();
});

test("viewport keeps unknown curves and stroke margin while retaining nested paint order", () => {
  const root = new DOMParser().parseFromString(
    '<svg xmlns="http://www.w3.org/2000/svg"><g stroke-linecap="round"><path stroke-width="10" d="M-1 0V10"/><path d="M1000 0V10"/><path d="M1000 0A1000 1000 0 1 1 0 10"/></g></svg>',
    "image/svg+xml",
  ).documentElement;
  const viewport = cadSvgViewport(root, (node) => new XMLSerializer().serializeToString(node))!;
  const body = viewport.body([0, 0, 10, 10], 2);
  expect(viewport.maxStroke).toBe(10);
  expect(body).toContain('d="M-1 0V10"');
  expect(body).not.toContain('d="M1000 0V10"');
  expect(body).toContain('d="M1000 0A1000');
  expect(
    new DOMParser()
      .parseFromString(`<svg xmlns="http://www.w3.org/2000/svg">${body}</svg>`, "image/svg+xml")
      .querySelector("parsererror"),
  ).toBeNull();
});
