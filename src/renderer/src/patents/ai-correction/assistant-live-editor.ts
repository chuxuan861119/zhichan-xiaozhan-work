import type { Editor } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import {
  type AssistantDocumentEdit,
  type AssistantDocumentTarget,
  applyAssistantLiteral,
  assistantCommandWords,
  assistantPromptText,
  exactAssistantCommand,
  unitKey,
} from "../../../../shared/ai-correction/assistant-document";
import type { AiCorrectionBookKind } from "../../../../shared/ai-correction/contract";
import { createBlankBookDocument } from "../../../../shared/document/defaults";
import { tiptapToDocumentBlocks } from "../../../../shared/document/model-adapter";
import { parseClaimParagraphs } from "../../../../shared/patent/claim-text-tools";
import { buildDocumentStructureRulerIndex } from "../../../../shared/patent/document-structure-ruler";
import { isAIRevisionDeletion, stageProposedTextRuns } from "../../editor/extensions/ai-revision";
import {
  AssistantScopeError,
  assertCurrentEditBook,
  harnessTurnMode,
  hasEditorInstruction,
  mentionedClaimTargets,
  mentionedParagraph,
  ordinal,
  permitsAllOccurrences,
  quotedEditTarget,
  requestedDescriptionSections,
  requestsCurrentSelection,
} from "./assistant-edit-intent";

type Surface = AssistantDocumentTarget["surface"];
type Unit = {
  blockId: string;
  part: number;
  node: PMNode;
  from: number;
  to: number;
  projected: string;
  pieces: { from: number; to: number; deleted: boolean }[];
};
function editorUnits(doc: PMNode) {
  const units = new Map<string, Unit>(),
    ids = new Set<string>();
  doc.descendants((node, pos) => {
    if (!["heading", "paragraph"].includes(node.type.name)) return;
    const blockId = node.attrs.nodeId;
    if (typeof blockId !== "string") return false;
    if (ids.has(blockId)) throw Error("文档存在重复的段落标识，不能安全定位修改。");
    ids.add(blockId);
    let start = pos + 1,
      part = 0,
      projected = "",
      pieces: Unit["pieces"] = [];
    const finish = (to: number) => {
      units.set(unitKey(blockId, part), {
        blockId,
        part,
        node,
        from: start,
        to,
        projected,
        pieces,
      });
      projected = "";
      pieces = [];
    };
    node.forEach((child, offset) => {
      const from = pos + 1 + offset,
        to = from + child.nodeSize;
      if (!child.isText) {
        finish(from);
        start = to;
        part += 2;
        return;
      }
      const deleted = isAIRevisionDeletion(child);
      pieces.push({ from, to, deleted });
      if (!deleted) projected += child.text;
    });
    finish(pos + 1 + node.content.size);
    return false;
  });
  return units;
}

export function surfaceKey(book: AiCorrectionBookKind, surface: Surface) {
  return surface?.kind === "auxiliary"
    ? "aux:" + surface.id
    : surface?.kind === "read-only"
      ? "read:" + surface.view
      : book;
}
export type AssistantTurnCapture = {
  doc: PMNode | null;
  write: boolean;
  requireStableDocument?: boolean;
  exactCommand?: ReturnType<typeof exactAssistantCommand>;
  target: Omit<AssistantDocumentTarget, "expectedRevision">;
};

function chapterBounds(doc: PMNode, names: readonly string[]) {
  const headers: { name: string; start: number; end: number }[] = [];
  const heading = /^(?:技术领域|背景技术|发明内容|附图说明|具体实施方式)[:：]?$/u;
  doc.forEach((node, pos) => {
    if (!node.isTextblock) return;
    // Pending revisions contain both variants in textContent; neither may silently
    // erase a boundary and grant the next chapter to this instruction.
    if (node.rangeHasMark(0, node.content.size, doc.type.schema.marks.aiRevision!)) {
      let before = "",
        after = "";
      node.forEach((child) => {
        const revision = child.marks.find((mark) => mark.type.name === "aiRevision");
        if (revision?.attrs.kind !== "insert") before += child.textContent;
        if (revision?.attrs.kind !== "delete") after += child.textContent;
      });
      if ([before, after, node.textContent].some((value) => heading.test(value.trim())))
        throw Error("章节标题存在待审修订，请先审阅标题或直接选中目标文字。");
    }
    const name = node.textContent.trim().replace(/[:：]$/u, "");
    if (heading.test(name)) headers.push({ name, start: pos, end: pos + node.nodeSize });
  });
  return names.map((name) => {
    const indices = headers.flatMap((h, i) => (h.name === name ? [i] : []));
    const index = indices[0];
    if (indices.length !== 1 || index === undefined)
      throw new AssistantScopeError(
        `无法唯一定位「${name}」，本轮未写入。请先选中目标正文后描述修改要求。`,
      );
    return { from: headers[index]!.end, to: headers[index + 1]?.start ?? doc.content.size };
  });
}

export function captureAssistantTurn(
  editor: Editor | null,
  bookKind: AiCorrectionBookKind,
  surface: Surface,
  instruction: string,
  hasReference = false,
): AssistantTurnCapture {
  const mode = harnessTurnMode(instruction);
  const writable =
    editor && !editor.isDestroyed && editor.isEditable && surface?.kind !== "read-only";
  // This grants the ability to propose revisions, not a decision to make one.
  const write = mode
    ? mode !== "read" && !hasReference && Boolean(writable)
    : hasEditorInstruction(instruction) || !instruction.trim();
  if (write && !writable) throw Error("请切到需要修改的文字文档后发送。当前页面可以查阅整件专利。");
  const prompt = mode ? assistantPromptText(instruction.trim()) : instruction;
  try {
    return captureTarget(editor, bookKind, surface, prompt, write);
  } catch (error) {
    // An automatic question may compare several books or name absent sections.
    // An unresolved target allows reads, never a wider edit.
    if (mode !== "standard" || !write || !(error instanceof AssistantScopeError)) throw error;
    return captureTarget(editor, bookKind, surface, prompt, false);
  }
}

function captureTarget(
  editor: Editor | null,
  bookKind: AiCorrectionBookKind,
  surface: Surface,
  instruction: string,
  write: boolean,
): AssistantTurnCapture {
  if (write) assertCurrentEditBook(surface?.kind === "auxiliary" ? null : bookKind, instruction);
  const doc = editor && !editor.isDestroyed ? editor.state.doc : null;
  const selection = editor?.state.selection;
  const selected = selection && !selection.empty;
  const explicitSelection =
    selected || requestsCurrentSelection(instruction) || !instruction.trim();
  if (explicitSelection && !selected)
    throw Error("请先选中本轮需要" + (write ? "修改" : "查阅") + "的文字。");
  const command = assistantCommandWords(instruction).normalize("NFKC");
  if (
    write &&
    !selected &&
    /(?:第\s*[零〇一二两三四五六七八九十百\d]+\s*(?:个)?(?:句|处)|(?:最[前后]|首|末|上一|下一)(?:一)?(?:段|句|处))/u.test(
      command,
    )
  )
    throw new AssistantScopeError("无法唯一定位指定位置，请选中目标文字后再发送。");
  const chapters = write ? requestedDescriptionSections(instruction) : [];
  const claims =
    write && bookKind === "claims" && !surface ? mentionedClaimTargets(instruction) : [];
  const paragraphNumber = write ? mentionedParagraph(instruction) : undefined;
  const literal =
    write && !permitsAllOccurrences(instruction) ? quotedEditTarget(instruction) : undefined;
  const cursor =
    write &&
    /(?:添加|增加|插入|追加|补入|写入|补写)/u.test(command) &&
    /(光标|文首|文末|文档开头|文档末尾|正文开头|正文末尾)/u.test(command);
  if (selected && cursor) throw Error("请先取消选区，再指定插入位置。");
  if (
    selected &&
    write &&
    /全文|全篇|整篇|整份|整个文档|全局/u.test(command) &&
    !requestsCurrentSelection(instruction) &&
    doc &&
    (selection.from > 1 || selection.to < doc.content.size - 1)
  )
    throw Error("当前只选中了部分文字。要修改全文，请先取消选区。");
  const deictic = /这段|这一段|这句话|这句|这部分/u.test(command);
  const paragraph =
    write &&
    (/本段|当前段落|光标所在段/u.test(command) ||
      (deictic && selection?.empty && !chapters.length && !claims.length));
  const simpleSelection =
    !selection?.empty &&
    (deictic ||
      /^(?:请|帮我|请帮我)?(?:润色|优化|精简|改写|扩写|简化)(?:一下|这段|这句|这部分)?[。！]?$/u.test(
        command.trim(),
      ));
  const scope = cursor
    ? "cursor"
    : explicitSelection ||
        simpleSelection ||
        paragraph ||
        chapters.length ||
        claims.length ||
        paragraphNumber ||
        literal
      ? "selection"
      : "document";
  const focus: AssistantDocumentTarget["focus"] = [];
  if (doc && selection) {
    const units = editorUnits(doc);
    let ranges = selection.ranges.map((r) => ({ from: r.$from.pos, to: r.$to.pos }));
    if (cursor) {
      const pos = /文首|文档开头|正文开头/u.test(command)
        ? units.values().next().value?.from
        : /文末|文档末尾|正文末尾/u.test(command)
          ? [...units.values()].at(-1)?.to
          : selection.from;
      ranges = pos === undefined ? [] : [{ from: pos, to: pos }];
    } else if (
      paragraph &&
      !explicitSelection &&
      !simpleSelection &&
      selection.$from.parent.isTextblock
    )
      ranges = [{ from: selection.$from.start(), to: selection.$from.end() }];
    if (chapters.length || claims.length || paragraphNumber || literal) {
      const top: { from: number; to: number; text: string; isText: boolean; title: boolean }[] = [];
      doc.forEach((node, pos) => {
        let text = "";
        if (node.isTextblock)
          node.forEach((child) => {
            if (!isAIRevisionDeletion(child)) text += child.textContent;
          });
        top.push({
          from: pos,
          to: pos + node.nodeSize,
          text,
          isText: node.isTextblock,
          title: node.type.name === "heading" || node.attrs.semanticRole === "patent-title",
        });
      });
      let allowed = chapters.length
        ? chapterBounds(doc, chapters)
        : [{ from: 0, to: doc.content.size }];
      if (claims.length) {
        const structure = parseClaimParagraphs(top.map((p) => p.text));
        allowed = claims.map((number) => {
          const matches = structure.claims.filter((claim) => claim.number === number);
          const claim = matches[0];
          if (matches.length !== 1 || !claim)
            throw new AssistantScopeError(
              "无法唯一定位所指定的权利要求，请选中目标文字，本轮未写入。",
            );
          return {
            from: top[claim.startParagraphIndex]!.from,
            to: top[claim.endParagraphIndex - 1]!.to,
          };
        });
      }
      if (paragraphNumber) {
        if (
          /\[\d{4,}\]/u.test(command) &&
          (bookKind !== "description" || surface || chapters.length)
        )
          throw new AssistantScopeError("请在说明书中单独指定段落编号，或选中目标文字。");
        const paragraphs = top.filter(
          (p) =>
            p.isText &&
            !p.title &&
            p.text.trim() &&
            !/^(技术领域|背景技术|发明内容|附图说明|具体实施方式)[:：]?$/u.test(p.text.trim()) &&
            allowed.some((r) => p.from >= r.from && p.to <= r.to),
        );
        let chosen = paragraphs[ordinal(paragraphNumber) - 1];
        if (/\[\d{4,}\]/u.test(command)) {
          const content = tiptapToDocumentBlocks(doc.toJSON());
          if (!content.ok) throw Error("无法读取当前段落编号，请直接选中文字。");
          const markers = buildDocumentStructureRulerIndex(
            { ...createBlankBookDocument("说明书"), content: content.value },
            "description",
          );
          const match = markers.find(
            (m) => m.kind === "description-paragraph" && m.label === "[" + paragraphNumber + "]",
          );
          chosen = match
            ? top[content.value.findIndex((b) => b.id === match.targetBlockId)]
            : undefined;
        }
        if (!chosen || allowed.length !== 1)
          throw new AssistantScopeError("无法唯一定位指定段落，请选中目标文字，本轮未写入。");
        allowed = [chosen];
      }
      ranges =
        explicitSelection || simpleSelection || paragraph || cursor
          ? ranges.flatMap((r) =>
              allowed.flatMap((c) => {
                const from = Math.max(r.from, c.from),
                  to = Math.min(r.to, c.to);
                return from < to || (cursor && from === to && c.from < r.from && r.from < c.to)
                  ? [{ from, to }]
                  : [];
              }),
            )
          : allowed;
    }
    for (const u of units.values()) {
      const r = ranges.find((r) =>
        r.from === r.to ? u.from <= r.from && r.from <= u.to : u.from < r.to && u.to > r.from,
      );
      if (!r) continue;
      const offset = (p: number) =>
        u.pieces.reduce((n, x) => n + (x.deleted ? 0 : Math.max(0, Math.min(x.to, p) - x.from)), 0);
      const from = offset(r.from),
        to = offset(r.to);
      // Deleted text and protected objects are not implicit insertion points.
      if (selected && write && from === to) continue;
      focus.push({ blockId: u.blockId, part: u.part, from, to });
    }
    if (literal) {
      const matches = focus.flatMap((f) => {
        const text = units.get(unitKey(f.blockId, f.part))?.projected.slice(f.from, f.to) ?? "";
        const index = text.indexOf(literal);
        if (index < 0) return [];
        const exact = { ...f, from: f.from + index, to: f.from + index + literal.length };
        return text.indexOf(literal, index + 1) < 0 ? [exact] : [exact, exact];
      });
      if (matches.length !== 1 || !matches[0])
        throw new AssistantScopeError(
          "无法唯一定位所引原文，请选中唯一目标，或明确要求替换全部匹配，本轮未写入。",
        );
      focus.splice(0, focus.length, matches[0]);
    }
  }
  if (scope !== "document" && !focus.length)
    throw Error("没有可定位的文字，请重新选择或直接指明章节。");
  return {
    doc,
    write,
    exactCommand: write ? exactAssistantCommand(instruction) : undefined,
    requireStableDocument: Boolean(
      chapters.length ||
        claims.length ||
        paragraphNumber ||
        literal ||
        permitsAllOccurrences(instruction) ||
        (cursor && !command.includes("光标")),
    ),
    target: { bookKind, scope, focus, ...(surface ? { surface } : {}) } satisfies Omit<
      AssistantDocumentTarget,
      "expectedRevision"
    >,
  };
}

export function stageAssistantDocumentEdits(
  editor: Editor,
  capture: AssistantTurnCapture,
  edits: readonly AssistantDocumentEdit[],
  turnId?: string,
) {
  if (!capture.write || !capture.doc || editor.isDestroyed || !editor.isEditable)
    return "当前编辑区不可修改。";
  // A heading, numbering or complete-match set can change outside the returned rows.
  if (
    (capture.requireStableDocument || edits.some((edit) => edit.literal)) &&
    !capture.doc.eq(editor.state.doc)
  )
    return "文档范围可能已变化，本轮未写入。请核对正文后重新发送。";
  if (!edits.length) return "没有有效修改，本轮未写入。";
  const originals = editorUnits(capture.doc),
    live = editorUnits(editor.state.doc),
    used = new Set<string>();
  const ranges: Parameters<typeof stageProposedTextRuns>[1][number][] = [];
  if (capture.exactCommand) {
    const { literal } = capture.exactCommand;
    const focus = new Map(capture.target.focus.map((f) => [unitKey(f.blockId, f.part), f]));
    const expected = new Set<string>();
    for (const [key, unit] of originals) {
      const f = capture.target.scope === "document" ? undefined : focus.get(key);
      if (capture.target.scope !== "document" && !f) continue;
      if (unit.projected.slice(f?.from ?? 0, f?.to).includes(literal.source)) expected.add(key);
    }
    if (
      edits.length !== expected.size ||
      edits.some(
        (edit) =>
          edit.literal?.source !== literal.source ||
          edit.literal.replacement !== literal.replacement ||
          !expected.has(unitKey(edit.blockId, edit.part)),
      )
    )
      return "精确替换的范围或内容不完整，本轮未写入。";
  }
  for (const edit of edits) {
    const key = unitKey(edit.blockId, edit.part),
      original = originals.get(key),
      current = live.get(key);
    if (used.has(key) || !original || !current || !original.node.eq(current.node))
      return "目标段落已变化或无法定位，本轮未写入。请根据当前正文重新发送。";
    const f =
      capture.target.scope === "document"
        ? undefined
        : capture.target.focus.find((s) => s.blockId === edit.blockId && s.part === edit.part);
    let replacement = edit.replacement;
    if (
      replacement === edit.originalText ||
      // biome-ignore lint/suspicious/noControlCharactersInRegex: reject invalid XML controls and structural breaks before constructing text nodes.
      /[\u0000-\u0008\u000A-\u001F\uD800-\uDFFF\uFFFC\uFFFE\uFFFF]/u.test(replacement)
    )
      return "修订内容无效或包含异常字符，本轮未写入。";
    if (edit.offset !== undefined) {
      if (
        !f ||
        edit.offset !== f.from ||
        edit.offset + edit.originalText.length !== f.to ||
        original.projected.slice(f.from, f.to) !== edit.originalText
      )
        return "目标选区已变化或无法定位，本轮未写入。请根据当前正文重新发送。";
      replacement =
        original.projected.slice(0, f.from) + replacement + original.projected.slice(f.to);
    } else if (original.projected !== edit.originalText) {
      return "目标段落已变化或无法定位，本轮未写入。请根据当前正文重新发送。";
    }
    if (capture.target.scope !== "document") {
      if (
        !f ||
        replacement.length < original.projected.length - (f.to - f.from) ||
        !replacement.startsWith(original.projected.slice(0, f.from)) ||
        !replacement.endsWith(original.projected.slice(f.to))
      )
        return "修改超出了本轮选区，未写入正文。";
    }
    if (/[\uD800-\uDFFF]/u.test(replacement)) return "修订位置截断了完整字符，本轮未写入。";
    const exact =
      edit.literal && edit.offset === undefined
        ? applyAssistantLiteral(
            original.projected,
            edit.literal,
            f?.from ?? 0,
            f?.to ?? original.projected.length,
          )
        : null;
    if (edit.literal && (!exact?.edits.length || exact.text !== replacement))
      return "精确替换未通过校验，本轮未写入。";
    used.add(key);
    ranges.push({
      from: current.from,
      to: current.to,
      replacement,
      ...(exact ? { exact: exact.edits } : {}),
      ...(f ? { focus: f } : {}),
    });
  }
  return stageProposedTextRuns(editor, ranges, { turnId })
    ? ""
    : "本轮未写入。请检查是否涉及附图标记或引用校核标记，或缩小选区后重试。";
}
