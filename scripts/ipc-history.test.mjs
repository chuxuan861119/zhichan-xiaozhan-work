import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const read = (name) =>
  readFileSync(new URL(`../resources/ipc-data-center/${name}`, import.meta.url), "utf8");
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

vm.runInContext(read("app.js"), ctx);
const { ipcHistory: history, ipcDictionary: base, ipcRevision: revision } = response.data;
const { codes, direct, resolved, summary, versions, deleted } = history;
const titles = Object.fromEntries(ctx.ipcSearchEntries());
const dates = Object.keys(deleted);

test("the effective offline view matches the reviewed dates, titles and complete historical inventory", () => {
  assert.equal(Object.keys(titles).length, 93537);
  assert.equal(dates.length, 12960);
  assert.equal(dates.filter((code) => !(code in base)).length, 12194);
  assert.equal(hash(dates), "b94b45a413b8b15409b885d05c0aad7148afbb0b6e6f01b1b46b86159b28ad54");
  assert.equal(
    hash(dates.map((k) => [k, ...deleted[k]].join(" "))),
    "907aed0eda65ef8a3a37454b3d6d7447b5af37f6d8a6243225d9b8f68096eba7",
  );
  assert.equal(
    hash(Object.entries(titles).map((row) => row.join(" "))),
    "b14339e6f62e5175b2983f86d7d3a8effa324342525f268b4451bd033358d058",
  );
  for (const [code, value] of Object.entries(titles)) {
    assert.equal(ctx.ipcLookup(code), value);
    const info = ctx.parseDeletedIpcTitle(value, code);
    assert.ok(info.cleanTitle, code);
    assert.equal(info.isDeleted, code in deleted, code);
    if (info.isDeleted) {
      const [last, end] = deleted[code];
      assert.equal(versions[versions.indexOf(last) + 1], end, code);
    }
  }
  assert.match(titles["F16K41/00"], /轴密封/);
  assert.match(titles["H10P14/47"], /化学镀/);
  assert.equal(titles["C07G15/00"], "激素");
  assert.match(titles["G06K21/00"], /G06V30\/00/);
  assert.match(titles["C01C"], /C25B）$/);
  assert.match(titles["H05K3/25"], /未提供题名/);
  assert.equal(ctx.ipcLookup("constructor"), undefined);
});

test("every direct transfer, subclass summary and indirect link can be traversed from either endpoint", () => {
  const pairs = [],
    traced = [];
  const expected = new Map();
  function expectEdge(a, b) {
    if (!expected.has(a)) expected.set(a, new Set());
    expected.get(a).add(b);
  }
  for (const table of [direct, summary, resolved]) {
    const width = table === resolved ? 2 : 3;
    for (let i = 0; i < table.length; i += width) {
      const a = codes[table[i + width - 2]],
        b = codes[table[i + width - 1]];
      assert.ok(titles[a] && titles[b]);
      if (table === direct) pairs.push([versions[table[i]], a, b].join(" "));
      if (table === resolved) {
        assert.ok(deleted[a] && !deleted[b]);
        traced.push(a + " " + b);
      }
      if (a === b) continue;
      expectEdge(a, b);
      expectEdge(b, a);
    }
  }
  assert.equal(new Set(pairs).size, 116356);
  assert.equal(new Set(traced).size, 101483);
  assert.equal(hash(pairs), "541a7ff5a1f16e08f1e6633982e77070f08ed21c70bafc66b95289396687bbcd");
  assert.equal(hash(traced), "d16c37e42006f296f97ee4d89811bd1f59e0a190c543268486efbe61f6d3ac18");
  for (const code of codes) {
    const { groups } = ctx.ipcRelations(code, history);
    const actual = new Set([...groups.values()].flat());
    for (const key of [...(revision.forward[code] || []), ...(revision.reverse[code] || [])]) {
      if (key !== code) actual.add(key);
    }
    if (code === "B25J") actual.add("B70J").add("B70R");
    if (code === "B70J" || code === "B70R") actual.add("B25J");
    assert.deepEqual(actual, expected.get(code) || new Set(), code);
    assert.ok(!actual.has(code));
  }
  assert.ok(!pairs.includes("1995.01 G01R33/06 G01R33/09"));
  assert.match(ctx.renderIpcRevision("G06K9/62"), /2023.01 版已删除/);
  assert.match(ctx.renderIpcRevision("H04L11/22"), /H04L12\/54/);
  assert.match(ctx.renderIpcRevision("H04L12/54", true), /H04L11\/22/);
  assert.match(ctx.renderIpcRevision("F24J"), /下属组汇总/);
});

test("search retains older terms and English titles, without adding history to policy databases", () => {
  assert.ok(ctx.findRelatedMatches("至密封", true).some((r) => r.code === "F16K41/00" && r.alias));
  assert.ok(
    ctx.findRelatedMatches("manual relay systems", true).some((r) => r.code === "H04L11/22"),
  );
  assert.ok(ctx.findRelatedMatches("G06K9*").some((r) => r.code === "G06K9/62"));
  const original = ctx.ipcHistory;
  for (const code of ["H04L11/22", "G06K9/62", "G06F18/00", "B25J", "B70J", "F24J", "H01L"]) {
    const policy = () =>
      JSON.stringify([ctx.findCentersByCode(code), ctx.calculatePriorityResults(code)]);
    const after = policy();
    ctx.ipcHistory = undefined;
    assert.equal(policy(), after);
    ctx.ipcHistory = original;
  }
});

test("preexam coverage counts institutions and IPC participation independently", () => {
  assert.match(
    ctx.preExamCoverage(ctx.protectionCenterDatabase),
    /66 家机构，包括 65 家保护中心、1 家快速维权中心。其中 65 家收录了 IPC/,
  );
  assert.match(
    ctx.preExamCoverage({ 广东: { 示例快速维权中心: { ipc: [] } } }),
    /1 家机构，包括 1 家快速维权中心。其中 0 家收录了 IPC/,
  );
});

function preparePreExamPage() {
  ctx.viewRevision = 0;
  ctx.document = { getElementById: () => null };
  ctx.ensureClassificationIndexReady = () => true;
  ctx.updateStatusDisplay = ctx.showFloatingButtons = () => {};
  ctx.updateContentArea = (html) => {
    ctx.currentPreExamData = null;
    ctx.rendered = html;
  };
}

test("historical preexam queries use local originals and preserve deletion notices in reports", () => {
  preparePreExamPage();
  const old = dates.filter((code) => code.length === 4);
  assert.equal(old.length, 35);
  for (const code of old) {
    const expected = { F24J: 1, H01L: 38, B25J: 40 }[code] ?? 0;
    const matches = ctx.findCentersByCode(code);
    assert.equal(matches.length, expected, code);
    if (code === "F24J") assert.equal(matches[0].name, "深圳保护中心");
    ctx.queryPreExam(code);
    const html = ctx.generatePreExamHTMLForModal(code, "小类");
    if (!expected) {
      assert.equal(ctx.currentPreExamData, null, code);
      assert.match(html, /预审原表未收录/);
      continue;
    }
    const { title, centersByProvince } = ctx.currentPreExamData;
    assert.match(title, /已删除.*原号.*原表/);
    assert.equal(ctx.currentPreExamData.isDeleted, true);
    assert.match(ctx.rendered, /原表匹配/);
    assert.match(html, /原表匹配/);
    const provinces = Object.values(centersByProvince);
    assert.equal(provinces.flatMap((p) => p.matched).length, expected);
    assert.equal(provinces.flatMap((p) => p.unmatched).length, 65 - expected);
    for (const view of [ctx.rendered, html, ctx.generateClassificationList([code], "ipc")]) {
      assert.match(view, /已在新版删除/);
      assert.match(view, /原号.*原表/);
      assert.ok(
        view.includes(ctx.escapeHTML(ctx.parseDeletedIpcTitle(ctx.ipcLookup(code)).cleanTitle)),
      );
    }
  }
});

test("center lists, direct searches and worker keyword results use reviewed IPC titles", () => {
  preparePreExamPage();
  const codes = new Set(
    Object.values(ctx.protectionCenterDatabase).flatMap((province) =>
      Object.values(province).flatMap((center) => center.ipc),
    ),
  );
  for (const code of codes) {
    const info = ctx.parseDeletedIpcTitle(ctx.ipcLookup(code), code);
    assert.ok(info.cleanTitle, code);
    const row = ctx.generateClassificationList([code], "ipc");
    assert.ok(row.includes(ctx.escapeHTML(info.cleanTitle)), code);
    if (code.length !== 4 || ctx.ipcLookup(code) === base[code]) continue;
    ctx.queryPreExam(code);
    assert.ok(ctx.currentPreExamData.title.includes(info.cleanTitle), code);
    assert.ok(
      ctx.generatePreExamHTMLForModal(code, "小类").includes(ctx.escapeHTML(info.cleanTitle)),
      code,
    );
  }
  for (const [term, code] of [
    ["热量产生和利用", "F24J"],
    ["塑性状态材料", "B29C"],
    ["[激光]", "H01S"],
  ]) {
    ctx.onmessage({ data: { id: 1, action: "preexam", args: [term] } });
    assert.equal(response.error, undefined);
    const hit = response.result.find((r) => r.code === code);
    assert.equal(hit?.title, ctx.ipcLookup(code), code);
    if (code === "F24J") assert.equal(hit.centers.length, 1);
  }
});
