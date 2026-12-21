import type { Editor } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import { Fragment, type Mark, type Node as PMNode, Slice } from "@tiptap/pm/model";
import { AllSelection, TextSelection } from "@tiptap/pm/state";
import type { AiCorrectionBookKind } from "../../../../shared/ai-correction/contract";
import { mixedSelection, mixedTextRuns } from "../../../../shared/ai-correction/mixed-content";
import type {
  TextPolishAnchor,
  TextPolishReplacementResult,
  TextPolishSelectionScope,
} from "../../../../shared/ai-correction/text-polish-contract";
import { AUTOMATIC_EDIT_RED } from "../../../../shared/patent/reference-marks";
import {
  containsAIRevision,
  isAIRevisionDeletion,
  stageAIRevisionEdits,
} from "../../editor/extensions/ai-revision";
import { inspectMixedSelection, mixedEditorDocument } from "./mixed-selection";
import { type PolishTextEdit, polishTextEdits } from "./text-polish-diff";

const MAX_TEXT_POLISH_CHARACTERS = 20_000;
const pendingRevisionMessage = "所选文字有待审修订，请先接受或撤回这些修订，再发起修改。";
type EditorRange = { from: number; to: number };

export type TextPolishSelectionState =
  | { status: "empty" }
  | { status: "invalid"; message: string }
  | {
      status: "ready";
      text: string;
      characterCount: number;
      scope: Omit<TextPolishSelectionScope, "selectedTextHash">;
    };

function inspectPlainTextPolishSelection(
  editor: Editor | null,
  bookKind: AiCorrectionBookKind,
  range?: EditorRange,
): TextPolishSelectionState {
  if (!editor || editor.isDestroyed) return { status: "empty" };
  const { selection } = editor.state;
  const { from, to } = range ?? selection;
  if (from === to) return { status: "empty" };
  if (!range && !(selection instanceof TextSelection) && !(selection instanceof AllSelection)) {
    return { status: "invalid", message: "请选择一次连续的普通文字选区。" };
  }
  const blocks: Array<{
    blockId: string;
    blockType: "paragraph" | "heading";
    startOffset: number;
    endOffset: number;
    text: string;
  }> = [];
  let invalid = false;
  editor.state.doc.nodesBetween(from, to, (node, position, parent) => {
    if (parent !== editor.state.doc) return true;
    if (!node.isTextblock || (node.type.name !== "paragraph" && node.type.name !== "heading")) {
      invalid = true;
      return false;
    }
    const blockId = node.attrs.nodeId;
    if (typeof blockId !== "string") {
      invalid = true;
      return false;
    }
    const contentStart = position + 1;
    const startOffset = Math.max(from, contentStart) - contentStart;
    const endOffset = Math.min(to, contentStart + node.content.size) - contentStart;
    if (endOffset > startOffset)
      node.nodesBetween(startOffset, endOffset, (child) => {
        if (!child.isText) invalid = true;
        return false;
      });
    const crossesEmptyBlock = node.content.size === 0 && from < contentStart && to > contentStart;
    if (endOffset > startOffset || crossesEmptyBlock) {
      blocks.push({
        blockId,
        blockType: node.type.name,
        startOffset,
        endOffset,
        text: node.textBetween(startOffset, endOffset, "", "\uFFFC"),
      });
    }
    return false;
  });
  if (invalid || blocks.length === 0) {
    return { status: "invalid", message: "选区不能包含公式、列表、表格、换行或其他对象。" };
  }
  const text = blocks.map((block) => block.text).join("\n");
  if (!text.trim()) return { status: "invalid", message: "选中文字不能只包含空白字符。" };
  if (text.length > MAX_TEXT_POLISH_CHARACTERS) {
    return {
      status: "invalid",
      message: `单次最多润色 ${MAX_TEXT_POLISH_CHARACTERS.toLocaleString("zh-CN")} 个字符。`,
    };
  }
  return {
    status: "ready",
    text,
    characterCount: text.length,
    scope: {
      kind: "selection",
      bookKind,
      blocks: blocks.map(({ blockId, blockType, startOffset, endOffset }) => ({
        blockId,
        blockType,
        startOffset,
        endOffset,
      })),
    },
  };
}

export function inspectTextPolishSelection(
  editor: Editor | null,
  bookKind: AiCorrectionBookKind,
  range?: EditorRange,
): TextPolishSelectionState {
  if (!editor || editor.isDestroyed) return { status: "empty" };
  const ranges = range
    ? [range]
    : editor.state.selection.ranges.map(({ $from, $to }) => ({ from: $from.pos, to: $to.pos }));
  if (
    ranges.some(
      ({ from, to }) =>
        !Number.isInteger(from) ||
        !Number.isInteger(to) ||
        from < 0 ||
        to < from ||
        to > editor.state.doc.content.size,
    )
  )
    return { status: "invalid", message: "选区位置已失效，请重新选择。" };
  if (ranges.some(({ from, to }) => containsAIRevision(editor.state.doc, from, to)))
    return { status: "invalid", message: pendingRevisionMessage };
  const plain = inspectPlainTextPolishSelection(editor, bookKind, range);
  if (plain.status !== "invalid") return plain;
  try {
    const mixed = inspectMixedSelection(editor, ranges);
    if (!mixed.spans.length) return plain;
    if (mixed.text.length > MAX_TEXT_POLISH_CHARACTERS)
      return {
        status: "invalid",
        message: "选区内容超过单次处理容量，请分段选择；公式与表格可以直接选取。",
      };
    return {
      status: "ready",
      text: mixed.text,
      characterCount: mixed.text.length,
      scope: { kind: "selection", formatVersion: 2, bookKind, blocks: mixed.spans },
    };
  } catch {
    return { status: "invalid", message: "选区内容暂时无法读取，请重新选择。" };
  }
}

// A live assistant grant is captured separately when sending. Never hand the
// legacy snapshot writer offsets derived from a projected selection.
export type AssistantSelection =
  | TextPolishSelectionState
  | { status: "ready"; characterCount: number };
export function inspectAssistantSelection(
  editor: Editor | null,
  bookKind: AiCorrectionBookKind,
): AssistantSelection {
  const state = inspectTextPolishSelection(editor, bookKind);
  if (
    state.status !== "invalid" ||
    !editor ||
    editor.isDestroyed ||
    typeof window.patentApi?.aiCorrection?.startConversation !== "function"
  )
    return state;
  const { doc, selection } = editor.state;
  if (!containsAIRevision(doc, selection.from, selection.to)) return state;
  let characterCount = 0;
  for (const { $from, $to } of selection.ranges) {
    doc.nodesBetween($from.pos, $to.pos, (node, pos) => {
      if (node.isText && !isAIRevisionDeletion(node))
        characterCount += Math.min($to.pos, pos + node.nodeSize) - Math.max($from.pos, pos);
    });
  }
  return characterCount ? { status: "ready", characterCount } : { status: "empty" };
}

export type ResolvedTextPolishAnchor =
  | { status: "ready"; from: number; to: number }
  | { status: "stale" };

export function resolveTextPolishAnchor(
  editor: Editor,
  anchor: TextPolishAnchor,
): ResolvedTextPolishAnchor {
  if (anchor.formatVersion === 2) {
    try {
      const { blocks, positions } = mixedEditorDocument(editor);
      const mixed = mixedSelection(blocks, anchor.blocks);
      if (mixed.text !== anchor.originalText) return { status: "stale" };
      const first = anchor.blocks[0]!,
        last = anchor.blocks.at(-1)!;
      const a = positions.get(first.blockId)!,
        b = positions.get(last.blockId)!;
      return {
        status: "ready",
        from: a.position + (first.blockType === "object" ? 0 : 1 + first.startOffset),
        to: b.position + (last.blockType === "object" ? b.node.nodeSize : 1 + last.endOffset),
      };
    } catch {
      return { status: "stale" };
    }
  }
  const topLevelBlocks: Array<{
    blockId: string;
    blockType: string;
    position: number;
    size: number;
  }> = [];
  editor.state.doc.forEach((node, position) => {
    topLevelBlocks.push({
      blockId: String(node.attrs.nodeId ?? ""),
      blockType: node.type.name,
      position,
      size: node.content.size,
    });
  });
  let previousIndex = -1;
  const resolved = anchor.blocks.map((span) => {
    const index = topLevelBlocks.findIndex((block) => block.blockId === span.blockId);
    const block = topLevelBlocks[index];
    if (
      !block ||
      block.blockType !== span.blockType ||
      (previousIndex >= 0 && index !== previousIndex + 1) ||
      span.endOffset > block.size
    ) {
      return null;
    }
    previousIndex = index;
    return {
      from: block.position + 1 + span.startOffset,
      to: block.position + 1 + span.endOffset,
    };
  });
  if (resolved.some((span) => span === null)) return { status: "stale" };
  const first = resolved[0];
  const last = resolved.at(-1);
  if (!first || !last) return { status: "stale" };
  const from = first.from;
  const to = last.to;
  if (from < 1 || to > editor.state.doc.content.size || to <= from) return { status: "stale" };
  const text = editor.state.doc.textBetween(from, to, "\n", "\uFFFC");
  return text === anchor.originalText ? { status: "ready", from, to } : { status: "stale" };
}

function polishMarks(marks: readonly Mark[]): Mark[] {
  return marks.flatMap((mark) => {
    if (
      mark.type.name !== "textStyle" ||
      String(mark.attrs.color).toUpperCase() !== AUTOMATIC_EDIT_RED.toUpperCase()
    ) {
      return [mark];
    }
    const attrs = { ...mark.attrs, color: null };
    return Object.values(attrs).some((value) => value !== null && value !== undefined)
      ? [mark.type.create(attrs)]
      : [];
  });
}

function appendRunEdits(
  edits: PolishTextEdit[],
  node: PMNode,
  position: number,
  start: number,
  end: number,
  revised: string,
) {
  const changes = polishTextEdits(node.textBetween(start, end, "", "\uFFFC"), revised);
  if (!changes) return false;
  const base = position + 1 + start;
  for (const change of changes)
    edits.push({ ...change, from: base + change.from, to: base + change.to });
  return true;
}

function prepareMixedEdits(
  editor: Editor,
  result: TextPolishReplacementResult,
): PolishTextEdit[] | null {
  const { blocks, positions } = mixedEditorDocument(editor);
  const mixed = mixedSelection(blocks, result.anchor.blocks);
  const lines = result.polishedText.split(/\r?\n/u);
  if (lines.length !== mixed.lines.length) return null;
  const edits: PolishTextEdit[] = [];
  for (const [index, line] of mixed.lines.entries()) {
    const runs = mixedTextRuns(line, lines[index]!);
    if (!runs) return null;
    const { node, position } = positions.get(line.span.blockId)!;
    for (const run of runs) {
      if (line.span.blockType === "object") {
        if (run.text) return null;
      } else if (!appendRunEdits(edits, node, position, run.start, run.end, run.text)) return null;
    }
  }
  return edits;
}

function anchorContainsRevision(editor: Editor, anchor: TextPolishAnchor, resolved: EditorRange) {
  const doc = editor.state.doc;
  if (!containsAIRevision(doc, resolved.from, resolved.to)) return false;
  if (anchor.formatVersion !== 2) return true;
  const { positions } = mixedEditorDocument(editor);
  return anchor.blocks.some((span) => {
    const { position } = positions.get(span.blockId)!;
    return (
      span.blockType !== "object" &&
      containsAIRevision(doc, position + 1 + span.startOffset, position + 1 + span.endOffset)
    );
  });
}

/** Write a reviewable suggestion without replacing the source or changing its formatting. */
export function stageInsertionAtAnchor(
  editor: Editor,
  anchor: { blockId: string; offset: number; originalBlockText: string },
  text: string,
): { ok: true; count: number } | { ok: false; message: string } {
  if (editor.isDestroyed || !editor.isEditable)
    return { ok: false, message: "当前编辑区不可修改。" };
  if (!text || /[\r\n]/u.test(text) || text.length > MAX_TEXT_POLISH_CHARACTERS)
    return { ok: false, message: "光标处仅支持插入单段文字，请缩短内容并保留段落结构。" };
  const matches: { node: PMNode; position: number }[] = [];
  editor.state.doc.descendants((node, position) => {
    if (node.attrs.nodeId === anchor.blockId) matches.push({ node, position });
  });
  const target = matches[0];
  if (
    matches.length !== 1 ||
    !target ||
    !["paragraph", "heading"].includes(target.node.type.name) ||
    target.node.textContent !== anchor.originalBlockText ||
    !Number.isInteger(anchor.offset) ||
    anchor.offset < 0 ||
    anchor.offset > target.node.content.size
  )
    return { ok: false, message: "插入位置或段落原文已变化，未写入修订，请重新定位光标。" };
  const { node, position } = target;
  let containsObject = false;
  node.forEach((child) => {
    if (!child.isText) containsObject = true;
  });
  if (containsObject) return { ok: false, message: "此段包含公式或其他对象，请另选普通文字段落。" };
  if (containsAIRevision(editor.state.doc, position + 1, position + 1 + node.content.size))
    return { ok: false, message: pendingRevisionMessage };
  const pos = position + 1 + anchor.offset;
  stageAIRevisionEdits(editor, [{ from: pos, to: pos, text }]);
  return { ok: true, count: 1 };
}

type GrantRun = { start: number; end: number; docFrom: number };

// Positions on the left are in the immutable text sent to the model; positions
// on the right exist only for still-identical, editable runs in that grant.
function currentGrantRuns(editor: Editor, anchor: TextPolishAnchor): GrantRun[] {
  const originalLines = anchor.originalText.split("\n");
  if (originalLines.length !== anchor.blocks.length) return [];
  const locations = new Map<string, { node: PMNode; position: number } | null>();
  const record = (node: PMNode, position: number) => {
    const id = node.attrs.nodeId;
    if (typeof id === "string") locations.set(id, locations.has(id) ? null : { node, position });
  };
  if (anchor.formatVersion === 2) editor.state.doc.descendants(record);
  else editor.state.doc.forEach(record);
  const mixedBlocks =
    anchor.formatVersion === 2
      ? new Map(mixedEditorDocument(editor).blocks.map((block) => [block.id, block]))
      : undefined;
  const runs: GrantRun[] = [];
  let start = 0;
  for (const [index, span] of anchor.blocks.entries()) {
    const original = originalLines[index]!,
      lineStart = start;
    start += original.length + 1;
    const loc = locations.get(span.blockId);
    if (
      !loc ||
      span.blockType === "object" ||
      loc.node.type.name !== span.blockType ||
      span.startOffset < 0 ||
      span.endOffset > loc.node.content.size ||
      span.startOffset > span.endOffset
    )
      continue;
    if (!mixedBlocks) {
      if (
        span.endOffset - span.startOffset !== original.length ||
        loc.node.textBetween(span.startOffset, span.endOffset, "", "\uFFFC") !== original
      )
        continue;
      let hasObject = false;
      loc.node.nodesBetween(span.startOffset, span.endOffset, (node) => {
        if (!node.isText) hasObject = true;
        return false;
      });
      if (!hasObject)
        runs.push({
          start: lineStart,
          end: lineStart + original.length,
          docFrom: loc.position + 1 + span.startOffset,
        });
      continue;
    }
    const block = mixedBlocks.get(span.blockId);
    if (!block) continue;
    const line = mixedSelection([block], [span], index).lines[0]!;
    if (line.text !== original) continue;
    let offset = lineStart + line.prefix.length;
    for (const part of line.parts) {
      const length = (part.token ?? part.text).length;
      if (!part.token) {
        const prev = runs.at(-1),
          docFrom = loc.position + 1 + part.start;
        if (prev && prev.end === offset && prev.docFrom + prev.end - prev.start === docFrom)
          prev.end += length;
        else runs.push({ start: offset, end: offset + length, docFrom });
      }
      offset += length;
    }
  }
  return runs;
}

export function stageQuotedAIRevisions(
  editor: Editor,
  anchor: TextPolishAnchor,
  edits: readonly { originalText: string; replacement: string; all?: boolean | undefined }[],
): { ok: true; count: number; skipped: number } | { ok: false; message: string } {
  if (editor.isDestroyed || !editor.isEditable)
    return { ok: false, message: "当前编辑区不可修改。" };
  const tooLarge = {
    ok: false as const,
    message: "本次逐项修改过多，未写入修订，请缩小选区或分批修改。",
  };
  const candidates: { from: number; to: number; text: string; overlap: boolean }[] = [];
  let skipped = 0,
    expanded = 0;
  for (const edit of edits) {
    if (!edit.originalText || /[\r\n]/u.test(edit.originalText + edit.replacement)) {
      skipped++;
      continue;
    }
    const hits: number[] = [];
    for (
      let at = anchor.originalText.indexOf(edit.originalText);
      at >= 0;
      at = anchor.originalText.indexOf(edit.originalText, at + 1)
    ) {
      hits.push(at);
      if (!edit.all && hits.length === 2) break;
      if (candidates.length + hits.length > 1000) return tooLarge;
    }
    if (!hits.length || (!edit.all && hits.length !== 1)) {
      skipped++;
      continue;
    }
    expanded += hits.length * (edit.originalText.length + edit.replacement.length);
    if (expanded > 2 * MAX_TEXT_POLISH_CHARACTERS) return tooLarge;
    for (const from of hits)
      candidates.push({
        from,
        to: from + edit.originalText.length,
        text: edit.replacement,
        overlap: false,
      });
  }
  candidates.sort((a, b) => a.from - b.from);
  let furthest: (typeof candidates)[number] | undefined;
  for (const hit of candidates) {
    if (furthest && hit.from < furthest.to) {
      furthest.overlap = true;
      hit.overlap = true;
    }
    if (!furthest || hit.to > furthest.to) furthest = hit;
  }
  const runs = currentGrantRuns(editor, anchor);
  const changes: PolishTextEdit[] = [];
  let matched = 0,
    runIndex = 0;
  for (const hit of candidates) {
    while (runIndex < runs.length && runs[runIndex]!.end <= hit.from) runIndex++;
    const run = runs[runIndex];
    if (hit.overlap || !run || hit.from < run.start || hit.to > run.end) {
      skipped++;
      continue;
    }
    const from = run.docFrom + hit.from - run.start,
      to = from + hit.to - hit.from;
    const diff = polishTextEdits(anchor.originalText.slice(hit.from, hit.to), hit.text);
    if (!diff || containsAIRevision(editor.state.doc, from, to)) {
      skipped++;
      continue;
    }
    if (changes.length + diff.length > 1000) return tooLarge;
    for (const change of diff)
      changes.push({ ...change, from: from + change.from, to: from + change.to });
    matched++;
  }
  if (!matched)
    return {
      ok: false,
      message:
        "没有可安全写入的修改：原文已变化、引用不唯一、超出选区或多项修改相互重叠。请重新选择并明确原文。",
    };
  stageAIRevisionEdits(editor, changes);
  return { ok: true, count: changes.length, skipped };
}

export function stageTextPolish(
  editor: Editor,
  result: TextPolishReplacementResult,
): { ok: true; count: number } | { ok: false; message: string } {
  if (editor.isDestroyed || !editor.isEditable)
    return { ok: false, message: "当前编辑区不可修改。" };
  const resolved = resolveTextPolishAnchor(editor, result.anchor);
  if (resolved.status === "stale")
    return { ok: false, message: "原文或段落结构已变化，未写入修订，请重新选择。" };
  if (anchorContainsRevision(editor, result.anchor, resolved))
    return { ok: false, message: pendingRevisionMessage };
  let edits: PolishTextEdit[] = [];
  if (result.anchor.formatVersion === 2) {
    const mixed = prepareMixedEdits(editor, result);
    if (!mixed)
      return {
        ok: false,
        message: "无法逐处对齐修改，或公式、对象标记及段落结构发生变化。请保留结构并分段修改。",
      };
    edits = mixed;
  } else {
    const spans = result.anchor.blocks;
    const lines =
      result.polishedText === "" ? spans.map(() => "") : result.polishedText.split(/\r?\n/u);
    if (lines.length !== spans.length)
      return {
        ok: false,
        message: "本次修改改变了段落数量，未写入修订。请保留原段落结构或分段修改。",
      };
    const blocks = new Map<string, { node: PMNode; position: number }>();
    editor.state.doc.forEach((node, position) => {
      blocks.set(node.attrs.nodeId, { node, position });
    });
    for (const [i, span] of spans.entries()) {
      const { node, position } = blocks.get(span.blockId)!;
      let containsObject = false;
      node.nodesBetween(span.startOffset, span.endOffset, (child) => {
        if (!child.isText) containsObject = true;
        return false;
      });
      if (
        containsObject ||
        !appendRunEdits(edits, node, position, span.startOffset, span.endOffset, lines[i]!)
      )
        return { ok: false, message: "无法将修改可靠地对齐到原文，未写入修订。请缩小选区后重试。" };
    }
  }
  stageAIRevisionEdits(editor, edits);
  return { ok: true, count: edits.length };
}

export function applyTextPolish(
  editor: Editor,
  result: TextPolishReplacementResult,
  allowFormattingReset = false,
): { ok: true } | { ok: false; message: string; requiresConfirmation?: true } {
  const anchor = resolveTextPolishAnchor(editor, result.anchor);
  if (anchor.status === "stale") {
    return { ok: false, message: "替换失败：原文已修改，请重新选择并润色。" };
  }
  if (anchorContainsRevision(editor, result.anchor, anchor))
    return { ok: false, message: pendingRevisionMessage };
  if (result.anchor.formatVersion === 2) return applyMixedTextPolish(editor, result);
  const lines = result.polishedText.split(/\r?\n/u);
  if (lines.length === result.anchor.blocks.length) {
    const edits: PolishTextEdit[] = [];
    let failed = false;
    result.anchor.blocks.forEach((span, index) => {
      editor.state.doc.forEach((node, position) => {
        if (node.attrs.nodeId !== span.blockId) return;
        const original = node.textBetween(span.startOffset, span.endOffset, "", "\uFFFC");
        const revised = lines[index] ?? "";
        let changes = polishTextEdits(original, revised);
        if (!changes) {
          const formats = new Set<string>();
          node.nodesBetween(span.startOffset, span.endOffset, (child) => {
            if (child.isText) formats.add(JSON.stringify(polishMarks(child.marks)));
          });
          if (formats.size > 1 && !allowFormattingReset) {
            failed = true;
            return;
          }
          changes = [{ from: 0, to: original.length, text: revised }];
        }
        edits.push(
          ...changes.map((change) => ({
            ...change,
            from: change.from + position + 1 + span.startOffset,
            to: change.to + position + 1 + span.startOffset,
          })),
        );
      });
    });
    if (failed)
      return {
        ok: false,
        requiresConfirmation: true,
        message:
          "润色改动较大，无法可靠保留全部局部格式。继续替换会统一相关文字格式，是否继续？也可取消并复制润色稿。",
      };
    const transaction = closeHistory(editor.state.tr);
    editor.state.doc.nodesBetween(anchor.from, anchor.to, (node, position) => {
      if (!node.isText) return;
      for (const mark of node.marks) {
        if (
          mark.type.name !== "textStyle" ||
          String(mark.attrs.color).toUpperCase() !== AUTOMATIC_EDIT_RED.toUpperCase()
        )
          continue;
        const from = Math.max(position, anchor.from),
          to = Math.min(position + node.nodeSize, anchor.to);
        transaction.removeMark(from, to, mark);
        for (const replacement of polishMarks([mark])) transaction.addMark(from, to, replacement);
      }
    });
    for (const edit of edits.sort((a, b) => b.from - a.from)) {
      const $from = transaction.doc.resolve(edit.from),
        $to = transaction.doc.resolve(edit.to);
      const marks = polishMarks($from.marksAcross($to) ?? $from.marks());
      transaction.replaceWith(
        edit.from,
        edit.to,
        edit.text ? editor.state.schema.text(edit.text, marks) : Fragment.empty,
      );
    }
    if (transaction.docChanged) {
      editor.view.dispatch(transaction.scrollIntoView());
      editor.view.dispatch(closeHistory(editor.state.tr));
    }
    return { ok: true };
  }
  if (!allowFormattingReset)
    return {
      ok: false,
      requiresConfirmation: true,
      message:
        "润色结果改变了段落数量，继续替换会重新划分段落，并可能重置选区内标题及文字格式。是否继续？也可取消并复制润色稿。",
    };
  const $from = editor.state.doc.resolve(anchor.from),
    $to = editor.state.doc.resolve(anchor.to);
  const marks = polishMarks($from.marksAcross($to) ?? $from.marks());
  const paragraph = editor.state.schema.nodes.paragraph;
  if (!paragraph) return { ok: false, message: "替换失败：当前文档不支持段落文字。" };
  const replacement = new Slice(
    Fragment.fromArray(
      lines.map((line) =>
        paragraph.create(null, line ? editor.state.schema.text(line, marks) : null),
      ),
    ),
    1,
    1,
  );
  const transaction = closeHistory(editor.state.tr).replaceRange(
    anchor.from,
    anchor.to,
    replacement,
  );
  editor.view.dispatch(transaction.scrollIntoView());
  editor.view.dispatch(closeHistory(editor.state.tr));
  return { ok: true };
}

function applyMixedTextPolish(
  editor: Editor,
  result: TextPolishReplacementResult,
): { ok: true } | { ok: false; message: string } {
  const failure = {
    ok: false as const,
    message:
      "此稿改变了公式、对象标记或段落结构，不能直接替换。可复制结果，或要求 AI 保留结构重新修改。",
  };
  try {
    const edits = prepareMixedEdits(editor, result);
    if (!edits) return failure;
    const transaction = closeHistory(editor.state.tr);
    for (const edit of edits.sort((a, b) => b.from - a.from)) {
      const marks = polishMarks(transaction.doc.resolve(edit.from).marks());
      transaction.replaceWith(
        edit.from,
        edit.to,
        edit.text ? editor.state.schema.text(edit.text, marks) : Fragment.empty,
      );
    }
    if (transaction.docChanged) {
      editor.view.dispatch(transaction);
      editor.view.dispatch(closeHistory(editor.state.tr));
    }
    return { ok: true };
  } catch {
    return failure;
  }
}
