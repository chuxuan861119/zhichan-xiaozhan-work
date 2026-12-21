import { type Editor, Mark, type TextSerializer } from "@tiptap/core";
import { closeHistory, isHistoryTransaction } from "@tiptap/pm/history";
import { Fragment, type Mark as PMMark, type Node as PMNode, Slice } from "@tiptap/pm/model";
import { Plugin, PluginKey, TextSelection, type Transaction } from "@tiptap/pm/state";
import { AddMarkStep, RemoveMarkStep } from "@tiptap/pm/transform";
import { randomUuid } from "../../../../shared/id";
import { type TextEdit, textEdits } from "../../shared/text-diff";

const revisionAction = new PluginKey("aiRevisionAction");

function revisionMark(node: PMNode | null) {
  return node?.marks.find((mark) => mark.type.name === "aiRevision");
}

export function isAIRevisionDeletion(node: PMNode) {
  return revisionMark(node)?.attrs.kind === "delete";
}

function projectedFragment(fragment: Fragment): Fragment {
  const nodes: PMNode[] = [];
  let changed = false;
  fragment.forEach((node) => {
    const mark = revisionMark(node);
    if (node.isText && mark) {
      changed = true;
      if (mark.attrs.kind === "insert") nodes.push(node.mark(mark.removeFromSet(node.marks)));
    } else {
      const content = node.isLeaf ? node.content : projectedFragment(node.content);
      if (content !== node.content) changed = true;
      nodes.push(content === node.content ? node : node.copy(content));
    }
  });
  return changed ? Fragment.fromArray(nodes) : fragment;
}

// Tiptap and our list-aware clipboard serializer both serialize the *original*
// selection ranges, even when ProseMirror has already projected its HTML slice.
const projectedText: TextSerializer = ({ node, pos, range }) => {
  if (isAIRevisionDeletion(node)) return "";
  const text = node.text ?? "";
  // Input rules also call toText without a selection range and slice at the cursor.
  return range ? text.slice(Math.max(0, range.from - pos), range.to - pos) : text;
};

function visitRevisions(
  doc: PMNode,
  from: number,
  to: number,
  visit: (mark: PMMark, pos: number, end: number) => void,
) {
  if (from === to) return;
  doc.nodesBetween(from, to, (node, pos) => {
    const mark = revisionMark(node);
    if (mark && node.isText) visit(mark, pos, pos + node.nodeSize);
  });
}

export function containsAIRevision(doc: PMNode, from: number, to: number) {
  const mark = doc.type.schema.marks.aiRevision;
  return Boolean(mark && from < to && doc.rangeHasMark(from, to, mark));
}

function insideRevision(doc: PMNode, pos: number) {
  const point = doc.resolve(pos);
  const before = revisionMark(point.nodeBefore),
    after = revisionMark(point.nodeAfter);
  return before && before.attrs.id === after?.attrs.id;
}

export const AIRevision = Mark.create({
  name: "aiRevision",
  inclusive: false,
  extendNodeSchema(extension) {
    return extension.name === "text" ? { toText: projectedText } : {};
  },
  addAttributes() {
    return {
      id: {
        default: null,
        parseHTML: (element) => element.getAttribute("data-ai-revision-id"),
        renderHTML: (attrs) => ({ "data-ai-revision-id": attrs.id }),
      },
      kind: {
        default: null,
        parseHTML: (element) => element.getAttribute("data-ai-revision-kind"),
        renderHTML: (attrs) => ({ "data-ai-revision-kind": attrs.kind }),
      },
    };
  },
  parseHTML() {
    return ["insert", "delete"].map((kind) => ({
      tag: `span[data-ai-revision-id][data-ai-revision-kind="${kind}"]`,
    }));
  },
  renderHTML({ HTMLAttributes }) {
    return ["span", HTMLAttributes, 0];
  },
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: revisionAction,
        props: {
          transformCopied(slice) {
            const projected = projectedFragment(slice.content);
            return projected === slice.content
              ? slice
              : new Slice(projected, slice.openStart, slice.openEnd);
          },
        },
        filterTransaction(tr) {
          if (
            !tr.docChanged ||
            tr.getMeta(revisionAction) ||
            isHistoryTransaction(tr) ||
            (tr.getMeta("preventUpdate") && tr.getMeta("addToHistory") === false)
          )
            return true;
          return tr.steps.every((step, index) => {
            const before = tr.docs[index]!,
              after = tr.docs[index + 1] ?? tr.doc;
            if (step instanceof AddMarkStep || step instanceof RemoveMarkStep) {
              return (
                step.mark.type.name !== "aiRevision" &&
                !containsAIRevision(before, step.from, step.to)
              );
            }
            let protectedChange = false;
            step.getMap().forEach((from, to, newFrom, newTo) => {
              if (
                containsAIRevision(before, from, to) ||
                (from === to && insideRevision(before, from)) ||
                containsAIRevision(after, newFrom, newTo)
              )
                protectedChange = true;
            });
            return !protectedChange;
          });
        },
      }),
    ];
  },
});

export function listAIRevisionIds(editor: Editor, selectionOnly = false): string[] {
  const { doc, selection } = editor.state;
  const ids = new Set<string>();
  const collect = (mark: PMMark) => {
    ids.add(mark.attrs.id as string);
  };
  if (selectionOnly) {
    for (const { $from, $to } of selection.ranges) visitRevisions(doc, $from.pos, $to.pos, collect);
  } else visitRevisions(doc, 0, doc.content.size, collect);
  return [...ids];
}

function dispatchAction(editor: Editor, tr: Transaction) {
  const before = editor.state.doc;
  editor.view.dispatch(closeHistory(tr).setMeta(revisionAction, true));
  if (editor.state.doc === before) return false;
  editor.view.dispatch(closeHistory(editor.state.tr));
  return true;
}

export function stageAIRevisionEdits(editor: Editor, edits: readonly TextEdit[]) {
  if (!edits.length) return;
  const tr = editor.state.tr;
  appendRevisionEdits(tr, edits);
  dispatchAction(editor, tr);
}

function appendRevisionEdits(tr: Transaction, edits: readonly TextEdit[], turnId?: string) {
  const doc = tr.doc,
    schema = doc.type.schema;
  const type = schema.marks.aiRevision!;
  // Edits arrive in source order. Apply adjacent suffix/prefix insertions
  // right-to-left even when both point at precisely the same document offset.
  for (const edit of [...edits].reverse().sort((a, b) => b.from - a.from)) {
    const id = turnId ? turnId + ":" + randomUuid() : randomUuid();
    const start = doc.resolve(edit.from);
    // Start with the original character's styling, not that of the unselected prefix.
    const marks = (edit.from < edit.to ? start.nodeAfter?.marks : undefined) ?? start.marks();
    if (edit.from < edit.to) tr.addMark(edit.from, edit.to, type.create({ id, kind: "delete" }));
    if (edit.text)
      tr.insert(
        edit.to,
        schema.text(edit.text, type.create({ id, kind: "insert" }).addToSet(marks)),
      );
  }
}

/** Compose changes against the proposed text, preserving ordinary formatting and review IDs
 * outside the changed spans. Rejecting the final suggestion recovers the original text. */
export function stageProposedTextRuns(
  editor: Editor,
  runs: readonly {
    from: number;
    to: number;
    replacement: string;
    focus?: { from: number; to: number };
    exact?: readonly TextEdit[];
  }[],
  options?: { turnId?: string | undefined },
) {
  const tr = editor.state.tr;
  const { selection } = editor.state;
  const overlaps = new Set<number>();
  type Endpoint = { from: number; to: number; offset: number };
  let selectionStart: Endpoint | undefined, selectionEnd: Endpoint | undefined;
  for (const run of [...runs].sort((a, b) => b.from - a.from)) {
    const pieces: {
      from: number;
      to: number;
      id?: string;
      kind?: string;
      text: string;
      offset: number;
    }[] = [];
    let proposed = "";
    const protectedRanges: { from: number; to: number }[] = [];
    tr.doc.nodesBetween(run.from, run.to, (node, pos) => {
      if (!node.isText) return;
      const from = Math.max(pos, run.from),
        to = Math.min(pos + node.nodeSize, run.to);
      const text = node.text!.slice(from - pos, to - pos),
        mark = revisionMark(node);
      pieces.push({
        from,
        to,
        text,
        offset: proposed.length,
        ...(mark ? { id: mark.attrs.id, kind: mark.attrs.kind } : {}),
      });
      if (mark?.attrs.kind !== "delete") {
        if (
          node.marks.some(
            (m) => m.type.name === "referenceMarkToken" || m.type.name === "claimReferenceReview",
          )
        ) {
          const previous = protectedRanges.at(-1);
          if (previous?.to === proposed.length) previous.to += text.length;
          else protectedRanges.push({ from: proposed.length, to: proposed.length + text.length });
        }
        proposed += text;
      }
    });
    const { from: start, to: end } = run.focus ?? { from: 0, to: proposed.length };
    const inner = run.replacement.slice(start, run.replacement.length - (proposed.length - end));
    // Anchor the diff inside the exact selection: identical neighbouring characters
    // may carry different formatting or an independent review mark.
    const diff =
      run.exact ??
      textEdits(proposed.slice(start, end), inner)?.map((e) => ({
        ...e,
        from: e.from + start,
        to: e.to + start,
      }));
    if (!diff) return false;
    if (!diff.length) continue;
    // Never split or reassign an editor-owned number or unresolved claim reference.
    if (
      diff.some((change) =>
        protectedRanges.some((span) => change.from < span.to && change.to > span.from),
      )
    )
      return false;
    if (run.exact && pieces.every((p) => !p.id)) {
      appendRevisionEdits(
        tr,
        diff.map((e) => ({ ...e, from: run.from + e.from, to: run.from + e.to })),
        options?.turnId,
      );
      continue;
    }
    // Map a proposed-text boundary to its left/right position around hidden deletions.
    const position = (offset: number, right: boolean) => {
      let answer = run.from;
      for (const p of pieces) {
        if (p.offset > offset) break;
        if (p.offset === offset && !right) break;
        answer = p.kind === "delete" ? p.to : p.from + Math.min(p.text.length, offset - p.offset);
      }
      return answer;
    };
    const groups = new Map<string, { from: number; to: number }>();
    for (const p of pieces)
      if (p.id) {
        const group = groups.get(p.id);
        if (group) group.to = p.to;
        else groups.set(p.id, { from: p.from, to: p.to });
      }
    const windows: { from: number; to: number; edits: TextEdit[] }[] = [];
    for (const change of diff) {
      // A nonempty replacement owns only the visible characters it touches.
      // Include hidden deletions at a zero-width insertion to allow restoring them.
      const insertion = change.from === change.to;
      let from = position(change.from, !insertion),
        to = position(change.to, insertion);
      for (const g of groups.values()) {
        // Inserting just before a replacement must not consume its deletion
        // half. A standalone deletion at the insertion point can be restored.
        if (insertion && from <= g.from && g.from < to && g.to > to) to = g.from;
        if (from < g.to && to > g.from) {
          overlaps.add(tr.doc.resolve(run.from).start());
          from = Math.min(from, g.from);
          to = Math.max(to, g.to);
        }
      }
      const last = windows.at(-1);
      if (last && last.to >= from) {
        last.to = Math.max(last.to, to);
        last.edits.push(change);
      } else windows.push({ from, to, edits: [change] });
    }
    for (const w of windows.reverse()) {
      let baseline = "",
        visible = "",
        offset = 0;
      for (const p of pieces) {
        if (p.kind !== "delete") offset += Math.max(0, Math.min(w.from, p.to) - p.from);
        const a = Math.max(w.from, p.from),
          b = Math.min(w.to, p.to);
        if (a >= b) continue;
        const value = p.text.slice(a - p.from, b - p.from);
        if (p.kind !== "insert") baseline += value;
        if (p.kind !== "delete") visible += value;
      }
      for (const e of [...w.edits].reverse())
        visible = visible.slice(0, e.from - offset) + e.text + visible.slice(e.to - offset);
      const next = textEdits(baseline, visible);
      if (!next) return false;
      for (const p of [...pieces].reverse()) {
        if (!p.id || p.from >= w.to || p.to <= w.from) continue;
        if (p.kind === "insert") tr.delete(p.from, p.to);
        else tr.removeMark(p.from, p.to, tr.doc.type.schema.marks.aiRevision!);
      }
      appendRevisionEdits(
        tr,
        next.map((e) => ({ ...e, from: w.from + e.from, to: w.from + e.to })),
        options?.turnId,
      );
    }
    // Rebuilding an old insertion deletes its physical node. Mapping that deletion
    // normally collapses a selection inside it, widening the next turn's grant.
    if (run.focus && !selection.empty && selection instanceof TextSelection && start < end) {
      const offsetAt = (pos: number) =>
        pieces.reduce(
          (n, p) => (p.kind === "delete" ? n : n + Math.max(0, Math.min(pos, p.to) - p.from)),
          0,
        );
      if (
        selection.from >= run.from &&
        selection.from <= run.to &&
        offsetAt(selection.from) === start
      )
        selectionStart = { from: run.from, to: run.to, offset: start };
      if (selection.to >= run.from && selection.to <= run.to && offsetAt(selection.to) === end)
        selectionEnd = { from: run.from, to: run.to, offset: start + inner.length };
    }
  }
  if (!tr.docChanged) return false;
  if (selectionStart !== undefined || selectionEnd !== undefined) {
    const locate = ({ from, to, offset }: Endpoint) => {
      const start = tr.mapping.map(from, -1);
      let pos = start;
      tr.doc.nodesBetween(start, tr.mapping.map(to, 1), (node, at) => {
        if (!node.isText || !offset || isAIRevisionDeletion(node)) return;
        const left = Math.max(at, start);
        const length = Math.min(offset, at + node.nodeSize - left);
        pos = left + length;
        offset -= length;
      });
      return pos;
    };
    const a = selectionStart ? locate(selectionStart) : tr.selection.from;
    const b = selectionEnd ? locate(selectionEnd) : tr.selection.to;
    tr.setSelection(
      TextSelection.create(
        tr.doc,
        selection.anchor <= selection.head ? a : b,
        selection.anchor <= selection.head ? b : a,
      ),
    );
  }
  if (overlaps.size && options?.turnId) rememberTurn(editor, tr, options.turnId, overlaps);
  return dispatchAction(editor, tr);
}

// Undo a composed turn without treating the previous draft as accepted. Only
// retain touched paragraphs in this editor, never in files or assistant history.
type PreviousDraft = { before: PMNode; after: PMNode };
const drafts = new WeakMap<Editor, Map<string, PreviousDraft[]>>();

function rememberTurn(editor: Editor, tr: Transaction, turnId: string, starts: Set<number>) {
  const history = drafts.get(editor) ?? new Map<string, PreviousDraft[]>();
  const blocks = [...starts].map((start) => ({
    before: tr.before.resolve(start).parent,
    after: tr.doc.resolve(tr.mapping.map(start, -1)).parent,
  }));
  history.set(turnId, blocks);
  if (history.size > 32) history.delete(history.keys().next().value!);
  drafts.set(editor, history);
}

export function prepareTurnWithdrawal(editor: Editor, ids: readonly string[]) {
  const turn = ids[0]?.split(":")[0];
  const blocks = turn && drafts.get(editor)?.get(turn);
  if (!blocks || editor.isDestroyed || !editor.isEditable) return null;
  const { doc } = editor.state;
  const targets = new Map(blocks.map((b) => [b.after.attrs.nodeId, b]));
  const restore: { from: number; block: PreviousDraft }[] = [];
  const remaining = new Set(ids);
  if (targets.size !== blocks.length || ids.some((id) => !id.startsWith(turn + ":"))) return null;
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return;
    const block = targets.get(node.attrs.nodeId);
    if (block && block.after.eq(node)) {
      restore.push({ from: pos + 1, block });
      visitRevisions(node, 0, node.content.size, (mark) => remaining.delete(mark.attrs.id));
    }
    return false;
  });
  if (restore.length !== targets.size || remaining.size === ids.length) return null;
  return () => {
    if (editor.isDestroyed || !editor.isEditable || editor.state.doc !== doc) return false;
    const tr = editor.state.tr;
    for (const { from, block } of restore.slice().reverse())
      tr.replaceWith(from, from + block.after.content.size, block.before.content);
    appendResolution(tr, remaining, false);
    return dispatchAction(editor, tr);
  };
}

export function resolveAIRevisions(
  editor: Editor,
  ids: readonly string[],
  accept: boolean,
): boolean {
  if (!ids.length || editor.isDestroyed || !editor.isEditable) return false;
  const tr = editor.state.tr;
  appendResolution(tr, new Set(ids), accept);
  return tr.docChanged && dispatchAction(editor, tr);
}

function appendResolution(tr: Transaction, chosen: Set<string>, accept: boolean) {
  if (!chosen.size) return;
  const doc = tr.doc;
  const spans: { from: number; to: number; mark: PMMark }[] = [];
  visitRevisions(doc, 0, doc.content.size, (mark, from, to) => {
    if (chosen.has(mark.attrs.id)) spans.push({ from, to, mark });
  });
  for (const { from, to, mark } of spans.reverse()) {
    if (mark.attrs.kind === (accept ? "delete" : "insert")) tr.delete(from, to);
    else tr.removeMark(from, to, mark);
  }
}
