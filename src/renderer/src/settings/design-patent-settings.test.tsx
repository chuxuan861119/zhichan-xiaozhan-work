import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { DesignPatentSettings } from "./design-patent-settings";

test("validates and saves design defaults together, retaining the draft if saving fails", async () => {
  const save = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  render(<DesignPatentSettings onSave={save} />);
  const format = screen.getByRole("combobox", { name: /简要说明默认导出格式/ });
  const mode = screen.getByRole("combobox", { name: "默认裁剪边缘" });
  const tolerance = screen.getByRole<HTMLInputElement>("spinbutton", { name: "默认颜色容差" });
  const submit = screen.getByRole<HTMLButtonElement>("button", { name: "保存外观设计设置" });
  expect((mode as HTMLSelectElement).value).toBe("auto");
  fireEvent.change(mode, { target: { value: "transparent" } });
  expect(tolerance.disabled).toBe(true);
  fireEvent.change(format, { target: { value: "pdf" } });
  fireEvent.change(mode, { target: { value: "solid" } });
  fireEvent.change(tolerance, { target: { value: "51" } });
  expect(submit.disabled).toBe(true);
  fireEvent.change(tolerance, { target: { value: "12" } });
  fireEvent.click(submit);
  await screen.findByText("保存失败，请重试。");
  expect(tolerance.value).toBe("12");
  fireEvent.click(submit);
  await screen.findByText("已保存。");
  expect(save).toHaveBeenLastCalledWith({
    designBriefExportFormat: "pdf",
    designAutoTrimDefaults: { mode: "solid", tolerance: 12 },
  });
});
