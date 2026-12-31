import { fireEvent, render, screen } from "@testing-library/react";
import { createBlankPatent } from "../../../../shared/patent/defaults";
import { ProcessedDesignSizesContext } from "../six-view-preview-context";
import { DesignExportReview } from "./design-export-review";

test("shows materials and exports directly without a checks tab or confirmation", () => {
  const patent = createBlankPatent({ patentType: "design", name: "控制器" });
  if (!patent.designPatent) throw new Error("fixture");
  patent.designPatent.brief.productUse = "用于控制设备。";
  const format = vi.fn(),
    exportFiles = vi.fn();
  render(
    <DesignExportReview
      sessionId="test"
      onDismiss={() => {}}
      patent={patent}
      previewUrls={{}}
      format="docx"
      zip={false}
      busy={false}
      error={null}
      success={null}
      onFormat={format}
      onZip={() => {}}
      onExport={exportFiles}
      onBrief={() => {}}
    />,
  );
  expect(screen.getByRole("region", { name: "简要说明正文" }).textContent).toContain(
    "用于控制设备",
  );
  const images = screen.getByRole("button", { name: /图片材料/ });
  expect(images.getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByRole("region", { name: "导出图片顺序" })).toBeNull();
  fireEvent.click(images);
  expect(screen.getByRole("region", { name: "导出图片顺序" })).toBeDefined();
  fireEvent.click(images);
  expect(screen.queryByRole("region", { name: "导出图片顺序" })).toBeNull();
  expect(screen.queryByRole("tab", { name: /检查结果/ })).toBeNull();
  expect(screen.queryByRole("checkbox", { name: /确认继续导出/ })).toBeNull();
  expect(screen.getByRole("button", { name: "选择位置并导出" })).toHaveProperty("disabled", false);
  fireEvent.click(screen.getByRole("button", { name: "PDF" }));
  expect(format).toHaveBeenCalledWith("pdf");
  fireEvent.click(screen.getByRole("button", { name: "选择位置并导出" }));
  expect(exportFiles).toHaveBeenCalledOnce();
  expect(screen.queryByText(/透明区域以白底导出|新建文件夹，不覆盖已有文件|本次输出/)).toBeNull();
});

test("lists and opens the same processed pixel size that will be exported", () => {
  const patent = createBlankPatent({ patentType: "design", name: "旧工程" });
  if (!patent.designPatent) throw new Error("fixture");
  patent.designPatent.views = [
    {
      viewId: "front",
      assetId: "source",
      kind: "front",
      label: "主视图",
      expression: "line-drawing",
      subjectBounds: null,
      subjectBoundsSource: null,
      subjectBoundsConfirmed: false,
      assignmentStatus: "confirmed",
      assignmentEvidence: null,
      operations: [{ kind: "rotate", degrees: 90 }],
      note: null,
    },
  ];
  patent.assets = [
    {
      assetId: "source",
      kind: "image",
      originalName: "source.png",
      mediaType: "image/png",
      extension: "png",
      byteLength: 1,
      sha256: "A".repeat(64),
      widthPx: 855,
      heightPx: 370,
      previewByteLength: 1,
      previewSha256: "B".repeat(64),
    },
  ];
  render(
    <ProcessedDesignSizesContext.Provider value={{ front: { widthPx: 370, heightPx: 855 } }}>
      <DesignExportReview
        sessionId="test"
        onDismiss={() => {}}
        patent={patent}
        previewUrls={{ front: "blob:processed" }}
        format="docx"
        zip={false}
        busy={false}
        error={null}
        success={null}
        onFormat={() => {}}
        onZip={() => {}}
        onExport={() => {}}
        onBrief={() => {}}
      />
    </ProcessedDesignSizesContext.Provider>,
  );
  fireEvent.click(screen.getByRole("button", { name: /图片材料/ }));
  const preview = screen.getByRole("button", { name: "预览主视图" });
  expect(preview.textContent).toContain("370 × 855 px");
  expect(preview.textContent).not.toContain("855 × 370 px");
  fireEvent.click(preview);
  expect(screen.getByRole("dialog", { name: "主视图大图预览" }).textContent).toContain(
    "370 × 855 px",
  );
});
