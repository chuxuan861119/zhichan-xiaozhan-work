import { Editor } from "@tiptap/core";
import { runEditorCommand } from "./commands";
import { createPatentExtensions } from "./extensions";
import { applyFormatPainter, formatPainterKey } from "./extensions/format-painter";
import { moveSelectedText } from "./extensions/selected-text-drag";

test("format painter arms without changing the source or creating an undo entry", () => {
  const editor = new Editor({
    extensions: createPatentExtensions(),
    content: "<p><strong>来源</strong> 与目标</p>",
  });
  try {
    editor.commands.setTextSelection({ from: 1, to: 3 });
    const before = editor.state.doc;
    expect(runEditorCommand(editor, "format-painter")).toBe(true);
    expect(editor.state.doc).toBe(before);
    expect(editor.can().undo()).toBe(false);
  } finally {
    editor.destroy();
  }
});

test("format painter transfers character styling and preserves numbering ownership", () => {
  const editor = new Editor({
    extensions: createPatentExtensions(),
    content:
      '<p data-nodeid="p1"><strong><span style="color: red; background-color: yellow; font-size: 16pt">源</span></strong> 目标<em><span data-reference-mark-number="1">1</span></em> 另一个</p>',
  });
  try {
    const before = editor.state.doc;
    editor.commands.setTextSelection({ from: 1, to: 2 });
    expect(runEditorCommand(editor, "format-painter")).toBe(true);
    editor.commands.setTextSelection({ from: 3, to: 6 });
    expect(applyFormatPainter(editor.view)).toBe(true);
    expect(editor.state.doc.textContent).toBe(before.textContent);
    expect(formatPainterKey.getState(editor.state)).toBeNull();
    const marks = editor.state.doc.resolve(5).nodeAfter?.marks;
    expect(marks?.map((mark) => mark.type.name).sort()).toEqual([
      "bold",
      "referenceMarkToken",
      "textStyle",
    ]);
    expect(marks?.find((mark) => mark.type.name === "textStyle")?.attrs).toMatchObject({
      color: "red",
      backgroundColor: "yellow",
      fontSizePt: 16,
    });
    expect(editor.commands.undo()).toBe(true);
    expect(editor.state.doc.eq(before)).toBe(true);
  } finally {
    editor.destroy();
  }
});

test("repeat paints successive selections and only fully selected paragraphs get block styles", () => {
  const editor = new Editor({
    extensions: createPatentExtensions(),
    content: '<p style="text-align: center" data-line-height="2">源</p><p>部分</p><p>整段</p>',
  });
  try {
    editor.commands.setTextSelection({ from: 1, to: 2 });
    expect(runEditorCommand(editor, "format-painter-repeat")).toBe(true);
    editor.commands.setTextSelection({ from: 4, to: 5 });
    expect(applyFormatPainter(editor.view)).toBe(true);
    expect(editor.state.doc.child(1).attrs.textAlign).not.toBe("center");
    editor.commands.setTextSelection({ from: 8, to: 10 });
    expect(applyFormatPainter(editor.view)).toBe(true);
    expect(editor.state.doc.child(2).attrs).toMatchObject({ textAlign: "center", lineHeight: 2 });
    expect(formatPainterKey.getState(editor.state)?.mode).toBe("repeat");
    editor.view.dom.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(formatPainterKey.getState(editor.state)).toBeNull();
    expect(editor.commands.undo()).toBe(true);
    expect(editor.state.doc.child(2).attrs.textAlign).not.toBe("center");
  } finally {
    editor.destroy();
  }
});

test("moving text across paragraphs preserves marks and inherited font in one undo step", () => {
  const editor = new Editor({
    extensions: createPatentExtensions(),
    content:
      '<p data-nodeid="p1" data-default-font-size-pt="18">甲<strong>乙</strong>丙</p><p data-nodeid="p2">丁戊</p>',
  });
  try {
    const before = editor.state.doc;
    editor.commands.setTextSelection({ from: 2, to: 3 });
    expect(moveSelectedText(editor.view, 2)).toBe(false);
    expect(moveSelectedText(editor.view, 7)).toBe(true);
    expect(editor.state.doc.textBetween(0, editor.state.doc.content.size, "|")).toBe("甲丙|丁乙戊");
    const moved = editor.state.selection.content().content.firstChild?.firstChild;
    expect(moved?.marks.map((mark) => mark.type.name).sort()).toEqual(["bold", "textStyle"]);
    expect(moved?.marks.find((mark) => mark.type.name === "textStyle")?.attrs.fontSizePt).toBe(18);
    expect(editor.commands.undo()).toBe(true);
    expect(editor.state.doc.eq(before)).toBe(true);
  } finally {
    editor.destroy();
  }
});

test("moving a range across ordinary paragraphs preserves the text and paragraph breaks", () => {
  const editor = new Editor({
    extensions: createPatentExtensions(),
    content: "<p>甲乙</p><p>丙丁</p><p>戊己</p>",
  });
  try {
    editor.commands.setTextSelection({ from: 2, to: 6 });
    expect(moveSelectedText(editor.view, 10)).toBe(true);
    expect(editor.state.doc.textBetween(0, editor.state.doc.content.size, "|")).toBe(
      "甲丁|戊乙|丙己",
    );
  } finally {
    editor.destroy();
  }
});

test("selected text tools are inert in a read-only editor and do not drag across table cells", () => {
  const editor = new Editor({
    extensions: createPatentExtensions(),
    content: "<table><tbody><tr><td><p>来源</p></td><td><p>目标</p></td></tr></tbody></table>",
  });
  try {
    editor.commands.setTextSelection({ from: 4, to: 6 });
    const before = editor.state.doc;
    expect(moveSelectedText(editor.view, 11)).toBe(false);
    expect(editor.state.doc).toBe(before);
    editor.setEditable(false);
    expect(runEditorCommand(editor, "format-painter")).toBe(false);
    expect(moveSelectedText(editor.view, 11)).toBe(false);
    expect(editor.state.doc).toBe(before);
  } finally {
    editor.destroy();
  }
});

test("drag protects token boundaries at the source and destination", () => {
  const editor = new Editor({
    extensions: createPatentExtensions(),
    content: '<p>甲<span data-reference-mark-number="12">轴承(12)</span>乙丙</p>',
  });
  try {
    editor.commands.setTextSelection({ from: 5, to: 6 });
    expect(moveSelectedText(editor.view, 10)).toBe(false);
    editor.commands.setTextSelection({ from: 8, to: 9 });
    expect(moveSelectedText(editor.view, 5)).toBe(false);
    editor.commands.setTextSelection({ from: 2, to: 8 });
    expect(moveSelectedText(editor.view, 10)).toBe(true);
  } finally {
    editor.destroy();
  }
});

test("further typing has a separate undo entry after a drag", () => {
  const editor = new Editor({ extensions: createPatentExtensions(), content: "<p>甲乙丙丁</p>" });
  try {
    editor.commands.setTextSelection({ from: 2, to: 3 });
    expect(moveSelectedText(editor.view, 5)).toBe(true);
    editor.commands.insertContent("字");
    expect(editor.commands.undo()).toBe(true);
    expect(editor.state.doc.textContent).toBe("甲丙丁乙");
    expect(editor.commands.undo()).toBe(true);
    expect(editor.state.doc.textContent).toBe("甲乙丙丁");
  } finally {
    editor.destroy();
  }
});

test("painting identical effective formatting does not write a document change", () => {
  const editor = new Editor({
    extensions: createPatentExtensions(),
    content: '<p data-nodeid="plain">甲乙丙丁</p>',
  });
  try {
    const before = editor.state.doc;
    editor.commands.setTextSelection({ from: 1, to: 2 });
    expect(runEditorCommand(editor, "format-painter")).toBe(true);
    editor.commands.setTextSelection({ from: 3, to: 4 });
    expect(applyFormatPainter(editor.view)).toBe(true);
    expect(editor.state.doc).toBe(before);
    expect(editor.can().undo()).toBe(false);
  } finally {
    editor.destroy();
  }
});

test("drag preserves inherited fonts of the two unselected paragraph tails", () => {
  const editor = new Editor({
    extensions: createPatentExtensions(),
    content:
      '<p data-default-font-size-pt="12">甲乙</p><p data-default-font-size-pt="18">丙丁</p><p data-default-font-size-pt="24">戊己</p>',
  });
  try {
    editor.commands.setTextSelection({ from: 2, to: 6 });
    expect(moveSelectedText(editor.view, 10)).toBe(true);
    const font = (position: number) =>
      editor.state.doc
        .resolve(position)
        .nodeAfter?.marks.find((mark) => mark.type.name === "textStyle")?.attrs.fontSizePt;
    expect(font(2)).toBe(18);
    expect(font(10)).toBe(24);
  } finally {
    editor.destroy();
  }
});

test("drag preserves both unselected inline formulas through undo and redo", () => {
  const editor = new Editor({
    extensions: createPatentExtensions(),
    content:
      '<p data-nodeid="p1" data-default-font-size-pt="12">甲乙</p>' +
      '<p data-nodeid="p2" data-default-font-size-pt="18">丙丁<span data-type="inline-math" data-latex="x+1"></span></p>' +
      '<p data-nodeid="p3" data-default-font-size-pt="24">戊庚<span data-type="inline-math" data-latex="y+1"></span>己</p>',
  });
  try {
    const before = editor.state.doc;
    editor.commands.setTextSelection({ from: 2, to: 6 });
    expect(moveSelectedText(editor.view, 11)).toBe(true);
    expect(editor.state.doc.firstChild?.lastChild?.attrs).toMatchObject({
      latex: "x+1",
      fontSizePt: 18,
    });
    expect(editor.state.doc.lastChild?.child(2).attrs).toMatchObject({
      latex: "y+1",
      fontSizePt: 24,
    });
    const moved = editor.state.doc;
    expect(editor.commands.undo()).toBe(true);
    expect(editor.state.doc.eq(before)).toBe(true);
    expect(editor.commands.redo()).toBe(true);
    expect(editor.state.doc.eq(moved)).toBe(true);
  } finally {
    editor.destroy();
  }
});

test("painting adjacent text preserves the inherited inline formula size in serialized content", () => {
  const editor = new Editor({
    extensions: createPatentExtensions(),
    content:
      '<p data-default-font-size-pt="18"><span style="font-size: 12pt">源源</span></p>' +
      '<p data-default-font-size-pt="18">甲<span style="font-size: 12pt">乙</span>' +
      '<span data-type="inline-math" data-latex="x-1"></span></p>',
  });
  try {
    const before = editor.state.doc;
    editor.commands.setTextSelection({ from: 1, to: 2 });
    expect(runEditorCommand(editor, "format-painter")).toBe(true);
    editor.commands.setTextSelection({ from: 5, to: 6 });
    expect(applyFormatPainter(editor.view)).toBe(true);
    expect(editor.getJSON().content?.[1]?.content?.[1]).toMatchObject({
      type: "inlineMath",
      attrs: {
        latex: "x-1",
        fontSizePt: 18,
      },
    });
    expect(editor.commands.undo()).toBe(true);
    expect(editor.state.doc.eq(before)).toBe(true);
  } finally {
    editor.destroy();
  }
});

test("format painter can be undone and redone after an overlapping numbering edit is undone", () => {
  const editor = new Editor({
    extensions: createPatentExtensions(),
    content: '<p data-nodeid="p1"><strong>来源</strong></p><p data-nodeid="p2">轴承安装在座上</p>',
  });
  try {
    const before = editor.state.doc;
    editor.commands.setTextSelection({ from: 1, to: 3 });
    expect(runEditorCommand(editor, "format-painter")).toBe(true);
    editor.commands.setTextSelection({ from: 5, to: 12 });
    expect(applyFormatPainter(editor.view)).toBe(true);
    const painted = editor.state.doc;
    const replaceKeyword = (from: number, to: number, keyword: string) => {
      const { state, view } = editor;
      const replacement = state.schema.text(keyword, state.doc.resolve(from).nodeAfter?.marks);
      view.dispatch(state.tr.replaceWith(from, to, replacement).setMeta("addToHistory", false));
    };
    replaceKeyword(5, 7, "轴承1");
    replaceKeyword(5, 8, "轴承");
    expect(editor.state.doc.eq(painted)).toBe(true);
    expect(editor.commands.undo()).toBe(true);
    expect(editor.state.doc.eq(before)).toBe(true);
    expect(editor.commands.redo()).toBe(true);
    expect(editor.state.doc.eq(painted)).toBe(true);
  } finally {
    editor.destroy();
  }
});

test("drag rejects a paragraph merge that would alter an unselected tail's alignment", () => {
  const editor = new Editor({
    extensions: createPatentExtensions(),
    content:
      '<p style="text-align:left">甲乙</p><p style="text-align:right">丙丁</p><p style="text-align:center">戊己</p>',
  });
  try {
    const before = editor.state.doc;
    editor.commands.setTextSelection({ from: 2, to: 6 });
    expect(moveSelectedText(editor.view, 10)).toBe(false);
    expect(editor.state.doc).toBe(before);
  } finally {
    editor.destroy();
  }
});

test("undoing one paint keeps the copied style available in repeat mode", () => {
  const editor = new Editor({
    extensions: createPatentExtensions(),
    content: "<p><strong>甲</strong>乙丙</p>",
  });
  try {
    editor.commands.setTextSelection({ from: 1, to: 2 });
    expect(runEditorCommand(editor, "format-painter-repeat")).toBe(true);
    editor.commands.setTextSelection({ from: 2, to: 3 });
    expect(applyFormatPainter(editor.view)).toBe(true);
    expect(editor.commands.undo()).toBe(true);
    expect(formatPainterKey.getState(editor.state)?.mode).toBe("repeat");
    expect(applyFormatPainter(editor.view)).toBe(true);
    editor.commands.setTextSelection({ from: 3, to: 4 });
    expect(applyFormatPainter(editor.view)).toBe(true);
    expect(
      editor.state.doc.resolve(3).nodeAfter?.marks.some((mark) => mark.type.name === "bold"),
    ).toBe(true);
  } finally {
    editor.destroy();
  }
});

test("dragging back into the first source paragraph preserves the original prefix font", () => {
  const editor = new Editor({
    extensions: createPatentExtensions(),
    content:
      '<p data-default-font-size-pt="12">甲乙丙</p><p data-default-font-size-pt="18">丁戊己</p>',
  });
  try {
    editor.commands.setTextSelection({ from: 2, to: 7 });
    expect(moveSelectedText(editor.view, 1)).toBe(true);
    expect(editor.state.doc.textBetween(0, editor.state.doc.content.size, "|")).toBe(
      "乙丙|丁甲戊己",
    );
    const prefix = editor.state.doc.resolve(6).nodeAfter;
    expect(prefix?.text).toBe("甲");
    expect(prefix?.marks.find((mark) => mark.type.name === "textStyle")?.attrs.fontSizePt).toBe(12);
  } finally {
    editor.destroy();
  }
});

test("a formula-only paragraph keeps its layout when painting a mixed selection", () => {
  const editor = new Editor({
    extensions: createPatentExtensions(),
    content: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          attrs: { textAlign: "center", defaultFontSizePt: 24 },
          content: [{ type: "text", text: "源" }],
        },
        {
          type: "paragraph",
          attrs: { textAlign: "left", defaultFontSizePt: 12 },
          content: [{ type: "inlineMath", attrs: { latex: "x+1" } }],
        },
        { type: "paragraph", content: [{ type: "text", text: "目标" }] },
      ],
    },
  });
  try {
    editor.commands.setTextSelection({ from: 1, to: 2 });
    expect(runEditorCommand(editor, "format-painter")).toBe(true);
    editor.commands.setTextSelection({ from: 4, to: 9 });
    expect(applyFormatPainter(editor.view)).toBe(true);
    expect(editor.state.doc.child(1).attrs).toMatchObject({
      textAlign: "left",
      defaultFontSizePt: 12,
    });
    expect(editor.state.doc.child(2).attrs).toMatchObject({
      textAlign: "center",
      defaultFontSizePt: 24,
    });
  } finally {
    editor.destroy();
  }
});

test("moving styled text between font baselines batches the inherited font changes", () => {
  const editor = new Editor({
    extensions: createPatentExtensions(),
    content:
      '<p data-nodeid="p1" data-default-font-size-pt="12">' +
      "<em>甲</em>乙".repeat(50) +
      '</p><p data-nodeid="p2" data-default-font-size-pt="18">目标</p>',
  });
  try {
    const before = editor.state.doc;
    let stepCount = 0;
    editor.on("transaction", ({ transaction }) => {
      if (transaction.getMeta("uiEvent") === "drop") stepCount = transaction.steps.length;
    });
    editor.commands.setTextSelection({ from: 1, to: 101 });
    expect(moveSelectedText(editor.view, 104)).toBe(true);
    expect(stepCount).toBe(3);
    const selection = editor.state.selection.content();
    expect(
      selection.content.firstChild?.lastChild?.marks.find((mark) => mark.type.name === "textStyle")
        ?.attrs.fontSizePt,
    ).toBe(12);
    expect(editor.commands.undo()).toBe(true);
    expect(editor.state.doc.eq(before)).toBe(true);
    expect(editor.commands.redo()).toBe(true);
    expect(editor.state.doc.lastChild?.textContent.length).toBe(102);
  } finally {
    editor.destroy();
  }
});

test("text drop resolves before a document pointerup listener can cover the destination", () => {
  const host = document.createElement("div");
  document.body.append(host);
  const editor = new Editor({
    element: host,
    extensions: createPatentExtensions(),
    content: "<p>甲乙丙丁</p>",
  });
  const { view } = editor;
  const overlay = document.createElement("div");
  const originalHit = Object.getOwnPropertyDescriptor(document, "elementFromPoint");
  let hit: HTMLElement = view.dom;
  Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => hit });
  const showToolbar = () => {
    hit = overlay;
  };
  document.addEventListener("pointerup", showToolbar);
  const position = vi.spyOn(view, "posAtCoords").mockImplementation(({ left }) => ({
    pos: left < 20 ? 2 : 5,
    inside: 0,
  }));
  const coords = vi.spyOn(view, "coordsAtPos").mockReturnValue(new DOMRect(35, 0, 1, 20));
  const emit = (type: string, clientX: number, buttons: number) => {
    const event = new MouseEvent(type, {
      bubbles: true,
      cancelable: true,
      buttons,
      clientX,
      clientY: 5,
    });
    Object.defineProperties(event, { pointerType: { value: "mouse" }, pointerId: { value: 1 } });
    view.dom.dispatchEvent(event);
  };
  try {
    editor.commands.setTextSelection({ from: 2, to: 3 });
    const nativeSelection = document.getSelection();
    if (!nativeSelection) throw new Error("Expected a native selection");
    const nativeRange = document.createRange();
    const text = view.dom.querySelector("p")?.firstChild;
    if (!text) throw new Error("Expected editor text");
    nativeRange.setStart(text, 1);
    nativeRange.setEnd(text, 2);
    nativeSelection.removeAllRanges();
    nativeSelection.addRange(nativeRange);
    const browserRange = nativeSelection.getRangeAt(0);
    Object.defineProperty(browserRange, "getClientRects", {
      value: () => [new DOMRect(5, 0, 10, 20)],
    });
    emit("pointerdown", 10, 1);
    emit("pointermove", 35, 1);
    expect(view.dom.dataset.selectedTextDragging).toBe("true");
    emit("pointerup", 35, 0);
    expect(hit).toBe(overlay);
    expect(editor.state.doc.textContent).toBe("甲丙丁乙");
    expect(view.dom.dataset.selectedTextDragging).toBeUndefined();
  } finally {
    position.mockRestore();
    coords.mockRestore();
    document.removeEventListener("pointerup", showToolbar);
    if (originalHit) Object.defineProperty(document, "elementFromPoint", originalHit);
    else Reflect.deleteProperty(document, "elementFromPoint");
    editor.destroy();
    host.remove();
  }
});
