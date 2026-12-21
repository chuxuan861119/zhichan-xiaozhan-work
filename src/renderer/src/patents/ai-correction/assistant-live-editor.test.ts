import { randomUUID } from "node:crypto";
import { Editor } from "@tiptap/core";
import { expect, test } from "vitest";
import { createPatentExtensions } from "../../editor/extensions";
import {
  listAIRevisionIds,
  prepareTurnWithdrawal,
  resolveAIRevisions,
} from "../../editor/extensions/ai-revision";
import { assistantReplyMode } from "./assistant-edit-intent";
import { captureAssistantTurn, stageAssistantDocumentEdits } from "./assistant-live-editor";

test.each([
  "只提供修改建议",
  "仅提建议，润色这段",
  "暂时不要直接改正文，给修改意见",
  "只给建议，不要优化正文",
  "不要进行任何修改",
])("never writes advice: %s", (command) => {
  expect(assistantReplyMode(command)).not.toBe("edit");
});
test.each(["检查并修改语病", "检查一下并修正错字", "用第二版替换原文"])(
  "explicit revision: %s",
  (command) => {
    expect(assistantReplyMode(command)).toBe("edit");
  },
);

test("auto mode respects partial selections, conflicts and numbered paragraphs", () => {
  const ids = [randomUUID(), randomUUID()];
  const editor = new Editor({
    extensions: createPatentExtensions(),
    content: {
      type: "doc",
      content: ["支架与底座", "另一处支架"].map((text, i) => ({
        type: "paragraph",
        attrs: { nodeId: ids[i] },
        content: [{ type: "text", text }],
      })),
    },
  });
  const capture = (s: string) => captureAssistantTurn(editor, "description", undefined, s).target;
  try {
    editor.commands.setTextSelection({ from: 1, to: 3 });
    for (const req of [
      "改善用词，保持技术含义",
      "精简文字，确保通顺",
      "解释一下",
      "把“支架”改为“支撑架”",
    ]) {
      expect(capture(req)).toMatchObject({
        scope: "selection",
        focus: [{ blockId: ids[0], from: 0, to: 2 }],
      });
    }
    expect(() => capture("全文统一术语")).toThrow("取消选区");
    expect(() => capture("修改第二段")).toThrow();
    editor.commands.setTextSelection(1);
    expect(() => capture("修改[0002]")).toThrow();
    editor.commands.insertContentAt(0, {
      type: "paragraph",
      attrs: { nodeId: randomUUID(), textAlign: "left", paragraphIndentMm: 0 },
      content: [{ type: "text", text: "背景技术" }],
    });
    expect(capture("修改[0002]")).toMatchObject({
      scope: "selection",
      focus: [{ blockId: ids[1] }],
    });
    expect(() => capture("修改第一段和第三段")).toThrow();
  } finally {
    editor.destroy();
  }
});

test.each([
  [
    "claims",
    ["1. 参考条款。", "2. 其他条款。", "3. 目标条款。"],
    "参考第1项权利要求，只修改第3项权利要求",
    0,
  ],
  [
    "claims",
    ["1. 参考条款。", "2. 其他条款。", "3. 目标条款。"],
    "参考第1项权利要求，只修改第3项，把目标条款改成新表述，保留其他文字。",
    0,
  ],
  [
    "claims",
    ["1. 参考条款。", "2. 其他条款。", "3. 目标条款。"],
    "参考第1至第2项权利要求，只修改第3项权利要求",
    1,
  ],
  ["claims", ["1. 目标条款。", "2. 其他条款。"], "只改权利要求一的语病", 1],
  ["claims", ["1. 目标条款。", "2. 其他条款。"], "只修改权利要求书的第1项", 1],
  [
    "description",
    ["背景技术", "第一段有连接杆。", "第二段有连接杆。"],
    "只把背景技术第一段里的“连接杆”改成“支撑杆”。",
    2,
  ],
  [
    "claims",
    ["1. 装置设有连接杆。", "2. 根据权利要求1所述的装置，连接杆为圆柱形。"],
    "只改权利要求1中的“连接杆”。",
    1,
  ],
  [
    "description",
    ["背景技术", "由连接杆支撑。", "说明书保留原有结构。"],
    "把“连接杆”改成“支撑杆”。",
    2,
  ],
] as const)("enforces the smallest explicit write target in %s", (book, lines, command, other) => {
  const ids = lines.map(() => randomUUID());
  const editor = new Editor({
    extensions: createPatentExtensions(),
    content: {
      type: "doc",
      content: lines.map((text, i) => ({
        type: "paragraph",
        attrs: { nodeId: ids[i] },
        content: [{ type: "text", text }],
      })),
    },
  });
  try {
    const capture = captureAssistantTurn(editor, book, undefined, command);
    expect(
      stageAssistantDocumentEdits(editor, capture, [
        { blockId: ids[other]!, part: 0, originalText: lines[other]!, replacement: "不应写入" },
      ]),
    ).toContain("未写入");
    expect(listAIRevisionIds(editor)).toHaveLength(0);
  } finally {
    editor.destroy();
  }
});

test("a later turn revises pending text, with distinct turn withdrawal and full rejection", () => {
  const blockId = randomUUID();
  const editor = new Editor({
    extensions: createPatentExtensions(),
    content: {
      type: "doc",
      content: [
        { type: "paragraph", attrs: { nodeId: blockId }, content: [{ type: "text", text: "甲" }] },
      ],
    },
  });
  const stage = (originalText: string, replacement: string) =>
    stageAssistantDocumentEdits(
      editor,
      captureAssistantTurn(editor, "description", undefined, "修改全文"),
      [{ blockId, part: 0, originalText, replacement }],
    );
  try {
    const turnId = randomUUID();
    expect(
      stageAssistantDocumentEdits(
        editor,
        captureAssistantTurn(editor, "description", undefined, "修改全文"),
        [{ blockId, part: 0, originalText: "甲", replacement: "乙" }],
        turnId,
      ),
    ).toBe("");
    const marked = editor.getJSON();
    const reopened = new Editor({ extensions: createPatentExtensions(), content: marked });
    try {
      expect(listAIRevisionIds(reopened)[0]).toMatch(new RegExp("^" + turnId + ":"));
    } finally {
      reopened.destroy();
    }
    const second = randomUUID();
    expect(
      stageAssistantDocumentEdits(
        editor,
        captureAssistantTurn(editor, "description", undefined, "/harness-auto 再短点"),
        [{ blockId, part: 0, originalText: "乙", replacement: "丙" }],
        second,
      ),
    ).toBe("");
    const ids = listAIRevisionIds(editor);
    expect(ids).toHaveLength(1);
    expect(ids[0]).toMatch(new RegExp("^" + second + ":"));
    expect(editor.state.doc.textContent).toBe("甲丙");
    const withdraw = prepareTurnWithdrawal(editor, ids);
    expect(withdraw?.()).toBe(true);
    expect(editor.getJSON()).toEqual(marked);
    expect(editor.commands.undo()).toBe(true);
    expect(resolveAIRevisions(editor, ids, false)).toBe(true);
    expect(editor.state.doc.textContent).toBe("甲");
    expect(withdraw?.()).toBe(false);
    expect(editor.commands.undo()).toBe(true);
    expect(resolveAIRevisions(editor, ids, true)).toBe(true);
    expect(editor.state.doc.textContent).toBe("丙");
    expect(stage("丙", "丁")).toBe("");
    expect(resolveAIRevisions(editor, listAIRevisionIds(editor), false)).toBe(true);
    expect(editor.state.doc.textContent).toBe("丙");
  } finally {
    editor.destroy();
  }
});
test("exact replacement stages far-apart matches in a single long paragraph", () => {
  const blockId = randomUUID(),
    middle = "中间未动的技术描述。".repeat(220);
  const originalText = "连接杆。" + middle + "连接杆。";
  const editor = new Editor({
    extensions: createPatentExtensions(),
    content: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { nodeId: blockId },
          content: [{ type: "text", text: originalText }],
        },
      ],
    },
  });
  try {
    const turn = captureAssistantTurn(
      editor,
      "description",
      undefined,
      "把所有“连接杆”改成“支撑杆”。",
    );
    expect(
      stageAssistantDocumentEdits(editor, turn, [
        {
          blockId,
          part: 0,
          originalText,
          replacement: "越界文本",
          literal: { source: "连接杆", replacement: "支撑杆" },
        },
      ]),
    ).toContain("未写入");
    expect(listAIRevisionIds(editor)).toHaveLength(0);
    expect(
      stageAssistantDocumentEdits(editor, turn, [
        {
          blockId,
          part: 0,
          originalText,
          replacement: "支撑杆。" + middle + "支撑杆。",
          literal: { source: "连接杆", replacement: "支撑杆" },
        },
      ]),
    ).toBe("");
    expect(listAIRevisionIds(editor)).toHaveLength(2);
    expect(resolveAIRevisions(editor, listAIRevisionIds(editor), true)).toBe(true);
    expect(editor.state.doc.textContent).toBe("支撑杆。" + middle + "支撑杆。");
  } finally {
    editor.destroy();
  }
});

test("deictic wording and an explicit selection never grant access to surrounding text", () => {
  const a = randomUUID(),
    b = randomUUID(),
    originalText = "选中。不得改。";
  const editor = new Editor({
    extensions: createPatentExtensions(),
    content: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { nodeId: a },
          content: [{ type: "text", text: originalText }],
        },
        {
          type: "paragraph",
          attrs: { nodeId: b },
          content: [{ type: "text", text: "其他段落。" }],
        },
      ],
    },
  });
  try {
    editor.commands.setTextSelection({ from: 1, to: 4 });
    for (const command of ["把这段改得更专业一点", "只修改当前段落选中的这句"]) {
      const turn = captureAssistantTurn(editor, "description", undefined, command);
      expect(turn.target.focus).toEqual([{ blockId: a, part: 0, from: 0, to: 3 }]);
      expect(
        stageAssistantDocumentEdits(editor, turn, [
          { blockId: a, part: 0, originalText, replacement: "不应改掉后半段。" },
        ]),
      ).toContain("未写入");
    }
  } finally {
    editor.destroy();
  }
});

test.each(["/harness-auto", "/harness-edit"])(
  "%s preserves narrow proposals without edit keywords",
  (prefix) => {
    const ids = [randomUUID(), randomUUID()];
    const editor = new Editor({
      extensions: createPatentExtensions(),
      content: {
        type: "doc",
        content: ["支架连接底座。", "另一个支架。"].map((text, i) => ({
          type: "paragraph",
          attrs: { nodeId: ids[i] },
          content: [{ type: "text", text }],
        })),
      },
    });
    const capture = (s: string) =>
      captureAssistantTurn(editor, "description", undefined, prefix + " " + s);
    try {
      editor.commands.setTextSelection(3);
      expect(capture("这段顺一下")).toMatchObject({
        write: true,
        target: { scope: "selection", focus: [{ blockId: ids[0], from: 0, to: 7 }] },
      });
      expect(capture("光标处插入一行").target).toMatchObject({
        scope: "cursor",
        focus: [{ blockId: ids[0], from: 2, to: 2 }],
      });
      editor.commands.setTextSelection({ from: 3, to: 5 });
      const turn = capture("再短点");
      expect(turn.write).toBe(true);
      expect(turn.target.focus).toEqual([{ blockId: ids[0], part: 0, from: 2, to: 4 }]);
      expect(
        stageAssistantDocumentEdits(editor, turn, [
          { blockId: ids[1]!, part: 0, originalText: "另一个支架。", replacement: "其他。" },
        ]),
      ).toContain("未写入");
      expect(listAIRevisionIds(editor)).toHaveLength(0);
    } finally {
      editor.destroy();
    }
  },
);

test("Harness auto still admits cross-book or unresolved questions without granting writes", () => {
  const editor = new Editor({
    extensions: createPatentExtensions(),
    content: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { nodeId: randomUUID() },
          content: [{ type: "text", text: "装置。" }],
        },
      ],
    },
  });
  try {
    for (const text of [
      "权利要求1和2有支持吗？",
      "背景技术讲了什么？",
      "第一段和第二段有什么不同？",
    ]) {
      expect(
        captureAssistantTurn(editor, "description", undefined, "/harness-auto " + text).write,
      ).toBe(false);
    }
    expect(
      captureAssistantTurn(
        null,
        "description",
        { kind: "read-only", view: "overview" },
        "/harness-auto 修改全文",
      ).write,
    ).toBe(false);
    expect(
      captureAssistantTurn(editor, "description", undefined, "/harness-auto 修改全文", true).write,
    ).toBe(false);
  } finally {
    editor.destroy();
  }
});

test("Harness read keeps the current selection without granting writes or inventing a selection", () => {
  const blockId = randomUUID();
  const editor = new Editor({
    extensions: createPatentExtensions(),
    content: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { nodeId: blockId },
          content: [{ type: "text", text: "前言。连接部件。" }],
        },
      ],
    },
  });
  try {
    editor.commands.setTextSelection({ from: 4, to: 8 });
    const turn = captureAssistantTurn(editor, "description", undefined, "/harness 怎么修改？");
    expect(turn.write).toBe(false);
    expect(turn.target).toMatchObject({
      scope: "selection",
      focus: [{ blockId, part: 0, from: 3, to: 7 }],
    });
    editor.commands.setTextSelection(4);
    expect(() =>
      captureAssistantTurn(editor, "description", undefined, "/harness 解释选区"),
    ).toThrow("选中");
  } finally {
    editor.destroy();
  }
});

test("a partial selection cannot silently narrow an explicit whole-document Harness command", () => {
  const editor = new Editor({
    extensions: createPatentExtensions(),
    content: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { nodeId: randomUUID() },
          content: [{ type: "text", text: "支架和支架" }],
        },
      ],
    },
  });
  try {
    editor.commands.setTextSelection({ from: 1, to: 3 });
    expect(() =>
      captureAssistantTurn(
        editor,
        "description",
        undefined,
        "/harness-edit 全文把“支架”改成“底座”",
      ),
    ).toThrow("取消选区");
  } finally {
    editor.destroy();
  }
});

test("a named chapter does not authorize changing another chapter or the title", () => {
  const ids = Array.from({ length: 5 }, () => randomUUID());
  const editor = new Editor({
    extensions: createPatentExtensions(),
    content: {
      type: "doc",
      content: ["标题", "背景技术", "较长背景。", "具体实施方式", "保留结构。"].map((text, i) => ({
        type: "paragraph",
        attrs: { nodeId: ids[i] },
        content: [{ type: "text", text }],
      })),
    },
  });
  try {
    const capture = captureAssistantTurn(editor, "description", undefined, "只精简背景技术。");
    const background = {
      blockId: ids[2]!,
      part: 0,
      originalText: "较长背景。",
      replacement: "简短背景。",
    };
    const embodiment = {
      blockId: ids[4]!,
      part: 0,
      originalText: "保留结构。",
      replacement: "删掉结构。",
    };
    expect(stageAssistantDocumentEdits(editor, capture, [background, embodiment])).toContain(
      "未写入",
    );
    expect(listAIRevisionIds(editor)).toHaveLength(0);
    const withReference = captureAssistantTurn(
      editor,
      "description",
      undefined,
      "参考具体实施方式，只精简背景技术。",
    );
    expect(stageAssistantDocumentEdits(editor, withReference, [embodiment])).toContain("未写入");
    expect(stageAssistantDocumentEdits(editor, capture, [background])).toBe("");
  } finally {
    editor.destroy();
  }
});

test("reference book does not become the target, while a named description section cannot target claims", () => {
  const editor = new Editor({
    extensions: createPatentExtensions(),
    content: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { nodeId: randomUUID() },
          content: [{ type: "text", text: "1. 一种装置。" }],
        },
      ],
    },
  });
  try {
    expect(
      captureAssistantTurn(editor, "claims", undefined, "按照说明书的实施方式改一下权利要求1。")
        .write,
    ).toBe(true);
    expect(
      captureAssistantTurn(editor, "claims", undefined, "将权利要求1中的术语与说明书保持一致。")
        .write,
    ).toBe(true);
    expect(() =>
      captureAssistantTurn(editor, "claims", undefined, "把具体实施方式改短一点。"),
    ).toThrow("说明书");
  } finally {
    editor.destroy();
  }
});

test.each(["selection", "cursor"] as const)(
  "an exact %s edit stays at the first of identical characters",
  (mode) => {
    const id = randomUUID(),
      editor = new Editor({
        extensions: createPatentExtensions(),
        content: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              attrs: { nodeId: id },
              content: [
                { type: "text", text: "甲", marks: [{ type: "bold" }] },
                { type: "text", text: "甲甲" },
              ],
            },
          ],
        },
      });
    try {
      editor.commands.setTextSelection(mode === "selection" ? { from: 1, to: 2 } : 1);
      const capture = captureAssistantTurn(
        editor,
        "description",
        undefined,
        mode === "selection" ? "删除选中文字" : "在光标处添加一个甲",
      );
      expect(
        stageAssistantDocumentEdits(editor, capture, [
          {
            blockId: id,
            part: 0,
            originalText: "甲甲甲",
            replacement: mode === "selection" ? "甲甲" : "甲甲甲甲",
          },
        ]),
      ).toBe("");
      const first = editor.state.doc.firstChild!.firstChild!;
      expect(first.marks.find((m) => m.type.name === "aiRevision")?.attrs.kind).toBe(
        mode === "selection" ? "delete" : "insert",
      );
      if (mode === "selection") expect(first.marks.some((m) => m.type.name === "bold")).toBe(true);
    } finally {
      editor.destroy();
    }
  },
);

test("a windowed replacement changes only the exact selection at the end of a long paragraph", () => {
  const id = randomUUID(),
    prefix = "重复字。".repeat(8000),
    hint = "末尾。";
  const editor = new Editor({
    extensions: createPatentExtensions(),
    content: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { nodeId: id },
          content: [{ type: "text", text: prefix + hint }],
        },
      ],
    },
  });
  try {
    editor.commands.setTextSelection({
      from: prefix.length + 1,
      to: prefix.length + hint.length + 1,
    });
    const capture = captureAssistantTurn(editor, "description", undefined, "修改选中文字");
    const edit = {
      blockId: id,
      part: 0,
      offset: prefix.length,
      originalText: hint,
      replacement: "结尾。",
    };
    expect(stageAssistantDocumentEdits(editor, capture, [{ ...edit, offset: 4 }])).toContain(
      "未写入",
    );
    expect(listAIRevisionIds(editor)).toHaveLength(0);
    expect(stageAssistantDocumentEdits(editor, capture, [edit])).toBe("");
    expect(editor.state.doc.textContent.startsWith(prefix)).toBe(true);
    expect(listAIRevisionIds(editor)).toHaveLength(1);
  } finally {
    editor.destroy();
  }
});

test("an edited target aborts the whole batch; an unrelated manual edit does not block another target", () => {
  const ids = [randomUUID(), randomUUID()];
  const editor = new Editor({
    extensions: createPatentExtensions(),
    content: {
      type: "doc",
      content: ["甲段。", "乙段。"].map((text, i) => ({
        type: "paragraph",
        attrs: { nodeId: ids[i] },
        content: [{ type: "text", text }],
      })),
    },
  });
  try {
    const capture = captureAssistantTurn(editor, "description", undefined, "修改当前文档");
    editor.commands.insertContentAt(2, "手写");
    const first = { blockId: ids[0]!, part: 0, originalText: "甲段。", replacement: "第一段。" };
    const second = { blockId: ids[1]!, part: 0, originalText: "乙段。", replacement: "另一段。" };
    expect(stageAssistantDocumentEdits(editor, capture, [second, first])).toContain("未写入");
    expect(listAIRevisionIds(editor)).toHaveLength(0);
    expect(editor.state.doc.textContent).toBe("甲手写段。乙段。");
    expect(stageAssistantDocumentEdits(editor, capture, [second])).toBe("");
    expect(listAIRevisionIds(editor).length).toBeGreaterThan(0);
    expect(editor.state.doc.firstChild?.textContent).toBe("甲手写段。");
  } finally {
    editor.destroy();
  }
});
