const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { ZipFile } = require("yazl");
const { checkArchive, githubSources } = require("../build/github-sources.cjs");

async function archive(names) {
  const zip = new ZipFile();
  for (const name of names) zip.addBuffer(Buffer.from("abc"), "repo-sha/" + name);
  zip.end();
  const chunks = [];
  for await (const chunk of zip.outputStream) chunks.push(chunk);
  return Buffer.concat(chunks);
}
test("check downloaded content, not just paths or lengths", async () => {
  const file = { bytes: 3, sha256: createHash("sha256").update("abc").digest("hex") };
  const expected = new Map([["a", file]]);
  await checkArchive(await archive(["a", "b"]), expected);
  await assert.rejects(checkArchive(await archive(["b"]), expected), /Missing public source/);
  await assert.rejects(checkArchive(await archive(["a", "a"]), expected), /Invalid source/);
  await assert.rejects(checkArchive(await archive(["a"]), new Map([["a", { ...file, sha256: "wrong" }]])), /mismatch/);
});
test("reject wrong platform before downloading", async () => {
  await assert.rejects(githubSources({ target: "darwin-arm64" }, []), /Unexpected public build origin/);
});
