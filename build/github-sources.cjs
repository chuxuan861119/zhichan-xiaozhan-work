// Only the public Windows workflow uses these sources. Require every file
// removed from the installer to be downloadable anonymously, byte for byte.
const { createHash } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const yauzl = require("yauzl");
const { promisify } = require("node:util");

async function download(url) {
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(300000) });
  if (!response.ok) throw new Error(`Source unavailable: ${url} (${response.status})`);
  return Buffer.from(await response.arrayBuffer());
}
const hash = bytes => createHash("sha256").update(bytes).digest("hex");

async function checkArchive(bytes, expected) {
  const zip = await promisify(yauzl.fromBuffer)(bytes, { lazyEntries: true });
  const pending = new Map(expected);
  try {
    for await (const entry of zip.eachEntry()) {
      const path = entry.fileName.slice(entry.fileName.indexOf("/") + 1);
      if (!expected.has(path)) continue;
      const file = pending.get(path);
      if (!file || file.bytes !== entry.uncompressedSize) throw new Error("Invalid source: " + path);
      const stream = await promisify(zip.openReadStream.bind(zip))(entry);
      const digest = createHash("sha256");
      for await (const part of stream) digest.update(part);
      if (digest.digest("hex") !== file.sha256) throw new Error("Source mismatch: " + path);
      pending.delete(path);
    }
    if (pending.size) throw new Error("Missing public source: " + [...pending.keys()].join(", "));
  } finally {
    zip.close();
  }
}

async function githubSources(bundle, remove) {
  const repo = "chuxuan861119/zhichan-xiaozhan-work";
  const commit = process.env.GITHUB_SHA;
  if (process.env.GITHUB_REPOSITORY !== repo || process.env.GITHUB_ACTIONS !== "true" ||
      bundle.target !== "win32-x64" || !/^[a-f0-9]{40}$/.test(commit) ||
      execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim() !== commit)
    throw new Error("Unexpected public build origin");
  const url = `https://codeload.github.com/${repo}/zip/${commit}`;
  const crateUrl = "https://static.crates.io/crates/acadrust/acadrust-0.6.3.crate";
  const expected = new Map();
  let crate;
  for (const file of remove) {
    if (file.path === "resources/cadcraft/sources/acadrust-0.6.3.crate") {
      crate = file;
      continue;
    }
    const path = file.path.replace(/^resources\/cadcraft\/sources\/Cargo\.lock$/, "tools/cadcraft-bridge/Cargo.lock")
      .replace(/^resources\/cadcraft\/sources\//, "scripts/");
    expected.set(path, file);
  }
  const bytes = await download(crateUrl);
  if (!crate || bytes.length !== crate.bytes || hash(bytes) !== crate.sha256)
    throw new Error("Published acadrust mismatch");
  const archive = await download(url);
  await checkArchive(archive, expected);
  return { version: bundle.version, target: bundle.target, commit, url, sha256: hash(archive),
    bytes: archive.length, crateUrl, crateSha256: crate.sha256, files: bundle.files };
}
module.exports = { githubSources, checkArchive };
