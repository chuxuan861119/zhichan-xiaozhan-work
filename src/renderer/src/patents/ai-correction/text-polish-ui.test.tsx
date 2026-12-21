import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { TextPolishPanel } from "./text-polish-panel";

const anchor = {
  bookKind: "description" as const,
  blocks: [{ blockId: "block", blockType: "paragraph" as const, startOffset: 0, endOffset: 4 }],
  originalText: "需要润色",
  originalTextHash: "a".repeat(64),
};
const common = {
  configuredModel: {
    profileId: crypto.randomUUID(),
    providerId: "deepseek" as const,
    baseUrl: "https://api.deepseek.com",
    model: "deepseek-flash",
    displayName: "Flash",
  },
  open: true,
  status: "idle" as const,
  selection: {
    status: "ready" as const,
    text: anchor.originalText,
    characterCount: 4,
    scope: {
      kind: "selection" as const,
      bookKind: "description" as const,
      blocks: anchor.blocks,
      selectedText: anchor.originalText,
    },
  },
  result: null,
  onStart: vi.fn(),
  onCancel: vi.fn(),
  onClose: vi.fn(),
  onOpenSettings: vi.fn(),
};
const messages = [
  {
    role: "assistant" as const,
    messageId: "reply",
    turnId: "turn",
    reply: { kind: "revision" as const, message: "已优化", revisedText: "优化后的内容" },
  },
];

test("a conversation can explicitly retain the original model after a default change", async () => {
  const first = {
    profileId: crypto.randomUUID(),
    providerId: "deepseek" as const,
    baseUrl: "https://api.deepseek.com",
    model: "a",
    displayName: "Flash",
  };
  const next = { ...first, profileId: crypto.randomUUID(), model: "b", displayName: "Pro" };
  const onChangeModel = vi.fn(async () => {});
  render(
    <TextPolishPanel
      {...common}
      conversationId="c"
      model={first}
      configuredModel={next}
      profiles={[first, next]}
      onChangeModel={onChangeModel}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /切换模型/ }));
  fireEvent.click(within(screen.getByRole("group", { name: "当前对话模型" })).getByText("Flash"));
  expect(onChangeModel).toHaveBeenCalledWith(expect.objectContaining({ model: "a", pinned: true }));
});

test("a profile without a stored key is not offered for switching", async () => {
  const first = {
    profileId: crypto.randomUUID(),
    providerId: "deepseek" as const,
    baseUrl: "https://api.deepseek.com",
    model: "a",
    displayName: "Flash",
  };
  const missing = { ...first, profileId: crypto.randomUUID(), model: "b", displayName: "No key" };
  vi.stubGlobal("patentApi", {
    aiCorrection: {
      getSettings: async () => ({
        ok: true,
        value: { credentialProfileIds: [first.profileId] },
      }),
    },
  });
  try {
    render(<TextPolishPanel {...common} configuredModel={first} profiles={[first, missing]} />);
    fireEvent.click(screen.getByRole("button", { name: /切换模型/ }));
    await waitFor(() => expect(screen.queryByText("No key")).toBeNull());
    expect(screen.getByRole("button", { name: "管理模型" })).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("group", { name: "当前对话模型" })).toBeNull();
  } finally {
    vi.unstubAllGlobals();
  }
});

test("selecting model and effort affects only the next launch, Enter still submits", async () => {
  const onStart = vi.fn(async () => true);
  const profile = {
    profileId: crypto.randomUUID(),
    providerId: "deepseek" as const,
    baseUrl: "https://api.deepseek.com",
    model: "a",
    displayName: "Flash",
  };
  render(
    <TextPolishPanel
      {...common}
      configuredModel={profile}
      onStart={onStart}
      profiles={[{ ...profile, catalog: [{ id: "b", name: "Pro", levels: ["low", "max"] }] }]}
    />,
  );
  const input = screen.getByRole("textbox");
  fireEvent.change(input, { target: { value: "解释这段内容" } });
  fireEvent.click(screen.getByRole("button", { name: /切换模型.*Flash/ }));
  fireEvent.click(screen.getByRole("button", { name: "Pro" }));
  fireEvent.click(screen.getByRole("button", { name: /切换模型.*Pro/ }));
  fireEvent.click(screen.getByRole("button", { name: "最高" }));
  expect(onStart).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: "Enter" });
  expect(onStart).toHaveBeenCalledWith(
    "解释这段内容",
    expect.objectContaining({ model: "b", pinned: true, reasoningEffort: "max" }),
  );
});

test("automatic Harness preserves implicit selection polish and the full user input limit", async () => {
  vi.stubGlobal("__HARNESS_PREVIEW__", true);
  try {
    const submit = vi.fn(async () => true);
    render(<TextPolishPanel {...common} onStart={submit} />);
    const input = screen.getByRole("textbox");
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(submit).toHaveBeenCalledWith("/harness-auto 润色选中文字"));
    const full = "文".repeat(2000);
    fireEvent.change(input, { target: { value: full } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(submit).toHaveBeenLastCalledWith("/harness-auto " + full));
  } finally {
    vi.unstubAllGlobals();
  }
});

test("Harness keeps the welcome clean and shows scope beside the draft", () => {
  vi.stubGlobal("__HARNESS_PREVIEW__", true);
  try {
    render(<TextPolishPanel {...common} editBookLabel="说明书摘要" />);
    const mode = screen.getByRole("combobox", { name: "助手模式" });
    fireEvent.change(mode, { target: { value: "edit" } });
    const target = screen.getByText("修订 · 说明书摘要");
    expect(target.closest(".polish-launch-actions")).toBeNull();
    const welcome = screen.getByRole("region", { name: "新对话" });
    expect(welcome.querySelector("button")).toBeNull();
    fireEvent.change(mode, { target: { value: "read" } });
    expect(welcome.querySelector("button")).toBeNull();
    expect(welcome.textContent).toBe("从一个想法，到一段好文字。");
    expect(screen.queryByText("修订 · 说明书摘要")).toBeNull();
  } finally {
    vi.unstubAllGlobals();
  }
});

test.each([false, true])(
  "Harness lets the agent answer questions in edit mode (follow-up %s)",
  (followUp) => {
    vi.stubGlobal("__HARNESS_PREVIEW__", true);
    try {
      const submit = vi.fn(async () => true);
      render(
        <TextPolishPanel
          {...common}
          {...(followUp ? { conversationId: "c" } : {})}
          onStart={submit}
          onSend={submit}
          editBookLabel="说明书"
        />,
      );
      const mode = screen.getByRole("combobox", { name: "助手模式" });
      fireEvent.change(mode, { target: { value: "edit" } });
      const input = screen.getByRole("textbox") as HTMLTextAreaElement;
      fireEvent.change(input, { target: { value: "解释这段内容" } });
      fireEvent.keyDown(input, { key: "Enter" });
      expect(submit).toHaveBeenCalledWith("/harness-edit 解释这段内容");
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.getByText("本轮已选中 4 字")).toBeTruthy();
    } finally {
      vi.unstubAllGlobals();
    }
  },
);

test.each([
  ["/harness-edit", "edit"],
  ["/harness-auto", "standard"],
  ["/harness", "read"],
])(
  "a failed %s turn can be edited again without overwriting a newer draft or resending",
  (prefix, mode) => {
    vi.stubGlobal("__HARNESS_PREVIEW__", true);
    try {
      const onSend = vi.fn();
      const onRetry = vi.fn();
      render(
        <TextPolishPanel
          {...common}
          conversationId="failed"
          status="failed"
          canRetry
          messages={[
            { role: "user", messageId: "u", turnId: "t", text: prefix + " 修改选中文字" },
            {
              role: "system",
              messageId: "s",
              code: "context-compacted",
              summaryId: "summary",
              text: "已整理上下文",
            },
          ]}
          error="请分段修改。"
          onSend={onSend}
          onRetry={onRetry}
        />,
      );
      const input = screen.getByRole("textbox", { name: "继续对话" }) as HTMLTextAreaElement;
      const edit = screen.getByRole("button", { name: "重新编辑本轮要求" });
      fireEvent.change(input, { target: { value: "我的下一轮要求" } });
      fireEvent.click(edit);
      expect(input.value).toBe("我的下一轮要求");
      fireEvent.change(input, { target: { value: "" } });
      fireEvent.click(edit);
      expect(input.value).toBe("修改选中文字");
      expect(document.activeElement).toBe(input);
      expect((screen.getByRole("combobox") as HTMLSelectElement).value).toBe(mode);
      expect(document.body.textContent).not.toContain("/harness");
      expect(onSend).not.toHaveBeenCalled();
      expect(onRetry).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  },
);

test("read-only surfaces disable revisions and show no editing actions", () => {
  vi.stubGlobal("__HARNESS_PREVIEW__", true);
  try {
    const view = render(<TextPolishPanel {...common} canEditDocument={false} />);
    expect((screen.getByRole("option", { name: "编辑" }) as HTMLOptionElement).disabled).toBe(true);
    expect(screen.getByText("从一个想法，到一段好文字。")).toBeTruthy();
    expect((screen.getByRole("combobox") as HTMLSelectElement).value).toBe("standard");
    expect(screen.getByRole("button", { name: "只读提问" })).toBeTruthy();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "read" } });
    view.rerender(<TextPolishPanel {...common} canEditDocument />);
    expect(screen.getByRole("button", { name: "只读提问" })).toBeTruthy();
  } finally {
    vi.unstubAllGlobals();
  }
});

test("clears copied feedback when a later copy fails and supports retry", async () => {
  const onCopyText = vi
    .fn()
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(false)
    .mockResolvedValueOnce(true);
  render(
    <TextPolishPanel
      {...common}
      conversationId="copy"
      status="completed"
      messages={messages}
      onCopyText={onCopyText}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "复制" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "已复制" })).toBeTruthy());
  fireEvent.click(screen.getByRole("button", { name: "已复制" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("复制失败"));
  expect(screen.queryByRole("button", { name: "已复制" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "复制" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "已复制" })).toBeTruthy());
  expect(screen.queryByRole("alert")).toBeNull();
});

test("launch composer sends only the visible instruction", () => {
  const onStart = vi.fn();
  render(<TextPolishPanel {...common} onStart={onStart} />);
  expect(screen.queryByText("常用需求")).toBeNull();
  fireEvent.change(screen.getByRole("textbox", { name: "润色需求" }), {
    target: { value: "保留部件名称" },
  });
  fireEvent.click(screen.getByRole("button", { name: "开始润色" }));
  expect(onStart).toHaveBeenCalledWith("保留部件名称");
});

test("rejects overlong input visibly without truncating or replacing the previous draft", () => {
  render(<TextPolishPanel {...common} />);
  const input = screen.getByRole("textbox", { name: "润色需求" }) as HTMLTextAreaElement;
  fireEvent.change(input, { target: { value: "保留原要求" } });
  expect(input.hasAttribute("maxlength")).toBe(false);
  fireEvent.change(input, { target: { value: "字".repeat(2001) } });
  expect(input.value).toBe("保留原要求");
  expect(screen.getByRole("alert").textContent).toContain("未写入");
});

test("shows only the live selection indicator, never a second copy of the editor", () => {
  render(<TextPolishPanel {...common} />);
  expect(screen.getByText("本轮已选中 4 字")).toBeTruthy();
  expect(screen.queryByText("需要润色")).toBeNull();
  expect(screen.queryByRole("button", { name: "预览选中文字" })).toBeNull();
});

test("keeps stop outside the reading region and allows drafting but not sending while thinking", () => {
  render(
    <TextPolishPanel
      {...common}
      conversationId="a"
      status="running"
      phase="thinking"
      messages={messages}
    />,
  );
  const footer = screen.getByRole("group", { name: "对话操作" });
  expect(within(footer).getByRole("button", { name: "停止本轮" })).toBeTruthy();
  const input = screen.getByRole("textbox", { name: "继续对话" }) as HTMLTextAreaElement;
  fireEvent.change(input, { target: { value: "下一轮问题" } });
  expect(input.value).toBe("下一轮问题");
  expect(screen.queryByRole("button", { name: "发送" })).toBeNull();
  expect(screen.getByRole("log").contains(footer)).toBe(false);
});

test("long drafts render in full directly in the transcript", () => {
  const revisedText = "原句。".repeat(150);
  const message = {
    ...messages[0]!,
    reply: { ...messages[0]!.reply, revisedText },
  };
  render(
    <TextPolishPanel {...common} conversationId="long" status="completed" messages={[message]} />,
  );
  const draft = within(screen.getByRole("log")).getByText(revisedText);
  expect(draft.closest("details")).toBeNull();
  expect(screen.queryByText("展开完整稿件")).toBeNull();
});

test("offers a full draft reader and returns to the transcript", () => {
  // Full drafts remain available independently of failed-turn previews.
  render(
    <TextPolishPanel
      {...common}
      conversationId="a"
      status="completed"
      source={{ kind: "selection", anchor }}
      messages={messages}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "查看完整润色稿" }));
  expect(screen.getByRole("region", { name: "完整文本" }).textContent).toContain("优化后的内容");
  fireEvent.click(screen.getByRole("button", { name: "查看原文" }));
  expect(screen.getByRole("region", { name: "完整文本" }).textContent).toContain("需要润色");
  fireEvent.click(screen.getByRole("button", { name: "返回对话" }));
  expect(screen.getByRole("log")).toBeTruthy();
  expect(screen.getByRole("textbox", { name: "继续对话" })).toBeTruthy();
  expect(screen.queryByText("Enter 发送 · Shift+Enter 换行")).toBeNull();
});

test("keeps an unapplied reply in the transcript with a retry button", () => {
  const retry = vi.fn(async () => true);
  render(
    <TextPolishPanel
      {...common}
      conversationId="failed"
      status="failed"
      canRetry
      readableReply="这是一份未应用的草稿"
      error="正文未修改"
      onRetry={retry}
      messages={messages}
    />,
  );
  expect(within(screen.getByRole("log")).getByText("这是一份未应用的草稿")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "重试本轮" }));
  expect(retry).toHaveBeenCalledOnce();
});

test("restores each conversation's transcript scroll position", () => {
  const { rerender } = render(
    <TextPolishPanel {...common} conversationId="a" status="completed" messages={messages} />,
  );
  const log = screen.getByRole("log");
  Object.defineProperties(log, {
    scrollHeight: { configurable: true, value: 2000 },
    clientHeight: { configurable: true, value: 300 },
  });
  log.scrollTop = 360;
  fireEvent.scroll(log);
  rerender(<TextPolishPanel {...common} conversationId="b" status="completed" messages={[]} />);
  log.scrollTop = 0;
  fireEvent.scroll(log);
  rerender(
    <TextPolishPanel {...common} conversationId="a" status="completed" messages={messages} />,
  );
  expect(screen.getByRole("log").scrollTop).toBe(360);
});

test("rejects overlong combined requirements without truncating handwritten text", () => {
  const onStart = vi.fn();
  render(
    <TextPolishPanel
      {...common}
      onStart={onStart}
      inputDraft={{ text: "字".repeat(1995), presets: ["专业严谨"] }}
    />,
  );
  const input = screen.getByRole("textbox", { name: "润色需求" }) as HTMLTextAreaElement;
  expect(screen.getByRole("alert").textContent).toContain("超过 2000");
  expect((screen.getByRole("button", { name: "开始润色" }) as HTMLButtonElement).disabled).toBe(
    true,
  );
  expect(input.value).toBe("字".repeat(1995) + "\n表达更加专业、严谨，符合专利文书风格。");
  expect(onStart).not.toHaveBeenCalled();
});

test("does not report a new reply just because the same snapshot is refreshed", () => {
  const { rerender } = render(
    <TextPolishPanel {...common} conversationId="a" status="completed" messages={messages} />,
  );
  const log = screen.getByRole("log");
  Object.defineProperties(log, {
    scrollHeight: { configurable: true, value: 2000 },
    clientHeight: { configurable: true, value: 300 },
  });
  log.scrollTop = 140;
  fireEvent.scroll(log);
  rerender(
    <TextPolishPanel {...common} conversationId="a" status="completed" messages={[...messages]} />,
  );
  expect(screen.queryByRole("button", { name: "有新回复" })).toBeNull();
});

test("starts a newly arrived long answer at its heading", () => {
  const { rerender } = render(
    <TextPolishPanel {...common} conversationId="a" status="running" messages={[]} />,
  );
  const log = screen.getByRole("log");
  const scrollTo = vi.fn();
  Object.defineProperties(log, {
    scrollHeight: { configurable: true, value: 2000 },
    scrollTo: { value: scrollTo },
  });
  rerender(
    <TextPolishPanel {...common} conversationId="a" status="completed" messages={messages} />,
  );
  expect(scrollTo).toHaveBeenLastCalledWith({ top: 0, behavior: "auto" });
});

test("does not pin the first generation request above a continuing chat", () => {
  render(
    <TextPolishPanel
      {...common}
      conversationId="a"
      status="completed"
      source={{ kind: "generation", requirement: "长需求".repeat(300) }}
      messages={messages}
    />,
  );
  expect(screen.queryByRole("button", { name: "查看需求" })).toBeNull();
  expect(screen.queryByText("长需求".repeat(300), { exact: false })).toBeNull();
});

test("places model setup before the input so the blocked action has a visible reason", () => {
  render(<TextPolishPanel {...common} modelConfigured={false} />);
  const setup = screen.getByText("尚未配置模型");
  const input = screen.getByRole("textbox", { name: "润色需求" });
  expect(setup.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});
