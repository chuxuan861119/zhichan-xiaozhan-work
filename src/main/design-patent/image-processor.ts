import sharp from "sharp";
import {
  type DesignPatentImageOperation,
  designWorkingScale,
  MAX_DESIGN_IMAGE_EDGE_PX,
  MAX_DESIGN_IMAGE_PIXELS,
  MAX_DESIGN_IMAGE_SOURCE_BYTES,
  MAX_DESIGN_IMAGE_SOURCE_EDGE_PX,
  MAX_DESIGN_IMAGE_SOURCE_PIXELS,
} from "../../shared/patent/design-patent.js";
import { MAX_IMAGE_DIMENSION } from "../assets/image-importer.js";
import { editorOperationPool } from "./editor-operation-pool.js";

export type ProcessedDesignImage = {
  workingScale?: number;
  bytes: Uint8Array;
  widthPx: number;
  heightPx: number;
  subjectBounds: { leftPx: number; topPx: number; widthPx: number; heightPx: number } | null;
};

/** Applies the saved edit recipe to an image copy; the source asset is never modified. */
export async function processDesignImage(
  source: Uint8Array,
  operations: readonly DesignPatentImageOperation[],
): Promise<ProcessedDesignImage> {
  const pipeline = await designImagePipeline(source, operations);
  const { data: bytes, info } = await pipeline.png().toBuffer({ resolveWithObject: true });
  assertSafeSourceDimensions(info.width, info.height);
  return {
    bytes,
    widthPx: info.width,
    heightPx: info.height,
    subjectBounds: await detectSubjectBounds(bytes),
  };
}

export async function renderDesignExportJpeg(
  source: Uint8Array,
  operations: readonly DesignPatentImageOperation[],
  signal?: AbortSignal,
): Promise<Buffer> {
  const pipeline = await designImagePipeline(source, operations, signal);
  signal?.throwIfAborted();
  return pipeline
    .flatten({ background: "#ffffff" })
    .jpeg({ quality: 100, chromaSubsampling: "4:4:4" })
    .toBuffer();
}

async function designImagePipeline(
  source: Uint8Array,
  operations: readonly DesignPatentImageOperation[],
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  if (source.byteLength > MAX_DESIGN_IMAGE_SOURCE_BYTES) {
    throw new Error("Design image source exceeds the safe byte limit.");
  }
  const input = sharp(source, { failOn: "error" });
  const metadata = await input.metadata();
  if (!metadata.width || !metadata.height) {
    throw new Error("Design image dimensions are unavailable.");
  }
  assertSafeSourceDimensions(metadata.width, metadata.height);
  let estimatedWidth = metadata.width;
  let estimatedHeight = metadata.height;
  let pipeline = operations.length ? input : input.autoOrient();
  for (const [index, operation] of operations.entries()) {
    signal?.throwIfAborted();
    if (operation.kind === "trim") {
      estimatedWidth = operation.width;
      estimatedHeight = operation.height;
      pipeline = pipeline.extract({
        left: operation.left,
        top: operation.top,
        width: operation.width,
        height: operation.height,
      });
    } else if (operation.kind === "rotate") {
      const radians = (operation.degrees * Math.PI) / 180;
      const width = Math.ceil(
        Math.abs(estimatedWidth * Math.cos(radians)) +
          Math.abs(estimatedHeight * Math.sin(radians)),
      );
      const height = Math.ceil(
        Math.abs(estimatedWidth * Math.sin(radians)) +
          Math.abs(estimatedHeight * Math.cos(radians)),
      );
      estimatedWidth = width;
      estimatedHeight = height;
      pipeline = pipeline.rotate(operation.degrees, { background: "white" });
    } else if (operation.kind === "affine") {
      const width = Math.ceil(estimatedWidth + Math.abs(operation.xSkew) * estimatedHeight);
      const height = Math.ceil(estimatedHeight + Math.abs(operation.ySkew) * estimatedWidth);
      estimatedWidth = width;
      estimatedHeight = height;
      pipeline = pipeline.affine(
        [
          [1, operation.xSkew],
          [operation.ySkew, 1],
        ],
        { background: "white" },
      );
    } else {
      estimatedWidth = operation.width;
      estimatedHeight = operation.height;
      pipeline = pipeline.resize(operation.width, operation.height, {
        fit: operation.fit,
        background: "white",
      });
    }
    assertSafeProcessingDimensions(estimatedWidth, estimatedHeight);
    // Sharp may reorder operations or replace earlier transforms of the same kind.
    // Only lossless intermediates, and use their actual dimensions for the next step.
    if (index + 1 < operations.length) {
      const { data, info } = await pipeline.png().toBuffer({ resolveWithObject: true });
      assertSafeSourceDimensions(info.width, info.height);
      estimatedWidth = info.width;
      estimatedHeight = info.height;
      pipeline = sharp(data, { failOn: "error" });
    }
  }
  return pipeline;
}

function assertSafeSourceDimensions(width: number, height: number): void {
  if (
    width > MAX_DESIGN_IMAGE_SOURCE_EDGE_PX ||
    height > MAX_DESIGN_IMAGE_SOURCE_EDGE_PX ||
    width * height > MAX_DESIGN_IMAGE_SOURCE_PIXELS
  ) {
    throw new Error("Design image dimensions exceed the safe processing limit.");
  }
}

function assertSafeProcessingDimensions(width: number, height: number): void {
  assertSafeSourceDimensions(width, height);
}

async function detectSubjectBounds(
  bytes: Uint8Array,
  orient = false,
): Promise<{ leftPx: number; topPx: number; widthPx: number; heightPx: number } | null> {
  const input = sharp(bytes, { failOn: "error" });
  const metadata = await input.metadata();
  const { width, height } = orient ? metadata.autoOrient : metadata;
  if (!width || !height) return null;
  assertSafeSourceDimensions(width, height);
  const scale = Math.min(
    1,
    MAX_DESIGN_IMAGE_EDGE_PX / width,
    MAX_DESIGN_IMAGE_EDGE_PX / height,
    Math.sqrt(MAX_DESIGN_IMAGE_PIXELS / (width * height)),
  );
  const analysisWidth = Math.max(1, Math.floor(width * scale));
  const analysisHeight = Math.max(1, Math.floor(height * scale));
  const { data, info } = await (orient ? input.autoOrient() : input)
    .resize(analysisWidth, analysisHeight, { fit: "fill" })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  let left = info.width;
  let top = info.height;
  let right = -1;
  let bottom = -1;
  for (let y = 0; y < info.height; y += 1) {
    if (y > 0 && y % 64 === 0) await new Promise<void>((resolve) => setImmediate(resolve));
    for (let x = 0; x < info.width; x += 1) {
      const offset = (y * info.width + x) * info.channels;
      const red = data[offset] ?? 255;
      const green = data[offset + 1] ?? 255;
      const blue = data[offset + 2] ?? 255;
      const alpha = data[offset + 3] ?? 255;
      if (alpha > 10 && (red < 245 || green < 245 || blue < 245)) {
        left = Math.min(left, x);
        top = Math.min(top, y);
        right = Math.max(right, x);
        bottom = Math.max(bottom, y);
      }
    }
  }
  if (right < left || bottom < top) return null;
  const scaleX = width / info.width;
  const scaleY = height / info.height;
  const sourceLeft = Math.floor(left * scaleX);
  const sourceTop = Math.floor(top * scaleY);
  const sourceRight = Math.min(width, Math.ceil((right + 1) * scaleX));
  const sourceBottom = Math.min(height, Math.ceil((bottom + 1) * scaleY));
  return {
    leftPx: sourceLeft,
    topPx: sourceTop,
    widthPx: sourceRight - sourceLeft,
    heightPx: sourceBottom - sourceTop,
  };
}

export async function analyzeDesignSource(
  source: Uint8Array,
  workingScale = 1,
): Promise<ProcessedDesignImage> {
  if (source.byteLength > MAX_DESIGN_IMAGE_SOURCE_BYTES)
    throw new Error("Design image source exceeds the safe byte limit.");
  const input = sharp(source, { failOn: "error", limitInputPixels: MAX_IMAGE_DIMENSION ** 2 });
  const { width, height } = (await input.metadata()).autoOrient;
  if (width > MAX_IMAGE_DIMENSION || height > MAX_IMAGE_DIMENSION)
    throw new Error("图片超过解码安全范围。");
  let scale = Math.min(workingScale, designWorkingScale(width, height));
  if (scale < 1) {
    const release = editorOperationPool.reserve(
      width * height * 4 + Math.ceil(width * height * scale * scale) * 12,
    );
    try {
      // Keep the external file untouched. Stage a lossless, orientation-normalized working copy.
      for (;;) {
        const { data, info } = await input
          .clone()
          .autoOrient()
          .resize(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)), {
            fit: "fill",
          })
          .png()
          .toBuffer({ resolveWithObject: true });
        if (data.length <= MAX_DESIGN_IMAGE_SOURCE_BYTES) {
          assertSafeSourceDimensions(info.width, info.height);
          return {
            bytes: data,
            workingScale: scale,
            widthPx: info.width,
            heightPx: info.height,
            subjectBounds: await detectSubjectBounds(data),
          };
        }
        scale *= 0.8;
      }
    } finally {
      release();
    }
  }
  return {
    bytes: new Uint8Array(),
    widthPx: width,
    heightPx: height,
    subjectBounds: await detectSubjectBounds(source, true),
  };
}
