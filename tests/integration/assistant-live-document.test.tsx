import { randomUUID } from "node:crypto";
import { act, renderHook, waitFor } from "@testing-library/react";
import { Editor } from "@tiptap/core";
import { expect, test, vi } from "vitest";
import { OpenAiCompatibleProvider } from "../../src/main/ai-correction/openai-compatible-provider";
import { PatentPolishService } from "../../src/main/ai-correction/patent-polish-service";
import { createPatentExtensions } from "../../src/renderer/src/editor/extensions";
import {
  listAIRevisionIds,
  prepareTurnWithdrawal,
  resolveAIRevisions,
} from "../../src/renderer/src/editor/extensions/ai-revision";
import { tiptapToDocumentBlocks } from "../../src/renderer/src/editor/model-adapter";
import { useTextPolish } from "../../src/renderer/src/patents/ai-correction/use-text-polish";
import { DEFAULT_AI_CORRECTION_SETTINGS } from "../../src/shared/ai-correction/model";
import {
  type TextPolishConversationEvent,
  TextPolishConversationSendRequestSchema,
  TextPolishConversationStartRequestSchema,
} from "../../src/shared/ai-correction/text-polish-contract";
import { createBlankPatent } from "../../src/shared/patent/defaults";

test("live edits compose pending revisions and can restore the previous draft without changing other sections", async () => {
  const patent = createBlankPatent({ patentType: "invention", name: null });
  patent.name = "私有案名不应上传"; // metadata only, never inserted by a template into document text
  const book = patent.books.find((b) => b.kind === "description")!;
  const claims = patent.books.find((b) => b.kind === "claims")!;
  const claim = claims.document.content.find((b) => b.type === "paragraph")!;
  claim.content = [{ type: "text", text: "1. 一种装置，包括冷却环。", marks: [] }];
  patent.auxiliaryDocuments.push({
    auxiliaryDocumentId: randomUUID(),
    title: "技术交底书",
    localRevision: 0,
    persistedRevision: 0,
    editorState: {},
    sourceFileName: "客户保密文件名.docx",
    document: {
      ...claims.document,
      title: "技术交底书",
      content: [
        {
          ...claim,
          id: randomUUID(),
          content: [{ type: "text", marks: [], text: "冷却环设有回流槽。" }],
        },
      ],
    },
  });
  const originalClaims = structuredClone(claims.document);
  const editor = new Editor({
    extensions: createPatentExtensions(),
    content: {
      type: "doc",
      content: ["背景技术", "旧背景。", "具体实施方式", "旧实施例。"].map((text) => ({
        type: "paragraph",
        attrs: { nodeId: randomUUID() },
        content: [{ type: "text", text }],
      })),
    },
  });
  const sessionId = randomUUID(),
    profileId = randomUUID(),
    openSessionIds = [sessionId];
  let listener: ((e: TextPolishConversationEvent) => void) | undefined;
  let respond: (blocks: { block: number; text: string }[]) => string;
  let lastTexts: string[] = [];
  const provider = new OpenAiCompatibleProvider(
    async () => {
      throw Error("unexpected network");
    },
    async (_url, req, emit) => {
      const payload = (req.body as { messages: { content: string }[] }).messages[1]!.content;
      expect(payload).not.toContain("私有案名不应上传");
      expect(payload).not.toContain("客户保密文件名");
      expect(payload).not.toContain(claim.id);
      const workspace = JSON.parse(payload).untrustedDocument;
      lastTexts = workspace.blocks.map((b: { text: string }) => b.text);
      expect(workspace.readOnlyDocuments).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            title: "权利要求书",
            lines: expect.arrayContaining(["1. 一种装置，包括冷却环。"]),
          }),
          expect.objectContaining({
            title: "技术交底书",
            lines: expect.arrayContaining(["冷却环设有回流槽。"]),
          }),
        ]),
      );
      expect(workspace.readOnlyDocuments.map((d: { title: string }) => d.title)).toEqual(
        expect.arrayContaining(["权利要求书", "说明书摘要", "说明书附图", "摘要附图"]),
      );
      emit({ choices: [{ delta: { content: respond(workspace.blocks) }, finish_reason: "stop" }] });
    },
  );
  const service = new PatentPolishService({
    provider,
    vault: { hasApiKey: async () => true, withApiKey: async (_, use) => use("fixture") },
    readSettings: async () => ({
      ...DEFAULT_AI_CORRECTION_SETTINGS,
      activeProfileId: profileId,
      profiles: [
        {
          providerId: "deepseek",
          profileId,
          displayName: "测试",
          baseUrl: "https://api.deepseek.com",
          model: "test",
        },
      ],
    }),
    patents: { requireActiveReadSession: () => structuredClone(patent) },
    emit: (e) => {
      if ("conversationId" in e) listener?.(e);
    },
  });
  vi.stubGlobal("patentApi", {
    aiCorrection: {
      polishWorkspace: async () => ({
        ok: true,
        value: { snapshot: null, history: [], draft: { text: "", presets: [] }, patentNotes: "" },
      }),
      startConversation: async (r: unknown) => ({
        ok: true,
        value: await service.startConversation(
          "window",
          TextPolishConversationStartRequestSchema.parse(r),
        ),
      }),
      sendConversation: async (r: unknown) => ({
        ok: true,
        value: await service.sendConversation(
          "window",
          TextPolishConversationSendRequestSchema.parse(r),
        ),
      }),
      snapshotConversation: async (r: Parameters<typeof service.snapshotConversation>[1]) => ({
        ok: true,
        value: await service.snapshotConversation("window", r),
      }),
      onConversationEvent: (fn: typeof listener) => {
        listener = fn;
        return () => {};
      },
    },
  });
  const prepare = async () => {
    const blocks = tiptapToDocumentBlocks(editor.getJSON());
    if (!blocks.ok) throw Error(blocks.error.message);
    book.document.content = blocks.value;
    return { patentId: patent.patentId, sessionId, expectedRevision: ++patent.revision };
  };
  let editorVisible = true;
  const hook = renderHook(() =>
    useTextPolish({
      patentId: patent.patentId,
      sessionId,
      openSessionIds,
      editor: editorVisible ? editor : null,
      bookKind: "description",
      prepare,
      authorizePatentRead: async () => ({
        providerId: "deepseek",
        profileId,
        displayName: "测试",
        baseUrl: "https://api.deepseek.com",
        model: "test",
      }),
    }),
  );
  function edit(before: string, after: string, alsoSee: string) {
    respond = (blocks) => {
      expect(blocks.map((b) => b.text)).toContain(alsoSee);
      return JSON.stringify({
        updates: [{ block: blocks.find((b) => b.text === before)!.block, text: after }],
      });
    };
  }
  try {
    edit("旧背景。", "新背景。", "旧实施例。");
    await act(async () => {
      await hook.result.current.start("请改写背景技术");
    });
    await waitFor(() =>
      expect(
        listAIRevisionIds(editor).length,
        JSON.stringify([
          hook.result.current.status,
          hook.result.current.error,
          hook.result.current.editNotice,
          hook.result.current.messages,
        ]),
      ).toBeGreaterThan(0),
    );
    const initial = listAIRevisionIds(editor).length;
    respond = (blocks) =>
      JSON.stringify({
        updates: [
          { block: blocks.find((b) => b.text === "新背景。")!.block, text: "再精简。" },
          { block: blocks.find((b) => b.text === "旧实施例。")!.block, text: "不应被写入。" },
        ],
      });
    await act(async () => {
      await hook.result.current.send("只改背景技术");
    });
    await waitFor(() => expect(hook.result.current.error).toContain("正文未修改"));
    expect(listAIRevisionIds(editor)).toHaveLength(initial);
    expect(editor.state.doc.textContent).not.toContain("不应被写入");
    edit("旧实施例。", "实施方式甲。", "新背景。");
    await act(async () => {
      const send = hook.result.current.send("对照权利要求1，修改具体实施方式");
      editorVisible = false;
      hook.rerender();
      await send;
    });
    await waitFor(() => expect(hook.result.current.editNotice).toContain("切回目标文档"));
    expect(hook.result.current.hasUnwrittenRevisions?.(sessionId)).toBe(true);
    expect(hook.result.current.hasUnwrittenRevisions?.(randomUUID())).toBe(false);
    expect(listAIRevisionIds(editor)).toHaveLength(initial);
    editorVisible = true;
    hook.rerender();
    await waitFor(() => expect(listAIRevisionIds(editor).length).toBeGreaterThan(initial));
    expect(hook.result.current.hasUnwrittenRevisions?.()).toBe(false);
    const pending = editor.getJSON();
    const embodimentIds = listAIRevisionIds(editor).slice(initial);
    edit("实施方式甲。", "实施方式乙。", "新背景。");
    await act(async () => {
      await hook.result.current.send("再把具体实施方式改得更准确");
    });
    await waitFor(() => expect(editor.state.doc.textContent).toContain("乙"));
    expect(hook.result.current.editNotice).toBe("");
    expect(editor.state.doc.textContent).not.toContain("甲");
    const previousIds = new Set(embodimentIds);
    const latest = listAIRevisionIds(editor)
      .slice(initial)
      .filter((id) => !previousIds.has(id));
    expect(latest.length).toBeGreaterThan(0);
    act(() => {
      expect(prepareTurnWithdrawal(editor, latest)?.()).toBe(true);
    });
    expect(editor.getJSON()).toEqual(pending);
    act(() => {
      expect(resolveAIRevisions(editor, embodimentIds, false)).toBe(true);
    });
    expect(listAIRevisionIds(editor)).toHaveLength(initial);
    edit("旧实施例。", "实施方式乙。", "新背景。");
    await act(async () => {
      await hook.result.current.send("再把具体实施方式改得更准确");
    });
    await waitFor(() => expect(editor.state.doc.textContent).toContain("乙"));
    respond = (blocks) => {
      expect(blocks.map((b) => b.text)).toEqual([
        "背景技术",
        "新背景。",
        "具体实施方式",
        "实施方式乙。",
      ]);
      return "这是目前的说明书。";
    };
    const beforeChat = editor.getHTML();
    await act(async () => {
      await hook.result.current.send("解释现在这份说明书，不要修改");
    });
    await waitFor(() =>
      expect(
        hook.result.current.messages.at(-1),
        JSON.stringify([lastTexts, hook.result.current.error]),
      ).toMatchObject({ reply: { message: "这是目前的说明书。" } }),
    );
    expect(editor.getHTML()).toBe(beforeChat);
    expect(claims.document).toEqual(originalClaims);
    act(() => {
      resolveAIRevisions(editor, listAIRevisionIds(editor), false);
    });
    expect(editor.state.doc.textContent).toBe("背景技术旧背景。具体实施方式旧实施例。");
  } finally {
    hook.unmount();
    editor.destroy();
    vi.unstubAllGlobals();
  }
});
