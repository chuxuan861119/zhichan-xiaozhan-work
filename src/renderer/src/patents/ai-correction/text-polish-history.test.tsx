import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import * as dialogs from "../../shared/app-dialog";
import { TextPolishHistory } from "./text-polish-history";

test("searches history, identifies running work and confirms deletion", async () => {
  const manage = vi.fn(async () => {});
  const confirm = vi.spyOn(dialogs, "confirmAppAction").mockResolvedValue(false);
  render(
    <TextPolishHistory
      items={[
        { conversationId: "a", title: "冷却结构", updatedAt: "2026-10-10", status: "running" },
        { conversationId: "b", title: "摘要", updatedAt: "2026-10-09", status: "completed" },
      ]}
      busy={false}
      onOpen={async () => {}}
      onManage={manage}
    />,
  );
  expect(screen.getByRole("button", { name: "删除冷却结构" }).hasAttribute("disabled")).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "停止冷却结构" }));
  await waitFor(() => expect(manage).toHaveBeenCalledWith("stop", "a"));
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "摘要" } });
  expect(screen.queryByRole("button", { name: "打开冷却结构" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "删除摘要" }));
  await waitFor(() => expect(confirm).toHaveBeenCalled());
  expect(manage).not.toHaveBeenCalledWith("trash", "b");
  confirm.mockResolvedValue(true);
  fireEvent.click(screen.getByRole("button", { name: "删除摘要" }));
  await waitFor(() => expect(manage).toHaveBeenCalledWith("trash", "b"));
  confirm.mockRestore();
});

test("separates archived and trashed chats and highlights literal search terms", async () => {
  const manage = vi.fn(async () => {});
  render(
    <TextPolishHistory
      items={[
        { conversationId: "a", title: "第[1]项", updatedAt: "2026-10-09" },
        { conversationId: "b", title: "旧稿", folder: "archive", updatedAt: "2026-10-08" },
        { conversationId: "c", title: "草稿", folder: "trash", updatedAt: "2026-10-07" },
      ]}
      busy={false}
      onOpen={async () => {}}
      onManage={manage}
    />,
  );
  expect(screen.queryByText("旧稿")).toBeNull();
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "[1]" } });
  expect(screen.getByText("[1]").tagName).toBe("MARK");
  fireEvent.click(screen.getByRole("button", { name: "已归档" }));
  expect(screen.getByText("旧稿")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "回收站" }));
  fireEvent.click(screen.getByRole("button", { name: "恢复草稿" }));
  await waitFor(() => expect(manage).toHaveBeenCalledWith("restore", "c"));
});

test("empty history has no search or storage instructions", () => {
  render(<TextPolishHistory items={[]} busy={false} onOpen={async () => {}} />);
  expect(screen.getByText("暂无历史对话")).toBeTruthy();
  expect(screen.queryByRole("searchbox")).toBeNull();
  expect(screen.queryByText(/对话保存在本机/)).toBeNull();
});

test("can retry a failed search and rechecks changes without polling unchanged items", async () => {
  const item = { conversationId: "a", title: "摘要", updatedAt: "2026-10-09" };
  const search = vi
    .fn()
    .mockRejectedValueOnce(new Error("failed"))
    .mockResolvedValueOnce({ ok: true, value: { history: [item] } })
    .mockResolvedValue({ ok: true, value: { history: [] } });
  vi.stubGlobal("patentApi", { aiCorrection: { polishWorkspace: search } });
  try {
    const view = (title: string) => (
      <TextPolishHistory
        items={[{ ...item, title }]}
        sessionId="s"
        busy={false}
        onOpen={async () => {}}
      />
    );
    const { rerender } = render(view("摘要"));
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "摘要" } });
    await screen.findByRole("alert");
    expect(screen.queryByText("没有匹配的对话")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await screen.findByRole("button", { name: "打开摘要" });
    rerender(view("摘要"));
    expect(screen.queryByText("正在搜索…")).toBeNull();
    rerender(view("技术领域"));
    await screen.findByText("没有匹配的对话");
    expect(search).toHaveBeenCalledTimes(3);
  } finally {
    vi.unstubAllGlobals();
  }
});
