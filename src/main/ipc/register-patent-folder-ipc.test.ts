// @vitest-environment node
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AppResult } from "../../shared/ipc/result.js";
import { createBlankPatent } from "../../shared/patent/defaults.js";
import type { RegisterLibraryIpcOptions } from "../library/register-library-ipc.js";
import { registerPatentFolderIpc } from "./register-patent-folder-ipc.js";

const dialogs = vi.hoisted(() => ({ save: vi.fn(), confirm: vi.fn() }));
vi.mock("electron", () => ({
  BrowserWindow: { fromWebContents: () => ({}) },
  dialog: { showMessageBox: dialogs.confirm },
}));
vi.mock("./owned-native-dialog.js", () => ({ showOwnedSaveDialog: dialogs.save }));

test("folder export validates revisions, cancels, serializes duplicates, and never writes on failure", async () => {
  const root = await mkdtemp(join(tmpdir(), "patent-folder-test-"));
  try {
    const patent = createBlankPatent({ patentType: "invention", name: "测试" });
    let handler!: (event: unknown, input?: unknown) => Promise<AppResult<string | null>>;
    const loadForExport = vi.fn(async () => patent);
    const render = vi.fn(async () => Buffer.from("single-file"));
    const requireSession = vi.fn();
    registerPatentFolderIpc(
      (_channel, operation) => {
        handler = operation;
      },
      {
        patents: { loadForExport } as unknown as RegisterLibraryIpcOptions["patents"],
        requireSession,
        render,
      },
    );
    const request = {
      patentId: patent.patentId,
      sessionId: crypto.randomUUID(),
      expectedRevision: 0,
      items: [{ key: "book:claims", format: "docx" }],
      cad: [],
    };
    dialogs.save.mockResolvedValue({ canceled: true });
    expect(await handler({}, request)).toEqual({ ok: true, value: null });
    expect(render).not.toHaveBeenCalled();
    dialogs.save.mockResolvedValue({ canceled: false, filePath: join(root, "one") });
    expect(await handler({}, request)).toEqual({ ok: true, value: join(root, "one.docx") });
    expect(await readFile(join(root, "one.docx"), "utf8")).toBe("single-file");
    expect(requireSession).toHaveBeenCalledWith(request.sessionId, patent.patentId);
    dialogs.save.mockResolvedValue({ canceled: false, filePath: join(root, "failed") });
    render.mockRejectedValueOnce(new Error("render failed"));
    expect((await handler({}, request)).ok).toBe(false);
    expect(await readdir(root)).toEqual(["one.docx"]);
    loadForExport
      .mockResolvedValueOnce(patent)
      .mockRejectedValueOnce(new Error("revision changed"));
    expect((await handler({}, request)).ok).toBe(false);
    expect(await readdir(root)).toEqual(["one.docx"]);
    dialogs.save.mockClear();
    expect(
      (await handler({}, { ...request, items: [...request.items, ...request.items] })).ok,
    ).toBe(false);
    expect(dialogs.save).not.toHaveBeenCalled();
    let resolveDialog!: (value: { canceled: boolean }) => void;
    dialogs.save.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveDialog = resolve;
        }),
    );
    const pending = handler({}, request);
    await vi.waitFor(() => expect(resolveDialog).toBeTypeOf("function"));
    expect(await handler({}, request)).toMatchObject({
      ok: false,
      error: { code: "OPERATION_IN_PROGRESS" },
    });
    resolveDialog({ canceled: true });
    await pending;

    const description = patent.books.find((book) => book.kind === "description")?.document;
    const paragraph = description?.content.find((block) => block.type === "paragraph");
    if (!description || !paragraph) throw new Error("description fixture");
    paragraph.content = [
      {
        type: "text",
        text: "拟稿。",
        marks: [{ type: "ai-revision", id: crypto.randomUUID(), kind: "insert" }],
      },
    ];
    const auxiliaryId = crypto.randomUUID();
    patent.auxiliaryDocuments.push({
      auxiliaryDocumentId: auxiliaryId,
      title: "实验记录",
      document: structuredClone(description),
      editorState: {},
      localRevision: 0,
      persistedRevision: 0,
      sourceFileName: null,
    });
    dialogs.confirm.mockResolvedValue({ response: 0 });
    dialogs.save.mockClear().mockResolvedValue({ canceled: true });
    expect(await handler({ sender: {} }, request)).toEqual({ ok: true, value: null });
    expect(dialogs.confirm).not.toHaveBeenCalled();
    expect(dialogs.save).toHaveBeenCalledOnce();

    for (const [key, format] of [
      ["book:description", "docx"],
      [`auxiliary:${auxiliaryId}`, "pdf"],
    ] as const) {
      dialogs.confirm.mockClear().mockResolvedValue({ response: 0 });
      dialogs.save.mockClear();
      render.mockClear();
      const draftRequest = { ...request, items: [{ key, format }] };
      expect(await handler({ sender: {} }, draftRequest)).toEqual({ ok: true, value: null });
      expect(dialogs.confirm).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          buttons: ["返回审阅", "保留AI编辑的文字并继续"],
          defaultId: 0,
          cancelId: 0,
        }),
      );
      expect(dialogs.save).not.toHaveBeenCalled();
      expect(render).not.toHaveBeenCalled();
      dialogs.confirm.mockResolvedValue({ response: 1 });
      const path = join(root, `draft.${format}`);
      dialogs.save.mockResolvedValue({ canceled: false, filePath: path });
      expect(await handler({ sender: {} }, draftRequest)).toEqual({ ok: true, value: path });
      expect(await readFile(path, "utf8")).toBe("single-file");
    }
    expect(paragraph.content[0]).toMatchObject({ marks: [{ type: "ai-revision" }] });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
