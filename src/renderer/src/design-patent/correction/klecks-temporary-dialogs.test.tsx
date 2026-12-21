import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { TemporaryExportDialog, TemporaryFrameDialog } from "./klecks-temporary-dialogs";

const originalShow = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "showModal");
const originalClose = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "close");
afterEach(() => {
  cleanup();
  if (originalShow) Object.defineProperty(HTMLDialogElement.prototype, "showModal", originalShow);
  else Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  if (originalClose) Object.defineProperty(HTMLDialogElement.prototype, "close", originalClose);
  else Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
});
function dialogs() {
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.setAttribute("open", "");
    },
  });
  Object.defineProperty(HTMLDialogElement.prototype, "close", {
    configurable: true,
    value(this: HTMLDialogElement) {
      this.removeAttribute("open");
    },
  });
}
test("offers PDF alongside the existing formats and keeps export dimensions proportional", () => {
  dialogs();
  const finish = vi.fn();
  render(
    <TemporaryExportDialog name="one.png" size={{ width: 100, height: 200 }} onFinish={finish} />,
  );
  expect((screen.getByRole("option", { name: "PDF" }) as HTMLOptionElement).value).toBe("pdf");
  fireEvent.change(screen.getByLabelText("宽度（像素）"), { target: { value: "50" } });
  expect((screen.getByLabelText("高度（像素）") as HTMLInputElement).value).toBe("100");
  fireEvent.click(screen.getByRole("button", { name: "选择保存位置" }));
  expect(finish).toHaveBeenCalledWith(
    expect.objectContaining({ format: "png", width: 50, height: 100 }),
  );
  fireEvent.change(screen.getByRole("combobox", { name: "格式" }), { target: { value: "pdf" } });
  fireEvent.change(screen.getByLabelText("透明区域底色"), { target: { value: "#fafafa" } });
  fireEvent.click(screen.getByRole("button", { name: "选择保存位置" }));
  expect(finish).toHaveBeenLastCalledWith(
    expect.objectContaining({ format: "pdf", width: 50, height: 100, background: "#fafafa" }),
  );
});
test("does not imply an export when cancelled and selects only one animation frame", () => {
  dialogs();
  const finish = vi.fn();
  render(<TemporaryFrameDialog count={4} name="animation.gif" onFinish={finish} />);
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "2" } });
  fireEvent.click(screen.getByRole("button", { name: "打开" }));
  expect(finish).toHaveBeenCalledWith(2);
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  expect(finish).toHaveBeenLastCalledWith(null);
});
test("defaults layered documents to PSD and ignores disabled raster resize drafts", () => {
  dialogs();
  const finish = vi.fn();
  render(
    <TemporaryExportDialog
      name="layers.psd"
      size={{ width: 100, height: 200 }}
      layered
      onFinish={finish}
    />,
  );
  const format = screen.getByRole("combobox", { name: "格式" });
  expect((format as HTMLSelectElement).value).toBe("psd");
  fireEvent.change(format, { target: { value: "png" } });
  fireEvent.change(screen.getByLabelText("宽度（像素）"), { target: { value: "0" } });
  fireEvent.change(format, { target: { value: "psd" } });
  fireEvent.click(screen.getByRole("button", { name: "选择保存位置" }));
  expect(finish).toHaveBeenCalledWith(
    expect.objectContaining({ format: "psd", width: 100, height: 200, density: 300 }),
  );
});
