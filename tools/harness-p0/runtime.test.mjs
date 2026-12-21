import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createInterface } from "node:readline";
import test from "node:test";
import { inject } from "@deepseek-ai/dsh-acp";

test("stock ACP requires persistence: excluded from memory runtime", () => {
  assert.ok(inject.includes("sessionPersistence"));
});
function run(mode, expected = 0) {
  const p = spawnSync(process.execPath, ["--permission", "--allow-fs-read=.", "probe.mjs", mode], {
    timeout: 12000,
    windowsHide: true,
    encoding: "utf8",
    env: {},
  });
  assert.equal(p.status, expected, p.stderr);
  assert.doesNotMatch(p.stdout + p.stderr, /PRIVATE_TRACE|PRIVATE_METADATA/);
  if (expected !== 0) return assert.equal(p.stdout, "");
  return JSON.parse(p.stdout);
}
test("native loop follows tools, compacts and continues without persistence", () => {
  const r = run("read");
  assert.deepEqual(r.tools, ["list", "search", "read"]);
  assert.equal(r.compacted, true);
  assert.equal(r.continued, true);
});
test("cancel interrupts model and disposes session", () => {
  assert.equal(run("cancel").cancelled, true);
});
test("automatic pressure triggers compaction and remains usable", () => {
  const r = run("pressure");
  assert.equal(r.automatic, true);
  assert.ok(r.samples.at(-1) < r.samples.at(-2));
});
test("stock ACP transport: volatile new, prompt, close only", () => {
  assert.equal(run("acp").closed, true);
});
test("crash never yields a result; next process starts clean", () => {
  run("crash", 73);
  assert.equal(run("read").continued, true);
});
test("child restrictions are active", () => {
  assert.equal(run("guard").denied, true);
});
test("private stdio ACP round trip and no session recovery", async () => {
  const child = spawn(
    process.execPath,
    ["--permission", "--allow-fs-read=.", "probe.mjs", "stdio"],
    { timeout: 10000, windowsHide: true, env: {} },
  );
  const exit = new Promise((resolve) => child.once("close", resolve));
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let errors = "";
  child.stderr.on("data", (chunk) => {
    errors += chunk;
  });
  let id = 0;
  const updates = [];
  async function rpc(method, params) {
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params, id: ++id })}\n`);
    while (true) {
      const { value, done } = await lines.next();
      assert.ok(!done, errors);
      const response = JSON.parse(value);
      if (response.id === id) return response;
      updates.push(response);
    }
  }
  try {
    assert.ok((await rpc("initialize", { protocolVersion: 1, clientCapabilities: {} })).result);
    const { result } = await rpc("session/new", { cwd: process.cwd(), mcpServers: [] });
    const target = { sessionId: result.sessionId };
    const answer = await rpc("session/prompt", {
      ...target,
      prompt: [{ type: "text", text: "查找支架" }],
    });
    assert.equal(answer.result?.stopReason, "end_turn");
    assert.ok(JSON.stringify(updates).includes("已核对"));
    assert.ok(!(await rpc("session/close", target)).error);
    assert.ok(
      (await rpc("session/resume", { ...target, cwd: process.cwd(), mcpServers: [] })).error,
    );
  } finally {
    child.stdin.end();
    assert.equal(await exit, 0, errors);
    assert.doesNotMatch(errors, /PRIVATE_TRACE|PRIVATE_METADATA/);
  }
});
