import { mkdir, readFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { ElectronApplication, Locator, Page } from "@playwright/test";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { expect, test } from "./helpers/workbench.js";

async function dismissWelcome(page: Page): Promise<void> {
  await page.getByTestId("app-shell").waitFor({ state: "visible" });
  const dialog = page.getByRole("dialog", { name: "欢迎使用知产小栈专利工作台" });
  if (await dialog.isVisible().catch(() => false)) {
    await dialog.getByRole("button", { name: "暂不创建" }).click();
  }
}

async function closeWorkbench(application: ElectronApplication): Promise<void> {
  const page = application.windows().find((candidate) => !candidate.isClosed());
  if (page) {
    await page
      .evaluate(() =>
        (
          globalThis as unknown as {
            patentApi: { application: { forceClose(): Promise<void> } };
          }
        ).patentApi.application.forceClose(),
      )
      .catch(() => undefined);
  }
  await application.close().catch(() => undefined);
}

async function createDesignPatent(page: Page): Promise<void> {
  await page.getByRole("button", { name: "新建专利", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "新建专利" });
  await dialog.getByLabel("专利名称").fill("校正与尺寸回归样品");
  await dialog.getByRole("radio", { name: "外观设计" }).check();
  await dialog.getByRole("button", { name: "创建专利" }).click();
}

test("opens a PDF page and exports the edited image from the Work retouch tab", async ({
  workbench,
}, testInfo) => {
  const output = testInfo.outputPath("修图.pdf");
  await mkdir(dirname(output), { recursive: true });
  const application = await workbench.launchAllowMultipleInstances();
  try {
    await application.evaluate(({ dialog }, filePath) => {
      Object.defineProperty(dialog, "showSaveDialog", {
        configurable: true,
        value: async () => ({ canceled: false, filePath }),
      });
    }, output);
    const page = await application.firstWindow();
    await dismissWelcome(page);
    await createDesignPatent(page);
    const workspace = page.getByRole("main", { name: "外观设计工作区" });
    await workspace.getByRole("tab", { name: /小栈修图/u }).click();
    await workspace.locator('input[type="file"][accept*=".pdf"]').setInputFiles({
      name: "内置修图.pdf",
      mimeType: "application/pdf",
      buffer: await readFile(
        join(process.cwd(), "tests", "fixtures", "images", "retouch-pages.pdf"),
      ),
    });
    const importPdf = page.getByRole("dialog", { name: "导入 PDF" });
    await importPdf.getByRole("spinbutton", { name: "页码" }).fill("2");
    await importPdf.getByRole("spinbutton", { name: "分辨率（PPI）" }).fill("72");
    await importPdf.getByRole("button", { name: "打开" }).click();
    await expect(
      workspace.getByRole("tab", { name: /内置修图.*第 2 页/, selected: true }),
    ).toBeVisible();

    const summary = (name: string) =>
      workspace.locator(".klecks-panels__menus summary").filter({ hasText: name });
    await summary("图像").click();
    await workspace.getByRole("button", { name: "顺时针旋转 90°", exact: true }).click();
    await summary("文件").click();
    await workspace.getByRole("button", { name: "导出临时图片", exact: true }).click();
    const save = page.getByRole("dialog", { name: "导出图片" });
    await save.getByRole("combobox", { name: "格式" }).selectOption("pdf");
    await save.getByRole("spinbutton", { name: "分辨率（PPI）" }).fill("72");
    await save.getByRole("button", { name: "选择保存位置" }).click();
    await expect
      .poll(() =>
        stat(output).then(
          (file) => file.size,
          () => 0,
        ),
      )
      .toBeGreaterThan(0);
    const task = getDocument({ data: Uint8Array.from(await readFile(output)), stopAtErrors: true });
    try {
      const document = await task.promise;
      expect(document.numPages).toBe(1);
      expect((await document.getPage(1)).getViewport({ scale: 1 })).toMatchObject({
        width: 48,
        height: 32,
      });
    } finally {
      await task.destroy();
    }
  } finally {
    await closeWorkbench(application);
  }
});

test("drops files as layers on the case canvas and as new photos in the tab strip", async ({
  workbench,
}) => {
  const source = join(process.cwd(), "tests", "fixtures", "images", "design-front.png");
  const bytes = [...(await readFile(source))];
  const application = await workbench.launchAllowMultipleInstances();
  try {
    await application.evaluate(({ dialog }, path) => {
      Object.defineProperty(dialog, "showOpenDialog", {
        configurable: true,
        value: async () => ({ canceled: false, filePaths: [path] }),
      });
    }, source);
    const page = await application.firstWindow();
    await dismissWelcome(page);
    await createDesignPatent(page);
    const workspace = page.getByRole("main", { name: "外观设计工作区" });
    await workspace.getByRole("button", { name: "导入图片", exact: true }).click();
    await expect(workspace.getByRole("img", { name: /缩略图$/u })).toHaveCount(1);
    await workspace.getByRole("tab", { name: /小栈修图/u }).click();
    const tabs = workspace.getByRole("tablist", { name: "已导入图片" });
    const layers = workspace.getByRole("list", { name: "图层列表" });
    await expect(tabs.getByRole("tab")).toHaveCount(1);
    await expect(layers.getByRole("listitem")).toHaveCount(1);
    const transformControls = workspace.getByRole("checkbox", { name: "显示变换控件" });
    await expect(transformControls).toBeChecked();
    await transformControls.click();
    await expect(transformControls).not.toBeChecked();
    await transformControls.click();
    await expect(transformControls).toBeChecked();
    const drop = (locator: Locator, name: string) =>
      locator.evaluate(
        (element, image) => {
          const dataTransfer = new DataTransfer();
          dataTransfer.items.add(new File([Uint8Array.from(image.bytes)], image.name));
          element.dispatchEvent(
            new DragEvent("drop", { dataTransfer, bubbles: true, cancelable: true }),
          );
        },
        { bytes, name },
      );
    await drop(page.frameLocator('iframe[title="图片编辑画布"]').locator("body"), "案件图层.png");
    await expect(layers.getByRole("button", { name: "选择图层 案件图层.png" })).toBeVisible();
    await drop(workspace.locator(".six-view-canvas-overlay"), "预览区域图层.png");
    await expect(layers.getByRole("button", { name: "选择图层 预览区域图层.png" })).toBeVisible();
    await expect(tabs.getByRole("tab")).toHaveCount(1);
    const tools = workspace.getByRole("region", { name: "当前工具选项" });
    await tools.getByRole("button", { name: "自由变换", exact: true }).click();
    const transformWidth = tools.getByRole("spinbutton", { name: "宽度 %" });
    await transformWidth.fill("162");
    await transformWidth.press("Tab");
    await expect(tools.getByRole("spinbutton", { name: "高度 %" })).toHaveValue("162");
    await tools.getByRole("button", { name: "应用", exact: true }).click();
    await expect(transformWidth).toHaveCount(0);
    const canvas = page.frameLocator('iframe[title="图片编辑画布"]').locator("canvas[aria-label]");
    await canvas.press("Shift+F5");
    const fill = page.getByRole("dialog", { name: "填充", exact: true });
    await expect(fill).toBeVisible();
    await fill.getByRole("button", { name: "取消", exact: true }).click();
    await canvas.press("Control+a");
    await workspace
      .locator(".klecks-panels__menus summary")
      .filter({ hasText: /^图层$/u })
      .click();
    await workspace.getByRole("button", { name: "删除所选图层", exact: true }).click();
    await expect(layers.getByRole("button", { name: "选择图层 预览区域图层.png" })).toHaveCount(0);
    await expect(layers.getByRole("listitem")).toHaveCount(2);
    await drop(tabs, "新标签图片.png");
    await expect(tabs.getByRole("tab", { name: /新标签图片.png/u, selected: true })).toBeVisible();
    await expect(layers.getByRole("listitem")).toHaveCount(1);
    await tabs.getByRole("tab", { name: /主视图|design-front/u }).click();
    await expect(layers.getByRole("button", { name: "选择图层 案件图层.png" })).toBeVisible();
  } finally {
    await closeWorkbench(application);
  }
});

test("undoes and redoes a rotation and reopens the saved layer project", async ({ workbench }) => {
  const imagePaths = ["perspective", "front", "rear", "left", "right", "top", "bottom"].map(
    (name) => join(process.cwd(), "tests", "fixtures", "images", `design-${name}.png`),
  );
  let application = await workbench.launchAllowMultipleInstances();

  try {
    await application.evaluate(({ dialog }, paths) => {
      Object.defineProperty(dialog, "showOpenDialog", {
        configurable: true,
        value: async () => ({ canceled: false, filePaths: paths }),
      });
    }, imagePaths);
    const page = await application.firstWindow();
    await dismissWelcome(page);
    await createDesignPatent(page);
    const workspace = page.getByRole("main", { name: "外观设计工作区" });
    await workspace.getByRole("button", { name: "导入图片" }).click();
    await expect(workspace.getByRole("img", { name: /缩略图$/u })).toHaveCount(7);

    await workspace.getByRole("tab", { name: /小栈修图/u }).click();
    const selectFront = async (host: Page) => {
      await host
        .getByRole("tablist", { name: "已导入图片" })
        .getByRole("tab", { name: /主视图|design-front/u })
        .click();
    };
    await selectFront(page);
    const dimensions = page.locator(".status-bar__design-editor").getByText(/\d+ × \d+ px/u);
    await expect(dimensions).toBeVisible();
    const original = await dimensions.innerText();
    const rotated = original.replace(/^(\d+) × (\d+)/u, "$2 × $1");
    await page.getByRole("button", { name: "新建图层", exact: true }).click();
    await workspace.locator(".klecks-panels__menus summary").filter({ hasText: "图像" }).click();
    await workspace.getByRole("button", { name: "顺时针旋转 90°", exact: true }).click();
    await expect(dimensions).toHaveText(rotated);
    const status = page.locator(".status-bar__design-editor");
    await status.getByRole("button", { name: /撤销/u }).click();
    await expect(dimensions).toHaveText(original);
    await status.getByRole("button", { name: /重做/u }).click();
    await expect(dimensions).toHaveText(rotated);
    await workspace.locator(".klecks-panels__menus summary").filter({ hasText: "文件" }).click();
    await workspace.getByRole("button", { name: "保存编辑", exact: true }).click();
    await expect(status.getByRole("status")).toContainText("编辑已保存");

    await closeWorkbench(application);
    application = await workbench.launchAllowMultipleInstances();
    const reopened = await application.firstWindow();
    await dismissWelcome(reopened);
    const reopenedWorkspace = reopened.getByRole("main", { name: "外观设计工作区" });
    if (!(await reopenedWorkspace.isVisible())) {
      await reopened.getByRole("article", { name: "校正与尺寸回归样品", exact: true }).dblclick();
    }
    await reopenedWorkspace.getByRole("tab", { name: /小栈修图/u }).click();
    await selectFront(reopened);
    await expect(
      reopened.locator(".status-bar__design-editor").getByText(rotated, { exact: true }),
    ).toBeVisible();
    await expect(
      reopenedWorkspace.getByRole("button", { name: "选择图层 图层 2", exact: true }),
    ).toBeVisible();
  } finally {
    await closeWorkbench(application);
  }
});

test("opens direct export after importing six views", async ({ workbench }) => {
  const imagePaths = ["front", "rear", "left", "right", "top", "bottom"].map((name) =>
    join(process.cwd(), "tests", "fixtures", "images", `design-${name}.png`),
  );
  const application = await workbench.launchAllowMultipleInstances();
  try {
    await application.evaluate(({ dialog }, paths) => {
      Object.defineProperty(dialog, "showOpenDialog", {
        configurable: true,
        value: async () => ({ canceled: false, filePaths: paths }),
      });
    }, imagePaths);
    const page = await application.firstWindow();
    await dismissWelcome(page);
    await createDesignPatent(page);
    const workspace = page.getByRole("main", { name: "外观设计工作区" });
    await workspace.getByRole("button", { name: "导入图片" }).click();
    await expect(workspace.getByRole("img", { name: /缩略图$/u })).toHaveCount(6);
    await workspace.getByRole("tab", { name: "导出" }).click();
    const review = workspace.getByRole("tabpanel", { name: "导出" });
    await expect(review.getByRole("tab", { name: /检查结果/ })).toHaveCount(0);
    await expect(review.getByRole("button", { name: "选择位置并导出" })).toBeEnabled();
  } finally {
    await closeWorkbench(application);
  }
});
