// @vitest-environment node
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import type { UpdateRelease, UpdateState } from "../../shared/updates/model.js";
import { UpdateInstaller } from "./update-installer.js";
import { SoftwareUpdateService } from "./update-service.js";

it("resumes an interrupted installer and restores the verified file after restart", async () => {
  const root = await mkdtemp(join(tmpdir(), "update-installer-"));
  const release: UpdateRelease = {
    version: "2.3.0",
    platform: "win32",
    arch: "x64",
    notes: ["更新内容"],
    publishedAt: "2026-11-21T00:00:00Z",
    downloadUrl: "https://zcxzz.cn/downloads/zhichan-work-2.3.0-windows-x64.exe",
  };
  const bytes = Buffer.from("MZexample");
  const digest = createHash("sha256").update(bytes).digest("hex");
  let first = true;
  const fetcher = vi.fn<typeof fetch>(async (url, init) => {
    if (String(url).endsWith(".sha256")) {
      return new Response(`${digest}  zhichan-work-2.3.0-windows-x64.exe\n`);
    }
    expect(new URL(String(url)).searchParams.get("download_source")).toBe("update");
    if (first) {
      first = false;
      return new Response(bytes.subarray(0, 3), {
        headers: { "content-length": String(bytes.length) },
      });
    }
    expect(new Headers(init?.headers).get("range")).toBe("bytes=3-");
    return new Response(bytes.subarray(3), {
      status: 206,
      headers: { "content-range": `bytes 3-${bytes.length - 1}/${bytes.length}` },
    });
  });
  const downloads = join(root, "Downloads");
  await mkdir(downloads);
  const filename = "zhichan-xiaozhan-work-2.3.0-Windows-x64.exe";
  await writeFile(join(downloads, filename), "existing file");
  const installer = new UpdateInstaller(root, () => downloads, fetcher);
  await expect(
    installer.download(release, new AbortController().signal, () => {}),
  ).rejects.toThrow();
  expect(await installer.partialBytes(release)).toBe(3);
  await installer.download(release, new AbortController().signal, () => {});
  let destination = join(downloads, filename);
  const restarted = new UpdateInstaller(root, () => destination, fetcher);
  expect(await restarted.restore()).toEqual(release);
  await expect(restarted.verifiedPath(release)).rejects.toThrow("Downloads");
  expect(await restarted.restore()).toEqual(release);
  destination = downloads;
  const downloaded = join(downloads, "zhichan-xiaozhan-work-2.3.0-Windows-x64 (1).exe");
  expect(await restarted.verifiedPath(release)).toBe(downloaded);
  expect(await readFile(downloaded)).toEqual(bytes);
  expect(await readFile(join(downloads, filename), "utf8")).toBe("existing file");
  await expect(readFile(join(root, "work-2.3.0.exe"))).rejects.toMatchObject({ code: "ENOENT" });
  expect(await new UpdateInstaller(root, () => downloads, fetcher).restore()).toEqual(release);
  const newer = {
    ...release,
    version: "2.4.0",
    downloadUrl: release.downloadUrl.replace("2.3.0", "2.4.0"),
  };
  await expect(restarted.verifiedPath(newer)).rejects.toThrow();
  await writeFile(await restarted.verifiedPath(release), "MZmodified");
  await expect(restarted.verifiedPath(release)).rejects.toThrow("checksum");
  await expect(restarted.restore()).resolves.toBeNull();
});

it("reveals only verified installers, restores downloaded packages, and prefers newer versions", async () => {
  const root = await mkdtemp(join(tmpdir(), "update-selection-"));
  const bytes = Buffer.from("MZisolated");
  const digest = createHash("sha256").update(bytes).digest("hex");
  const url = (version: string) =>
    `https://zcxzz.cn/downloads/zhichan-work-${version}-windows-x64.exe`;
  let latest = "2.3.0";
  let offline = false;
  let invalidInstaller = false;
  const fetcher = vi.fn<typeof fetch>(async (input) => {
    if (offline) throw new Error("offline");
    const address = String(input);
    if (address.endsWith(".sha256"))
      return new Response(`${digest}  ${address.split("/").at(-1)?.slice(0, -7)}\n`);
    if (new URL(address).pathname.endsWith(".exe")) {
      return new Response(invalidInstaller ? Buffer.from("MZchanged") : bytes);
    }
    return Response.json({
      schemaVersion: 1,
      channel: "stable",
      releases: [
        {
          version: latest,
          platform: "win32",
          arch: "x64",
          notes: ["新版本"],
          publishedAt: "2026-11-21T00:00:00Z",
          downloadUrl: url(latest),
        },
      ],
    });
  });
  const revealInstaller = vi.fn(async (_path: string) => {});
  let cancelWhenVerifying: (() => void) | undefined;
  const options = {
    currentVersion: "2.2.0",
    platform: "win32",
    arch: "x64",
    statePath: join(root, "history.json"),
    installerDirectory: join(root, "installers"),
    downloadsDirectory: () => join(root, "Downloads"),
    config: { feedUrl: "https://zcxzz.cn/stable.json", downloadOrigins: ["https://zcxzz.cn"] },
    automaticAllowed: true,
    readEnabled: async () => true,
    openExternal: async () => {},
    fetcher,
    revealInstaller,
    onChanged: (state: UpdateState) => {
      if (state.installer?.phase === "verifying") cancelWhenVerifying?.();
    },
  };
  const first = new SoftwareUpdateService(options);
  await first.check("automatic");
  await Promise.all([first.download(latest), first.download(latest)]);
  expect(revealInstaller).toHaveBeenCalledExactlyOnceWith(
    join(root, "Downloads", "zhichan-xiaozhan-work-2.3.0-Windows-x64.exe"),
  );
  expect((await first.check("automatic")).installer?.phase).toBe("ready");
  await first.dismiss(latest, "later");
  await first.close();

  offline = true;
  const second = new SoftwareUpdateService(options);
  expect((await second.check("automatic")).installer?.phase).toBe("ready");
  expect(revealInstaller).toHaveBeenCalledTimes(1);
  await second.showInstaller("2.3.0");
  expect(revealInstaller).toHaveBeenCalledTimes(2);
  offline = false;
  latest = "2.4.0";
  expect(await second.check("automatic")).toMatchObject({
    release: { version: latest },
    installer: { phase: "available" },
    notification: true,
  });
  await expect(second.showInstaller("2.3.0")).rejects.toThrow();
  invalidInstaller = true;
  await second.download(latest);
  expect(second.state().installer?.phase).toBe("error");
  expect(revealInstaller).toHaveBeenCalledTimes(2);
  expect(
    await readFile(join(root, "Downloads", "zhichan-xiaozhan-work-2.3.0-Windows-x64.exe")),
  ).toEqual(bytes);
  await second.close();
  const third = new SoftwareUpdateService(options);
  expect((await third.read()).release).toBeNull();
  invalidInstaller = false;
  await third.check("automatic");
  cancelWhenVerifying = () => third.cancelDownload(latest);
  await third.download(latest);
  expect(third.state().installer?.phase).not.toBe("ready");
  expect(revealInstaller).toHaveBeenCalledTimes(2);
  cancelWhenVerifying = undefined;
  revealInstaller.mockRejectedValueOnce(new Error("Explorer unavailable"));
  await third.download(latest);
  expect(third.state().installer?.phase).toBe("ready");
  expect(third.state().message).toContain("无法打开文件位置");
  await third.showInstaller(latest);
  expect(revealInstaller).toHaveBeenLastCalledWith(
    join(root, "Downloads", "zhichan-xiaozhan-work-2.4.0-Windows-x64.exe"),
  );
  await writeFile(
    join(root, "Downloads", "zhichan-xiaozhan-work-2.4.0-Windows-x64.exe"),
    "MZchanged",
  );
  await expect(third.showInstaller(latest)).rejects.toThrow();
  expect(revealInstaller).toHaveBeenCalledTimes(4);
  await third.close();
});
