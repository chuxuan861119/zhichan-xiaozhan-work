import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import { effectiveParagraphFontSizePt } from "../../../../shared/document/line-spacing";

export function renderedParagraphFontSize(block: ProseMirrorNode): number {
  const defaultSize = block.attrs.defaultFontSizePt;
  const sizes: number[] = [];
  block.forEach((child) => {
    if (child.isText)
      sizes.push(
        child.marks.find((mark) => mark.type.name === "textStyle")?.attrs.fontSizePt ?? defaultSize,
      );
  });
  return effectiveParagraphFontSizePt(defaultSize, sizes);
}

function inheritedFormulaSize(block: ProseMirrorNode): number | undefined {
  return block.type.name === "paragraph"
    ? renderedParagraphFontSize(block)
    : (block.attrs.defaultFontSizePt ?? undefined);
}

export function preserveInlineFormulaSizes(
  transaction: Transaction,
  originalBlock: ProseMirrorNode,
  contentStart: number,
) {
  let originalSize: number | undefined;
  const destinationSizes = new Map<ProseMirrorNode, number | undefined>();
  const changes: Array<{ position: number; size: number }> = [];
  originalBlock.forEach((child, offset) => {
    if (child.type.name !== "inlineMath" || child.attrs.fontSizePt != null) return;
    const mapped = transaction.mapping.mapResult(contentStart + offset, 1);
    if (mapped.deleted || !transaction.doc.nodeAt(mapped.pos)?.eq(child)) return;
    originalSize ??= inheritedFormulaSize(originalBlock);
    if (originalSize == null) return;
    const destination = transaction.doc.resolve(mapped.pos).parent;
    let destinationSize = destinationSizes.get(destination);
    if (destinationSize === undefined) {
      destinationSize = inheritedFormulaSize(destination);
      destinationSizes.set(destination, destinationSize);
    }
    if (originalSize !== destinationSize)
      changes.push({ position: mapped.pos, size: originalSize });
  });
  for (const { position, size } of changes)
    transaction.setNodeAttribute(position, "fontSizePt", size);
}
