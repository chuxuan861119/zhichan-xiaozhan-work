import { Context } from "@deepseek-ai/cordis";
import Registry from "@deepseek-ai/dsh-agent";
import Loop from "@deepseek-ai/dsh-agent-loop";
import Basic from "@deepseek-ai/dsh-compaction-basic";
import Llm, { createUserMessage } from "@deepseek-ai/dsh-llm";
import { checkSessionLog } from "@deepseek-ai/dsh-session";
import { ArraySessionData, SessionDataService } from "@deepseek-ai/dsh-session-data";
import Projection from "@deepseek-ai/dsh-session-projection";
import Store from "@deepseek-ai/dsh-session-store";
import Prompt from "@deepseek-ai/dsh-system-prompt";
import Meter from "@deepseek-ai/dsh-token-meter";
import * as Native from "@deepseek-ai/dsh-tool-registry-native";
import Tools, { defineTool } from "@deepseek-ai/dsh-tools";
import { workspace } from "./workspace.mjs";

class Memory extends SessionDataService {
  async createData(header, { seed, inheritedEventCount, signal }) {
    signal?.throwIfAborted();
    if (seed || inheritedEventCount) throw Error("No imported history");
    return new ArraySessionData(checkSessionLog(header.id, header, [], 0, "detached"), this);
  }
  async open() {
    throw Error("No disk restore");
  }
}

export async function run(snapshot, adapter, scenario, acp = false, options = {}) {
  const ctx = new Context();
  const ticket = new AbortController();
  const call = typeof snapshot === "function" ? snapshot : workspace(snapshot, ticket.signal);
  const tools = [];
  let handle;
  try {
    for (const plugin of [
      Memory,
      Store,
      Projection,
      Prompt,
      Tools,
      Native,
      Llm,
      Registry,
      Meter,
      Loop,
    ])
      await ctx.plugin(plugin);
    await ctx.plugin(
      Basic,
      options.limit
        ? { headroomTokens: 4096, retainTokens: 2048 }
        : { headroomTokens: 1024, retainTokens: 128 },
    );
    ctx.llm.registerAdapter(["offline"], adapter);
    const id = { type: "number", required: true };
    for (const [name, parameters] of Object.entries({
      list: {},
      search: { query: { type: "string", required: true }, offset: { type: "number" } },
      read: { document: id, block: id },
      ...(options.edit ? { propose_edits: { updates: { type: "json", required: true } } } : {}),
    })) {
      ctx.tools.register(
        defineTool({
          name,
          description: {
            list: "列出本专利文档",
            search: "按字面查找段落",
            read: "读取指定段落",
            propose_edits: "暂存候选修订",
          }[name],
          parameters,
          output: { schema: { type: "string" }, render: (_, text) => [{ type: "text", text }] },
          async execute(args, exec) {
            exec.signal.throwIfAborted();
            const value = await call(name, args);
            tools.push(name);
            return JSON.stringify(value);
          },
        }),
      );
    }
    if (acp) return await scenario({ ctx, tools });
    const agentOptions = {
      provider: "offline",
      model: options.model || "fixture",
      maxTokens: options.maxTokens ?? 512,
    };
    if (options.checkpoint) {
      const { header, events } = options.checkpoint;
      const data = new ArraySessionData(
        checkSessionLog(header.id, header, events, 0, "detached"),
        ctx.sessionData,
      );
      handle = await ctx.agents.createFromData(data, { mode: "restore", agentOptions });
    } else {
      handle = await ctx.agents.create({ sessionId: crypto.randomUUID(), agentOptions });
    }
    const { agent } = handle;
    const ask = async (text) => {
      ticket.signal.throwIfAborted();
      agent.followup(
        createUserMessage({ source: { kind: "user" }, content: [{ type: "text", text }] }),
      );
      await agent.whenIdle();
    };
    const cancel = () => {
      ticket.abort();
      agent.cancel({ kind: "user" });
    };
    return await scenario({
      agent,
      ask,
      cancel,
      tools,
      measure: () => ctx.tokenMeter.measure(agent.session).totalTokens,
      compact: () => ctx.compaction.compactNow(agent, ticket.signal),
    });
  } finally {
    ticket.abort();
    try {
      await handle?.dispose();
    } finally {
      await ctx.fiber.dispose();
    }
  }
}
