import { expect, test, vi } from "vitest";
import { bindKlecksFileDrop, isKlecksDroppedImages } from "./klecks-file-drop-port";

test("accepts only bounded image byte records, not filesystem paths", () => {
  expect(isKlecksDroppedImages([{ name: "one.png", bytes: new Uint8Array([1]) }])).toBe(true);
  expect(
    isKlecksDroppedImages([{ name: "one.png", bytes: new Uint8Array([1]), path: "private" }]),
  ).toBe(false);
  expect(isKlecksDroppedImages([])).toBe(false);
  expect(isKlecksDroppedImages([{ name: "one.png", bytes: new Uint8Array() }])).toBe(false);
});
test("forwards dropped files over the private port and suppresses browser navigation", async () => {
  const postMessage = vi.fn();
  const root = document.implementation.createHTMLDocument();
  const original = { sessionId: "case", viewId: "front", generation: 1 };
  let current = original;
  const release = bindKlecksFileDrop(
    { postMessage } as unknown as MessagePort,
    root,
    () => current,
  );
  const event = new Event("drop", { cancelable: true });
  Object.defineProperty(event, "dataTransfer", {
    value: {
      files: [{ name: "one.png", size: 2, arrayBuffer: async () => new Uint8Array([1, 2]).buffer }],
    },
  });
  root.dispatchEvent(event);
  current = { ...original, viewId: "rear" };
  expect(event.defaultPrevented).toBe(true);
  await vi.waitFor(() => expect(postMessage).toHaveBeenCalledOnce());
  expect(postMessage.mock.calls[0]![0]).toMatchObject({
    type: "klecks:files-dropped",
    version: 1,
    target: original,
    files: [{ name: "one.png" }],
  });
  release();
  root.dispatchEvent(event);
  expect(postMessage).toHaveBeenCalledOnce();
});
test("does not finish an asynchronous file read after the frame releases ownership", async () => {
  const postMessage = vi.fn();
  const root = document.implementation.createHTMLDocument();
  const release = bindKlecksFileDrop({ postMessage } as unknown as MessagePort, root, () => ({
    sessionId: "case",
    viewId: "front",
    generation: 1,
  }));
  let finish!: (bytes: ArrayBuffer) => void;
  const event = new Event("drop", { cancelable: true });
  Object.defineProperty(event, "dataTransfer", {
    value: {
      files: [
        {
          name: "one.png",
          size: 2,
          arrayBuffer: () =>
            new Promise<ArrayBuffer>((resolve) => {
              finish = resolve;
            }),
        },
      ],
    },
  });
  root.dispatchEvent(event);
  release();
  finish(new ArrayBuffer(2));
  await Promise.resolve();
  await Promise.resolve();
  expect(postMessage).not.toHaveBeenCalled();
});
