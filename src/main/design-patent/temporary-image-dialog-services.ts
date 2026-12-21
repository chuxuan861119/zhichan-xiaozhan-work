import { stat } from "node:fs/promises";
import {
  type BrowserWindow,
  dialog,
  type MessageBoxOptions,
  type OpenDialogOptions,
  type SaveDialogOptions,
} from "electron";
import writeFileAtomic from "write-file-atomic";
import { TemporaryImageBatch } from "./temporary-image-batch.js";
import { TemporaryImageFiles } from "./temporary-image-files.js";
import type { TemporaryImageJobs } from "./temporary-image-jobs.js";
import { writeTemporaryImageExclusive } from "./temporary-image-output.js";

export function createTemporaryImageDialogServices(
  jobs: TemporaryImageJobs,
  parent?: BrowserWindow,
) {
  const showSaveDialog = (options: SaveDialogOptions) =>
    parent ? dialog.showSaveDialog(parent, options) : dialog.showSaveDialog(options);
  const showMessageBox = (options: MessageBoxOptions) =>
    parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options);
  const showOpenDialog = (options: OpenDialogOptions) =>
    parent ? dialog.showOpenDialog(parent, options) : dialog.showOpenDialog(options);
  const files = new TemporaryImageFiles({
    choose: async (name, format) => {
      const extensions =
        format === "jpeg" ? ["jpg", "jpeg"] : format === "tiff" ? ["tif", "tiff"] : [format];
      const selection = await showSaveDialog({
        title: "导出编辑后的图片",
        defaultPath: name,
        filters: [
          { name: format === "pdf" ? "PDF 文档" : `${format.toUpperCase()} 图片`, extensions },
        ],
      });
      return selection.canceled ? null : (selection.filePath ?? null);
    },
    exists: async (path) => {
      try {
        await stat(path);
        return true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
        throw error;
      }
    },
    confirmOverwrite: async (path) => {
      const result = await showMessageBox({
        type: "warning",
        title: "覆盖图片",
        message: "目标图片已存在，是否覆盖？",
        detail: path,
        buttons: ["取消", "覆盖"],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      return result.response === 1;
    },
    encode: (bytes, options) =>
      jobs.encode({ bytes: Uint8Array.from(bytes), options, suggestedName: "image" }),
    encodePsd: (input) => jobs.encodePsd(input),
    writeAtomic: async (path, bytes) => {
      await writeFileAtomic(path, Buffer.from(bytes));
    },
  });
  const batch = new TemporaryImageBatch({
    chooseDirectory: async () => {
      const result = await showOpenDialog({
        title: "选择批量导出目录",
        properties: ["openDirectory", "createDirectory"],
      });
      return result.canceled ? null : (result.filePaths[0] ?? null);
    },
    encode: (bytes, options) =>
      jobs.encode({ bytes: Uint8Array.from(bytes), options, suggestedName: "image" }),
    encodePsd: (input) => jobs.encodePsd(input),
    writeExclusive: writeTemporaryImageExclusive,
  });
  return { files, batch };
}
