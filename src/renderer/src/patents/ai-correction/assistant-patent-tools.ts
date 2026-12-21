import type { TextNode } from "../../../../shared/document/model";
import { randomUuid } from "../../../../shared/id";
import { type CanonicalPatent, CanonicalPatentSchema } from "../../../../shared/patent/model";
import type { ReferenceMarkMutationPlan } from "../../../../shared/patent/reference-mark-operations";
import { visibleBlockText, visiblePatentBookText } from "../../../../shared/patent/text";

export const bookNames = { claims: "权利要求书", description: "说明书", abstract: "说明书摘要" };
export type TextBook = keyof typeof bookNames;
export type Source = { kind: TextBook; blockId: string; text: string };
export function isTextBook(kind: string): kind is TextBook {
  return kind === "claims" || kind === "description" || kind === "abstract";
}
export function findQuotedSources(patent: CanonicalPatent, message: string) {
  const results: Source[] = [];
  const seen = new Set<string>();
  for (const match of message.matchAll(
    /“([^”\n]{2,120})”|「([^」\n]{2,120})」|"([^"\n]{2,120})"/gu,
  )) {
    const text = (match[1] ?? match[2] ?? match[3])!.trim();
    if (!text || seen.has(text)) continue;
    if (seen.size >= 12 || results.length === 3) break;
    seen.add(text);
    const hits: Source[] = [];
    for (const { kind, document } of patent.books) {
      if (!isTextBook(kind)) continue;
      for (const block of document.content) {
        const content = visibleBlockText(block);
        if (!content.includes(text)) continue;
        if (
          content.indexOf(text, content.indexOf(text) + 1) >= 0 ||
          !["heading", "paragraph"].includes(block.type)
        ) {
          hits.push({ kind, blockId: "", text });
          break;
        }
        hits.push({ kind, blockId: block.id, text });
      }
    }
    if (hits.length === 1 && hits[0]?.blockId) results.push(hits[0]);
  }
  return results;
}

export function termCounts(patent: CanonicalPatent, word: string) {
  const counts = { claims: 0, description: 0, abstract: 0 };
  if (word)
    for (const { kind, document } of patent.books)
      if (isTextBook(kind))
        for (const block of document.content)
          counts[kind] += visibleBlockText(block).split(word).length - 1;
  return counts;
}

// Prepare all three books before enqueueing a single guarded, undoable transaction.
export function buildTermEdits(
  before: CanonicalPatent,
  word: string,
  replacement: string,
): ReferenceMarkMutationPlan {
  if (
    !word.trim() ||
    !replacement.trim() ||
    word === replacement ||
    word.length > 100 ||
    replacement.length > 100 ||
    /[\r\n]/u.test(word + replacement)
  )
    throw Error("请填写不同的原词和新词，每项最多 100 字。");
  const counts = termCounts(before, word);
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  if (!total) throw Error("正文中没有找到这个词。");
  if (total > 500) throw Error("匹配超过 500 处，请使用更具体的术语。");
  const affectedBookKinds: TextBook[] = [];
  const after = structuredClone(before);
  for (const { kind, document } of after.books) {
    if (!isTextBook(kind) || !counts[kind]) continue;
    affectedBookKinds.push(kind);
    let staged = 0;
    for (const block of document.content) {
      if (!visibleBlockText(block).includes(word)) continue;
      if (
        block.type !== "paragraph" ||
        block.content.some(
          (n) =>
            n.type === "text" &&
            n.marks.some(
              (m) =>
                m.type === "ai-revision" ||
                m.type === "reference-mark-token" ||
                m.type === "claim-reference-review",
            ),
        )
      )
        throw Error(bookNames[kind] + "的匹配项含标题、复杂内容或待审标记，请先单独处理。");
      block.content = block.content.flatMap<(typeof block.content)[number]>((node) => {
        if (node.type !== "text" || !node.text.includes(word)) return [node];
        const result: TextNode[] = [];
        node.text.split(word).forEach((part, i) => {
          if (i) {
            const id = randomUuid();
            staged++;
            result.push(
              {
                ...node,
                text: word,
                marks: [...node.marks, { type: "ai-revision", id, kind: "delete" }],
              },
              {
                ...node,
                text: replacement,
                marks: [...node.marks, { type: "ai-revision", id, kind: "insert" }],
              },
            );
          }
          if (part) result.push({ ...node, text: part });
        });
        return result;
      });
    }
    const original = before.books.find((b) => b.kind === kind)!;
    if (
      staged !== counts[kind] ||
      visiblePatentBookText(document) !==
        original.document.content
          .map((b) => visibleBlockText(b).replaceAll(word, () => replacement))
          .join("")
    )
      throw Error(bookNames[kind] + "含跨格式的匹配项，未写入。请选中后单独处理。");
  }
  if (!CanonicalPatentSchema.safeParse(after).success) throw Error("修订超出文档限制，未写入。");
  return { before, after, affectedBookKinds, counts, message: "统一术语", recordHistory: true };
}
