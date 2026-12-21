// @vitest-environment node

import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { expect, it } from "vitest";
import { IPC_CHANNELS } from "../../shared/ipc/contract.js";
import { EditorOperationPool } from "./editor-operation-pool.js";
import { registerEditorWorkspaceResources } from "./editor-workspace-ipc.js";
import { EditorWorkspaceLeases } from "./editor-workspace-leases.js";

it("releases only the dead renderer owner on full reload or crash, not iframe or same-document navigation", () => {
  const pool = new EditorOperationPool(() => ({ totalBytes: 10000, freeBytes: 9000 }), {
    limitBytes: 1000,
    spareBytes: 0,
  });
  const leases = new EditorWorkspaceLeases(pool, { workspaceBytes: 400, headroomBytes: 100 });
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  registerEditorWorkspaceResources((channel, handler) => handlers.set(channel, handler), {
    leases,
    requireActive() {},
    failure: (error) => {
      throw error;
    },
  });
  const acquire = handlers.get(IPC_CHANNELS.assetsAcquireDesignEditorWorkspace)!;
  const a = new EventEmitter(),
    b = new EventEmitter(),
    sessionA = randomUUID();
  acquire({ sender: a }, { sessionId: sessionA, frameId: randomUUID(), scope: "application" });
  acquire({ sender: b }, { sessionId: randomUUID(), frameId: randomUUID(), scope: "application" });
  expect(pool.reservedBytes).toBe(800);
  a.emit("did-start-navigation", { isMainFrame: false, isSameDocument: false });
  a.emit("did-start-navigation", { isMainFrame: true, isSameDocument: true });
  expect(pool.reservedBytes).toBe(800);
  a.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
  expect(pool.reservedBytes).toBe(400);
  acquire({ sender: a }, { sessionId: sessionA, frameId: randomUUID(), scope: "application" });
  expect(pool.reservedBytes).toBe(800);
  a.emit("render-process-gone");
  expect(pool.reservedBytes).toBe(400);
  b.emit("destroyed");
  expect(pool.reservedBytes).toBe(0);
  leases.dispose();
});

it("refreshes memory for the authenticated shared frame after its first case closes", () => {
  const gib = 1024 ** 3;
  let freeBytes = 20 * gib;
  const leases = new EditorWorkspaceLeases(
    new EditorOperationPool(() => ({ totalBytes: 32 * gib, freeBytes })),
  );
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  let active = true;
  registerEditorWorkspaceResources((channel, handler) => handlers.set(channel, handler), {
    leases,
    requireActive() {
      if (!active) throw new Error("Closed case");
    },
    failure(error) {
      throw error;
    },
  });
  const acquire = handlers.get(IPC_CHANNELS.assetsAcquireDesignEditorWorkspace)!;
  const sender = new EventEmitter();
  const request = { sessionId: randomUUID(), frameId: randomUUID() };
  const acquired = acquire({ sender }, { ...request, scope: "application" }) as {
    value: { leaseId: string; limitBytes: number };
  };
  active = false;
  leases.releaseSession(request.sessionId);
  const refresh = { ...request, leaseId: acquired.value.leaseId };
  freeBytes = 3 * gib;
  expect(acquire({ sender }, refresh)).toMatchObject({
    ok: true,
    value: { limitBytes: 2.5 * gib },
  });
  expect(() => acquire({ sender: new EventEmitter() }, refresh)).toThrow();
  sender.emit("destroyed");
  expect(() => acquire({ sender }, refresh)).toThrow();
});
