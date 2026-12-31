import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const read = (name) =>
  readFileSync(new URL(`../resources/ipc-data-center/${name}`, import.meta.url), "utf8");
const meta = JSON.parse(read("data/ipc-202701.json"));
const hash = (lines) =>
  createHash("sha256")
    .update([...lines].sort().join("\n"))
    .digest("hex");
const ctx = vm.createContext({ addEventListener() {} });
ctx.self = ctx;
ctx.importScripts = (...files) => {
  for (const file of files) vm.runInContext(read(file), ctx);
};
let response;
ctx.postMessage = (data) => {
  response = data;
};
vm.runInContext(read("query-worker.js"), ctx);
assert.equal(response.action, "initialized", response.error);
const { ipcRevision: revision, ipcDictionary: dictionary } = response.data;
const { added, deleted, forward, reverse, previousTitles } = revision;
const active = Object.keys(dictionary).filter((code) => !dictionary[code].startsWith("[已删除]"));
const prior = new Set([...active.filter((code) => !added.includes(code)), ...deleted]);

test("official 2026 and 2027 symbols, delta, titles and hierarchy survive worker loading", () => {
  const expected = meta.sha256SortedLines;
  assert.equal(response.payload.databaseVersion, "2027.01");
  assert.equal(prior.size, 80145);
  assert.equal(active.length, 80577);
  assert.equal(hash(active), expected.new);
  assert.equal(hash(prior), expected.old);
  assert.equal(added.length, 541);
  assert.equal(hash(added), expected.added);
  assert.equal(deleted.length, 109);
  assert.equal(hash(deleted), expected.deleted);
  for (const code of deleted) assert.match(dictionary[code], /^\[已删除\].+/);
  const updated = [...added, ...Object.keys(previousTitles)];
  assert.equal(hash(updated.map((code) => `${code} ${dictionary[code]}`)), expected.titlesUpdated);
  const repairs = new Set(Object.values(meta.baselineRepairs).flat());
  assert.equal(hash([...repairs].map((code) => `${code} ${dictionary[code]}`)), expected.repairs);
  assert.equal(revision.indexingCodes.length, 81);
  assert.ok(revision.indexingCodes.every((code) => added.includes(code)));
  for (const code of active) {
    const parent = code.includes("/")
      ? code.endsWith("/00")
        ? code.slice(0, 4)
        : `${code.split("/")[0]}/00`
      : code.length === 4
        ? code.slice(0, 3)
        : code.slice(0, 1);
    assert.ok(
      dictionary[code].trim() && dictionary[parent] && !dictionary[parent].startsWith("[已删除]"),
      code,
    );
  }
  assert.ok(response.payload.index.classes.B70.includes("B70R"));
  assert.ok(response.payload.index.mainGroups["B70J10/00"].includes("B70J10/10"));
  assert.match(dictionary["H04W36/28"], /^··[^·]/);
  assert.match(dictionary["A61C8/34"], /A61C8\/33/);
});

test("every RCL edge and all 63 same-symbol changes match the official lists in both directions", () => {
  const pairs = [];
  const changed = [];
  const valid = new Set(active);
  for (const [code, targets] of Object.entries(forward)) {
    assert.ok(prior.has(code));
    for (const target of targets) {
      assert.ok(valid.has(target));
      pairs.push(`${code} ${target}`);
      if (code === target) changed.push(code);
    }
  }
  assert.equal(changed.length, 63);
  assert.equal(hash(changed), meta.sha256SortedLines.changed);
  assert.equal(pairs.length, 1681);
  assert.equal(hash(pairs), meta.sha256SortedLines.pairs);
  const inverted = Object.entries(reverse).flatMap(([target, codes]) =>
    codes.map((code) => `${code} ${target}`),
  );
  assert.equal(hash(inverted), meta.sha256SortedLines.pairs);
  assert.ok(reverse["G02C7/09"].includes("G02C7/02"));
  assert.ok(forward["B25J9/16"].length > 100);
});

test("historical names are searchable and the crosswalk does not extend either review policy", () => {
  vm.runInContext(read("app.js"), ctx);
  const old = ctx.findRelatedMatches("低帮鞋", true).find((row) => row.code === "A43B3/10");
  assert.match(old.previous, /低帮鞋/);
  assert.match(ctx.renderIpcRevision("B25J1/00"), /B70J10\/00/);
  assert.match(ctx.renderIpcRevision("B70J10/00", true), /B25J1\/00/);
  assert.match(ctx.renderIpcRevision("A43B3/10"), /分类位置变化/);
  assert.ok(ctx.findCentersByCode("B25J").length);
  assert.equal(ctx.findCentersByCode("B70J").length, 0);
  assert.equal(ctx.findCentersByCode("B70R").length, 0);
  assert.ok(ctx.calculatePriorityResults("B25J").length);
  assert.equal(ctx.calculatePriorityResults("B70J").length, 0);
  assert.equal(ctx.calculatePriorityResults("B70R").length, 0);
});
