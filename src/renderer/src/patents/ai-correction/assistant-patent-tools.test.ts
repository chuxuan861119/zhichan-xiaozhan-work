import { expect, test } from "vitest";
import { createBlankPatent } from "../../../../shared/patent/defaults";
import { visiblePatentBookText } from "../../../../shared/patent/text";
import { buildTermEdits, findQuotedSources } from "./assistant-patent-tools";

function example() {
  const patent = createBlankPatent({ patentType: "invention", name: "定位机构" });
  for (const book of patent.books) {
    if (!["claims", "abstract", "description"].includes(book.kind)) continue;
    const p = book.document.content.find((x) => x.type === "paragraph")!;
    if (p.type !== "paragraph") throw Error("fixture");
    p.content = [{ type: "text", text: "安装架与" + book.kind, marks: [] }];
  }
  return patent;
}
test("plans atomic three-book review without changing stored originals", () => {
  const patent = example();
  const plan = buildTermEdits(patent, "安装架", "固定座");
  expect(plan.counts).toEqual({ claims: 1, abstract: 1, description: 1 });
  expect(plan.recordHistory).toBe(true);
  expect(
    visiblePatentBookText(plan.after.books.find((b) => b.kind === "claims")!.document),
  ).toContain("固定座");
  expect(JSON.stringify(plan.after)).toContain("ai-revision");
  expect(JSON.stringify(patent)).not.toContain("固定座");
  expect(() => buildTermEdits(plan.after, "固定座", "新件")).toThrow();
});
test("source links require a unique match, not guessed citations", () => {
  const patent = example();
  expect(findQuotedSources(patent, "根据“安装架与”以及“并不存在的文字”")).toHaveLength(0);
  expect(findQuotedSources(patent, "原文“安装架与claims”")).toMatchObject([
    { kind: "claims", text: "安装架与claims" },
  ]);
});
