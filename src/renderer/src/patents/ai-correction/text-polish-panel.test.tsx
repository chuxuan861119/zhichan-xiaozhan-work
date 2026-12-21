import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";
import * as appDialogs from "../../shared/app-dialog";
import { TextPolishPanel } from "./text-polish-panel";

const harness = {
  configuredModel: {
    profileId: crypto.randomUUID(),
    providerId: "deepseek" as const,
    baseUrl: "https://api.deepseek.com",
    model: "deepseek-flash",
    displayName: "Flash",
  },
};
const common = {
  open: true,
  status: "idle" as const,
  selection: { status: "empty" as const },
  result: null,
  onStart: vi.fn(),
  onCancel: vi.fn(),
  onClose: vi.fn(),
  onOpenHistory: vi.fn(),
  onOpenSettings: vi.fn(),
};

describe("text polish panel", () => {
  test("routes automatic launches and follow-ups only on the official DeepSeek endpoint", async () => {
    vi.stubGlobal("__HARNESS_PREVIEW__", true);
    try {
      const submit = vi.fn(async () => true);
      const view = render(<TextPolishPanel {...common} {...harness} onStart={submit} />);
      const send = async (text: string) => {
        const input = screen.getByRole("textbox");
        fireEvent.change(input, { target: { value: text } });
        await act(async () => {
          fireEvent.keyDown(input, { key: "Enter" });
        });
      };
      await send("这段顺一下");
      expect(submit).toHaveBeenCalledWith("/harness-auto 这段顺一下");
      view.rerender(
        <TextPolishPanel {...common} {...harness} conversationId="c" onSend={submit} />,
      );
      await send("再短点");
      expect(submit).toHaveBeenLastCalledWith("/harness-auto 再短点");
      view.rerender(
        <TextPolishPanel
          {...common}
          configuredModel={{ ...harness.configuredModel, baseUrl: "https://example.com" }}
          onStart={submit}
        />,
      );
      expect(screen.queryByRole("combobox", { name: "助手模式" })).toBeNull();
      await send("解释术语");
      expect(submit).toHaveBeenLastCalledWith("解释术语");
    } finally {
      vi.unstubAllGlobals();
    }
  });
  test.each([false, true])(
    "reference needs approval and stays read-only (Harness %s)",
    async (enabled) => {
      vi.stubGlobal("__HARNESS_PREVIEW__", enabled);
      const onStart = vi.fn(async () => true);
      const ask = vi
        .spyOn(appDialogs, "confirmAppAction")
        .mockResolvedValueOnce(false)
        .mockResolvedValueOnce(true);
      vi.stubGlobal("patentApi", {
        aiCorrection: { polishWorkspace: async () => ({ ok: true, value: { patentNotes: "" } }) },
      });
      try {
        render(
          <TextPolishPanel
            {...common}
            {...harness}
            onStart={onStart}
            tools={{
              patentId: "p",
              sessionId: "s",
              editor: null,
              reviewByTurn: {},
              snapshot: () => ({ books: [], referenceMarks: [] }) as never,
              apply: () => false,
              locate: async () => {},
            }}
          />,
        );
        fireEvent.click(screen.getByRole("button", { name: "专利工具" }));
        const tab = screen.getByRole("button", { name: "参考材料" }) as HTMLButtonElement;
        await waitFor(() => expect(tab.disabled).toBe(false));
        fireEvent.click(tab);
        fireEvent.change(screen.getByRole("textbox", { name: "核对参考文字" }), {
          target: { value: "技术交底" },
        });
        fireEvent.click(screen.getByRole("button", { name: "附到本轮" }));
        const input = screen.getByRole("textbox", { name: "生成需求" });
        fireEvent.change(input, { target: { value: "修改全文" } });
        const send = screen.getByRole("button", { name: enabled ? "只读提问" : "开始生成" });
        if (enabled) {
          expect((screen.getByRole("option", { name: "编辑" }) as HTMLOptionElement).disabled).toBe(
            true,
          );
        } else {
          fireEvent.click(send);
          expect(ask).not.toHaveBeenCalled();
          expect(onStart).not.toHaveBeenCalled();
          fireEvent.change(input, { target: { value: "解释术语" } });
        }
        await act(async () => {
          fireEvent.click(send);
        });
        expect(onStart).not.toHaveBeenCalled();
        await act(async () => {
          fireEvent.click(send);
        });
        expect(onStart).toHaveBeenCalledWith(
          enabled ? "/harness-auto 修改全文" : "解释术语",
          undefined,
          "技术交底",
        );
      } finally {
        ask.mockRestore();
        vi.unstubAllGlobals();
      }
    },
  );
  test("does not mix earlier edit feedback with a failed turn", () => {
    render(
      <TextPolishPanel
        {...common}
        conversationId="failed"
        status="failed"
        error="本轮失败"
        editNotice="已在目标文档添加待审 AI 标记。"
      />,
    );
    expect(screen.getByText("本轮失败")).toBeTruthy();
    expect(screen.queryByText("已在目标文档添加待审 AI 标记。")).toBeNull();
  });

  test("keep the initial read-only mode and prompt if authorization is cancelled", async () => {
    vi.stubGlobal("__HARNESS_PREVIEW__", true);
    try {
      const onStart = vi.fn(async () => false);
      render(<TextPolishPanel {...common} {...harness} onStart={onStart} />);
      const mode = screen.getByRole("combobox", { name: "助手模式" }) as HTMLSelectElement;
      fireEvent.change(mode, { target: { value: "read" } });
      fireEvent.change(screen.getByRole("textbox", { name: "生成需求" }), {
        target: { value: "修改说明书" },
      });
      const send = screen.getByRole("button", { name: "只读提问" });
      await act(async () => {
        fireEvent.click(send);
      });
      expect(mode.value).toBe("read");
      onStart.mockResolvedValue(true);
      await act(async () => {
        fireEvent.click(send);
      });
      expect(onStart).toHaveBeenNthCalledWith(2, "/harness 修改说明书");
      expect(mode.value).toBe("standard");
    } finally {
      vi.unstubAllGlobals();
    }
  });
  test("read-only survives follow-ups and Harness stays off outside previews", async () => {
    const onSend = vi.fn(async () => true);
    const panel = () => (
      <TextPolishPanel {...common} {...harness} conversationId="preview" onSend={onSend} />
    );
    const view = render(panel());
    expect(screen.queryByText("仅对话")).toBeNull();
    vi.stubGlobal("__HARNESS_PREVIEW__", true);
    try {
      view.rerender(panel());
      const mode = screen.getByRole("combobox", { name: "助手模式" }) as HTMLSelectElement;
      fireEvent.change(mode, { target: { value: "read" } });
      fireEvent.change(screen.getByRole("textbox", { name: "继续对话" }), {
        target: { value: "支架是什么？" },
      });
      fireEvent.click(screen.getByRole("button", { name: "发送" }));
      await waitFor(() => expect(onSend).toHaveBeenCalledWith("/harness 支架是什么？"));
      expect(mode.value).toBe("read");
      fireEvent.change(mode, { target: { value: "edit" } });
      fireEvent.change(screen.getByRole("textbox", { name: "继续对话" }), {
        target: { value: "修改选中文字" },
      });
      fireEvent.click(screen.getByRole("button", { name: "发送" }));
      await waitFor(() => expect(onSend).toHaveBeenCalledWith("/harness-edit 修改选中文字"));
    } finally {
      vi.unstubAllGlobals();
    }
  });
  test("continuation includes newer requirements after the existing summary", async () => {
    render(
      <TextPolishPanel
        {...common}
        conversationId="current"
        onManageHistory={async () => {}}
        source={{ kind: "generation", requirement: "用方案一" }}
        messages={[
          { role: "user", messageId: "old", turnId: "old-turn", text: "用方案一" },
          {
            role: "user",
            messageId: "new",
            turnId: "new-turn",
            text: "/harness-edit 改用方案二，保留铜材质",
          },
        ]}
        summary={{
          summaryId: "summary",
          coveredThroughMessageId: "old",
          items: [
            {
              kind: "requirement",
              text: "用方案一",
              sourceMessageIds: ["old"],
              evidenceQuotes: ["方案一"],
            },
          ],
        }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "历史对话" }));
    fireEvent.click(await screen.findByRole("button", { name: "携带约定开启新对话" }));
    const text = (screen.getByRole("textbox", { name: "衔接约定" }) as HTMLTextAreaElement).value;
    expect(text).toContain("用方案一");
    expect(text).not.toContain("/harness");
    expect(text).toContain("改用方案二，保留铜材质");
    expect(text.indexOf("方案一")).toBeLessThan(text.indexOf("方案二"));
  });
  test("reviews continuation before creating a new chat without sending automatically", async () => {
    const onManageHistory = vi.fn(async () => {});
    const onSend = vi.fn();
    render(
      <TextPolishPanel
        {...common}
        conversationId="current"
        onManageHistory={onManageHistory}
        onSend={onSend}
        source={{ kind: "generation", requirement: "保留部件名称" }}
        latestValidDraft="最新完整稿"
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "历史对话" }));
    fireEvent.click(await screen.findByRole("button", { name: "携带约定开启新对话" }));
    fireEvent.change(screen.getByRole("textbox", { name: "衔接约定" }), {
      target: { value: "只保留确认的术语" },
    });
    fireEvent.click(screen.getByRole("button", { name: "确认并新建" }));
    await waitFor(() =>
      expect(onManageHistory).toHaveBeenCalledWith("continue-new", "current", "只保留确认的术语"),
    );
    expect(await screen.findByRole("textbox", { name: "继续对话" })).toBeTruthy();
    expect(onSend).not.toHaveBeenCalled();
  });

  test("adds new selected material only when explicitly requested and keeps existing instructions", () => {
    render(
      <TextPolishPanel
        {...common}
        conversationId="current"
        selection={{
          status: "ready",
          text: "新增技术材料",
          characterCount: 6,
          scope: { kind: "selection", bookKind: "description", blocks: [] },
        }}
      />,
    );
    const input = screen.getByRole("textbox", { name: "继续对话" }) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "原来的要求" } });
    expect(input.value).not.toContain("新增技术材料");
    expect(screen.queryByRole("textbox", { name: "本轮参考文字" })).toBeNull();
  });
  test("does not send invisible legacy reference material", async () => {
    const onSend = vi.fn(async () => false);
    render(
      <TextPolishPanel
        {...common}
        conversationId="ref"
        inputDraft={{ text: "解释", presets: [], referenceText: "旧附件" }}
        onSend={onSend}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    await waitFor(() => expect(onSend).toHaveBeenCalledWith("解释"));
  });
  test("shows the current summary batch and a carried draft before the first send", () => {
    const { rerender } = render(
      <TextPolishPanel {...common} conversationId="carried" latestValidDraft="携带稿" />,
    );
    expect(screen.getByText("已携带约定和最新稿 · 尚未发送")).toBeTruthy();
    rerender(
      <TextPolishPanel
        {...common}
        conversationId="carried"
        status="running"
        phase="summarizing"
        summaryBatch={3}
      />,
    );
    expect(screen.getByText(/第 3 批/)).toBeTruthy();
  });
  test.each([false, true])(
    "clears only the accepted conversation draft after switching (edited: %s)",
    async (edited) => {
      let resolve!: (value: boolean) => void;
      const onSend = vi.fn(
        () =>
          new Promise<boolean>((done) => {
            resolve = done;
          }),
      );
      const changeA = vi.fn();
      const changeB = vi.fn();
      const propsA = {
        ...common,
        conversationId: "a",
        inputDraft: { text: "A 的问题", presets: [] },
        onInputDraftChange: changeA,
        onSend,
      };
      const { rerender } = render(<TextPolishPanel {...propsA} />);
      fireEvent.click(screen.getByRole("button", { name: "发送" }));
      if (edited)
        rerender(<TextPolishPanel {...propsA} inputDraft={{ text: "A 新草稿", presets: [] }} />);
      rerender(
        <TextPolishPanel
          {...common}
          conversationId="b"
          inputDraft={{ text: edited ? "A 的问题" : "B 的草稿", presets: [] }}
          onInputDraftChange={changeB}
          onSend={onSend}
        />,
      );
      // Flush the acknowledgement while B is visible; its contents cannot govern A's draft.
      await act(async () => resolve(true));
      expect(onSend).toHaveBeenCalledOnce();
      if (edited) expect(changeA).not.toHaveBeenCalled();
      else expect(changeA).toHaveBeenCalledWith({ text: "", presets: [] });
      expect(changeB).not.toHaveBeenCalled();
    },
  );
  test("allows new and historical conversations while another reply is running", async () => {
    const onReset = vi.fn(async () => {});
    const onOpenHistory = vi.fn(async () => {});
    render(
      <TextPolishPanel
        {...common}
        status="running"
        conversationId="running"
        onReset={onReset}
        onOpenHistory={onOpenHistory}
        history={[
          { conversationId: "other", title: "另一个对话", updatedAt: "2026-09-13T00:00:00Z" },
        ]}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "新对话" }));
    await waitFor(() => expect(onReset).toHaveBeenCalledOnce());
    await waitFor(() =>
      expect((screen.getByRole("button", { name: "历史对话" }) as HTMLButtonElement).disabled).toBe(
        false,
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "历史对话" }));
    fireEvent.click(await screen.findByRole("button", { name: /另一个对话/ }));
    await waitFor(() => expect(onOpenHistory).toHaveBeenCalledWith("other"));
    expect(common.onCancel).not.toHaveBeenCalled();
  });
  test("keeps a pending history read and its error inside its own patent", async () => {
    let reject!: (error: Error) => void;
    const onRefreshHistory = () =>
      new Promise<void>((_resolve, fail) => {
        reject = fail;
      });
    const props = {
      ...common,
      onReset: vi.fn(async () => {}),
      onOpenHistory: vi.fn(async () => {}),
      onRefreshHistory,
    };
    const { rerender } = render(<TextPolishPanel {...props} documentKey="patent-a" />);
    fireEvent.click(screen.getByRole("button", { name: "历史对话" }));
    rerender(<TextPolishPanel {...props} documentKey="patent-b" />);
    expect((screen.getByRole("button", { name: "新对话" }) as HTMLButtonElement).disabled).toBe(
      false,
    );
    reject(new Error("A 的历史读取失败"));
    await waitFor(() => expect(screen.queryByText("A 的历史读取失败")).toBeNull());
    rerender(<TextPolishPanel {...props} documentKey="patent-a" />);
    expect(await screen.findByText("A 的历史读取失败")).toBeTruthy();
  });
  test("requires confirmation of a changed model and never auto-sends the draft", async () => {
    const model = {
      profileId: "old",
      providerId: "deepseek",
      displayName: "旧配置",
      baseUrl: "https://api.deepseek.com",
      model: "deepseek-chat",
    };
    const target = {
      ...model,
      profileId: "new",
      displayName: "新配置",
      model: "deepseek-reasoner",
    };
    const onChangeModel = vi.fn(async () => {});
    const onSend = vi.fn(async () => true);
    render(
      <TextPolishPanel
        {...common}
        conversationId="conversation"
        model={model}
        configuredModel={target}
        inputDraft={{ text: "继续完善", presets: [] }}
        onChangeModel={onChangeModel}
        onSend={onSend}
      />,
    );
    expect((screen.getByRole("button", { name: "发送" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "确认使用新配置继续" }));
    await waitFor(() => expect(onChangeModel).toHaveBeenCalledWith(target));
    expect(onSend).not.toHaveBeenCalled();
    expect((screen.getByRole("textbox", { name: "继续对话" }) as HTMLTextAreaElement).value).toBe(
      "继续完善",
    );
  });
  test("offers explicit recovery for a corrupt history row", async () => {
    const onRecoverHistory = vi.fn(async () => {});
    render(
      <TextPolishPanel
        {...common}
        onOpenHistory={vi.fn(async () => {})}
        history={[
          { conversationId: "bad", title: "无法读取的历史对话", updatedAt: "", error: "损坏" },
        ]}
        onRecoverHistory={onRecoverHistory}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "历史对话" }));
    fireEvent.click(await screen.findByRole("button", { name: "保留异常文件并隔离此对话" }));
    await waitFor(() => expect(onRecoverHistory).toHaveBeenCalledWith("bad"));
  });
  test("new conversations show the original tagline without shortcuts", () => {
    render(<TextPolishPanel {...common} />);
    const welcome = screen.getByRole("region", { name: "新对话" });
    expect(welcome.textContent).toBe("从一个想法，到一段好文字。");
    expect(welcome.querySelector("button")).toBeNull();
  });
  test("places the compact model label beside send, not in the title", () => {
    render(
      <TextPolishPanel
        {...common}
        conversationId="minimal"
        configuredModelName="深度求索 · DeepSeek V4.1 Flash"
      />,
    );
    const label = screen.getByText("DeepSeek V4.1 Flash");
    expect(label.closest("header")).toBeNull();
    expect(label.nextElementSibling?.getAttribute("aria-label")).toBe("发送");
    expect(screen.queryByPlaceholderText("描述你的想法...")).toBeNull();
    expect(screen.queryByText("0/2000")).toBeNull();
  });
  test("uses accessible symbol actions in the minimal conversation layout", () => {
    const { rerender } = render(
      <TextPolishPanel {...common} conversationId="minimal" onSend={vi.fn()} />,
    );
    const send = screen.getByRole("button", { name: "发送" });
    expect(send.textContent).toBe("");
    expect(send.querySelector("svg")).not.toBeNull();
    rerender(<TextPolishPanel {...common} conversationId="minimal" status="running" />);
    const stop = screen.getByRole("button", { name: "停止本轮" });
    expect(stop.textContent).toBe("");
    expect(stop.querySelector("svg")).not.toBeNull();
  });
  test("offers expansion and history without discarding the supplied input draft", async () => {
    const onInputDraftChange = vi.fn();
    const onOpenHistory = vi.fn(async () => {});
    render(
      <TextPolishPanel
        {...common}
        inputDraft={{ text: "恢复的需求", presets: [] }}
        onInputDraftChange={onInputDraftChange}
        history={[
          { conversationId: "old", title: "旧对话需求", updatedAt: "2026-09-07T00:00:00Z" },
        ]}
        onOpenHistory={onOpenHistory}
      />,
    );
    expect((screen.getByRole("textbox", { name: "生成需求" }) as HTMLTextAreaElement).value).toBe(
      "恢复的需求",
    );
    fireEvent.click(screen.getByRole("button", { name: "展开小栈AI助手面板" }));
    expect(
      screen.getByRole("complementary", { name: "小栈AI助手" }).classList.contains("is-expanded"),
    ).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "历史对话" }));
    fireEvent.click(await screen.findByRole("button", { name: /旧对话需求/ }));
    expect(onOpenHistory).toHaveBeenCalledWith("old");
  });
  test("renders only the answer from a historical turn even when legacy reasoning exists", () => {
    const props = {
      ...common,
      conversationId: "conversation",
      messages: [
        {
          role: "assistant" as const,
          messageId: "reply",
          turnId: "turn",
          reply: {
            kind: "answer" as const,
            message: "回复正文",
            harnessUsage: { requests: 2, totalTokens: 80 },
          },
        },
      ],
      reasoningByTurn: { turn: { text: "保留的思考文字", truncated: false } },
    };
    const { rerender } = render(<TextPolishPanel {...props} status="completed" />);
    expect(screen.getByText("回复正文")).toBeTruthy();
    expect(screen.queryAllByText(/保留的思考文字|思考过程|次调用/)).toHaveLength(0);
    expect(screen.queryByRole("button", { name: /思考过程/ })).toBeNull();
    rerender(
      <TextPolishPanel
        {...props}
        status="running"
        harnessActivity="正在查阅 · 说明书 · 文本块 3"
      />,
    );
    expect(screen.getByText("回复正文")).toBeTruthy();
    expect(screen.queryAllByText(/保留的思考文字|思考过程|文本块 3/)).toHaveLength(0);
  });
  test("prompts for a valid selection, applies a common requirement, and handles model setup", () => {
    const onOpenSettings = vi.fn();
    const onStart = vi.fn();
    const { rerender } = render(
      <TextPolishPanel
        {...common}
        modelConfigured={false}
        onOpenSettings={onOpenSettings}
        onStart={onStart}
      />,
    );

    expect(screen.queryByText("未选中文字")).toBeNull();
    expect(screen.getByText("尚未配置模型")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "配置模型" }));
    expect(onOpenSettings).toHaveBeenCalledOnce();
    expect((screen.getByRole("button", { name: "开始生成" }) as HTMLButtonElement).disabled).toBe(
      true,
    );

    rerender(
      <TextPolishPanel
        {...common}
        modelConfigured
        selection={{
          status: "ready",
          text: "需要润色",
          characterCount: 4,
          scope: { bookKind: "description", blocks: [], selectedText: "需要润色" } as never,
        }}
        onStart={onStart}
      />,
    );
    expect(screen.getByText("本轮已选中 4 字")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "预览选中文字" })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "常用润色需求" })).toBeNull();
    fireEvent.change(screen.getByRole("textbox", { name: "润色需求" }), {
      target: { value: "专业严谨" },
    });
    expect((screen.getByRole("textbox", { name: "润色需求" }) as HTMLTextAreaElement).value).toBe(
      "专业严谨",
    );
    fireEvent.click(screen.getByRole("button", { name: "开始润色" }));
    expect(onStart).toHaveBeenCalledWith("专业严谨");
  });

  test("initial input uses Enter to send and Shift Enter to retain a newline", () => {
    const onStart = vi.fn();
    render(<TextPolishPanel {...common} onStart={onStart} />);
    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "请解释结构" } });
    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    expect(onStart).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onStart).toHaveBeenCalledWith("请解释结构");
  });

  test("damaged history is visible but does not disable starting a new dialogue", () => {
    render(
      <TextPolishPanel
        {...common}
        history={[
          {
            conversationId: "damaged",
            title: "无法读取的历史对话",
            updatedAt: "",
            error: "原文件已保留",
          },
        ]}
        onOpenHistory={async () => undefined}
      />,
    );
    expect(screen.getByRole("status").textContent).toContain("部分历史对话无法读取");
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "起草背景技术" } });
    expect((screen.getByRole("button", { name: "开始生成" }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  test("persists preset text and clears legacy hidden selections", () => {
    const onInputDraftChange = vi.fn();
    render(
      <TextPolishPanel
        {...common}
        inputDraft={{ text: "旧需求", presets: ["专业严谨"] }}
        onInputDraftChange={onInputDraftChange}
      />,
    );
    fireEvent.change(screen.getByRole("textbox", { name: "生成需求" }), {
      target: { value: "旧需求\n表达更加专业、严谨，符合专利文书风格。\n生成背景技术" },
    });
    expect(onInputDraftChange).toHaveBeenCalledWith({
      text: "旧需求\n表达更加专业、严谨，符合专利文书风格。\n生成背景技术",
      presets: [],
    });
  });

  test("keeps stop available without reasoning controls and supports copying the final answer", () => {
    const onCancel = vi.fn();
    const { rerender } = render(
      <TextPolishPanel
        {...common}
        status="running"
        phase="thinking"
        {...{ reasoning: "正在比较措辞" }}
        onCancel={onCancel}
      />,
    );

    expect(screen.getByRole("region", { name: "正在思考" })).toBeTruthy();
    expect(screen.queryByText("正在比较措辞")).toBeNull();
    expect(screen.queryByRole("button", { name: /思考过程/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "停止思考" }));
    expect(onCancel).toHaveBeenCalledOnce();

    rerender(
      <TextPolishPanel
        {...common}
        status="completed"
        result={{
          anchor: {
            bookKind: "description",
            blocks: [
              {
                blockId: "00000000-0000-4000-8000-000000000901",
                blockType: "paragraph",
                startOffset: 0,
                endOffset: 4,
              },
            ],
            originalText: "需要润色",
            originalTextHash: "a".repeat(64),
          },
          polishedText: "需要优化表述",
        }}
        error="复制失败，请重试。"
      />,
    );
    expect(screen.getByText("需要优化表述")).toBeTruthy();
    expect(screen.getByRole("button", { name: "关闭" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "替换原文" })).toBeNull();
    const copy = screen.getByRole("button", { name: "复制润色稿" });
    expect(copy.textContent).toBe("");
    expect(copy.querySelector("svg")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("复制失败");
  });

  test("uses a required generation request without selection and only offers copying generated text", () => {
    const onStart = vi.fn();
    const onCopy = vi.fn(() => true);
    const { rerender } = render(
      <TextPolishPanel {...common} modelConfigured onStart={onStart} onCopyText={onCopy} />,
    );

    expect(screen.queryByText("未选中文字")).toBeNull();
    const action = screen.getByRole("button", { name: "开始生成" }) as HTMLButtonElement;
    expect(action.disabled).toBe(true);
    fireEvent.change(screen.getByRole("textbox", { name: "生成需求" }), {
      target: { value: "起草一段技术背景。" },
    });
    expect((screen.getByRole("button", { name: "开始生成" }) as HTMLButtonElement).disabled).toBe(
      false,
    );
    fireEvent.click(screen.getByRole("button", { name: "开始生成" }));
    expect(onStart).toHaveBeenCalledWith("起草一段技术背景。");

    rerender(
      <TextPolishPanel
        {...common}
        status="completed"
        result={{ kind: "generated", generatedText: "现有技术中，电池冷却仍存在不足。" }}
        onCopyText={onCopy}
      />,
    );
    expect(screen.getByText("生成结果")).toBeTruthy();
    expect(screen.getByRole("button", { name: "复制文案" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "替换原文" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "复制文案" }));
    expect(onCopy).toHaveBeenCalledOnce();
  });

  test("keeps a conversation transcript and copies drafts without replacement", async () => {
    const onSend = vi.fn(async () => true);
    const onCopyText = vi.fn(async () => true);
    render(
      <TextPolishPanel
        {...common}
        status="completed"
        conversationId="00000000-0000-4000-8000-000000000999"
        source={{
          kind: "selection",
          anchor: {
            bookKind: "description",
            blocks: [
              {
                blockId: "00000000-0000-4000-8000-000000001010",
                blockType: "paragraph",
                startOffset: 0,
                endOffset: 4,
              },
            ],
            originalText: "需要润色",
            originalTextHash: "a".repeat(64),
          },
        }}
        messages={[
          {
            role: "user",
            messageId: "00000000-0000-4000-8000-000000001001",
            turnId: "00000000-0000-4000-8000-000000001002",
            text: "请再精简一些",
          },
          {
            role: "assistant",
            messageId: "00000000-0000-4000-8000-000000001003",
            turnId: "00000000-0000-4000-8000-000000001002",
            reply: { kind: "revision", message: "已完成精简", revisedText: "精简后的句子" },
          },
        ]}
        onSend={onSend}
        onCopyText={onCopyText}
      />,
    );
    expect(screen.getByText("请再精简一些")).toBeTruthy();
    expect(screen.getByText("精简后的句子")).toBeTruthy();
    fireEvent.change(screen.getByRole("textbox", { name: "继续对话" }), {
      target: { value: "请改成更正式的表达" },
    });
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    expect(onSend).toHaveBeenCalledWith("请改成更正式的表达");
    await waitFor(() => expect(screen.queryByRole("button", { name: "替换原文" })).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "复制" }));
    expect(onCopyText).toHaveBeenCalledWith("精简后的句子");
    const copy = screen.getByRole("button", { name: "复制" });
    expect(copy.textContent).toBe("");
    expect(copy.getAttribute("title")).toBe("复制");
    fireEvent.click(screen.getByRole("button", { name: "查看完整润色稿" }));
    expect(screen.queryByRole("button", { name: "替换原文" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "复制润色稿" }));
    expect(onCopyText).toHaveBeenCalledWith("精简后的句子");
  });

  test("keeps the source compact and places only progress in the transcript", () => {
    render(
      <TextPolishPanel
        {...common}
        status="running"
        phase="thinking"
        conversationId="00000000-0000-4000-8000-000000000999"
        source={{
          kind: "selection",
          anchor: {
            bookKind: "description",
            blocks: [
              {
                blockId: "00000000-0000-4000-8000-000000001010",
                blockType: "paragraph",
                startOffset: 0,
                endOffset: 12,
              },
            ],
            originalText: "这是一段很长的首次选中文字",
            originalTextHash: "a".repeat(64),
          },
        }}
        {...{ reasoning: "不显示的中间分析" }}
      />,
    );

    const stream = screen.getByRole("region", { name: "正在思考" });
    expect(stream.classList.contains("ai-thinking-feedback")).toBe(true);
    expect(screen.getByRole("log", { name: "连续对话记录" }).contains(stream)).toBe(true);
    expect(stream.querySelector("pre")).toBeNull();
    expect(stream.querySelector("button")).toBeNull();
    expect(screen.queryByText("不显示的中间分析")).toBeNull();
    expect(screen.queryByText("这是一段很长的首次选中文字")).toBeNull();
    expect(screen.queryByRole("region", { name: "本对话来源" })).toBeNull();
    expect(screen.queryByRole("button", { name: "查看原文" })).toBeNull();
  });

  test("resumes transcript following when a later turn starts so live thinking stays visible", async () => {
    const conversationId = "00000000-0000-4000-8000-000000000999";
    const firstTurnId = "00000000-0000-4000-8000-000000001002";
    const secondTurnId = "00000000-0000-4000-8000-000000001012";
    const firstMessages = [
      {
        role: "user" as const,
        messageId: "00000000-0000-4000-8000-000000001001",
        turnId: firstTurnId,
        text: "请先精简",
      },
      {
        role: "assistant" as const,
        messageId: "00000000-0000-4000-8000-000000001003",
        turnId: firstTurnId,
        reply: { kind: "answer" as const, message: "第一轮已经完成。" },
      },
    ];
    const onSend = vi.fn(async () => true);
    const { rerender } = render(
      <TextPolishPanel
        {...common}
        status="completed"
        conversationId={conversationId}
        messages={firstMessages}
        onSend={onSend}
      />,
    );
    const transcript = screen.getByRole("log", { name: "连续对话记录" });
    const scrollTo = vi.fn();
    Object.defineProperties(transcript, {
      scrollHeight: { configurable: true, value: 1_000 },
      clientHeight: { configurable: true, value: 200 },
      scrollTo: { configurable: true, value: scrollTo },
    });
    transcript.scrollTop = 100;
    fireEvent.scroll(transcript);

    fireEvent.change(screen.getByRole("textbox", { name: "继续对话" }), {
      target: { value: "请继续统一术语" },
    });
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    await waitFor(() => expect(onSend).toHaveBeenCalledOnce());
    scrollTo.mockClear();

    rerender(
      <TextPolishPanel
        {...common}
        status="running"
        phase="thinking"
        conversationId={conversationId}
        messages={[
          ...firstMessages,
          {
            role: "user",
            messageId: "00000000-0000-4000-8000-000000001011",
            turnId: secondTurnId,
            text: "请继续统一术语",
          },
        ]}
        onSend={onSend}
      />,
    );

    await waitFor(() =>
      expect(scrollTo).toHaveBeenCalledWith({ top: transcript.scrollHeight, behavior: "auto" }),
    );
    expect(screen.getByRole("region", { name: "正在思考" })).toBeTruthy();
  });

  test("preserves a rejected instruction and only offers retry when main marks it retryable", async () => {
    const onSend = vi.fn(async () => false);
    const { rerender } = render(
      <TextPolishPanel
        {...common}
        status="completed"
        conversationId="00000000-0000-4000-8000-000000000999"
        messages={[]}
        model={{
          profileId: "00000000-0000-4000-8000-000000000901",
          providerId: "custom",
          displayName: "固定模型",
          baseUrl: "https://provider.example/v1",
          model: "model-a",
        }}
        source={{
          kind: "generation",
          requirement: "起草技术背景",
        }}
        onSend={onSend}
      />,
    );
    const composer = screen.getByRole("textbox", { name: "继续对话" }) as HTMLTextAreaElement;
    fireEvent.change(composer, { target: { value: "请保留这条失败后的要求" } });
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    await waitFor(() => expect(onSend).toHaveBeenCalledOnce());
    expect(composer.value).toBe("请保留这条失败后的要求");
    expect(screen.queryByRole("button", { name: "重试本轮" })).toBeNull();
    expect(screen.queryByText(/本对话固定使用：/)).toBeNull();
    expect(screen.queryByText("生成主题 · 起草技术背景")).toBeNull();

    rerender(
      <TextPolishPanel
        {...common}
        status="failed"
        conversationId="00000000-0000-4000-8000-000000000999"
        messages={[]}
        canRetry
        onSend={onSend}
        onRetry={vi.fn(async () => true)}
      />,
    );
    expect(screen.getByRole("button", { name: "重试本轮" })).toBeTruthy();
  });

  test("explains a stopped turn and lets the user retry it", () => {
    const onRetry = vi.fn(async () => true);
    render(
      <TextPolishPanel
        {...common}
        status="cancelled"
        conversationId="00000000-0000-4000-8000-000000000999"
        messages={[
          {
            role: "user",
            messageId: "00000000-0000-4000-8000-000000001011",
            turnId: "00000000-0000-4000-8000-000000001012",
            text: "这一轮已经停止",
          },
        ]}
        canRetry
        onRetry={onRetry}
      />,
    );

    expect(screen.getByRole("status").textContent).toContain("本轮已停止");
    fireEvent.click(screen.getByRole("button", { name: "重试本轮" }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  test("supports chips, Enter sending, Shift+Enter and confirmed new conversations", async () => {
    const onSend = vi.fn(async () => true);
    const onReset = vi.fn(async () => undefined);
    const confirm = vi.spyOn(appDialogs, "confirmAppAction").mockResolvedValue(true);
    render(
      <TextPolishPanel
        {...common}
        status="completed"
        conversationId="00000000-0000-4000-8000-000000000999"
        messages={[]}
        onSend={onSend}
        onReset={onReset}
      />,
    );
    const composer = screen.getByRole("textbox", { name: "继续对话" }) as HTMLTextAreaElement;
    fireEvent.change(composer, { target: { value: "保留术语" } });
    fireEvent.change(composer, { target: { value: "保留术语\n专业严谨" } });
    expect(composer.value).toBe("保留术语\n专业严谨");
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.keyDown(composer, { key: "Enter", shiftKey: true });
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.keyDown(composer, { key: "Enter" });
    await waitFor(() => expect(onSend).toHaveBeenCalledOnce());
    expect(onSend).toHaveBeenCalledWith("保留术语\n专业严谨");
    await waitFor(() => expect(composer.value).toBe(""));
    fireEvent.click(screen.getByRole("button", { name: "新对话" }));
    await waitFor(() => expect(onReset).toHaveBeenCalledOnce());
    expect(confirm).not.toHaveBeenCalled();
  });

  test("reports copy status next to the selected assistant message", async () => {
    const onCopyText = vi.fn(async () => true);
    render(
      <TextPolishPanel
        {...common}
        status="completed"
        conversationId="00000000-0000-4000-8000-000000000999"
        messages={[
          {
            role: "assistant",
            messageId: "00000000-0000-4000-8000-000000001003",
            turnId: "00000000-0000-4000-8000-000000001002",
            reply: { kind: "answer", message: "这是解释内容" },
          },
        ]}
        onCopyText={onCopyText}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "复制" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "已复制" })).toBeTruthy());
  });
});

test("mixed revision hides transport markers and exposes a guarded apply action", () => {
  const originalText = '〔片段1 正文〕比较高〔只读1.2 公式 "Q=P/R"〕';
  const revisedText = originalText.replace("比较高", "较高");
  const anchor = {
    bookKind: "description" as const,
    formatVersion: 2 as const,
    blocks: [
      {
        blockId: "00000000-0000-4000-8000-000000000001",
        blockType: "paragraph" as const,
        startOffset: 0,
        endOffset: 4,
      },
    ],
    originalText,
    originalTextHash: "a".repeat(64),
  };
  const onApplyResult = vi.fn();
  render(
    <TextPolishPanel
      {...common}
      status="completed"
      conversationId="mixed"
      source={{ kind: "selection", anchor }}
      messages={[
        {
          role: "assistant",
          messageId: "m",
          turnId: "t",
          reply: { kind: "revision", message: "已修改", revisedText },
        },
      ]}
      onApplyResult={onApplyResult}
    />,
  );
  expect(screen.getAllByText("较高Q=P/R")).toHaveLength(2); // draft and comparison
  fireEvent.click(screen.getByRole("button", { name: "采纳文字修改" }));
  expect(onApplyResult).toHaveBeenCalledWith({ anchor, polishedText: revisedText });
});
