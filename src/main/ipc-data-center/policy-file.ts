import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { app } from "electron";
import { PolicyFileSchema } from "../../shared/ipc-data-center.js";
import { PolicyLinkSchema } from "../../shared/official-websites.js";
import { resolveIpcDataRoot } from "./ipc-data-protocol.js";

const maxBytes = 64 * 1024 * 1024;
const signatures = {
  pdf: "255044462d",
  jpg: "ffd8ff",
  doc: "d0cf11e0a1b11ae1",
  docx: "504b0304",
  xlsx: "504b0304",
  zip: "504b0304",
};
async function download(url: string) {
  const response = await fetch(PolicyLinkSchema.parse(url), {
    method: "GET",
    redirect: "error",
    credentials: "omit",
    referrerPolicy: "no-referrer",
    signal: AbortSignal.timeout(30000),
  });
  if (
    response.status !== 200 ||
    !response.body ||
    Number(response.headers.get("content-length")) > maxBytes
  )
    throw Error("附件不可用");
  const reader = response.body.getReader();
  const parts: Buffer[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(parts);
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw Error("附件过大");
    }
    parts.push(Buffer.from(value));
  }
}

// Select a reviewed file by local record and position. The renderer cannot supply a URL or path.
export async function readPolicyFile(
  input: unknown,
  save: boolean,
  root = resolveIpcDataRoot({
    cwd: process.cwd(),
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
  }),
) {
  const { id, index } = PolicyFileSchema.parse(input);
  const dir = join(root, "policy");
  const records = JSON.parse(await readFile(join(dir, "texts.json"), "utf8"));
  const file = Object.hasOwn(records, id) && records[id].files[index];
  if (!file || /[\\/:*?"<>|]/.test(file.name)) throw Error("无效附件");
  const name: string = file.name;
  const extension = extname(name).slice(1).toLowerCase();
  if (!Object.hasOwn(signatures, extension) || (!save && !["pdf", "jpg"].includes(extension)))
    throw Error("无法预览");
  let bytes: Buffer;
  if (id === "bj-preexam-2026-12-04" && index === 0) {
    bytes = await readFile(join(dir, "beijing-20261204.pdf"));
    if (
      createHash("sha256").update(bytes).digest("hex") !==
      "6585c22c7fa7d84f7f8f3bc210d0a13f014d61416d9b3c7e1ece0751b8124c0c"
    )
      throw Error("附件校验失败");
  } else bytes = await download(file.url);
  if (
    !bytes
      .subarray(0, 8)
      .toString("hex")
      .startsWith(signatures[extension as keyof typeof signatures])
  )
    throw Error("附件格式错误");
  return { bytes, name, extension };
}
