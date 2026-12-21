import type { BlockNode, HeadingNode, InlineNode, ParagraphNode, TextNode } from "./model.js";

export function isDeletedAiRevision(node: TextNode): boolean {
  return node.marks.some((mark) => mark.type === "ai-revision" && mark.kind === "delete");
}

// Keep unmodified subtrees shared: the returned array identity also tells callers
// whether this output scope contains pending edits.
function mapChanged<T>(items: T[], map: (item: T) => T): T[] {
  let changed: T[] | undefined;
  items.forEach((item, index) => {
    const next = map(item);
    if (next !== item && !changed) changed = items.slice(0, index);
    changed?.push(next);
  });
  return changed ?? items;
}

function projectParagraph<T extends ParagraphNode | HeadingNode>(node: T): T {
  if (
    !node.content.some(
      (run) => run.type === "text" && run.marks.some((m) => m.type === "ai-revision"),
    )
  )
    return node;
  const content: InlineNode[] = [];
  for (const run of node.content) {
    if (run.type !== "text") content.push(run);
    else if (!isDeletedAiRevision(run)) {
      const marks = run.marks.filter((mark) => mark.type !== "ai-revision");
      content.push(marks.length === run.marks.length ? run : { ...run, marks });
    }
  }
  return { ...node, content };
}

/** Proposed text for reading, checking or exporting. Never write this view back to the draft. */
export function projectAiRevisionBlocks(blocks: BlockNode[]): BlockNode[] {
  return mapChanged(blocks, (node) => {
    if (node.type === "paragraph" || node.type === "heading") return projectParagraph(node);
    if (node.type === "bullet-list" || node.type === "ordered-list") {
      const items = mapChanged(node.items, (item) => {
        const content = mapChanged(item.content, projectParagraph);
        return content === item.content ? item : { ...item, content };
      });
      return items === node.items ? node : { ...node, items };
    }
    if (node.type === "table") {
      const rows = mapChanged(node.rows, (row) => {
        const cells = mapChanged(row.cells, (cell) => {
          const content = mapChanged(cell.content, projectParagraph);
          return content === cell.content ? cell : { ...cell, content };
        });
        return cells === row.cells ? row : { ...row, cells };
      });
      return rows === node.rows ? node : { ...node, rows };
    }
    return node;
  });
}
