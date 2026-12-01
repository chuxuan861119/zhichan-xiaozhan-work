import { type Editor, Extension } from "@tiptap/core";
import { closeHistory, isHistoryTransaction } from "@tiptap/pm/history";
import { type Attrs, Fragment, Mark, type Node as ProseMirrorNode } from "@tiptap/pm/model";
import {
  AllSelection,
  type EditorState,
  Plugin,
  PluginKey,
  TextSelection,
  type Transaction,
} from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { preserveInlineFormulaSizes } from "./inline-formula-size";
import { isInsideStructuredContainer } from "./patent-paragraph-rules";
import { ReplaceTextMarksStep } from "./replace-text-marks-step";

const characterMarks = ["bold", "italic", "underline", "subscript", "superscript", "textStyle"];
const paragraphStyles = [
  "textAlign",
  "lineHeight",
  "paragraphIndentMm",
  "spaceBeforePt",
  "spaceAfterPt",
  "defaultFontFamily",
  "defaultFontSizePt",
];
type Painter = {
  mode: "single" | "repeat";
  marks: readonly Mark[];
  paragraph: Attrs | null;
  from: number | null;
  to: number | null;
};

export const formatPainterKey = new PluginKey<Painter | null>("formatPainter");

export function textRangeSelected(state: EditorState) {
  const { selection } = state;
  return (
    !selection.empty && (selection instanceof TextSelection || selection instanceof AllSelection)
  );
}

export function hasPaintableText(state: EditorState) {
  if (!textRangeSelected(state)) return false;
  const { from, to } = state.selection;
  let found = false;
  state.doc.nodesBetween(from, to, (node) => {
    if (node.isText) found = true;
    return !found;
  });
  return found;
}

function styleFromText(state: EditorState) {
  let source: { marks: readonly Mark[]; paragraph: Attrs | null } | undefined;
  const { selection } = state;
  state.doc.nodesBetween(selection.from, selection.to, (node, position, parent) => {
    if (source) return false;
    if (!node.isText || !parent) return;
    const marks = node.marks.filter((mark) => characterMarks.includes(mark.type.name));
    const textStyle = state.schema.marks.textStyle;
    if (textStyle) {
      const attrs = marks.find((mark) => mark.type === textStyle)?.attrs;
      const inherited = {
        ...attrs,
        fontFamily: attrs?.fontFamily ?? parent.attrs.defaultFontFamily ?? null,
        fontSizePt: attrs?.fontSizePt ?? parent.attrs.defaultFontSizePt ?? null,
      };
      const existing = marks.findIndex((mark) => mark.type === textStyle);
      if (existing >= 0) marks[existing] = textStyle.create(inherited);
      else if (inherited.fontFamily !== null || inherited.fontSizePt !== null)
        marks.push(textStyle.create(inherited));
    }
    const block = state.doc.resolve(position);
    const fullParagraph =
      selection.from <= block.start() &&
      selection.to >= block.end() &&
      !isInsideStructuredContainer(block);
    source = {
      marks,
      paragraph: fullParagraph
        ? Object.fromEntries(
            paragraphStyles.map((attribute) => [attribute, parent.attrs[attribute]]),
          )
        : null,
    };
  });
  return source;
}

export function toggleFormatPainter(editor: Editor, mode: Painter["mode"]): boolean {
  if (editor.isDestroyed) return false;
  const { state, view } = editor;
  if (!view.editable || view.composing || formatPainterKey.getState(state) === undefined)
    return false;
  const active = formatPainterKey.getState(state);
  if (active) {
    if (mode === "single" && applyFormatPainter(view)) return true;
    view.dispatch(
      state.tr.setMeta(formatPainterKey, mode === "repeat" ? { ...active, mode } : null),
    );
    return true;
  }
  if (!textRangeSelected(state)) return false;
  const source = styleFromText(state);
  if (!source) return false;
  view.focus();
  const { from, to } = view.state.selection;
  view.dispatch(view.state.tr.setMeta(formatPainterKey, { ...source, mode, from, to }));
  return true;
}

function paintedText(
  node: ProseMirrorNode,
  oldBlock: Attrs,
  newBlock: Attrs,
  marks: readonly Mark[],
) {
  if (!node.isText) return node;
  const current = node.marks.find((mark) => mark.type.name === "textStyle");
  const wanted = marks.find((mark) => mark.type.name === "textStyle");
  let next: readonly Mark[] = node.marks.filter((mark) => !characterMarks.includes(mark.type.name));
  for (const mark of marks) {
    if (mark !== wanted) next = mark.addToSet(next);
  }
  if (wanted) {
    const attrs = { ...wanted.attrs };
    for (const [name, baseline] of [
      ["fontFamily", "defaultFontFamily"],
      ["fontSizePt", "defaultFontSizePt"],
    ] as const) {
      if (attrs[name] === newBlock[baseline])
        attrs[name] =
          (current?.attrs[name] ?? oldBlock[baseline]) === attrs[name]
            ? (current?.attrs[name] ?? null)
            : null;
    }
    if (Object.values(attrs).some((value) => value != null))
      next = wanted.type.create(attrs).addToSet(next);
  }
  return Mark.sameSet(node.marks, next) ? node : node.mark(next);
}

export function applyFormatPainter(view: EditorView): boolean {
  const { state } = view;
  const painter = formatPainterKey.getState(state);
  if (!painter || !view.editable || view.composing || !textRangeSelected(state)) return false;
  const { from, to } = state.selection;
  if (painter.from === from && painter.to === to) return false;
  const tr = state.tr;
  let hasText = false;
  state.doc.nodesBetween(from, to, (node, position) => {
    if (!node.isTextblock) return;
    const start = Math.max(from, position + 1);
    const end = Math.min(to, position + node.nodeSize - 1);
    if (start >= end) return false;
    const before = node.content.cut(start - position - 1, end - position - 1);
    let blockHasText = false;
    before.forEach((child) => {
      if (child.isText) blockHasText = true;
    });
    if (!blockHasText) return false;
    hasText = true;
    const attrs =
      painter.paragraph &&
      (node.type.name === "paragraph" || node.type.name === "heading") &&
      start === position + 1 &&
      end === position + node.nodeSize - 1 &&
      !isInsideStructuredContainer(state.doc.resolve(position + 1))
        ? { ...node.attrs, ...painter.paragraph }
        : node.attrs;
    const children: ProseMirrorNode[] = [];
    before.forEach((child) => {
      children.push(paintedText(child, node.attrs, attrs, painter.marks));
    });
    const after = Fragment.fromArray(children);
    const marksChanged = !before.eq(after);
    const layoutChanged = paragraphStyles.some(
      (attribute) => node.attrs[attribute] !== attrs[attribute],
    );
    if (marksChanged) tr.step(new ReplaceTextMarksStep(start, before, after));
    if (layoutChanged) tr.setNodeMarkup(position, undefined, attrs);
    if (marksChanged || layoutChanged) preserveInlineFormulaSizes(tr, node, position + 1);
    return false;
  });
  if (!hasText) return false;
  if (tr.docChanged) closeHistory(tr);
  view.dispatch(
    tr.setMeta(formatPainterKey, painter.mode === "repeat" ? { ...painter, from, to } : null),
  );
  if (tr.docChanged) view.dispatch(closeHistory(view.state.tr));
  return true;
}

export const FormatPainter = Extension.create({
  name: "formatPainter",
  addProseMirrorPlugins() {
    let pointer: { id: number; selection: EditorState["selection"] } | undefined;
    let release: number | undefined;
    let unlisten: (() => void) | undefined;
    const clearSelectionGesture = () => {
      pointer = undefined;
      unlisten?.();
      unlisten = undefined;
      window.clearTimeout(release);
    };
    return [
      new Plugin<Painter | null>({
        key: formatPainterKey,
        state: {
          init: () => null,
          apply(tr, value) {
            const next = tr.getMeta(formatPainterKey) as Painter | null | undefined;
            if (next !== undefined) return next;
            const origin = tr.getMeta("appendedTransaction") as Transaction | undefined;
            if (origin?.getMeta(formatPainterKey)) return value;
            if (
              value?.mode === "repeat" &&
              (isHistoryTransaction(tr) || (origin && isHistoryTransaction(origin)))
            ) {
              return { ...value, from: null, to: null };
            }
            return tr.docChanged ? null : value;
          },
        },
        props: {
          attributes: (state): Record<string, string> =>
            formatPainterKey.getState(state) ? { "data-format-painter": "true" } : {},
          handleKeyDown(view, event) {
            if (!formatPainterKey.getState(view.state)) return false;
            if (event.key === "Enter" && !event.isComposing) return applyFormatPainter(view);
            if (event.key !== "Escape") return false;
            clearSelectionGesture();
            view.dispatch(view.state.tr.setMeta(formatPainterKey, null));
            return true;
          },
          handleDOMEvents: {
            pointerdown(view, event) {
              clearSelectionGesture();
              if (event.button !== 0 || !formatPainterKey.getState(view.state)) return false;
              pointer = { id: event.pointerId, selection: view.state.selection };
              const finish = (up: PointerEvent) => {
                const gesture = pointer;
                if (gesture?.id !== up.pointerId) return;
                clearSelectionGesture();
                // Let the editor synchronize the browser's final selection first.
                release = window.setTimeout(() => {
                  if (!gesture.selection.eq(view.state.selection)) applyFormatPainter(view);
                }, 0);
              };
              window.addEventListener("pointerup", finish, true);
              window.addEventListener("blur", clearSelectionGesture);
              unlisten = () => {
                window.removeEventListener("pointerup", finish, true);
                window.removeEventListener("blur", clearSelectionGesture);
              };
              return false;
            },
            pointercancel() {
              clearSelectionGesture();
              return false;
            },
            blur(view, event) {
              if (
                event.relatedTarget instanceof Element &&
                event.relatedTarget.closest("[data-format-painter-control]")
              )
                return false;
              clearSelectionGesture();
              if (formatPainterKey.getState(view.state))
                view.dispatch(view.state.tr.setMeta(formatPainterKey, null));
              return false;
            },
          },
        },
        view: () => ({ destroy: clearSelectionGesture }),
      }),
    ];
  },
});
