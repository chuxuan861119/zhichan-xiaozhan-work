// @vitest-environment node
import { createHash } from "node:crypto";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import type { UpdateRelease, UpdateState } from "../../shared/updates/model.js";
import { UpdateInstaller } from "./update-installer.js";
import { SoftwareUpdateService, type UpdateInstallRequest } from "./update-service.js";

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
  const installer = new UpdateInstaller(root, fetcher);
  await expect(
    installer.download(release, new AbortController().signal, () => {}),
  ).rejects.toThrow();
  expect(await installer.partialBytes(release)).toBe(3);
  await installer.download(release, new AbortController().signal, () => {});
  const restarted = new UpdateInstaller(root, fetcher);
  expect(await restarted.restore()).toEqual(release);
  expect(await readFile(await restarted.verifiedPath(release))).toEqual(bytes);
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

it("requests installation once per verified download, restores after cancellation, and prefers newer versions", async () => {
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
    if (address.endsWith(".exe"))
      return new Response(invalidInstaller ? Buffer.from("MZchanged") : bytes);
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
  const requestInstall = vi.fn<(request: UpdateInstallRequest) => void>();
  let cancelWhenPreparing: (() => void) | undefined;
  const options = {
    currentVersion: "2.2.0",
    platform: "win32",
    arch: "x64",
    statePath: join(root, "history.json"),
    installerDirectory: join(root, "installers"),
    config: { feedUrl: "https://zcxzz.cn/stable.json", downloadOrigins: ["https://zcxzz.cn"] },
    automaticAllowed: true,
    readEnabled: async () => true,
    openExternal: async () => {},
    fetcher,
    requestInstall,
    onChanged: (state: UpdateState) => {
      if (state.installer?.phase === "preparing") cancelWhenPreparing?.();
    },
  };
  const first = new SoftwareUpdateService(options);
  await first.check("automatic");
  await Promise.all([first.download(latest), first.download(latest)]);
  expect(requestInstall).toHaveBeenCalledTimes(1);
  expect((await first.check("automatic")).installer?.phase).toBe("preparing");
  const request = requestInstall.mock.calls[0]?.[0];
  expect(request).toBeDefined();
  await expect(request?.verify()).resolves.toContain("work-2.3.0.exe");
  request?.cancel();
  expect(first.state().installer?.phase).toBe("ready");
  await first.dismiss(latest, "later");
  await first.close();

  offline = true;
  const second = new SoftwareUpdateService(options);
  expect((await second.check("automatic")).installer?.phase).toBe("ready");
  await expect(second.verifiedInstaller("2.3.0")).resolves.toContain("work-2.3.0.exe");
  offline = false;
  latest = "2.4.0";
  expect(await second.check("automatic")).toMatchObject({
    release: { version: latest },
    installer: { phase: "available" },
    notification: true,
  });
  await expect(second.verifiedInstaller("2.3.0")).rejects.toThrow();
  invalidInstaller = true;
  await second.download(latest);
  expect(second.state().installer?.phase).toBe("error");
  expect(requestInstall).toHaveBeenCalledTimes(1);
  await second.close();
  const third = new SoftwareUpdateService(options);
  expect((await third.read()).release).toBeNull();
  invalidInstaller = false;
  await third.check("automatic");
  cancelWhenPreparing = () => third.cancelDownload(latest);
  await third.download(latest);
  expect(third.state().installer?.phase).toBe("ready");
  expect(requestInstall).toHaveBeenCalledTimes(1);
  await third.close();
});
