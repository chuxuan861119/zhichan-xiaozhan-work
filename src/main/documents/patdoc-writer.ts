import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import yazl from "yazl";
import { validateCanonicalDocument } from "../../shared/document/validation.js";
import { FLOWCHART_MAX_SOURCE_XML_BYTES } from "../../shared/flowcharts/limits.js";
import { JsonObjectSchema } from "../../shared/ipc/primitives.js";
import { CanonicalPatentSchema, PATENT_BOOK_ORDER } from "../../shared/patent/model.js";
import type { StoredAsset } from "../assets/asset-store.js";
import {
  assetEntryByteLimit,
  bookEntryName,
  type DocumentPatdocManifest,
  documentEditorStateEntryName,
  documentEntryName,
  documentSettingsEntryName,
  flowchartEntryName,
  MAX_ARCHIVE_ENTRIES,
  MAX_ARCHIVE_UNCOMPRESSED_BYTES,
  MAX_STANDARD_PATENT_ARCHIVE_BYTES,
  MAX_ASSET_ENTRY_BYTES,
  MAX_JSON_BYTES,
  MAX_MANIFEST_BYTES,
  originalEntryName,
  PatdocError,
  type PatdocManifest,
  type PatdocPayload,
  type PatentPatdocPayload,
  patentArchiveVersion,
  patentEntryName,
  previewEntryName,
} from "./patdoc-format.js";
import { portablePatdocPayload } from "./patdoc-transfer-scope.js";

const ZIP_EPOCH = new Date("1980-01-01T00:00:00.000Z");
type AssetDescriptor = StoredAsset["descriptor"];
type ArchiveOptions = {
  verifiedBackup?: boolean;
  loadAsset?(assetId: string): Promise<StoredAsset>;
  loadFlowchart?(projectId: string): Uint8Array | Promise<Uint8Array>;
};

function validateArchiveCapacity(
  manifestBytes: Uint8Array,
  jsonEntries: readonly Uint8Array[],
  assets: readonly AssetDescriptor[],
  sourceSizes: readonly number[],
  maximumBytes: number,
): void {
  const binarySizes = [
    ...assets.flatMap((asset) => [asset.byteLength, asset.previewByteLength]),
    ...sourceSizes,
  ];
  if (
    manifestBytes.byteLength > MAX_MANIFEST_BYTES ||
    jsonEntries.some((bytes) => bytes.byteLength > MAX_JSON_BYTES) ||
    assets.some(
      (asset) =>
        asset.byteLength > assetEntryByteLimit(originalEntryName(asset)) ||
        asset.previewByteLength > MAX_ASSET_ENTRY_BYTES,
    ) ||
    1 + jsonEntries.length + binarySizes.length > MAX_ARCHIVE_ENTRIES ||
    manifestBytes.byteLength +
      jsonEntries.reduce((sum, bytes) => sum + bytes.byteLength, 0) +
      binarySizes.reduce((sum, bytes) => sum + bytes, 0) >
      maximumBytes
  ) {
    throw new PatdocError(
      "PATDOC_CAPACITY_LIMIT",
      `文档内容超过归档安全容量（解压后 ${maximumBytes / 1024 / 1024} MiB）。未生成文件，请减少资源大小后重试。`,
    );
  }
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex").toUpperCase();
}

function jsonBytes(value: unknown): Buffer {
  return Buffer.from(`${JSON.stringify(value)}\n`, "utf8");
}

function fileReference(
  path: string,
  bytes: Uint8Array,
): {
  path: string;
  sha256: string;
  byteLength: number;
} {
  return { path, sha256: sha256(bytes), byteLength: bytes.byteLength };
}

function isPatentPatdocPayload(
  payload: PatdocPayload | PatentPatdocPayload,
): payload is PatentPatdocPayload {
  return "patent" in payload;
}

function validateAssets(
  assets: PatdocPayload["assets"],
  descriptors: PatdocPayload["document"]["assets"],
): void {
  const storedById = new Map(assets.map((asset) => [asset.descriptor.assetId, asset]));
  if (storedById.size !== assets.length || storedById.size !== descriptors.length) {
    throw new PatdocError("RESOURCE_MISMATCH", "资源列表与文档描述不一致。");
  }
  for (const descriptor of descriptors) {
    validateAsset(storedById.get(descriptor.assetId), descriptor);
  }
}

function validateAsset(
  stored: StoredAsset | undefined,
  descriptor: AssetDescriptor,
): asserts stored is StoredAsset {
  if (!stored || JSON.stringify(stored.descriptor) !== JSON.stringify(descriptor)) {
    throw new PatdocError("RESOURCE_MISMATCH", "资源描述与文档不一致。");
  }
  if (
    stored.original.byteLength !== descriptor.byteLength ||
    stored.preview.byteLength !== descriptor.previewByteLength ||
    sha256(stored.original) !== descriptor.sha256 ||
    sha256(stored.preview) !== descriptor.previewSha256
  ) {
    throw new PatdocError("RESOURCE_MISMATCH", "资源大小或哈希不一致。");
  }
}

function validatePayload(
  payload: PatentPatdocPayload,
  options?: ArchiveOptions,
): PatentPatdocPayload {
  const patent = CanonicalPatentSchema.parse(payload.patent);
  if (!options?.loadAsset) validateAssets(payload.assets, patent.assets);
  const flowcharts = payload.flowcharts ?? [];
  if (options?.loadFlowchart) return { patent, assets: payload.assets };
  const sourceByProjectId = new Map(
    flowcharts.map((flowchart) => [flowchart.projectId, flowchart]),
  );
  if (
    sourceByProjectId.size !== flowcharts.length ||
    sourceByProjectId.size !== patent.flowchartProjects.length
  ) {
    throw new PatdocError("RESOURCE_MISMATCH", "流程图源文件列表与专利描述不一致。");
  }
  for (const descriptor of patent.flowchartProjects) {
    const stored = sourceByProjectId.get(descriptor.projectId);
    if (
      !stored ||
      stored.source.byteLength > FLOWCHART_MAX_SOURCE_XML_BYTES ||
      sha256(stored.source) !== descriptor.sourceSha256
    ) {
      throw new PatdocError("RESOURCE_MISMATCH", "流程图源文件哈希与专利描述不一致。");
    }
  }
  return {
    patent,
    assets: payload.assets,
    flowcharts,
    ...(payload.snapshots === undefined ? {} : { snapshots: payload.snapshots }),
  };
}

const zipOptions = { mtime: ZIP_EPOCH, mode: 0o100600 };

function addLazy(
  zip: yazl.ZipFile,
  path: string,
  size: number,
  load: () => Promise<Uint8Array>,
): void {
  zip.addReadStreamLazy(path, { ...zipOptions, size }, (done) => {
    void load()
      .then((bytes) => done(null, Readable.from([bytes])))
      .catch((error: unknown) => {
        (zip.outputStream as Readable).destroy(
          error instanceof Error ? error : new Error(String(error)),
        );
      });
  });
}

function addAssets(
  zip: yazl.ZipFile,
  descriptors: readonly AssetDescriptor[],
  assets: readonly StoredAsset[],
  load?: ArchiveOptions["loadAsset"],
): void {
  if (!load) {
    for (const asset of assets) {
      zip.addBuffer(Buffer.from(asset.original), originalEntryName(asset.descriptor), zipOptions);
      zip.addBuffer(
        Buffer.from(asset.preview),
        previewEntryName(asset.descriptor.assetId),
        zipOptions,
      );
    }
    return;
  }
  for (const descriptor of descriptors) {
    // ZIP writes entries serially. Only the active asset is materialized,
    // and its original/preview are read and checked together exactly once.
    let preview: Uint8Array | undefined;
    addLazy(zip, originalEntryName(descriptor), descriptor.byteLength, async () => {
      const asset = await load(descriptor.assetId);
      validateAsset(asset, descriptor);
      preview = asset.preview;
      return asset.original;
    });
    addLazy(zip, previewEntryName(descriptor.assetId), descriptor.previewByteLength, async () => {
      if (!preview) throw new Error("缺少已核验的资源预览。");
      const bytes = preview;
      preview = undefined;
      return bytes;
    });
  }
}

function archiveAssets(descriptors: readonly AssetDescriptor[]) {
  return descriptors.map((asset) => ({
    assetId: asset.assetId,
    original: originalEntryName(asset),
    preview: previewEntryName(asset.assetId),
    originalSha256: asset.sha256,
    originalByteLength: asset.byteLength,
    previewSha256: asset.previewSha256,
    previewByteLength: asset.previewByteLength,
  }));
}

async function writeZip(path: string, add: (zip: yazl.ZipFile) => void): Promise<void> {
  const zip = new yazl.ZipFile();
  add(zip);
  const output = createWriteStream(path, { flags: "wx" });
  const stream = zip.outputStream as Readable;
  zip.on("error", (error) => stream.destroy(error));
  const writing = pipeline(stream, output);
  try {
    zip.end();
  } catch (error) {
    stream.destroy(error instanceof Error ? error : new Error(String(error)));
  }
  await writing;
}

function patentMetadata(patent: PatentPatdocPayload["patent"]): unknown {
  return {
    formatVersion: patentArchiveVersion(patent),
    canonicalPatentFormatVersion: patent.formatVersion,
    patentId: patent.patentId,
    name: patent.name,
    customer: patent.customer,
    patentType: patent.patentType,
    createdAt: patent.createdAt,
    modifiedAt: patent.modifiedAt,
    revision: patent.revision,
    activeBookKind: patent.activeBookKind,
    drawingBooksEnabled: patent.drawingBooksEnabled,
    books: patent.books.map((book) => ({
      bookId: book.bookId,
      kind: book.kind,
      editorState: book.editorState,
      localRevision: book.localRevision,
      persistedRevision: book.persistedRevision,
    })),
    auxiliaryDocuments: patent.auxiliaryDocuments,
    figures: patent.figures,
    abstractDrawingFigureId: patent.abstractDrawingFigureId,
    designPatent: patent.designPatent,
    assets: patent.assets,
    flowchartProjects: patent.flowchartProjects,
    drawingProjects: patent.drawingProjects,

    referenceMarks: patent.referenceMarks,
    referenceMarkSettings: patent.referenceMarkSettings,
  };
}

export async function writePatdoc(
  path: string,
  input: PatdocPayload | PatentPatdocPayload,
  archiveOptions?: ArchiveOptions,
): Promise<void> {
  if (!isPatentPatdocPayload(input)) {
    const documentResult = validateCanonicalDocument(input.document);
    if (!documentResult.ok) throw new PatdocError("INVALID_ARCHIVE", documentResult.error.message);
    const document = documentResult.value;
    if (document.assets.some((a) => a.kind === "drawing-tiles"))
      throw new PatdocError("RESOURCE_MISMATCH", "分块图纸只能保存于专利图纸工作稿。");
    const settings = JsonObjectSchema.parse(input.settings);
    const editorState = JsonObjectSchema.parse(input.editorState);
    if (!archiveOptions?.loadAsset) validateAssets(input.assets, document.assets);
    const assets = [...input.assets].sort((left, right) =>
      left.descriptor.assetId.localeCompare(right.descriptor.assetId),
    );
    const documentBytes = jsonBytes(document);
    const descriptors = [...document.assets].sort((a, b) => a.assetId.localeCompare(b.assetId));
    const settingsBytes = jsonBytes(settings);
    const editorStateBytes = jsonBytes(editorState);
    const manifest: DocumentPatdocManifest = {
      formatVersion: 9,
      kind: "document",
      documentId: document.documentId,
      document: fileReference(documentEntryName(), documentBytes),
      settings: fileReference(documentSettingsEntryName(), settingsBytes),
      editorState: fileReference(documentEditorStateEntryName(), editorStateBytes),
      assets: archiveAssets(descriptors),
    };
    const manifestBytes = jsonBytes(manifest);
    validateArchiveCapacity(
      manifestBytes,
      [documentBytes, settingsBytes, editorStateBytes],
      descriptors,
      [],
      256 * 1024 * 1024,
    );
    await writeZip(path, (zip) => {
      zip.addBuffer(manifestBytes, "manifest.json", zipOptions);
      zip.addBuffer(documentBytes, documentEntryName(), zipOptions);
      zip.addBuffer(settingsBytes, documentSettingsEntryName(), zipOptions);
      zip.addBuffer(editorStateBytes, documentEditorStateEntryName(), zipOptions);
      addAssets(zip, descriptors, assets, archiveOptions?.loadAsset);
    });
    return;
  }
  const payload = validatePayload(portablePatdocPayload(input), archiveOptions);
  const assets = [...payload.assets].sort((left, right) =>
    left.descriptor.assetId.localeCompare(right.descriptor.assetId),
  );
  const flowcharts = [...(payload.flowcharts ?? [])].sort((left, right) =>
    left.projectId.localeCompare(right.projectId),
  );
  const descriptors = [...payload.patent.assets].sort((a, b) => a.assetId.localeCompare(b.assetId));
  const loadFlowchart = archiveOptions?.loadFlowchart;
  const flowchartReferences: PatdocManifest["flowcharts"] = [];
  if (loadFlowchart) {
    for (const project of [...payload.patent.flowchartProjects].sort((a, b) =>
      a.projectId.localeCompare(b.projectId),
    )) {
      const source = await loadFlowchart(project.projectId);
      const reference = fileReference(flowchartEntryName(project.projectId), source);
      if (
        reference.byteLength > FLOWCHART_MAX_SOURCE_XML_BYTES ||
        reference.sha256 !== project.sourceSha256
      )
        throw new PatdocError("RESOURCE_MISMATCH", "流程图源文件哈希与专利描述不一致。");
      flowchartReferences.push({ projectId: project.projectId, ...reference });
    }
  } else {
    for (const flowchart of flowcharts)
      flowchartReferences.push({
        projectId: flowchart.projectId,
        ...fileReference(flowchartEntryName(flowchart.projectId), flowchart.source),
      });
  }
  const patentBytes = jsonBytes(patentMetadata(payload.patent));
  const bookFiles = PATENT_BOOK_ORDER.map((kind) => {
    const book = payload.patent.books.find((candidate) => candidate.kind === kind);
    if (!book) throw new PatdocError("INVALID_ARCHIVE", "专利五书不完整。");
    const path = bookEntryName(kind);
    const bytes = jsonBytes(book.document);
    return { kind, path, bytes };
  });

  const manifest: PatdocManifest = {
    formatVersion: patentArchiveVersion(payload.patent),
    patentId: payload.patent.patentId,
    revision: payload.patent.revision,
    patent: fileReference(patentEntryName(), patentBytes),
    books: bookFiles.map(({ kind, path, bytes }) => ({
      kind,
      ...fileReference(path, bytes),
    })),
    assets: archiveAssets(descriptors),
    flowcharts: flowchartReferences,
  };

  const manifestBytes = jsonBytes(manifest);
  const jsonEntries = [patentBytes, ...bookFiles.map((book) => book.bytes)];
  validateArchiveCapacity(
    manifestBytes,
    jsonEntries,
    descriptors,
    flowchartReferences.map((source) => source.byteLength),
    (archiveOptions?.verifiedBackup && payload.patent.patentType === "design") ||
      payload.patent.assets.some((a) => a.kind === "drawing-tiles")
      ? MAX_ARCHIVE_UNCOMPRESSED_BYTES
      : MAX_STANDARD_PATENT_ARCHIVE_BYTES,
  );
  await writeZip(path, (zip) => {
    zip.addBuffer(manifestBytes, "manifest.json", zipOptions);
    zip.addBuffer(patentBytes, patentEntryName(), zipOptions);
    for (const book of bookFiles) zip.addBuffer(book.bytes, book.path, zipOptions);
    addAssets(zip, descriptors, assets, archiveOptions?.loadAsset);
    if (loadFlowchart) {
      for (const ref of flowchartReferences)
        addLazy(zip, ref.path, ref.byteLength, async () => {
          const bytes = await loadFlowchart(ref.projectId);
          if (bytes.byteLength !== ref.byteLength || sha256(bytes) !== ref.sha256)
            throw new PatdocError("RESOURCE_MISMATCH", "归档期间流程图源文件发生变化。");
          return bytes;
        });
    } else {
      for (const flowchart of flowcharts)
        zip.addBuffer(
          Buffer.from(flowchart.source),
          flowchartEntryName(flowchart.projectId),
          zipOptions,
        );
    }
  });
}
