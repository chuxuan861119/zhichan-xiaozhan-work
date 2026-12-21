import assert from "node:assert/strict";
import test from "node:test";
import { buildSync } from "esbuild";
import { workspace } from "./workspace.mjs";

test("real Work projection and existing paged reader agree on last auxiliary document hit", async () => {
  const bundle = buildSync({
    stdin: {
      resolveDir: process.cwd(),
      contents: `
      export {createBlankPatent} from '../../src/shared/patent/defaults.ts'
      export {readAssistantPatent} from '../../src/main/ai-correction/assistant-patent-workspace.ts'
      export {preparePatentReading} from '../../src/main/ai-correction/assistant-patent-reading.ts'
    `,
    },
    bundle: true,
    platform: "node",
    format: "esm",
    write: false,
    nodePaths: [`${process.cwd()}/node_modules`],
  });
  const code = Buffer.from(bundle.outputFiles[0].contents).toString("base64");
  const { createBlankPatent, readAssistantPatent, preparePatentReading } = await import(
    `data:text/javascript;base64,${code}`
  );
  const patent = createBlankPatent({ patentType: "invention", name: null });
  const book = patent.books[0];
  patent.auxiliaryDocuments.push({
    title: "技术交底书",
    auxiliaryDocumentId: crypto.randomUUID(),
    sourceFileName: "PRIVATE_METADATA",
    document: {
      ...book.document,
      content: Array.from({ length: 2001 }, (_, i) => ({
        ...book.document.content.find((b) => b.type === "paragraph"),
        type: "paragraph",
        id: crypto.randomUUID(),
        content: [
          { type: "text", marks: [], text: i === 2000 ? "支架编号42。" : "其他细节。".repeat(30) },
        ],
      })),
    },
  });
  const snapshot = readAssistantPatent(patent, {
    bookKind: "description",
    scope: "document",
    focus: [],
    expectedRevision: patent.revision,
  });
  const page = preparePatentReading(snapshot, 5000).read({ search: "支架编号" });
  assert.ok(JSON.stringify(page).includes("支架编号42"));
  assert.ok(!JSON.stringify(snapshot).includes("PRIVATE_METADATA"));
  const call = workspace(snapshot);
  const [hit] = call("search", { query: "支架编号" });
  assert.equal(hit.block, 2001);
  assert.equal(call("read", hit), "支架编号42。");
});
