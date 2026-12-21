import { randomUUID } from "node:crypto";
import { Editor } from "@tiptap/core";
import { afterEach, expect, test } from "vitest";
import { tiptapToDocumentBlocks } from "../../../../shared/document/model-adapter";
import { createPatentExtensions } from "../../editor/extensions";
import { listAIRevisionIds, resolveAIRevisions } from "../../editor/extensions/ai-revision";
import { hasEditorInstruction } from "./assistant-edit-intent";
import { captureAssistantTurn, stageAssistantDocumentEdits } from "./assistant-live-editor";

const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
});
function setup(lines: string[], mark?: string) {
  const ids = lines.map(() => randomUUID());
  const editor = new Editor({
    extensions: createPatentExtensions(),
    content: {
      type: "doc",
      content: lines.map((text, i) => ({
        type: "paragraph",
        attrs: { nodeId: ids[i] },
        content: [
          {
            type: "text",
            text,
            ...(mark && i === 0 ? { marks: [{ type: mark, attrs: { number: 12 } }] } : {}),
          },
        ],
      })),
    },
  });
  editors.push(editor);
  const capture = (command: string) =>
    captureAssistantTurn(editor, "description", undefined, command);
  const edit = (i: number, replacement: string) => ({
    blockId: ids[i]!,
    part: 0,
    originalText: lines[i]!,
    replacement,
  });
  return { editor, ids, capture, edit };
}
test.each([
  "请不要插入新内容",
  "不允许修改正文",
  "请勿添加任何内容",
  "不要去掉这段文字",
  "不能删除原文",
  "不需要润色",
  "禁止追加文字",
  "不要把文字写入正文",
  "请不要对说明书进行任何修改",
  "先不要扩写",
])("veto: %s", (text) => expect(hasEditorInstruction(text)).toBe(false));

test.each([
  "“甲”改为“乙”",
  "将『甲』换成『乙』",
  "把“甲”改成“乙”",
  "把“甲”调整为“乙”",
  "把“甲”精简成“乙”",
])("quoted command cannot change the surrounding paragraph: %s", (s) => {
  const { capture, editor, edit } = setup(["零件甲。"]);
  const grant = capture(s);
  expect(grant.target.focus[0]).toMatchObject({ from: 2, to: 3 });
  expect(stageAssistantDocumentEdits(editor, grant, [edit(0, "全部被改。")])).toContain("未写入");
});
test.each(["referenceMarkToken", "claimReferenceReview"])(
  "semantic ownership survives an invalid batch: %s",
  (mark) => {
    const { capture, editor, edit } = setup(["12", "正常。"], mark);
    const before = editor.getJSON();
    expect(
      stageAssistantDocumentEdits(editor, capture("修改正文"), [edit(1, "已改。"), edit(0, "13")]),
    ).not.toBe("");
    expect(editor.getJSON()).toEqual(before);
  },
);
test("positive requests are not vetoed by the second half of 分别", () => {
  expect(hasEditorInstruction("分别修改背景技术和具体实施方式")).toBe(true);
});
test("a pending change to a chapter heading must not expand the preceding grant", () => {
  const { capture, editor, edit } = setup(["背景技术", "第一段", "具体实施方式", "不应越界"]);
  expect(stageAssistantDocumentEdits(editor, capture("修改正文"), [edit(2, "实施方式")])).toBe("");
  expect(() => capture("修改背景技术")).toThrow();
});
test("a section boundary change invalidates an in-flight instruction", () => {
  const { capture, editor, edit } = setup(["背景技术", "原文。", "具体实施方式", "后文。"]);
  const grant = capture("精简背景技术");
  editor.commands.insertContentAt({ from: 1, to: 5 }, "发明内容");
  const before = editor.getJSON();
  expect(stageAssistantDocumentEdits(editor, grant, [edit(1, "修改。")])).toContain("未写入");
  expect(editor.getJSON()).toEqual(before);
});
test("an added match cannot escape an in-flight replace-all", () => {
  const { capture, editor, edit } = setup(["甲。", "乙。"]);
  const grant = capture("把所有“甲”改成“丙”");
  editor.commands.insertContentAt(5, "甲");
  expect(
    stageAssistantDocumentEdits(editor, grant, [
      { ...edit(0, "丙。"), literal: { source: "甲", replacement: "丙" } },
    ]),
  ).toContain("未写入");
  expect(listAIRevisionIds(editor)).toHaveLength(0);
});
test("a selection containing only a pending deletion cannot grant an insertion", () => {
  const { capture, editor, edit } = setup(["甲乙"]);
  expect(stageAssistantDocumentEdits(editor, capture("修改正文"), [edit(0, "乙")])).toBe("");
  editor.commands.setTextSelection({ from: 1, to: 2 });
  expect(() => capture("润色选中文字")).toThrow();
});
test.each(["甲\u0000乙", "甲\uD800乙", "甲\n乙", "甲\uFFFC乙"])(
  "malformed proposal is atomic: %j",
  (replacement) => {
    const { capture, editor, edit } = setup(["甲乙", "正常。"]);
    const before = editor.getJSON();
    expect(
      stageAssistantDocumentEdits(editor, capture("修改正文"), [
        edit(1, "已改。"),
        edit(0, replacement),
      ]),
    ).not.toBe("");
    expect(editor.getJSON()).toEqual(before);
  },
);
test.each(["只修改第2句", "润色最后一段", "删除第一处重复内容"])(
  "unsupported location is not a document grant: %s",
  (s) => {
    const { capture } = setup(["首句。次句。", "另一段。"]);
    expect(() => capture(s)).toThrow("选中");
  },
);
test("complete replacement may not skip, substitute or silently retarget matches", () => {
  const { capture, editor, edit } = setup(["甲。", "乙甲。"]);
  const grant = capture("把所有“甲”改成“丙”");
  const literal = { source: "甲", replacement: "丙" };
  const first = { ...edit(0, "丙。"), literal };
  const second = { ...edit(1, "乙丙。"), literal };
  expect(stageAssistantDocumentEdits(editor, grant, [first])).toContain("未写入");
  expect(stageAssistantDocumentEdits(editor, grant, [edit(0, "丁。"), second])).toContain("未写入");
  expect(listAIRevisionIds(editor)).toHaveLength(0);
  expect(stageAssistantDocumentEdits(editor, grant, [first, second])).toBe("");
});
test("100 repeat-heavy paragraphs round trip through accept, undo and reject", () => {
  let seed = 711;
  const next = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed;
  };
  const chars = Array.from("甲甲乙乙。。编号12；、𠮷😀β");
  const generate = () =>
    Array.from({ length: (next() % 18) + 1 }, () => chars[next() % chars.length]).join("");
  const lines = Array.from({ length: 100 }, generate);
  const expected = lines.map((line, i) => (i % 7 === 0 ? "" : generate() + "丙"));
  const { editor, edit, capture } = setup(lines);
  const before = editor.getJSON();
  expect(
    stageAssistantDocumentEdits(
      editor,
      capture("改写全文"),
      expected.map((value, i) => edit(i, value)),
    ),
  ).toBe("");
  expect(tiptapToDocumentBlocks(editor.getJSON()).ok).toBe(true);
  const ids = listAIRevisionIds(editor);
  expect(resolveAIRevisions(editor, ids, true)).toBe(true);
  expect(editor.state.doc.childCount).toBe(expected.length);
  expected.forEach((value, i) => {
    expect(editor.state.doc.child(i).textContent).toBe(value);
  });
  expect(editor.commands.undo()).toBe(true);
  expect(resolveAIRevisions(editor, ids, false)).toBe(true);
  expect(editor.getJSON()).toEqual(before);
});

test("revises a selection inside a pending insertion without losing its focus or neighbouring IDs", () => {
  const { editor, capture, edit } = setup(["头尾。慢"]);
  const original = editor.getJSON();
  expect(
    stageAssistantDocumentEdits(
      editor,
      capture("修改全文"),
      [edit(0, "头连接部尾。快")],
      randomUUID(),
    ),
  ).toBe("");
  const before = editor.getJSON();
  const other = listAIRevisionIds(editor).at(-1);
  editor.commands.setTextSelection({ from: 3, to: 4 });
  const grant = capture("/harness-auto 再换个说法");
  expect(grant.target.focus[0]).toMatchObject({ from: 2, to: 3 });
  const changed = { ...edit(0, "固定"), offset: 2, originalText: "接" };
  expect(stageAssistantDocumentEdits(editor, grant, [changed], randomUUID())).toBe("");
  expect(listAIRevisionIds(editor)).toContain(other);
  expect(capture("/harness-auto 再改一次").target.focus[0]).toMatchObject({ from: 2, to: 4 });
  expect(editor.commands.undo()).toBe(true);
  expect(editor.getJSON()).toEqual(before);
  expect(editor.commands.redo()).toBe(true);
  expect(resolveAIRevisions(editor, listAIRevisionIds(editor), true)).toBe(true);
  expect(editor.state.doc.textContent).toBe("头连固定部尾。快");
  editor.commands.undo();
  expect(resolveAIRevisions(editor, listAIRevisionIds(editor), false)).toBe(true);
  expect(editor.getJSON()).toEqual(original);
});

test("reverting to the baseline removes the pending mark and remains undoable", () => {
  const { editor, capture, edit } = setup(["原文。"], "bold");
  const original = editor.getJSON();
  expect(stageAssistantDocumentEdits(editor, capture("修改全文"), [edit(0, "新稿。")])).toBe("");
  const pending = editor.getJSON();
  expect(
    stageAssistantDocumentEdits(editor, capture("改回全文"), [
      { ...edit(0, "原文。"), originalText: "新稿。" },
    ]),
  ).toBe("");
  expect(editor.getJSON()).toEqual(original);
  expect(editor.commands.undo()).toBe(true);
  expect(editor.getJSON()).toEqual(pending);
});

test("three pending turns preserve both projections across repeated characters, deletes and Unicode", () => {
  const lines = ["甲😀甲。", "乙乙", "甲乙丙", "ABC", "前后", "尾段"];
  const { editor, capture, edit } = setup(lines);
  const original = editor.getJSON();
  let previous = lines;
  for (const drafts of [
    ["乙😀乙。", "乙", "甲丙", "ABCD", "前中后", "尾部段"],
    ["乙😀丙！", "甲", "甲乙丙", "AB", "前后", "尾段。"],
    ["𠮷😀甲。", "丙乙", "乙甲", "ABCD", "前中后", "尾段"],
  ]) {
    const before = editor.getJSON();
    expect(
      stageAssistantDocumentEdits(
        editor,
        capture("/harness-auto 修改全文"),
        drafts.map((s, i) => ({ ...edit(i, s), originalText: previous[i]! })),
        randomUUID(),
      ),
    ).toBe("");
    const after = editor.getJSON();
    expect(tiptapToDocumentBlocks(after).ok).toBe(true);
    expect(resolveAIRevisions(editor, listAIRevisionIds(editor), true)).toBe(true);
    expect(editor.state.doc.content.content.map((n) => n.textContent)).toEqual(drafts);
    editor.commands.undo();
    expect(resolveAIRevisions(editor, listAIRevisionIds(editor), false)).toBe(true);
    expect(editor.getJSON()).toEqual(original);
    editor.commands.undo();
    editor.commands.undo();
    expect(editor.getJSON()).toEqual(before);
    editor.commands.redo();
    expect(editor.getJSON()).toEqual(after);
    previous = drafts;
  }
});

test("a replacement ending beside an earlier deletion does not absorb its paired revision", () => {
  const { editor, capture, edit } = setup(["甲乙"]);
  expect(
    stageAssistantDocumentEdits(editor, capture("修改全文"), [edit(0, "甲丙")], randomUUID()),
  ).toBe("");
  const previous = listAIRevisionIds(editor);
  editor.commands.setTextSelection({ from: 1, to: 2 });
  expect(
    stageAssistantDocumentEdits(
      editor,
      capture("/harness-auto 改成丁"),
      [{ ...edit(0, "丁"), originalText: "甲", offset: 0 }],
      randomUUID(),
    ),
  ).toBe("");
  expect(listAIRevisionIds(editor)).toContain(previous[0]);
  expect(resolveAIRevisions(editor, previous, false)).toBe(true);
  expect(resolveAIRevisions(editor, listAIRevisionIds(editor), true)).toBe(true);
  expect(editor.state.doc.textContent).toBe("丁乙");
});

test.each([
  "这段再短点，直接改成‘将支架安装到机架上。’",
  "把选中文字替换为“手动装配。”",
  "改为：「安装支架。」",
])("a quoted destination must not shrink or invalidate a pending selection: %s", (command) => {
  const { editor, capture, edit } = setup(["手动地将支架安装到机架上。", "不改"]);
  const draft = "手动将支架安装到机架上。";
  expect(stageAssistantDocumentEdits(editor, capture("修改全文"), [edit(0, draft)])).toBe("");
  editor.commands.setTextSelection({ from: 1, to: 1 + editor.state.doc.firstChild!.content.size });
  const grant = capture("/harness-auto " + command);
  expect(grant.write).toBe(true);
  expect(grant.target.focus).toMatchObject([{ from: 0, to: draft.length }]);
  expect(stageAssistantDocumentEdits(editor, grant, [edit(1, "不允许")])).toContain("未写入");
});

test("inserting before an existing replacement leaves that revision independently reviewable", () => {
  const { editor, capture, edit } = setup(["前甲"]);
  expect(
    stageAssistantDocumentEdits(editor, capture("修改全文"), [edit(0, "前乙")], randomUUID()),
  ).toBe("");
  const previous = listAIRevisionIds(editor);
  expect(
    stageAssistantDocumentEdits(
      editor,
      capture("修改全文"),
      [{ ...edit(0, "前新增乙"), originalText: "前乙" }],
      randomUUID(),
    ),
  ).toBe("");
  expect(listAIRevisionIds(editor)).toContain(previous[0]);
  expect(resolveAIRevisions(editor, previous, false)).toBe(true);
  expect(resolveAIRevisions(editor, listAIRevisionIds(editor), true)).toBe(true);
  expect(editor.state.doc.textContent).toBe("前新增甲");
});

test("a no-op never reports successful staging", () => {
  const { capture, editor, edit } = setup(["原文。"]);
  expect(stageAssistantDocumentEdits(editor, capture("修改正文"), [edit(0, "原文。")])).not.toBe(
    "",
  );
});
test.each([true, false])(
  "review and undo preserve supplementary characters and repeats: accept=%s",
  (accept) => {
    const { capture, editor, edit } = setup(["𠮷甲乙甲乙。。", "结构😀。"]);
    const before = editor.getJSON();
    expect(
      stageAssistantDocumentEdits(editor, capture("修改正文"), [
        edit(0, "𠮷甲甲乙。"),
        edit(1, "结构好。"),
      ]),
    ).toBe("");
    const staged = editor.getJSON();
    expect(resolveAIRevisions(editor, listAIRevisionIds(editor), accept)).toBe(true);
    expect(editor.state.doc.textContent).toBe(
      accept ? "𠮷甲甲乙。结构好。" : "𠮷甲乙甲乙。。结构😀。",
    );
    editor.commands.undo();
    expect(editor.getJSON()).toEqual(staged);
    editor.commands.undo();
    expect(editor.getJSON()).toEqual(before);
  },
);
