import { fireEvent, render, within } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import type { AssetDescriptor } from "../../../../shared/document/model";
import {
  createBlankDesignPatent,
  type DesignPatentViewKind,
} from "../../../../shared/patent/design-patent";
import { SixViewPreviewProvider } from "../six-view-preview";
import { DesignSixViewResizePanel } from "./design-six-view-resize-panel";
import { DesignViewAssignmentBoard } from "./design-view-assignment-board";

function fixture() {
  const design = createBlankDesignPatent();
  const sizes: Array<[DesignPatentViewKind, number, number]> = [
    ["front", 370, 855],
    ["rear", 370, 855],
    ["left", 169, 855],
    ["right", 169, 855],
    ["top", 370, 169],
    ["bottom", 370, 169],
    ["perspective", 999, 999],
  ];
  design.views = sizes.map(([kind], i) => ({
    viewId: `view-${i}`,
    assetId: `asset-${i}`,
    kind,
    label: kind,
    expression: "line-drawing",
    subjectBounds: null,
    subjectBoundsSource: null,
    subjectBoundsConfirmed: false,
    operations: [],
    note: null,
  }));
  const assets: AssetDescriptor[] = sizes.map(([, widthPx, heightPx], i) => ({
    assetId: `asset-${i}`,
    kind: "image",
    originalName: `${i}.png`,
    mediaType: "image/png",
    extension: "png",
    byteLength: 1,
    sha256: "A".repeat(64),
    widthPx,
    heightPx,
    previewByteLength: 1,
    previewSha256: "B".repeat(64),
  }));
  return { design, assets, onAssign: vi.fn(), onPreview: vi.fn() };
}

test("colors complete-image pixel dimensions by physical axis only in the six-view panel", () => {
  const { container } = render(<DesignViewAssignmentBoard {...fixture()} />);
  expect(container.querySelectorAll('[data-dimension="length"]')).toHaveLength(4);
  expect(container.querySelectorAll('[data-dimension="width"]')).toHaveLength(4);
  expect(container.querySelectorAll('[data-dimension="height"]')).toHaveLength(4);
  expect(
    container.querySelector('[data-position="top"] [data-dimension="width"]')?.textContent,
  ).toBe("169");
  expect(
    container.querySelector('[data-position="left"] [data-dimension="width"]')?.textContent,
  ).toBe("169");
  expect(container.querySelectorAll(".is-dimension-mismatch")).toHaveLength(0);
  expect(within(container.querySelector("fieldset")!).getByText("999 × 999 px")).toBeDefined();
});

test("marks only the minority outlier, clears after correction, and ignores missing images", () => {
  const props = fixture();
  props.assets[2]!.widthPx = 170;
  const { container, rerender } = render(<DesignViewAssignmentBoard {...props} />);
  expect(container.querySelectorAll('[data-dimension="width"].is-dimension-mismatch')).toHaveLength(
    1,
  );
  expect(
    container.querySelectorAll('[data-dimension="length"].is-dimension-mismatch'),
  ).toHaveLength(0);
  expect(
    container.querySelectorAll('[data-dimension="height"].is-dimension-mismatch'),
  ).toHaveLength(0);
  expect(container.querySelector(".is-dimension-mismatch")?.getAttribute("title")).toContain(
    "宽度不一致",
  );
  props.assets[2]!.widthPx = 169;
  props.design.views = props.design.views.filter((v) => v.kind !== "bottom");
  rerender(<DesignViewAssignmentBoard {...props} />);
  expect(container.querySelectorAll(".is-dimension-mismatch")).toHaveLength(0);
});

test.each(["length", "height"])("flags outlier %s values independently", (dimension) => {
  const props = fixture();
  if (dimension === "length") props.assets[0]!.widthPx++;
  else props.assets[0]!.heightPx++;
  const { container } = render(<DesignViewAssignmentBoard {...props} />);
  expect(
    container.querySelectorAll(`.is-dimension-mismatch[data-dimension="${dimension}"]`),
  ).toHaveLength(1);
  expect(container.querySelectorAll(".is-dimension-mismatch")).toHaveLength(1);
});

test("clicking a dimension highlights the same axis, switches axis and toggles off without hiding red outliers", () => {
  const props = fixture();
  props.assets[2]!.widthPx = 170;
  const { container } = render(<DesignViewAssignmentBoard {...props} />);
  fireEvent.click(container.querySelector('[data-position="top"] [data-dimension="width"]')!);
  expect(container.querySelectorAll('[data-dimension="width"][aria-pressed="true"]')).toHaveLength(
    4,
  );
  expect(container.querySelectorAll(".is-dimension-highlighted")).toHaveLength(4);
  expect(
    container.querySelectorAll(".is-dimension-highlighted.is-dimension-mismatch"),
  ).toHaveLength(1);
  fireEvent.click(container.querySelector('[data-dimension="height"]')!);
  expect(container.querySelectorAll('[data-dimension="height"][aria-pressed="true"]')).toHaveLength(
    4,
  );
  expect(container.querySelectorAll('[data-dimension="width"][aria-pressed="true"]')).toHaveLength(
    0,
  );
  fireEvent.click(container.querySelector('[data-dimension="height"]')!);
  expect(container.querySelectorAll(".is-dimension-highlighted")).toHaveLength(0);
});

test("with three comparable images flags one outlier; without a majority flags the ambiguous axis", () => {
  const props = fixture();
  props.design.views = props.design.views.filter((v) => v.kind !== "bottom");
  props.assets[2]!.widthPx = 170;
  const { container, rerender } = render(<DesignViewAssignmentBoard {...props} />);
  expect(container.querySelectorAll(".is-dimension-mismatch")).toHaveLength(1);
  props.assets[3]!.widthPx = 171;
  rerender(<DesignViewAssignmentBoard {...props} />);
  expect(container.querySelectorAll(".is-dimension-mismatch")).toHaveLength(3);
  expect(container.textContent).toContain("宽度不一致（无多数一致值）");
});

test("two against two does not arbitrarily choose the correct pair", () => {
  const props = fixture();
  props.assets[2]!.widthPx = 170;
  props.assets[3]!.widthPx = 170;
  const { container } = render(<DesignViewAssignmentBoard {...props} />);
  expect(container.querySelectorAll(".is-dimension-mismatch")).toHaveLength(4);
});

test("compares applied image pixels, not original pixels or subject bounds; unknown sizes are skipped", () => {
  const props = fixture();
  props.assets[0]!.widthPx = 999;
  props.design.views[0]!.subjectBounds = { leftPx: 0, topPx: 0, widthPx: 2, heightPx: 3 };
  props.design.views[0]!.editor = {
    version: 1,
    sourceAssetId: "asset-0",
    saved: null,
    recovery: null,
    applied: {
      revisionId: "revision",
      projectAssetId: "project",
      imageAssetId: "applied",
      createdAt: "2026-11-04T00:00:00Z",
      widthPx: 370,
      heightPx: 855,
    },
  };
  props.assets = props.assets.filter((asset) => asset.assetId !== "asset-2");
  const { container } = render(<DesignViewAssignmentBoard {...props} />);
  expect(container.querySelectorAll(".is-dimension-mismatch")).toHaveLength(0);
  expect(
    container.querySelector('[data-position="front"] [data-dimension="length"]')?.textContent,
  ).toBe("370");
});

test("shows the processed size of an unchanged legacy view instead of the source size", () => {
  const props = fixture();
  props.assets[0]!.widthPx = 855;
  props.assets[0]!.heightPx = 370;
  props.design.views[0]!.operations = [{ kind: "rotate", degrees: 90 }];
  const { container } = render(
    <SixViewPreviewProvider
      design={props.design}
      assets={props.assets}
      previewUrls={{}}
      processedSizes={{ "view-0": { widthPx: 370, heightPx: 855 } }}
    >
      <DesignViewAssignmentBoard {...props} />
    </SixViewPreviewProvider>,
  );
  expect(
    container.querySelector('[data-position="front"] [data-dimension="length"]')?.textContent,
  ).toBe("370");
  expect(container.querySelectorAll(".is-dimension-mismatch")).toHaveLength(0);
});

test("links three targets from the values at activation and allows independent edits when off", () => {
  const props = fixture();
  const { getByRole } = render(
    <SixViewPreviewProvider design={props.design} assets={props.assets} previewUrls={{}}>
      <DesignSixViewResizePanel disabled={false} onApply={vi.fn()} onCorrection={vi.fn()} />
    </SixViewPreviewProvider>,
  );
  const panel = within(getByRole("form", { name: "六视图尺寸统一" }));
  const width = panel.getByRole<HTMLInputElement>("textbox", { name: "目标长度（像素）" });
  const height = panel.getByRole<HTMLInputElement>("textbox", { name: "目标高度（像素）" });
  const depth = panel.getByRole<HTMLInputElement>("textbox", { name: "目标宽度（像素）" });
  const link = panel.getByRole<HTMLInputElement>("checkbox", { name: "等比缩放" });
  expect(link.checked).toBe(true);
  fireEvent.change(depth, { target: { value: "338" } });
  expect([width.value, height.value]).toEqual(["740", "1710"]);
  fireEvent.click(panel.getByRole("button", { name: "恢复默认值" }));
  fireEvent.click(link);
  expect(link.checked).toBe(false);
  fireEvent.change(width, { target: { value: "400" } });
  expect(height.value).toBe("855");
  fireEvent.click(link);
  fireEvent.change(depth, { target: { value: "338" } });
  expect([width.value, height.value]).toEqual(["800", "1710"]);
  fireEvent.change(height, { target: { value: "900" } });
  expect([width.value, depth.value]).toEqual(["421", "178"]);
  fireEvent.change(width, { target: { value: "" } });
  expect([height.value, depth.value]).toEqual(["900", "178"]);
  fireEvent.change(width, { target: { value: "400" } });
  expect([height.value, depth.value]).toEqual(["855", "169"]);
  fireEvent.click(link);
  fireEvent.change(width, { target: { value: "420" } });
  expect([height.value, depth.value]).toEqual(["855", "169"]);
});

test("prioritizes changed views and folds other sizes without changing the batch", async () => {
  const { design, assets } = fixture();
  assets[1]!.widthPx = 360;
  design.views = design.views.filter((view) => view.kind !== "right");
  const apply = vi.fn().mockResolvedValue(1);
  const { getByRole } = render(
    <SixViewPreviewProvider design={design} assets={assets} previewUrls={{}}>
      <DesignSixViewResizePanel disabled={false} onApply={apply} onCorrection={vi.fn()} />
    </SixViewPreviewProvider>,
  );
  const panel = within(getByRole("form", { name: "六视图尺寸统一" }));
  const preview = within(panel.getByRole("group", { name: "尺寸变化预览" }));
  const rest = preview.getByText("其他视图（5）").closest("details")!;
  expect(rest.open).toBe(false);
  expect(within(rest).getByText("未分配")).toBeDefined();
  expect(preview.getByText("360 × 855 → 370 × 855").closest("details")).toBeNull();
  expect(preview.getByText("1 张会拉伸，可能改变外形。")).toBeDefined();
  fireEvent.click(panel.getByRole("button", { name: "应用到六视图" }));
  expect(apply).toHaveBeenCalledOnce();
  expect(
    apply.mock.calls[0]![0].items.filter((item: { change: string }) => item.change !== "same"),
  ).toHaveLength(1);
  await panel.findByText("已调整 1 张图片，可整批撤销。");
});
