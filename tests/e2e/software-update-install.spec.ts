import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { APPLICATION_VERSION } from "../../src/shared/branding.js";
import { IPC_CHANNELS } from "../../src/shared/ipc/contract.js";
import { dismissWorkbenchWelcome, expect, test } from "./helpers/workbench.js";

test("Windows update requests protected close after the download and retains the installer if cancelled", async ({
  workbench,
}) => {
  test.skip(
    process.platform !== "win32" || process.env.PATENT_WORKBENCH_E2E_BACKGROUND !== "1",
    "Requires isolated Windows Electron",
  );
  test.setTimeout(90_000);
  const directory = await mkdtemp(join(tmpdir(), "installer-tls-"));
  const cert = join(directory, "cert.pem");
  const key = join(directory, "key.pem");
  const config = join(directory, "openssl.cnf");
  await writeFile(
    config,
    "[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n[dn]\nCN=127.0.0.1\n[ext]\nsubjectAltName=IP:127.0.0.1\nbasicConstraints=critical,CA:TRUE\nkeyUsage=critical,digitalSignature,keyEncipherment,keyCertSign\n",
  );
  await promisify(execFile)(process.env.PATENT_WORKBENCH_TEST_OPENSSL ?? "openssl", [
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-days",
    "1",
    "-keyout",
    key,
    "-out",
    cert,
    "-config",
    config,
  ]);
  const version = `${Number(APPLICATION_VERSION.split(".")[0]) + 1}.0.0`;
  const executable = `zhichan-work-${version}-windows-x64.exe`;
  // A non-runnable payload exercises real download and verification without starting an installer.
  const payload = Buffer.concat([Buffer.from("MZ"), Buffer.alloc(256 * 1024)]);
  const digest = createHash("sha256").update(payload).digest("hex");
  let origin = "";
  let downloads = 0;
  let holdDownload = false;
  let finishDownload: (() => void) | undefined;
  const server = createServer(
    { cert: await readFile(cert), key: await readFile(key) },
    (request, response) => {
      if (request.url === "/stable.json") {
        response.end(
          JSON.stringify({
            schemaVersion: 1,
            channel: "stable",
            releases: [
              {
                version,
                platform: "win32",
                arch: "x64",
                publishedAt: "2026-11-21T00:00:00Z",
                notes: [
                  "改进长文档的滚动和编辑体验。",
                  "优化 CAD 附图的选择与标注操作。",
                  "修复部分 Word 导出时的排版问题。",
                ],
                downloadUrl: `${origin}/downloads/${executable}`,
              },
            ],
          }),
        );
      } else if (request.url === `/downloads/${executable}.sha256`) {
        response.end(`${digest}  ${executable}\n`);
      } else if (request.url === `/downloads/${executable}`) {
        downloads++;
        response.setHeader("Content-Length", payload.length);
        response.write(payload.subarray(0, 2));
        if (holdDownload) finishDownload = () => response.end(payload.subarray(2));
        else setTimeout(() => response.end(payload.subarray(2)), 850);
      } else {
        response.writeHead(404).end();
      }
    },
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing TLS test server");
  origin = `https://127.0.0.1:${address.port}`;
  const feedBefore = process.env.PATENT_WORKBENCH_UPDATE_TEST_FEED;
  const caBefore = process.env.NODE_EXTRA_CA_CERTS;
  process.env.PATENT_WORKBENCH_UPDATE_TEST_FEED = `${origin}/stable.json`;
  process.env.NODE_EXTRA_CA_CERTS = cert;
  try {
    let profile = await workbench.launchProfile("update-install");
    let page = await profile.application.firstWindow();
    await dismissWorkbenchWelcome(page);
    const notice = page.getByRole("complementary", { name: "新版本提醒" });
    await expect(notice.getByText("改进长文档的滚动和编辑体验。")).toBeVisible();
    await expect(notice).toHaveCSS("border-top-width", "0px");
    await expect(notice).toHaveCSS("opacity", "1");
    await page.screenshot({ path: test.info().outputPath("update-notice.png") });
    // Pause the protected close so we can inspect preparing and simulate save cancellation.
    await profile.application.evaluate(({ BrowserWindow }, prepareCloseChannel) => {
      const contents = BrowserWindow.getAllWindows()[0]?.webContents;
      if (!contents) throw new Error("No workbench");
      const send = contents.send.bind(contents);
      contents.send = (channel, ...args) => {
        if (channel !== prepareCloseChannel) return send(channel, ...args);
        contents.send = send;
        void contents.executeJavaScript(
          `document.body.dataset.testCloseToken = ${JSON.stringify(args[0])}`,
        );
      };
    }, IPC_CHANNELS.applicationPrepareClose);
    await notice.getByRole("button", { name: "立即更新" }).click();
    await expect(notice.getByRole("progressbar")).toBeVisible();
    await expect(page.locator("body")).toHaveAttribute("data-test-close-token", /.+/, {
      timeout: 5000,
    });
    await expect(notice.getByText(/正在检查并保存文档/)).toBeVisible();
    await expect(notice.getByRole("button", { name: "关闭更新提醒" })).toHaveCount(0);
    await expect(notice.getByRole("button", { name: "安装并重启" })).toHaveCount(0);
    await page.screenshot({ path: test.info().outputPath("update-preparing.png") });
    expect(
      await page.evaluate(async () => {
        const token = document.body.dataset.testCloseToken;
        if (!token) throw new Error("No protected close request");
        return (await window.patentApi.application.closeResult({ token, proceed: false })).ok;
      }),
    ).toBe(true);
    await expect(notice.getByRole("button", { name: "安装并重启" })).toBeEnabled();
    await notice.getByRole("button", { name: "稍后安装" }).click();
    await expect(page.locator(".software-update-notice[data-motion='exit']")).toHaveCount(1);
    await expect(page.locator(".software-update-notice")).toHaveCount(0);

    profile = await workbench.relaunchProfile(profile);
    page = await profile.application.firstWindow();
    await dismissWorkbenchWelcome(page);
    await page.evaluate(() =>
      window.dispatchEvent(new CustomEvent("software-updates-open", { detail: { check: false } })),
    );
    const details = page.getByRole("dialog", { name: "软件更新", exact: true });
    await expect(details.getByRole("button", { name: "安装并重启" })).toBeVisible();
    expect(downloads).toBe(1);
    const closed = new Promise<void>((resolve) =>
      profile.application.once("close", () => resolve()),
    );
    await details.getByRole("button", { name: "安装并重启" }).click();
    await closed;

    // A fresh profile has no cached package and must close after a single click.
    profile = await workbench.launchProfile("update-install-save");
    page = await profile.application.firstWindow();
    await dismissWorkbenchWelcome(page);
    await page.getByRole("button", { name: "新建专利", exact: true }).click();
    const createPatent = page.getByRole("dialog", { name: "新建专利" });
    const patentName = "更新退出保存验证";
    await createPatent.getByRole("textbox", { name: "专利名称" }).fill(patentName);
    await createPatent.getByRole("radio", { name: "发明" }).check();
    await createPatent.getByRole("button", { name: "创建专利" }).click();
    await page.getByRole("tab", { name: "权利要求书", exact: true }).click();
    const claims = page.getByRole("textbox", { name: "编辑 权利要求书" });
    const update = page.getByRole("complementary", { name: "新版本提醒" });
    holdDownload = true;
    await update.getByRole("button", { name: "立即更新" }).click();
    await expect.poll(() => Boolean(finishDownload)).toBe(true);
    const exited = new Promise<void>((resolve) =>
      profile.application.once("close", () => resolve()),
    );
    await claims.click();
    await page.keyboard.press("Control+A");
    await page.keyboard.insertText("自动更新前保存");
    finishDownload?.();
    await exited;
    expect(downloads).toBe(2);

    profile = await workbench.relaunchProfile(profile);
    page = await profile.application.firstWindow();
    await dismissWorkbenchWelcome(page);
    const patent = page.getByRole("article", { name: patentName });
    await patent.getByRole("button", { name: "更多操作" }).click();
    await page.getByRole("menuitem", { name: "继续编辑", exact: true }).click();
    await page.getByRole("tab", { name: "权利要求书", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "编辑 权利要求书" })).toContainText(
      "自动更新前保存",
    );
  } finally {
    if (feedBefore === undefined) delete process.env.PATENT_WORKBENCH_UPDATE_TEST_FEED;
    else process.env.PATENT_WORKBENCH_UPDATE_TEST_FEED = feedBefore;
    if (caBefore === undefined) delete process.env.NODE_EXTRA_CA_CERTS;
    else process.env.NODE_EXTRA_CA_CERTS = caBefore;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
