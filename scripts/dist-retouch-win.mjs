import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Arch, Platform, build as packageElectron } from "electron-builder";
import { build } from "esbuild";
import { buildRetouchRuntime } from "./build-retouch-runtime.mjs";

const require = createRequire(import.meta.url);
const { prunePackagedSharpMaterials } = require("../build/sharp-package-materials.cjs");
const { copyRetouchPdfAssets } = require("../build/retouch-pdf-assets.cjs");
const root = fileURLToPath(new URL("../", import.meta.url));
process.chdir(root);
if (process.platform !== "win32" || process.arch !== "x64")
  throw new Error("请在 Windows x64 环境构建独立修图安装包。");
const release = resolve("release/retouch");
const stagingRoot = resolve("out/standalone-retouch");
await mkdir(stagingRoot, { recursive: true });
const staging = await mkdtemp(join(stagingRoot, "build-"));
const renderer = join(staging, "renderer");
await mkdir(renderer);
const version = "1.0.0";
const productName = "小栈修图";
const { version: electronVersion } = require("electron/package.json");
const lock = JSON.parse(await readFile("package-lock.json", "utf8"));
if (lock.packages["node_modules/electron"].version !== electronVersion)
  throw new Error("Electron 版本与项目锁文件不一致。");

const nativePackages = ["sharp", "@img/sharp-win32-x64"];
nativePackages.push(...Object.keys(require("../node_modules/sharp/package.json").dependencies));
for (const name of nativePackages) {
  const path = `node_modules/${name}`;
  const installed = JSON.parse(await readFile(join(path, "package.json"), "utf8"));
  if (lock.packages[path]?.version !== installed.version)
    throw new Error(`修图运行依赖与项目锁文件不一致：${name}`);
}

const vips = resolve("resources/licenses/sharp-libvips");
const manifest = JSON.parse(await readFile(join(vips, "SOURCE_MANIFEST.json"), "utf8"));
const hash = createHash("sha256")
  .update(await readFile(manifest.dll.path))
  .digest("hex");
if (hash.toUpperCase() !== manifest.dll.sha256)
  throw new Error("libvips DLL 与 Windows x64 对应源代码清单不匹配。");

const [runtime, rendererBuild] = await Promise.all([
  buildRetouchRuntime(staging),
  build({
    bundle: true,
    metafile: true,
    legalComments: "eof",
    platform: "browser",
    format: "esm",
    splitting: true,
    target: "chrome130",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
    minify: true,
    entryPoints: ["src/renderer/src/standalone-retouch/main.tsx"],
    outdir: renderer,
    entryNames: "retouch",
    chunkNames: "assets/[name]-[hash]",
  }),
  copyRetouchPdfAssets(renderer),
]);
const builds = [...runtime, rendererBuild];
await copyFile("src/renderer/standalone-retouch.html", join(renderer, "index.html"));
await writeFile(
  join(staging, "package.json"),
  JSON.stringify({
    name: "zhichan-xiaozhan-retouch",
    productName,
    version,
    description: "小栈修图 · 本地图片编辑器",
    author: "知产小栈",
    main: "main.mjs",
  }),
);

const licenseRoot = join(staging, "licenses");
await mkdir(licenseRoot);
const packagePaths = new Set(nativePackages.map((name) => `node_modules/${name}`));
for (const result of builds) {
  for (const input of Object.keys(result.metafile?.inputs ?? result.inputs)) {
    const normalized = input.replaceAll("\\", "/");
    const packagePath = normalized.match(
      /^(.+\/node_modules\/|node_modules\/)(@[^/]+\/[^/]+|[^/]+)\//u,
    );
    if (packagePath) packagePaths.add(packagePath[1] + packagePath[2]);
  }
}
for (const pkg of packagePaths) {
  const metadata = JSON.parse(await readFile(join(pkg, "package.json"), "utf8"));
  const name = metadata.name.replaceAll("/", "-");
  const licenses = (await readdir(pkg)).filter((file) =>
    /^(?:licen[cs]e|copying)(?:[._-]|$)/iu.test(file),
  );
  for (const license of licenses)
    await copyFile(
      join(pkg, license),
      join(licenseRoot, `${name}-${metadata.version}-${license}.txt`),
    );
}

const vipsNotice = await readFile(join(vips, "LGPL_COMPLIANCE.md"), "utf8");
const notice = vipsNotice
  .replace("知产小栈专利工作台", productName)
  .replace("resources/app.asar.unpacked/node_modules/", "resources/node_modules/")
  .replace(
    /The corresponding source package[\s\S]*?Inside that archive, /u,
    "The corresponding source is included under resources/resources/licenses/sharp-libvips. ",
  );
const noticePath = join(staging, "LIBVIPS-NOTICE.md");
await writeFile(noticePath, notice);
const electronPackageDir = dirname(require.resolve("electron/package.json"));
const outputs = await packageElectron({
  projectDir: staging,
  targets: Platform.WINDOWS.createTarget(process.argv.includes("--dir") ? "dir" : "nsis", Arch.x64),
  config: {
    appId: "cn.local.zhichanxiaozhan.retouch",
    productName,
    electronVersion,
    electronDist: join(electronPackageDir, "dist"),
    directories: { output: release },
    files: [
      "main.mjs",
      "preload.cjs",
      "image-worker.mjs",
      "retouch-icon.png",
      "renderer/**",
      "design-editor/**",
      "licenses/**",
      "package.json",
    ],
    extraResources: [
      ...nativePackages.map((name) => ({
        from: resolve("node_modules", name),
        to: `node_modules/${name}`,
      })),
      { from: vips, to: "resources/licenses/sharp-libvips" },
      { from: noticePath, to: "LIBVIPS-NOTICE.md" },
    ],
    npmRebuild: false,
    win: { icon: join(staging, "retouch-icon.png"), signExecutable: false },
    artifactName: `zhichan-xiaozhan-retouch-${version}-win-x64.exe`,
    nsis: {
      oneClick: false,
      perMachine: false,
      allowElevation: false,
      allowToChangeInstallationDirectory: true,
      runAfterFinish: false,
      shortcutName: productName,
    },
    afterPack: async ({ appOutDir }) => {
      const resources = join(appOutDir, "resources");
      await prunePackagedSharpMaterials(resources, "win32", "x64");
      await writeFile(
        join(resources, "resources/licenses/sharp-libvips/LGPL_COMPLIANCE.md"),
        notice,
      );
    },
  },
});
for (const output of outputs) console.log(output);
