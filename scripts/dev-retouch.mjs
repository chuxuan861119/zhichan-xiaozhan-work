import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, extname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import react from "@vitejs/plugin-react";
import { createServer } from "vite";
import { buildRetouchRuntime } from "./build-retouch-runtime.mjs";

const require = createRequire(import.meta.url);
const electronPath = require("electron");
const { dependencyAllowPaths } = require("../build/dependency-resolution.cjs");
const { retouchPdfAssets } = require("../build/retouch-pdf-assets.cjs");
const root = fileURLToPath(new URL("../", import.meta.url));
const developmentRoot = join(root, "out", "standalone-retouch-dev");

export async function prepareRetouchDevelopment() {
  await mkdir(developmentRoot, { recursive: true });
  const runtime = await mkdtemp(join(developmentRoot, "runtime-"));
  await buildRetouchRuntime(runtime);
  await writeFile(
    join(runtime, "package.json"),
    JSON.stringify({
      name: "zhichan-xiaozhan-retouch-dev",
      productName: "小栈修图 · 热更新",
      main: "main.mjs",
    }),
  );

  const rendererRoot = join(root, "src", "renderer");
  const server = await createServer({
    configFile: false,
    root: rendererRoot,
    cacheDir: join(developmentRoot, ".vite"),
    publicDir: false,
    appType: "custom",
    plugins: [
      react({ include: /\.[jt]sx$/u }),
      retouchPdfAssets(),
      {
        name: "standalone-retouch-document",
        handleHotUpdate({ file, server }) {
          const extension = extname(file);
          const retainsSession =
            extension === ".css" ||
            (extension === ".tsx" &&
              !["main.tsx", "retouch.tsx", "use-klecks-temporary-images.tsx"].includes(
                basename(file),
              ));
          if (retainsSession) return;
          server.config.logger.info(`重新启动修图实例后生效：${basename(file)}`);
          return [];
        },
        configureServer(vite) {
          vite.middlewares.use(async (request, response, next) => {
            if (request.url !== "/" || request.method !== "GET") return next();
            try {
              const template = await readFile(
                join(rendererRoot, "standalone-retouch.html"),
                "utf8",
              );
              const html = template
                .replace("小栈修图</title>", "小栈修图 · 热更新</title>")
                .replace(
                  "script-src 'self' 'wasm-unsafe-eval'; connect-src 'self';",
                  "script-src 'self' 'wasm-unsafe-eval' 'unsafe-inline'; connect-src 'self' ws://127.0.0.1:*;",
                )
                .replace('<link rel="stylesheet" href="./retouch.css" />', "")
                .replace(
                  '<script type="module" src="./retouch.js"></script>',
                  '<script type="module" src="/src/standalone-retouch/main.tsx"></script>',
                );
              response.setHeader("Content-Type", "text/html; charset=utf-8");
              response.end(await vite.transformIndexHtml("/", html));
            } catch (error) {
              next(error);
            }
          });
        },
      },
    ],
    resolve: { dedupe: ["react", "react-dom"] },
    optimizeDeps: {
      entries: ["src/standalone-retouch/main.tsx"],
      include: ["pdfjs-dist/legacy/build/pdf.mjs"],
    },
    server: {
      host: "127.0.0.1",
      port: 5187,
      fs: { allow: dependencyAllowPaths(root) },
    },
  });
  try {
    await server.listen();
    const url = server.resolvedUrls?.local[0];
    if (!url) throw new Error("小栈修图热更新服务未生成本地地址。");
    return { runtime, url, server, electronPath };
  } catch (error) {
    await server.close();
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { runtime, url, server } = await prepareRetouchDevelopment();
  const child = spawn(electronPath, [runtime], {
    cwd: root,
    env: { ...process.env, RETOUCH_DEV_RENDERER_URL: url },
    stdio: "inherit",
  });
  console.log(`小栈修图热更新服务 ${url}，Electron PID ${child.pid}`);
  child.once("error", (error) => {
    console.error(error);
    process.exitCode = 1;
    void server.close();
  });
  child.once("exit", (code) => {
    process.exitCode = code ?? 0;
    void server.close();
  });
}
