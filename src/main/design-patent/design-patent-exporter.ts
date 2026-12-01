import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, mkdtemp, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { AlignmentType, Document, Packer, Paragraph, TextRun } from "docx";
import yazl from "yazl";
import {
  type DesignPatentViewKind,
  inspectDesignPatent,
  isAssignedDesignView,
  renderDesignPatentBriefLines,
} from "../../shared/patent/design-patent.js";
import { resolveDesignViewImage } from "../../shared/patent/design-view-image.js";
import type { CanonicalPatent } from "../../shared/patent/model.js";
import { renderDesignExportJpeg } from "./image-processor.js";

export type DesignPatentDocxExport = {
  outputDirectory: string;
  documentPath: string;
  imagePaths: string[];
  zipPath: string | null;
};

const DESIGN_VIEW_EXPORT_ORDER: readonly DesignPatentViewKind[] = [
  "perspective",
  "perspective-2",
  "perspective-3",
  "front",
  "rear",
  "left",
  "right",
  "top",
  "bottom",
  "reference",
  "enlarged",
  "section",
  "other",
];

export async function exportDesignPatentPdf(input: {
  patent: CanonicalPatent;
  outputRoot: string;
  assetBytes(assetId: string): Promise<Uint8Array>;
  zip?: boolean;
  signal?: AbortSignal;
  confirmWarnings: boolean;
  createPdf(html: string, outputPath: string): Promise<void>;
}): Promise<DesignPatentDocxExport> {
  return exportDesignPatentBundle({ ...input, format: "pdf" });
}

export async function exportDesignPatentDocx(input: {
  patent: CanonicalPatent;
  outputRoot: string;
  assetBytes(assetId: string): Promise<Uint8Array>;
  zip?: boolean;
  signal?: AbortSignal;
  confirmWarnings: boolean;
}): Promise<DesignPatentDocxExport> {
  return exportDesignPatentBundle({ ...input, format: "docx" });
}

async function exportDesignPatentBundle(input: {
  patent: CanonicalPatent;
  outputRoot: string;
  assetBytes(assetId: string): Promise<Uint8Array>;
  zip?: boolean;
  signal?: AbortSignal;
  confirmWarnings: boolean;
  format: "docx" | "pdf";
  createPdf?(html: string, outputPath: string): Promise<void>;
}): Promise<DesignPatentDocxExport> {
  if (input.patent.patentType !== "design" || input.patent.designPatent === null) {
    throw new Error("Only design patents can use the design-patent exporter.");
  }
  const design = input.patent.designPatent;
  input.signal?.throwIfAborted();
  if (inspectDesignPatent(design, input.patent.name).length > 0 && !input.confirmWarnings) {
    throw new Error("存在导出前提示，请确认风险后继续导出。");
  }
  const assets = new Map(input.patent.assets.map((asset) => [asset.assetId, asset]));
  await mkdir(input.outputRoot, { recursive: true });
  const temporaryDirectory = await mkdtemp(join(input.outputRoot, ".design-export-"));
  const outputDirectory = join(
    input.outputRoot,
    `${safeName(input.patent.name ?? "外观设计")}-导出-${new Date().toISOString().replace(/[:.]/g, "-")}-${randomUUID().slice(0, 8)}`,
  );
  const temporaryZipPath = `${temporaryDirectory}.zip`;
  const finalZipPath = `${outputDirectory}.zip`;
  try {
    const imagesDirectory = join(temporaryDirectory, "图片");
    await mkdir(imagesDirectory);
    const temporaryImagePaths: string[] = [];
    const orderedViews = design.views
      .filter(isAssignedDesignView)
      .sort((left, right) =>
        design.imageMode === "multi-image"
          ? 0
          : DESIGN_VIEW_EXPORT_ORDER.indexOf(left.kind) -
            DESIGN_VIEW_EXPORT_ORDER.indexOf(right.kind),
      );
    for (const [index, view] of orderedViews.entries()) {
      input.signal?.throwIfAborted();
      const resolved = resolveDesignViewImage(view);
      const asset = assets.get(resolved.assetId);
      if (!asset) throw new Error(`Design view ${view.viewId} references a missing asset.`);
      const bytes = await renderDesignExportJpeg(
        await input.assetBytes(asset.assetId),
        resolved.operations,
        input.signal,
      );
      const filename = `${String(index + 1).padStart(2, "0")}-${safeName(view.label)}.jpg`;
      const imagePath = join(imagesDirectory, filename);
      input.signal?.throwIfAborted();
      await writeFile(imagePath, bytes, { signal: input.signal });
      temporaryImagePaths.push(imagePath);
    }
    const documentFilename = `外观设计简要说明.${input.format}`;
    input.signal?.throwIfAborted();
    const temporaryDocumentPath = join(temporaryDirectory, documentFilename);
    if (input.format === "docx") {
      const font = { ascii: "SimSun", hAnsi: "SimSun", cs: "SimSun", eastAsia: "宋体" };
      const docx = new Document({
        styles: {
          default: {
            document: {
              run: { font, size: 24 },
              paragraph: { spacing: { line: 384, after: 120 } },
            },
          },
        },
        sections: [
          {
            properties: {
              page: {
                size: { width: 11906, height: 16838 },
                margin: { top: 1361, right: 1361, bottom: 1361, left: 1361 },
              },
            },
            children: [
              new Paragraph({
                alignment: AlignmentType.CENTER,
                spacing: { after: 360 },
                children: [new TextRun({ text: "外观设计简要说明", bold: true, size: 32, font })],
              }),
              ...renderDesignPatentBrief(input.patent).map(
                (text, index) =>
                  new Paragraph({
                    children: `${index + 1}. ${text}`.split(/\r?\n/).map(
                      (line, i) =>
                        new TextRun({
                          text: line,
                          ...(i ? { break: 1 } : {}),
                          font,
                          size: 24,
                        }),
                    ),
                  }),
              ),
            ],
          },
        ],
      });
      await writeFile(temporaryDocumentPath, await Packer.toBuffer(docx));
    } else {
      if (!input.createPdf) throw new Error("PDF creation service is unavailable.");
      await input.createPdf(renderDesignPatentBriefHtml(input.patent), temporaryDocumentPath);
      if ((await stat(temporaryDocumentPath)).size === 0) {
        throw new Error("生成的 PDF 文件为空。");
      }
    }
    if (input.zip) {
      await createZip(
        temporaryZipPath,
        temporaryDocumentPath,
        temporaryImagePaths,
        documentFilename,
        input.signal,
      );
    }
    input.signal?.throwIfAborted();
    await rename(temporaryDirectory, outputDirectory);
    if (input.zip) await rename(temporaryZipPath, finalZipPath);
    input.signal?.throwIfAborted();
    const documentPath = join(outputDirectory, documentFilename);
    const imagePaths = temporaryImagePaths.map((path) =>
      join(outputDirectory, "图片", basename(path)),
    );
    return {
      outputDirectory,
      documentPath,
      imagePaths,
      zipPath: input.zip ? finalZipPath : null,
    };
  } catch (error) {
    await rm(temporaryDirectory, { recursive: true, force: true });
    await rm(temporaryZipPath, { force: true });
    await rm(outputDirectory, { recursive: true, force: true });
    await rm(finalZipPath, { force: true });
    throw error;
  }
}

export function renderDesignPatentBrief(patent: CanonicalPatent): string[] {
  if (patent.patentType !== "design" || patent.designPatent === null) return [];
  return renderDesignPatentBriefLines(patent.name, patent.designPatent);
}

export function renderDesignPatentBriefHtml(patent: CanonicalPatent): string {
  const paragraphs = renderDesignPatentBrief(patent)
    .map((sentence, index) => `<p>${index + 1}. ${escapeHtml(sentence)}</p>`)
    .join("");
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><style>@page{size:A4;margin:24mm}body{font-family:SimSun,"宋体",serif;font-size:12pt;line-height:1.6;margin:0}h1{text-align:center;font-size:16pt;margin:0 0 18pt}p{white-space:pre-wrap;overflow-wrap:anywhere;margin:0 0 6pt;orphans:2;widows:2}</style><body><h1>外观设计简要说明</h1>${paragraphs}</body></html>`;
}

function safeName(value: string): string {
  return (
    value
      .replace(/[<>:"/\\|?*]/g, "_")
      .split("")
      .map((character) => (character.charCodeAt(0) < 32 ? "_" : character))
      .join("")
      .trim()
      .slice(0, 80) || "未命名"
  );
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    return (
      { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[character] ??
      character
    );
  });
}

async function createZip(
  zipPath: string,
  documentPath: string,
  imagePaths: readonly string[],
  documentEntry = "外观设计简要说明.docx",
  signal?: AbortSignal,
): Promise<void> {
  const archive = new yazl.ZipFile();
  archive.addFile(documentPath, documentEntry);
  for (const imagePath of imagePaths) {
    archive.addFile(imagePath, `图片/${basename(imagePath)}`);
  }
  const stream = createWriteStream(zipPath);
  const output = archive.outputStream as Readable;
  const forwardError = (error: Error) => output.destroy(error);
  archive.on("error", forwardError);
  const writing = pipeline(output, stream, { signal });
  archive.end();
  await writing;
}
