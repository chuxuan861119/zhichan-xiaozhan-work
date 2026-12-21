const { copyFile, mkdir, readdir, readFile } = require("node:fs/promises");
const { dirname, extname, join } = require("node:path");

const prefix = "pdf-import/";

async function pdfAssets() {
  const root = dirname(require.resolve("pdfjs-dist/package.json"));
  const dirs = ["cmaps", "iccs", "standard_fonts", "wasm"];
  const resources = await Promise.all(
    dirs.map(async (dir) =>
      (await readdir(join(root, dir), { withFileTypes: true }))
        .filter((entry) => entry.isFile())
        .map((entry) => [`${dir}/${entry.name}`, join(root, dir, entry.name)]),
    ),
  );
  return new Map([
    [`${prefix}pdf.worker.min.mjs`, join(root, "legacy/build/pdf.worker.min.mjs")],
    [`${prefix}LICENSE`, join(root, "LICENSE")],
    ...resources.flat().map(([name, source]) => [prefix + name, source]),
  ]);
}

exports.copyRetouchPdfAssets = async (renderer) => {
  const assets = await pdfAssets();
  await Promise.all(
    Array.from(assets, async ([name, source]) => {
      const destination = join(renderer, name);
      await mkdir(dirname(destination), { recursive: true });
      await copyFile(source, destination);
    }),
  );
};

exports.retouchPdfAssets = () => ({
  name: "retouch-pdf-assets",
  async configureServer(server) {
    const assets = await pdfAssets();
    server.middlewares.use(async (request, response, next) => {
      const url = request.url?.split("?")[0];
      const source = url?.startsWith("/") ? assets.get(url.slice(1)) : undefined;
      if (!source || request.method !== "GET") return next();
      try {
        const type = extname(source);
        response.setHeader(
          "Content-Type",
          type === ".mjs" || type === ".js"
            ? "text/javascript"
            : type === ".wasm"
              ? "application/wasm"
              : "application/octet-stream",
        );
        response.end(await readFile(source));
      } catch (error) {
        next(error);
      }
    });
  },
  async generateBundle() {
    const assets = await pdfAssets();
    const contents = await Promise.all(
      Array.from(assets, async ([fileName, path]) => ({ fileName, source: await readFile(path) })),
    );
    for (const asset of contents) this.emitFile({ type: "asset", ...asset });
  },
});
