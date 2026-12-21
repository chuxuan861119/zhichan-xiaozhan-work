const { mkdir, readFile, writeFile } = require("node:fs/promises");
const { isBuiltin } = require("node:module");
const { join, resolve } = require("node:path");
const { build } = require("esbuild");

const source = resolve(__dirname, "../tools/harness-p0");
const read = (file) => readFile(join(source, file), "utf8");

// dsh-llm reads its own version via createRequire. Keep that lookup inside the
// bundle rather than granting the worker read access to its parent directory.
const embedLlmVersion = {
  name: "embed-dsh-llm-version",
  setup(builder) {
    builder.onLoad(
      { filter: /[\\/]@deepseek-ai[\\/]dsh-llm[\\/]lib[\\/]index\.js$/ },
      async ({ path }) => {
        const code = await readFile(path, "utf8");
        const lookup = 'createRequire(import.meta.url)("../package.json")';
        if (!code.includes(lookup)) throw new Error("Check dsh-llm version lookup after upgrade");
        return { contents: code.replace(lookup, 'require("../package.json")') };
      },
    );
  },
};

// Use the output graph, not the full tool installation (which includes ACP and test tooling).
async function licenses(inputs) {
  const lock = JSON.parse(await read("package-lock.json"));
  const packages = new Set();
  for (const input of Object.keys(inputs)) {
    if (!input.includes("/")) continue;
    const path = input.match(/^node_modules\/@deepseek-ai\/[^/]+/u)?.[0];
    if (!path || !lock.packages[path]) throw new Error(`Unexpected Harness input: ${input}`);
    packages.add(path);
  }
  const notices = [];
  for (const path of [...packages].sort()) {
    const { name, version, license } = JSON.parse(await read(`${path}/package.json`));
    if (
      `node_modules/${name}` !== path ||
      version !== lock.packages[path].version ||
      license !== "MIT"
    )
      throw new Error(`Check Harness version and license: ${path}`);
    notices.push(`${name}@${version} — ${license}\n${await read(`${path}/LICENSE`)}`);
  }
  return notices.join("\n");
}

exports.harnessWorker = () => ({
  name: "harness-worker",
  async writeBundle({ dir }) {
    const destination = resolve(dir, "../harness");
    const result = await build({
      absWorkingDir: source,
      entryPoints: ["worker.mjs"],
      bundle: true,
      plugins: [embedLlmVersion],
      platform: "node",
      target: "node24",
      format: "esm",
      metafile: true,
      write: false,
    });
    const [output] = Object.values(result.metafile.outputs);
    if (output.imports.some(({ path }) => !isBuiltin(path)))
      throw new Error("Harness worker must run without node_modules");
    const notices = await licenses(output.inputs);
    for (const file of Object.keys(result.metafile.inputs))
      if (!file.startsWith("node_modules/")) this.addWatchFile(join(source, file));
    await mkdir(destination, { recursive: true });
    await writeFile(join(destination, "THIRD_PARTY_NOTICES.txt"), notices);
    await writeFile(join(destination, "worker.mjs"), result.outputFiles[0].contents);
  },
});
