import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { createBlankDesignPatent } from "../../../../shared/patent/design-patent";
import { SixViewPreviewProvider } from "../six-view-preview";
import { DesignImportStep } from "./design-import-step";

test("keeps the model visible in both preview sizes even when a prior collapse was saved", () => {
  const key = "design-six-view-collapsed";
  localStorage.setItem(key, "true");
  try {
    const design = createBlankDesignPatent();
    render(
      <SixViewPreviewProvider design={design} assets={[]} previewUrls={{}}>
        <DesignImportStep design={design} assets={[]} onImport={vi.fn()} onAssign={vi.fn()} />
      </SixViewPreviewProvider>,
    );
    const model = within(screen.getByRole("region", { name: "六视图尺寸预览" }));
    const toggle = model.getByRole("button", { name: "放大三维视图" });
    expect(model.queryByRole("button", { name: "收起三维模型" })).toBeNull();
    expect(model.getByRole("img")).toBeTruthy();
    fireEvent.click(toggle);
    expect(model.getByRole("button", { name: "恢复默认大小" })).toBe(toggle);
    expect(model.getByRole("img")).toBeTruthy();
    fireEvent.click(toggle);
    expect(model.getByRole("button", { name: "放大三维视图" })).toBe(toggle);
    expect(model.getByRole("img")).toBeTruthy();
    expect(localStorage.getItem(key)).toBe("true");
  } finally {
    localStorage.removeItem(key);
  }
});

test("uses a tighter model frame and opens a wide overlay without scaling the caption", () => {
  const design = createBlankDesignPatent();
  const { container } = render(
    <SixViewPreviewProvider design={design} assets={[]} previewUrls={{}}>
      <DesignImportStep design={design} assets={[]} onImport={vi.fn()} onAssign={vi.fn()} />
    </SixViewPreviewProvider>,
  );
  const model = screen.getByRole("region", { name: "六视图尺寸预览" });
  const workspace = container.querySelector<HTMLElement>(".design-import-step")!;
  vi.spyOn(workspace, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 900, 800));
  vi.spyOn(model, "getBoundingClientRect").mockReturnValue(new DOMRect(600, 100, 300, 270));
  const surface = model.querySelector<HTMLElement>(".six-view-preview__surface")!;
  // Hot updates can leave the old floating dimensions on the mounted preview.
  Object.assign(surface.style, { width: "525px", height: "420px", transform: "scale(2)" });

  const [left, top, width, height] = screen
    .getByRole("img")
    .getAttribute("viewBox")!
    .split(" ")
    .map(Number);
  expect(width).toBeLessThan(180);
  expect(height).toBeLessThan(180);
  for (const polygon of screen
    .getByRole("img")
    .querySelectorAll("[data-face] > polygon:first-of-type")) {
    for (const point of polygon.getAttribute("points")!.split(" ")) {
      const [x, y] = point.split(",").map(Number);
      expect(x).toBeGreaterThan(left!);
      expect(x).toBeLessThan(left! + width!);
      expect(y).toBeGreaterThan(top!);
      expect(y).toBeLessThan(top! + height!);
    }
  }
  fireEvent.click(screen.getByRole("button", { name: "放大三维视图" }));
  expect(model.dataset.expanded).toBe("true");
  expect(model.style.getPropertyValue("--design-inspector-overlay-width")).toBe("680px");
  expect(surface.style.width).toBe("");
  expect(surface.style.height).toBe("");
  expect(surface.style.transform).toBe("");
  expect(model.querySelector<HTMLElement>(".six-view-preview__caption")!.style.transform).toBe("");
  fireEvent.keyDown(document, { key: "Escape" });
  expect(model.dataset.expanded).toBe("false");
  expect(model.style.getPropertyValue("--design-inspector-overlay-width")).toBe("");
});

test("puts a tabbed view inspector above holding without moving the image board into it", async () => {
  const user = userEvent.setup();
  const design = createBlankDesignPatent();
  render(
    <SixViewPreviewProvider design={design} assets={[]} previewUrls={{}}>
      <DesignImportStep
        design={design}
        assets={[]}
        onImport={vi.fn()}
        onAssign={vi.fn()}
        onResizeSixViews={vi.fn()}
        onCorrection={vi.fn()}
      />
    </SixViewPreviewProvider>,
  );
  const inspector = screen.getByRole("region", { name: "视图核对" });
  const holding = screen.getByRole("region", { name: "图片暂存区" });
  expect(inspector.nextElementSibling).toBe(holding);
  expect(within(screen.getByRole("region", { name: "视图板" })).queryByRole("img")).toBeNull();
  const modelTab = within(inspector).getByRole("tab", {
    name: "三维预览",
    selected: true,
  });
  const sizeTab = within(inspector).getByRole("tab", {
    name: "尺寸统一",
    selected: false,
  });
  expect(within(inspector).getByRole("img", { name: "可旋转的六视图模型" })).toBeTruthy();
  await user.click(within(inspector).getByRole("button", { name: "放大三维视图" }));
  await user.click(sizeTab);
  const panel = within(inspector).getByRole("form", { name: "六视图尺寸统一" });
  const target = within(panel).getByRole<HTMLInputElement>("textbox", {
    name: "目标长度（像素）",
  });
  await user.type(target, "400");
  expect(within(inspector).queryByRole("img")).toBeNull();
  await user.click(modelTab);
  expect(within(inspector).getByRole("region", { name: "六视图尺寸预览" }).dataset.expanded).toBe(
    "true",
  );
  expect(within(inspector).queryByRole("form")).toBeNull();
  modelTab.focus();
  await user.keyboard("{ArrowRight}");
  expect(sizeTab).toBe(document.activeElement);
  expect(sizeTab.getAttribute("aria-selected")).toBe("true");
  expect(
    within(panel).getByRole<HTMLInputElement>("textbox", {
      name: "目标长度（像素）",
    }).value,
  ).toBe("400");
});

test("lays out perspective views in one row and orthographic views as an unfolded box", () => {
  render(
    <DesignImportStep
      design={createBlankDesignPatent()}
      assets={[]}
      onImport={vi.fn()}
      onAssign={vi.fn()}
    />,
  );

  const perspective = screen.getByRole("group", { name: "立体图" });
  expect(
    within(perspective)
      .getAllByRole("article")
      .map((item) => item.getAttribute("aria-label")),
  ).toEqual(["立体图1：待分配", "立体图2：待分配", "立体图3：待分配"]);

  const unfolded = screen.getByRole("group", { name: "六视图展开布局" });
  const positions = {
    俯视图: "top",
    左视图: "left",
    主视图: "front",
    右视图: "right",
    仰视图: "bottom",
    后视图: "rear",
  };
  for (const [label, position] of Object.entries(positions)) {
    expect(
      within(unfolded)
        .getByRole("article", { name: `${label}：待分配` })
        .getAttribute("data-position"),
    ).toBe(position);
  }
  expect(screen.getByText("将图片拖到此处暂存")).toBeDefined();
});

test("shows import, assignment board and holding area while requiring confirmation for a filename suggestion", async () => {
  const user = userEvent.setup();
  const design = createBlankDesignPatent();
  design.views = [
    {
      viewId: "00000000-0000-4000-8000-000000000101",
      kind: "unassigned",
      label: "产品_主视图.png",
      assetId: "00000000-0000-4000-8000-000000000201",
      expression: "line-drawing",
      subjectBounds: null,
      subjectBoundsSource: null,
      subjectBoundsConfirmed: false,
      operations: [],
      note: null,
    },
  ];
  const onAssign = vi.fn();
  render(
    <DesignImportStep
      design={design}
      assets={[
        {
          assetId: design.views[0]!.assetId,
          kind: "image",
          originalName: "产品_主视图.png",
          mediaType: "image/png",
          extension: "png",
          byteLength: 1,
          sha256: "A".repeat(64),
          widthPx: 1,
          heightPx: 1,
          previewByteLength: 1,
          previewSha256: "B".repeat(64),
        },
      ]}
      onImport={vi.fn()}
      onAssign={onAssign}
      onRemove={vi.fn()}
    />,
  );

  expect(screen.getByRole("region", { name: "导入素材" })).toBeDefined();
  expect(screen.getByRole("region", { name: "视图板" })).toBeDefined();
  expect(screen.getByRole("region", { name: "图片暂存区" })).toBeDefined();
  expect(screen.queryByRole("region", { name: "当前图片" })).toBeNull();
  expect(screen.queryByText("文件名包含“主视图”")).toBeNull();
  expect(screen.getByRole("button", { name: "删除产品_主视图.png" }).textContent).toBe("✕");
  expect(screen.getByText("拖动图片到对应视图")).toBeDefined();
  expect(screen.queryByRole("button", { name: "确认分配到主视图" })).toBeNull();
  expect(onAssign).not.toHaveBeenCalled();

  fireEvent.drop(screen.getByRole("article", { name: "主视图：待分配" }), {
    dataTransfer: { getData: () => design.views[0]!.viewId },
  });
  expect(onAssign).toHaveBeenCalledWith(design.views[0]!.viewId, "front");
});

test("uses the immutable asset filename for suggestions and supports drag swap plus inspector move to holding", async () => {
  const design = createBlankDesignPatent();
  design.views = [
    {
      viewId: "00000000-0000-4000-8000-000000000101",
      kind: "front",
      label: "主视图",
      assetId: "00000000-0000-4000-8000-000000000201",
      expression: "line-drawing",
      subjectBounds: null,
      subjectBoundsSource: null,
      subjectBoundsConfirmed: false,
      operations: [],
      note: null,
    },
    {
      viewId: "00000000-0000-4000-8000-000000000102",
      kind: "unassigned",
      label: "待分配.png",
      assetId: "00000000-0000-4000-8000-000000000202",
      expression: "line-drawing",
      subjectBounds: null,
      subjectBoundsSource: null,
      subjectBoundsConfirmed: false,
      operations: [],
      note: null,
    },
  ];
  const onAssign = vi.fn();
  render(
    <DesignImportStep
      design={design}
      assets={[
        {
          assetId: design.views[0]!.assetId,
          kind: "image",
          originalName: "chair.png",
          mediaType: "image/png",
          extension: "png",
          byteLength: 1,
          sha256: "A".repeat(64),
          widthPx: 1,
          heightPx: 1,
          previewByteLength: 1,
          previewSha256: "B".repeat(64),
        },
        {
          assetId: design.views[1]!.assetId,
          kind: "image",
          originalName: "待分配.png",
          mediaType: "image/png",
          extension: "png",
          byteLength: 1,
          sha256: "C".repeat(64),
          widthPx: 1,
          heightPx: 1,
          previewByteLength: 1,
          previewSha256: "D".repeat(64),
        },
      ]}
      onImport={vi.fn()}
      onAssign={onAssign}
    />,
  );

  expect(screen.getByText("未识别到视图标记，请手动分配。")).toBeDefined();
  const moveToHolding = {
    getData: vi.fn(() => design.views[0]!.viewId),
    setData: vi.fn(),
    effectAllowed: "move",
    dropEffect: "move",
  };
  fireEvent.drop(screen.getByRole("region", { name: "图片暂存区" }), {
    dataTransfer: moveToHolding,
  });
  expect(onAssign).toHaveBeenCalledWith(design.views[0]!.viewId, "unassigned");

  const transfer = {
    getData: vi.fn(() => design.views[1]!.viewId),
    setData: vi.fn(),
    effectAllowed: "move",
    dropEffect: "move",
  };
  fireEvent.dragStart(screen.getByRole("article", { name: "主视图：主视图" }), {
    dataTransfer: transfer,
  });
  fireEvent.drop(screen.getByRole("article", { name: "主视图：主视图" }), {
    dataTransfer: transfer,
  });
  expect(onAssign).toHaveBeenLastCalledWith(design.views[1]!.viewId, "front");
});

test("shows persisted pending automatic assignments after rerender and clears them with confirm all", async () => {
  const user = userEvent.setup();
  const design = createBlankDesignPatent();
  design.views = [
    {
      viewId: "00000000-0000-4000-8000-000000000103",
      kind: "front",
      label: "主视图",
      assetId: "00000000-0000-4000-8000-000000000203",
      expression: "line-drawing",
      subjectBounds: null,
      subjectBoundsSource: null,
      subjectBoundsConfirmed: false,
      operations: [],
      note: null,
    },
  ];
  const assets = [
    {
      assetId: design.views[0]!.assetId,
      kind: "image" as const,
      originalName: "chair_front.png",
      mediaType: "image/png" as const,
      extension: "png" as const,
      byteLength: 1,
      sha256: "A".repeat(64),
      widthPx: 1,
      heightPx: 1,
      previewByteLength: 1,
      previewSha256: "B".repeat(64),
    },
  ];
  const pending = {
    [design.views[0]!.viewId]: { kind: "front" as const, evidence: "文件名包含“主视图”" },
  };
  const rendered = render(
    <DesignImportStep
      design={design}
      assets={assets}
      autoSuggested={pending}
      onConfirmAll={vi.fn()}
      onImport={vi.fn()}
      onAssign={vi.fn()}
    />,
  );

  expect(screen.queryByText(/文件名包含“主视图”/u)).toBeNull();
  expect(screen.getByRole("button", { name: "确认主视图自动匹配" })).toBeDefined();
  expect(screen.getByText("chair_front.png")).toBeDefined();
  rendered.rerender(
    <DesignImportStep
      design={design}
      assets={assets}
      autoSuggested={pending}
      onConfirmAll={() =>
        rendered.rerender(
          <DesignImportStep
            design={design}
            assets={assets}
            onImport={vi.fn()}
            onAssign={vi.fn()}
          />,
        )
      }
      onImport={vi.fn()}
      onAssign={vi.fn()}
    />,
  );
  await user.click(screen.getByRole("button", { name: "确认全部自动匹配" }));
  expect(screen.queryByText(/文件名包含“主视图”/u)).toBeNull();
  expect(screen.queryByRole("button", { name: "确认全部自动匹配" })).toBeNull();
});

test("assigns held pictures by dragging without a manual assignment control", async () => {
  const design = createBlankDesignPatent();
  design.views = [
    {
      viewId: "00000000-0000-4000-8000-000000000104",
      kind: "unassigned",
      label: "held.png",
      assetId: "00000000-0000-4000-8000-000000000204",
      expression: "line-drawing",
      subjectBounds: null,
      subjectBoundsSource: null,
      subjectBoundsConfirmed: false,
      operations: [],
      note: null,
    },
  ];
  const assets = [
    {
      assetId: design.views[0]!.assetId,
      kind: "image" as const,
      originalName: "held.png",
      mediaType: "image/png" as const,
      extension: "png" as const,
      byteLength: 1,
      sha256: "A".repeat(64),
      widthPx: 1,
      heightPx: 1,
      previewByteLength: 1,
      previewSha256: "B".repeat(64),
    },
  ];
  const onAssign = vi.fn();
  const rendered = render(
    <DesignImportStep design={design} assets={assets} onImport={vi.fn()} onAssign={onAssign} />,
  );
  expect(screen.queryByLabelText("held.png分配位置")).toBeNull();
  expect(screen.queryByRole("button", { name: "确认分配 held.png" })).toBeNull();
  const transfer = { getData: () => design.views[0]!.viewId, setData: vi.fn() };
  fireEvent.dragStart(screen.getByRole("group", { name: "暂存图片：held.png" }), {
    dataTransfer: transfer,
  });
  expect(transfer.setData).toHaveBeenCalledWith(
    "application/x-design-view-id",
    design.views[0]!.viewId,
  );
  fireEvent.drop(screen.getByRole("article", { name: "主视图：待分配" }), {
    dataTransfer: transfer,
  });
  expect(onAssign).toHaveBeenLastCalledWith(design.views[0]!.viewId, "front");
  const moved = {
    ...design,
    views: [{ ...design.views[0]!, kind: "front" as const, label: "主视图" }],
  };
  rendered.rerender(
    <DesignImportStep design={moved} assets={assets} onImport={vi.fn()} onAssign={onAssign} />,
  );
  expect(screen.queryByLabelText("held.png分配位置")).toBeNull();
});

test("refreshes held-image suggestions after a slot becomes occupied", () => {
  const design = createBlankDesignPatent();
  const held = {
    viewId: "00000000-0000-4000-8000-000000000105",
    kind: "unassigned" as const,
    label: "主视图.png",
    assetId: "00000000-0000-4000-8000-000000000205",
    expression: "line-drawing" as const,
    subjectBounds: null,
    subjectBoundsSource: null,
    subjectBoundsConfirmed: false,
    operations: [],
    note: null,
  };
  const assets = [
    {
      assetId: held.assetId,
      kind: "image" as const,
      originalName: "主视图.png",
      mediaType: "image/png" as const,
      extension: "png" as const,
      byteLength: 1,
      sha256: "A".repeat(64),
      widthPx: 1,
      heightPx: 1,
      previewByteLength: 1,
      previewSha256: "B".repeat(64),
    },
  ];
  design.views = [held];
  const rendered = render(
    <DesignImportStep design={design} assets={assets} onImport={vi.fn()} onAssign={vi.fn()} />,
  );
  expect(screen.queryByRole("button", { name: "确认分配到主视图" })).toBeNull();
  design.views.push({
    ...held,
    viewId: "00000000-0000-4000-8000-000000000106",
    kind: "front",
    label: "主视图",
  });
  rendered.rerender(
    <DesignImportStep design={design} assets={assets} onImport={vi.fn()} onAssign={vi.fn()} />,
  );
  expect(screen.queryByRole("button", { name: "确认分配到主视图" })).toBeNull();
  expect(
    within(screen.getByRole("region", { name: "图片暂存区" })).getByText(
      "目标视图已占用，已保留在暂存区。",
    ),
  ).toBeDefined();
});

test("shows complete previews, resolution, large-image dialog and icon deletion on every image", async () => {
  const user = userEvent.setup();
  const design = createBlankDesignPatent();
  design.views = [
    {
      viewId: "00000000-0000-4000-8000-000000000107",
      kind: "front",
      label: "主视图",
      assetId: "00000000-0000-4000-8000-000000000207",
      expression: "line-drawing",
      subjectBounds: null,
      subjectBoundsSource: null,
      subjectBoundsConfirmed: false,
      operations: [],
      note: null,
    },
    {
      viewId: "00000000-0000-4000-8000-000000000108",
      kind: "rear",
      label: "后视图",
      assetId: "00000000-0000-4000-8000-000000000208",
      expression: "line-drawing",
      subjectBounds: null,
      subjectBoundsSource: null,
      subjectBoundsConfirmed: false,
      operations: [],
      note: null,
    },
  ];
  const onRemove = vi.fn();
  render(
    <DesignImportStep
      design={design}
      assets={[
        {
          assetId: design.views[0]!.assetId,
          kind: "image",
          originalName: "front.png",
          mediaType: "image/png",
          extension: "png",
          byteLength: 1,
          sha256: "A".repeat(64),
          widthPx: 1600,
          heightPx: 1200,
          previewByteLength: 1,
          previewSha256: "B".repeat(64),
        },
        {
          assetId: design.views[1]!.assetId,
          kind: "image",
          originalName: "rear.png",
          mediaType: "image/png",
          extension: "png",
          byteLength: 1,
          sha256: "C".repeat(64),
          widthPx: 800,
          heightPx: 1200,
          previewByteLength: 1,
          previewSha256: "D".repeat(64),
        },
      ]}
      previewUrls={{
        [design.views[0]!.viewId]: "blob:front",
        [design.views[1]!.viewId]: "blob:rear",
      }}
      onImport={vi.fn()}
      onAssign={vi.fn()}
      onRemove={onRemove}
    />,
  );

  expect(screen.getByAltText("主视图缩略图").getAttribute("src")).toBe("blob:front");
  expect(screen.getByAltText("后视图缩略图").getAttribute("src")).toBe("blob:rear");
  expect(screen.getByAltText("主视图缩略图").style.width).toBe("100%");
  expect(screen.getByAltText("后视图缩略图").style.width).toBe("50%");
  expect(screen.getByAltText("主视图缩略图").style.maxWidth).toBe("280px");
  expect(screen.getByAltText("后视图缩略图").style.maxWidth).toBe("140px");
  expect(
    screen.getByText(
      (_, element) => element?.tagName === "SMALL" && element.textContent === "1600 × 1200 px",
    ),
  ).toBeDefined();
  expect(
    screen.getByText(
      (_, element) => element?.tagName === "SMALL" && element.textContent === "800 × 1200 px",
    ),
  ).toBeDefined();
  expect(screen.getByAltText("主视图缩略图").getAttribute("height")).toBeNull();
  const frontCard = screen.getByRole("article", { name: "主视图：主视图" });
  const filename = within(frontCard).getByText("front.png");
  const footer = frontCard.querySelector(".design-import-step__slot-footer");
  expect(filename.classList.contains("design-import-step__slot-filename")).toBe(true);
  expect(footer?.firstElementChild?.textContent).toBe("front.png");
  expect(frontCard.querySelector(".design-import-step__status")?.textContent).toBe("主视图");
  expect(within(frontCard).queryByText("已分配")).toBeNull();
  expect(footer?.lastElementChild?.textContent).toBe("1600 × 1200 px");
  expect(frontCard.querySelector(".design-import-step__slot-meta")).toBeNull();

  await user.click(screen.getByRole("button", { name: "查看主视图大图" }));
  expect(screen.getByRole("dialog", { name: "主视图大图预览" })).toBeDefined();
  expect(
    screen.getByRole("dialog", { name: "主视图大图预览" }).closest(".design-import-step"),
  ).toBeNull();
  expect(screen.getByAltText("主视图大图").getAttribute("src")).toBe("blob:front");
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog", { name: "主视图大图预览" })).toBeNull();

  const deleteButton = screen.getByRole("button", { name: "删除主视图" });
  expect(deleteButton.textContent).toBe("✕");
  expect(deleteButton.querySelector("svg")).toBeNull();
  await user.click(deleteButton);
  expect(onRemove).toHaveBeenCalledWith(design.views[0]!.viewId);
});

test("bounds tall view previews with one pixel scale instead of independently stretching them", () => {
  const design = createBlankDesignPatent();
  design.views = (["front", "left"] as const).map((kind, index) => ({
    viewId: `tall-${kind}`,
    kind,
    label: kind,
    assetId: `asset-${index}`,
    expression: "line-drawing",
    subjectBounds: null,
    subjectBoundsSource: null,
    subjectBoundsConfirmed: false,
    operations: [],
    note: null,
  }));
  const assets = design.views.map((view, index) => ({
    assetId: view.assetId,
    kind: "image" as const,
    originalName: `${view.kind}.png`,
    mediaType: "image/png" as const,
    extension: "png" as const,
    byteLength: 1,
    sha256: "A".repeat(64),
    widthPx: index === 0 ? 1000 : 500,
    heightPx: 10000,
    previewByteLength: 1,
    previewSha256: "B".repeat(64),
  }));
  render(
    <DesignImportStep
      design={design}
      assets={assets}
      previewUrls={{ "tall-front": "blob:front", "tall-left": "blob:left" }}
      onImport={vi.fn()}
      onAssign={vi.fn()}
    />,
  );
  const front = screen.getByAltText("主视图缩略图");
  const left = screen.getByAltText("左视图缩略图");
  expect(front.style.maxWidth).toBe("24px");
  expect(left.style.maxWidth).toBe("12px");
  expect(front.style.width).toBe("100%");
  expect(left.style.width).toBe("50%");
});
