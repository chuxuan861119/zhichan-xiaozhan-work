import type { TemporaryRaster } from "../../../../shared/ipc/temporary-images";

export function isKlecksPdf(bytes: Uint8Array, name: string): boolean {
  return (
    /\.pdf$/i.test(name) ||
    /(?:^|[\r\n])%PDF-\d\.\d/.test(new TextDecoder().decode(bytes.subarray(0, 1024)))
  );
}

export async function openKlecksPdf(bytes: Uint8Array<ArrayBuffer>) {
  const pdf = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const assets = new URL("pdf-import/", document.baseURI);
  pdf.GlobalWorkerOptions.workerSrc = new URL("pdf.worker.min.mjs", assets).href;
  const binaryUrl = (folder: string) => new URL(`${folder}/`, assets).href;
  const task = pdf.getDocument({
    data: bytes,
    cMapUrl: binaryUrl("cmaps"),
    standardFontDataUrl: binaryUrl("standard_fonts"),
    iccUrl: binaryUrl("iccs"),
    wasmUrl: binaryUrl("wasm"),
    useWorkerFetch: false,
    stopAtErrors: true,
    canvasMaxAreaInBytes: 40_000_000 * 4,
  });
  const source = await task.promise.catch(async (error: unknown) => {
    await task.destroy();
    if (error instanceof pdf.PasswordException) {
      throw new Error("该 PDF 需要密码。请在本地解锁后再导入。");
    }
    throw new Error("无法打开 PDF，请确认文件完整且格式正确。");
  });

  return {
    pageCount: source.numPages,
    close: () => task.destroy(),
    async rasterize(pageNumber: number, density: number): Promise<TemporaryRaster> {
      const page = await source.getPage(pageNumber);
      const viewport = page.getViewport({ scale: density / 72 });
      const widthPx = Math.ceil(viewport.width);
      const heightPx = Math.ceil(viewport.height);
      if (
        !Number.isSafeInteger(widthPx) ||
        !Number.isSafeInteger(heightPx) ||
        widthPx < 1 ||
        heightPx < 1 ||
        widthPx > 10000 ||
        heightPx > 10000 ||
        widthPx * heightPx > 40_000_000
      ) {
        throw new Error("PDF 页面超出修图尺寸上限，请降低导入分辨率（PPI）后重试。");
      }
      const canvas = document.createElement("canvas");
      canvas.width = widthPx;
      canvas.height = heightPx;
      try {
        await page.render({ canvas, viewport, background: "#ffffff" }).promise;
        const png = await new Promise<Blob | null>((resolve) =>
          canvas.toBlob(resolve, "image/png"),
        );
        if (!png || png.size > 50 * 1024 ** 2) {
          throw new Error("PDF 页面转成图片后超过50 MiB或无法转换，请降低导入分辨率后重试。");
        }
        return {
          bytes: new Uint8Array(await png.arrayBuffer()),
          widthPx,
          heightPx,
          pageCount: source.numPages,
          page: pageNumber - 1,
          mediaType: "image/png",
        };
      } finally {
        canvas.width = canvas.height = 0;
      }
    },
  };
}
