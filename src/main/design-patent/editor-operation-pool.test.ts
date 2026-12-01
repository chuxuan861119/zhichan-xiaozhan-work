import { describe, expect, it, vi } from "vitest";
import { EditorOperationPool } from "./editor-operation-pool.js";

describe("main-process editor operation admission", () => {
  it("counts macOS file cache while preserving the pressure and reservation limits", () => {
    const mebibyte = 1024 ** 2;
    const memory = { total: 16 * 1024 ** 2, free: 400 * 1024, fileBacked: 1600 * 1024 };
    vi.stubGlobal("process", { platform: "darwin", getSystemMemoryInfo: () => memory });
    try {
      const pool = new EditorOperationPool();
      expect(pool.availableBytes).toBe((2000 - 512) * mebibyte);
      const release = pool.reserve(1024 * mebibyte);
      memory.fileBacked = 100 * 1024;
      expect(() => pool.reserve(1)).toThrow(/内存/);
      release();
      expect(pool.availableBytes).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it("shares reservations across jobs and releases idempotently", () => {
    const pool = new EditorOperationPool(() => ({ totalBytes: 10000, freeBytes: 9000 }), {
      limitBytes: 1000,
      spareBytes: 100,
    });
    const first = pool.reserve(600);
    expect(() => pool.reserve(500)).toThrow(/内存/);
    const second = pool.reserve(400);
    expect(pool.reservedBytes).toBe(1000);
    first();
    first();
    second();
    expect(pool.reservedBytes).toBe(0);
  });
  it("rechecks OS pressure before each new operation", () => {
    let freeBytes = 9000;
    const pool = new EditorOperationPool(() => ({ totalBytes: 10000, freeBytes }), {
      limitBytes: 1000,
      spareBytes: 100,
    });
    const release = pool.reserve(300);
    freeBytes = 500;
    expect(() => pool.reserve(200)).toThrow();
    release();
    expect(() => pool.reserve(200)).not.toThrow();
  });
  it("fails closed for unusable memory measurements", () => {
    const pool = new EditorOperationPool(() => ({ totalBytes: NaN, freeBytes: Infinity }));
    expect(() => pool.reserve(1)).toThrow();
    expect(pool.reservedBytes).toBe(0);
  });
});
