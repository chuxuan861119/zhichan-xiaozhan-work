import { randomUUID } from "node:crypto";
import { act, renderHook, waitFor } from "@testing-library/react";
import { Editor } from "@tiptap/core";
import { expect, test, vi } from "vitest";
import { OpenAiCompatibleProvider } from "../../src/main/ai-correction/openai-compatible-provider";
import { createPatentExtensions } from "../../src/renderer/src/editor/extensions";
import {
  listAIRevisionIds,
  resolveAIRevisions,
} from "../../src/renderer/src/editor/extensions/ai-revision";
import { useTextPolish } from "../../src/renderer/src/patents/ai-correction/use-text-polish";
import type { TextPolishConversationEvent } from "../../src/shared/ai-correction/text-polish-contract";

function editorWith(blockId: string) {
  return new Editor({
    extensions: createPatentExtensions(),
    content: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { nodeId: blockId },
          content: [{ type: "text", text: "该装置能够进行工作。" }],
        },
      ],
    },
  });
}

test("Stop before the send acknowledgement prevents a late reply from acquiring write permission", async () => {
  const patentId = randomUUID(),
    sessionId = randomUUID(),
    conversationId = randomUUID(),
    turnId = randomUUID(),
    blockId = randomUUID();
  const editor = editorWith(blockId);
  const initial = {
    patentId,
    sessionId,
    conversationId,
    bookKind: "description" as const,
    conversationRevision: 1,
    source: { kind: "generation" as const, requirement: "解释说明书" },
    model: {},
    messages: [],
    latestValidDraft: null,
    summary: null,
    activeTurn: null,
    lastTurnOutcome: null,
  };
  const instruction = {
    role: "user" as const,
    messageId: randomUUID(),
    turnId,
    text: "修改当前文档",
    replyMode: "edit" as const,
  };
  const ack = {
    ...initial,
    conversationRevision: 2,
    messages: [instruction],
    activeTurn: {
      turnId,
      clientRequestId: randomUUID(),
      instruction: instruction.text,
      status: "running",
    },
  };
  let listener: ((event: TextPolishConversationEvent) => void) | undefined;
  let release!: () => void;
  const hold = new Promise<void>((r) => {
    release = r;
  });
  const send = vi.fn(async () => {
    await hold;
    return { ok: true, value: { snapshot: ack } };
  });
  vi.stubGlobal("patentApi", {
    aiCorrection: {
      startConversation: async () => ({
        ok: true,
        value: { conversationId, turnId: randomUUID(), snapshot: initial },
      }),
      onConversationEvent: (fn: typeof listener) => {
        listener = fn;
        return () => {};
      },
      snapshotConversation: async () => ({ ok: true, value: initial }),
      sendConversation: send,
      cancelConversation: async () => ({ ok: false, error: { message: "回复已结束。" } }),
    },
  });
  const openSessionIds = [sessionId];
  const h = renderHook(() =>
    useTextPolish({
      patentId,
      sessionId,
      openSessionIds,
      editor,
      bookKind: "description",
      prepare: async () => ({ patentId, sessionId, expectedRevision: 1 }),
    }),
  );
  try {
    await act(async () => {
      await h.result.current.start("解释说明书");
    });
    let sending!: Promise<boolean>;
    act(() => {
      sending = h.result.current.send(instruction.text);
    });
    await waitFor(() => expect(send).toHaveBeenCalledOnce());
    act(() =>
      listener?.({
        type: "message",
        conversationId,
        conversationRevision: 2,
        message: instruction,
      }),
    );
    expect(h.result.current.status).toBe("running");
    await act(async () => {
      await expect(h.result.current.cancel()).rejects.toThrow("回复已结束");
      listener?.({
        type: "message",
        conversationId,
        conversationRevision: 3,
        message: {
          role: "assistant",
          turnId,
          messageId: randomUUID(),
          reply: {
            kind: "answer",
            message: "已生成修订。",
            documentEdits: [
              {
                blockId,
                part: 0,
                originalText: "该装置能够进行工作。",
                replacement: "该设备可以工作。",
              },
            ],
          },
        },
      });
      release();
      await sending;
    });
    expect(h.result.current.status).toBe("completed");
    expect(listAIRevisionIds(editor)).toHaveLength(0);
  } finally {
    release();
    h.unmount();
    editor.destroy();
    vi.unstubAllGlobals();
  }
});

test.each([
  { instruction: "请修改选中文字", change: "none", switchTo: "claims" },
  { instruction: "请修改当前文档", change: "none", switchTo: "claims" },
  { instruction: "请修改选中文字", change: "insert-before", switchTo: "other-patent" },
  { instruction: "请修改选中文字", change: "target-edited", switchTo: "claims" },
] as const)(
  "isolates $instruction with $change while viewing $switchTo",
  async ({ instruction, change, switchTo }) => {
    const patentId = randomUUID(),
      sessionId = randomUUID(),
      conversationId = randomUUID(),
      turnId = randomUUID(),
      blockId = randomUUID();
    const original = editorWith(blockId),
      other = editorWith(blockId);
    const originalText = original.state.doc.textContent;
    if (instruction.includes("选中"))
      original.commands.setTextSelection({ from: 1, to: 1 + originalText.length });
    const anchor = {
      bookKind: "description",
      originalText,
      originalTextHash: "a".repeat(64),
      blocks: [{ blockId, blockType: "paragraph", startOffset: 0, endOffset: originalText.length }],
    };
    const snapshot = {
      patentId,
      sessionId,
      conversationId,
      bookKind: "description",
      conversationRevision: 1,
      source: { kind: "selection", anchor },
      model: {},
      messages: [],
      latestValidDraft: null,
      summary: null,
      activeTurn: {
        turnId,
        clientRequestId: randomUUID(),
        instruction: "请修改",
        status: "running",
      },
      lastTurnOutcome: null,
    };
    let listener: ((e: TextPolishConversationEvent) => void) | undefined;
    vi.stubGlobal("patentApi", {
      aiCorrection: {
        hashText: async () => ({ ok: true, value: anchor.originalTextHash }),
        startConversation: async () => ({ ok: true, value: { turnId, conversationId, snapshot } }),
        snapshotConversation: async () => ({ ok: true, value: snapshot }),
        onConversationEvent: (handler: typeof listener) => {
          listener = handler;
          return () => {};
        },
      },
    });
    const otherPatentId = randomUUID(),
      otherSessionId = randomUUID(),
      openSessionIds = [sessionId, otherSessionId],
      prepare = async () => ({ patentId, sessionId, expectedRevision: 1 });
    const { result, rerender, unmount } = renderHook(
      ({ view }: { view: "original" | typeof switchTo }) =>
        useTextPolish({
          patentId: view === "other-patent" ? otherPatentId : patentId,
          sessionId: view === "other-patent" ? otherSessionId : sessionId,
          openSessionIds,
          prepare,
          bookKind: view === "claims" ? "claims" : "description",
          editor: view === "original" ? original : other,
        }),
      { initialProps: { view: "original" as "original" | typeof switchTo } },
    );
    try {
      await act(async () => {
        await result.current.start(instruction);
      });
      rerender({ view: switchTo });
      const unrelated = "用户新增的前置段落。";
      const overwritten = "用户已经更新了目标段落。";
      act(() => {
        if (change === "insert-before")
          original.commands.insertContentAt(0, {
            type: "paragraph",
            attrs: { nodeId: randomUUID() },
            content: [{ type: "text", text: unrelated }],
          });
        if (change === "target-edited")
          original.commands.insertContentAt({ from: 1, to: 1 + originalText.length }, overwritten);
      });
      const provider = new OpenAiCompatibleProvider(
        async () => {
          throw new Error("unexpected network");
        },
        async (_url, _request, emit) => {
          emit({
            choices: [
              {
                delta: {
                  content: JSON.stringify({
                    updates: [{ block: 1, text: "该设备能够工作。" }],
                  }),
                },
                finish_reason: "stop",
              },
            ],
          });
        },
      );
      const reply = await provider.converseTextPolish({
        providerId: "deepseek",
        baseUrl: "https://example.invalid/v1",
        model: "fixture",
        apiKey: "test-only",
        timeoutMs: 3000,
        thinkingEnabled: true,
        signal: new AbortController().signal,
        replyMode: "edit",
        document: {
          scope: "document",
          bookKind: "description",
          blocks: [{ block: 1, blockId, part: 0, structure: "正文", text: originalText }],
        },
        source: {
          kind: "selection",
          anchor: {
            ...anchor,
            bookKind: "description",
            blocks: [
              { blockId, blockType: "paragraph", startOffset: 0, endOffset: originalText.length },
            ],
          },
        },
        messages: [],
        summary: null,
        latestValidDraft: null,
        instruction,
      });
      const event: TextPolishConversationEvent = {
        type: "message",
        conversationRevision: 2,
        conversationId,
        message: {
          role: "assistant",
          messageId: randomUUID(),
          turnId,
          reply,
        },
      };
      act(() => listener?.(event));
      expect(other.getHTML()).not.toContain("data-ai-revision");
      expect(original.getHTML()).not.toContain("data-ai-revision");
      rerender({ view: "original" });
      if (change === "target-edited") {
        await waitFor(() => expect(result.current.editNotice).toContain("目标段落已变化"));
        expect(original.state.doc.textContent).toBe(overwritten);
        expect(listAIRevisionIds(original)).toHaveLength(0);
        return;
      }
      await waitFor(() => expect(original.getHTML()).toContain("data-ai-revision-id"));
      act(() => expect(resolveAIRevisions(original, listAIRevisionIds(original), true)).toBe(true));
      expect(original.state.doc.textContent).toBe(
        (change === "insert-before" ? unrelated : "") + "该设备能够工作。",
      );
      act(() => listener?.(event));
      expect(original.getHTML()).not.toContain("data-ai-revision-id");
    } finally {
      unmount();
      original.destroy();
      other.destroy();
      vi.unstubAllGlobals();
    }
  },
);
