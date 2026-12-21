import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { _electron as electron, expect, test } from "@playwright/test";
import { readDocxPackageBuffer } from "../../src/main/docx-import/docx-package-reader.js";
import { AI_POLICY_VERSION } from "../../src/shared/ai-correction/policy.js";
import { DEFAULT_APP_SETTINGS } from "../../src/shared/settings/model.js";

const prepareHiddenMain = createRequire(import.meta.url)("./fixtures/background-electron.cjs") as (
  sourceEntry?: string,
) => Promise<string>;

// biome-ignore lint/correctness/noEmptyPattern: This test launches its own hidden Electron application.
test("hidden assistant keeps reviewable edits and terminates redundant long-document lookups", async ({}, info) => {
  test.setTimeout(120_000);
  const root = await mkdtemp(join(tmpdir(), "assistant-live-edit-"));
  const profileId = "71d36d20-79ae-4fcf-aa37-e6e8a65ee80c";
  const baseUrl = "https://api.deepseek.com";
  let lookups = 0;
  let answers = 0;
  const requests: {
    phase: "lookup" | "answer";
    received: number;
    sent: number;
    characters: number;
  }[] = [];
  const server = createServer(async (request, response) => {
    const received = performance.now();
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const body = Buffer.concat(chunks).toString();
    const lookup = Boolean(JSON.parse(body).tools);
    if (lookup) lookups++;
    else answers++;
    response.setHeader("Content-Type", "application/json");
    const event = {
      choices: [
        lookup
          ? {
              message: {
                tool_calls: [
                  {
                    type: "function",
                    id: "lookup" + lookups,
                    function: {
                      name: "search",
                      arguments: JSON.stringify({ query: "不存在的词语" }),
                    },
                  },
                ],
              },
              finish_reason: "tool_calls",
            }
          : {
              message: { content: "在已查阅的段落中未找到该词。" },
              finish_reason: "stop",
            },
      ],
    };
    requests.push({
      phase: lookup ? "lookup" : "answer",
      received,
      sent: performance.now(),
      characters: body.length,
    });
    response.end(JSON.stringify(event));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw Error("Missing local fixture port");
    const profile = join(root, "profile");
    await mkdir(profile);
    await writeFile(
      join(profile, "settings.json"),
      JSON.stringify({
        ...DEFAULT_APP_SETTINGS,
        welcomeCompleted: true,
        aiConnectionsEnabled: true,
        aiPolicyAcceptedVersion: AI_POLICY_VERSION,
        aiCorrection: {
          ...DEFAULT_APP_SETTINGS.aiCorrection,
          enabled: true,
          maxUploadCharacters: 5_000,
          activeProfileId: profileId,
          profiles: [
            {
              profileId,
              providerId: "deepseek",
              baseUrl,
              displayName: "测试模型",
              model: "deepseek-chat",
            },
          ],
        },
      }),
    );
    await writeFile(
      join(profile, "ai-upload-consent.json"),
      JSON.stringify({
        version: 1,
        origins: [createHash("sha256").update(baseUrl).digest("hex")],
      }),
    );
    const hiddenEntry = await prepareHiddenMain(process.env.ASSISTANT_TEST_MAIN);
    const hiddenSource = await readFile(hiddenEntry, "utf8");
    const sse = "const postSse = createHttpsSseClient();";
    const json = "const postJson = createHttpsJsonClient();";
    if (!hiddenSource.includes(sse) || !hiddenSource.includes(json))
      throw Error("Missing transport seam");
    await writeFile(
      hiddenEntry,
      hiddenSource
        .replace(
          sse,
          'const postSse = async () => { throw Error("Unexpected external SSE request"); };',
        )
        .replace(
          json,
          `const postJson = (_url, request) => createHttpsJsonClient({
            resolveEndpoint: async () => ({hostname: "127.0.0.1", addresses: ["127.0.0.1"]})
          })(new URL("http://127.0.0.1:${address.port}/v1/chat/completions"), request);`,
        ),
    );
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        (entry): entry is [string, string] =>
          entry[1] !== undefined &&
          !["ELECTRON_RUN_AS_NODE", "ELECTRON_RENDERER_URL", "PATENT_WORKBENCH_DEVTOOLS"].includes(
            entry[0],
          ),
      ),
    );
    app = await electron.launch({
      args: [hiddenEntry, `--user-data-dir=${profile}`, "--disable-gpu"],
      env: {
        ...env,
        PATENT_WORKBENCH_TEST: "1",
        PATENT_WORKBENCH_ALLOW_MULTIPLE_INSTANCES: "1",
        PATENT_WORKBENCH_LIBRARY_ROOT: join(root, "library"),
        LOCALAPPDATA: join(root, "local-app-data"),
      },
    });
    await expect
      .poll(() => app?.windows().some((window) => window.url().includes("index.html")))
      .toBe(true);
    const page = app.windows().find((window) => window.url().includes("index.html"));
    if (!page) throw Error("Missing hidden renderer");
    expect(
      (
        await page.evaluate(
          (profileId) =>
            window.patentApi.aiCorrection.setApiKey({
              profileId,
              apiKey: "synthetic-local-only",
            }),
          profileId,
        )
      ).ok,
    ).toBe(true);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const consent = page.getByRole("dialog", { name: "软件使用协议与隐私政策确认", exact: true });
    await consent.getByRole("button", { name: "开始使用", exact: true }).click();
    await page.getByRole("button", { name: "新建专利", exact: true }).click();
    const create = page.getByRole("dialog", { name: "新建专利" });
    await create.getByRole("textbox", { name: "专利名称" }).fill("长文档助手验收");
    await create.getByRole("radio", { name: "发明" }).check();
    await create.getByRole("button", { name: "创建专利" }).click();
    await page.getByRole("tab", { name: "说明书", exact: true }).click();
    const editor = page.getByRole("textbox", { name: "编辑 说明书" });
    await editor.press("Control+A");
    await page.keyboard.insertText(`连接杆。${"无关内容。".repeat(750)}连接杆。`);
    await page.getByRole("button", { name: "工具", exact: true }).click();
    await page.getByRole("menuitem", { name: "小栈AI助手", exact: true }).click();
    const panel = page.getByRole("complementary", { name: "小栈AI助手" });
    await panel.getByRole("textbox").fill("将“连接杆”都替换为“支撑杆”，保留其余内容。");
    await panel.getByRole("button", { name: /开始生成|开始润色/ }).click();
    const editStart = performance.now();
    await page.getByRole("button", { name: "允许并发送", exact: true }).click();
    await expect(editor.locator('[data-ai-revision-kind="insert"]')).toHaveCount(2);
    await expect(editor.locator('[data-ai-revision-kind="delete"]')).toHaveCount(2);
    const editVisible = performance.now();
    expect(lookups + answers).toBe(0);
    await panel.getByRole("textbox", { name: "继续对话" }).fill("正文里有没有这个词语？");
    const queryStart = performance.now();
    await panel.getByRole("button", { name: "发送", exact: true }).click();
    await expect(panel.getByText("在已查阅的段落中未找到该词。", { exact: true })).toBeAttached();
    expect({ lookups, answers }).toEqual({ lookups: 2, answers: 1 });
    await expect(editor.locator('[data-ai-revision-kind="insert"]')).toHaveCount(2);
    const queryVisible = performance.now();
    const first = requests[0];
    const final = requests.at(-1);
    if (!first || !final || final.phase !== "answer") throw Error("Missing model timing sample");
    const ms = Math.round;
    const sample = {
      source: "local-synthetic",
      editVisibleMs: ms(editVisible - editStart),
      beforeFirstRequestMs: ms(first.received - queryStart),
      lookupMs: ms(final.received - first.received),
      answerTransportMs: ms(final.sent - final.received),
      answerToVisibleMs: ms(queryVisible - final.sent),
      totalQueryMs: ms(queryVisible - queryStart),
      lookupRequests: lookups,
      payloadCharacters: requests.map(({ characters }) => characters),
    };
    await info.attach("assistant-timing.json", {
      body: JSON.stringify(sample, null, 2),
      contentType: "application/json",
    });
    console.log("Synthetic assistant phase timing:", JSON.stringify(sample));

    // A follow-up edits the proposed text, without accepting the first turn.
    const reviseAgain = async () => {
      await panel.getByRole("textbox", { name: "继续对话" }).fill("将“支撑杆”都替换为“导向柱”。");
      await panel.getByRole("button", { name: "发送", exact: true }).click();
      await expect(editor.locator('[data-ai-revision-kind="insert"]')).toHaveText([
        "导向柱",
        "导向柱",
      ]);
      await expect(editor.locator('[data-ai-revision-kind="delete"]')).toHaveText([
        "连接杆",
        "连接杆",
      ]);
    };
    await reviseAgain();
    await panel.getByRole("button", { name: "撤回本轮", exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: "撤回本轮", exact: true }).click();
    await expect(editor.locator('[data-ai-revision-kind="insert"]')).toHaveText([
      "支撑杆",
      "支撑杆",
    ]);
    await reviseAgain();

    // Close while the badges are mounted. Tiptap remounts the document DOM on reopen.
    await page.getByRole("button", { name: "保存", exact: true }).first().click();
    await page.getByRole("button", { name: "关闭长文档助手验收", exact: true }).click();
    const card = page.getByRole("article", { name: "长文档助手验收", exact: true });
    await expect(card).toBeVisible();
    await card.dblclick();
    await page.getByRole("tab", { name: "说明书", exact: true }).click();
    await expect(editor.locator('[data-ai-revision-kind="insert"]')).toHaveCount(2);
    await expect(editor.locator('[data-ai-revision-kind="delete"]')).toHaveCount(2);
    expect({ lookups, answers }).toEqual({ lookups: 2, answers: 1 });

    // Keep the real export IPC and packagers; replace only the native path picker.
    const outputPaths = { docx: join(root, "拟稿.docx"), pdf: join(root, "拟稿.pdf") };
    await app.evaluate(({ dialog }, paths) => {
      dialog.showSaveDialog = (async (...args: unknown[]) => {
        const options = args.at(-1) as { defaultPath?: string };
        const extension = options.defaultPath?.endsWith(".pdf") ? "pdf" : "docx";
        return { canceled: false, filePath: paths[extension] };
      }) as typeof dialog.showSaveDialog;
    }, outputPaths);

    const selectExport = async (format: "DOCX" | "PDF") => {
      await page.getByRole("button", { name: "导出", exact: true }).click();
      await page
        .getByRole("menuitem", { name: new RegExp(`^导出(?: ${format}|当前文档（${format}）)$`) })
        .click();
      const options = page.getByRole("dialog", { name: "导出专利文档" });
      await options.getByRole("combobox", { name: "导出范围" }).selectOption("single");
      await options.getByRole("button", { name: /^(?:导出|仍导出草稿)$/u }).click();
      const formatting = page.getByRole("dialog", { name: "导出前格式提醒" });
      const pending = page.getByRole("dialog", { name: "此文档含待审 AI 修订" });
      await expect(formatting.or(pending)).toBeVisible();
      if (await formatting.isVisible())
        await formatting.getByRole("button", { name: "继续导出" }).click();
      return pending;
    };
    const cancelled = await selectExport("DOCX");
    await cancelled.getByRole("button", { name: "返回审阅", exact: true }).click();
    await expect(cancelled).toBeHidden();
    await expect(readFile(outputPaths.docx)).rejects.toMatchObject({ code: "ENOENT" });

    for (const format of ["DOCX", "PDF"] as const) {
      const pending = await selectExport(format);
      await pending.getByRole("button", { name: "保留AI编辑的文字并继续", exact: true }).click();
      const result = page.getByRole("dialog", {
        name: new RegExp(`^${format} 导出(?:报告|成功)$`),
      });
      await expect(result).toBeVisible({ timeout: 25_000 });
      const path = format === "DOCX" ? outputPaths.docx : outputPaths.pdf;
      const data = await readFile(path);
      expect(data.subarray(0, format === "DOCX" ? 2 : 4).toString()).toBe(
        format === "DOCX" ? "PK" : "%PDF",
      );
      if (format === "DOCX") {
        const archive = await readDocxPackageBuffer(data, "拟稿.docx");
        const xml = new TextDecoder().decode(archive.parts.get("word/document.xml"));
        expect(xml).toContain("导向柱");
        expect(xml).not.toContain("支撑杆");
        expect(xml).not.toContain("连接杆");
      }
      await result.getByRole("button", { name: /^(?:确认|关闭)$/u }).click();
      await expect(editor.locator('[data-ai-revision-kind="insert"]')).toHaveCount(2);
      await expect(editor.locator('[data-ai-revision-kind="delete"]')).toHaveCount(2);
    }

    const printWarning = page.getByRole("dialog", { name: "此文档含待审 AI 修订" });
    const printCenter = page.getByRole("dialog", { name: "打印中心" });
    const print = page.getByRole("button", { name: "打印", exact: true });
    await print.click();
    await printWarning.getByRole("button", { name: "返回审阅", exact: true }).click();
    await expect(printCenter).toHaveCount(0);
    await print.click();
    await printWarning.getByRole("button", { name: "保留AI编辑的文字并继续", exact: true }).click();
    await expect(printCenter.getByRole("button", { name: "导出 PDF" })).toBeEnabled({
      timeout: 25_000,
    });
    await printCenter.getByRole("button", { name: "关闭打印中心" }).click();
    await expect(editor.locator('[data-ai-revision-kind="insert"]')).toHaveCount(2);
    await expect(editor.locator('[data-ai-revision-kind="delete"]')).toHaveCount(2);

    if (!(await panel.isVisible())) {
      await page.getByRole("button", { name: "工具", exact: true }).click();
      await page.getByRole("menuitem", { name: "小栈AI助手", exact: true }).click();
    }
    const original = `连接杆。${"无关内容。".repeat(750)}连接杆。`;
    const proposed = original.replaceAll("连接杆", "导向柱");
    await panel.getByRole("button", { name: "全部接受", exact: true }).click();
    await expect(editor.locator("[data-ai-revision-kind]")).toHaveCount(0);
    expect(await editor.textContent()).toBe(proposed);
    await editor.press("Control+z");
    await expect(editor.locator('[data-ai-revision-kind="insert"]')).toHaveCount(2);
    await panel.getByRole("button", { name: "更多修订操作" }).click();
    await panel.getByRole("menuitem", { name: "全部撤回" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "全部撤回", exact: true }).click();
    await expect(editor.locator("[data-ai-revision-kind]")).toHaveCount(0);
    expect(await editor.textContent()).toBe(original);
    await page.getByRole("button", { name: "保存", exact: true }).first().click();
    await page.getByRole("button", { name: "关闭长文档助手验收", exact: true }).click();
    await card.dblclick();
    await page.getByRole("tab", { name: "说明书", exact: true }).click();
    await expect(editor).toHaveText(original);
    await expect(editor.locator("[data-ai-revision-kind]")).toHaveCount(0);
    expect(errors).toEqual([]);
    expect(
      await app.evaluate(({ BaseWindow }) =>
        BaseWindow.getAllWindows().every((window) => !window.isVisible() && !window.isFocused()),
      ),
    ).toBe(true);
  } finally {
    try {
      if (app) {
        const closed = await Promise.race([
          app.close().then(() => true),
          new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 5000)),
        ]);
        if (!closed) await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
      }
    } finally {
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
    }
  }
});
