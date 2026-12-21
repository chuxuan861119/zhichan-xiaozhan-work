import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { UpdateState } from "../../../shared/updates/model";
import { SoftwareUpdates } from "./software-updates";

const notes = ["优化长文档下的滚动体验。", "改进外观设计工作台。", "修复 Word 导出排版。"];
function notice(installer?: UpdateState["installer"]) {
  const state: UpdateState = {
    currentVersion: "2.2.1",
    status: "available",
    release: {
      version: "2.2.2",
      platform: "win32",
      arch: "x64",
      publishedAt: "2026-11-28T00:00:00Z",
      notes: [...notes, "反馈邮箱：yyqc861@163.com · 反馈微信：huxiulong777"],
      downloadUrl: "https://zcxzz.cn/downloads/zhichan-work-2.2.2-windows-x64.exe",
    },
    installer,
    lastCheckedAt: null,
    notification: true,
    sourceHost: "zcxzz.cn",
    message: "发现新版本 2.2.2",
  };
  const result = { ok: true, value: state };
  const updates = {
    start: vi.fn().mockResolvedValue(result),
    read: vi.fn().mockResolvedValue(result),
    onChanged: () => () => {},
    download: vi.fn().mockResolvedValue(result),
    openDownload: vi.fn().mockResolvedValue(result),
    showInstaller: vi.fn().mockResolvedValue(result),
  };
  vi.stubGlobal("patentApi", { updates });
  render(<SoftwareUpdates />);
  return updates;
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test.each([
  { installer: { phase: "available" } as const, label: "立即更新", action: "download" },
  { installer: { phase: "partial" } as const, label: "继续下载", action: "download" },
  { installer: { phase: "error" } as const, label: "重新下载", action: "download" },
  { installer: { phase: "ready" } as const, label: "查看安装包", action: "showInstaller" },
  { installer: undefined, label: "前往官方下载", action: "openDownload" },
] as const)(
  "the $label notice contains the invitation and every note, with a direct action",
  async ({ installer, label, action }) => {
    const updates = notice(installer);
    const card = within(await screen.findByRole("complementary", { name: "新版本提醒" }));
    const content = within(card.getByRole("region", { name: "更新内容" }));
    expect(content.getByText("知产小栈邀请您加入反馈交流群")).toBeTruthy();
    expect(content.getByRole("img", { name: "QQ 群 1126433961 加群二维码" })).toBeTruthy();
    expect(content.getByText("反馈邮箱：yyqc861@163.com")).toBeTruthy();
    expect(content.getByText("反馈微信：huxiulong777")).toBeTruthy();
    expect(content.getAllByRole("listitem").map((item) => item.textContent)).toEqual(notes);
    expect(card.queryByRole("button", { name: /查看更新|查看详情/ })).toBeNull();
    fireEvent.click(card.getByRole("button", { name: label }));
    await waitFor(() => expect(updates[action]).toHaveBeenCalledExactlyOnceWith("2.2.2"));
    expect(screen.queryByRole("dialog", { name: "软件更新" })).toBeNull();
  },
);
