import { describe, expect, it, vi } from "vitest";
import { createOwnedKlecksFrame } from "./klecks-owned-frame";

const mocked = vi.hoisted(() => ({ connect: vi.fn(), close: vi.fn() }));
vi.mock("./klecks-frame-client", () => ({
  createKlecksFrameNonce: () => "a".repeat(64),
  connectKlecksFrame: mocked.connect,
}));
const sessionId = "00000000-0000-4000-8000-000000000001";
const leaseId = "00000000-0000-4000-8000-000000000002";
function fixture() {
  const container = document.createElement("main");
  document.body.append(container);
  mocked.connect.mockReset().mockResolvedValue({ close: mocked.close });
  mocked.close.mockReset();
  const api = {
    acquireDesignEditorWorkspace: vi.fn(
      async (request: { sessionId: string; frameId: string }) => ({
        ok: true as const,
        value: { ...request, leaseId, limitBytes: 1024 ** 3 },
      }),
    ),
    releaseDesignEditorWorkspace: vi.fn(async () => ({
      ok: true as const,
      value: undefined,
    })),
  };
  return { container, api };
}
describe("case-owned editor frame lifecycle", () => {
  it("waits for a cancelled mount to return its lease before StrictMode remount acquires", async () => {
    const { container, api } = fixture();
    let acquired = false;
    api.acquireDesignEditorWorkspace.mockImplementation(async (request) => {
      if (acquired) throw new Error("lease still owned by cancelled mount");
      acquired = true;
      return {
        ok: true,
        value: { ...request, leaseId, limitBytes: 1024 ** 3 },
      };
    });
    api.releaseDesignEditorWorkspace.mockImplementation(async () => {
      acquired = false;
      return { ok: true, value: undefined };
    });
    const first = createOwnedKlecksFrame({
      container,
      api,
      sessionId,
      platform: "windows",
    });
    const cancelled = first.dispose();
    const second = createOwnedKlecksFrame({
      container: (() => {
        const replacement = document.createElement("main");
        container.append(replacement);
        return replacement;
      })(),
      api,
      sessionId,
      platform: "windows",
    });
    try {
      await cancelled;
      await vi.waitFor(() => expect(container.querySelector("iframe")).not.toBeNull());
      container.querySelector("iframe")!.dispatchEvent(new Event("load"));
      await expect(second.ready).resolves.toBeDefined();
      expect(api.acquireDesignEditorWorkspace).toHaveBeenCalledTimes(2);
    } finally {
      await second.dispose();
      container.remove();
    }
  });
  it("keeps a failed release retryable after connection failure", async () => {
    const { container, api } = fixture();
    mocked.connect.mockRejectedValueOnce(new Error("handshake failed"));
    api.releaseDesignEditorWorkspace.mockRejectedValueOnce(new Error("release failed"));
    const owner = createOwnedKlecksFrame({
      container,
      api,
      sessionId,
      platform: "windows",
    });
    try {
      await vi.waitFor(() => expect(container.querySelector("iframe")).not.toBeNull());
      container.querySelector("iframe")?.dispatchEvent(new Event("load"));
      await expect(owner.ready).rejects.toThrow(/重试/);
      expect(container.querySelector("iframe")).toBeNull();
      expect(api.releaseDesignEditorWorkspace).toHaveBeenCalledOnce();
      await owner.dispose();
      expect(api.releaseDesignEditorWorkspace).toHaveBeenCalledTimes(2);
    } finally {
      await owner.dispose();
      container.remove();
    }
  });
  it("applies the granted quota and removes the frame before releasing its credential", async () => {
    const { container, api } = fixture();
    const owner = createOwnedKlecksFrame({
      container,
      api,
      sessionId,
      platform: "windows",
    });
    try {
      await vi.waitFor(() => expect(container.querySelector("iframe")).not.toBeNull());
      const frame = container.querySelector("iframe");
      if (!frame) throw new Error("No frame");
      expect(new URL(frame.src).searchParams.get("budget")).toBe(String(1024 ** 3));
      frame.dispatchEvent(new Event("load"));
      await owner.ready;
      api.releaseDesignEditorWorkspace.mockImplementationOnce(async () => {
        expect(container.querySelector("iframe")).toBeNull();
        expect(mocked.close).toHaveBeenCalled();
        return { ok: true, value: undefined };
      });
      await owner.dispose();
      await owner.dispose();
      expect(api.releaseDesignEditorWorkspace).toHaveBeenCalledOnce();
    } finally {
      await owner.dispose();
      container.remove();
    }
  });
  it("does not create a late frame when cancelled during acquisition", async () => {
    const { container, api } = fixture();
    let finish: (() => void) | undefined;
    api.acquireDesignEditorWorkspace.mockImplementationOnce(
      (request) =>
        new Promise((resolve) => {
          finish = () =>
            resolve({
              ok: true,
              value: { ...request, leaseId, limitBytes: 1024 ** 3 },
            });
        }),
    );
    const owner = createOwnedKlecksFrame({
      container,
      api,
      sessionId,
      platform: "windows",
    });
    const disposed = owner.dispose();
    if (!finish) throw new Error("Acquisition not started");
    finish();
    await expect(owner.ready).rejects.toThrow();
    await disposed;
    expect(container.querySelector("iframe")).toBeNull();
    expect(mocked.connect).not.toHaveBeenCalled();
    expect(api.releaseDesignEditorWorkspace).toHaveBeenCalledOnce();
    container.remove();
  });
  it("refreshes a live frame with its lease identity and stops when disposed", async () => {
    const { container, api } = fixture();
    const memory = vi.fn();
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    mocked.connect.mockResolvedValueOnce({ close: mocked.close, updateAvailableMemory: memory });
    api.acquireDesignEditorWorkspace.mockImplementationOnce(async (request) => ({
      ok: true,
      value: { ...request, leaseId, limitBytes: 12 * 1024 ** 3, liveMemory: true },
    }));
    api.acquireDesignEditorWorkspace.mockImplementation(async (request) => ({
      ok: true,
      value: { ...request, leaseId, limitBytes: 0, liveMemory: true },
    }));
    const owner = createOwnedKlecksFrame({ container, api, sessionId, platform: "windows" });
    try {
      await vi.waitFor(() => expect(container.querySelector("iframe")).not.toBeNull());
      container.querySelector("iframe")?.dispatchEvent(new Event("load"));
      await owner.ready;
      expect(memory).toHaveBeenCalledWith(sessionId, 12 * 1024 ** 3);
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.waitFor(() => expect(memory).toHaveBeenLastCalledWith(sessionId, 0));
      expect(api.acquireDesignEditorWorkspace).toHaveBeenLastCalledWith(
        expect.objectContaining({ sessionId, leaseId }),
      );
      await owner.dispose();
      document.dispatchEvent(new Event("visibilitychange"));
      expect(api.acquireDesignEditorWorkspace).toHaveBeenCalledTimes(2);
    } finally {
      await owner.dispose();
      hidden.mockRestore();
      container.remove();
    }
  });
});
