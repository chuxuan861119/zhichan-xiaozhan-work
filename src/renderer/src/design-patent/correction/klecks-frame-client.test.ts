import { MessageChannel } from "node:worker_threads";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bindKlecksCommandPort } from "./klecks-command-port";
import { connectKlecksFrame } from "./klecks-frame-client";
import { bindKlecksProjectPort } from "./klecks-project-port";

afterEach(() => vi.unstubAllGlobals());
describe("editor parent frame client", () => {
  it("accepts bounded file drops only after handshake and rejects replayed payloads", async () => {
    vi.stubGlobal("MessageChannel", MessageChannel);
    let peer: import("node:worker_threads").MessagePort | undefined;
    const nonce = "d".repeat(64);
    const target = {
      postMessage(
        _data: unknown,
        _origin: string,
        ports: import("node:worker_threads").MessagePort[],
      ) {
        peer = ports[0];
        peer?.postMessage({ type: "klecks:ready", version: 1, nonce });
      },
    } as unknown as Window;
    const client = await connectKlecksFrame(target, "patent-app://editor", nonce);
    const files = vi.fn(),
      error = vi.fn();
    try {
      client.onFilesDropped!(files, error);
      const payload = {
        type: "klecks:files-dropped",
        version: 1,
        sequence: 1,
        target: { sessionId: "case", viewId: "front", generation: 1 },
        files: [{ name: "one.png", bytes: new Uint8Array([1]) }],
      };
      peer!.postMessage(payload);
      await vi.waitFor(() => expect(files).toHaveBeenCalledOnce());
      const [dropped, targetIdentity] = files.mock.calls[0]!;
      expect(dropped[0].name).toBe("one.png");
      expect([...dropped[0].bytes]).toEqual([1]);
      expect(targetIdentity).toEqual(payload.target);
      peer!.postMessage(payload);
      peer!.postMessage({
        ...payload,
        sequence: 2,
        files: [{ name: "bad", bytes: new Uint8Array() }],
      });
      peer!.postMessage({
        type: "klecks:files-dropped-error",
        version: 1,
        sequence: 3,
        message: "读取失败",
      });
      await vi.waitFor(() => expect(error).toHaveBeenCalledWith("读取失败"));
      expect(files).toHaveBeenCalledOnce();
    } finally {
      client.close();
      peer?.close();
    }
  });
  it("delivers authenticated save requests once and releases subscriptions on close", async () => {
    vi.stubGlobal("MessageChannel", MessageChannel);
    let peer: import("node:worker_threads").MessagePort | undefined;
    const nonce = "c".repeat(64),
      identity = { sessionId: "case", viewId: "front", generation: 1 };
    const target = {
      postMessage(
        _data: unknown,
        _origin: string,
        ports: import("node:worker_threads").MessagePort[],
      ) {
        peer = ports[0];
        peer?.postMessage({ type: "klecks:ready", version: 1, nonce });
      },
    } as unknown as Window;
    const client = await connectKlecksFrame(target, "http://127.0.0.1:5192", nonce),
      saved = vi.fn();
    try {
      const unsubscribe = client.onSaveRequested!(saved);
      peer!.postMessage({ type: "klecks:save-request", version: 1, sequence: 1, identity });
      await vi.waitFor(() => expect(saved).toHaveBeenCalledOnce());
      peer!.postMessage({ type: "klecks:save-request", version: 1, sequence: 1, identity });
      peer!.postMessage({
        type: "klecks:save-request",
        version: 1,
        sequence: 2,
        identity: { ...identity, generation: 0 },
      });
      unsubscribe();
      peer!.postMessage({ type: "klecks:save-request", version: 1, sequence: 3, identity });
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(saved).toHaveBeenCalledOnce();
    } finally {
      client.close();
      peer?.close();
    }
  });
  it("multiplexes project snapshots and commands on the same authenticated port", async () => {
    vi.stubGlobal("MessageChannel", MessageChannel);
    const nonce = "b".repeat(64);
    const identity = { sessionId: "case", viewId: "image", generation: 1 };
    let release: (() => void) | undefined;
    const confirmed = vi.fn(() => true);
    const target = {
      postMessage: (_data: unknown, _origin: string, ports: MessagePort[]) => {
        const port = ports[0];
        if (!port) throw new Error("missing port");
        const commands = bindKlecksCommandPort(
          port,
          () => identity,
          () => true,
        );
        const projects = bindKlecksProjectPort(port, {
          isCurrent: () => true,
          confirmSaved: confirmed,
          freeze: async () => ({
            project: { metadata: {}, psd: new Uint8Array(26), backings: [] },
            thumbnail: new Uint8Array([1]),
            token: Symbol(),
          }),
        });
        release = () => {
          projects();
          commands();
        };
        port.postMessage({ type: "klecks:ready", version: 1, nonce });
      },
    } as unknown as Window;
    const client = await connectKlecksFrame(target, "http://127.0.0.1:5192", nonce);
    try {
      const [code, frozen] = await Promise.all([
        client.send(identity, "undo"),
        client.projects.freeze(identity),
      ]);
      expect(code).toBe("ACCEPTED");
      expect(frozen.project.psd.byteLength).toBe(26);
      await expect(client.projects.confirmSaved(identity, frozen.ticket)).resolves.toBe(true);
      expect(confirmed).toHaveBeenCalledOnce();
    } finally {
      client.close();
      release?.();
    }
  });
  it("times out or aborts an unresponsive handshake and closes the channel", async () => {
    vi.stubGlobal("MessageChannel", MessageChannel);
    const target = { postMessage() {} } as unknown as Window;
    await expect(
      connectKlecksFrame(target, "http://127.0.0.1:5192", "a".repeat(64), { timeoutMs: 5 }),
    ).rejects.toThrow("超时");
    const controller = new AbortController();
    const pending = connectKlecksFrame(target, "http://127.0.0.1:5192", "a".repeat(64), {
      signal: controller.signal,
    });
    controller.abort();
    await expect(pending).rejects.toThrow("取消");
  });
  it("connects through a dedicated port, pairs replies and cancels outstanding requests on close", async () => {
    vi.stubGlobal("MessageChannel", MessageChannel);
    const nonce = "a".repeat(64);
    let peer: import("node:worker_threads").MessagePort | undefined;
    const target = {
      postMessage: (
        _data: unknown,
        _origin: string,
        ports: import("node:worker_threads").MessagePort[],
      ) => {
        peer = ports[0];
        peer?.postMessage({ type: "klecks:ready", version: 1, nonce });
        peer?.on("message", (value) => {
          if (value.sequence === 1)
            peer?.postMessage({ version: 1, sequence: 1, code: "ACCEPTED" });
        });
      },
    } as unknown as Window;
    const client = await connectKlecksFrame(target, "http://127.0.0.1:5192", nonce);
    const identity = { sessionId: "s", viewId: "v", generation: 1 };
    expect(await client.send(identity, "undo")).toBe("ACCEPTED");
    const pending = client.send(identity, "redo");
    client.close();
    await expect(pending).rejects.toThrow();
    peer?.close();
  });
  it("refuses wildcard origins and predictable invalid credentials", async () => {
    await expect(connectKlecksFrame(window, "*", "a".repeat(64))).rejects.toThrow();
    await expect(connectKlecksFrame(window, "http://127.0.0.1:5192", "short")).rejects.toThrow();
  });
});
