import { expect, test, vi } from "vitest";
import type { PatentApi } from "../../../../shared/ipc/contract";
import { importDroppedDesignFiles } from "./design-file-drop";

test("stops after a late staged result when the case closes", async () => {
  const abort = new AbortController();
  const files = ["first.png", "second.png"].map((name) => {
    const file = new File(["image"], name);
    Object.defineProperty(file, "arrayBuffer", { value: async () => new Uint8Array([1]).buffer });
    return file;
  });
  const assetId = crypto.randomUUID();
  const importMany = vi.fn(async () => {
    abort.abort();
    return { ok: true, value: [{ descriptor: { assetId } }] };
  });
  const onStage = vi.fn();
  const result = await importDroppedDesignFiles(
    files,
    "session",
    { importMany } as unknown as PatentApi["assets"],
    {
      decoder: undefined,
      selectPage: async () => null,
      signal: abort.signal,
      onStage,
    },
  );
  expect(importMany).toHaveBeenCalledOnce();
  expect(onStage).toHaveBeenCalledWith(expect.any(String), assetId);
  expect(result).toEqual({ assets: [], errors: [] });
});

test("decodes extended formats and asks which frame to import before storing normalized PNG", async () => {
  const file = new File(["gif"], "状态.gif");
  Object.defineProperty(file, "arrayBuffer", { value: async () => new Uint8Array([1]).buffer });
  const decodeRaster = vi.fn(async ({ page = 0 }) => ({
    ok: true,
    value: {
      bytes: new Uint8Array([9]),
      pageCount: 3,
      page,
      widthPx: 2,
      heightPx: 2,
      mediaType: "image/png",
    },
  }));
  const importBytes = vi.fn(async (_request: unknown) => ({
    ok: true,
    value: { descriptor: { originalName: "状态.gif" } },
  }));
  const selectPage = vi.fn(async () => 2);
  const result = await importDroppedDesignFiles(
    [file],
    "session",
    { importBytes } as unknown as PatentApi["assets"],
    { decoder: { decodeRaster } as unknown as PatentApi["imageEditor"], selectPage },
  );
  expect(result.assets).toHaveLength(1);
  expect(selectPage).toHaveBeenCalledWith("状态.gif", 3);
  expect(decodeRaster).toHaveBeenLastCalledWith({ bytes: new Uint8Array([1]), page: 2 });
  expect(importBytes.mock.calls[0]?.[0]).toMatchObject({
    declaredMediaType: "image/png",
    bytes: new Uint8Array([9]),
  });
});

test("cancelling a frame selection does not import a placeholder and continues the batch", async () => {
  const files = ["动画.gif", "参考.svg"].map((name) => {
    const f = new File(["image"], name);
    Object.defineProperty(f, "arrayBuffer", { value: async () => new Uint8Array([1]).buffer });
    return f;
  });
  const decodeRaster = vi
    .fn()
    .mockResolvedValueOnce({ ok: true, value: { pageCount: 2 } })
    .mockResolvedValueOnce({ ok: true, value: { bytes: new Uint8Array([9]), pageCount: 1 } });
  const importBytes = vi.fn(async () => ({
    ok: true,
    value: { descriptor: { originalName: "参考.svg" } },
  }));
  const result = await importDroppedDesignFiles(
    files,
    "session",
    { importBytes } as unknown as PatentApi["assets"],
    {
      decoder: { decodeRaster } as unknown as PatentApi["imageEditor"],
      selectPage: async () => null,
    },
  );
  expect(result.assets.map((item) => item.importedName)).toEqual(["参考.svg"]);
  expect(importBytes).toHaveBeenCalledTimes(1);
  expect(result.errors).toEqual([]);
});

test("retains each incoming filename when the content store deduplicates identical images", async () => {
  const files = ["首页.png", "变化状态图.png"].map((name) => {
    const file = new File(["same"], name);
    Object.defineProperty(file, "arrayBuffer", { value: async () => new Uint8Array([1]).buffer });
    return file;
  });
  const importBytes = vi.fn(async () => ({
    ok: true,
    value: { descriptor: { originalName: "首页.png" } },
  }));
  const result = await importDroppedDesignFiles(files, "session", {
    importBytes,
  } as unknown as PatentApi["assets"]);
  expect(result.assets.map((item) => item.importedName)).toEqual(["首页.png", "变化状态图.png"]);
});

test("imports supported files sequentially through the existing byte API and preserves partial failures", async () => {
  const file = (name: string, bytes = [1]) => {
    const value = new File([new Uint8Array(bytes)], name);
    Object.defineProperty(value, "arrayBuffer", {
      configurable: true,
      value: async () => new Uint8Array(bytes).buffer,
    });
    return value;
  };
  const bad = file("bad.png");
  Object.defineProperty(bad, "arrayBuffer", {
    value: async () => {
      throw Error("read failed");
    },
  });
  const importBytes = vi.fn(async (request) => ({
    ok: true,
    value: { descriptor: { originalName: request.originalName } },
  }));
  const result = await importDroppedDesignFiles(
    [file("主视图.JPG"), file("notes.txt"), bad, file("左视图.png")],
    "session",
    { importBytes } as unknown as PatentApi["assets"],
  );
  expect(importBytes.mock.calls.map(([request]) => request.originalName)).toEqual([
    "主视图.JPG",
    "左视图.png",
  ]);
  expect(importBytes.mock.calls[0]![0].bytes).toEqual(new Uint8Array([1]));
  expect(result.assets).toHaveLength(2);
  expect(result.errors.map((error) => error.originalName)).toEqual(["notes.txt", "bad.png"]);
});

test("rejects oversized files before reading and reports API failures", async () => {
  const large = new File([], "large.png");
  Object.defineProperty(large, "size", { value: 50 * 1024 * 1024 + 1 });
  const read = vi.fn();
  Object.defineProperty(large, "arrayBuffer", { value: read });
  const broken = new File(["bad"], "broken.png");
  Object.defineProperty(broken, "arrayBuffer", { value: async () => new Uint8Array([1]).buffer });
  const importBytes = vi.fn(async () => ({ ok: false, error: { message: "图片损坏" } }));
  const result = await importDroppedDesignFiles([large, broken], "session", {
    importBytes,
  } as unknown as PatentApi["assets"]);
  expect(read).not.toHaveBeenCalled();
  expect(result.assets).toHaveLength(0);
  expect(result.errors[1]?.message).toBe("图片损坏");
});
