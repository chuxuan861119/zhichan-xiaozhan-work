import type { KlecksPortIdentity } from "./klecks-command-port";

export type KlecksDroppedImage = { name: string; bytes: Uint8Array<ArrayBuffer> };
const MAX_BYTES = 50 * 1024 ** 2;
export function canReadKlecksDrop(files: readonly { size: number }[]) {
  return (
    files.length > 0 &&
    files.length <= 16 &&
    files.every(({ size }) => size > 0 && size <= MAX_BYTES) &&
    files.reduce((total, { size }) => total + size, 0) <= 100 * 1024 ** 2
  );
}
export const KLECKS_DROP_LIMIT_MESSAGE =
  "一次最多拖入16张图片，单张不超过50 MiB，合计不超过100 MiB。";
export function isKlecksDroppedImages(value: unknown): value is KlecksDroppedImage[] {
  if (!Array.isArray(value) || !value.length || value.length > 16) return false;
  return (
    value.every((item) => {
      if (
        !item ||
        typeof item !== "object" ||
        Object.keys(item).length !== 2 ||
        typeof item.name !== "string" ||
        !item.name.trim() ||
        item.name.length > 200 ||
        !ArrayBuffer.isView(item.bytes) ||
        Object.prototype.toString.call(item.bytes) !== "[object Uint8Array]" ||
        Object.prototype.toString.call(item.bytes.buffer) !== "[object ArrayBuffer]" ||
        !item.bytes.byteLength ||
        item.bytes.byteLength > MAX_BYTES
      )
        return false;
      return true;
    }) && canReadKlecksDrop(value.map((item) => ({ size: item.bytes.byteLength })))
  );
}
export function isKlecksDropTarget(value: unknown): value is KlecksPortIdentity {
  if (!value || typeof value !== "object") return false;
  const target = value as Record<string, unknown>;
  return (
    Object.keys(target).length === 3 &&
    [target.sessionId, target.viewId].every(
      (id) => typeof id === "string" && id.length > 0 && id.length <= 200,
    ) &&
    Number.isSafeInteger(target.generation) &&
    Number(target.generation) > 0
  );
}
/** The isolated canvas owns its DOM events; only explicit local file drops cross the private port. */
export function bindKlecksFileDrop(
  port: MessagePort,
  root: Document,
  activeTarget: () => KlecksPortIdentity | null,
): () => void {
  let live = true,
    busy = false,
    sequence = 0;
  const over = (event: DragEvent) => {
    if (event.dataTransfer?.types.includes("Files")) {
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = "copy";
    }
  };
  const drop = (event: DragEvent) => {
    const files = Array.from(event.dataTransfer?.files ?? []);
    if (!files.length) return;
    event.preventDefault();
    event.stopPropagation();
    const error = (message: string) => {
      if (live)
        port.postMessage({
          type: "klecks:files-dropped-error",
          version: 1,
          sequence: ++sequence,
          message,
        });
    };
    if (busy) {
      error("正在读取拖入图片，请稍后重试。");
      return;
    }
    if (!canReadKlecksDrop(files)) {
      error(KLECKS_DROP_LIMIT_MESSAGE);
      return;
    }
    const target = activeTarget();
    if (!target) {
      error("请先打开一张图片，再拖入图层。");
      return;
    }
    busy = true;
    void (async () => {
      const dropped: { name: string; bytes: Uint8Array<ArrayBuffer> }[] = [];
      for (const file of files) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (!live) return;
        dropped.push({ name: file.name.slice(0, 200) || "image", bytes });
      }
      port.postMessage(
        { type: "klecks:files-dropped", version: 1, sequence: ++sequence, target, files: dropped },
        dropped.map(({ bytes }) => bytes.buffer),
      );
    })()
      .catch(() => error("拖入图片读取失败，请使用文件菜单重新打开。"))
      .finally(() => {
        busy = false;
      });
  };
  root.addEventListener("dragover", over);
  root.addEventListener("drop", drop);
  return () => {
    live = false;
    root.removeEventListener("dragover", over);
    root.removeEventListener("drop", drop);
  };
}
