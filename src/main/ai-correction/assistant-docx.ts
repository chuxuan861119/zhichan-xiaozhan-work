import { DOMParser } from "@xmldom/xmldom";
import { readDocxPackageBuffer } from "../docx-import/docx-package-reader.js";

export async function extractAssistantDocx(data: Uint8Array) {
  const pkg = await readDocxPackageBuffer(data, "reference.docx");
  const part = pkg.parts.get("word/document.xml");
  if (pkg.findings.length || !part || part.length > 8 * 1024 * 1024)
    throw Error("文档包含不支持的内容或正文过大。");
  const xml = new TextDecoder("utf-8", { fatal: true }).decode(part);
  if (/<!DOCTYPE|<!ENTITY/iu.test(xml)) throw Error("不支持含外部定义的文档。");
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  const ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const text = Array.from(doc.getElementsByTagNameNS(ns, "p"), (p) =>
    Array.from(p.getElementsByTagNameNS(ns, "t"), (n) => n.textContent).join(""),
  )
    .join("\n")
    .trim();
  if (!text || text.length > 20000) throw Error("未提取到文字或超过 20000 字符，请选择较短材料。");
  return text;
}
