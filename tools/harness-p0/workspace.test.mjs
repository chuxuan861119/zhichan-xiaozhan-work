import assert from "node:assert/strict";
import test from "node:test";
import { workspace } from "./workspace.mjs";

const doc = {
  activeTitle: "权利要求书",
  blocks: [{ text: "1. 测试组件", path: "secret" }],
  references: [{ title: "说明书", lines: ["测试组件含支架。"] }],
  customer: "secret",
};

test("project a single immutable workspace; no metadata", () => {
  const snapshot = structuredClone(doc);
  const call = workspace(snapshot);
  snapshot.references[0].lines[0] = "changed";
  assert.deepEqual(call("search", { query: "组件" }), [
    { document: 1, block: 1 },
    { document: 2, block: 1 },
  ]);
  assert.equal(call("read", { document: 2, block: 1 }), "测试组件含支架。");
  assert.doesNotMatch(JSON.stringify(call("list", {})), /secret|组件/);
});
test("fail closed on scope, shape, size and expired turn", () => {
  const ticket = new AbortController();
  const call = workspace(doc, ticket.signal);
  for (const args of [
    { document: 9, block: 1 },
    { document: 1, block: 0 },
    { document: "1", block: 1 },
    { document: 1, block: 1, path: "x" },
  ])
    assert.throws(() => call("read", args));
  for (const name of ["shell", "constructor", "edit"]) assert.throws(() => call(name, {}));
  assert.throws(() => call("search", { query: " " }));
  ticket.abort();
  assert.throws(() => call("list", {}));
  const big = workspace({ ...doc, blocks: [{ text: "x".repeat(16000) }] });
  assert.throws(() => big("read", { document: 1, block: 1 }));
});
