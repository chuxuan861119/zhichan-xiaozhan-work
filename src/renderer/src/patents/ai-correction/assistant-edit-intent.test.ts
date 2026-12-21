import { Editor } from "@tiptap/core";
import { expect, it } from "vitest";
import { createPatentExtensions } from "../../editor/extensions";
import {
  assertCurrentEditBook,
  explicitEditRange,
  explicitInsertion,
  hasEditorInstruction,
  mentionedClaimTargets,
  revisionTextForAnchor,
} from "./assistant-edit-intent";

it("reads only the requested range, even if a quoted literal names a larger scope", () => {
  const editor = new Editor({
    extensions: createPatentExtensions(),
    content: "<p>前言。</p><p>参见全文。</p>",
  });
  try {
    for (const cmd of ["把“全文”改为“后文”", "把当前文档中的“全文”改为“后文”"]) {
      const range = explicitEditRange(editor, cmd)!;
      expect(editor.state.doc.textBetween(range.from, range.to)).toBe("全文");
    }
    expect(explicitEditRange(editor, "将选中文字中的“全文”全部改为“后文”")).toBeNull();
    expect(explicitInsertion(editor, "把“光标处”改为“插入点”")).toBeNull();
    expect(hasEditorInstruction("把“？”改为“。”")).toBe(true);
  } finally {
    editor.destroy();
  }
});

it("never interprets an explicit instruction to edit another book as permission to edit this one", () => {
  expect(() => assertCurrentEditBook("claims", "把说明书中的“壳体”改为“外壳”")).toThrow("说明书");
  expect(() => assertCurrentEditBook("description", "请在说明书摘要末尾添加一句话")).toThrow(
    "说明书摘要",
  );
  expect(() => assertCurrentEditBook("claims", "修改权利要求1中的术语")).not.toThrow();
  expect(() => assertCurrentEditBook("description", "对照权利要求1，精简背景技术")).not.toThrow();
  expect(() =>
    assertCurrentEditBook("description", "结合权利要求1和摘要，精简背景技术"),
  ).not.toThrow();
  expect(() => assertCurrentEditBook("description", "根据权利要求1修改摘要")).toThrow("摘要");
  expect(() => assertCurrentEditBook(null, "请修改权利要求1")).toThrow("切到目标文档");
});

it("distinguishes direct editing from questions and draft-only requests", () => {
  for (const text of [
    "把这段改得简洁一点",
    "删除选中这句话",
    "请润色当前文档",
    "将“壳体”改为“外壳”",
    "不要修改技术含义，请精简背景技术",
    "请只对当前选中的权利要求书文字作同义改写，规范其表述，不得改变技术特征，直接修改。",
    "不得改变技术含义，请润色摘要。",
    "请帮我改写背景技术，可以吗？",
    "能帮我改一下背景技术吗？",
    "把上一版用到正文里。",
    "精简背景技术，不要改动参数。",
    "只改选中的句子，不要调整其他段落。",
  ])
    expect(hasEditorInstruction(text)).toBe(true);
  for (const text of [
    "为什么要修改？",
    "不得改变技术特征。",
    "不得改变技术特征，禁止修改正文。",
    "请润色，不得改变技术特征以外的文字。",
    "不要改写权利要求书，不得改变技术特征。",
    "别改原文，给我建议",
    "解释现在这份说明书，不要修改",
    "只讨论怎么改",
    "请起草一个摘要供参考",
    "请优化这段，只给我一份草稿",
    "只输出修改稿，暂不写入正文",
    "这次修改有什么风险",
    "分析权利要求的改进空间",
    "先给我看看改写后的背景技术。",
    "请给一版修改稿。",
    "给我两版优化稿。",
    "请不要对正文做任何修改。",
    "请给我一版优化后的背景技术。",
    "别把“连接杆”改成“支撑杆”。",
    "不要把“连接杆”换成“支撑杆”，请直接写入正文。",
    "评估一下修改背景技术的必要性。",
  ])
    expect(hasEditorInstruction(text)).toBe(false);
});

it("keeps shorthand claim numbers scoped to the edit rather than the reference", () => {
  expect(mentionedClaimTargets("参考第1项权利要求，只修改第３项")).toEqual([3]);
  expect(mentionedClaimTargets("参考第1项，把第三项改得更清楚")).toEqual([3]);
  expect(() => mentionedClaimTargets("参考第1项，只修改第2至第3项")).toThrow("请选中");
});
it("only stages the model-declared exact quote once and preserves its surroundings", () => {
  const reply = {
    kind: "revision" as const,
    message: "修改措辞",
    revisedText: "外壳",
    editorEdit: { action: "replace" as const, originalText: "壳体" },
  };
  expect(revisionTextForAnchor("所述壳体。", reply)).toEqual({ text: "所述外壳。" });
  expect(revisionTextForAnchor("壳体和壳体", reply)).toHaveProperty("error");
  expect(revisionTextForAnchor("外壳", reply)).toHaveProperty("error");
  expect(
    revisionTextForAnchor("壳体", {
      ...reply,
      editorEdit: { action: "delete", originalText: "壳体" },
    }),
  ).toEqual({ text: "" });
  expect(revisionTextForAnchor("壳体", { kind: "answer", message: "仅讨论" })).toBeNull();
  expect(
    revisionTextForAnchor("壳体", { kind: "revision", revisedText: "备选", message: "备选" }),
  ).toBeNull();
});
