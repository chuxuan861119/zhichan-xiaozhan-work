import assert from "node:assert/strict";
import { access, mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron as electron, expect } from "@playwright/test";
import sharp from "sharp";

const development =
  process.argv[2] === "--dev"
    ? await (await import("./dev-retouch.mjs")).prepareRetouchDevelopment()
    : null;
const executablePath =
  development?.electronPath ??
  resolve(process.argv[2] ?? "release/retouch/win-unpacked/小栈修图.exe");
await access(executablePath).catch(() => {
  throw new Error(`独立修图程序尚未生成：${executablePath}`);
});
const scratch = await mkdtemp(join(tmpdir(), "standalone-retouch-test-"));
const original = await sharp({
  create: { width: 48, height: 32, channels: 4, background: "#e75d38" },
})
  .png()
  .toBuffer();
const pngPath = join(scratch, "修图结果.png");
const psdPath = join(scratch, "修图图层.psd");
const dropFile = (locator, bytes, name) =>
  locator.evaluate(
    (element, image) => {
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(new File([Uint8Array.from(image.bytes)], image.name));
      element.dispatchEvent(
        new DragEvent("drop", { dataTransfer, bubbles: true, cancelable: true }),
      );
    },
    { bytes: [...bytes], name },
  );
const instance = await electron
  .launch({
    executablePath,
    args: [
      ...(development ? [development.runtime] : []),
      `--offscreen-profile=${join(scratch, "profile")}`,
    ],
    ...(development ? { env: { ...process.env, RETOUCH_DEV_RENDERER_URL: development.url } } : {}),
    timeout: 30_000,
  })
  .catch(async (error) => {
    await development?.server.close();
    throw error;
  });
try {
  const page = await instance.firstWindow();
  page.setDefaultTimeout(10_000);
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await expect(page).toHaveTitle(development ? "小栈修图 · 热更新" : "小栈修图");
  assert.equal(
    await instance.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()),
    false,
  );
  assert.deepEqual(await page.evaluate(() => Object.keys(window.standaloneRetouch).sort()), [
    "assets",
    "clipboard",
    "imageEditor",
    "retouch",
  ]);
  await expect(page.getByText("尚未导入图片")).toBeVisible();
  await expect(page.getByText("补充专利附图")).toHaveCount(0);
  await dropFile(page.locator(".klecks-panels__canvas"), original, "测试原图.png");
  await expect(page.getByRole("tab", { name: /测试原图/ })).toBeVisible();
  const transformControls = page.getByRole("checkbox", { name: "显示变换控件" });
  await expect(transformControls).toBeChecked();
  await transformControls.click();
  await expect(transformControls).not.toBeChecked();
  await transformControls.click();
  await expect(transformControls).toBeChecked();

  await page.getByText("图像", { exact: true }).click();
  await page.getByRole("button", { name: "顺时针旋转 90°" }).click();
  await expect(page.getByRole("img", { name: "未导出修改" })).toBeVisible();

  if (development) {
    const client = development.server.environments.client;
    const componentPath = "/src/design-patent/correction/klecks-editor-panels.tsx";
    const component = await client.moduleGraph.getModuleByUrl(componentPath);
    assert.ok(component, "修图组件未进入 Vite 模块图");
    const refreshed = page.waitForResponse(
      (response) => {
        const url = new URL(response.url());
        return url.pathname === componentPath && url.searchParams.has("t") && response.ok();
      },
      { timeout: 10_000 },
    );
    await Promise.all([refreshed, client.reloadModule(component)]);
    await expect(page.getByRole("img", { name: "未导出修改" })).toBeVisible();
    console.log("React 热更新已重新加载修图组件，未导出的修改仍在。");
  }

  const primary = await instance.browserWindow(page);
  await primary.evaluate((window) => window.close());
  const closePrompt = page.getByRole("dialog", { name: /尚未导出/ });
  await expect(closePrompt).toBeVisible();
  await closePrompt.getByRole("button", { name: "取消", exact: true }).click();

  await instance.evaluate(
    ({ dialog }, paths) => {
      dialog.showSaveDialog = async (_window, options) => ({
        canceled: false,
        filePath: options.defaultPath.endsWith(".psd") ? paths.psdPath : paths.pngPath,
      });
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [paths.scratch] });
    },
    { pngPath, psdPath, scratch },
  );

  const exportImage = async (format) => {
    await page.getByText("文件", { exact: true }).click();
    await page.getByRole("button", { name: "导出图片", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: /导出/ });
    await dialog.getByRole("combobox", { name: "格式" }).selectOption(format);
    await dialog.getByRole("button", { name: "选择保存位置", exact: true }).click();
  };
  await exportImage("png");
  await expect(page.getByText(pngPath, { exact: false }).first()).toBeVisible();
  const result = await sharp(pngPath).raw().toBuffer({ resolveWithObject: true });
  assert.equal(result.info.width, 32);
  assert.equal(result.info.height, 48);
  assert.deepEqual([...result.data.subarray(0, 3)], [231, 93, 56]);

  const tabs = page.getByRole("tablist", { name: "已导入图片" });
  const editorCanvas = page.frameLocator('iframe[title="图片编辑画布"]').locator("body");
  await dropFile(editorCanvas, original, "拖入图层.png");
  await expect(
    page.getByRole("button", { name: "选择图层 拖入图层.png", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("list", { name: "图层列表" }).getByRole("listitem")).toHaveCount(2);
  await expect(tabs.getByRole("tab")).toHaveCount(1);
  await page.getByRole("button", { name: "添加图层蒙版", exact: true }).click();
  await expect(page.getByRole("button", { name: "编辑蒙版 拖入图层.png" })).toBeVisible();
  await exportImage("psd");
  await expect(page.getByText(psdPath, { exact: false }).first()).toBeVisible();
  assert.equal((await readFile(psdPath)).subarray(0, 4).toString(), "8BPS");
  await dropFile(tabs, await readFile(psdPath), "修图图层.psd");
  await expect(page.getByRole("tab", { name: /修图图层/, selected: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "编辑蒙版 拖入图层.png" })).toBeVisible();
  await expect(page.getByRole("list", { name: "图层列表" }).getByRole("listitem")).toHaveCount(2);

  await page.getByText("文件", { exact: true }).click();
  await page.getByRole("button", { name: /批量导出/ }).click();
  const batchDialog = page.getByRole("dialog", { name: /导出/ });
  await batchDialog.getByRole("combobox", { name: "格式" }).selectOption("png");
  await batchDialog.getByRole("button", { name: "选择导出目录", exact: true }).click();
  await expect(page.getByText(/已完成 2\/2 张/).first()).toBeVisible({ timeout: 20_000 });
  assert.equal((await sharp(join(scratch, "修图图层-edited.png")).metadata()).width, 32);
  assert.deepEqual(pageErrors, []);
  console.log(
    "独立修图验证通过：画布拖入图层、标签栏拖入并重开带蒙版 PSD、PNG 导入与旋转、关闭取消、单张与批量导出。",
  );
} finally {
  await instance.evaluate(({ app }) => app.exit(0)).catch(() => {});
  await instance.close().catch(() => {});
  await development?.server.close();
}
