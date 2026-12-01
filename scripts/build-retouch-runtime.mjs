import { copyFile } from "node:fs/promises";
import { join } from "node:path";
import { build } from "esbuild";
import { buildKlecksEditor } from "./build-klecks-editor.mjs";

const base = {
  bundle: true,
  metafile: true,
  legalComments: "eof",
  logLevel: "warning",
};
const nodeConfig = {
  ...base,
  platform: "node",
  target: "node22",
  format: "esm",
  banner: {
    js: 'import { createRequire as makeRequire } from "node:module"; import { fileURLToPath as moduleFilePath } from "node:url"; const require = makeRequire(import.meta.url); const __filename = moduleFilePath(import.meta.url);',
  },
  external: ["electron", "sharp"],
};
export async function buildRetouchRuntime(staging) {
  const [main, worker, preload, editor] = await Promise.all([
    build({
      ...nodeConfig,
      entryPoints: ["src/main/standalone-retouch.ts"],
      outfile: join(staging, "main.mjs"),
    }),
    build({
      ...nodeConfig,
      entryPoints: ["src/main/design-patent/temporary-image-worker.ts"],
      outfile: join(staging, "image-worker.mjs"),
    }),
    build({
      ...base,
      platform: "node",
      target: "node22",
      format: "cjs",
      external: ["electron"],
      entryPoints: ["src/preload/standalone-retouch.ts"],
      outfile: join(staging, "preload.cjs"),
      minify: true,
    }),
    buildKlecksEditor(join(staging, "design-editor")),
    copyFile("build/retouch-icon.png", join(staging, "retouch-icon.png")),
  ]);
  return [main, worker, preload, editor];
}
