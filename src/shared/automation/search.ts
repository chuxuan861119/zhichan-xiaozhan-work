import { z } from "zod";
import type { BlockNode } from "../document/model.js";
import { visibleTableAnnotations } from "../document/table-annotations.js";
import type { CanonicalPatent } from "../patent/model.js";
import { visibleInlineText } from "../patent/text.js";

export const AutomationSearchSchema = z
  .object({
    query: z.string().trim().min(1).max(500),
    patentIds: z.array(z.string().uuid()).max(10000).optional(),
    limit: z.number().int().min(1).max(100).default(50),
    caseSensitive: z.boolean().default(false),
  })
  .strict();
export type AutomationSearchMatch = {
  patentId: string;
  revision: number;
  document: string;
  blockId: string | null;
  text: string;
};

function searchableBlockText(block: BlockNode): string {
  switch (block.type) {
    case "paragraph":
    case "heading":
      return visibleInlineText(block.content);
    case "block-formula":
      return block.source;
    case "bullet-list":
    case "ordered-list":
      return block.items.flatMap((item) => item.content.map(searchableBlockText)).join("\n");
    case "table": {
      const { name, note } = visibleTableAnnotations(block);
      const cells = block.rows.flatMap((row) =>
        row.cells.flatMap((cell) => cell.content.map(searchableBlockText)),
      );
      return [name, ...cells, note].filter(Boolean).join("\n");
    }
    default:
      return "";
  }
}

export function searchPatent(
  patent: CanonicalPatent,
  query: string,
  caseSensitive: boolean,
  limit: number,
): AutomationSearchMatch[] {
  const matches: AutomationSearchMatch[] = [];
  const needle = caseSensitive ? query : query.toLocaleLowerCase();
  const add = (document: string, blockId: string | null, text: string) => {
    if (matches.length >= limit) return;
    const at = (caseSensitive ? text : text.toLocaleLowerCase()).indexOf(needle);
    if (at < 0) return;
    matches.push({
      patentId: patent.patentId,
      revision: patent.revision,
      document,
      blockId,
      text: text.slice(Math.max(0, at - 80), at + query.length + 120),
    });
  };
  add("metadata", null, `${patent.name ?? ""}\n${patent.customer ?? ""}`);
  for (const book of patent.books)
    for (const block of book.document.content) add(book.kind, block.id, searchableBlockText(block));
  for (const auxiliary of patent.auxiliaryDocuments) {
    add(`auxiliary:${auxiliary.auxiliaryDocumentId}`, null, auxiliary.title);
    for (const block of auxiliary.document.content)
      add(`auxiliary:${auxiliary.auxiliaryDocumentId}`, block.id, searchableBlockText(block));
  }
  return matches;
}
