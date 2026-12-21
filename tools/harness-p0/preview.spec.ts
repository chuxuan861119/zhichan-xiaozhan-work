// @vitest-environment node
import { resolve } from "node:path";
import { expect, test, vi } from "vitest";
import { createHarnessPreview } from "../../src/main/ai-correction/harness-preview.js";
import type { PostJson } from "../../src/main/ai-correction/openai-compatible-provider.js";

const runner = { node: process.execPath, dir: resolve("tools/harness-p0") };
const confirm = {
  choices: [
    {
      finish_reason: "tool_calls",
      message: {
        tool_calls: [
          {
            type: "function",
            id: "confirm",
            function: { name: "confirm_edits", arguments: '{"summary":"已复核"}' },
          },
        ],
      },
    },
  ],
};
const proposal = (updates: unknown[]) => ({
  choices: [
    {
      finish_reason: "tool_calls",
      message: {
        tool_calls: [
          {
            id: "submit",
            type: "function",
            function: { name: "propose_edits", arguments: JSON.stringify({ updates }) },
          },
        ],
      },
    },
  ],
});
test("edit tool stages only exact text read in this turn, preserving selection edges", async () => {
  const turn = fixture();
  const id = crypto.randomUUID();
  const post = vi
    .fn<PostJson>()
    .mockResolvedValueOnce({ ...tool, usage: { total_tokens: 81 } })
    .mockResolvedValueOnce({
      ...proposal([{ document: 1, block: 1, original: "编号88", text: "编号99" }]),
      usage: { total_tokens: 94 },
    })
    .mockResolvedValueOnce({ ...confirm, usage: { total_tokens: 37 } });
  const onUsage = vi.fn();
  const onActivity = vi.fn();
  const result = await createHarnessPreview(
    runner,
    post,
  )({
    ...turn,
    profile: { ...turn.profile, model: "deepseek-v4-pro", reasoningEffort: "max" },
    edit: true,
    onActivity,
    onUsage,
    snapshot: {
      ...turn.snapshot,
      scope: "selection",
      blocks: turn.snapshot.blocks.map((b) => ({ ...b, blockId: id, focus: { from: 2, to: 6 } })),
    },
  });
  expect(result).toMatchObject({
    kind: "answer",
    documentEdits: [
      {
        blockId: id,
        part: 0,
        originalText: "支架编号88。",
        replacement: "支架编号99。",
      },
    ],
  });
  expect(post.mock.calls.length).toBe(3);
  expect(onUsage).toHaveBeenLastCalledWith({ requests: 3, totalTokens: 212 });
  for (const [, request] of post.mock.calls) {
    expect(request.body).toMatchObject({ model: "deepseek-v4-pro", reasoning_effort: "max" });
  }
  expect(onActivity).toHaveBeenCalledWith(expect.stringContaining("说明书"));
  expect(onActivity).toHaveBeenCalledWith(expect.stringContaining("校验"));
}, 12000);
test.each(["unread", "mismatch", "cross", "duplicate", "readonly", "outside"])(
  "reject %s edit batch",
  async (mode) => {
    const turn = fixture();
    const row = {
      document: mode === "cross" ? 2 : 1,
      block: 1,
      original: mode === "mismatch" ? "旧原文" : "支架编号88。",
      text: "调整",
    };
    const post = vi.fn<PostJson>();
    if (mode !== "unread") post.mockResolvedValueOnce(tool);
    post.mockResolvedValueOnce(proposal(mode === "duplicate" ? [row, row] : [row]));
    await expect(
      createHarnessPreview(
        runner,
        post,
      )({
        ...turn,
        edit: true,
        snapshot: {
          ...turn.snapshot,
          scope: mode === "outside" ? "selection" : "document",
          blocks: turn.snapshot.blocks.map((b) => ({
            ...b,
            blockId: crypto.randomUUID(),
            ...(mode === "readonly" ? { readOnly: true as const } : {}),
          })),
        },
      }),
    ).rejects.toThrow();
  },
  12000,
);
test("a follow-up can recover from proposing before rereading the current text", async () => {
  const turn = fixture();
  const edit = proposal([
    { document: 1, block: 1, original: "支架编号88。", text: "支架编号99。" },
  ]);
  const post = vi
    .fn<PostJson>()
    .mockResolvedValueOnce(edit)
    .mockResolvedValueOnce(tool)
    .mockResolvedValueOnce(edit)
    .mockResolvedValueOnce(confirm);
  const result = await createHarnessPreview(
    runner,
    post,
  )({
    ...turn,
    edit: true,
    automatic: true,
    question: "顺一下，直接改",
    snapshot: {
      ...turn.snapshot,
      blocks: turn.snapshot.blocks.map((b) => ({ ...b, blockId: crypto.randomUUID() })),
    },
  });
  expect(JSON.stringify(post.mock.calls[1]?.[1].body.messages)).toContain("未暂存");
  expect(JSON.stringify(post.mock.calls[1]?.[1].body.tools)).not.toContain("confirm_edits");
  expect(result).toMatchObject({ documentEdits: [{ replacement: "支架编号99。" }] });
}, 12000);
test("a whole-document instruction cannot stage a partial read as a complete review", async () => {
  const turn = fixture();
  const post = vi
    .fn<PostJson>()
    .mockResolvedValueOnce(tool)
    .mockResolvedValueOnce(
      proposal([{ document: 1, block: 1, original: "支架编号88。", text: "支架编号99。" }]),
    )
    .mockResolvedValueOnce({
      choices: [{ finish_reason: "stop", message: { content: "未读完" } }],
    });
  await expect(
    createHarnessPreview(
      runner,
      post,
    )({
      ...turn,
      question: "请逐段修改全文的语病",
      edit: true,
      snapshot: {
        ...turn.snapshot,
        blocks: [1, 2].map((block) => ({
          ...turn.snapshot.blocks[0]!,
          blockId: crypto.randomUUID(),
          block,
        })),
      },
    }),
  ).rejects.toThrow("未读完");
}, 12000);

test("whole-document review can leave a read paragraph unchanged and ignore read-only objects", async () => {
  const turn = fixture();
  const calls = [1, 2].map((block) => ({
    id: "read-" + block,
    type: "function",
    function: { name: "read", arguments: JSON.stringify({ document: 1, block }) },
  }));
  const post = vi
    .fn<PostJson>()
    .mockResolvedValueOnce({
      choices: [{ finish_reason: "tool_calls", message: { tool_calls: calls } }],
    })
    .mockResolvedValueOnce(
      proposal([{ document: 1, block: 1, original: "支架编号88。", text: "支架编号99。" }]),
    );
  post.mockResolvedValueOnce(confirm);
  const answer = await createHarnessPreview(
    runner,
    post,
  )({
    ...turn,
    question: "请逐段修改全文的语病",
    edit: true,
    snapshot: {
      ...turn.snapshot,
      blocks: [1, 2, 3].map((block) => ({
        ...turn.snapshot.blocks[0]!,
        blockId: crypto.randomUUID(),
        block,
        ...(block === 3 ? { readOnly: true as const } : {}),
      })),
    },
  });
  expect(answer).toMatchObject({
    kind: "answer",
    documentEdits: [{ replacement: "支架编号99。" }],
  });
  expect(JSON.stringify(post.mock.calls[0]![1].body.messages)).toContain("[1,2]");
}, 12000);

test.each(["success", "invalid", "incomplete"])(
  "stage one validated whole-document result across batches: %s",
  async (mode) => {
    const turn = fixture();
    const blocks = Array.from({ length: 25 }, (_, i) => ({
      ...turn.snapshot.blocks[0]!,
      blockId: crypto.randomUUID(),
      block: i + 1,
    }));
    const visited: number[] = [];
    const post = vi.fn<PostJson>(async (_url, { body }) => {
      const messages = body.messages as { role: string; content: string }[];
      const { requiredReads } = JSON.parse(
        messages.findLast((m) => m.role === "user")!.content,
      ) as {
        requiredReads: number[];
      };
      if (messages.at(-1)!.role === "tool") {
        if (messages.at(-1)!.content.includes("已暂存")) return confirm;
        if (visited.length === 25 && mode === "incomplete")
          return { choices: [{ finish_reason: "stop", message: { content: "需要说明。" } }] };
        return proposal(
          requiredReads.map((block) => ({
            document: 1,
            block,
            original: mode === "invalid" && block === 25 ? "错误" : "支架编号88。",
            text: "修订" + block,
          })),
        );
      }
      visited.push(...requiredReads);
      return {
        choices: [
          {
            finish_reason: "tool_calls",
            message: {
              tool_calls: requiredReads.map((block) => ({
                id: "read-" + block,
                type: "function",
                function: { name: "read", arguments: JSON.stringify({ document: 1, block }) },
              })),
            },
          },
        ],
      };
    });
    const onActivity = vi.fn();
    const run = createHarnessPreview(
      runner,
      post,
    )({
      ...turn,
      edit: true,
      question: "全文逐段润色",
      onActivity,
      snapshot: { ...turn.snapshot, blocks },
    });
    if (mode === "success") {
      expect(await run).toMatchObject({
        kind: "answer",
        documentEdits: blocks.map((row) => ({
          blockId: row.blockId,
          replacement: "修订" + row.block,
        })),
      });
    } else await expect(run).rejects.toThrow(/第.*批.*未写入/);
    expect(onActivity).toHaveBeenCalledWith(expect.stringMatching(/第 1\/.+ 批/));
    expect(visited).toEqual(blocks.map((row) => row.block));
  },
  20000,
);

test("reject requests over the complete turn budget before the first upload", async () => {
  const turn = fixture();
  const post = vi.fn<PostJson>();
  await expect(
    createHarnessPreview(
      runner,
      post,
    )({
      ...turn,
      question: "全文逐段润色",
      edit: true,
      snapshot: {
        ...turn.snapshot,
        blocks: Array.from({ length: 501 }, (_, i) => ({
          ...turn.snapshot.blocks[0]!,
          blockId: crypto.randomUUID(),
          block: i + 1,
        })),
      },
    }),
  ).rejects.toThrow("分段");
  expect(post).not.toHaveBeenCalled();
});

test("reviewed carry-over is data, and the full outgoing body stays within the limit", async () => {
  const turn = {
    ...fixture(),
    continuation: { requirement: "保留铜材质", draft: "旧稿" },
  };
  const post = vi.fn<PostJson>().mockResolvedValue({
    choices: [{ finish_reason: "stop", message: { content: "已核对" } }],
  });
  const run = createHarnessPreview(runner, post);
  await run(turn);
  const body = post.mock.calls[0]![1].body;
  expect(JSON.stringify(body.messages)).toContain("保留铜材质");
  expect(JSON.stringify(body.messages)).toContain("旧稿");
  await expect(run({ ...turn, limit: JSON.stringify(body).length - 1 })).rejects.toThrow("上传");
  expect(post).toHaveBeenCalledTimes(1);
}, 12000);

function fixture() {
  return {
    signal: new AbortController().signal,
    remainingTime: () => 9000,
    limit: 50000,
    question: "查找支架",
    history: [],
    profile: {
      profileId: crypto.randomUUID(),
      model: "fixture",
      providerId: "deepseek" as const,
      displayName: "测试",
      baseUrl: "https://api.deepseek.com",
    },
    apiKey: "TEST_ONLY_CREDENTIAL",
    onReasoning: vi.fn(),
    checkRevision: vi.fn(),
    snapshot: {
      bookKind: "description" as const,
      scope: "document" as const,
      activeTitle: "说明书",
      blocks: [
        { block: 1, part: 0, structure: "正文", blockId: "NEVER_SEND", text: "支架编号88。" },
      ],
    },
  };
}
const tool = {
  choices: [
    {
      finish_reason: "tool_calls",
      message: {
        reasoning_content: "检查",
        tool_calls: [
          {
            type: "function",
            id: "lookup",
            function: { name: "read", arguments: '{"document":1,"block":1}' },
          },
        ],
      },
    },
  ],
};
test("preview uses guarded host post for every round and no credentials in model input", async () => {
  const turn = fixture();
  const post = vi
    .fn<PostJson>()
    .mockResolvedValueOnce(tool)
    .mockResolvedValueOnce({
      choices: [{ finish_reason: "stop", message: { content: "编号88" } }],
    });
  expect(await createHarnessPreview(runner, post)(turn)).toBe("编号88");
  expect(post).toHaveBeenCalledTimes(2);
  for (const [url, request] of post.mock.calls) {
    expect(url.href).toBe("https://api.deepseek.com/chat/completions");
    expect(request.authorization).toBe("Bearer TEST_ONLY_CREDENTIAL");
    expect(request.body.model).toBe("fixture");
    expect(JSON.stringify(request.body)).not.toMatch(/NEVER_SEND|TEST_ONLY_CREDENTIAL/);
  }
  expect(JSON.stringify(post.mock.calls[1]?.[1].body)).toContain("支架编号88");
}, 12000);
test("only the exact selection is included before tool reads", async () => {
  const turn = fixture();
  const post = vi.fn<PostJson>().mockResolvedValue({
    choices: [{ finish_reason: "stop", message: { content: "已核对" } }],
  });
  await createHarnessPreview(
    runner,
    post,
  )({
    ...turn,
    snapshot: {
      ...turn.snapshot,
      scope: "selection",
      blocks: turn.snapshot.blocks.map((b) => ({ ...b, focus: { from: 2, to: 6 } })),
    },
  });
  const input = JSON.stringify(post.mock.calls[0]?.[1].body.messages);
  expect(input).toContain("编号88");
  expect(input).not.toContain("支架编号88");
}, 12000);
test("no second dispatch after a revision conflict", async () => {
  const turn = fixture();
  const post = vi.fn<PostJson>(async () => {
    turn.checkRevision.mockImplementation(() => {
      throw Error("changed");
    });
    return tool;
  });
  await expect(createHarnessPreview(runner, post)(turn)).rejects.toThrow();
  expect(post).toHaveBeenCalledTimes(1);
}, 12000);
