import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { chromium } from "@playwright/test";
import { build } from "esbuild";

test("wrapped AI revision badges preserve layout, stay inside the pane, and act on their revision", async () => {
  const { outputFiles } = await build({
    stdin: {
      contents: `
        import { createRoot } from "react-dom/client";
        import { Editor } from "@tiptap/core";
        import StarterKit from "@tiptap/starter-kit";
        import { AIRevision } from "./src/renderer/src/editor/extensions/ai-revision";
        import { AIRevisionOverlay } from "./src/renderer/src/editor/ui/ai-revision-overlay";
        const editor = new Editor({element: document.querySelector("#host"),
          extensions: [StarterKit, AIRevision],
          editorProps: {attributes: {class: "patent-prosemirror"}},
          content: '<p>开头<span data-ai-revision-kind="insert" data-ai-revision-id="a">修改这一段文字以便在当前的编辑器宽度下占据多行，核对排版和标记的位置。</span>结尾</p><p><span data-ai-revision-kind="delete" data-ai-revision-id="b">待删除文字</span></p>'});
        const root = createRoot(document.querySelector("#ui"));
        window.mountBadges = () => root.render(<AIRevisionOverlay editor={editor} />);
      `,
      resolveDir: process.cwd(),
      loader: "tsx",
    },
    jsx: "automatic",
    bundle: true,
    format: "iife",
    platform: "browser",
    write: false,
    loader: { ".css": "empty" },
    define: { "process.env.NODE_ENV": '"production"' },
  });
  const css = await Promise.all(
    ["editor.css", "ui/ai-revision-overlay.css"].map((file) =>
      readFile(new URL(`../../src/renderer/src/editor/${file}`, import.meta.url), "utf8"),
    ),
  );
  const browser = await chromium.launch({ headless: true, channel: "msedge" });
  try {
    const page = await browser.newPage({ viewport: { width: 480, height: 420 } });
    page.setDefaultTimeout(5000);
    await page.setContent(
      `<style>${css.join("\n")} #pane {width:205px; height:280px; padding-block:20px; overflow:auto; margin:35px auto} .patent-prosemirror{min-height:0} p{margin:18px 0}</style><div id="pane"><div id="host"></div></div><div id="ui"></div>`,
    );
    await page.addScriptTag({ content: outputFiles[0].text });
    const mark = page.locator('[data-ai-revision-id="a"]');
    const rects = () => mark.evaluate((mark) => [...mark.getClientRects()].map((r) => r.toJSON()));
    const before = await rects();
    assert.ok(before.length > 1);
    await page.evaluate(() => window.mountBadges());
    const badges = page.getByRole("button", { name: "AI 新增修订" });
    await badges.first().waitFor();
    assert.equal(await badges.count(), before.length);
    assert.deepEqual(await rects(), before);
    const first = badges.first();
    const frame = page.locator('.ai-revision-frame[data-kind="insert"]').first();
    const box = await first.boundingBox();
    const border = await frame.boundingBox();
    assert.ok(
      Math.abs(border.y - before[0].top + 3.5) < 1 && Math.abs(border.x - before[0].left + 1.3) < 1,
      JSON.stringify({
        border,
        box,
        mark: before[0],
        host: await page.locator("#host").boundingBox(),
      }),
    );
    assert.equal(box.width, 11);
    assert.equal(box.height, 11);
    assert.ok(Math.abs(box.x + 11 - border.x - border.width) < 1);
    assert.ok(Math.abs(box.y + 11 - border.y) < 2);
    const deletions = page.locator('[data-ai-revision-id="b"]');
    assert.equal(
      await deletions.evaluate((el) => getComputedStyle(el).textDecorationLine),
      "line-through",
    );
    await first.evaluate((button) => {
      const pane = button.closest("#pane");
      pane.style.height = "130px";
      pane.scrollTop = button.getBoundingClientRect().top - pane.getBoundingClientRect().top - 1;
    });
    await first.hover();
    const accept = page.getByRole("button", { name: "接受此修订" });
    const pane = await page.locator("#pane").boundingBox();
    const actions = await page.locator(".ai-revision-actions").boundingBox();
    assert.ok(actions.x >= pane.x && actions.x + actions.width <= pane.x + pane.width);
    assert.ok(actions.y >= pane.y && actions.y + actions.height <= pane.y + pane.height);
    await accept.hover();
    assert.equal(await first.getAttribute("aria-expanded"), "true");
    await page.keyboard.press("Escape");
    await accept.waitFor({ state: "hidden" });
    await first.focus();
    await page.keyboard.press("Tab");
    assert.ok(await accept.evaluate((el) => el === document.activeElement));
    await page.keyboard.press("Enter");
    await badges.first().waitFor({ state: "hidden" });
    assert.ok((await page.locator(".ProseMirror").innerText()).includes("核对排版"));
    const deleteBadge = page.getByRole("button", { name: "AI 删除修订" });
    await deleteBadge.hover();
    assert.ok(
      (await page.locator(".ai-revision-actions").boundingBox()).x >=
        (await deleteBadge.boundingBox()).x + 11 - 1,
    );
    await accept.click();
    assert.ok(!(await page.locator(".ProseMirror").innerText()).includes("待删除文字"));
  } finally {
    await browser.close();
  }
});
