import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import type { AssetDescriptor } from "../../../shared/document/model";
import { createBlankDesignPatent } from "../../../shared/patent/design-patent";
import { setViewOmission } from "../../../shared/patent/design-view-omissions";
import { DesignImportStep } from "./import/design-import-step";
import { DesignViewAssignmentBoard } from "./import/design-view-assignment-board";
import { SixViewPreview, SixViewPreviewProvider } from "./six-view-preview";
import { useSixViewPreview } from "./six-view-preview-context";

beforeEach(() => localStorage.removeItem("design-six-view-collapsed"));

test("provides a drag handle for the retouch overlay without hijacking model rotation", () => {
  const data = fixture();
  render(
    <SixViewPreviewProvider design={data.design} assets={data.assets} previewUrls={{}}>
      <SixViewPreview />
    </SixViewPreviewProvider>,
  );
  expect(screen.getByTitle("拖动移动三维预览，双击复位")).toBeDefined();
});
test("renders a mirrored omitted face using the real source identity and no extra editor document", () => {
  const data = fixture();
  data.design.views = data.design.views.filter((view) => view.kind !== "right");
  const design = setViewOmission(data.design, "right", "symmetric");
  let model: ReturnType<typeof useSixViewPreview>;
  function Probe() {
    model = useSixViewPreview();
    return null;
  }
  const ui = render(
    <SixViewPreviewProvider
      design={design}
      assets={data.assets}
      previewUrls={{ left: "blob:left" }}
    >
      <Probe />
    </SixViewPreviewProvider>,
  );
  expect(model!.model.faces.find((face) => face.kind === "right")?.image).toMatchObject({
    viewId: "left",
    omitted: true,
    mirror: "x",
    url: "blob:left",
  });
  expect(design.views).toHaveLength(5);
  design.views = design.views.map((view) =>
    view.kind === "left" ? { ...view, kind: "unassigned" as const } : view,
  );
  ui.rerender(
    <SixViewPreviewProvider
      design={design}
      assets={data.assets}
      previewUrls={{ left: "blob:left" }}
    >
      <Probe />
    </SixViewPreviewProvider>,
  );
  expect(model!.model.faces.find((face) => face.kind === "right")?.image).toBeUndefined();
});

test("marks a valid unseen face as omitted and compares edges using the remaining real images", () => {
  const data = fixture();
  data.design.views = data.design.views.filter((view) => view.kind !== "right");
  const show = (design: typeof data.design, assets = data.assets) => (
    <SixViewPreviewProvider design={design} assets={assets} previewUrls={{}}>
      <SixViewPreview />
    </SixViewPreviewProvider>
  );
  const omitted = setViewOmission(data.design, "right", "not-visible-during-use");
  const ui = render(show(omitted));
  const face = () => ui.container.querySelector('[data-face="right"]')!;
  const edges = () =>
    [...face().querySelectorAll("[data-edge]")].map((edge) => edge.getAttribute("data-edge"));
  expect(face().getAttribute("data-omitted")).toBe("true");
  expect(face().getAttribute("aria-label")).toContain("已省略");
  expect(face().querySelector("image")).toBeNull();
  expect(edges()).toEqual(["matched", "matched", "matched", "matched"]);
  ui.rerender(
    show(
      omitted,
      data.assets.map((asset) =>
        asset.assetId === "left" ? { ...asset, heightPx: asset.heightPx + 1 } : asset,
      ),
    ),
  );
  expect(edges()).toEqual(["matched", "mismatch", "matched", "mismatch"]);
  ui.rerender(show(data.design));
  expect(face().getAttribute("aria-label")).toContain("未分配");
  expect(edges()).toEqual(["unknown", "unknown", "unknown", "unknown"]);
});

test("offers omission choices only for missing orthographic views with a real opposite reference", () => {
  const data = fixture();
  data.design.views = data.design.views.filter((view) => view.kind !== "right");
  const set = vi.fn();
  render(
    <DesignViewAssignmentBoard
      design={data.design}
      assets={data.assets}
      onPreview={vi.fn()}
      onAssign={vi.fn()}
      onOmission={set}
    />,
  );
  fireEvent.change(screen.getByRole("combobox", { name: "右视图省略方式" }), {
    target: { value: "same" },
  });
  expect(set).toHaveBeenCalledWith("right", "same");
  fireEvent.change(screen.getByRole("combobox", { name: "右视图省略方式" }), {
    target: { value: "symmetric" },
  });
  expect(set).toHaveBeenCalledWith("right", "symmetric");
});

test("keeps the current omission selected and permits changing or cancelling it directly", () => {
  const data = fixture();
  data.design.views = data.design.views.filter((view) => view.kind !== "right");
  const update = vi.fn();
  const ui = (design: typeof data.design) => (
    <DesignViewAssignmentBoard
      design={design}
      assets={data.assets}
      onPreview={vi.fn()}
      onAssign={vi.fn()}
      onOmission={update}
    />
  );
  const rendered = render(ui(setViewOmission(data.design, "right", "same")));
  let select = screen.getByRole("combobox", { name: "右视图省略方式" }) as HTMLSelectElement;
  expect(select.value).toBe("same");
  fireEvent.change(select, { target: { value: "symmetric" } });
  expect(update).toHaveBeenLastCalledWith("right", "symmetric");
  rendered.rerender(ui(setViewOmission(data.design, "right", "symmetric")));
  select = screen.getByRole("combobox", { name: "右视图省略方式" }) as HTMLSelectElement;
  expect(select.value).toBe("symmetric");
  fireEvent.change(select, { target: { value: "" } });
  expect(update).toHaveBeenLastCalledWith("right", null);
  rendered.rerender(ui(data.design));
  expect(
    (screen.getByRole("combobox", { name: "右视图省略方式" }) as HTMLSelectElement).value,
  ).toBe("");
});

test("confirms unseen omissions without native modal and keeps only the dropdown in the compact footer", () => {
  const data = fixture();
  data.design.views = data.design.views.filter((view) => view.kind !== "right");
  const update = vi.fn();
  const ui = (design: typeof data.design) => (
    <DesignViewAssignmentBoard
      design={design}
      assets={data.assets}
      onPreview={vi.fn()}
      onAssign={vi.fn()}
      onOmission={update}
    />
  );
  const rendered = render(ui(data.design));
  const select = screen.getByRole("combobox", { name: "右视图省略方式" }) as HTMLSelectElement;
  fireEvent.change(select, { target: { value: "not-visible-during-use" } });
  expect(update).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: /^取消$/ }));
  expect(select.value).toBe("");
  fireEvent.change(select, { target: { value: "not-visible-during-use" } });
  fireEvent.click(screen.getByRole("button", { name: /^确认省略$/ }));
  expect(update).toHaveBeenLastCalledWith("right", "not-visible-during-use");
  rendered.rerender(ui(setViewOmission(data.design, "right", "not-visible-during-use")));
  const card = screen.getByRole("article", { name: "右视图：待分配" });
  expect(card.querySelector(".design-import-step__slot-footer")).toBeNull();
  expect(card.querySelector(".design-import-step__omission-actions small")).toBeNull();
  expect(
    (screen.getByRole("combobox", { name: "右视图省略方式" }) as HTMLSelectElement).value,
  ).toBe("not-visible-during-use");
  fireEvent.change(screen.getByRole("combobox", { name: "右视图省略方式" }), {
    target: { value: "symmetric" },
  });
  expect(update).toHaveBeenLastCalledWith("right", "symmetric");
});

test("remembers model collapse across remounts and restores through its corner entry", () => {
  const ui = (
    <SixViewPreviewProvider design={createBlankDesignPatent()} assets={[]} previewUrls={{}}>
      <SixViewPreview />
    </SixViewPreviewProvider>
  );
  const first = render(ui);
  fireEvent.click(screen.getByRole("button", { name: "收起三维模型" }));
  expect(localStorage.getItem("design-six-view-collapsed")).toBe("true");
  first.unmount();
  render(ui);
  expect(screen.getByRole("button", { name: "展开三维模型" })).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "展开三维模型" }));
  expect(localStorage.getItem("design-six-view-collapsed")).toBe("false");
  expect(screen.getByRole("img", { name: "可旋转的六视图模型" })).toBeDefined();
});

function fixture() {
  const design = createBlankDesignPatent();
  const kinds = ["front", "rear", "left", "right", "top", "bottom"] as const;
  design.views = kinds.map((kind) => ({
    viewId: kind,
    assetId: kind,
    kind,
    label: kind,
    expression: "line-drawing",
    subjectBounds: null,
    subjectBoundsSource: null,
    subjectBoundsConfirmed: false,
    operations: [],
    note: null,
  }));
  const assets: AssetDescriptor[] = kinds.map((kind) => ({
    assetId: kind,
    kind: "image",
    originalName: `${kind}.png`,
    mediaType: "image/png",
    extension: "png",
    byteLength: 1,
    sha256: "A".repeat(64),
    previewByteLength: 1,
    previewSha256: "B".repeat(64),
    widthPx: kind === "left" || kind === "right" ? 60 : 100,
    heightPx: kind === "top" || kind === "bottom" ? 60 : 200,
  }));
  return { design, assets };
}

test("empty preview is available without creating a document or activating an empty face", () => {
  const activate = vi.fn();
  render(
    <SixViewPreviewProvider design={createBlankDesignPatent()} assets={[]} previewUrls={{}}>
      <SixViewPreview onActivate={activate} />
    </SixViewPreviewProvider>,
  );
  expect(screen.getByRole("region", { name: "六视图尺寸预览" })).toBeDefined();
  expect(document.querySelector(".six-view-preview__header")).toBeNull();
  expect(document.querySelector(".six-view-preview__status")).toBeNull();
  expect(screen.queryByText("按图片像素尺寸比对，含白边")).toBeNull();
  expect(
    Number(document.querySelector("[data-empty-face-label]")?.getAttribute("font-size")),
  ).toBeLessThanOrEqual(7);
  expect(document.querySelector("[data-empty-face-label]")?.getAttribute("clip-path")).toMatch(
    /^url\(#/,
  );
  fireEvent.click(screen.getByRole("button", { name: "定位主视图（未分配）" }));
  expect(activate).not.toHaveBeenCalled();
});

test("the orientation label follows the face normal, independently of selected images", () => {
  render(
    <SixViewPreviewProvider design={createBlankDesignPatent()} assets={[]} previewUrls={{}}>
      <SixViewPreview />
    </SixViewPreviewProvider>,
  );
  expect(document.querySelector("[data-facing-label]")?.textContent).toBe("主视图");
  expect(
    document.querySelector("[data-facing-label]")?.closest(".six-view-preview__caption"),
  ).not.toBeNull();
  const model = screen.getByRole("img", { name: "可旋转的六视图模型" });
  for (let i = 0; i < 9; i++) fireEvent.keyDown(model, { key: "ArrowRight" });
  expect(document.querySelector("[data-facing-label]")?.textContent).toBe("左视图");
});

test("model enlargement toggles and dismisses on outside interaction, not rotation", () => {
  render(
    <SixViewPreviewProvider design={createBlankDesignPatent()} assets={[]} previewUrls={{}}>
      <SixViewPreview />
    </SixViewPreviewProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "放大三维视图" }));
  expect(screen.queryByRole("button", { name: "放大三维视图" })).toBeNull();
  expect(document.querySelector(".six-view-preview")?.getAttribute("data-expanded")).toBe("true");
  const model = screen.getByRole("img", { name: "可旋转的六视图模型" });
  fireEvent.pointerDown(model, { button: 0, pointerId: 1, clientX: 20, clientY: 20 });
  fireEvent.pointerMove(model, { pointerId: 1, clientX: 50, clientY: 30 });
  fireEvent.pointerUp(model, { pointerId: 1 });
  expect(screen.getByRole("button", { name: "收起三维模型" })).toBeDefined();
  fireEvent.pointerDown(document.body);
  expect(screen.getByRole("button", { name: "放大三维视图" })).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "放大三维视图" }));
  fireEvent.click(screen.getByRole("button", { name: "收起三维模型" }));
  expect(screen.queryByRole("img", { name: "可旋转的六视图模型" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "展开三维模型" }));
  expect(screen.getByRole("button", { name: "放大三维视图" })).toBeDefined();
});

test("moving away or changing focus does not dismiss; authenticated canvas input does", () => {
  render(
    <div className="klecks-panels__canvas">
      <iframe title="test canvas" src="patent-app://editor/index.html#input-test" />
      <SixViewPreviewProvider design={createBlankDesignPatent()} assets={[]} previewUrls={{}}>
        <SixViewPreview />
      </SixViewPreviewProvider>
    </div>,
  );
  fireEvent.click(screen.getByRole("button", { name: "放大三维视图" }));
  fireEvent.pointerLeave(screen.getByRole("img", { name: "可旋转的六视图模型" }));
  fireEvent.focus(screen.getByTitle("test canvas"));
  fireEvent.blur(window);
  expect(screen.queryByRole("button", { name: "放大三维视图" })).toBeNull();
  const iframe = screen.getByTitle("test canvas") as HTMLIFrameElement;
  fireEvent(
    window,
    new MessageEvent("message", {
      origin: "patent-app://editor",
      source: iframe.contentWindow,
      data: { type: "klecks:user-input", version: 1, nonce: "wrong" },
    }),
  );
  expect(screen.queryByRole("button", { name: "放大三维视图" })).toBeNull();
  fireEvent(
    window,
    new MessageEvent("message", {
      origin: "patent-app://editor",
      source: iframe.contentWindow,
      data: { type: "klecks:user-input", version: 1, nonce: "input-test" },
    }),
  );
  expect(screen.getByRole("button", { name: "放大三维视图" })).toBeDefined();
});

test("clicking the selected face again deselects it without reopening the active image", () => {
  const { design, assets } = fixture(),
    activate = vi.fn();
  render(
    <SixViewPreviewProvider design={design} assets={assets} previewUrls={{}}>
      <SixViewPreview activeViewId="front" onActivate={activate} />
    </SixViewPreviewProvider>,
  );
  const face = screen.getByRole("button", { name: "定位主视图" });
  expect(face.getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(face);
  expect(face.getAttribute("aria-pressed")).toBe("false");
  expect(face.querySelector("[data-selection-marker]")).toBeNull();
  expect(activate).not.toHaveBeenCalled();
  fireEvent.click(face);
  expect(face.getAttribute("aria-pressed")).toBe("true");
  expect(activate).toHaveBeenCalledExactlyOnceWith("front");
});

test("face click activates its image, whereas a rotation drag does not", () => {
  const design = createBlankDesignPatent();
  design.views = [
    {
      viewId: "front-id",
      assetId: "asset-id",
      kind: "front",
      label: "主视图",
      expression: "line-drawing",
      subjectBounds: null,
      subjectBoundsSource: null,
      subjectBoundsConfirmed: false,
      operations: [],
      note: null,
    },
  ];
  const activate = vi.fn();
  render(
    <SixViewPreviewProvider design={design} assets={[]} previewUrls={{}}>
      <SixViewPreview onActivate={activate} />
    </SixViewPreviewProvider>,
  );
  const face = screen.getByRole("button", { name: "定位主视图" });
  fireEvent.click(face);
  expect(activate).toHaveBeenCalledWith("front-id");
  activate.mockClear();
  const canvas = screen.getByRole("img", { name: "可旋转的六视图模型" });
  fireEvent.pointerDown(canvas, { pointerId: 1, clientX: 20, clientY: 20, button: 0 });
  fireEvent.pointerMove(canvas, { pointerId: 1, clientX: 100, clientY: 40 });
  fireEvent.pointerUp(canvas, { pointerId: 1, clientX: 100, clientY: 40 });
  fireEvent.click(face);
  expect(activate).not.toHaveBeenCalled();
});

test("a captured pointer click activates the originally pressed face once", () => {
  const { design, assets } = fixture(),
    activate = vi.fn();
  render(
    <SixViewPreviewProvider design={design} assets={assets} previewUrls={{}}>
      <SixViewPreview onActivate={activate} />
    </SixViewPreviewProvider>,
  );
  const face = screen.getByRole("button", { name: "定位主视图" });
  const canvas = screen.getByRole("img", { name: "可旋转的六视图模型" });
  fireEvent.pointerDown(face, { pointerId: 1, clientX: 20, clientY: 20, button: 0 });
  fireEvent.pointerUp(canvas, { pointerId: 1, clientX: 20, clientY: 20 });
  fireEvent.click(face);
  expect(activate).toHaveBeenCalledExactlyOnceWith("front");
});

test("clicking a model face highlights the corresponding unfolded image, without assigning or removing it", () => {
  const { design, assets } = fixture(),
    assign = vi.fn(),
    remove = vi.fn();
  render(
    <SixViewPreviewProvider design={design} assets={assets} previewUrls={{}}>
      <DesignImportStep
        design={design}
        assets={assets}
        onImport={vi.fn()}
        onAssign={assign}
        onRemove={remove}
      />
    </SixViewPreviewProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "定位主视图" }));
  expect(
    screen.getByRole("article", { name: "主视图：front" }).getAttribute("data-model-selected"),
  ).toBe("true");
  expect(
    screen.getByRole("button", { name: "定位主视图" }).querySelector("[data-selection-marker]"),
  ).not.toBeNull();
  expect(
    screen
      .getByRole("button", { name: "定位主视图" })
      .querySelector(
        "[data-selection-marker] circle, [data-selection-marker] path, [stroke-dasharray]",
      ),
  ).toBeNull();
  expect(assign).not.toHaveBeenCalled();
  expect(remove).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "定位主视图" }));
  expect(
    screen.getByRole("article", { name: "主视图：front" }).getAttribute("data-model-selected"),
  ).toBe("false");
});

test("applied dimensions update mismatch colors and both preview instances share rotation", () => {
  const { design, assets } = fixture();
  const body = (
    <>
      <SixViewPreview />
      <SixViewPreview />
    </>
  );
  const result = render(
    <SixViewPreviewProvider design={design} assets={assets} previewUrls={{}}>
      {body}
    </SixViewPreviewProvider>,
  );
  expect(document.querySelectorAll('.six-view-preview[data-status="matched"]')).toHaveLength(2);
  const before = document.querySelector('[data-face="front"] polygon')?.getAttribute("points");
  fireEvent.keyDown(screen.getAllByRole("img")[0]!, { key: "ArrowRight" });
  const points = [...document.querySelectorAll('[data-face="front"] polygon')].map((p) =>
    p.getAttribute("points"),
  );
  expect(points[0]).not.toBe(before);
  expect(points[0]).toBe(points[1]);
  const changed = {
    ...design,
    views: design.views.map((view) =>
      view.kind === "left"
        ? {
            ...view,
            editor: {
              version: 1 as const,
              sourceAssetId: view.assetId,
              saved: null,
              recovery: null,
              applied: {
                revisionId: "rev",
                projectAssetId: "project",
                imageAssetId: "composite",
                createdAt: "2026-11-03T00:00:00Z",
                widthPx: 60,
                heightPx: 180,
              },
            },
          }
        : view,
    ),
  };
  result.rerender(
    <SixViewPreviewProvider design={changed} assets={assets} previewUrls={{}}>
      {body}
    </SixViewPreviewProvider>,
  );
  expect(document.querySelectorAll('.six-view-preview[data-status="mismatch"]')).toHaveLength(2);
  expect(document.querySelectorAll('[data-edge="mismatch"]').length).toBeGreaterThan(0);
});
