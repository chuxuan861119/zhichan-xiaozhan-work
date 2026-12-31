import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { DEFAULT_DESIGN_EDITOR_PREFERENCES as editorDefaults } from "../../../../shared/settings/design-editor-preferences";
import { KlecksEditorPanels } from "./klecks-editor-panels";
import type { KlecksFrameClient } from "./klecks-frame-client";
import type { KlecksEditorState } from "./klecks-state-port";

it("runs one-click crop with the configured application defaults", async () => {
  const send = vi.fn();
  render(
    <KlecksEditorPanels
      autoTrimDefaults={{ mode: "solid", tolerance: 12 }}
      frame={{ tools: { send } } as unknown as KlecksFrameClient}
      state={state}
      documents={[{ viewId: "front", name: "front.png", label: "主视图" }]}
      canvas={<div />}
      onActivate={vi.fn()}
      onAddImages={vi.fn()}
      onSave={vi.fn()}
    />,
  );
  fireEvent.click(
    within(document.querySelector<HTMLElement>(".klecks-panels__header-actions")!).getByRole(
      "button",
      { name: "一键裁剪" },
    ),
  );
  await waitFor(() =>
    expect(send).toHaveBeenCalledWith(state.identity, {
      action: "autoTrim",
      options: { mode: "solid", tolerance: 12 },
    }),
  );
});

it("edits real pixel dimensions from the status bar, applying only once after confirmation", async () => {
  const send = layerPanel(state);
  fireEvent.click(screen.getByRole("button", { name: "编辑图像尺寸" }));
  const form = screen.getByRole("form", { name: "调整图像尺寸" });
  const width = within(form).getByRole<HTMLInputElement>("textbox", { name: "宽度（像素）" });
  const height = within(form).getByRole<HTMLInputElement>("textbox", { name: "高度（像素）" });
  const linked = within(form).getByRole<HTMLInputElement>("checkbox", { name: "等比缩放" });
  expect(linked.checked).toBe(true);
  fireEvent.change(width, { target: { value: "200" } });
  expect(height.value).toBe("160");
  fireEvent.change(height, { target: { value: "120" } });
  expect(width.value).toBe("150");
  expect(send).not.toHaveBeenCalled();
  fireEvent.pointerDown(within(form).getByRole("button", { name: "应用" }));
  expect(screen.getByRole("form", { name: "调整图像尺寸" })).toBe(form);
  fireEvent.submit(form);
  await waitFor(() => expect(screen.queryByRole("form", { name: "调整图像尺寸" })).toBeNull());
  expect(send).toHaveBeenCalledExactlyOnceWith(state.identity, {
    action: "resizeImage",
    width: 150,
    height: 120,
    interpolation: "smooth",
    allowDistortion: false,
  });
});

it("warns only for a changed aspect ratio, and Escape discards the size draft", () => {
  const send = layerPanel(state);
  const edit = screen.getByRole("button", { name: "编辑图像尺寸" });
  fireEvent.click(edit);
  const form = screen.getByRole("form", { name: "调整图像尺寸" });
  const width = within(form).getByRole<HTMLInputElement>("textbox", { name: "宽度（像素）" });
  const height = within(form).getByRole<HTMLInputElement>("textbox", { name: "高度（像素）" });
  fireEvent.click(within(form).getByRole("checkbox", { name: "等比缩放" }));
  expect(within(form).queryByText(/拉伸图像/)).toBeNull();
  fireEvent.change(width, { target: { value: "200" } });
  expect(height.value).toBe("80");
  expect(within(form).getByText(/拉伸图像/)).toBeTruthy();
  fireEvent.keyDown(width, { key: "Escape" });
  expect(screen.queryByRole("form", { name: "调整图像尺寸" })).toBeNull();
  expect(send).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(edit);
});
it("applies all assigned images independently of the current image's applied state", async () => {
  const all = vi.fn(async () => 2),
    current = vi.fn();
  render(
    <KlecksEditorPanels
      frame={{ tools: { send: vi.fn() } } as unknown as KlecksFrameClient}
      state={{ ...state, unapplied: false }}
      documents={[{ viewId: "front", name: "front.png", label: "主视图" }]}
      canvas={<div />}
      onActivate={vi.fn()}
      onAddImages={vi.fn()}
      onSave={vi.fn()}
      onApply={current}
      onApplyAll={all}
    />,
  );
  const header = within(document.querySelector<HTMLElement>(".klecks-panels__header-actions")!);
  const buttons = header.getAllByRole("button").map((b) => b.getAttribute("aria-label"));
  expect(buttons.indexOf("应用到全部")).toBe(buttons.indexOf("应用到视图") - 1);
  fireEvent.click(header.getByRole("button", { name: "应用到全部" }));
  await waitFor(() => expect(all).toHaveBeenCalledOnce());
  expect(current).not.toHaveBeenCalled();
});
it("disables batch application for temporary-only documents and retains errors for retry", async () => {
  const all = vi.fn(async () => {
    throw new Error("批量应用未完成");
  });
  const props = {
    frame: { tools: { send: vi.fn() } } as unknown as KlecksFrameClient,
    state,
    canvas: <div />,
    onActivate: vi.fn(),
    onAddImages: vi.fn(),
    onSave: vi.fn(),
    onApplyAll: all,
  };
  const view = render(
    <KlecksEditorPanels
      {...props}
      documents={[{ viewId: "temporary", name: "tmp.png", label: "临时图片", temporary: true }]}
    />,
  );
  const button = screen.getByRole("button", { name: "应用到全部" }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  view.rerender(
    <KlecksEditorPanels
      {...props}
      documents={[{ viewId: "front", name: "front.png", label: "主视图" }]}
    />,
  );
  fireEvent.click(button);
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("批量应用未完成"));
  expect(button.disabled).toBe(false);
});
it("keeps a newly opened menu when a completed edit checkpoint acknowledgement arrives", () => {
  const props = {
    frame: null,
    documents: [],
    canvas: <div />,
    onActivate: vi.fn(),
    onAddImages: vi.fn(),
    onSave: vi.fn(),
  };
  const view = render(<KlecksEditorPanels {...props} state={state} />);
  const menu = screen.getByText("文件", { selector: "summary" }).closest("details")!;
  fireEvent.click(menu.querySelector("summary")!);
  expect(menu.open).toBe(true);
  view.rerender(
    <KlecksEditorPanels
      {...props}
      state={{ ...state, checkpointRevision: state.checkpointRevision + 1 }}
    />,
  );
  expect(menu.open).toBe(true);
});
it("shows assigned view names instead of filenames and keeps temporary filenames", () => {
  render(
    <KlecksEditorPanels
      frame={null}
      state={state}
      documents={[
        { viewId: "front", name: "主视图.jpg", label: "主视图" },
        { viewId: "rear", name: "产品.png", label: "后视图" },
        { viewId: "temporary-one", name: "临时素材.png", label: "临时图片", temporary: true },
      ]}
      canvas={<div />}
      onActivate={vi.fn()}
      onAddImages={vi.fn()}
      onSave={vi.fn()}
    />,
  );
  const tabs = screen.getByRole("tablist", { name: "已导入图片" });
  fireEvent.click(screen.getByRole("button", { name: "专注修图" }));
  expect(screen.queryByRole("complementary", { name: "图层面板" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "退出专注修图" }));
  expect(within(tabs).getByRole("tab", { name: "主视图" }).querySelector("small")).toBeNull();
  expect(within(tabs).getByRole("tab", { name: "后视图" }).getAttribute("title")).toBe("后视图");
  expect(tabs.textContent).not.toMatch(/主视图.jpg|产品.png/);
  expect(within(tabs).getByRole("tab", { name: /临时素材.png.*临时/ })).toBeTruthy();
});
it("groups import and save in File, retaining their actions and dismissing after selection", async () => {
  const add = vi.fn(),
    save = vi.fn();
  render(
    <KlecksEditorPanels
      frame={{ tools: { send: vi.fn() } } as unknown as KlecksFrameClient}
      state={state}
      documents={[]}
      canvas={<div />}
      onActivate={vi.fn()}
      onAddImages={add}
      onSave={save}
    />,
  );
  const menu = screen.getByText("文件", { selector: "summary" }).closest("details")!;
  expect(document.querySelector(".klecks-panels__menus summary")?.textContent).toBe("文件");
  expect(document.querySelector(".klecks-panels__header")?.firstElementChild?.className).toBe(
    "klecks-panels__workbench-label",
  );
  expect(screen.getByText("外观工作台").nextElementSibling?.className).toBe(
    "klecks-panels__menu-slot",
  );
  expect(screen.getByText("小栈修图")).toBeTruthy();
  expect(screen.getByRole("button", { name: "修图菜单" })).toBeDefined();
  const right = document.querySelector(".klecks-panels__header-actions")!;
  expect(right.textContent).not.toMatch(/补充图片|保存编辑/);
  fireEvent.click(menu.querySelector("summary")!);
  fireEvent.click(within(menu).getByRole("button", { name: "补充图片" }));
  expect(add).toHaveBeenCalledOnce();
  expect(menu.open).toBe(false);
  fireEvent.click(menu.querySelector("summary")!);
  fireEvent.click(within(menu).getByRole("button", { name: "保存编辑" }));
  await waitFor(() => expect(save).toHaveBeenCalledOnce());
  expect(menu.open).toBe(false);
});
it("keeps the file menu and omits both title labels in the standalone editor", () => {
  render(
    <KlecksEditorPanels
      standalone
      frame={null}
      state={null}
      documents={[]}
      canvas={<div />}
      onActivate={vi.fn()}
      onAddImages={vi.fn()}
      onSave={vi.fn()}
    />,
  );
  expect(screen.getByText("文件", { selector: "summary" })).toBeTruthy();
  expect(screen.queryByText("外观工作台")).toBeNull();
  expect(screen.queryByText("小栈修图")).toBeNull();
});
it("dismisses mutually exclusive header and portaled display menus on outside input and Escape", () => {
  const dock = document.createElement("div");
  dock.className = "status-bar__design-editor";
  document.body.appendChild(dock);
  try {
    layerPanel({
      ...state,
      controls: {
        colors: { foreground: { r: 0, g: 0, b: 0 }, background: { r: 255, g: 255, b: 255 } },
        sampleSource: "current",
        autoSelect: false,
        transformLinked: true,
        cursor: { tip: "normal", crosshair: false },
        selection: {
          mode: "replace",
          style: "normal",
          width: 1,
          height: 1,
          feather: 0,
          antiAlias: true,
        },
        crop: null,
        transform: null,
        deletePixels: false,
        navigation: {
          mode: "scrubby",
          center: true,
          wheel: false,
          pixelGrid: true,
          selectionEdges: true,
        },
      },
    } as KlecksEditorState);
    const edit = screen.getByText("编辑", { selector: "summary" }).closest("details")!;
    const view = screen.getByText("视图", { selector: "summary" }).closest("details")!;
    const display = screen.getByText("显示", { selector: "summary" }).closest("details")!;
    fireEvent.click(edit.querySelector("summary")!);
    expect(edit.open).toBe(true);
    fireEvent.click(view.querySelector("summary")!);
    expect(edit.open).toBe(false);
    expect(view.open).toBe(true);
    fireEvent.click(display.querySelector("summary")!);
    expect(view.open).toBe(false);
    expect(display.open).toBe(true);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(display.open).toBe(false);
    fireEvent.click(display.querySelector("summary")!);
    fireEvent.pointerDown(document.body);
    expect(display.open).toBe(false);
    fireEvent.click(display.querySelector("summary")!);
    fireEvent.click(within(display).getByLabelText("像素网格"));
    expect(display.open).toBe(false);
  } finally {
    dock.remove();
  }
});
it.each(["hand", "brush", "move", "rectangle"] as const)(
  "keeps deselect in the options bar while using %s",
  (tool) => {
    layerPanel({ ...state, tool, hasSelection: true });
    const options = within(document.querySelector<HTMLElement>(".klecks-panels__options")!);
    expect(options.getByRole("button", { name: "取消选区" }).className).toContain(
      "klecks-panels__deselect",
    );
  },
);
it("does not show the persistent deselect control without a selection", () => {
  layerPanel({ ...state, tool: "hand", hasSelection: false });
  expect(
    within(document.querySelector<HTMLElement>(".klecks-panels__options")!).queryByRole("button", {
      name: "取消选区",
    }),
  ).toBeNull();
});
function layerPanel(stateValue: KlecksEditorState, onFocusCanvas = vi.fn()) {
  const send = vi.fn(async (..._args: unknown[]) => {}),
    frame = {
      tools: { send },
      send: async (target: unknown, action: string) => {
        await send(target, { action });
        return "ACCEPTED";
      },
    } as unknown as KlecksFrameClient;
  render(
    <KlecksEditorPanels
      frame={frame}
      state={stateValue}
      documents={[]}
      canvas={<div />}
      onActivate={vi.fn()}
      onAddImages={vi.fn()}
      onSave={vi.fn()}
      onFocusCanvas={onFocusCanvas}
    />,
  );
  return send;
}
it("groups freehand and polygon lasso into one toolbar slot and switches through its menu", async () => {
  const send = layerPanel({ ...state, tool: "hand" }),
    toolbar = within(screen.getByRole("navigation", { name: "图片工具" }));
  expect(toolbar.queryByRole("button", { name: "自由套索 (L)" })).toBeNull();
  fireEvent.click(toolbar.getByRole("button", { name: "切换套索工具" }));
  const menu = screen.getByRole("menu", { name: "套索工具" });
  expect(
    within(menu)
      .getByRole("menuitemradio", { name: "多边形套索 (Shift+L)" })
      .getAttribute("aria-checked"),
  ).toBe("true");
  fireEvent.click(within(menu).getByRole("menuitemradio", { name: "自由套索 (L)" }));
  await waitFor(() =>
    expect(send).toHaveBeenCalledWith(state.identity, { action: "tool", tool: "lasso" }),
  );
  expect(screen.queryByRole("menu", { name: "套索工具" })).toBeNull();
  expect(toolbar.getByRole("button", { name: "自由套索 (L)" })).toBeDefined();
});
it("keeps the lasso group aligned with the active tool selected by shortcuts", () => {
  layerPanel({ ...state, tool: "lasso" });
  const toolbar = within(screen.getByRole("navigation", { name: "图片工具" }));
  expect(toolbar.getByRole("button", { name: "自由套索 (L)" }).getAttribute("aria-pressed")).toBe(
    "true",
  );
  expect(toolbar.queryByRole("button", { name: "多边形套索 (Shift+L)" })).toBeNull();
});
it("moves Color Range into the wand menu, closes it after selection and keeps Escape non-destructive", async () => {
  const focus = vi.fn(),
    send = layerPanel({ ...state, tool: "hand" }, focus),
    toolbar = within(screen.getByRole("navigation", { name: "图片工具" }));
  const selectMenu = screen.getByText("选择", { selector: "summary" }).closest("details")!;
  expect(within(selectMenu).queryByText("色彩范围…")).toBeNull();
  const toggle = toolbar.getByRole("button", { name: "切换魔棒工具" });
  fireEvent.click(toggle);
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("menu", { name: "魔棒工具" })).toBeNull();
  expect(send).not.toHaveBeenCalled();
  expect(focus).toHaveBeenCalledOnce();
  fireEvent.click(toggle);
  fireEvent.click(
    within(screen.getByRole("menu", { name: "魔棒工具" })).getByRole("menuitem", {
      name: "色彩范围…",
    }),
  );
  await waitFor(() =>
    expect(send).toHaveBeenCalledWith(state.identity, { action: "colorRange", operation: "begin" }),
  );
  expect(screen.queryByRole("menu", { name: "魔棒工具" })).toBeNull();
});
it("keeps crop essentials visible and collapses precision settings without the redundant setup button", async () => {
  const send = layerPanel({ ...state, tool: "crop" });
  const options = within(document.querySelector<HTMLElement>(".klecks-panels__options")!);
  expect(options.getByRole("spinbutton", { name: "宽度 px" })).toBeDefined();
  expect(options.getByRole("spinbutton", { name: "高度 px" })).toBeDefined();
  expect((options.getByRole("button", { name: "应用" }) as HTMLButtonElement).disabled).toBe(true);
  expect((options.getByRole("button", { name: "取消" }) as HTMLButtonElement).disabled).toBe(true);
  expect(options.queryByRole("button", { name: "设置裁剪框" })).toBeNull();
  const details = options.getByText("精确调整").closest("details")!;
  expect(details.open).toBe(false);
  expect(details.querySelectorAll('input[type="number"]').length).toBe(2);
  expect((details.querySelector('input[type="checkbox"]') as HTMLInputElement).checked).toBe(false);
  const width = options.getByRole("spinbutton", { name: "宽度 px" });
  fireEvent.change(width, { target: { value: "60" } });
  fireEvent.blur(width);
  await waitFor(() =>
    expect(send).toHaveBeenCalledWith(state.identity, {
      action: "crop",
      operation: "preview",
      rect: { left: 0, top: 0, width: 60, height: 80 },
      deletePixels: false,
    }),
  );
});
const state: KlecksEditorState = {
  identity: { sessionId: "case", viewId: "front", generation: 1 },
  activeId: "front",
  ids: ["front", "rear"],
  dirty: false,
  unapplied: false,
  pending: false,
  locked: false,
  checkpointRevision: 1,
  tool: "brush",
  zoom: 1,
  size: { width: 100, height: 80 },
  brush: {
    size: 8,
    hardness: 1,
    opacity: 1,
    flow: 1,
    color: { r: 0, g: 0, b: 0 },
  },
  activeLayerId: "top",
  layers: [
    {
      id: "bottom",
      name: "底层",
      opacity: 1,
      visible: true,
      background: false,
      locks: { all: false, pixels: false, position: false, alpha: false },
    },
    {
      id: "top",
      name: "顶层",
      opacity: 1,
      visible: true,
      background: false,
      locks: { all: false, pixels: false, position: false, alpha: false },
    },
  ],
};
it("shows fit zoom to one decimal", () => {
  layerPanel({ ...state, zoom: 0.65333333 });
  expect(screen.getByRole<HTMLInputElement>("spinbutton", { name: "缩放 %" }).value).toBe("65.3");
});
function wandState(pending = false): KlecksEditorState {
  const { mode: _mode, ...magicWand } = editorDefaults.magicWand;
  return {
    ...state,
    tool: "magicWand",
    pending,
    wandBusy: pending,
    controls: {
      magicWand,
      colors: { foreground: editorDefaults.foreground, background: editorDefaults.background },
      sampleSource: "current",
      autoSelect: true,
      transformLinked: true,
      cursor: editorDefaults.cursor,
      navigation: editorDefaults.navigation,
      selection: editorDefaults.selections.rectangle,
      crop: null,
      transform: null,
      deletePixels: false,
    },
  };
}
it("keeps color range adjustments and cancellation available while protecting other editing commands", async () => {
  const s = {
    ...wandState(true),
    wandBusy: false,
    colorRange: {
      options: editorDefaults.colorRange,
      sampling: "replace" as const,
      positive: 1,
      negative: 0,
      busy: true,
      canApply: false,
      error: "",
      percent: 0,
    },
  };
  const send = layerPanel(s);
  const panel = screen.getByRole("dialog", { name: "色彩范围" });
  expect(panel.getAttribute("aria-modal")).toBe("false");
  expect(
    document
      .querySelector(".klecks-panels__options")
      ?.contains(screen.getByRole("spinbutton", { name: "模糊度" })),
  ).toBe(false);
  expect((screen.getByRole("button", { name: "取消色彩范围" }) as HTMLButtonElement).disabled).toBe(
    false,
  );
  expect((screen.getByRole("button", { name: "确认色彩范围" }) as HTMLButtonElement).disabled).toBe(
    true,
  );
  fireEvent.click(screen.getByRole("checkbox", { name: "反向选择" }));
  await waitFor(() =>
    expect(send).toHaveBeenCalledWith(s.identity, {
      action: "colorRange",
      operation: "patch",
      change: { invert: true },
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: "取消色彩范围" }));
  await waitFor(() =>
    expect(send).toHaveBeenCalledWith(s.identity, { action: "colorRange", operation: "cancel" }),
  );
});
it("closes the floating color range panel by canceling, not applying, the draft", async () => {
  const s = {
    ...wandState(true),
    wandBusy: false,
    colorRange: {
      options: editorDefaults.colorRange,
      sampling: "replace" as const,
      positive: 1,
      negative: 0,
      busy: false,
      canApply: true,
      error: "",
      percent: 25,
    },
  };
  const send = layerPanel(s);
  fireEvent.click(screen.getByRole("button", { name: "关闭色彩范围" }));
  await waitFor(() =>
    expect(send).toHaveBeenCalledWith(s.identity, { action: "colorRange", operation: "cancel" }),
  );
  expect(send).not.toHaveBeenCalledWith(s.identity, { action: "colorRange", operation: "apply" });
});
it("exposes complete wand options without irrelevant shape or feather settings", async () => {
  const s = wandState(),
    send = layerPanel(s);
  expect(screen.getByRole("button", { name: "魔棒 (W)" })).toBeDefined();
  expect(screen.queryByRole("spinbutton", { name: "羽化 px" })).toBeNull();
  expect((screen.getByRole("spinbutton", { name: "容差" }) as HTMLInputElement).value).toBe("32");
  expect(screen.getByRole("combobox", { name: "魔棒取样大小" })).toBeDefined();
  fireEvent.click(screen.getByRole("checkbox", { name: "连续区域" }));
  await waitFor(() =>
    expect(send).toHaveBeenCalledWith(s.identity, {
      action: "wandOptions",
      ...s.controls!.magicWand,
      contiguous: false,
    }),
  );
  fireEvent.click(screen.getByRole("checkbox", { name: "取样所有图层" }));
  await waitFor(() =>
    expect(send).toHaveBeenCalledWith(s.identity, {
      action: "wandOptions",
      ...s.controls!.magicWand,
      sampleAllLayers: true,
    }),
  );
});
it("shows cancellable wand computation and permits Escape without accepting another edit", async () => {
  const send = layerPanel(wandState(true));
  expect(
    screen.getAllByRole("status").some((element) => element.textContent?.includes("正在计算魔棒")),
  ).toBe(true);
  expect(screen.queryByText("Enter 完成 · Esc 取消")).toBeNull();
  expect(
    (screen.getByRole("button", { name: "取消计算（Esc）" }) as HTMLButtonElement).disabled,
  ).toBe(false);
  fireEvent.keyDown(screen.getByRole("region", { name: "图片编辑工作区" }), { key: "Escape" });
  await waitFor(() => expect(send).toHaveBeenCalledWith(state.identity, { action: "cancelWand" }));
});
it("separates selected-content mirrors from whole-canvas mirrors with scope hints", async () => {
  const send = layerPanel({ ...state, hasSelection: true });
  fireEvent.click(screen.getByText("编辑", { selector: "summary" }));
  const edit = within(screen.getByRole("group", { name: "编辑图片命令" }));
  const flip = edit.getByRole("button", { name: "水平翻转" });
  expect(flip.getAttribute("title")).toContain("选中内容");
  fireEvent.click(flip);
  await waitFor(() =>
    expect(send).toHaveBeenCalledWith(state.identity, {
      action: "flip",
      axis: "horizontal",
      target: "pixels",
    }),
  );
  fireEvent.click(screen.getByText("图像", { selector: "summary" }));
  fireEvent.click(
    within(screen.getByRole("group", { name: "图像尺寸命令" })).getByRole("button", {
      name: "垂直翻转画布",
    }),
  );
  await waitFor(() =>
    expect(send).toHaveBeenCalledWith(state.identity, {
      action: "flip",
      axis: "vertical",
      target: "canvas",
    }),
  );
});
it("disables content mirrors for locked layers without blocking a whole-canvas mirror", () => {
  layerPanel({
    ...state,
    tool: "move",
    layers: state.layers.map((layer) => ({ ...layer, locks: { ...layer.locks, pixels: true } })),
  });
  const options = within(document.querySelector<HTMLElement>(".klecks-panels__options")!);
  const button = options.getByRole("button", { name: "水平翻转" }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  expect(button.title).toContain("未锁定");
  fireEvent.click(screen.getByText("图像", { selector: "summary" }));
  expect((screen.getByRole("button", { name: "水平翻转画布" }) as HTMLButtonElement).disabled).toBe(
    false,
  );
});
it("returns canvas focus after clicking editor blank space", async () => {
  const focus = vi.fn();
  layerPanel(state, focus);
  fireEvent.click(screen.getByRole("region", { name: "图片编辑工作区" }));
  await waitFor(() => expect(focus).toHaveBeenCalled());
});
it("opens contextual layer commands and preserves multi-selection when right-clicking a selected layer", () => {
  const send = layerPanel({ ...state, selectedLayerIds: ["bottom", "top"] });
  fireEvent.contextMenu(screen.getByRole("button", { name: "选择图层 顶层" }), {
    clientX: 100,
    clientY: 100,
  });
  const menu = screen.getByRole("menu", { name: "图片编辑右键菜单" });
  fireEvent.click(within(menu).getByRole("menuitem", { name: "复制所选图层" }));
  expect(send).toHaveBeenCalledWith(state.identity, {
    action: "layer",
    operation: "duplicateMany",
    ids: ["bottom", "top"],
  });
});
it("right-clicking a different layer selects it and disables destructive locked-layer commands", () => {
  const send = layerPanel({
    ...state,
    selectedLayerIds: ["top"],
    layers: state.layers.map((l) =>
      l.id === "bottom" ? { ...l, locks: { ...l.locks, all: true } } : l,
    ),
  });
  fireEvent.contextMenu(screen.getByRole("button", { name: "选择图层 底层" }), {
    clientX: 100,
    clientY: 100,
  });
  expect(send).toHaveBeenCalledWith(state.identity, {
    action: "layer",
    operation: "select",
    id: "bottom",
  });
  const item = screen.getByRole("menuitem", { name: "删除图层" }) as HTMLButtonElement;
  expect(item.disabled).toBe(true);
  fireEvent.keyDown(item, { key: "Escape" });
});
it("deselects layers when clicking empty layer-list space", async () => {
  const send = layerPanel({ ...state, selectedLayerIds: ["top"] });
  fireEvent.click(screen.getByRole("list", { name: "图层列表" }));
  await waitFor(() =>
    expect(send).toHaveBeenCalledWith(state.identity, {
      action: "layer",
      operation: "selectMany",
      id: "top",
      ids: [],
    }),
  );
});
it("uses Alt brackets to select adjacent layers without stealing text editing", async () => {
  const send = layerPanel({ ...state, selectedLayerIds: ["top"] });
  fireEvent.keyDown(screen.getByRole("button", { name: "选择图层 顶层" }), {
    key: "[",
    altKey: true,
  });
  await waitFor(() =>
    expect(send).toHaveBeenCalledWith(state.identity, { action: "selectLayerBelow" }),
  );
  send.mockClear();
  fireEvent.keyDown(screen.getByRole("textbox", { name: "图层名称" }), { key: "[", altKey: true });
  expect(send).not.toHaveBeenCalled();
});
it("keeps layer keyboard context but permits tool shortcuts without a canvas click", async () => {
  const send = layerPanel(state);
  const layer = screen.getByRole("button", { name: "选择图层 顶层" });
  layer.focus();
  fireEvent.keyDown(layer, { key: "B" });
  await waitFor(() =>
    expect(send).toHaveBeenCalledWith(state.identity, {
      action: "toolKey",
      key: "B",
      shiftKey: false,
    }),
  );
});
it.each(["Enter", "Escape"])(
  "returns focus after finishing a parameter field with %s",
  async (key) => {
    const focus = vi.fn();
    layerPanel(state, focus);
    const input = screen.getByRole("spinbutton", { name: "大小 px" });
    input.focus();
    fireEvent.change(input, { target: { value: "16" } });
    expect(document.activeElement).toBe(input);
    expect(focus).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key });
    await waitFor(() => expect(focus).toHaveBeenCalled());
    if (key === "Escape") expect((input as HTMLInputElement).value).toBe("8");
  },
);
it("keeps invalid numeric input focused and preserves the original Escape rollback point", async () => {
  const focus = vi.fn();
  layerPanel(state, focus);
  const input = screen.getByRole("spinbutton", { name: "大小 px" }) as HTMLInputElement;
  input.focus();
  fireEvent.change(input, { target: { value: "16" } });
  fireEvent.change(input, { target: { value: "0" } });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(document.activeElement).toBe(input);
  expect(input.getAttribute("aria-invalid")).toBe("true");
  expect(focus).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: "Escape" });
  await waitFor(() => expect(focus).toHaveBeenCalled());
  expect(input.value).toBe("8");
});
it("keeps controls visually stable while navigating but blocks their actions until release", () => {
  const send = layerPanel({ ...state, tool: "hand", pending: true, navigationActive: true });
  const move = screen.getByRole("button", { name: "移动 (V)" }) as HTMLButtonElement;
  expect(move.disabled).toBe(false);
  expect(
    (screen.getByRole("button", { name: "保存编辑", hidden: true }) as HTMLButtonElement).disabled,
  ).toBe(false);
  fireEvent.click(move);
  expect(send).not.toHaveBeenCalled();
});
it.each([
  { navigationActive: false, locked: false },
  { navigationActive: true, locked: true },
])("keeps document gestures and checkpoint locks visibly disabled (%j)", (flags) => {
  layerPanel({ ...state, pending: true, ...flags });
  expect((screen.getByRole("button", { name: "移动 (V)" }) as HTMLButtonElement).disabled).toBe(
    true,
  );
});
it.each(["hand", "zoom"] as const)(
  "shows zoom-only preferences only for the zoom tool (%s)",
  (tool) => {
    layerPanel({
      ...state,
      tool,
      controls: {
        colors: { foreground: { r: 0, g: 0, b: 0 }, background: { r: 255, g: 255, b: 255 } },
        sampleSource: "current",
        autoSelect: false,
        transformLinked: true,
        cursor: { tip: "normal", crosshair: false },
        navigation: {
          mode: "scrubby",
          center: true,
          wheel: false,
          pixelGrid: true,
          selectionEdges: true,
        },
        selection: {
          mode: "replace",
          style: "normal",
          width: 1,
          height: 1,
          feather: 0,
          antiAlias: true,
        },
        crop: null,
        transform: null,
        deletePixels: false,
      },
    });
    for (const name of ["连续拖动缩放", "点击点居中"]) {
      const option = screen.queryByRole("checkbox", { name });
      if (tool === "zoom") expect(option).not.toBeNull();
      else expect(option).toBeNull();
    }
    const options = within(document.querySelector<HTMLElement>(".klecks-panels__options")!);
    expect(options.getByRole("button", { name: "适合窗口" })).toBeDefined();
    expect(options.getByRole("button", { name: "100%" })).toBeDefined();
  },
);
it("keeps an empty workspace and returns to image import instead of creating a document", () => {
  const add = vi.fn();
  render(
    <KlecksEditorPanels
      frame={null}
      state={null}
      documents={[]}
      canvas={<div>画布</div>}
      onActivate={vi.fn()}
      onAddImages={add}
      onSave={vi.fn()}
    />,
  );
  expect(screen.getByText("尚未导入图片")).toBeTruthy();
  expect(screen.getByText("画布").closest("[hidden]")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "去导入图片" }));
  expect(add).toHaveBeenCalledOnce();
  expect(
    (screen.getByRole("button", { name: "保存编辑", hidden: true }) as HTMLButtonElement).disabled,
  ).toBe(true);
});
it("selects noncontiguous and contiguous layers with Ctrl/Cmd and Shift", async () => {
  const send = layerPanel({ ...state, selectedLayerIds: ["top"] });
  fireEvent.click(screen.getByRole("button", { name: "选择图层 底层" }), {
    ctrlKey: true,
  });
  await waitFor(() =>
    expect(send).toHaveBeenCalledWith(state.identity, {
      action: "layer",
      operation: "selectMany",
      id: "bottom",
      ids: ["bottom", "top"],
    }),
  );
});
it("keeps the only layer selected on blank clicks and modifier clicks", () => {
  const send = layerPanel({
    ...state,
    layers: state.layers.filter((layer) => layer.id === "top"),
    selectedLayerIds: [],
  });
  const only = screen.getByRole("button", { name: "选择图层 顶层" });
  expect(only.getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(screen.getByRole("list", { name: "图层列表" }));
  fireEvent.click(only, { ctrlKey: true, metaKey: true });
  expect(send).not.toHaveBeenCalled();
  expect(only.getAttribute("aria-pressed")).toBe("true");
});
it("offers Alt solo visibility and double-click name editing", async () => {
  const send = layerPanel(state);
  fireEvent.click(screen.getByRole("button", { name: "隐藏图层 底层" }), {
    altKey: true,
  });
  await waitFor(() =>
    expect(send).toHaveBeenCalledWith(state.identity, {
      action: "layer",
      operation: "solo",
      id: "bottom",
    }),
  );
  fireEvent.doubleClick(screen.getByRole("button", { name: "选择图层 顶层" }));
  expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "图层名称" }));
});
it("sends only the changed lock so rapid checkbox edits cannot overwrite other locks", async () => {
  const send = layerPanel(state);
  fireEvent.click(screen.getByRole("checkbox", { name: "锁定位置" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "锁定图像像素" }));
  await waitFor(() => {
    expect(send).toHaveBeenCalledWith(state.identity, {
      action: "layer",
      operation: "locks",
      id: "top",
      locks: { position: true },
    });
    expect(send).toHaveBeenCalledWith(state.identity, {
      action: "layer",
      operation: "locks",
      id: "top",
      locks: { pixels: true },
    });
  });
});
it("shows mixed opacity and permits applying the active layer value to all selected layers", async () => {
  const send = layerPanel({
    ...state,
    selectedLayerIds: ["bottom", "top"],
    layers: [{ ...state.layers[0]!, opacity: 0.4 }, state.layers[1]!],
  });
  const field = screen.getByRole("spinbutton", {
    name: "图层不透明度 %",
  }) as HTMLInputElement;
  expect(field.value).toBe("");
  fireEvent.focus(field);
  fireEvent.change(field, { target: { value: "100" } });
  fireEvent.blur(field);
  await waitFor(() =>
    expect(send).toHaveBeenCalledWith(state.identity, {
      action: "layer",
      operation: "opacity",
      id: "top",
      ids: ["bottom", "top"],
      opacity: 1,
    }),
  );
});
it("exposes a clickable background unlock and disables its fixed opacity", async () => {
  const background = {
    ...state,
    layers: [
      {
        ...state.layers[1]!,
        name: "背景",
        background: true,
        locks: { all: false, pixels: false, position: true, alpha: true },
      },
    ],
  };
  const send = layerPanel(background);
  expect(
    (
      screen.getByRole("spinbutton", {
        name: "图层不透明度 %",
      }) as HTMLInputElement
    ).disabled,
  ).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "解锁背景图层 背景" }));
  await waitFor(() =>
    expect(send).toHaveBeenCalledWith(state.identity, {
      action: "layer",
      operation: "backgroundToLayer",
      id: "top",
      name: "图层 0",
    }),
  );
});
it("shows partial locks and unlocks all explicit restrictions in one action", async () => {
  const send = layerPanel({
    ...state,
    layers: [
      state.layers[0]!,
      {
        ...state.layers[1]!,
        locks: { all: false, pixels: true, position: true, alpha: false },
      },
    ],
  });
  fireEvent.click(screen.getByRole("button", { name: "解锁图层 顶层" }));
  await waitFor(() =>
    expect(send).toHaveBeenCalledWith(state.identity, {
      action: "layer",
      operation: "locks",
      id: "top",
      locks: { all: false, pixels: false, position: false, alpha: false },
    }),
  );
});
it.each([
  { ...state.layers[0]!, visible: false },
  {
    ...state.layers[0]!,
    locks: { all: true, pixels: false, position: false, alpha: false },
  },
  {
    ...state.layers[0]!,
    locks: { all: false, pixels: true, position: false, alpha: false },
  },
])("does not offer merge when the lower layer is locked or hidden", (lower) => {
  layerPanel({
    ...state,
    layers: [lower, state.layers[1]!],
  });
  expect((screen.getByRole("button", { name: "向下合并" }) as HTMLButtonElement).disabled).toBe(
    true,
  );
});
it("lists all documents, shows topmost layer first and routes tools through the current identity", async () => {
  const send = vi.fn(async () => {}),
    activate = vi.fn(),
    frame = {
      tools: { send },
      send: vi.fn(async () => "ACCEPTED"),
    } as unknown as KlecksFrameClient;
  render(
    <KlecksEditorPanels
      frame={frame}
      state={state}
      documents={[
        { viewId: "front", name: "主视图.png", label: "主视图" },
        { viewId: "rear", name: "后视图.png", label: "后视图" },
      ]}
      canvas={<div>真实画布占位</div>}
      onActivate={activate}
      onAddImages={vi.fn()}
      onSave={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole("tab", { name: "后视图" }));
  expect(activate).toHaveBeenCalledWith("rear");
  fireEvent.click(screen.getByRole("button", { name: "矩形选框 (M)" }));
  await waitFor(() =>
    expect(send).toHaveBeenCalledWith(state.identity, {
      action: "tool",
      tool: "rectangle",
    }),
  );
  expect(
    screen.getAllByRole("button", { name: /选择图层/ }).map((button) => button.textContent),
  ).toEqual(["顶层", "底层"]);
});
it("brush parameters apply immediately without disabling the focused control and Escape restores its starting value", async () => {
  const send = vi.fn(async () => {}),
    frame = { tools: { send } } as unknown as KlecksFrameClient;
  render(
    <KlecksEditorPanels
      frame={frame}
      state={state}
      documents={[{ viewId: "front", name: "front.png", label: "主视图" }]}
      canvas={<div />}
      onActivate={vi.fn()}
      onAddImages={vi.fn()}
      onSave={vi.fn()}
    />,
  );
  const field = screen.getByRole("spinbutton", {
    name: "大小 px",
  }) as HTMLInputElement;
  field.focus();
  fireEvent.change(field, { target: { value: "900" } });
  expect(send).toHaveBeenCalledWith(
    state.identity,
    expect.objectContaining({ action: "brush", size: 900 }),
  );
  expect(field.disabled).toBe(false);
  fireEvent.keyDown(field, { key: "Escape" });
  await waitFor(() => expect(field.value).toBe("8"));
  expect(send).toHaveBeenLastCalledWith(
    state.identity,
    expect.objectContaining({ action: "brush", size: 8 }),
  );
});
it("offers ellipse and rectangle in one marquee flyout", async () => {
  const send = vi.fn(async () => {}),
    frame = { tools: { send } } as unknown as KlecksFrameClient;
  render(
    <KlecksEditorPanels
      frame={frame}
      state={state}
      documents={[]}
      canvas={<div />}
      onActivate={vi.fn()}
      onAddImages={vi.fn()}
      onSave={vi.fn()}
    />,
  );
  expect(screen.queryByRole("button", { name: "椭圆选框 (Shift+M)" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "切换选框工具" }));
  fireEvent.click(screen.getByRole("menuitemradio", { name: "椭圆选框 (Shift+M)" }));
  await waitFor(() =>
    expect(send).toHaveBeenCalledWith(state.identity, {
      action: "tool",
      tool: "ellipse",
    }),
  );
  expect(screen.queryByRole("menu", { name: "选框工具" })).toBeNull();
});
it("keeps pending size edits when changing another brush parameter and rejects invalid ranges", async () => {
  const send = vi.fn(() => new Promise<void>(() => {})),
    frame = { tools: { send } } as unknown as KlecksFrameClient;
  render(
    <KlecksEditorPanels
      frame={frame}
      state={state}
      documents={[]}
      canvas={<div />}
      onActivate={vi.fn()}
      onAddImages={vi.fn()}
      onSave={vi.fn()}
    />,
  );
  fireEvent.change(screen.getByRole("spinbutton", { name: "大小 px" }), {
    target: { value: "48" },
  });
  fireEvent.change(screen.getByRole("spinbutton", { name: "硬度 %" }), {
    target: { value: "25" },
  });
  expect(send).toHaveBeenLastCalledWith(
    state.identity,
    expect.objectContaining({ size: 48, hardness: 0.25 }),
  );
  const count = send.mock.calls.length;
  fireEvent.change(screen.getByRole("spinbutton", { name: "大小 px" }), {
    target: { value: "9000" },
  });
  expect(send).toHaveBeenCalledTimes(count);
});
