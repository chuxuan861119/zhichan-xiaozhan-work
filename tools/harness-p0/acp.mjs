import assert from "node:assert/strict";
import { Service } from "@deepseek-ai/cordis";
import * as Acp from "@deepseek-ai/dsh-acp";

// Test-only: no backend. Unknown capabilities fail; do not expose resume/list.
class Denied extends Service {
  constructor(ctx) {
    super(ctx, "sessionPersistence");
  }
  async stat() {
    throw Error("No restore");
  }
  async list() {
    throw Error("No history");
  }
}

export async function stdio({ ctx }) {
  await ctx.plugin(Denied);
  await ctx.plugin(Acp, { provider: "offline", model: "fixture" });
  await new Promise((resolve) => process.stdin.once("end", resolve));
}

export async function transport({ ctx, tools }) {
  const requests = new TransformStream();
  const replies = new TransformStream();
  await ctx.plugin(Denied);
  // Use the official plugin's test stream override (not user-configurable).
  Acp.apply(ctx, {
    provider: "offline",
    model: "fixture",
    stream: { readable: requests.readable, writable: replies.writable },
  });
  const writer = requests.writable.getWriter();
  const reader = replies.readable.getReader();
  let id = 0;
  const updates = [];
  async function rpc(method, params) {
    await writer.write({ jsonrpc: "2.0", id: ++id, method, params });
    for (;;) {
      const { done, value } = await reader.read();
      assert.ok(!done);
      if (value.id === id) return value;
      updates.push(value);
    }
  }
  const hello = await rpc("initialize", { protocolVersion: 1, clientCapabilities: {} });
  assert.ok(hello.result?.protocolVersion);
  const session = await rpc("session/new", { cwd: process.cwd(), mcpServers: [] });
  assert.ok(session.result?.sessionId, JSON.stringify(session.error));
  const target = { sessionId: session.result.sessionId };
  const answer = await rpc("session/prompt", {
    ...target,
    prompt: [{ type: "text", text: "核对支架" }],
  });
  assert.equal(answer.result?.stopReason, "end_turn", JSON.stringify(answer.error));
  assert.ok(JSON.stringify(updates).includes("已核对"));
  assert.deepEqual(tools, ["list", "search", "read"]);
  const close = await rpc("session/close", target);
  assert.ok(!close.error);
  await writer.close();
  return { closed: ctx.agents.list().length === 0 };
}
