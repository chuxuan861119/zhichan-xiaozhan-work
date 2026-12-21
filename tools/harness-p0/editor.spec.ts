// @vitest-environment jsdom
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { Editor } from "@tiptap/core";
import { expect, test, vi } from "vitest";
import { createHarnessPreview } from "../../src/main/ai-correction/harness-preview";
import type { PostJson } from "../../src/main/ai-correction/openai-compatible-provider";
import { createPatentExtensions } from "../../src/renderer/src/editor/extensions";
import {
  listAIRevisionIds,
  resolveAIRevisions,
} from "../../src/renderer/src/editor/extensions/ai-revision";
import {
  captureAssistantTurn,
  stageAssistantDocumentEdits,
} from "../../src/renderer/src/patents/ai-correction/assistant-live-editor";

test("real agent round trip to Tiptap: selected span, reject, accept, undo, stale protection", async () => {
  const id = randomUUID(),
    text = "前文。优化表述。后文。";
  const editor = new Editor({
    extensions: createPatentExtensions(),
    content: {
      type: "doc",
      content: [{ type: "paragraph", attrs: { nodeId: id }, content: [{ type: "text", text }] }],
    },
  });
  try {
    editor.commands.setTextSelection({ from: 4, to: 8 });
    const capture = captureAssistantTurn(
      editor,
      "description",
      undefined,
      "/harness-edit 改得更简洁",
    );
    expect(capture.write).toBe(true);
    expect(capture.target.scope).toBe("selection");
    const focus = capture.target.focus[0];
    if (!focus) throw Error("missing selection");
    const call = (name: string, args: unknown) => ({
      choices: [
        {
          finish_reason: "tool_calls",
          message: {
            tool_calls: [
              { id: name, type: "function", function: { name, arguments: JSON.stringify(args) } },
            ],
          },
        },
      ],
    });
    const post = vi
      .fn<PostJson>()
      .mockResolvedValueOnce(call("read", { document: 1, block: 1 }))
      .mockResolvedValueOnce(
        call("propose_edits", {
          updates: [{ document: 1, block: 1, original: "优化表述", text: "简述" }],
        }),
      )
      .mockResolvedValueOnce(call("confirm_edits", { summary: "已精简" }));
    const answer = await createHarnessPreview(
      { node: process.execPath, dir: resolve("tools/harness-p0") },
      post,
    )({
      apiKey: "dummy",
      profile: {
        profileId: randomUUID(),
        displayName: "测试",
        model: "test",
        providerId: "deepseek",
        baseUrl: "https://api.deepseek.com",
      },
      edit: true,
      signal: new AbortController().signal,
      remainingTime: () => 9000,
      limit: 50000,
      history: [],
      question: "改得更简洁",
      checkRevision: () => {},
      onReasoning: () => {},
      snapshot: {
        bookKind: "description",
        scope: "selection",
        activeTitle: "说明书",
        blocks: [
          {
            block: 1,
            blockId: id,
            part: 0,
            structure: "正文",
            text,
            focus,
          },
        ],
      },
    });
    if (typeof answer === "string" || answer.kind !== "answer" || !answer.documentEdits)
      throw Error("missing proposal");
    const edits = answer.documentEdits;
    const stage = () => stageAssistantDocumentEdits(editor, capture, edits);
    expect(stage()).toBe("");
    expect(listAIRevisionIds(editor).length).toBeGreaterThan(0);
    expect(resolveAIRevisions(editor, listAIRevisionIds(editor), false)).toBe(true);
    expect(editor.getText()).toBe(text);
    expect(stage()).toBe("");
    expect(resolveAIRevisions(editor, listAIRevisionIds(editor), true)).toBe(true);
    expect(editor.getText()).toBe("前文。简述。后文。");
    expect(editor.commands.undo()).toBe(true);
    editor.commands.insertContentAt(1, "用户输入");
    expect(stage()).toContain("未写入");
  } finally {
    editor.destroy();
  }
}, 12000);
