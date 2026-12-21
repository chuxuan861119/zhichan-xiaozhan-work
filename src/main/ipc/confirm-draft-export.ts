import { BrowserWindow, dialog } from "electron";
import type { OwnedDialogEvent } from "./owned-native-dialog.js";

/** Confirm only documents actually included in the checked export snapshot. */
export async function confirmDraftExport(event: OwnedDialogEvent, affected: string[]) {
  if (!affected.length) return true;
  const owner = BrowserWindow.fromWebContents(event.sender);
  if (!owner) throw new Error("导出窗口不可用。");
  const visible = affected.slice(0, 10).join("、");
  const omitted = affected.length > 10 ? `等 ${affected.length} 项` : "";
  const result = await dialog.showMessageBox(owner, {
    type: "warning",
    title: "此文档含待审 AI 修订",
    message: "所选文档含待审 AI 修订。",
    detail: `${visible}${omitted}\n\n按拟稿输出将包含新增文字、排除拟删文字，原文档中的标记会保留。`,
    buttons: ["返回审阅", "保留AI编辑的文字并继续"],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  });
  return result.response === 1;
}
