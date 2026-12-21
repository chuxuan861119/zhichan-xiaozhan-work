import { deflateSync } from "node:zlib";

/** Encodes one RGB raster that covers the page, with no source metadata or active content. */
export function encodeTemporaryImagePdf(
  rgb: Buffer,
  width: number,
  height: number,
  density: number,
  maxBytes: number,
): Uint8Array {
  const pageWidth = (width * 72) / density;
  const pageHeight = (height * 72) / density;
  if (pageWidth > 14400 || pageHeight > 14400) {
    throw new Error("PDF 页面的实际尺寸过大，请提高分辨率（PPI）或缩小像素尺寸。");
  }
  const w = pageWidth.toFixed(4);
  const h = pageHeight.toFixed(4);
  const image = deflateSync(rgb);
  const content = `q\n${w} 0 0 ${h} 0 0 cm\n/Im0 Do\nQ\n`;
  const chunks: Buffer[] = [];
  const offsets: number[] = [];
  let length = 0;
  const append = (data: string | Buffer) => {
    const chunk = typeof data === "string" ? Buffer.from(data, "latin1") : data;
    length += chunk.byteLength;
    if (length > maxBytes) throw new Error("PDF 导出超过50 MiB，请缩小像素尺寸。");
    chunks.push(chunk);
  };
  const object = (definition: string, stream?: Buffer) => {
    offsets.push(length);
    append(`${offsets.length} 0 obj\n${definition}\n`);
    if (stream) {
      append("stream\n");
      append(stream);
      append("\nendstream\n");
    }
    append("endobj\n");
  };
  append("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");
  object("<< /Type /Catalog /Pages 2 0 R >>");
  object("<< /Type /Pages /Count 1 /Kids [3 0 R] >>");
  object(
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Contents 4 0 R /Resources << /XObject << /Im0 5 0 R >> >> >>`,
  );
  object(`<< /Length ${content.length} >>`, Buffer.from(content, "ascii"));
  object(
    `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${image.byteLength} >>`,
    image,
  );
  const crossReference = length;
  append(`xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n`);
  for (const offset of offsets) append(`${String(offset).padStart(10, "0")} 00000 n \n`);
  append(
    `trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R >>\nstartxref\n${crossReference}\n%%EOF\n`,
  );
  return Uint8Array.from(Buffer.concat(chunks, length));
}
