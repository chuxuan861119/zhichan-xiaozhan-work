import { describe, expect, it } from "vitest";
import { EditorOperationPool } from "./editor-operation-pool.js";
import { EditorWorkspaceLeases } from "./editor-workspace-leases.js";

it("keeps the shared application kernel lease when its first patent session closes", () => {
  const leases = new EditorWorkspaceLeases(
    new EditorOperationPool(() => ({ totalBytes: 8 * 1024 ** 3, freeBytes: 6 * 1024 ** 3 })),
  );
  const value = leases.acquire("shared-owner", "frame", true);
  leases.releaseSession("shared-owner");
  expect(leases.acquire("shared-owner", "frame", true)).toEqual(value);
  expect(leases.release("shared-owner", value.leaseId)).toBe(true);
  leases.dispose();
});

describe("case/frame owned editor resource leases", () => {
  it("tracks current available memory above the old fixed ceilings without reserving an idle frame", () => {
    const gib = 1024 ** 3;
    let freeBytes = 20 * gib;
    const pool = new EditorOperationPool(() => ({ totalBytes: 32 * gib, freeBytes }));
    const leases = new EditorWorkspaceLeases(pool);
    try {
      const lease = leases.acquire("case", "frame");
      expect(lease.limitBytes).toBe(19.5 * gib);
      expect(pool.reservedBytes).toBe(0);
      const release = pool.reserve(3 * gib);
      freeBytes = 6 * gib;
      expect(leases.refresh("case", "frame", lease.leaseId).limitBytes).toBe(2.5 * gib);
      release();
      freeBytes = gib / 4;
      expect(leases.refresh("case", "frame", lease.leaseId).limitBytes).toBe(0);
      expect(leases.release("case", lease.leaseId)).toBe(true);
      expect(() => leases.refresh("case", "frame", lease.leaseId)).toThrow();
    } finally {
      leases.dispose();
    }
  });
  it("grants a smaller usable quota while reserving room for saves", () => {
    const gib = 1024 ** 3;
    const pool = new EditorOperationPool(() => ({ totalBytes: 8 * gib, freeBytes: 6 * gib }), {
      limitBytes: 4 * gib,
      spareBytes: gib / 2,
    });
    const leases = new EditorWorkspaceLeases(pool, {
      workspaceBytes: 2 * gib,
      headroomBytes: gib / 2,
    });
    try {
      expect(leases.acquire("first", "first-frame").limitBytes).toBe(2 * gib);
      expect(leases.acquire("second", "second-frame").limitBytes).toBe(1.5 * gib);
      expect(() => leases.acquire("third", "third-frame")).toThrow();
      expect(pool.reservedBytes).toBe(3.5 * gib);
      const releaseSave = pool.reserve(400 * 1024 ** 2);
      releaseSave();
      expect(pool.reservedBytes).toBe(3.5 * gib);
    } finally {
      leases.dispose();
    }
    expect(pool.reservedBytes).toBe(0);
  });
  it("allows a usable quota under a simulated four-GiB system without resizing images", () => {
    const gib = 1024 ** 3;
    const pool = new EditorOperationPool(() => ({ totalBytes: 4 * gib, freeBytes: 2 * gib }));
    const leases = new EditorWorkspaceLeases(pool, {
      workspaceBytes: 2 * gib,
      headroomBytes: gib / 2,
    });
    try {
      expect(leases.acquire("case", "frame").limitBytes).toBe(gib);
    } finally {
      leases.dispose();
    }
    expect(pool.reservedBytes).toBe(0);
  });
  it("is idempotent for one frame and refuses competing frames without replacing state", () => {
    const pool = new EditorOperationPool(() => ({ totalBytes: 10000, freeBytes: 9000 }), {
      limitBytes: 1000,
      spareBytes: 0,
    });
    const leases = new EditorWorkspaceLeases(pool, { workspaceBytes: 400, headroomBytes: 100 });
    const a = leases.acquire("case-a", "frame-a");
    expect(leases.acquire("case-a", "frame-a")).toEqual(a);
    expect(() => leases.acquire("case-a", "frame-b")).toThrow();
    expect(pool.reservedBytes).toBe(400);
    const b = leases.acquire("case-b", "frame-b");
    expect(() => leases.acquire("case-c", "frame-c")).toThrow();
    expect(leases.release("case-b", a.leaseId)).toBe(false);
    expect(pool.reservedBytes).toBe(800);
    leases.release("case-b", b.leaseId);
    leases.dispose();
    expect(pool.reservedBytes).toBe(0);
  });
  it("old close tokens cannot release a replacement frame", () => {
    const pool = new EditorOperationPool(() => ({ totalBytes: 10000, freeBytes: 9000 }), {
      limitBytes: 1000,
      spareBytes: 0,
    });
    const leases = new EditorWorkspaceLeases(pool, { workspaceBytes: 400, headroomBytes: 100 });
    const old = leases.acquire("case", "old");
    leases.releaseSession("case");
    const fresh = leases.acquire("case", "fresh");
    expect(leases.release("case", old.leaseId)).toBe(false);
    expect(pool.reservedBytes).toBe(400);
    expect(leases.release("case", fresh.leaseId)).toBe(true);
    expect(pool.reservedBytes).toBe(0);
  });
});
