import { describe, expect, it, vi } from "vitest";
import type { AssetDescriptor } from "../../../../shared/document/model";
import type {
  AssetReferenceRequest,
  DesignEditorProjectData,
  DesignEditorSource,
  DesignImageProcessRequest,
} from "../../../../shared/ipc/contract";
import type { AppResult } from "../../../../shared/ipc/result";
import type { DesignPatentView } from "../../../../shared/patent/design-patent";
import { KlecksCaseDocuments } from "./klecks-case-documents";
import type { KlecksFrameClient } from "./klecks-frame-client";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const source: DesignEditorSource = {
  bytes: new Uint8Array(33),
  widthPx: 1,
  heightPx: 1,
  mediaType: "image/png",
  initializedFrom: "original",
  initialLayerKind: "regular",
};
const asset = (n: number): AssetDescriptor => ({
  assetId: id(n),
  kind: "image",
  originalName: `image-${n}.png`,
  mediaType: "image/png",
  extension: "png",
  byteLength: 33,
  sha256: "A".repeat(64),
  widthPx: 1,
  heightPx: 1,
  previewByteLength: 33,
  previewSha256: "B".repeat(64),
});
const view = (n: number): DesignPatentView => ({
  viewId: id(100 + n),
  kind: "front",
  label: `图片 ${n}`,
  assetId: id(n),
  expression: "line-drawing",
  subjectBounds: null,
  subjectBoundsSource: null,
  subjectBoundsConfirmed: false,
  assignmentStatus: "confirmed",
  assignmentEvidence: null,
  operations: [],
  note: null,
});
function fixture(
  chooseRecovery?: (
    view: DesignPatentView,
    signal: AbortSignal,
  ) => Promise<"recovery" | "saved" | "cancel">,
  enabled?: () => boolean,
) {
  const documents = {
    sync: vi.fn<KlecksFrameClient["documents"]["sync"]>(async () => true),
    activate: vi.fn(async () => true),
    openRaster: vi.fn<KlecksFrameClient["documents"]["openRaster"]>(async () => true),
    openProject: vi.fn(async () => true),
  };
  const prepareDesignEditorSource = vi.fn(
    async (_request: DesignImageProcessRequest): Promise<AppResult<DesignEditorSource>> => ({
      ok: true,
      value: source,
    }),
  );
  const readDesignEditorProject = vi.fn(
    async (_request: AssetReferenceRequest): Promise<AppResult<DesignEditorProjectData>> => ({
      ok: false,
      error: { code: "CORRUPT_FILE", message: "工程损坏" },
    }),
  );
  const controller = new KlecksCaseDocuments(id(500), {
    documents,
    assets: { prepareDesignEditorSource, readDesignEditorProject },
    ...(chooseRecovery ? { chooseRecovery } : {}),
    ...(enabled ? { enabled } : {}),
  });
  return { controller, documents, prepareDesignEditorSource, readDesignEditorProject };
}
describe("case-linked editor documents", () => {
  it("registers hidden-case documents without decoding or stealing the active editor", async () => {
    const f = fixture(undefined, () => false);
    await f.controller.reconcile([view(1)], [asset(1)]);
    expect(f.documents.sync).toHaveBeenCalledOnce();
    expect(f.documents.openRaster).not.toHaveBeenCalled();
    expect(f.prepareDesignEditorSource).not.toHaveBeenCalled();
    expect(f.controller.loadedIdentities()).toEqual([]);
    await f.controller.activate(view(1).viewId);
    expect(f.documents.openRaster).toHaveBeenCalledOnce();
    f.controller.dispose();
  });
  it("keeps loaded multi-image rasters and identities when renaming, reordering and appending", async () => {
    const f = fixture(),
      a = { ...view(1), kind: "multi-image" as const },
      b = { ...view(2), kind: "multi-image" as const };
    await f.controller.reconcile([a, b], [asset(1), asset(2)]);
    await f.controller.activate(b.viewId);
    const identity = f.controller.identity(b.viewId),
      loads = f.documents.openRaster.mock.calls.length;
    await f.controller.reconcile([{ ...b, label: "变化状态图" }, a], [asset(1), asset(2)]);
    expect(f.controller.snapshot().ids).toEqual([b.viewId, a.viewId]);
    expect(f.controller.identity(b.viewId)).toEqual(identity);
    expect(f.documents.openRaster).toHaveBeenCalledTimes(loads);
    expect(f.controller.snapshot().activeId).toBe(b.viewId);
    const c = { ...view(3), kind: "multi-image" as const };
    await f.controller.reconcile([b, a, c], [asset(1), asset(2), asset(3)]);
    expect(f.controller.snapshot().ids).toEqual([b.viewId, a.viewId, c.viewId]);
    expect(f.controller.snapshot().activeId).toBe(c.viewId);
    f.controller.dispose();
  });
  it("retains a temporary document and its active identity when the engine refuses removal", async () => {
    const f = fixture();
    const temporaryId = await f.controller.addTemporaryRaster("one.png", source);
    const identity = f.controller.identity(temporaryId);
    f.documents.sync.mockRejectedValueOnce(new Error("Finish or cancel the current gesture"));
    await expect(f.controller.removeTemporary(temporaryId)).rejects.toThrow("current gesture");
    expect(f.controller.temporaryDocuments()).toEqual([{ viewId: temporaryId, name: "one.png" }]);
    expect(f.controller.snapshot().activeId).toBe(temporaryId);
    expect(f.controller.identity(temporaryId)).toEqual(identity);
    expect(await f.controller.activate(temporaryId)).toBe(true);
    await f.controller.removeTemporary(temporaryId);
    expect(f.controller.temporaryDocuments()).toEqual([]);
  });

  it("does not forget a temporary document after an unacknowledged removal", async () => {
    const f = fixture();
    const temporaryId = await f.controller.addTemporaryRaster("one.png", source);
    f.documents.sync.mockResolvedValueOnce(false);
    await expect(f.controller.removeTemporary(temporaryId)).rejects.toThrow();
    expect(f.controller.isTemporary(temporaryId)).toBe(true);
  });

  it("opens normalized PSD projects without case reads and preserves them across case reconciliation", async () => {
    const f = fixture();
    const project = {
      metadata: {
        projectId: { value: "temporary" },
        size: { width: 1, height: 1 },
        selection: {},
        activeLayerId: "one",
        layers: [
          {
            id: "one",
            properties: {
              index: 0,
              name: "one",
              opacity: 1,
              isVisible: true,
              hasClipping: false,
              mixModeStr: "source-over",
            },
          },
        ],
      },
      psd: new Uint8Array([1]),
      backings: [],
    };
    const temporaryId = await f.controller.addTemporaryProject("one.psd", project);
    expect(f.documents.openProject).toHaveBeenCalledOnce();
    expect(f.prepareDesignEditorSource).not.toHaveBeenCalled();
    expect(f.readDesignEditorProject).not.toHaveBeenCalled();
    expect(f.controller.loadedIdentities()).toEqual([]);
    await f.controller.reconcile([view(1)], [asset(1)]);
    await f.controller.activate(temporaryId);
    expect(f.documents.openProject).toHaveBeenCalledOnce();
    expect(f.controller.snapshot().activeId).toBe(temporaryId);
    f.controller.dispose();
  });
  it("requires a temporary close decision and routes explicit temporary saves independently", async () => {
    const f = fixture();
    await f.controller.reconcile([], []);
    expect(await f.controller.prepareTemporaryClose()).toBe(true);
    const temporaryId = await f.controller.addTemporaryRaster("one.png", source);
    expect(await f.controller.prepareTemporaryClose()).toBe(false);
    const identity = f.controller.identity(temporaryId)!;
    const save = vi.fn(async () => true),
      close = vi.fn(async () => false);
    const unregister = f.controller.bindTemporaryActions({ save, close });
    expect(await f.controller.saveTemporary(identity)).toBe(true);
    expect(save).toHaveBeenCalledWith(identity);
    expect(await f.controller.prepareTemporaryClose()).toBe(false);
    expect(close).toHaveBeenCalledOnce();
    close.mockResolvedValue(true);
    expect(await f.controller.prepareTemporaryClose()).toBe(true);
    unregister();
    expect(await f.controller.prepareTemporaryClose()).toBe(false);
    f.controller.dispose();
  });
  it("retains temporary source bytes independently and retries a failed collection acknowledgement", async () => {
    const f = fixture();
    await f.controller.reconcile([], []);
    f.documents.sync.mockRejectedValueOnce(new Error("ack lost"));
    const input = { ...source, bytes: new Uint8Array([1, 2, 3]) };
    await expect(f.controller.addTemporaryRaster("one.png", input)).rejects.toThrow("ack lost");
    input.bytes.fill(9);
    const temporaryId = f.controller.temporaryDocuments()[0]!.viewId;
    await f.controller.reconcile([], []);
    expect(f.controller.snapshot().activeId).toBe(temporaryId);
    expect(Array.from(f.documents.openRaster.mock.calls.at(-1)![2].bytes)).toEqual([1, 2, 3]);
    expect(f.prepareDesignEditorSource).not.toHaveBeenCalled();
    expect(f.controller.loadedIdentities()).toEqual([]);
    f.controller.dispose();
  });
  it("keeps temporary rasters editable across case reconciliation without asset reads or save targets", async () => {
    const f = fixture();
    await f.controller.reconcile([view(1)], [asset(1)]);
    const original = f.controller.identity(id(101));
    const temporaryId = await f.controller.addTemporaryRaster("temporary.png", source);
    expect(f.controller.snapshot().activeId).toBe(temporaryId);
    expect(f.controller.temporaryDocuments()).toEqual([
      { viewId: temporaryId, name: "temporary.png" },
    ]);
    expect(f.controller.loadedIdentities()).toEqual([original]);
    expect(f.prepareDesignEditorSource).toHaveBeenCalledTimes(1);
    expect(f.readDesignEditorProject).not.toHaveBeenCalled();
    const temporary = f.controller.identity(temporaryId)!;
    await f.controller.reconcile([view(1)], [asset(1)]);
    expect(f.controller.snapshot().activeId).toBe(temporaryId);
    expect(f.controller.identity(temporaryId)).toEqual(temporary);
    await f.controller.activate(id(101));
    await f.controller.activate(temporaryId);
    expect(f.documents.openRaster).toHaveBeenCalledTimes(2);
    await f.controller.reconcile([], []);
    expect(f.controller.snapshot().ids).toEqual([temporaryId]);
    expect(f.controller.loadedIdentities()).toEqual([]);
    expect(f.controller.isCurrent(temporary)).toBe(true);
    f.controller.dispose();
    expect(f.controller.isCurrent(temporary)).toBe(false);
  });
  it("removes only the explicitly closed temporary document and invalidates its identity", async () => {
    const f = fixture();
    await f.controller.reconcile([view(1)], [asset(1)]);
    const first = await f.controller.addTemporaryRaster("one.png", source);
    const second = await f.controller.addTemporaryRaster("two.png", source);
    const identity = f.controller.identity(second)!;
    await f.controller.removeTemporary(second);
    expect(f.controller.snapshot().activeId).toBe(first);
    expect(f.controller.isCurrent(identity)).toBe(false);
    expect(f.controller.snapshot().ids).toEqual([id(101), first]);
    await expect(f.controller.removeTemporary(id(101))).rejects.toThrow();
    expect(f.controller.identity(id(101))).not.toBeNull();
    f.controller.dispose();
  });
  it("keeps one editable document across holding and reassignment", async () => {
    const f = fixture();
    const held = { ...view(1), kind: "unassigned" as const };
    await f.controller.reconcile([held], [asset(1)]);
    expect(f.controller.snapshot().ids).toEqual([id(101)]);
    const identity = f.controller.identity(id(101));
    await f.controller.reconcile([view(1)], [asset(1)]);
    await f.controller.reconcile([held], [asset(1)]);
    expect(f.prepareDesignEditorSource).toHaveBeenCalledOnce();
    expect(f.controller.identity(id(101))).toEqual(identity);
  });
  it("retries a lost reinitialization acknowledgement without reviving the old generation", async () => {
    const f = fixture();
    await f.controller.reconcile([view(1)], [asset(1)]);
    const original = f.controller.identity(id(101))!;
    f.documents.sync.mockRejectedValueOnce(new Error("ack lost"));
    await expect(f.controller.reinitialize(original, [view(1)], [asset(1)])).rejects.toThrow(
      "ack lost",
    );
    expect(f.controller.isCurrent(original)).toBe(false);
    const attempted = f.documents.sync.mock.calls.at(-1)?.[1];
    await f.controller.reconcile([view(1)], [asset(1)]);
    expect(f.documents.sync.mock.calls.at(-1)?.[1]).toEqual(attempted);
    expect(f.controller.identity(id(101))?.generation).toBeGreaterThan(original.generation);
    expect(f.documents.openRaster).toHaveBeenCalledTimes(2);
    f.controller.dispose();
  });
  it("reinitializes only the authorized image with a fresh generation and preserves other sessions", async () => {
    const f = fixture();
    await f.controller.reconcile([view(1), view(2)], [asset(1), asset(2)]);
    await f.controller.activate(id(102));
    const first = f.controller.identity(id(101))!,
      second = f.controller.identity(id(102))!;
    await f.controller.reinitialize(first, [view(1), view(2)], [asset(1), asset(2)], "reset-owner");
    expect(f.documents.sync.mock.calls.at(-1)?.[2]).toBe("reset-owner");
    expect(f.controller.isCurrent(first)).toBe(false);
    expect(f.controller.identity(id(101))?.generation).toBeGreaterThan(first.generation);
    expect(f.controller.identity(id(102))).toEqual(second);
    expect(f.documents.openRaster).toHaveBeenCalledTimes(3);
    await f.controller.activate(id(102));
    expect(f.documents.openRaster).toHaveBeenCalledTimes(3);
    await expect(
      f.controller.reinitialize(first, [view(1), view(2)], [asset(1), asset(2)]),
    ).rejects.toMatchObject({ code: "CANCELLED" });
    f.controller.dispose();
  });
  it("invalidates an outstanding recovery choice when the checkpoint reference changes", async () => {
    let decide: ((choice: "recovery") => void) | undefined;
    let choiceSignal: AbortSignal | undefined;
    const choose = vi.fn((_view: DesignPatentView, signal: AbortSignal) => {
      choiceSignal = signal;
      return new Promise<"recovery">((resolve) => {
        decide = resolve;
      });
    });
    const f = fixture(choose);
    const first = view(1);
    first.editor = {
      version: 1,
      sourceAssetId: first.assetId,
      saved: null,
      recovery: {
        revisionId: id(90),
        projectAssetId: id(91),
        createdAt: "2026-11-02T00:00:00.000Z",
      },
    };
    const opening = f.controller.reconcile([first], [asset(1)]);
    await vi.waitFor(() => expect(choose).toHaveBeenCalledOnce());
    const updated = structuredClone(first);
    updated.editor!.recovery!.revisionId = id(92);
    updated.editor!.recovery!.projectAssetId = id(93);
    await f.controller.reconcile([updated], [asset(1)]);
    expect(choiceSignal?.aborted).toBe(true);
    decide?.("recovery");
    expect(await opening).toBe(false);
    expect(f.readDesignEditorProject).not.toHaveBeenCalled();
    expect(f.controller.snapshot()).toMatchObject({ activeId: null, loadingId: null });
    f.controller.dispose();
  });
  it("requires a recovery decision instead of silently opening the original", async () => {
    const f = fixture();
    const first = view(1);
    first.editor = {
      version: 1,
      sourceAssetId: first.assetId,
      saved: null,
      recovery: {
        revisionId: id(90),
        projectAssetId: id(91),
        createdAt: "2026-11-02T00:00:00.000Z",
      },
    };
    await expect(f.controller.reconcile([first], [asset(1)])).rejects.toThrow("恢复版本");
    expect(f.prepareDesignEditorSource).not.toHaveBeenCalled();
    expect(f.readDesignEditorProject).not.toHaveBeenCalled();
    f.controller.dispose();
  });
  it("reads the selected recovery project and keeps cancellation non-destructive", async () => {
    const choose = vi.fn(async (): Promise<"recovery" | "cancel"> => "cancel");
    const f = fixture(choose);
    const first = view(1);
    first.editor = {
      version: 1,
      sourceAssetId: first.assetId,
      saved: null,
      recovery: {
        revisionId: id(90),
        projectAssetId: id(91),
        createdAt: "2026-11-02T00:00:00.000Z",
      },
    };
    expect(await f.controller.reconcile([first], [asset(1)])).toBe(false);
    expect(f.controller.snapshot()).toMatchObject({ activeId: null, loadingId: null, errors: {} });
    expect(f.prepareDesignEditorSource).not.toHaveBeenCalled();
    choose.mockResolvedValueOnce("recovery");
    await expect(f.controller.activate(first.viewId)).rejects.toMatchObject({
      message: "工程损坏",
    });
    expect(f.readDesignEditorProject).toHaveBeenCalledWith({ sessionId: id(500), assetId: id(91) });
    expect(f.prepareDesignEditorSource).not.toHaveBeenCalled();
    f.controller.dispose();
  });
  it("lists only initialized checkpoint targets after queued reconciliation settles", async () => {
    const { controller } = fixture();
    try {
      const pending = controller.reconcile([view(1), view(2)], [asset(1), asset(2)]);
      expect(() => controller.loadedIdentities()).toThrow();
      await pending;
      expect(controller.loadedIdentities().map((target) => target.viewId)).toEqual([id(101)]);
      await controller.activate(id(102));
      expect(controller.loadedIdentities().map((target) => target.viewId)).toEqual([
        id(101),
        id(102),
      ]);
    } finally {
      controller.dispose();
    }
  });
  it("retries an unconfirmed collection with the same generations", async () => {
    const f = fixture();
    try {
      f.documents.sync.mockRejectedValueOnce(new Error("ack lost"));
      await expect(f.controller.reconcile([view(1)], [asset(1)])).rejects.toThrow("ack lost");
      expect(f.controller.snapshot()).toMatchObject({ ids: [], syncError: "ack lost" });
      await f.controller.reconcile([view(1)], [asset(1)]);
      expect(f.documents.sync.mock.calls[1]?.[1]).toEqual(f.documents.sync.mock.calls[0]?.[1]);
      expect(f.controller.snapshot()).toMatchObject({ activeId: id(101), syncError: null });
    } finally {
      f.controller.dispose();
    }
  });
  it("restores an explicitly saved project before considering the original raster", async () => {
    const f = fixture();
    const first = view(1);
    first.editor = {
      version: 1,
      sourceAssetId: first.assetId,
      saved: { revisionId: id(90), projectAssetId: id(91), createdAt: "2026-11-02T00:00:00.000Z" },
      recovery: null,
    };
    f.readDesignEditorProject.mockResolvedValueOnce({
      ok: true,
      value: {
        psd: new Uint8Array(26),
        backings: [],
        metadata: {
          projectId: { value: "saved" },
          size: { width: 1, height: 1 },
          selection: {},
          activeLayerId: "base",
          layers: [
            {
              id: "base",
              properties: {
                index: 0,
                name: "Base",
                opacity: 1,
                isVisible: true,
                hasClipping: false,
                mixModeStr: "source-over",
              },
            },
          ],
        },
      },
    });
    try {
      await f.controller.reconcile([first], [asset(1)]);
      expect(f.readDesignEditorProject).toHaveBeenCalledWith({
        sessionId: id(500),
        assetId: id(91),
      });
      expect(f.documents.openProject).toHaveBeenCalledOnce();
      expect(f.prepareDesignEditorSource).not.toHaveBeenCalled();
      expect(f.controller.snapshot().activeId).toBe(first.viewId);
      await f.controller.reconcile([{ ...first, kind: "unassigned" }], [asset(1)]);
      expect(f.controller.snapshot().ids).toEqual([first.viewId]);
      await f.controller.reconcile([first], [asset(1)]);
      expect(f.documents.openProject).toHaveBeenCalledOnce();
      expect(f.prepareDesignEditorSource).not.toHaveBeenCalled();
    } finally {
      f.controller.dispose();
    }
  });
  it("does not leave loading stuck when a stale tab click cancels a previous load", async () => {
    const f = fixture();
    let finish: ((result: AppResult<DesignEditorSource>) => void) | undefined;
    try {
      await f.controller.reconcile([view(1), view(2)], [asset(1), asset(2)]);
      f.prepareDesignEditorSource.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
      const opening = f.controller.activate(id(102));
      await vi.waitFor(() => expect(f.prepareDesignEditorSource).toHaveBeenCalledTimes(2));
      await expect(f.controller.activate(id(999))).rejects.toMatchObject({ code: "CANCELLED" });
      expect(f.controller.snapshot()).toMatchObject({
        activeId: id(101),
        requestedId: id(101),
        loadingId: null,
      });
      finish?.({ ok: true, value: source });
      await expect(opening).resolves.toBe(false);
    } finally {
      f.controller.dispose();
    }
  });
  it("registers all imported documents, retains loaded images and focuses the first added image", async () => {
    const f = fixture();
    try {
      await f.controller.reconcile([view(1), view(2)], [asset(1), asset(2)]);
      expect(f.controller.snapshot()).toMatchObject({ ids: [id(101), id(102)], activeId: id(101) });
      const identity = f.controller.identity(id(101));
      await f.controller.activate(id(102));
      await f.controller.activate(id(101));
      expect(f.prepareDesignEditorSource).toHaveBeenCalledTimes(2);
      expect(f.documents.activate).toHaveBeenCalledOnce();
      await f.controller.reconcile(
        [{ ...view(1), kind: "front", label: "主视图" }, view(2), view(3)],
        [asset(1), asset(2), asset(3)],
      );
      expect(f.controller.identity(id(101))).toEqual(identity);
      expect(f.controller.snapshot().activeId).toBe(id(103));
      expect(f.prepareDesignEditorSource).toHaveBeenCalledTimes(3);
    } finally {
      f.controller.dispose();
    }
  });
  it("preserves saved projects on read failure rather than silently falling back to the original", async () => {
    const f = fixture();
    const first = view(1);
    first.editor = {
      version: 1,
      sourceAssetId: first.assetId,
      saved: { revisionId: id(90), projectAssetId: id(91), createdAt: "2026-11-02T00:00:00.000Z" },
      recovery: null,
    };
    try {
      await expect(
        f.controller.reconcile([first, view(2)], [asset(1), asset(2)]),
      ).rejects.toMatchObject({ code: "CORRUPT_FILE" });
      expect(f.prepareDesignEditorSource).not.toHaveBeenCalled();
      expect(f.controller.snapshot().errors[id(101)]).toBe("工程损坏");
      await f.controller.activate(id(102));
      expect(f.controller.snapshot().activeId).toBe(id(102));
    } finally {
      f.controller.dispose();
    }
  });
  it("invalidates replaced and removed identities without ever creating a blank document", async () => {
    const f = fixture();
    try {
      await f.controller.reconcile([view(1)], [asset(1)]);
      const old = f.controller.identity(id(101));
      if (!old) throw new Error("fixture");
      await f.controller.reconcile([{ ...view(1), assetId: id(2) }], [asset(1), asset(2)]);
      expect(f.controller.isCurrent(old)).toBe(false);
      const replacement = f.controller.identity(id(101));
      if (!replacement) throw new Error("fixture");
      await f.controller.reconcile([], []);
      expect(f.controller.snapshot()).toMatchObject({ ids: [], activeId: null });
      await f.controller.reconcile([view(1)], [asset(1)]);
      expect(f.controller.identity(id(101))?.generation).toBeGreaterThan(replacement.generation);
    } finally {
      f.controller.dispose();
    }
  });
  it("does not send an old source to the frame after the image is removed", async () => {
    const f = fixture();
    let finish: ((result: AppResult<DesignEditorSource>) => void) | undefined;
    f.prepareDesignEditorSource.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    try {
      const opening = f.controller.reconcile([view(1)], [asset(1)]);
      await vi.waitFor(() => expect(f.prepareDesignEditorSource).toHaveBeenCalledOnce());
      await f.controller.reconcile([], []);
      finish?.({ ok: true, value: source });
      await expect(opening).resolves.toBe(false);
      expect(f.documents.openRaster).not.toHaveBeenCalled();
      expect(f.controller.snapshot().ids).toEqual([]);
    } finally {
      f.controller.dispose();
    }
  });
});
