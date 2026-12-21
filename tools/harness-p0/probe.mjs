import assert from "node:assert/strict";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";

let attempts = 0;
const deny = () => {
  attempts++;
  throw Error("Offline");
};
net.Socket.prototype.connect = deny;
globalThis.fetch = deny;
syncBuiltinESMExports();
assert.ok(
  process.permission && !process.permission.has("fs.write") && !process.permission.has("child"),
);
const { LlmAdapter } = await import("@deepseek-ai/dsh-llm");
const { run } = await import("./runtime.mjs");
const { transport, stdio } = await import("./acp.mjs");

const mode = process.argv[2];
const fixture = {
  activeTitle: "权利要求书",
  blocks: [{ text: "测试组件" }],
  customer: "PRIVATE_METADATA",
  references: [{ title: "说明书", lines: [...Array(2000).fill("合成段落"), "支架编号42。"] }],
};
const steps = [
  ["list", {}],
  ["search", { query: "支架" }],
  ["read", null],
];
let count = 0;
let phase = "read";
let continued = false;
let summaries = 0;
let seen = false;
let schema;
const started = Promise.withResolvers();
class Replay extends LlmAdapter {
  async listModels(provider) {
    return [await this.resolveModel(provider, "fixture")];
  }
  async resolveModel(provider, model) {
    return {
      provider,
      id: model,
      name: model,
      context: { contextWindow: 16384 },
      defaultMaxTokens: 512,
    };
  }
  async *stream(options) {
    const { signal, messages } = options;
    if (mode === "crash") process.exit(73);
    if (options.purpose === "compaction") {
      summaries++;
      yield { type: "text-delta", index: 0, text: "SUMMARY42" };
      yield { type: "finish", reason: { kind: "stop" } };
      return;
    }
    schema = options.tools?.map((t) => t.name).sort();
    const serialized = JSON.stringify(messages);
    seen ||= serialized.includes("支架编号42。");
    assert.ok(!serialized.includes("PRIVATE_METADATA"));
    started.resolve(signal);
    if (mode === "cancel") {
      await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
      return;
    }
    if (++count > 16) throw Error("Request budget exceeded");
    const step = steps[count - 1];
    if (step) {
      const args = step[1] ?? JSON.parse(messages.at(-1).content[0].text)[0];
      yield {
        type: "tool-call-delta",
        index: 0,
        id: `call${count}`,
        name: step[0],
        argumentsDelta: JSON.stringify(args),
      };
    } else {
      if (phase === "follow") continued = JSON.stringify(messages).includes("SUMMARY42");
      yield { type: "reasoning-delta", index: 0, text: "PRIVATE_TRACE" };
      yield { type: "text-delta", index: 1, text: "已核对。" };
    }
    yield { type: "finish", reason: { kind: step ? "tool-calls" : "stop" } };
  }
}
async function scenario({ agent, ask, cancel, tools, compact, measure }) {
  if (mode === "guard") {
    assert.throws(() => new net.Socket().connect(1), /Offline/);
    assert.throws(() => fetch("https://example.invalid"), /Offline/);
    return { denied: true };
  }
  const done = ask("查找支架。");
  if (mode === "cancel") {
    const signal = await started.promise;
    cancel();
    await done;
    await assert.rejects(ask("late"));
    return { cancelled: signal.aborted && agent.status === "idle" };
  }
  await done;
  assert.ok(seen);
  assert.deepEqual(schema, ["list", "read", "search"]);
  assert.deepEqual(tools, ["list", "search", "read"]);
  if (mode === "pressure") {
    phase = "follow";
    const samples = [];
    for (let i = 0; i < 10 && !summaries; i++) {
      await ask("压力测试段落。".repeat(1100));
      samples.push(measure());
    }
    await ask("复核编号");
    return { automatic: summaries > 0 && continued, summaries, count, continued, samples };
  }
  await ask("继续。".repeat(500));
  const compacted = !!(await compact());
  phase = "follow";
  await ask("复核编号");
  return { tools, compacted, continued };
}
const driver = mode === "stdio" ? stdio : mode === "acp" ? transport : scenario;
const result = await run(fixture, new Replay(), driver, driver !== scenario);
assert.equal(attempts, mode === "guard" ? 2 : 0);
if (mode !== "stdio") console.log(JSON.stringify(result));
