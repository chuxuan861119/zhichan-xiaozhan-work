import { Extension } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import { Fragment, type Node as ProseMirrorNode, type ResolvedPos, Slice } from "@tiptap/pm/model";
import { type EditorState, Plugin, TextSelection } from "@tiptap/pm/state";
import { ReplaceStep } from "@tiptap/pm/transform";
import type { EditorView } from "@tiptap/pm/view";
import { formatPainterKey } from "./format-painter";
import { preserveInlineFormulaSizes } from "./inline-formula-size";
import { ReplaceTextMarksStep } from "./replace-text-marks-step";

const layoutAttributes = [
  "textAlign",
  "lineHeight",
  "paragraphIndentMm",
  "spaceBeforePt",
  "spaceAfterPt",
];

function splitsReferenceMark(position: ResolvedPos) {
  const mark = position.nodeBefore?.marks.find((item) => item.type.name === "referenceMarkToken");
  return Boolean(mark && position.nodeAfter && mark.isInSet(position.nodeAfter.marks));
}

function movableSelection(state: EditorState): TextSelection | null {
  const selection = state.selection;
  if (
    !(selection instanceof TextSelection) ||
    selection.empty ||
    splitsReferenceMark(selection.$from) ||
    splitsReferenceMark(selection.$to)
  )
    return null;
  let safe = true;
  let hasText = false;
  const crossesParagraphs = !selection.$from.sameParent(selection.$to);
  state.doc.nodesBetween(selection.from, selection.to, (node) => {
    if (node.isText) hasText = true;
    else if (
      crossesParagraphs &&
      node.isBlock &&
      (node.type.name !== "paragraph" || node.attrs.semanticRole || node.attrs.figureId)
    )
      safe = false;
    else if (node.isInline && node.type.name !== "hardBreak") safe = false;
    return safe;
  });
  return safe && hasText ? selection : null;
}

function sameParagraphLayout(a: ResolvedPos, b: ResolvedPos) {
  return layoutAttributes.every((key) => {
    const fallback = key === "textAlign" ? "left" : null;
    return (a.parent.attrs[key] ?? fallback) === (b.parent.attrs[key] ?? fallback);
  });
}

function validDestination(selection: TextSelection, position: number) {
  const { $from, $to, from, to } = selection;
  if (position >= from && position <= to) return false;
  const target = $from.doc.resolve(position);
  return (
    target.parent.isTextblock &&
    !splitsReferenceMark(target) &&
    target.depth === $from.depth &&
    ($from.sameParent($to)
      ? $from.node($from.depth - 1) === target.node(target.depth - 1)
      : target.depth === 1 &&
        target.parent.type.name === "paragraph" &&
        !target.parent.attrs.semanticRole &&
        !target.parent.attrs.figureId &&
        // One merged paragraph cannot preserve conflicting paragraph-level styles.
        ($to.parentOffset === $to.parent.content.size || sameParagraphLayout($from, $to)) &&
        (target.parentOffset === target.parent.content.size || sameParagraphLayout(target, $to)))
  );
}

export function moveSelectedText(view: EditorView, position: number): boolean {
  if (!view.editable || view.composing) return false;
  const { state } = view;
  const selection = movableSelection(state);
  if (!selection || !validDestination(selection, position)) return false;
  const { doc } = state;
  const { from, to } = selection;
  const target = doc.resolve(position);
  const slice = doc.slice(from, to);
  const tr = state.tr;
  if (tr.maybeStep(new ReplaceStep(from, to, Slice.empty)).failed) return false;
  const start = tr.mapping.map(position);
  if (tr.maybeStep(new ReplaceStep(start, start, slice)).failed) return false;

  // Text can inherit its font from a paragraph. Make that font explicit only
  // when the same run would inherit a different font in its new position.
  const textStyle = state.schema.marks.textStyle;
  const crossesParagraphs = !selection.$from.sameParent(selection.$to);
  const changesParagraphs = crossesParagraphs || !selection.$from.sameParent(target);
  if (textStyle && changesParagraphs) {
    const preserveFonts = (rangeFrom: number, rangeTo: number, mappedFrom: number) =>
      doc.nodesBetween(rangeFrom, rangeTo, (block, position) => {
        if (!block.isTextblock) return;
        const blockStart = position + 1;
        const left = Math.max(blockStart, rangeFrom);
        const right = Math.min(blockStart + block.content.size, rangeTo);
        if (left >= right) return false;
        const start = mappedFrom + left - rangeFrom;
        const end = start + right - left;
        const baseline = tr.doc.resolve(start).parent.attrs;
        const { defaultFontFamily, defaultFontSizePt } = block.attrs;
        if (
          baseline.defaultFontFamily === defaultFontFamily &&
          baseline.defaultFontSizePt === defaultFontSizePt
        )
          return false;
        const original = block.content.cut(left - blockStart, right - blockStart);
        const children: ProseMirrorNode[] = [];
        original.forEach((node) => {
          if (!node.isText) {
            children.push(node);
            return;
          }
          const attrs = node.marks.find((mark) => mark.type === textStyle)?.attrs;
          const fontFamily =
            attrs?.fontFamily ??
            (baseline.defaultFontFamily !== defaultFontFamily ? defaultFontFamily : null);
          const fontSizePt =
            attrs?.fontSizePt ??
            (baseline.defaultFontSizePt !== defaultFontSizePt ? defaultFontSizePt : null);
          children.push(
            fontFamily === (attrs?.fontFamily ?? null) && fontSizePt === (attrs?.fontSizePt ?? null)
              ? node
              : node.mark(
                  textStyle.create({ ...attrs, fontFamily, fontSizePt }).addToSet(node.marks),
                ),
          );
        });
        const before = tr.doc.slice(start, end).content;
        const after = Fragment.fromArray(children);
        if (!before.eq(after)) tr.step(new ReplaceTextMarksStep(start, before, after));
        return false;
      });
    preserveFonts(from, to, start);
    if (crossesParagraphs) {
      const sourceEnd = selection.$to.end();
      const targetEnd = target.end();
      const preserveRemaining = (left: number, right: number) => {
        if (left < right) preserveFonts(left, right, tr.mapping.map(left, 1));
      };
      // Keep each surviving interval on its original side of the insertion.
      if (position > to && position < sourceEnd) {
        preserveRemaining(to, position);
      } else {
        preserveRemaining(to, sourceEnd);
      }
      preserveRemaining(position, position < from ? Math.min(targetEnd, from) : targetEnd);
    }
  }

  if (changesParagraphs) {
    const affectedBlocks = new Map(
      [selection.$from, selection.$to, target].map((point) => [point.start(), point.parent]),
    );
    for (const [contentStart, block] of affectedBlocks)
      preserveInlineFormulaSizes(tr, block, contentStart);
  }

  const end = start + slice.size;
  tr.setSelection(TextSelection.create(tr.doc, start, end));
  view.dispatch(closeHistory(tr).scrollIntoView().setMeta("uiEvent", "drop"));
  view.dispatch(closeHistory(view.state.tr));
  return true;
}

function isOverSelection(view: EditorView, event: PointerEvent) {
  const selection = view.dom.ownerDocument.getSelection();
  if (!selection?.rangeCount || selection.isCollapsed || !view.dom.contains(selection.anchorNode))
    return false;
  return Array.from(selection.getRangeAt(0).getClientRects()).some(
    (rect) =>
      event.clientX >= rect.left &&
      event.clientX <= rect.right &&
      event.clientY >= rect.top &&
      event.clientY <= rect.bottom,
  );
}

export const SelectedTextDrag = Extension.create({
  name: "selectedTextDrag",
  addProseMirrorPlugins() {
    return [
      new Plugin({
        props: {
          handleDrop(view, event, slice, moved) {
            const { selection, doc } = view.state;
            if (
              !moved ||
              !(selection instanceof TextSelection) ||
              slice.content.textBetween(0, slice.content.size) !==
                doc.textBetween(selection.from, selection.to)
            )
              return false;
            if (splitsReferenceMark(selection.$from) || splitsReferenceMark(selection.$to))
              return true;
            if (!movableSelection(view.state)) return false;
            const position = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
            if (position != null) moveSelectedText(view, position);
            return true;
          },
        },
        view(view) {
          const { dom } = view;
          const doc = dom.ownerDocument;
          const win = doc.defaultView ?? window;
          const caret = doc.createElement("div");
          caret.className = "editor-text-drop-caret";
          caret.setAttribute("aria-hidden", "true");
          let cancel: (() => void) | undefined;

          const pointerDown = (event: PointerEvent) => {
            if (
              event.defaultPrevented ||
              event.pointerType !== "mouse" ||
              event.button !== 0 ||
              !view.editable ||
              view.composing ||
              event.altKey ||
              event.ctrlKey ||
              event.metaKey ||
              event.shiftKey ||
              formatPainterKey.getState(view.state)
            )
              return;
            if (
              event.target instanceof Element &&
              event.target.closest("button, input, select, textarea, [contenteditable='false']")
            )
              return;
            const source = movableSelection(view.state);
            if (!source || !isOverSelection(view, event)) return;
            const document = view.state.doc;
            const point = () => ({ left: event.clientX, top: event.clientY });
            const clicked = view.posAtCoords(point())?.pos;
            if (clicked == null || clicked < source.from || clicked > source.to) return;
            event.preventDefault();
            cancel?.();
            let dragging = false;
            let frame = 0;
            let lastMove: PointerEvent | undefined;
            let scrollport = dom.parentElement;
            while (
              scrollport &&
              (!/auto|scroll/.test(win.getComputedStyle(scrollport).overflowY) ||
                scrollport.scrollHeight <= scrollport.clientHeight)
            )
              scrollport = scrollport.parentElement;

            const destination = (move: PointerEvent) => {
              if (
                !view.editable ||
                view.composing ||
                view.state.doc !== document ||
                !view.state.selection.eq(source) ||
                !dom.contains(doc.elementFromPoint(move.clientX, move.clientY))
              )
                return;
              const position = view.posAtCoords({ left: move.clientX, top: move.clientY })?.pos;
              return position != null && validDestination(source, position) ? position : undefined;
            };
            const finish = () => {
              win.removeEventListener("pointermove", move);
              win.removeEventListener("pointerup", up, true);
              win.removeEventListener("pointercancel", finish);
              win.removeEventListener("keydown", cancelOnEscape, true);
              win.removeEventListener("blur", finish);
              win.cancelAnimationFrame(frame);
              caret.remove();
              delete dom.dataset.selectedTextDragging;
              cancel = undefined;
            };
            const cancelOnEscape = (key: KeyboardEvent) => {
              if (key.key !== "Escape") return;
              key.preventDefault();
              key.stopPropagation();
              finish();
            };
            const move = (next: PointerEvent) => {
              if (next.pointerId !== event.pointerId) return;
              if (next.buttons === 0) return finish();
              if (
                !dragging &&
                Math.hypot(next.clientX - event.clientX, next.clientY - event.clientY) < 5
              )
                return;
              dragging = true;
              lastMove = next;
              paintCaret(next);
              if (!frame && scrollSpeed(next)) frame = win.requestAnimationFrame(scroll);
            };
            const paintCaret = (next: PointerEvent) => {
              const position = destination(next);
              dom.dataset.selectedTextDragging = position == null ? "blocked" : "true";
              if (position == null) return caret.remove();
              const rect = view.coordsAtPos(position);
              Object.assign(caret.style, {
                left: `${rect.left}px`,
                top: `${rect.top}px`,
                height: `${rect.bottom - rect.top}px`,
              });
              if (!caret.isConnected) doc.body.append(caret);
            };
            const scrollSpeed = (pointer: PointerEvent) => {
              if (!scrollport) return 0;
              const { left, right, top, bottom } = scrollport.getBoundingClientRect();
              const { clientX: x, clientY: y } = pointer;
              if (x < left || x > right || y < top || y > bottom) return 0;
              const edge = Math.min(36, (bottom - top) / 3);
              if (y < top + edge) return -Math.ceil((top + edge - y) / 3);
              if (y > bottom - edge) return Math.ceil((y - bottom + edge) / 3);
              return 0;
            };
            const scroll = () => {
              frame = 0;
              if (!lastMove || !scrollport || !view.editable || view.state.doc !== document) return;
              const speed = scrollSpeed(lastMove);
              if (!speed) return;
              const before = scrollport.scrollTop;
              scrollport.scrollTop += speed;
              if (scrollport.scrollTop === before) return;
              paintCaret(lastMove);
              frame = win.requestAnimationFrame(scroll);
            };
            const up = (release: PointerEvent) => {
              if (release.pointerId !== event.pointerId) return;
              const position = dragging ? destination(release) : undefined;
              finish();
              if (position != null) moveSelectedText(view, position);
              else if (
                !dragging &&
                view.state.doc === document &&
                view.state.selection.eq(source)
              ) {
                view.focus();
                view.dispatch(view.state.tr.setSelection(TextSelection.create(document, clicked)));
              }
            };
            cancel = finish;
            win.addEventListener("pointermove", move);
            // Resolve the drop before the document's selection toolbar handles pointerup.
            win.addEventListener("pointerup", up, true);
            win.addEventListener("pointercancel", finish);
            win.addEventListener("keydown", cancelOnEscape, true);
            win.addEventListener("blur", finish);
          };
          dom.addEventListener("pointerdown", pointerDown);
          return {
            destroy() {
              cancel?.();
              dom.removeEventListener("pointerdown", pointerDown);
            },
          };
        },
      }),
    ];
  },
});
