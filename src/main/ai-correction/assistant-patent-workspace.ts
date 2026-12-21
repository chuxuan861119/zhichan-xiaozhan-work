import {
  type AssistantDocumentTarget,
  readAssistantDocument,
} from "../../shared/ai-correction/assistant-document.js";
import { aiContentBlocks } from "../../shared/ai-correction/mixed-content.js";
import { projectAiRevisionBlocks } from "../../shared/document/ai-revisions.js";
import type { BlockNode } from "../../shared/document/model.js";
import { renderDesignPatentBriefLines } from "../../shared/patent/design-patent.js";
import { numberFigures } from "../../shared/patent/figures.js";
import {
  type CanonicalPatent,
  isPatentBookAvailable,
  PATENT_BOOK_LABELS,
} from "../../shared/patent/model.js";

function referenceLines(blocks: BlockNode[]) {
  return aiContentBlocks(projectAiRevisionBlocks(blocks)).map((b) => {
    const line = b.parts
      .map((p) => (p.description ? "〔" + p.description + "〕" : p.text))
      .join("");
    return b.structure === "正文" || b.structure === "标题" ? line : b.structure + "：" + line;
  });
}

/** Whitelist visible document contents. Do not serialize a patent/session, assets, paths or editor state. */
export function readAssistantPatent(patent: CanonicalPatent, target: AssistantDocumentTarget) {
  const surface = target.surface;
  const aux =
    surface?.kind === "auxiliary"
      ? patent.auxiliaryDocuments.find((d) => d.auxiliaryDocumentId === surface.id)
      : undefined;
  const book = !surface
    ? patent.books.find((b) => b.kind === target.bookKind && isPatentBookAvailable(patent, b.kind))
    : undefined;
  if (surface?.kind !== "read-only" && !aux && !book)
    throw Error("本轮编辑文档不存在，请切回目标文档。");
  const active = aux ?? book;
  const doc = readAssistantDocument(active?.document.content ?? [], target);
  const figures = numberFigures(patent.figures);
  const references: { title: string; lines: string[] }[] = [];
  for (const b of patent.books) {
    if (b === active || !isPatentBookAvailable(patent, b.kind)) continue;
    const lines = referenceLines(b.document.content);
    if (b.kind === "description-drawings" && figures.length)
      lines.push("附图（未读取图像内容）：" + figures.map((f) => f.label).join("、"));
    if (b.kind === "abstract-drawing") {
      const selected = figures.find((f) => f.figureId === patent.abstractDrawingFigureId);
      lines.push(
        selected ? "摘要附图采用" + selected.label + "（未读取图像内容）" : "未指定摘要附图",
      );
    }
    references.push({ title: PATENT_BOOK_LABELS[b.kind], lines });
  }
  for (const other of patent.auxiliaryDocuments)
    if (other !== active)
      references.push({ title: other.title, lines: referenceLines(other.document.content) });
  if (patent.referenceMarks.length)
    references.push({
      title: "附图标记",
      lines: patent.referenceMarks.map((m) => m.number + "、" + m.keyword),
    });
  if (patent.designPatent) {
    references.push({
      title: "外观设计简要说明",
      lines: renderDesignPatentBriefLines(null, patent.designPatent),
    });
    references.push({
      title: "外观设计视图（未读取图像内容）",
      lines: patent.designPatent.views.map((v) => v.label),
    });
  }
  return {
    ...doc,
    activeTitle:
      active?.document.title ??
      (surface?.kind === "read-only" && surface.view !== "overview"
        ? PATENT_BOOK_LABELS[surface.view]
        : "当前专利"),
    references,
  };
}
