import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { APPLICATION_VERSION } from "../../src/shared/branding.js";
import { dismissWorkbenchWelcome, expect, test } from "./helpers/workbench.js";

test("Windows update reveals the verified installer and keeps Work open", async ({ workbench }) => {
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
      } else if (request.url === `/downloads/${executable}?download_source=update`) {
        downloads++;
        response.setHeader("Content-Length", payload.length);
        response.write(payload.subarray(0, 2));
        setTimeout(() => response.end(payload.subarray(2)), 850);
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
    const profile = await workbench.launchProfile("update-install");
    const page = await profile.application.firstWindow();
    await dismissWorkbenchWelcome(page);
    const notice = page.getByRole("complementary", { name: "新版本提醒" });
    await expect(notice.getByText("改进长文档的滚动和编辑体验。")).toBeVisible();
    await expect(notice).toHaveCSS("border-top-width", "0px");
    await expect(notice).toHaveCSS("opacity", "1");
    await page.screenshot({ path: test.info().outputPath("update-notice.png") });
    const target = join(directory, "系统下载");
    await profile.application.evaluate(({ app, shell, BrowserWindow }, downloadPath) => {
      app.setPath("downloads", downloadPath);
      shell.showItemInFolder = (path) => {
        void BrowserWindow.getAllWindows()[0]?.webContents.executeJavaScript(
          `document.body.dataset.revealedInstaller = ${JSON.stringify(path)}`,
        );
      };
    }, target);
    await notice.getByRole("button", { name: "立即更新" }).click();
    await expect(notice.getByRole("progressbar")).toBeVisible();
    await expect(notice.getByRole("button", { name: "查看安装包" })).toBeEnabled();
    const installer = join(target, `zhichan-xiaozhan-work-${version}-Windows-x64.exe`);
    await expect(page.locator("body")).toHaveAttribute("data-revealed-installer", installer);
    expect(await readFile(installer)).toEqual(payload);
    expect(await readFile(`${installer}:Zone.Identifier`, "utf8")).toContain("ZoneId=3");
    expect(downloads).toBe(1);

    await page.locator("body").evaluate((body) => delete body.dataset.revealedInstaller);
    await notice.getByRole("button", { name: "查看安装包" }).click();
    await expect(page.locator("body")).toHaveAttribute("data-revealed-installer", installer);
    expect(downloads).toBe(1);
    await expect(page.getByRole("button", { name: "新建专利", exact: true })).toBeEnabled();

    await page.evaluate(() =>
      window.dispatchEvent(new CustomEvent("software-updates-open", { detail: { check: false } })),
    );
    const details = page.getByRole("dialog", { name: "软件更新", exact: true });
    await expect(details.getByRole("button", { name: "查看安装包" })).toBeEnabled();
    expect(downloads).toBe(1);
  } finally {
    if (feedBefore === undefined) delete process.env.PATENT_WORKBENCH_UPDATE_TEST_FEED;
    else process.env.PATENT_WORKBENCH_UPDATE_TEST_FEED = feedBefore;
    if (caBefore === undefined) delete process.env.NODE_EXTRA_CA_CERTS;
    else process.env.NODE_EXTRA_CA_CERTS = caBefore;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
