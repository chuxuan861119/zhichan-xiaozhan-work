import { useEffect, useRef, useState } from "react";
import type { PolicyFile } from "../../../shared/ipc-data-center";
import { createPdfPageRenderer } from "../exports/pdf-page-renderer";
import { DialogCloseIcon } from "../shared/dialog-close-icon";

export function PolicyAttachment({ file, close }: { file: PolicyFile; close(): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [reader] = useState(createPdfPageRenderer);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [zoom, setZoom] = useState(0);
  const [image, setImage] = useState("");
  const [error, setError] = useState(false);
  useEffect(() => {
    const host = dialog.current!;
    if (!host.open) host.showModal();
    let disposed = false,
      url = "";
    async function load() {
      const res = await window.patentApi.ipcDataCenter?.readPolicyFile?.(file);
      if (disposed) return;
      if (!res?.ok) throw Error();
      if (res.value[0] === 255) {
        url = URL.createObjectURL(new Blob([new Uint8Array(res.value)], { type: "image/jpeg" }));
        setImage(url);
        return;
      }
      const doc = await reader.open(res.value);
      if (!disposed) setTotal(doc.totalPages);
    }
    void load().catch(() => {
      if (!disposed) setError(true);
    });
    return () => {
      disposed = true;
      reader.close();
      if (url) URL.revokeObjectURL(url);
    };
  }, [file, reader]);
  useEffect(() => {
    if (!total || !canvas.current) return;
    const target = canvas.current,
      area = target.parentElement!;
    let revision = 0;
    area.scrollTop = 0;
    const observer = new ResizeObserver(() => {
      const id = ++revision;
      void reader
        .render(target, {
          pageNumber: page,
          container: { width: area.clientWidth - 36, height: area.clientHeight - 36 },
          zoom: zoom ? { mode: "percent", value: zoom } : { mode: "fit-width" },
        })
        .catch(() => {
          if (revision === id) setError(true);
        });
    });
    observer.observe(area);
    return () => {
      revision++;
      observer.disconnect();
    };
  }, [page, total, zoom, reader]);
  return (
    <dialog className="policy-preview" ref={dialog} onClose={close} aria-label="附件预览">
      <header>
        <strong>附件预览</strong>
        {total > 0 && (
          <>
            <button type="button" disabled={page === 1} onClick={() => setPage(page - 1)}>
              上一页
            </button>
            <span>
              {page} / {total}
            </span>
            <button type="button" disabled={page === total} onClick={() => setPage(page + 1)}>
              下一页
            </button>
            <select
              aria-label="缩放"
              value={zoom}
              onChange={(e) => setZoom(Number(e.target.value))}
            >
              <option value={0}>适合宽度</option>
              {[75, 100, 125, 150, 200].map((z) => (
                <option key={z} value={z}>
                  {z}%
                </option>
              ))}
            </select>
          </>
        )}
        <button type="button" aria-label="关闭附件" onClick={() => dialog.current?.close()}>
          <DialogCloseIcon />
        </button>
      </header>
      <div>
        {error ? (
          <p role="alert">未能读取附件，请下载文件或查看官方原文。</p>
        ) : image ? (
          <img src={image} alt="政策附件" onError={() => setError(true)} />
        ) : (
          <>
            {!total && <p>正在打开附件…</p>}
            <canvas ref={canvas} hidden={!total} />
          </>
        )}
      </div>
    </dialog>
  );
}
