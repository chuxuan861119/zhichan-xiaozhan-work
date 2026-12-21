import { createHash } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import { copyFile, lstat, mkdir, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import writeFileAtomic from "write-file-atomic";
import { z } from "zod";
import { type UpdateRelease, UpdateReleaseSchema } from "../../shared/updates/model.js";

const ReceiptSchema = z.object({
  release: UpdateReleaseSchema,
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  downloadCopy: z.number().int().min(0).max(99).optional(),
});
type Receipt = z.infer<typeof ReceiptSchema>;
const MAX_BYTES = 2 * 1024 ** 3;
const IDLE_MS = 30_000;

export class InstallerPlacementError extends Error {}

async function markInternetDownload(path: string) {
  if (process.platform === "win32") {
    await writeFile(`${path}:Zone.Identifier`, "[ZoneTransfer]\r\nZoneId=3\r\n");
  }
}

export function installerUrl(release: UpdateRelease): URL | null {
  if (
    release.platform !== "win32" ||
    release.arch !== "x64" ||
    !/^\d+\.\d+\.\d+$/.test(release.version)
  )
    return null;
  const url = new URL(release.downloadUrl);
  return url.protocol === "https:" &&
    !url.username &&
    !url.password &&
    !url.search &&
    !url.hash &&
    url.pathname === `/downloads/zhichan-work-${release.version}-windows-x64.exe`
    ? url
    : null;
}

async function fileBytes(path: string) {
  try {
    const metadata = await lstat(path);
    if (!metadata.isFile()) throw new Error("Invalid update file");
    return metadata.size;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw error;
  }
}

async function verify(path: string, digest: string) {
  const size = await fileBytes(path);
  if (size < 2 || size > MAX_BYTES) throw new Error("Invalid update size");
  const hash = createHash("sha256");
  let first = true;
  for await (const chunk of createReadStream(path)) {
    if (first && !Buffer.from(chunk).subarray(0, 2).equals(Buffer.from("MZ")))
      throw new Error("Invalid Windows installer");
    first = false;
    hash.update(chunk);
  }
  if (hash.digest("hex") !== digest) throw new Error("Update checksum mismatch");
}

export class UpdateInstaller {
  constructor(
    private readonly directory: string,
    private readonly downloadsDirectory: () => string,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  private get receipt() {
    return join(this.directory, "ready.json");
  }

  private path(release: UpdateRelease, partial = false) {
    if (!installerUrl(release)) throw new Error("Unsupported installer");
    return join(this.directory, `work-${release.version}.exe${partial ? ".part" : ""}`);
  }

  private async readReceipt() {
    return ReceiptSchema.parse(JSON.parse(await readFile(this.receipt, "utf8")));
  }

  private downloadPath(directory: string, release: UpdateRelease, copy: number) {
    if (!installerUrl(release)) throw new Error("Unsupported installer");
    const suffix = copy === 0 ? "" : ` (${copy})`;
    return join(directory, `zhichan-xiaozhan-work-${release.version}-Windows-x64${suffix}.exe`);
  }

  private receiptPath(receipt: Receipt) {
    return receipt.downloadCopy === undefined
      ? this.path(receipt.release)
      : this.downloadPath(this.downloadsDirectory(), receipt.release, receipt.downloadCopy);
  }

  async restore(): Promise<UpdateRelease | null> {
    try {
      const ready = await this.readReceipt();
      await verify(this.receiptPath(ready), ready.digest);
      return ready.release;
    } catch {
      return null;
    }
  }

  async verifiedPath(release: UpdateRelease) {
    const ready = await this.readReceipt();
    if (
      ready.release.version !== release.version ||
      ready.release.downloadUrl !== release.downloadUrl
    )
      throw new Error("This installer is no longer the selected version");
    const path = this.receiptPath(ready);
    await verify(path, ready.digest);
    if (ready.downloadCopy !== undefined) return path;
    try {
      return await this.placeInDownloads(path, ready);
    } catch (error) {
      throw new InstallerPlacementError("Could not save installer in Downloads", { cause: error });
    }
  }

  private async placeInDownloads(source: string, ready: Receipt) {
    const directory = this.downloadsDirectory();
    await mkdir(directory, { recursive: true });
    await markInternetDownload(source);
    for (let copy = 0; copy <= 99; copy++) {
      const destination = this.downloadPath(directory, ready.release, copy);
      let created = false;
      try {
        // Exclusive creation keeps user downloads intact even if another process races us.
        await copyFile(source, destination, constants.COPYFILE_EXCL);
        created = true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        const identical = await verify(destination, ready.digest).then(
          () => true,
          () => false,
        );
        if (!identical) continue;
      }
      try {
        await markInternetDownload(destination);
      } catch (error) {
        if (created) await rm(destination, { force: true }).catch(() => {});
        throw error;
      }
      await writeFileAtomic(this.receipt, JSON.stringify({ ...ready, downloadCopy: copy }), {
        mode: 0o600,
      });
      await rm(source, { force: true }).catch(() => {});
      return destination;
    }
    throw new Error("No free installer filename in Downloads");
  }

  partialBytes(release: UpdateRelease) {
    return fileBytes(this.path(release, true));
  }

  async cachedBytes(release: UpdateRelease) {
    const ready = await this.readReceipt();
    if (ready.release.downloadUrl !== release.downloadUrl) return 0;
    return fileBytes(this.receiptPath(ready));
  }

  private async checksum(url: URL, signal: AbortSignal) {
    const response = await this.fetcher(`${url.href}.sha256`, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(IDLE_MS)]),
      credentials: "omit",
      redirect: "error",
    });
    const reader = response.body?.getReader();
    if (!reader) throw new Error("Missing installer checksum");
    let line = "";
    try {
      if (!response.ok) throw new Error("Missing installer checksum");
      const decoder = new TextDecoder();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        line += decoder.decode(value, { stream: true });
        if (line.length > 512) throw new Error("Invalid checksum response");
      }
      line += decoder.decode();
    } finally {
      await reader.cancel().catch(() => {});
    }
    const match = /^([a-fA-F0-9]{64})[ \t]+\*?([^\s]+)\s*$/.exec(line);
    if (!match?.[1] || match[2] !== url.pathname.split("/").at(-1))
      throw new Error("Checksum does not identify this installer");
    return match[1].toLowerCase();
  }

  async download(
    release: UpdateRelease,
    signal: AbortSignal,
    progress: (received: number, total?: number) => void,
    verifying: () => void = () => {},
  ) {
    const url = installerUrl(release);
    if (!url) throw new Error("Unsupported installer");
    const partial = this.path(release, true);
    const final = this.path(release);
    const digest = await this.checksum(url, signal);
    const previous = await this.readReceipt().catch(() => null);
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    let offset = await fileBytes(partial);
    if (offset > MAX_BYTES) {
      await rm(partial);
      offset = 0;
    }
    const stalled = new AbortController();
    let timer = setTimeout(() => stalled.abort(), IDLE_MS);
    const combined = AbortSignal.any([signal, stalled.signal]);
    url.searchParams.set("download_source", "update");
    const request = (start: number) =>
      this.fetcher(url.href, {
        credentials: "omit",
        redirect: "error",
        signal: combined,
        headers: start ? { Range: `bytes=${start}-` } : {},
      });
    try {
      let response = await request(offset);
      if (offset && response.status === 416) {
        await response.body?.cancel();
        offset = 0;
        response = await request(0);
      }
      const reader = response.body?.getReader();
      if (!reader) throw new Error("Missing installer body");
      try {
        let total: number | undefined;
        if (response.status === 206 && offset > 0) {
          const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(
            response.headers.get("content-range") ?? "",
          );
          if (!range || Number(range[1]) !== offset || Number(range[2]) !== Number(range[3]) - 1)
            throw new Error("Invalid installer range");
          total = Number(range[3]);
        } else if (response.status === 200) {
          offset = 0;
          const length = response.headers.get("content-length");
          total = length === null ? undefined : Number(length);
        } else throw new Error("Installer download failed");
        if (
          total !== undefined &&
          (!Number.isSafeInteger(total) || total <= offset || total > MAX_BYTES)
        )
          throw new Error("Invalid installer size");
        const file = await open(partial, offset ? "a" : "w", 0o600);
        try {
          progress(offset, total);
          let received = offset;
          for (;;) {
            combined.throwIfAborted();
            const { done, value } = await reader.read();
            if (done) break;
            clearTimeout(timer);
            timer = setTimeout(() => stalled.abort(), IDLE_MS);
            received += value.byteLength;
            if (received > (total ?? MAX_BYTES))
              throw new Error("Installer exceeded expected size");
            await file.writeFile(value);
            progress(received, total);
          }
          if (total !== undefined && total !== received)
            throw new Error("Installer download incomplete");
        } finally {
          await file.close();
        }
      } finally {
        await reader.cancel().catch(() => {});
      }
      signal.throwIfAborted();
      verifying();
      try {
        await verify(partial, digest);
      } catch (error) {
        await rm(partial, { force: true });
        throw error;
      }
      signal.throwIfAborted();
      await rename(partial, final);
      await writeFileAtomic(this.receipt, JSON.stringify({ release, digest }), { mode: 0o600 });
      if (previous && previous.release.version !== release.version) {
        await rm(this.path(previous.release), { force: true }).catch(() => {});
        await rm(this.path(previous.release, true), { force: true }).catch(() => {});
      }
    } finally {
      clearTimeout(timer);
    }
  }
}
