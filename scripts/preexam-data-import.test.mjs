import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const assetRoot = resolve(root, "resources/ipc-data-center");
const provenance = JSON.parse(
  readFileSync(resolve(assetRoot, "data/preexam-provenance-20261017.json"), "utf8"),
);
const refresh = JSON.parse(
  readFileSync(resolve(assetRoot, "data/preexam-updates-20261211.json"), "utf8"),
);
const followup = JSON.parse(
  readFileSync(resolve(assetRoot, "data/preexam-updates-20261212.json"), "utf8"),
);
const regional = JSON.parse(
  readFileSync(resolve(assetRoot, "data/preexam-updates-20261231.json"), "utf8"),
);
const xian = JSON.parse(
  readFileSync(resolve(assetRoot, "data/preexam-updates-20261231-xian.json"), "utf8"),
);
const currentCodes = (province, name, original) =>
  [xian, ...regional.centers, ...followup.centers, ...refresh.centers].find(
    (center) => center.province === province && center.name === name,
  )?.codes ?? original;
const plain = (value) => JSON.parse(JSON.stringify(value));
const context = vm.createContext({});
context.window = context;
context.self = context;
context.getPreferredRegion = () => null;
for (const name of ["db-ipc", "db-locarno", "db-priority", "db-preexam"]) {
  vm.runInContext(readFileSync(resolve(assetRoot, `js/${name}.js`), "utf8"), context);
}
vm.runInContext(readFileSync(resolve(assetRoot, "query-core.js"), "utf8"), context);
const database = plain(context.protectionCenterDatabase);
const countCenters = (data) =>
  Object.values(data).reduce((sum, centers) => sum + Object.keys(centers).length, 0);

test("the 15 original centers match the archived baseline or their explicitly documented update", () => {
  assert.equal(countCenters(provenance.baseline.centers), 15);
  for (const [province, centers] of Object.entries(provenance.baseline.centers)) {
    for (const [name, before] of Object.entries(centers))
      assert.deepEqual(database[province][name], currentCodes(province, name, before));
  }
});

test("the 39 imported centers retain their verified data except for explicit official updates", () => {
  assert.equal(countCenters(provenance.additions), 39);
  assert.equal(countCenters(database), 66);
  let ipc = 0;
  let locarno = 0;
  for (const [province, centers] of Object.entries(provenance.additions)) {
    for (const [name, entry] of Object.entries(centers)) {
      assert.deepEqual(database[province][name], currentCodes(province, name, entry));
      assert.equal(provenance.baseline.centers[province]?.[name], undefined);
      for (const kind of ["ipc", "locarno"]) {
        assert.ok(entry[kind].length > 0);
        assert.equal(new Set(entry[kind]).size, entry[kind].length);
        const pattern = kind === "ipc" ? /^[A-H]\d{2}[A-Z]?(?:\d+\/\d+)?$/ : /^\d{2}-\d{2}$/;
        const dictionary = kind === "ipc" ? context.ipcDictionary : context.locarnoDictionary;
        for (const code of entry[kind]) {
          assert.match(code, pattern);
          assert.ok(Object.hasOwn(dictionary, code), `${province}/${name}: ${code}`);
        }
      }
      ipc += entry.ipc.length;
      locarno += entry.locarno.length;
    }
  }
  assert.equal(ipc, 4617);
  assert.equal(locarno, 1097);
});

test("the four official replacements and Tangshan match the verified code sets", () => {
  assert.deepEqual(
    followup.centers.map(({ name, action, codes }) => [
      name,
      action,
      codes.ipc.length,
      codes.locarno.length,
    ]),
    [
      ["山东省保护中心", "replace", 112, 17],
      ["德州保护中心", "replace", 138, 23],
      ["湖南省保护中心", "replace", 150, 16],
      ["广东省保护中心", "replace", 98, 36],
      ["唐山保护中心", "add", 80, 26],
    ],
  );
  for (const { province, name, codes, attachment_sha256, action } of followup.centers) {
    assert.match(attachment_sha256, /^[a-f0-9]{64}$/);
    assert.deepEqual(database[province][name], codes);
    for (const [kind, dictionary] of [
      ["ipc", context.ipcDictionary],
      ["locarno", context.locarnoDictionary],
    ]) {
      assert.equal(new Set(codes[kind]).size, codes[kind].length);
      for (const code of codes[kind]) assert.ok(Object.hasOwn(dictionary, code), name + "/" + code);
    }
    for (const code of codes.ipc) {
      assert.ok(context.findCentersByCode(code).some((entry) => entry.name === name));
    }
    if (action === "replace") {
      const before = provenance.baseline.centers[province][name];
      for (const code of before.ipc.filter((oldCode) => !codes.ipc.includes(oldCode))) {
        assert.ok(!context.findCentersByCode(code).some((entry) => entry.name === name));
      }
    }
  }
  const tangshan = database.河北.唐山保护中心;
  assert.ok(tangshan.ipc.includes("C01F"));
  assert.ok(!tangshan.ipc.includes("CO1F"));
  assert.ok(tangshan.locarno.includes("23-02"));
  assert.match(context.locarnoDictionary["23-02"], /旧版分类号/);
  for (const code of ["10-04", "24-01"]) {
    assert.equal(tangshan.locarno.filter((entry) => entry === code).length, 1);
  }
});

test("the October import remains traceable to its original sources, including the Ningxia source gap", () => {
  assert.equal(provenance.sources.length, 56);
  assert.equal(provenance.centers.length, 51);
  const mismatches = [];
  for (const source of provenance.sources) {
    assert.match(source.sha256, /^[a-f0-9]{64}$/);
    for (const [kind, expected] of Object.entries(source.verification.declared_source_counts)) {
      const actual = source.verification.observed_row_counts[kind] || 0;
      if (actual !== expected) mismatches.push([source.center, kind, expected, actual]);
    }
  }
  assert.deepEqual(mismatches, [["宁夏", "ipc", 172, 171]]);
  for (const center of provenance.centers.filter((item) => item.action === "add-new-center")) {
    const sources = provenance.sources.filter((source) => center.source_keys.includes(source.key));
    for (const kind of ["ipc", "locarno"]) {
      const codes = [...new Set(sources.flatMap((source) => source[kind]))].sort();
      assert.deepEqual(center[kind], codes);
    }
  }
  assert.equal(database.宁夏.宁夏保护中心.ipc.length, 171);
  assert.equal(provenance.source_issues[0].completeness, "source-gap");
});

test("the three 2026-12 updates match their official tables and query results", () => {
  assert.deepEqual(
    refresh.centers.map(({ name }) => name),
    ["北京保护中心", "长春保护中心", "内蒙古保护中心"],
  );
  assert.deepEqual(
    refresh.centers.map(({ codes }) => [codes.ipc.length, codes.locarno.length]),
    [
      [102, 32],
      [121, 34],
      [223, 36],
    ],
  );
  for (const { province, name, codes, attachment_sha256 } of refresh.centers) {
    assert.match(attachment_sha256, /^[a-f0-9]{64}$/);
    assert.deepEqual(database[province][name], codes);
    for (const [kind, dictionary] of [
      ["ipc", context.ipcDictionary],
      ["locarno", context.locarnoDictionary],
    ]) {
      assert.equal(new Set(codes[kind]).size, codes[kind].length);
      for (const code of codes[kind]) assert.ok(Object.hasOwn(dictionary, code), name + "/" + code);
    }
    for (const code of codes.ipc) {
      assert.ok(context.findCentersByCode(code).some((entry) => entry.name === name));
    }
  }
  for (const [name, removed] of [
    ["北京保护中心", ["H01M", "H02J", "H02M"]],
    ["长春保护中心", ["D01B", "D02J", "D03D", "H01L", "H03D"]],
  ]) {
    for (const code of removed) {
      assert.ok(
        !context.findCentersByCode(code).some((entry) => entry.name === name),
        name + "/" + code,
      );
    }
  }
});

test("source repetitions are deduplicated without counting explanatory cross-references as eligible codes", () => {
  assert.equal(database.河南.新乡保护中心.ipc.filter((code) => code === "G01M").length, 1);
  assert.equal(database.安徽.合肥保护中心.locarno.filter((code) => code === "24-01").length, 1);
  assert.equal(database.广西.南宁保护中心.ipc.length, 106);
  assert.equal(database.广西.南宁保护中心.locarno.length, 38);
  assert.ok(database.黑龙江.黑龙江省保护中心.ipc.includes("G05D"));
  assert.ok(!database.黑龙江.黑龙江省保护中心.ipc.includes("G05D11/16"));
  assert.ok(!database.内蒙古.内蒙古保护中心.ipc.includes("B65G45/10"));
  assert.ok(database.吉林.长春保护中心.ipc.includes("H04J"));
  assert.ok(!database.吉林.长春保护中心.ipc.includes("HO4J"));
});

test("Liaoning matches the independently reread source image: 23-03, not 23-05", () => {
  const center = database.辽宁.辽宁省保护中心;
  assert.ok(center.locarno.includes("23-03"));
  assert.ok(!center.locarno.includes("23-05"));
  const source = provenance.sources.find((entry) => entry.key === "辽宁-01");
  assert.ok(source.locarno.includes("23-03"));
  assert.ok(!source.locarno.includes("23-05"));
  context.addEventListener = () => {};
  vm.runInContext(readFileSync(resolve(assetRoot, "app.js"), "utf8"), context);
  const html = context.generateClassificationList(center.locarno, "locarno", "辽宁省保护中心");
  assert.ok(html.includes("23-03"));
  assert.ok(!html.includes("23-05"));
});

test("the production query engine finds every new center, including broad IPC classes and image-only sources", () => {
  for (const [province, centers] of Object.entries(provenance.additions)) {
    for (const [name, center] of Object.entries(centers)) {
      const matches = context.findCentersByCode(center.ipc[0]);
      assert.ok(
        matches.some((entry) => entry.province === province && entry.name === name),
        name,
      );
    }
  }
  assert.ok(context.findCentersByCode("B21D1/00").some((item) => item.name === "常州保护中心"));
  assert.ok(
    context
      .findPreExamByKeyword("H10F")
      .some((item) => item.centers.some((center) => center.name === "泉州保护中心")),
  );
  assert.equal(database.福建.泉州保护中心.ipc.length, 131);
  assert.equal(database.福建.泉州保护中心.locarno.length, 27);
  assert.equal(database.湖北.宜昌保护中心.ipc.length, 106);
  assert.equal(database.湖北.宜昌保护中心.locarno.length, 21);
});

// Check the runtime view against the independently extracted serial-number and code columns.
const regionalHashes = {
  南京保护中心: "4328437cc26ac5dbcf4824610b71cf412972bddb2d86780266b83fe733f228eb",
  南通保护中心: "c57e0c96e67f480bbfeccd21c9bd66ee06a3a7d291627bac5fd5932db9fbdd75",
  四川省保护中心: "17d8b7ed34bf3e9c592685f5ae75398082ae2f1ab678ad85cab0f4f1f43ff628",
  常州保护中心: "7d7e80641145fd96273717c42d101ae1dec50596bb1d722df52d8f0e5199b0e9",
  徐州保护中心: "a256dca4820c32ed22300437f9cdc8e88e4dceffa78e2f0b865182b6b88f26d5",
  无锡保护中心: "55832f54c8d4e44c0072f434a25dfa33e8e486248385b823d28072ef4dcac944",
  江苏省保护中心: "8a63ad58d23aabd09f9806ddc622e537ce81e1017ba59f9fc327b76b8c683638",
  泰州保护中心: "5e7b8fdc67c8bc4a0707aa2a813f44a7cf13b78be45dc82528fc27fe6a3d4a40",
  苏州保护中心: "818057a156cc47752ab0f075e1e8a0b36e59ca31e806ff44f2f5d0f6f79bc909",
  连云港保护中心: "e25ccb0d380fa633ec03fc74e3b3a5de3a4804403767e5026e27077a15db3ca4",
};

test("Sichuan and Jiangsu lists match the official tables including historical symbols", () => {
  assert.equal(regional.centers.length, 10);
  assert.equal(Object.keys(database.江苏).length, 9);
  assert.deepEqual(Object.keys(database.四川), ["四川省保护中心"]);
  assert.deepEqual(
    regional.centers
      .filter((c) => c.action === "unchanged")
      .map((c) => c.name)
      .sort(),
    ["常州保护中心", "苏州保护中心"],
  );
  assert.equal(regional.centers.filter((c) => c.action === "add").length, 7);
  const subclasses = Object.keys(context.ipcDictionary).filter((k) =>
    /^[A-H][0-9]{2}[A-Z]$/.test(k),
  );
  const reverse = new Map(
    subclasses.map((k) => [k, new Set(context.findCentersByCode(k).map((r) => r.name))]),
  );
  for (const { province, name, codes, attachment_sha256, delta, action } of regional.centers) {
    assert.match(attachment_sha256, /^[a-f0-9]{64}$/);
    const runtime = database[province][name];
    assert.deepEqual(runtime, codes);
    const normalized = [runtime.ipc, runtime.locarno]
      .map((xs) => [...xs].sort().join(","))
      .join("|");
    assert.equal(createHash("sha256").update(normalized).digest("hex"), regionalHashes[name], name);
    const prior =
      provenance.additions[province]?.[name] ?? provenance.baseline.centers[province]?.[name];
    assert.equal(action === "add", !prior);
    for (const kind of ["ipc", "locarno"]) {
      const existing = prior?.[kind] ?? [];
      assert.deepEqual(
        delta[kind].removed,
        existing.filter((k) => !codes[kind].includes(k)).sort(),
      );
      assert.deepEqual(delta[kind].added, codes[kind].filter((k) => !existing.includes(k)).sort());
      const dict = kind === "ipc" ? context.ipcDictionary : context.locarnoDictionary;
      assert.equal(new Set(codes[kind]).size, codes[kind].length);
      for (const k of codes[kind]) assert.ok(Object.hasOwn(dict, k), name + "/" + k);
    }
    for (const code of subclasses) {
      const eligible = codes.ipc.includes(code) || codes.ipc.includes(code.slice(0, 3));
      assert.equal(reverse.get(code).has(name), eligible, name + "/" + code);
    }
  }
  const changzhou = database.江苏.常州保护中心;
  assert.deepEqual(
    changzhou.ipc.filter((k) => k.length === 3),
    ["B21", "B23", "B60", "B65", "F15", "F16", "G01", "H01", "H02", "H04"],
  );
  const wx = regional.centers.find((c) => c.name === "无锡保护中心");
  assert.deepEqual(wx.delta.ipc.added, [
    "B60W",
    "B65D",
    "F28D",
    "H10D",
    "H10F",
    "H10H",
    "H10P",
    "H10W",
  ]);
  assert.deepEqual(wx.delta.locarno.removed, ["08-07", "15-02", "26-03"]);
  assert.ok(wx.codes.ipc.includes("H01L"));
});

test("Sichuan retains the two original industry lists and does not inherit IPC successors", () => {
  const { industries, codes } = regional.centers.find((c) => c.province === "四川");
  const groups = Object.values(industries);
  assert.deepEqual(
    groups.map((c) => [c.ipc.length, c.locarno.length]),
    [
      [85, 25],
      [86, 28],
    ],
  );
  for (const kind of ["ipc", "locarno"]) {
    assert.deepEqual([...new Set(groups.flatMap((g) => g[kind]))].sort(), codes[kind]);
  }
  const { ipc_added, ipc_removed } = regional.sources.四川省.notice_changes;
  for (const key of [...ipc_added, "B25J"]) assert.ok(codes.ipc.includes(key));
  for (const key of [...ipc_removed, "B70J", "B70R"]) assert.ok(!codes.ipc.includes(key));
  assert.deepEqual(groups[0].locarno.filter((k) => groups[1].locarno.includes(k)).sort(), [
    "12-05",
    "12-07",
    "13-01",
    "13-02",
    "13-03",
    "26-05",
  ]);
});

test("Gansu uses only the numbered subclasses in the 2024-11-29 provincial table", () => {
  const batch = JSON.parse(
    readFileSync(resolve(assetRoot, "data/preexam-updates-20261231-gansu.json"), "utf8"),
  );
  const [{ industries, codes }] = batch.centers;
  const name = "甘肃省保护中心";
  assert.deepEqual(Object.keys(database.甘肃), [name]);
  assert.deepEqual(database.甘肃[name], codes);
  const { 先进制造: manufacturing, 节能环保: energy } = industries;
  assert.equal(manufacturing.ipc[69], "F03H");
  assert.equal(energy.ipc[0], "A01G");
  for (const [kind, first, second, dict] of [
    ["ipc", 70, 65, context.ipcDictionary],
    ["locarno", 12, 11, context.locarnoDictionary],
  ]) {
    assert.equal(manufacturing[kind].length, first);
    assert.equal(energy[kind].length, second);
    assert.deepEqual([...manufacturing[kind], ...energy[kind]].sort(), codes[kind]);
    assert.equal(new Set(codes[kind]).size, first + second);
    for (const code of codes[kind]) assert.ok(Object.hasOwn(dict, code), code);
  }
  const normalized = [codes.ipc, codes.locarno].map((xs) => xs.join(",")).join("|");
  assert.equal(
    createHash("sha256").update(normalized).digest("hex"),
    "51ede59354d40887e28c2c4408914c066120fd4bf7d9fe69e7bf1d49beeab932",
  );
  const matches = (code) => context.findCentersByCode(code).some((r) => r.name === name);
  for (const code of Object.keys(context.ipcDictionary)) {
    if (/^[A-H][0-9]{2}[A-Z]$/.test(code))
      assert.equal(matches(code), codes.ipc.includes(code), code);
  }
  for (const code of ["B25J", "H01L"]) {
    const hit = context.findPreExamByKeyword(code).find((r) => r.code === code);
    assert.ok(
      hit.centers.some((r) => r.name === name && r.isProvinceCenter),
      code,
    );
  }
  for (const code of ["B70J", "B70R", "H10D", "H10P"]) assert.equal(matches(code), false, code);
});

test("Xiamen retains both G02B industry rows and returns a single municipal match", () => {
  const batch = JSON.parse(
    readFileSync(resolve(assetRoot, "data/preexam-updates-20261231-xiamen.json"), "utf8"),
  );
  const [{ industries, codes, name, province }] = batch.centers;
  assert.equal(province, "福建");
  assert.equal(name, "厦门保护中心");
  assert.deepEqual(database.福建.厦门保护中心, codes);
  const { 新材料: materials, 生物工程设备制造: equipment } = industries;
  assert.equal(materials.ipc[47], "G02B");
  assert.equal(equipment.ipc[15], "G02B");
  for (const [kind, first, second, unique, dict] of [
    ["ipc", 56, 18, 73, context.ipcDictionary],
    ["locarno", 14, 9, 23, context.locarnoDictionary],
  ]) {
    assert.equal(materials[kind].length, first);
    assert.equal(equipment[kind].length, second);
    assert.equal(codes[kind].length, unique);
    assert.deepEqual([...new Set([...materials[kind], ...equipment[kind]])].sort(), codes[kind]);
    for (const code of codes[kind]) assert.ok(Object.hasOwn(dict, code), code);
  }
  const normalized = [codes.ipc, codes.locarno].map((xs) => xs.join(",")).join("|");
  assert.equal(
    createHash("sha256").update(normalized).digest("hex"),
    "4c2be680b4b4c150095b9603c7a8dda18db12c3179853fa1cc1e93082c43f49c",
  );
  const matches = (code) => context.findCentersByCode(code).filter((r) => r.name === name);
  for (const code of Object.keys(context.ipcDictionary)) {
    if (/^[A-H][0-9]{2}[A-Z]$/.test(code)) {
      assert.equal(matches(code).length, Number(codes.ipc.includes(code)), code);
    }
  }
  assert.deepEqual(plain(matches("G02B")), [{ province, name, isProvinceCenter: false }]);
  for (const code of ["H01L", "A23L", "G02B1/00"]) assert.equal(matches(code).length, 1, code);
  for (const code of ["A23K", "H10D", "H10P"]) assert.equal(matches(code).length, 0, code);
  const hit = context.findPreExamByKeyword("G02B").find((r) => r.code === "G02B");
  assert.equal(hit.centers.filter((r) => r.name === name).length, 1);
});

test("Kaiping is design-only and its vacant row is evidence, never a match", () => {
  const { sources, province, name, notice, codes } = JSON.parse(
    readFileSync(resolve(assetRoot, "data/preexam-updates-20261231-kaiping.json"), "utf8"),
  );
  assert.equal(province, "广东");
  assert.equal(name, "开平（水暖卫浴）知识产权快速维权中心");
  const center = database[province][name];
  assert.deepEqual(center.ipc, []);
  assert.match(center.scopeNote, /23-02.*空缺/);
  assert.equal(notice.declared_locarno, 15);
  assert.equal(notice.figure, 3);
  assert.equal(
    sources["3489640.jpg"].sha256,
    "0f8dacfc2cae832c0d135114f4e260e804e11059e22e6a12351ffccc9b195ada",
  );
  const listed =
    "23-01 23-02 23-06 08-08 23-08 06-04 08-06 06-07 23-07 05-06 06-01 06-05 07-05 09-09 28-03".split(
      " ",
    );
  assert.deepEqual(
    notice.rows.map((row) => row.code),
    listed,
  );
  assert.deepEqual(
    notice.rows.filter((row) => !row.included).map((row) => row.code),
    ["23-02"],
  );
  assert.deepEqual(center.locarno, listed.filter((k) => k !== "23-02").sort());
  assert.deepEqual(codes, { ipc: center.ipc, locarno: center.locarno });
  for (const k of center.locarno) {
    assert.ok(context.locarnoDictionary[k]);
    assert.doesNotMatch(context.locarnoDictionary[k], /空缺|旧版分类号/);
  }
  const byLoc = (k) =>
    Object.values(database).flatMap((group) =>
      Object.keys(group).filter((n) => group[n].locarno.includes(k)),
    );
  assert.equal(byLoc("06-01").length, 18);
  for (const k of ["23-06", "23-07", "06-01"]) assert.ok(byLoc(k).includes(name));
  assert.deepEqual(byLoc("23-02"), ["唐山保护中心"]);
  assert.ok(!byLoc("23-03").includes(name));
  for (const k of ["E03C", "F16K", "A47K", "H01L"]) {
    assert.ok(!context.findCentersByCode(k).some((item) => item.name === name));
  }
  assert.ok(
    !context
      .findPreExamByKeyword("水龙头")
      .some((item) => item.centers.some((center) => center.name === name)),
  );
});

test("Xi'an local tables and AI increments stay separate from the provincial center", () => {
  const { name, province, added, old, combined, codes, sources } = xian;
  assert.equal(
    sources.attachment.sha256,
    "9b74a51ef18fdf2545ce603b364818b496bcfa7ae809a1708c2fffe89925fa6b",
  );
  assert.deepEqual(database[province][name], codes);
  const provincial = database.陕西.陕西省保护中心;
  assert.deepEqual([provincial.ipc.length, provincial.locarno.length], [141, 30]);
  assert.deepEqual(
    added.ipc,
    "B25H B60H B60P B60T B61L B62B B64U B66B C22C E01B F16F F16J F17D F24D G01K G01W G03B G06N G06V G10K G10L H04R H05G H10B H10D H10F H10H H10K H10N H10P H10W".split(
      " ",
    ),
  );
  assert.deepEqual(added.locarno, ["12-05", "13-04", "16-05"]);
  assert.deepEqual(
    old.ipc.filter((k) => !combined.ipc.includes(k)),
    ["H01L"],
  );
  assert.deepEqual(combined.ipc, [...old.ipc.filter((k) => k !== "H01L"), ...added.ipc].sort());
  assert.deepEqual(combined.locarno, [...old.locarno, ...added.locarno].sort());
  assert.deepEqual([codes.ipc.length, codes.locarno.length], [81, 20]);
  for (const k of [...codes.ipc, "H01L", "A01B"]) {
    assert.equal(
      context.findCentersByCode(k).filter((c) => c.name === name).length,
      Number(codes.ipc.includes(k)),
      k,
    );
  }
  assert.ok(!codes.locarno.includes("23-03"));
});

test("Hangzhou matches the numbered municipal tables independently of Zhejiang province", () => {
  const { codes, name, province, old, ipc_added } = JSON.parse(
    readFileSync(resolve(assetRoot, "data/preexam-updates-20261231-hangzhou.json"), "utf8"),
  );
  assert.equal(province, "浙江");
  assert.equal(name, "杭州保护中心");
  assert.deepEqual(database.浙江.杭州保护中心, codes);
  const provincial = database.浙江.浙江省保护中心;
  const digest = (list) => createHash("sha256").update(list.join(" ")).digest("hex");
  assert.equal(
    digest(codes.ipc),
    "54ed5e50bdb324c2fc6f4cc62b28c875895d5e18403c56da7445031b73da8de7",
  );
  assert.equal(
    digest(codes.locarno),
    "ec0a0f8069332a0a7313554daeddc96f69eb1c6e4c52559b73fd1572a9bace7a",
  );
  assert.equal(digest(old.ipc), "f7a9b53dd81d5e8fe6f6c1e5d98665b93c7ee9a2a249e93e1a55ca9b4ae92655");
  assert.deepEqual([old.ipc.length, ipc_added.length], [86, 37]);
  assert.deepEqual([...old.ipc, ...ipc_added].sort(), codes.ipc);
  assert.deepEqual(old.locarno, codes.locarno);
  for (const [type, cityCount, provinceCount, overlap] of [
    ["ipc", 123, 167, 25],
    ["locarno", 74, 19, 4],
  ]) {
    assert.equal(new Set(codes[type]).size, cityCount);
    assert.equal(provincial[type].length, provinceCount);
    assert.equal(codes[type].filter((k) => provincial[type].includes(k)).length, overlap);
  }
  const matched = (k) => context.findCentersByCode(k).map((c) => c.name);
  for (const k of [...codes.ipc, "B25J", "H01L"])
    assert.equal(matched(k).filter((n) => n === name).length, 1, k);
  for (const k of ["G06N", "G06V"]) assert.ok(matched(k).includes("浙江省保护中心"));
  for (const k of ["B70J", "B70R", "H10W", "A01B"]) assert.ok(!matched(k).includes(name));
  assert.equal(codes.locarno[73], "31-00");
  for (const k of codes.locarno) assert.ok(context.locarnoDictionary[k], k);
  for (const k of ["14-05", "14-06", "14-99"]) assert.ok(codes.locarno.includes(k));
  for (const k of ["14-04", "31"]) assert.ok(!codes.locarno.includes(k));
});
