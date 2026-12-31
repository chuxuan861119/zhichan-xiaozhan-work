// @vitest-environment node
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { createTemporaryImageDialogServices } from "./temporary-image-dialog-services.js";
import type { TemporaryImageJobs } from "./temporary-image-jobs.js";

const { save, open, write } = vi.hoisted(() => ({ save: vi.fn(), open: vi.fn(), write: vi.fn() }));
vi.mock("electron", () => ({ dialog: { showSaveDialog: save, showOpenDialog: open } }));
vi.mock("write-file-atomic", () => ({ default: write }));

test("single and batch dialogs share the last successful image export directory only", async () => {
  const remember = vi.fn();
  const folder = process.cwd();
  const { files, batch } = createTemporaryImageDialogServices(
    { encode: async () => new Uint8Array([1]) } as unknown as TemporaryImageJobs,
    undefined,
    { read: async () => folder, remember },
  );
  const image = {
    bytes: new Uint8Array([1]),
    suggestedName: "demo.jpg",
    options: { format: "png" as const },
  };
  save.mockResolvedValueOnce({ canceled: true });
  expect(await files.exportRaster(image)).toBeNull();
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({ defaultPath: join(folder, "demo-edited.png") }),
  );
  save.mockResolvedValue({ canceled: false, filePath: join(folder, "sub", "sample.png") });
  write.mockRejectedValueOnce(new Error("disk full"));
  await expect(files.exportRaster(image)).rejects.toThrow("disk full");
  expect(remember).not.toHaveBeenCalled();
  await files.exportRaster(image);
  expect(remember).toHaveBeenCalledWith(join(folder, "sub"));
  open.mockResolvedValue({ canceled: true });
  await batch.begin({ items: [{ id: "example", name: "demo.png", format: "png" }] });
  expect(open).toHaveBeenCalledWith(expect.objectContaining({ defaultPath: folder }));
});
