import { Document, Packer, Paragraph } from "docx";
import { expect, test } from "vitest";
import { extractAssistantDocx } from "./assistant-docx.js";

test("local DOCX extracts body text only", async () => {
  const bytes = await Packer.toBuffer(
    new Document({
      creator: "隐私",
      sections: [{ children: [new Paragraph("第一段"), new Paragraph("第二段")] }],
    }),
  );
  expect(await extractAssistantDocx(bytes)).toBe("第一段\n第二段");
  await expect(extractAssistantDocx(new Uint8Array(5))).rejects.toThrow();
});
