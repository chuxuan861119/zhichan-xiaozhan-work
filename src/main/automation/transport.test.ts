// @vitest-environment node
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { z } from "zod";
import { send } from "../../cli/client.js";
import { MAX_AUTOMATION_FRAME } from "../../shared/automation/protocol.js";
import { AutomationTransport, errorResponse } from "./transport.js";

const transports: AutomationTransport[] = [];
const roots: string[] = [];
afterEach(async () => {
  for (const transport of transports.splice(0)) await transport.close();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
async function transport(
  execute: () => Promise<unknown> = async () => ({ version: "test" }),
  responseSent?: () => void,
) {
  // macOS canonical temporary roots are long; leave room for the Unix socket name.
  const home = await mkdtemp(join(tmpdir(), "zt-"));
  roots.push(home);
  const server = new AutomationTransport(
    home,
    {
      instanceId: randomUUID(),
      libraryId: randomUUID(),
      protocolVersion: 2,
      version: "test",
      label: "isolated",
      pid: process.pid,
    },
    execute,
    undefined,
    responseSent,
  );
  transports.push(server);
  return server;
}
test("concurrent start calls share one listener and descriptor", async () => {
  const server = await transport();
  const results = await Promise.allSettled([server.start(), server.start()]);
  expect(results.map((result) => result.status)).toEqual(["fulfilled", "fulfilled"]);
  expect(
    (
      await send(
        server.descriptor!,
        "version",
        {},
        { clientProof: "a".repeat(64) },
        randomUUID(),
        1000,
      )
    ).ok,
  ).toBe(true);
});
test("serializes a valid response once before sending it", async () => {
  let serializations = 0;
  const server = await transport(async () => ({
    toJSON() {
      serializations += 1;
      return { text: "文档内容" };
    },
  }));
  await server.start();
  const descriptor = server.descriptor;
  if (!descriptor) throw new Error("Test transport failed to publish its descriptor");
  await expect(
    send(descriptor, "patent.read", {}, { clientProof: "a".repeat(64) }, randomUUID(), 2000),
  ).resolves.toMatchObject({ ok: true, value: { text: "文档内容" } });
  expect(serializations).toBe(1);
});

test("serialization failure keeps the operation uncertain and does not stop the listener", async () => {
  let calls = 0;
  let sent = 0;
  const server = await transport(
    async () => {
      calls += 1;
      return calls === 1 ? { nonSerializable: 1n } : { version: "test" };
    },
    () => {
      sent += 1;
    },
  );
  await server.start();
  const descriptor = server.descriptor;
  if (!descriptor) throw new Error("Test transport failed to publish its descriptor");
  const profile = { clientProof: "a".repeat(64) };
  await expect(
    send(descriptor, "change.apply", {}, profile, "original-write", 1500),
  ).rejects.toMatchObject({
    code: "CONNECTION_LOST",
    details: { requestId: "original-write", command: "change.apply" },
  });
  expect(sent).toBe(0);
  await expect(send(descriptor, "version", {}, profile, randomUUID(), 1500)).resolves.toMatchObject(
    {
      ok: true,
      value: { version: "test" },
    },
  );
  expect(calls).toBe(2);
});

test("a reply above the limit does not acknowledge a successful result", async () => {
  let sent = 0;
  const server = await transport(
    async () => ({ text: "x".repeat(MAX_AUTOMATION_FRAME) }),
    () => {
      sent += 1;
    },
  );
  await server.start();
  const descriptor = server.descriptor;
  if (!descriptor) throw new Error("Test transport failed to publish its descriptor");
  await expect(
    send(descriptor, "patent.read", {}, { clientProof: "a".repeat(64) }, randomUUID(), 2000),
  ).resolves.toMatchObject({ ok: false, error: { code: "RESULT_TOO_LARGE" } });
  expect(sent).toBe(0);
});

test("large local requests and replies do not repeatedly concatenate earlier chunks", async () => {
  const { vi } = await import("vitest");
  const text = "x".repeat(8 * 1024 * 1024);
  const server = await transport(async () => ({ text }));
  await server.start();
  const descriptor = server.descriptor;
  if (!descriptor) throw new Error("Test transport failed to publish its descriptor");
  const original = Buffer.concat;
  let copied = 0;
  const concat = vi.spyOn(Buffer, "concat").mockImplementation((list, length) => {
    const bytes = length ?? list.reduce((total, part) => total + part.length, 0);
    if (bytes >= 64 * 1024) copied += bytes;
    return original(list, length);
  });
  try {
    const result = await send(
      descriptor,
      "patent.read",
      { text },
      { clientProof: "a".repeat(64) },
      randomUUID(),
      8000,
    );
    expect(result.ok && (result.value as { text: string }).text === text).toBe(true);
  } finally {
    concat.mockRestore();
  }
  // Leave room for both directions and framing, not for copying every previous chunk.
  expect(copied).toBeLessThan(text.length * 10);
}, 15000);

test("validated frames stop the idle-input timer while an operation is executing", async () => {
  const { Socket } = await import("node:net");
  const { vi } = await import("vitest");
  const timeouts = vi.spyOn(Socket.prototype, "setTimeout");
  try {
    const server = await transport();
    await server.start();
    expect(
      (
        await send(
          server.descriptor!,
          "version",
          {},
          { clientProof: "a".repeat(64) },
          randomUUID(),
          1000,
        )
      ).ok,
    ).toBe(true);
    expect(timeouts.mock.calls.some(([timeout]) => timeout === 0)).toBe(true);
  } finally {
    timeouts.mockRestore();
  }
});

test("old protocol requests are rejected explicitly before the command executes", async () => {
  const { createConnection } = await import("node:net");
  const { vi } = await import("vitest");
  const execute = vi.fn(async () => ({}));
  const server = await transport(execute);
  await server.start();
  const descriptor = server.descriptor!;
  const response = await new Promise<{ error: { code: string } }>((resolve, reject) => {
    const socket = createConnection(descriptor.endpoint);
    let bytes = Buffer.alloc(0);
    socket.once("error", reject);
    socket.once("connect", () => {
      const body = Buffer.from(
        JSON.stringify({
          ...descriptor,
          protocolVersion: 1,
          command: "patent.create",
          requestId: "old-client",
          payload: {},
        }),
      );
      const header = Buffer.alloc(4);
      header.writeUInt32BE(body.length);
      socket.write(Buffer.concat([header, body]));
    });
    socket.on("data", (chunk) => {
      bytes = Buffer.concat([bytes, typeof chunk === "string" ? Buffer.from(chunk) : chunk]);
    });
    socket.once("end", () => resolve(JSON.parse(bytes.subarray(4).toString("utf8"))));
  });
  expect(response.error.code).toBe("PROTOCOL_MISMATCH");
  expect(execute).not.toHaveBeenCalled();
});

test("a restart handoff runs after the successful response and can close the transport without losing it", async () => {
  const home = await mkdtemp(join(tmpdir(), "zxw-handoff-"));
  roots.push(home);
  let sent = 0;
  const server = new AutomationTransport(
    home,
    {
      instanceId: randomUUID(),
      libraryId: randomUUID(),
      protocolVersion: 2,
      version: "test",
      label: "test",
      pid: process.pid,
    },
    async () => ({ phase: "scheduled" }),
    undefined,
    () => {
      sent++;
      void server.close();
    },
  );
  transports.push(server);
  await server.start();
  const response = await send(
    server.descriptor!,
    "version",
    {},
    { clientProof: "a".repeat(64) },
    randomUUID(),
    1000,
  );
  expect(response).toMatchObject({ ok: true, value: { phase: "scheduled" } });
  // Windows pipes can deliver the response before the server's write callback runs.
  await expect.poll(() => sent).toBe(1);
});

test("invalid command payloads return actionable input errors without echoing values", () => {
  const error = z
    .object({ assetHandle: z.string().uuid() })
    .strict()
    .safeParse({ assetHandle: "private-value", patentId: "private-id" });
  if (error.success) throw Error("expected invalid fixture");
  const response = errorResponse(error.error);
  expect(response).toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
  expect(JSON.stringify(response)).not.toContain("private-value");
  expect(JSON.stringify(response)).not.toContain("private-id");
});
