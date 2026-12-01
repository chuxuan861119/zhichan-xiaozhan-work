import type { CanonicalDocument } from "../document/model.js";
import { descriptionChapterKindFromText } from "./description.js";

export function isPatentFormattingTitle(type: string, role: unknown, text: string): boolean {
  return (
    type === "heading" ||
    role === "invention-title" ||
    descriptionChapterKindFromText(text.trim()) !== null
  );
}

/** Inspect supported formatting only; never rewrite the source during export. */
export function hasExtraPatentFormatting(document: Pick<CanonicalDocument, "content">): boolean {
  return document.content.some((block, index) => {
    if (block.type === "table")
      return block.rows.some((row) =>
        row.cells.some((cell) =>
          cell.content.some((paragraph) =>
            paragraph.content.some(
              (run) =>
                run.type === "text" &&
                run.marks.some((mark) =>
                  ["color", "background-color", "claim-reference-review"].includes(mark.type),
                ),
            ),
          ),
        ),
      );
    if (block.type === "bullet-list" || block.type === "ordered-list")
      return block.items.some((item) => hasExtraPatentFormatting({ content: item.content }));
    if (block.type !== "paragraph" && block.type !== "heading") return false;
    const text = block.content.map((run) => (run.type === "text" ? run.text : "\n")).join("");
    const title =
      (index === 0 && block.attrs.alignment === "center") ||
      isPatentFormattingTitle(block.type, block.semanticRole, text);
    if (!title && text.trim() && block.attrs.paragraphIndentMm <= 0) return true;
    return block.content.some(
      (run) =>
        run.type === "text" &&
        run.marks.some(
          (mark) =>
            ["color", "background-color", "italic", "underline", "claim-reference-review"].includes(
              mark.type,
            ) ||
            (!title && mark.type === "bold"),
        ),
    );
  });
}
