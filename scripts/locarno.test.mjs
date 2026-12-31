import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const read = (n) =>
  readFileSync(new URL("../resources/ipc-data-center/" + n, import.meta.url), "utf8");
const meta = JSON.parse(read("data/locarno-16.json"));
const ctx = vm.createContext({ addEventListener() {} });
ctx.self = ctx;
ctx.importScripts = (...files) =>
  files.forEach((name) => {
    vm.runInContext(read(name), ctx);
  });
let response;
ctx.postMessage = (msg) => {
  response = msg;
};
vm.runInContext(read("query-worker.js"), ctx);
assert.equal(response.action, "initialized", response.error);
const { protectionCenterDatabase: centers } = response.data;
const before = JSON.stringify(centers);
function query(op, edition, key) {
  ctx.onmessage({
    data: { id: 1, action: "locarno", args: [op, edition, key] },
  });
  assert.ok(!response.error, response.error);
  return JSON.parse(JSON.stringify(response.result));
}
test("LOC lazy worker loads the reviewed catalog and reconstructs both official product tables", () => {
  assert.equal(ctx.locarnoIndex, undefined);
  for (const [file, sha] of Object.entries(meta.resources)) {
    assert.equal(
      createHash("sha256")
        .update(read("js/" + file))
        .digest("hex"),
      sha,
    );
  }
  for (const [edition, total, size] of [
    [15, 241, 5219],
    [16, 243, 5356],
  ]) {
    const titles = query("titles", edition);
    assert.equal(Object.keys(titles).filter((k) => k.length === 2).length, 32);
    const codes = Object.keys(titles).filter((k) => k.length === 5 && k !== "32-00");
    assert.equal(codes.length, total);
    const ids = new Set();
    const officialRows = [];
    for (const code of codes) {
      assert.deepEqual(query("search", edition, code), [{ code, exact: true }]);
      for (const [k, id, en, zh] of query("detail", edition, code).list) {
        assert.equal(k, code);
        assert.ok(en && zh);
        assert.match(id, /^\d{6}$/);
        assert.ok(!ids.has(id), id);
        ids.add(id);
        officialRows.push([id, k, en].join(" "));
      }
    }
    assert.equal(ids.size, size);
    assert.equal(
      createHash("sha256").update(officialRows.sort().join("\n")).digest("hex"),
      meta.wipoProductHashes[edition],
    );
  }
});
test("LOC searches normalized symbols, bilingual names, older names and serials", () => {
  for (const q of ["LOC 06-01", "6-1", "０６０１", "06–01"])
    assert.equal(query("search", 16, q)[0].code, "06-01");
  for (const q of ["眼镜", "Spectacles", "102880"])
    assert.equal(query("search", 16, q)[0].code, "16-07");
  assert.equal(query("search", 15, "102880")[0].code, "16-06");
  assert.equal(query("search", 16, "100424")[0].old[0], "梳妆刷");
  assert.equal(
    query("search", 16, "织物").some((r) => r.code === "05-05"),
    true,
  );
  assert.equal(
    query("search", 16, "手机支架").some((r) => r.code === "14-06"),
    true,
  );
  assert.equal(query("detail", 16, "06-01").list.length, 44);
  assert.equal(
    query("detail", 15, "07-01").list.find((r) => r[1] === "100827")[3],
    "洗手碗（可在图释表备注用于进餐过程中清洁手指）",
  );
  const earlier = query("titles", 15);
  for (const [k, text] of Object.entries({
    "02-07": "缝纫用具包",
    13: "电流测量仪",
    "15-02": "消防泵",
    "20-03": "10-06小类",
    "30-06": "猫抓柱",
  }))
    assert.ok(earlier[k].includes(text), k);
  assert.deepEqual(query("search", 16, "99-99"), []);
  assert.deepEqual(query("search", 15, "16-07"), []);
  assert.equal(query("search", 16, "32-00")[0].exact, true);
});
test("LOC transfers are bidirectional, disagreements flagged, local eligibility unchanged", () => {
  const { transfers } = ctx.locarnoCatalog;
  assert.equal(transfers.length, 281);
  assert.deepEqual(
    Array.from(
      transfers.filter((r) => r[7]),
      (r) => r[0],
    ),
    meta.flagged,
  );
  const repeated = query("detail", 16, "09-10").changes.filter((r) => r[9]);
  assert.deepEqual(
    repeated.map((r) => r.slice(0, 2)),
    [
      ["101658", "运送包裹的提手"],
      ["101658", "购物袋提手"],
    ],
  );
  assert.deepEqual(query("search", 16, "101658").find((r) => r.code === "09-99").old, [
    "购物袋提手",
  ]);
  const revised = transfers.filter((r) => r[2] === 16);
  assert.equal(revised.length, 37);
  for (const [id, , version, from, to, , , flag] of revised) {
    assert.equal(flag, false);
    for (const [edition, key] of [
      [15, from],
      [version, to],
    ]) {
      const result = query("detail", edition, key);
      assert.ok(result.list.some((r) => r[1] === id));
      assert.ok(result.changes.some((r) => r[0] === id && r[3] === from && r[4] === to));
    }
  }
  assert.equal(JSON.stringify(centers), before);
  assert.match(query("titles", 16)["23-02"], /旧版/);
  assert.equal(query("detail", 16, "23-02").list.length, 0);
  assert.ok(centers.河北.唐山保护中心.locarno.includes("23-02"));
});

test("LOC illustrations belong to products in the selected subclass and edition", () => {
  for (const edition of [15, 16]) {
    const illustrations = new Set();
    for (const code of Object.keys(query("titles", edition))) {
      if (code.length !== 5) continue;
      const { illustration, list } = query("detail", edition, code);
      if (!list.length) {
        assert.equal(illustration, undefined, code);
        continue;
      }
      assert.ok(illustration, code);
      assert.deepEqual(
        illustration,
        list.find((row) => row[1] === illustration[1]),
        code,
      );
      const [key, serial, , name] = illustration;
      assert.equal(key, code);
      const svg = read("locarno-products/" + serial + ".svg");
      if (edition === 16) assert.ok(svg.includes('aria-label="' + name + '"'), code);
      assert.doesNotMatch(svg, /<script|<image|href=/i);
      illustrations.add(svg);
    }
    assert.equal(illustrations.size, edition === 16 ? 235 : 233);
  }
});

test("LOC16 product artwork covers exactly the serials and names of the catalog", () => {
  const files = new Set(
    readdirSync(new URL("../resources/ipc-data-center/locarno-products/", import.meta.url)),
  );
  const drawings = new Set();
  for (const code of Object.keys(query("titles", 16))) {
    if (code.length !== 5) continue;
    for (const [, serial, , name] of query("detail", 16, code).list) {
      const file = serial + ".svg";
      assert.ok(files.delete(file), serial);
      const svg = read("locarno-products/" + file);
      const label = name
        .replaceAll("&", "&amp;")
        .replaceAll('"', "&quot;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll("'", "&#x27;");
      assert.ok(svg.includes('aria-label="' + label + '"'), serial + " " + name);
      assert.doesNotMatch(svg, /<script|<image|href=|onload=|<foreignObject/i);
      for (const [, length] of svg.matchAll(/\s(?:r|rx|ry|width|height)="([^"]+)"/g)) {
        assert.ok(Number.isFinite(Number(length)) && Number(length) >= 0, serial + " " + length);
      }
      drawings.add(
        createHash("sha256")
          .update(svg.replace(/aria-label="[^"]*"/, ""))
          .digest("hex"),
      );
    }
  }
  assert.equal(files.size, 0);
  assert.equal(drawings.size, 5356);
});
