import { readFile, writeFile } from "node:fs/promises";

const root = new URL(
  "../out-cadcraft-archive/storytold-cadcraft-00c7613/crates/engine/src/cmd/",
  import.meta.url,
);
const target = new URL("hatch.rs", root);
const helper = await readFile(new URL("./cadcraft-hatch-circle.rs", import.meta.url), "utf8");
const destination = new URL("hatch/pick_circle.rs", root);
const existing = await readFile(destination, "utf8").catch((e) => {
  if (e.code !== "ENOENT") throw e;
});
if (existing !== helper) await writeFile(destination, helper);
let source = await readFile(target, "utf8");
if (!source.includes("mod pick_circle;")) {
  for (const [before, after] of [
    ["mod assoc;", "mod assoc;\nmod pick_circle;"],
    [
      "    let outer = found.outer;",
      `    let full_circle = pick_circle::full_outer(d, &owners, &polys, &found.outer, &found.outer_sources);
    let outer = found.outer;`,
    ],
    [
      "let mut loops = vec![HatchLoop { vertices: outer.iter().map(|q| PolyVertex::new(*q)).collect(), outer: true, sources }];",
      `let vertices = full_circle.and_then(|h| d.entity(h)).and_then(|e| closed_loop(d,e))
        .unwrap_or_else(|| outer.iter().map(|q| PolyVertex::new(*q)).collect());
    let mut loops = vec![HatchLoop { vertices, outer: true, sources }];`,
    ],
    [
      "if inside && !same_as_outer && !point_in_polygon(&pts, p) {",
      `let contains_pick = match &e.kind {
                    EntityKind::Circle(c) => p.dist(c.center.xy()) < c.radius,
                    _ => point_in_polygon(&pts, p),
                };
                if inside && !same_as_outer && !contains_pick {`,
    ],
  ]) {
    if (source.split(before).length !== 2)
      throw new Error("Hatch circle patch mismatch: " + before);
    source = source.replace(before, after);
  }
  await writeFile(target, source);
}
const polygonFallback = "_ => point_in_polygon(&pts, p),";
const curveFallback =
  "_ => pick_circle::ellipse_contains(e, p).unwrap_or_else(|| point_in_polygon(&pts, p)),";
if (!source.includes(curveFallback)) {
  if (source.split(polygonFallback).length !== 2)
    throw new Error("Hatch ellipse containment patch mismatch");
  await writeFile(target, source.replace(polygonFallback, curveFallback));
}
