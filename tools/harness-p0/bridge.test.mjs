import assert from "node:assert/strict";
import test from "node:test";
import { runHarnessTurn } from "./bridge.mjs";

const base = {
  node: process.execPath,
  dir: process.cwd(),
  signal: new AbortController().signal,
  timeoutMs: 8000,
  limit: 50000,
  question: "支架编号是多少？",
  history: [],
  snapshot: {
    activeTitle: "说明书",
    blocks: [{ text: "不要传我", path: "secret" }],
    references: [{ title: "交底书", lines: ["支架编号42。"] }],
  },
};
const stop = (content) => ({ choices: [{ finish_reason: "stop", message: { content } }] });
const call = (name, args) => ({
  choices: [
    {
      finish_reason: "tool_calls",
      message: {
        reasoning_content: "PRIVATE_TRACE",
        tool_calls: [
          {
            id: crypto.randomUUID(),
            type: "function",
            function: { name, arguments: JSON.stringify(args) },
          },
        ],
      },
    },
  ],
});
test("native resume keeps tool evidence but does not replay reasoning or duplicate the prior prompt", async () => {
  let checkpoint;
  let count = 0;
  await runHarnessTurn({
    ...base,
    onCheckpoint: (value) => {
      checkpoint = value;
    },
    request: async () => (count++ ? stop("查到了") : call("read", { document: 2, block: 1 })),
  });
  assert.ok(checkpoint);
  await runHarnessTurn({
    ...base,
    checkpoint,
    question: "再短点",
    request: async ({ messages }) => {
      assert.match(JSON.stringify(messages), /支架编号42/);
      assert.doesNotMatch(JSON.stringify(messages), /PRIVATE_TRACE/);
      assert.equal(messages.filter((m) => m.role === "user").length, 2);
      return stop("42");
    },
  });
});
test("proposals are reviewed through the native tool loop and require explicit confirmation", async () => {
  const requests = [];
  const updated = [{ document: 1, block: 1, original: "不要传我", text: "新词" }];
  const answer = await runHarnessTurn({
    ...base,
    propose: ({ updates }, read) => {
      assert.deepEqual(updates, updated);
      assert.ok(read.has(1));
    },
    request: async (body) => {
      const n = requests.push(body);
      if (n === 1) return call("read", { document: 1, block: 1 });
      if (n === 2) return call("propose_edits", { updates: updated });
      assert.match(body.messages.at(-1).content, /暂存/);
      return call("confirm_edits", { summary: "已复核" });
    },
  });
  assert.equal(answer, "已复核");
  assert.equal(requests.length, 3);
});
test("native compaction covers multi-turn pressure and preserves the next question", async () => {
  let checkpoint,
    summaries = 0;
  for (let i = 0; i < 6; i++) {
    const result = await runHarnessTurn({
      ...base,
      checkpoint,
      limit: 14000,
      question: "问题" + i,
      onCheckpoint(data) {
        checkpoint = data;
      },
      request: async (body) => {
        if (!body.tools) {
          summaries++;
          return stop("保留支架编号42");
        }
        assert.equal(body.messages.at(-1).content, "问题" + i);
        if (summaries) assert.match(JSON.stringify(body.messages), /保留支架编号42/);
        return stop("说明".repeat(1250));
      },
    });
    assert.equal(result.length, 2500);
  }
  assert.ok(summaries >= 1);
});
test("a new turn must reread the current document even with prior native evidence", async () => {
  let checkpoint;
  let n = 0;
  await runHarnessTurn({
    ...base,
    onCheckpoint: (value) => {
      checkpoint = value;
    },
    request: async () => (n++ ? stop("收到") : call("read", { document: 1, block: 1 })),
  });
  await assert.rejects(
    runHarnessTurn({
      ...base,
      checkpoint,
      propose: (_, read) => {
        if (!read.size) throw Error("unread");
      },
      request: async () => call("propose_edits", { updates: [] }),
    }),
    /unread/,
  );
});
test("a plain reply after staging gets one review step inside the agent, never implicit approval", async () => {
  let calls = 0;
  const result = await runHarnessTurn({
    ...base,
    propose: () => {},
    request: async ({ messages }) => {
      calls++;
      if (calls === 1) return call("propose_edits", { updates: [] });
      if (calls === 2) return stop("给出了建议");
      assert.match(messages.at(-1).content, /复核/);
      return call("confirm_edits", { summary: "复核完成" });
    },
  });
  assert.equal(result, "复核完成");
  assert.equal(calls, 3);
});
test("without confirmation a staged proposal cannot be published", async () => {
  let n = 0;
  await assert.rejects(
    runHarnessTurn({
      ...base,
      propose: () => {},
      request: async () => (n++ ? stop("取消") : call("propose_edits", { updates: [] })),
    }),
    /not confirmed/,
  );
});
test("identical empty searches stop the lookup loop with a bounded answer", async () => {
  let calls = 0;
  const answer = await runHarnessTurn({
    ...base,
    request: async (body) => {
      calls++;
      if (!body.tools) return stop("没找到");
      if (calls > 2) throw Error("repeated query");
      return call("search", { query: "不存在" });
    },
  });
  assert.equal(answer, "没找到");
  assert.equal(calls, 3);
});
test("host keeps document private; tool loop preserves DeepSeek reasoning, returns answer only", async () => {
  const requests = [];
  const reasoning = [];
  const answer = await runHarnessTurn({
    ...base,
    onReasoning: (t) => reasoning.push(t),
    request: async (body) => {
      requests.push(body);
      if (requests.length === 1)
        return {
          choices: [
            {
              finish_reason: "tool_calls",
              message: {
                reasoning_content: "核对",
                content: null,
                tool_calls: [
                  {
                    id: "r1",
                    type: "function",
                    function: { name: "read", arguments: '{"document":2,"block":1}' },
                  },
                ],
              },
            },
          ],
        };
      return { choices: [{ finish_reason: "stop", message: { content: "编号为42。" } }] };
    },
  });
  assert.equal(answer, "编号为42。");
  assert.deepEqual(reasoning, ["核对"]);
  assert.doesNotMatch(JSON.stringify(requests), /不要传我|secret/);
  assert.doesNotMatch(JSON.stringify(requests[0]), /编号42/);
  assert.equal(requests[1].messages.at(-2).reasoning_content, "核对");
  assert.equal(requests[1].messages.at(-1).tool_call_id, "r1");
  assert.deepEqual(JSON.parse(requests[1].messages.at(-1).content), {
    document: 2,
    block: 1,
    title: "交底书",
    text: "支架编号42。",
  });
  assert.deepEqual(requests[0].tools.map((t) => t.function.name).sort(), [
    "list",
    "read",
    "search",
  ]);
});
test("common terms page across documents through the real loop instead of aborting at 129 hits", async () => {
  const requests = [];
  const answer = await runHarnessTurn({
    ...base,
    snapshot: {
      ...base.snapshot,
      blocks: Array.from({ length: 128 }, () => ({ text: "支架" })),
    },
    request: async (body) => {
      const n = requests.push(body);
      if (n === 3) return { choices: [{ finish_reason: "stop", message: { content: "已查询" } }] };
      const args = n === 1 ? { query: "支架" } : { query: "支架", offset: 128 };
      return {
        choices: [
          {
            finish_reason: "tool_calls",
            message: {
              tool_calls: [
                {
                  id: "search" + n,
                  type: "function",
                  function: { name: "search", arguments: JSON.stringify(args) },
                },
              ],
            },
          },
        ],
      };
    },
  });
  assert.equal(answer, "已查询");
  const schema = requests[0].tools.find((t) => t.function.name === "search").function.parameters;
  assert.deepEqual(schema.required, ["query"]);
  assert.ok(schema.properties.offset);
  const first = JSON.parse(requests[1].messages.at(-1).content);
  assert.equal(first.hits.length, 128);
  assert.equal(first.nextOffset, 128);
  const last = JSON.parse(requests[2].messages.at(-1).content);
  assert.deepEqual(last, { hits: [{ document: 2, block: 1 }], nextOffset: null });
});

test("parallel reads use the workspace budget, never admit an oversized batch", async () => {
  const run = async (size) => {
    const blocks = Array.from({ length: size }, (_, i) => ({ text: "段落" + (i + 1) }));
    let calls = 0;
    return runHarnessTurn({
      ...base,
      snapshot: { activeTitle: "说明书", blocks },
      request: async ({ messages }) => {
        if (calls++) {
          const results = messages
            .filter((m) => m.role === "tool")
            .map((m) => JSON.parse(m.content));
          assert.equal(results.length, size);
          for (const { block, text } of results) assert.equal(text, "段落" + block);
          return { choices: [{ finish_reason: "stop", message: { content: "查阅完成" } }] };
        }
        return {
          choices: [
            {
              finish_reason: "tool_calls",
              message: {
                tool_calls: blocks.map((_, i) => ({
                  id: "r" + i,
                  type: "function",
                  function: {
                    name: "read",
                    arguments: JSON.stringify({ document: 1, block: i + 1 }),
                  },
                })),
              },
            },
          ],
        };
      },
    });
  };
  assert.equal(await run(11), "查阅完成");
  await assert.rejects(run(25), /budget/);
});

test("invalid, truncated and forbidden calls never produce an answer", async () => {
  for (const choice of [
    { finish_reason: "stop", message: { content: "" } },
    { finish_reason: "length", message: { content: "partial" } },
    {
      finish_reason: "tool_calls",
      message: {
        tool_calls: [{ id: "r1", type: "function", function: { name: "shell", arguments: "{}" } }],
      },
    },
  ]) {
    let calls = 0;
    await assert.rejects(
      runHarnessTurn({
        ...base,
        request: async () => {
          calls++;
          return { choices: [choice] };
        },
      }),
    );
    assert.equal(calls, 1);
  }
});
test("cancel in flight and enforce upload budget before dispatch", async () => {
  const c = new AbortController();
  await assert.rejects(
    runHarnessTurn({
      ...base,
      signal: c.signal,
      request: async () => {
        c.abort();
        return new Promise(() => {});
      },
    }),
  );
  assert.ok(c.signal.aborted);
  let sent = false;
  await assert.rejects(
    runHarnessTurn({
      ...base,
      limit: 10,
      request: async () => {
        sent = true;
      },
    }),
  );
  assert.equal(sent, false);
});
