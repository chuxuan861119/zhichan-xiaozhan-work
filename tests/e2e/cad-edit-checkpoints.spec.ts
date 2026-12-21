import { readFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { chromium, expect, test } from "@playwright/test";
import { build } from "esbuild";

// The browser imports a compiled bundle, not the renderer TypeScript project.
type CadCheckpoint = { source: Uint8Array; edits: unknown[] };
type CadScene = {
  partial?: boolean;
  entities: { handle: string }[];
  primitives: { points: [number, number][] }[];
};
type WorkerClient = {
  request<T>(method: string, ...args: unknown[]): Promise<T>;
  close(): void;
};
type WorkerClientModule = {
  CadcraftClient: new () => WorkerClient;
  ensureCadcraftClient(client: WorkerClient): WorkerClient;
};
type Edit = { scene: CadScene; checkpoint: CadCheckpoint };
type Checkout = { restored: boolean; checkpoint?: CadCheckpoint };

test("independent checkpoint worker preserves revisions, retry and later geometry", async () => {
  test.setTimeout(90_000);
  const compiled = await build({
    entryPoints: {
      worker: resolve("src/renderer/src/drawing-markup/cadcraft-worker.ts"),
      client: resolve("src/renderer/src/drawing-markup/cadcraft-client.ts"),
    },
    outdir: "out",
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
    plugins: [
      {
        name: "worker-assets",
        setup(b) {
          b.onLoad({ filter: /cadcraft-worker\.ts$/ }, async (a) => ({
            loader: "ts",
            contents: (await readFile(a.path, "utf8"))
              .replace(
                'new URL("../../../../resources/cadcraft/wasm/cadcraft_bg.wasm", import.meta.url)',
                'new URL("http://localhost/cadcraft.wasm")',
              )
              .replace(
                'new URL("../../../shared/document/fonts/SourceHanSerifCN-Regular.otf", import.meta.url)',
                'new URL("http://localhost/font.otf")',
              ),
          }));
          b.onLoad({ filter: /cadcraft-client\.ts$/ }, async (a) => ({
            loader: "ts",
            contents: (await readFile(a.path, "utf8")).replace(
              'new URL("./cadcraft-worker.ts", import.meta.url)',
              'new URL("http://localhost/worker.js")',
            ),
          }));
        },
      },
    ],
  });
  const wasm = await readFile("resources/cadcraft/wasm/cadcraft_bg.wasm");
  const font = await readFile("src/shared/document/fonts/SourceHanSerifCN-Regular.otf");
  const browser = await chromium.launch({
    headless: true,
    ...(process.platform === "win32"
      ? { channel: "msedge" }
      : process.platform === "darwin"
        ? { channel: "chrome" }
        : {}),
  });
  try {
    const context = await browser.newContext();
    await context.route("http://localhost/**", (route) => {
      const url = route.request().url();
      const body = url.endsWith(".wasm")
        ? wasm
        : url.endsWith(".otf")
          ? font
          : url.endsWith(".js")
            ? compiled.outputFiles.find(
                (file) => basename(file.path) === new URL(url).pathname.slice(1),
              )?.text
            : "<body/>";
      if (body === undefined) throw new Error(`Missing CAD test bundle: ${url}`);
      return route.fulfill({
        body,
        contentType: url.endsWith(".wasm")
          ? "application/wasm"
          : url.endsWith(".js")
            ? "text/javascript"
            : url.endsWith(".otf")
              ? "font/otf"
              : "text/html",
      });
    });
    const page = await context.newPage();
    await page.goto("http://localhost/");
    const result = await page.evaluate(async (url) => {
      const { CadcraftClient, ensureCadcraftClient } = (await import(url)) as WorkerClientModule;
      const editor = new CadcraftClient(),
        reader = new CadcraftClient();
      let saver = new CadcraftClient();
      try {
        await editor.request(
          "load",
          new TextEncoder().encode("0\nSECTION\n2\nENTITIES\n0\nENDSEC\n0\nEOF\n"),
        );
        const first = await editor.request<Edit>("edit", "line", {
          points: [
            [0, 0],
            [10, 0],
          ],
        });
        const handle = first.scene.entities[0]?.handle;
        const saving = saver.request<Uint8Array>("materialize", first.checkpoint);
        const second = await editor.request<Edit>("edit", "move", {
          handles: [handle],
          delta: [3, 4],
        });
        const live = await editor.request<CadScene>("scene");
        const original = await reader.request<CadScene>("load", await saving);
        const secondBytes = await saver.request<Uint8Array>("materialize", second.checkpoint);
        const restored = await reader.request<CadScene>("load", secondBytes);
        saver.close();
        saver = ensureCadcraftClient(saver);
        const retried = await saver.request<Uint8Array>("materialize", second.checkpoint);
        const pasted = await editor.request<Edit>(
          "editPaste",
          await saver.request("materialize", first.checkpoint),
          { handles: [handle], delta: [20, 0] },
        );
        const pastedLive = await editor.request<CadScene>("scene");
        const pastedReload = await reader.request<CadScene>(
          "load",
          await saver.request("materialize", pasted.checkpoint),
        );
        await editor.request("restore", secondBytes, "second");
        const reset = await editor.request<Edit>("edit", "erase", { handles: [handle] });
        const erased = await reader.request<CadScene>(
          "load",
          await saver.request("materialize", reset.checkpoint),
        );
        const cached = await editor.request<Checkout>("checkout", "second");
        const cachedScene = await editor.request<CadScene>("scene");
        await reader.request("restore", second.checkpoint, "journal-restore");
        const journalScene = await reader.request<CadScene>("scene");
        await editor.request("remember", "accepted", cached.checkpoint);
        const remembered = await editor.request<Checkout>("checkout", "accepted");
        await editor.request("edit", "circle", { center: [30, 30], radius: 2 });
        await editor.request("remember", "stale", cached.checkpoint);
        const stale = await editor.request<Checkout>("checkout", "stale");
        for (let i = 0; i < 9; i++) await editor.request("restore", secondBytes, `history-${i}`);
        const evicted = await editor.request<Checkout>("checkout", "second");
        const retained = await editor.request<Checkout>("checkout", "history-8");
        return {
          sourceShared: first.checkpoint.source === second.checkpoint.source,
          journalPoints: journalScene.primitives[0]?.points,
          remembered: remembered.restored,
          stale: stale.restored,
          partial: first.scene.partial,
          firstPoints: original.primitives[0]?.points,
          secondPoints: restored.primitives[0]?.points,
          matching: JSON.stringify(live.primitives) === JSON.stringify(restored.primitives),
          retried: Array.from(secondBytes).join() === Array.from(retried).join(),
          pasteMatching:
            JSON.stringify(pastedLive.primitives) === JSON.stringify(pastedReload.primitives),
          resetLength: reset.checkpoint.edits.length,
          erasedCount: erased.entities.length,
          cachedMatching:
            cached.restored &&
            JSON.stringify(cachedScene.primitives) === JSON.stringify(restored.primitives),
          evicted: evicted.restored,
          retained: retained.restored,
        };
      } finally {
        editor.close();
        saver.close();
        reader.close();
      }
    }, "http://localhost/client.js");
    expect(result).toEqual({
      sourceShared: true,
      journalPoints: [
        [3, 4],
        [13, 4],
      ],
      remembered: true,
      stale: false,
      partial: true,
      firstPoints: [
        [0, 0],
        [10, 0],
      ],
      secondPoints: [
        [3, 4],
        [13, 4],
      ],
      matching: true,
      retried: true,
      pasteMatching: true,
      resetLength: 1,
      erasedCount: 0,
      cachedMatching: true,
      evicted: false,
      retained: true,
    });
  } finally {
    await browser.close();
  }
});
