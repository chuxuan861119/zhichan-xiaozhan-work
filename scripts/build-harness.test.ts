// @vitest-environment node
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "vite";
import { expect, test } from "vitest";
import configure from "../electron.vite.config.js";
import { runHarnessTurn } from "../tools/harness-p0/bridge.mjs";

const require = createRequire(import.meta.url);

test("desktop packages ship only the worker and its notices outside app.asar", async () => {
  const { load } = require("js-yaml");
  const config = load(await readFile("electron-builder.yml", "utf8"));
  expect(config.extraResources).toContainEqual({
    from: "out/harness",
    to: "harness",
    filter: ["worker.mjs", "THIRD_PARTY_NOTICES.txt"],
  });
});

test("production build runs an isolated Harness turn without the source tree", async () => {
  const { main, renderer } = await configure({ command: "build", mode: "production" });
  expect(renderer?.define?.__HARNESS_PREVIEW__).toBe("true");
  expect(main?.define?.__HARNESS_DEV_NODE__).toBe("null");
  const root = await mkdtemp(join(tmpdir(), "zxw-harness 中文 空格-"));
  try {
    await build({
      configFile: false,
      logLevel: "error",
      plugins: main?.plugins ?? [],
      build: {
        outDir: join(root, "main"),
        ssr: "src/main/platform/resource-layout.ts",
      },
    });
    const dir = join(root, "harness");
    expect((await readdir(dir)).sort()).toEqual(["THIRD_PARTY_NOTICES.txt", "worker.mjs"]);
    const { auditHarness } = require("../build/audit-package.cjs");
    expect(() => auditHarness(dir)).not.toThrow();
    const notices = await readFile(join(dir, "THIRD_PARTY_NOTICES.txt"), "utf8");
    expect(notices).toContain("@deepseek-ai/dsh-agent-loop");
    expect(notices).toContain("Copyright (c) 2026 DeepSeek");
    expect(notices).toContain("Shigma");
    const worker = await readFile(join(dir, "worker.mjs"), "utf8");
    expect(worker).not.toContain(process.cwd());
    expect(worker).not.toContain("createRequire(import.meta.url)");
    const answer = await runHarnessTurn({
      node: process.execPath,
      dir,
      signal: new AbortController().signal,
      timeoutMs: 8000,
      limit: 50000,
      question: "你好",
      history: [],
      snapshot: { bookKind: "description", scope: "document", activeTitle: "说明书", blocks: [] },
      onReasoning: () => {},
      request: async () => ({
        choices: [{ finish_reason: "stop", message: { content: "本地测试" } }],
      }),
    });
    expect(answer).toBe("本地测试");
    await rm(join(dir, "THIRD_PARTY_NOTICES.txt"));
    expect(() => auditHarness(dir)).toThrow(/THIRD_PARTY_NOTICES/);
    await rm(join(dir, "worker.mjs"));
    expect(() => auditHarness(dir)).toThrow(/worker.mjs/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 20000);
