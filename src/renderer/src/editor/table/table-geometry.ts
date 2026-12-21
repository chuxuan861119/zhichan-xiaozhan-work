import type { Transaction } from "@tiptap/pm/state";
import type { TableMap } from "@tiptap/pm/tables";
import { ReplaceStep } from "@tiptap/pm/transform";
import type { EditorView } from "@tiptap/pm/view";

type Rect = { left: number; right: number; top: number; bottom: number };
const rectangles = new WeakMap<TableMap, ReadonlyMap<number, Rect>>();

/** Compute all cell rectangles in one pass, instead of searching the grid per cell. */
export function tableCellRects(map: TableMap): ReadonlyMap<number, Rect> {
  const cached = rectangles.get(map);
  if (cached) return cached;
  const result = new Map<number, Rect>();
  for (const [index, offset] of map.map.entries()) {
    const row = Math.floor(index / map.width);
    const col = index % map.width;
    const rect = result.get(offset);
    if (rect) {
      rect.right = Math.max(rect.right, col + 1);
      rect.bottom = Math.max(rect.bottom, row + 1);
    } else result.set(offset, { left: col, right: col + 1, top: row, bottom: row + 1 });
  }
  rectangles.set(map, result);
  return result;
}

export function isTextOnlyTableTransaction(tr: Transaction, preserveWidth = false): boolean {
  if (!tr.docChanged) return true;
  return tr.steps.every((step, index) => {
    const doc = tr.docs[index];
    if (!doc || !(step instanceof ReplaceStep) || step.slice.openStart || step.slice.openEnd)
      return false;
    const from = doc.resolve(step.from);
    if (!from.parent.isTextblock || !from.sameParent(doc.resolve(step.to))) return false;
    // A textblock outside any table cannot affect table widths or widget geometry.
    let inside = false;
    for (let depth = from.depth - 1; depth > 0; depth--) {
      if (from.node(depth).type.spec.tableRole === "table") inside = true;
      if (preserveWidth && from.node(depth).attrs.omittedGrid === true) return false;
    }
    if (!inside) return true;
    let simple = true;
    step.slice.content.forEach((node) => {
      if (
        !node.isText ||
        (preserveWidth && node.marks.some((mark) => mark.attrs.fontSizePt != null))
      )
        simple = false;
    });
    if (preserveWidth && step.from !== step.to)
      from.parent.nodesBetween(from.parentOffset, doc.resolve(step.to).parentOffset, (node) => {
        if (!node.isText) simple = false;
      });
    return simple;
  });
}

/** A mapped widget can move after typing. Resolve against its current owning cell. */
export function tableHandlePosition(view: EditorView, handle: HTMLElement) {
  const cell = handle.closest("td,th");
  if (!cell) return null;
  const resolved = view.state.doc.resolve(view.posAtDOM(cell, 0));
  for (let depth = resolved.depth; depth >= 2; depth--) {
    const role = resolved.node(depth).type.spec.tableRole;
    if (
      (role === "cell" || role === "header_cell") &&
      resolved.node(depth - 2).type.spec.tableRole === "table"
    )
      return { cellPosition: resolved.before(depth), tableFrom: resolved.before(depth - 2) };
  }
  return null;
}
