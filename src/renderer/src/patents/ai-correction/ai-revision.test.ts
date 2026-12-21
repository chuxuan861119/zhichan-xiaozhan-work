import { randomUUID } from "node:crypto";
import { Editor } from "@tiptap/core";
import { afterEach, expect, test } from "vitest";
import { createPatentExtensions } from "../../editor/extensions";
import { listAIRevisionIds, resolveAIRevisions } from "../../editor/extensions/ai-revision";
import { countDocumentText, countSelectedText } from "../../editor/status-counts";
import {
  inspectTextPolishSelection,
  stageInsertionAtAnchor,
  stageQuotedAIRevisions,
  stageTextPolish,
} from "./text-polish-anchor";

let editor: Editor;
afterEach(() => editor?.destroy());

function prepare() {
  editor = new Editor({
    extensions: createPatentExtensions(),
    content: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { nodeId: randomUUID() },
          content: [
            { type: "text", text: "前" },
            { type: "text", text: "慢速", marks: [{ type: "bold" }] },
            { type: "text", text: "尾。" },
          ],
        },
        {
          type: "paragraph",
          attrs: { nodeId: randomUUID() },
          content: [{ type: "text", text: "第多二段。" }],
        },
      ],
    },
  });
  editor.commands.selectAll();
  const selected = inspectTextPolishSelection(editor, "description");
  if (selected.status !== "ready") throw Error("selection");
  return {
    anchor: { ...selected.scope, originalText: selected.text, originalTextHash: "a".repeat(64) },
    polishedText: "前快速尾。\n第二段新增。",
  };
}

test("stages only changed runs, resolves one paired replacement from a partial selection, and undoes once", () => {
  const result = prepare();
  const original = editor.getJSON();
  expect(stageTextPolish(editor, result)).toEqual({ ok: true, count: 3 });
  const staged = editor.getJSON();
  expect(editor.state.doc.textBetween(0, editor.state.doc.content.size, "\n")).toBe(
    "前慢快速尾。\n第多二段新增。",
  );
  const marks = editor.view.dom.querySelectorAll("[data-ai-revision-kind]");
  expect(Array.from(marks, (n) => n.textContent)).toEqual(["慢", "快", "多", "新增"]);
  expect(marks[0]!.getAttribute("data-ai-revision-id")).toBe(
    marks[1]!.getAttribute("data-ai-revision-id"),
  );
  editor.commands.setTextSelection({ from: 3, to: 4 });
  expect(listAIRevisionIds(editor, true)).toEqual([marks[0]!.getAttribute("data-ai-revision-id")]);
  expect(resolveAIRevisions(editor, listAIRevisionIds(editor, true), true)).toBe(true);
  expect(editor.getJSON().content?.[0]?.content).toContainEqual({
    type: "text",
    text: "快速",
    marks: [{ type: "bold" }],
  });
  expect(listAIRevisionIds(editor)).toHaveLength(2);
  editor.commands.undo();
  expect(editor.getJSON()).toEqual(staged);
  expect(resolveAIRevisions(editor, listAIRevisionIds(editor), false)).toBe(true);
  expect(editor.getJSON()).toEqual(original);
});

test("rejects pending edits and stale or structurally altered drafts without blocking ordinary text", () => {
  const result = prepare();
  expect(stageTextPolish(editor, { ...result, polishedText: "合并两段。" }).ok).toBe(false);
  expect(stageTextPolish(editor, result).ok).toBe(true);
  const before = editor.getJSON();
  editor.view.dispatch(editor.state.tr.insertText("损", 3));
  editor.view.dispatch(editor.state.tr.delete(1, 4));
  expect(editor.getJSON()).toEqual(before);
  editor.commands.setTextSelection({ from: 1, to: 2 });
  expect(listAIRevisionIds(editor, true)).toEqual([]);
  editor.view.dispatch(editor.state.tr.insertText("新", 1));
  expect(editor.getText()).toMatch(/^新前/);
  expect(stageTextPolish(editor, result).ok).toBe(false);
});

test("staging an unchanged draft produces no markup or history, while undoing a real draft restores both paragraphs", () => {
  const result = prepare();
  const before = editor.getJSON();
  expect(stageTextPolish(editor, { ...result, polishedText: result.anchor.originalText })).toEqual({
    ok: true,
    count: 0,
  });
  expect(editor.can().undo()).toBe(false);
  expect(stageTextPolish(editor, result).ok).toBe(true);
  editor.commands.undo();
  expect(editor.getJSON()).toEqual(before);
  editor.commands.redo();
  expect(resolveAIRevisions(editor, listAIRevisionIds(editor), true)).toBe(true);
  expect(editor.getText({ blockSeparator: "\n" })).toBe(result.polishedText);
});

test("an explicit range leaves the real cursor alone and pending text cannot be sent again", () => {
  const result = prepare();
  editor.commands.setTextSelection(4);
  const target = inspectTextPolishSelection(editor, "description", { from: 1, to: 3 });
  expect(target).toMatchObject({ status: "ready", text: "前慢" });
  expect(editor.state.selection.from).toBe(4);
  expect(stageTextPolish(editor, result).ok).toBe(true);
  expect(inspectTextPolishSelection(editor, "description", { from: 2, to: 4 })).toMatchObject({
    status: "invalid",
    message: expect.stringContaining("修订"),
  });
});

test("an explicit deletion across paragraphs only removes their selected text", () => {
  const result = prepare();
  expect(stageTextPolish(editor, { ...result, polishedText: "" })).toEqual({ ok: true, count: 2 });
  expect(resolveAIRevisions(editor, listAIRevisionIds(editor), true)).toBe(true);
  expect(editor.state.doc.childCount).toBe(2);
  expect(editor.state.doc.textContent).toBe("");
});

test("a mixed draft resolves only editable text and refuses any modified formula token", () => {
  prepare();
  editor.commands.setContent({
    type: "doc",
    content: [
      {
        type: "paragraph",
        attrs: { nodeId: randomUUID() },
        content: [
          { type: "text", text: "前言" },
          { type: "inlineMath", attrs: { latex: "x=y" } },
          { type: "text", text: "后记" },
        ],
      },
    ],
  });
  const selected = inspectTextPolishSelection(editor, "description", {
    from: 0,
    to: editor.state.doc.content.size,
  });
  if (selected.status !== "ready") throw Error("selection");
  expect(selected.scope.formatVersion).toBe(2);
  const anchor = {
    ...selected.scope,
    originalText: selected.text,
    originalTextHash: "a".repeat(64),
  };
  const original = editor.getJSON();
  expect(
    stageTextPolish(editor, { anchor, polishedText: selected.text.replace("x=y", "x=z") }).ok,
  ).toBe(false);
  expect(
    stageTextPolish(editor, { anchor, polishedText: selected.text.replace("后记", "后文") }).ok,
  ).toBe(true);
  expect(resolveAIRevisions(editor, listAIRevisionIds(editor), false)).toBe(true);
  expect(editor.getJSON()).toEqual(original);
});

test("copy uses proposed text, preserves bold and does not carry revision IDs; word counts use the same draft", () => {
  const result = prepare();
  expect(stageTextPolish(editor, result).ok).toBe(true);
  editor.commands.selectAll();
  const copy = editor.view.serializeForClipboard(editor.state.selection.content());
  expect(copy.text.replace(/\n+/g, "\n")).toBe(result.polishedText);
  expect(copy.dom.textContent).toBe(result.polishedText.replace("\n", ""));
  expect(copy.dom.querySelector("strong")?.textContent).toBe("快速");
  expect(copy.dom.querySelector("[data-ai-revision-id]")).toBeNull();
  expect(countDocumentText(editor.state.doc).totalCharacters).toBe(result.polishedText.length - 1);
  editor.commands.setTextSelection({ from: 2, to: 3 });
  const deletedOnly = editor.view.serializeForClipboard(editor.state.selection.content());
  expect(deletedOnly.text).toBe("");
  expect(countSelectedText(editor.state.doc, 2, 4)).toBe(1);
});

test("stages at a captured cursor without moving the user's current cursor or writing to a stale source", () => {
  prepare();
  const blockId = editor.state.doc.firstChild!.attrs.nodeId as string;
  const anchor = { blockId, offset: 2, originalBlockText: "前慢速尾。" };
  expect(
    stageInsertionAtAnchor(editor, { ...anchor, originalBlockText: "已变更" }, "未写入").ok,
  ).toBe(false);
  editor.commands.setTextSelection(editor.state.doc.content.size - 1);
  expect(stageInsertionAtAnchor(editor, anchor, "新增")).toEqual({ ok: true, count: 1 });
  expect(editor.state.doc.firstChild?.textContent).toBe("前慢新增速尾。");
  expect(
    editor.view.dom.querySelector("[data-ai-revision-kind=insert]")?.closest("strong"),
  ).not.toBeNull();
  expect(resolveAIRevisions(editor, listAIRevisionIds(editor), false)).toBe(true);
  expect(editor.state.doc.firstChild?.textContent).toBe(anchor.originalBlockText);
});

test("inserts into an empty paragraph using its ID and rejects structural ambiguity", () => {
  prepare();
  const id = randomUUID();
  editor.commands.setContent({
    type: "doc",
    content: [{ type: "paragraph", attrs: { nodeId: id } }],
  });
  const anchor = { blockId: id, offset: 0, originalBlockText: "" };
  expect(stageInsertionAtAnchor(editor, anchor, "甲\n乙").ok).toBe(false);
  expect(stageInsertionAtAnchor(editor, anchor, "甲")).toEqual({ ok: true, count: 1 });
  expect(resolveAIRevisions(editor, listAIRevisionIds(editor), true)).toBe(true);
  expect(editor.state.doc.textContent).toBe("甲");
});

test("several independent quotes preserve local formatting, ignore changed lines and undo together", () => {
  const { anchor } = prepare();
  editor.view.dispatch(editor.state.tr.insertText("改写", 1, 3));
  const before = editor.getJSON();
  const result = stageQuotedAIRevisions(editor, anchor, [
    { originalText: "慢速", replacement: "快速" },
    { originalText: "多", replacement: "" },
    { originalText: "二段", replacement: "二节" },
  ]);
  expect(result).toEqual({ ok: true, count: 2, skipped: 1 });
  expect(editor.getText({ blockSeparator: "\n" })).toBe("改写速尾。\n第二节。");
  editor.commands.undo();
  expect(editor.getJSON()).toEqual(before);
});

test("ambiguous and overlapping quotes cannot win by ordering; all matches stay within the grant", () => {
  prepare();
  const id = randomUUID();
  editor.commands.setContent({
    type: "doc",
    content: [
      {
        type: "paragraph",
        attrs: { nodeId: id },
        content: [{ type: "text", text: "外甲甲乙甲乙边丙丁外甲乙" }],
      },
    ],
  });
  const selected = inspectTextPolishSelection(editor, "description", { from: 3, to: 10 });
  if (selected.status !== "ready") throw Error("selection");
  const anchor = {
    ...selected.scope,
    originalText: selected.text,
    originalTextHash: "a".repeat(64),
  };
  expect(anchor.originalText).toBe("甲乙甲乙边丙丁");
  expect(
    stageQuotedAIRevisions(editor, anchor, [{ originalText: "甲乙", replacement: "X" }]).ok,
  ).toBe(false);
  expect(
    stageQuotedAIRevisions(editor, anchor, [
      { originalText: "甲乙", replacement: "X", all: true },
      { originalText: "边丙", replacement: "Y" },
      { originalText: "丙丁", replacement: "Z" },
      { originalText: "外甲", replacement: "K" },
    ]),
  ).toEqual({ ok: true, count: 2, skipped: 3 });
  expect(editor.getText()).toBe("外甲XX边丙丁外甲乙");
});

test("quoted edits in mixed selections may edit text but not the object token or unselected content", () => {
  prepare();
  editor.commands.setContent({
    type: "doc",
    content: [
      {
        type: "paragraph",
        attrs: { nodeId: randomUUID() },
        content: [
          { type: "text", text: "前言" },
          { type: "inlineMath", attrs: { latex: "Q=P/R" } },
          { type: "text", text: "后记" },
        ],
      },
    ],
  });
  editor.commands.selectAll();
  const selected = inspectTextPolishSelection(editor, "description");
  if (selected.status !== "ready") throw Error("selection");
  const anchor = {
    ...selected.scope,
    originalText: selected.text,
    originalTextHash: "a".repeat(64),
  };
  expect(
    stageQuotedAIRevisions(editor, anchor, [
      { originalText: "后记", replacement: "后文" },
      { originalText: "Q=P/R", replacement: "bad" },
    ]),
  ).toEqual({ ok: true, count: 1, skipped: 1 });
  const formula = editor.state.doc.firstChild?.content.content.find(
    (n) => n.type.name === "inlineMath",
  );
  expect(formula?.attrs.latex).toBe("Q=P/R");
});

test("insertions from adjacent non-overlapping quotes keep their intended order at a shared boundary", () => {
  const { anchor } = prepare();
  expect(
    stageQuotedAIRevisions(editor, anchor, [
      { originalText: "慢", replacement: "慢甲" },
      { originalText: "速", replacement: "乙速" },
    ]),
  ).toEqual({ ok: true, count: 2, skipped: 0 });
  expect(editor.getText({ blockSeparator: "\n" })).toBe("前慢甲乙速尾。\n第多二段。");
});
