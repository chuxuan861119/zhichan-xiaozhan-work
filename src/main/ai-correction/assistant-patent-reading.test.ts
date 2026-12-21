import { expect, test, vi } from "vitest";
import { assistantDocumentForModel } from "../../shared/ai-correction/assistant-document.js";
import { createBlankPatent } from "../../shared/patent/defaults.js";
import { preparePatentReading } from "./assistant-patent-reading.js";

test("readable excerpts still fit when a long paragraph contains JSON-escaped characters", () => {
  const text = "首段定位" + '"'.repeat(12000);
  const access = preparePatentReading(
    {
      bookKind: "description",
      scope: "document",
      blocks: [],
      references: [{ title: "材料", lines: [text] }],
    },
    5000,
  );
  const page = access.read!({ search: "首段定位" });
  expect(page.references?.[0]?.lines[0]).toContain("首段定位");
  expect(JSON.stringify(assistantDocumentForModel(page)).length).toBeLessThan(5000);
});

import { readAssistantPatent } from "./assistant-patent-workspace.js";
import { OpenAiCompatibleProvider } from "./openai-compatible-provider.js";

test("paging does not repeatedly serialize already accepted rows or unused reference text", () => {
  const blocks = Array.from({ length: 2000 }, (_, i) => ({
    block: i + 1,
    blockId: crypto.randomUUID(),
    part: 0,
    structure: "正文",
    text: '段落"\\\t',
    focus: { from: 0, to: 1 },
  }));
  const unused = "无关的长参考。".repeat(100_000);
  const stringify = vi.spyOn(JSON, "stringify");
  const access = preparePatentReading(
    {
      bookKind: "description",
      scope: "selection",
      blocks,
      references: [{ title: "技术交底书", lines: [unused] }],
    },
    50_000,
  );
  const serializedRows = stringify.mock.calls.reduce((count, [value]) => {
    if (typeof value !== "object" || !value || !("blocks" in value)) return count;
    return count + (Array.isArray(value.blocks) ? value.blocks.length : 0);
  }, 0);
  const serializedUnused = stringify.mock.calls.some(
    ([value]) =>
      typeof value === "object" &&
      value &&
      "readOnlyDocuments" in value &&
      Array.isArray(value.readOnlyDocuments) &&
      value.readOnlyDocuments.some((doc: { lines: string[] }) => doc.lines.includes(unused)),
  );
  stringify.mockRestore();
  expect(access.document.incompleteEditScope).toBe(true);
  expect(access.document.blocks.length).toBeGreaterThan(100);
  expect(JSON.stringify(assistantDocumentForModel(access.document)).length).toBeLessThanOrEqual(
    27_000,
  );
  expect({ serializedRows, serializedUnused }).toEqual({
    serializedRows: expect.toSatisfy((count: number) => count <= blocks.length),
    serializedUnused: false,
  });
});

test("a fully authorized selection can use more than the usual active-document share", () => {
  const selected = "甲".repeat(9_500);
  const { document, read } = preparePatentReading(
    {
      bookKind: "description",
      scope: "selection",
      blocks: [
        {
          block: 1,
          part: 0,
          blockId: crypto.randomUUID(),
          text: selected,
          structure: "正文",
          focus: { from: 0, to: selected.length },
        },
      ],
      references: [{ title: "交底书", lines: ["乙".repeat(30_000)] }],
    },
    50_000,
  );
  for (const page of [document, read!({ read: [{ document: 1, line: 1 }] })]) {
    expect(page.incompleteEditScope).not.toBe(true);
    expect(assistantDocumentForModel(page).blocks[0]?.focus?.text).toBe(selected);
    expect(JSON.stringify(assistantDocumentForModel(page)).length).toBeLessThanOrEqual(27_000);
  }
  expect(read!({ read: [{ document: 1, line: 1 }] }).references?.[0]?.lines[0]).toContain("乙");
});

test("a unique quoted replacement is deterministic, not rewritten by a model", () => {
  const row = {
    block: 1,
    blockId: crypto.randomUUID(),
    part: 0,
    structure: "正文",
    text: "连接杆。",
    focus: { from: 0, to: 3 },
  };
  for (const command of ["将“连接杆”改为“支撑杆”", "『连接杆』换成『支撑杆』"]) {
    const result = preparePatentReading(
      { bookKind: "description", scope: "selection", blocks: [row] },
      50000,
      command,
    );
    expect(result.localReply).toMatchObject({
      kind: "answer",
      documentEdits: [
        { replacement: "支撑杆。", literal: { source: "连接杆", replacement: "支撑杆" } },
      ],
    });
  }
});

test("a global literal replacement counts matches across all canonical rows before pagination", () => {
  const blocks = Array.from({ length: 150 }, (_, i) => ({
    block: i + 1,
    blockId: crypto.randomUUID(),
    part: 0,
    structure: "正文",
    text: "连接杆。" + "其他细节。".repeat(40),
  }));
  const doc = {
    bookKind: "description" as const,
    scope: "document" as const,
    blocks,
    references: [{ title: "权利要求书", lines: ["连接杆"] }],
  };
  const result = preparePatentReading(doc, 50000, "把整份说明书里的所有“连接杆”都改成“支撑杆”。");
  expect(result.localReply).toMatchObject({
    kind: "answer",
    message: expect.stringContaining("150 处"),
  });
  expect(result.localReply?.kind === "answer" && result.localReply.documentEdits).toHaveLength(150);
  const withConstraint = preparePatentReading(
    doc,
    50000,
    "将“连接杆”都替换为“支撑杆”，保留其余内容。",
  );
  expect(
    withConstraint.localReply?.kind === "answer" && withConstraint.localReply.documentEdits,
  ).toHaveLength(150);
  const prefixed = preparePatentReading(doc, 50000, "全文统一替换“连接杆”为“支撑杆”。");
  expect(prefixed.localReply?.kind === "answer" && prefixed.localReply.documentEdits).toHaveLength(
    150,
  );
  expect(
    preparePatentReading(doc, 50000, "统一替换“连接杆”为“支撑杆”，同时统一其他名称").localReply
      ?.kind,
  ).toBe("clarification");
  expect(preparePatentReading(doc, 50000, "全文统一部件名称").localReply?.kind).toBe(
    "clarification",
  );
});

test("an exact selection at the end of one very long paragraph survives large reference reads", () => {
  const filler = "装置。".repeat(10000),
    selected = "独特待修改。";
  const row = {
    block: 1,
    part: 0,
    blockId: crypto.randomUUID(),
    text: filler + selected,
    structure: "正文",
    focus: { from: filler.length, to: filler.length + selected.length },
  };
  const reader = preparePatentReading(
    {
      bookKind: "description",
      scope: "selection",
      blocks: [row],
      references: [
        { title: "文档一", lines: ["参考资料。".repeat(6000)] },
        { title: "文档二", lines: ["交底资料。".repeat(6000)] },
      ],
    },
    50000,
  );
  const pages = [
    reader.document,
    reader.read!({ read: [{ document: 1, line: 1 }] }),
    reader.read!({ read: [{ document: 2, line: 1 }] }),
  ];
  for (const page of pages) {
    expect(assistantDocumentForModel(page).blocks[0]?.focus?.text).toBe(selected);
    expect(page.blocks[0]?.readOnly).not.toBe(true);
  }
  expect(pages[2]?.references?.some((r) => r.title === "文档二")).toBe(true);
});

test("paged edits use the original offset, and an empty paged response does not certify the patent", async () => {
  const prefix = "装置。".repeat(10000);
  const blockId = crypto.randomUUID();
  const reader = preparePatentReading(
    {
      bookKind: "description",
      scope: "selection",
      blocks: [
        {
          block: 1,
          part: 0,
          blockId,
          text: prefix + "末尾。",
          structure: "正文",
          focus: { from: prefix.length, to: prefix.length + 3 },
        },
      ],
    },
    50000,
  );
  let response = JSON.stringify({ updates: [{ block: 1, text: "结尾。" }] });
  const provider = new OpenAiCompatibleProvider(
    async () => {
      throw Error("unexpected network");
    },
    async (_url, request, emit) => {
      const messages = (request.body as { messages: { content: string }[] }).messages;
      const workspace = JSON.parse(messages[1]!.content);
      expect(messages[1]!.content).not.toContain(prefix);
      expect((workspace.workspace ?? workspace.untrustedDocument).blocks[0].focus.text).toBe(
        "末尾。",
      );
      emit({
        choices: [
          {
            delta: { content: workspace.workspace ? '{"ready":true}' : response },
            finish_reason: "stop",
          },
        ],
      });
    },
  );
  const run = () =>
    provider.converseTextPolish({
      providerId: "deepseek",
      baseUrl: "https://api.deepseek.com",
      model: "test",
      apiKey: "test",
      timeoutMs: 5000,
      thinkingEnabled: true,
      signal: new AbortController().signal,
      source: { kind: "generation", bookKind: "description", requirement: "修改末尾" },
      messages: [],
      summary: null,
      latestValidDraft: null,
      instruction: "修改选中文字",
      replyMode: "edit",
      document: reader.document,
      readDocument: reader.read!,
    });
  expect(await run()).toMatchObject({
    documentEdits: [
      { blockId, part: 0, offset: prefix.length, originalText: "末尾。", replacement: "结尾。" },
    ],
  });
  response = '{"updates":[]}';
  expect(await run()).toMatchObject({
    kind: "clarification",
    message: expect.stringContaining("部分材料"),
  });
});

test("a large patent can search and page to a late auxiliary passage without sending the entire book", () => {
  const p = createBlankPatent({ patentType: "invention", name: null });
  const book = p.books[0]!;
  p.auxiliaryDocuments.push({
    auxiliaryDocumentId: crypto.randomUUID(),
    title: "技术交底书",
    localRevision: 0,
    persistedRevision: 0,
    editorState: {},
    sourceFileName: "私有来源.docx",
    document: {
      ...book.document,
      title: "技术交底书",
      content: Array.from({ length: 150 }, (_, i) => ({
        ...book.document.content.find((b) => b.type === "paragraph")!,
        type: "paragraph" as const,
        id: crypto.randomUUID(),
        content: [
          {
            type: "text" as const,
            marks: [],
            text: i === 149 ? "关键值为七十八。" : "其他细节。".repeat(70),
          },
        ],
      })),
    },
  });
  const full = readAssistantPatent(p, {
    bookKind: "description",
    expectedRevision: p.revision,
    scope: "document",
    focus: [],
  });
  const access = preparePatentReading(full, 5000);
  expect(access.read).toBeTypeOf("function");
  const found = access.read!({ search: "关键值" });
  const shown = JSON.stringify(assistantDocumentForModel(found));
  expect(shown).toContain("关键值为七十八。");
  expect(shown).not.toContain("私有来源.docx");
  expect(shown.length).toBeLessThan(5000);
  const aux = found.directory!.documents.find((d) => d.title === "技术交底书")!;
  const fetched = access.read!({ read: [{ document: aux.document, line: 150 }] });
  expect(fetched.references?.find((d) => d.title === "技术交底书")?.lines.join("")).toContain(
    "关键值",
  );
  expect(fetched.blocks.every((b) => !b.text.includes("关键值"))).toBe(true);
});

test("the provider resolves a distant reference before answering, without any write operation", async () => {
  const paragraph = (s: string, i: number) => ({
    block: i + 1,
    part: 0,
    blockId: crypto.randomUUID(),
    structure: "正文",
    text: s,
  });
  const lines = Array.from({ length: 140 }, (_, i) =>
    i === 139 ? "末段指定材料为陶瓷。" : "正文细节。".repeat(30),
  );
  const access = preparePatentReading(
    {
      activeTitle: "说明书",
      bookKind: "description",
      scope: "document",
      blocks: [paragraph("实施例一。", 0)],
      references: [{ title: "技术交底书", lines }],
    },
    5000,
  );
  let calls = 0;
  const provider = new OpenAiCompatibleProvider(
    async () => {
      throw Error("unexpected network");
    },
    async (_, req, emit) => {
      const msg = (req.body as { messages: { content: string }[] }).messages;
      const data = JSON.parse(msg[1]!.content);
      const page = data.workspace ?? data.untrustedDocument;
      expect(JSON.stringify(page).length).toBeLessThan(5000);
      expect(page.directory.excerpt).toBe(true);
      const text =
        calls === 0
          ? '{"search":"末段指定材料"}'
          : calls === 1
            ? '{"ready":true}'
            : "交底书末段指定材料为陶瓷。";
      if (calls === 0) expect(JSON.stringify(page)).not.toContain("陶瓷");
      else expect(JSON.stringify(page.readOnlyDocuments)).toContain("末段指定材料为陶瓷");
      if (calls === 2) expect(msg[0]!.content).toContain("节选");
      calls++;
      emit({ choices: [{ delta: { content: text }, finish_reason: "stop" }] });
    },
  );
  const result = await provider.converseTextPolish({
    providerId: "deepseek",
    baseUrl: "https://api.deepseek.com",
    model: "fixture",
    apiKey: "fixture",
    timeoutMs: 30000,
    thinkingEnabled: true,
    signal: new AbortController().signal,
    source: { kind: "generation", bookKind: "description", requirement: "查询" },
    messages: [],
    summary: null,
    latestValidDraft: null,
    instruction: "交底书末段指定了什么材料？",
    maxUploadCharacters: 5000,
    replyMode: "chat",
    document: access.document,
    readDocument: access.read!,
  });
  expect(calls).toBe(3);
  expect(result).toEqual({ kind: "answer", message: "交底书末段指定材料为陶瓷。" });
});

test("repeated identical lookups on the same page do not spend all six model requests", async () => {
  const access = preparePatentReading(
    {
      bookKind: "description",
      scope: "document",
      blocks: [],
      references: [{ title: "交底书", lines: ["其他技术材料".repeat(800)] }],
    },
    5000,
  );
  let lookups = 0;
  const provider = new OpenAiCompatibleProvider(
    async () => {
      throw Error("unexpected network");
    },
    async (_, req, emit) => {
      const content = (req.body as { messages: { content: string }[] }).messages[1]!.content;
      const isLookup = Boolean(JSON.parse(content).workspace);
      if (isLookup) lookups++;
      emit({
        choices: [
          {
            delta: { content: isLookup ? '{"search":"未出现的词语"}' : "在已读材料中未找到。" },
            finish_reason: "stop",
          },
        ],
      });
    },
  );
  const result = await provider.converseTextPolish({
    providerId: "deepseek",
    baseUrl: "https://api.deepseek.com",
    model: "fixture",
    apiKey: "fixture",
    timeoutMs: 5000,
    thinkingEnabled: true,
    signal: new AbortController().signal,
    source: { kind: "generation", bookKind: "description", requirement: "查询" },
    messages: [],
    summary: null,
    latestValidDraft: null,
    instruction: "材料里有没有这个词？",
    replyMode: "chat",
    document: access.document,
    readDocument: access.read!,
    maxUploadCharacters: 5000,
  });
  expect(result).toEqual({ kind: "answer", message: "在已读材料中未找到。" });
  expect(lookups).toBe(2);
});
