import net from "node:net";
import { createInterface } from "node:readline";

if (!process.permission || process.permission.has("fs.write") || process.permission.has("child"))
  throw Error("permissions");
const deny = () => {
  throw Error("offline");
};
net.Socket.prototype.connect = deny;
globalThis.fetch = deny;
const { LlmAdapter } = await import("@deepseek-ai/dsh-llm");
const { run } = await import("./runtime.mjs");
const input = createInterface({ input: process.stdin });
input.on("close", () => process.exit(1));
const lines = input[Symbol.asyncIterator]();
const send = (data) => process.stdout.write(`${JSON.stringify(data)}\n`);
async function receive() {
  return JSON.parse((await lines.next()).value);
}
// Serialize concurrent tool calls; one response belongs to exactly one request.
let queue = Promise.resolve();
function rpc(data) {
  queue = queue.then(() => {
    send(data);
    return receive();
  });
  return queue;
}
const { question, checkpoint, edit, limit, maxTokens, model } = await receive();
let reviewAgain = false;
class Remote extends LlmAdapter {
  async resolveModel(provider, model) {
    return {
      provider,
      id: model,
      name: model,
      context: { contextWindow: Math.max(16384, limit) },
      defaultMaxTokens: maxTokens,
    };
  }
  async *stream({ messages, purpose }) {
    const result = await rpc({ kind: "model", messages, summary: purpose === "compaction" });
    if (result.reviewAgain) reviewAgain = true;
    let index = 0;
    if (result.reasoning_content)
      yield { type: "reasoning-delta", index: index++, text: result.reasoning_content };
    if (result.content) yield { type: "text-delta", index: index++, text: result.content };
    for (const call of result.tool_calls ?? [])
      yield {
        type: "tool-call-delta",
        index: index++,
        id: call.id,
        name: call.function.name,
        argumentsDelta: call.function.arguments,
      };
    yield { type: "finish", reason: { kind: result.tool_calls?.length ? "tool-calls" : "stop" } };
  }
}
const saved = await run(
  (name, args) => rpc({ kind: "tool", name, args }),
  new Remote(),
  async ({ agent, ask, compact }) => {
    // The provider's token capacity and the user's HTTPS character ceiling are
    // independent. Compact the idle session while its prefix still fits.
    if (checkpoint && checkpoint.size + question.length > limit * 0.68) await compact();
    await ask(question);
    if (reviewAgain) {
      await ask(
        "系统复核：刚才的文字回复并未确认暂存提案。这不是新任务。只在用户明确要求修改、提案准确完整且没有撤回或疑问时调用 confirm_edits，否则直接文字说明，不确认。",
      );
    }
    return { header: agent.session.header, events: await agent.session.readEvents() };
  },
  false,
  { checkpoint, edit, limit, model, maxTokens },
);
const data = JSON.stringify(saved);
send({ kind: "idle", ...(data.length < 900000 ? { saved } : {}) });
