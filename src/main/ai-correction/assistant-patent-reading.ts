import { z } from "zod";
import {
  type AssistantDocument,
  type AssistantDocumentBlock,
  type AssistantDocumentEdit,
  AssistantDocumentEditsSchema,
  applyAssistantLiteral,
  assistantDocumentBlockForModel,
  assistantDocumentForModel,
  exactAssistantCommand,
  MAX_ASSISTANT_LITERAL_MATCHES,
  requestsCompleteAssistantEdit,
} from "../../shared/ai-correction/assistant-document.js";
import type { TextPolishAssistantReply } from "../../shared/ai-correction/text-polish-contract.js";

const location = z
  .object({
    document: z.number().int().nonnegative(),
    line: z.number().int().positive(),
    offset: z.number().int().nonnegative().optional(),
  })
  .strict();
export const ReadingRequest = z.union([
  z.object({ read: z.array(location).min(1).max(12) }).strict(),
  z
    .object({
      search: z.string().trim().min(1).max(120),
      document: z.number().int().nonnegative().optional(),
      afterLine: z.number().int().nonnegative().optional(),
    })
    .strict(),
  z.object({ list: z.number().int().nonnegative() }).strict(),
]);
type Request = z.infer<typeof ReadingRequest>;
type Hit = z.infer<typeof location>;
export type PatentReader = (request: Request) => AssistantDocument;

const noCoverage =
  "本轮材料无法一次覆盖完整范围，未写入正文。可分段处理，或明确使用“把所有‘原词’改成‘新词’”做精确替换。";

// Cheap lower bound before building the JSON view: rejected whole-patent payloads can be
// many times larger than the budget. JSON escaping can only increase this cost.
function couldFitWholeDocument(document: AssistantDocument, budget: number) {
  let size = document.activeTitle?.length ?? 0;
  for (const row of document.blocks) {
    size +=
      row.text.length + row.structure.length + (row.focus ? row.focus.to - row.focus.from : 0) + 1;
    if (size > budget) return false;
  }
  for (const reference of document.references ?? []) {
    size += reference.title.length + 1;
    for (const line of reference.lines) {
      size += line.length + 1;
      if (size > budget) return false;
    }
  }
  return size <= budget;
}

function encodedBlockSize(block: AssistantDocumentBlock) {
  return JSON.stringify(assistantDocumentBlockForModel(block)).length;
}

export function exactGlobalReplacement(
  full: AssistantDocument,
  instruction: string,
): TextPolishAssistantReply | undefined {
  const command = exactAssistantCommand(instruction);
  if (!command) return;
  const { source, replacement } = command.literal;
  if (!command.all) {
    const focused = full.blocks.filter((row) => row.focus && !row.readOnly);
    const row = focused[0];
    if (
      full.scope !== "selection" ||
      focused.length !== 1 ||
      !row?.focus ||
      row.text.slice(row.focus.from, row.focus.to) !== source
    )
      return { kind: "clarification", message: "无法唯一核对指定原词，请选中目标文字后重试。" };
  }
  if (source === replacement) return { kind: "answer", message: "原词和新词相同，正文未修改。" };
  let count = 0,
    totalCharacters = 0;
  const edits: AssistantDocumentEdit[] = [];
  const literal = { source, replacement };
  const oversized = {
    kind: "clarification",
    message: "匹配项超过单轮修订容量，未进行部分替换。请分段处理。",
  } as const;
  for (const row of full.blocks) {
    if (row.readOnly || (full.scope !== "document" && !row.focus)) continue;
    const from = full.scope === "document" ? 0 : row.focus!.from;
    const to = full.scope === "document" ? row.text.length : row.focus!.to;
    const exact = applyAssistantLiteral(
      row.text,
      literal,
      from,
      to,
      MAX_ASSISTANT_LITERAL_MATCHES - count,
    );
    if (!exact) return oversized;
    if (!exact.edits.length) continue;
    count += exact.edits.length;
    totalCharacters += row.text.length + exact.text.length;
    if (edits.length >= 500 || totalCharacters > 220000) return oversized;
    edits.push({
      blockId: row.blockId,
      part: row.part,
      originalText: row.text,
      replacement: exact.text,
      literal,
    });
  }
  if (!count)
    return { kind: "answer", message: "在本轮可编辑正文中未找到完全匹配的原词，未修改。" };
  const checked = AssistantDocumentEditsSchema.safeParse(edits);
  return checked.success
    ? {
        kind: "answer",
        message: "已核对完整范围，生成 " + count + " 处精确替换建议。",
        documentEdits: checked.data,
      }
    : oversized;
}

/** One immutable, single-patent corpus per turn. Index 0 is the active document. Only the
 * explicitly returned pages are sent. Read/search cannot open filenames or access other sessions. */
export function preparePatentReading(
  full: AssistantDocument,
  limit: number,
  editInstruction?: string,
): { document: AssistantDocument; read?: PatentReader; localReply?: TextPolishAssistantReply } {
  if (editInstruction) {
    const localReply = exactGlobalReplacement(full, editInstruction);
    if (localReply) return { document: full, localReply };
  }
  const budget = Math.min(28000, Math.floor(limit * 0.54));
  if (
    couldFitWholeDocument(full, budget) &&
    JSON.stringify(assistantDocumentForModel(full)).length <= budget
  )
    return { document: full };
  if (
    editInstruction &&
    full.scope === "document" &&
    requestsCompleteAssistantEdit(editInstruction)
  )
    return { document: full, localReply: { kind: "clarification", message: noCoverage } };
  const sources = [
    { title: full.activeTitle ?? "当前文档", lines: full.blocks.map((b) => b.text) },
    ...(full.references ?? []),
  ];
  let kept: Hit[] = [],
    directoryStart = 0;
  const focused = full.blocks.filter((b) => b.focus && !b.readOnly);
  const restricted = full.scope !== "document";
  const activeBudget = full.references?.length ? Math.floor(budget * 0.6) : budget;
  const exactFocus = new Map<number, AssistantDocumentBlock>();
  let fullFocusLowerBound = 0;
  if (restricted) {
    for (const row of focused) {
      const focus = row.focus!;
      fullFocusLowerBound += row.text.length + focus.to - focus.from;
      exactFocus.set(row.block, {
        ...row,
        text: row.text.slice(focus.from, focus.to),
        focus: { from: 0, to: focus.to - focus.from },
        windowStart: (row.windowStart ?? 0) + focus.from,
      });
    }
  }
  const pins: Hit[] = (
    restricted ? focused : full.blocks.filter((b) => !b.readOnly).slice(0, 1)
  ).map((b) => ({ document: 0, line: b.block }));
  function view(hits: Hit[]) {
    const doc: AssistantDocument = {
      bookKind: full.bookKind,
      scope: full.scope,
      activeTitle: sources[0]!.title,
      readingBudget: budget,
      blocks: [],
      references: [],
      ...(restricted && focused.length ? { incompleteEditScope: true } : {}),
      directory: { total: sources.length, excerpt: true, documents: [] },
    };
    let size = JSON.stringify(assistantDocumentForModel(doc)).length;
    for (let i = directoryStart; i < Math.min(sources.length, directoryStart + 30); i++) {
      const s = sources[i]!;
      const item = { document: i, title: s.title, lines: s.lines.length };
      const cost = JSON.stringify(item).length + Number(doc.directory!.documents.length > 0);
      if (size + cost > Math.max(240, budget * 0.35)) break;
      doc.directory!.documents.push(item);
      size += cost;
    }
    const wanted = new Set<string>(),
      next: Hit[] = [];
    const grouped = new Map<number, { title: string; lines: string[] }>();
    // Read requests may evict old reference pages, never the explicitly authorized selection.
    // Keep space for both surfaces even when a requested reference is a single oversized row.
    // Prefer intact rows only when all authorized ranges fit together. Otherwise shorten
    // their surrounding context, never the selected characters. The selection may borrow
    // the reference share when necessary; references use whatever room is left.
    let showWholeFocus = restricted && size + fullFocusLowerBound <= activeBudget;
    if (showWholeFocus) {
      let total = size;
      for (const row of focused) {
        total += encodedBlockSize(row) + 1;
        if (total <= activeBudget) continue;
        showWholeFocus = false;
        break;
      }
    }
    const requests = [
      ...(restricted ? pins : []),
      ...hits.filter((h) => h.document === 0),
      ...kept.filter((h) => h.document === 0),
      ...(!restricted ? pins : []),
      ...hits.filter((h) => h.document !== 0),
      ...kept.filter((h) => h.document !== 0),
    ];
    for (const h of requests) {
      const data = sources[h.document]?.lines[h.line - 1];
      const key = h.document + ":" + h.line;
      if (data === undefined || wanted.has(key)) continue;
      const offset = h.offset ?? 0;
      if (offset > data.length) continue;
      const cap = h.document === 0 ? activeBudget : budget;
      const row = h.document === 0 ? full.blocks[h.line - 1] : undefined;
      if (row && exactFocus.has(row.block)) {
        const selected = showWholeFocus ? row : exactFocus.get(row.block)!;
        const separator = Number(doc.blocks.length > 0);
        const focus = selected.focus!;
        if (size + selected.text.length + focus.to - focus.from + separator > budget) continue;
        const cost = encodedBlockSize(selected) + separator;
        if (size + cost > budget) continue;
        doc.blocks.push(selected);
        size += cost;
        wanted.add(key);
        next.push(h);
        continue;
      }
      const room = cap - size - 140;
      if (room < 20) continue;
      // Measure the serialized page: quotations, formula escapes and focus text can take
      // more space than the same number of visible characters.
      const group = grouped.get(h.document);
      const reference = h.document === 0 ? undefined : sources[h.document]!;
      const groupCost =
        reference && !group
          ? JSON.stringify({ title: reference.title, lines: [] }).length +
            Number(doc.references!.length > 0)
          : 0;
      let count = Math.min(room, data.length - offset);
      for (;;) {
        const partial = offset > 0 || count < data.length;
        const snippet = data.slice(offset, offset + count);
        const value = partial
          ? `〔摘读：起点 ${offset}，共 ${data.length} 字符〕${snippet}`
          : snippet;
        const line = `[${h.document}:${h.line}] ${value}`;
        const block: AssistantDocumentBlock | undefined =
          row &&
          (partial
            ? {
                block: row.block,
                blockId: row.blockId,
                part: row.part,
                structure: row.structure,
                text: value,
                readOnly: true,
              }
            : row);
        const cost = reference
          ? groupCost + JSON.stringify(line).length + Number(Boolean(group?.lines.length))
          : encodedBlockSize(block!) + Number(doc.blocks.length > 0);
        if (size + cost <= cap) {
          if (reference) {
            if (group) group.lines.push(line);
            else {
              const added = { title: reference.title, lines: [line] };
              grouped.set(h.document, added);
              doc.references!.push(added);
            }
          } else doc.blocks.push(block!);
          size += cost;
          wanted.add(key);
          next.push(h);
          break;
        }
        if (count <= 1) break;
        count = Math.max(1, Math.floor(count / 2));
      }
    }
    kept = next;
    doc.blocks.sort((a, b) => a.block - b.block);
    if (doc.blocks.filter((b) => b.focus && !b.readOnly).length === exactFocus.size)
      delete doc.incompleteEditScope;
    return doc;
  }
  const read: PatentReader = (req) => {
    const hits: Hit[] = [];
    if ("list" in req) {
      directoryStart = Math.min(req.list, sources.length - 1);
    } else if ("read" in req) {
      for (const h of req.read) hits.push(h);
      for (const h of req.read)
        for (let i = 1; i <= 2; i++) hits.push({ ...h, line: h.line + i, offset: 0 });
    } else {
      const needle = req.search.toLowerCase();
      for (let d = 0; d < sources.length && hits.length < 20; d++) {
        if (req.document !== undefined && req.document !== d) continue;
        const s = sources[d]!;
        if (s.title.toLowerCase().includes(needle)) {
          directoryStart = d;
          hits.push({ document: d, line: 1 });
        }
        for (let i = req.afterLine ?? 0; i < s.lines.length && hits.length < 20; i++) {
          const at = s.lines[i]!.toLowerCase().indexOf(needle);
          if (at !== -1)
            hits.push({
              document: d,
              line: i + 1,
              offset: s.lines[i]!.length > budget * 0.6 ? Math.max(0, at - 100) : 0,
            });
        }
      }
      for (const h of [...hits]) hits.push({ document: h.document, line: h.line + 1 });
    }
    return view(hits);
  };
  const seed = full.blocks
    .filter((b) => b.focus)
    .slice(0, 6)
    .map((b) => ({ document: 0, line: b.block }));
  return { document: view([...seed, { document: 0, line: 1 }]), read };
}
