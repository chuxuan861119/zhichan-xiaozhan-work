import { readFile, writeFile } from "node:fs/promises";

const base = new URL(
  "../out-cadcraft-archive/storytold-cadcraft-00c7613/crates/engine/src/cmd/",
  import.meta.url,
);
const module = new URL("hatch/pick_local.rs", base);
const helper = await readFile(new URL("cadcraft-hatch-locality.rs", import.meta.url), "utf8");
if ((await readFile(module, "utf8").catch(() => "")) !== helper) await writeFile(module, helper);
const file = new URL("hatch.rs", base);
const original = await readFile(file, "utf8");
const oldLocalCall = "pick_local::pick_local(d, &space, p, tol, auto)?";
const localCall = "pick_local::pick_local(d, &space, p, ext, tol, auto)?";
let source = original.replace(oldLocalCall, localCall);
for (const [before, after] of [
  ["mod assoc;", "mod pick_local;\nmod assoc;"],
  [
    "pub(crate) fn loops_at(s: &Session, p: Vec2) -> Result<Vec<HatchLoop>> {",
    "pub(crate) fn loops_at(s: &Session, p: Vec2) -> Result<Vec<HatchLoop>> { loops_at_mode(s, p, false) }\nfn loops_at_mode(s: &Session, p: Vec2, auto: bool) -> Result<Vec<HatchLoop>> {",
  ],
  [
    "let (polys, owners) = outlines(d, &space, None);\n    let found = cadcraft_geom::region::boundary_at_gap(&polys, p, tol, gap_tolerance(d))",
    "let (found, owners, polys) = " + localCall,
  ],
  [
    "if let Some(store) = d.space(&space) {\n        for e in store.iter() {\n            if !d.is_visible(e) {",
    "if let Some(store) = d.space(&space) {\n        let mut seen = std::collections::HashSet::new();\n        for e in owners.iter().filter(|h| seen.insert(**h)).filter_map(|h| store.get(*h)) {\n            if !d.is_visible(e) {",
  ],
  [
    "groups.push(loops_at(s, q)?);",
    'groups.push(loops_at_mode(s, q, p["_workbenchAutoGap"].as_bool() == Some(true))?);',
  ],
]) {
  if (source.includes(after)) continue;
  if (source.split(before).length !== 2)
    throw new Error("Hatch local trace patch mismatch: " + before);
  source = source.replace(before, after);
}
if (source !== original) await writeFile(file, source);
