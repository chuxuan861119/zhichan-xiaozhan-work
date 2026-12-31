import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { createBlankPatent } from "../../../../shared/patent/defaults";
import { getDesignBriefDetails } from "../../../../shared/patent/design-brief-details";
import { type DesignPatent, DesignPatentSchema } from "../../../../shared/patent/design-patent";
import { createPatentSession } from "../../patents/patent-reducer";
import { DesignPatentWorkbench } from "../design-patent-workbench";
import { DesignBriefGroups } from "./design-brief-special-fields";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
function setup(configure?: (design: DesignPatent) => void, briefZoomPercent = 100) {
  const patent = createBlankPatent({ patentType: "design", name: "测试产品" });
  const design = patent.designPatent!;
  design.imageMode = "multi-image";
  design.views = ["起始状态图", "变化状态图1"].map((label) => ({
    viewId: crypto.randomUUID(),
    assetId: crypto.randomUUID(),
    kind: "multi-image",
    label,
    expression: "line-drawing",
    subjectBounds: null,
    subjectBoundsSource: null,
    subjectBoundsConfirmed: false,
    assignmentStatus: "confirmed",
    assignmentEvidence: null,
    operations: [],
    note: null,
  }));
  configure?.(design);
  const save = vi.fn();
  const api = window.patentApi;
  Object.defineProperty(window, "patentApi", {
    configurable: true,
    value: { assets: { getPreview: async () => ({ ok: false }) } },
  });
  function Harness() {
    const [d, setD] = useState(design);
    return (
      <DesignPatentWorkbench
        briefZoomPercent={briefZoomPercent}
        session={createPatentSession({
          patent: { ...patent, designPatent: d },
          patentId: patent.patentId,
          sessionId: "brief-test",
          revision: 0,
          saveState: "saved",
        })}
        onUpdate={(next) => {
          save(next);
          setD(next);
        }}
      />
    );
  }
  render(<Harness />);
  return {
    design,
    save,
    restore: () => Object.defineProperty(window, "patentApi", { configurable: true, value: api }),
  };
}
async function open() {
  await userEvent.click(screen.getByRole("tab", { name: /简要说明/ }));
}

test("the use template is visible but not saved or previewed as a completed field", async () => {
  const { save, restore } = setup();
  try {
    await open();
    const use = screen.getByRole("textbox", { name: "产品用途（必填）" });
    expect(use.getAttribute("placeholder")).toBe("本外观设计产品用于…");
    expect(use).toHaveProperty("value", "");
    const name = screen.getByRole("textbox", { name: "产品名称（必填）" });
    expect(name.getAttribute("aria-describedby")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "正文预览" }));
    expect(screen.getByRole("region", { name: "简要说明实时预览" }).textContent).not.toContain("…");
    expect(save).not.toHaveBeenCalled();
  } finally {
    restore();
  }
});

test("the footer opens the preview before offering the fourth step, with the same page zoom", async () => {
  const { restore } = setup((d) => {
    d.brief.productUse = "用于收纳日常用品。";
  }, 125);
  try {
    await open();
    const fill = screen.getByRole("article", { name: "外观设计简要说明填写页" });
    expect(screen.getByRole("textbox", { name: "产品用途（必填）" })).toHaveProperty(
      "value",
      "用于收纳日常用品。",
    );
    expect(within(fill).queryByRole("button", { name: "前往导出" })).toBeNull();
    expect(fill.parentElement?.style.zoom).toBe("125%");
    await userEvent.click(within(fill).getByRole("button", { name: "简要说明预览" }));
    const preview = screen.getByRole("region", { name: "简要说明实时预览" });
    expect(document.activeElement).toBe(preview);
    expect(preview.textContent).toContain("用于收纳日常用品。");
    expect(
      screen.getByRole("article", { name: "外观设计简要说明预览页" }).parentElement?.style.zoom,
    ).toBe("125%");
    await userEvent.click(screen.getByRole("button", { name: "前往导出" }));
    expect(screen.getByRole("tab", { name: /导出/ }).getAttribute("aria-selected")).toBe("true");
  } finally {
    restore();
  }
});

function optionalSettings() {
  return screen.getByRole("button", { name: "其他补充说明" });
}

test("a single default-closed panel exposes all optional sections in one click", async () => {
  const { restore } = setup((d) => {
    d.brief.materialDescription = "已有的材料说明";
  });
  try {
    await open();
    expect(screen.getByRole("textbox", { name: "产品用途（必填）" })).toBeDefined();
    expect(screen.getByRole("group", { name: "视图省略说明" })).toBeDefined();
    const form = screen.getByRole("article", { name: "外观设计简要说明填写页" });
    expect(within(form).getAllByRole("button", { expanded: false })).toEqual([optionalSettings()]);
    expect(screen.queryByRole("combobox", { name: "申请组织类型" })).toBeNull();
    expect(screen.queryByRole("checkbox", { name: "请求保护色彩" })).toBeNull();
    expect(optionalSettings().textContent).toContain("已填写 1 项");
    expect(optionalSettings().textContent).toContain("单项设计 · 立体产品 · 整体设计");
    await userEvent.click(optionalSettings());
    expect(screen.getByRole("combobox", { name: "申请组织类型" })).toBeDefined();
    expect(screen.queryByRole("checkbox", { name: "请求保护色彩" })).toBeNull();
    expect(screen.getByRole("textbox", { name: "设计要点具体描述（选填）" })).toBeDefined();
    expect(screen.getByRole("checkbox", { name: "细长物品省略长度" })).toBeDefined();
    expect(screen.getByRole("textbox", { name: "材料说明（选填）" })).toHaveProperty(
      "value",
      "已有的材料说明",
    );
    expect(screen.getByRole("textbox", { name: "其他需要说明的内容（选填）" })).toBeDefined();
  } finally {
    restore();
  }
});

test("multi-image omission opens the shared panel and focuses the existing explanation draft", async () => {
  const { design, save, restore } = setup((d) => {
    d.brief.otherDescription = "设计1省略左视图。";
  });
  try {
    await open();
    const omissions = screen.getByRole("group", { name: "视图省略说明" });
    await userEvent.click(within(omissions).getByRole("button", { name: "填写多图省略说明" }));
    expect(optionalSettings().getAttribute("aria-expanded")).toBe("true");
    const explanation = screen.getByRole("textbox", { name: "其他需要说明的内容（选填）" });
    expect(document.activeElement).toBe(explanation);
    expect(explanation).toHaveProperty("value", "设计1省略左视图。");
    fireEvent.change(explanation, { target: { value: "设计1省略左视图，原因见对应图片。" } });
    expect(save.mock.lastCall?.[0].views).toEqual(design.views);
  } finally {
    restore();
  }
});

test("ordinary view omissions are always visible and separated from special length omission", async () => {
  const { restore } = setup((d) => {
    d.imageMode = "six-view";
    d.views = [];
  });
  try {
    await open();
    const common = screen.getByRole("group", { name: "视图省略说明" });
    expect(within(common).getByRole("checkbox", { name: "省略左视图" })).toBeDefined();
    expect(within(common).getByRole("checkbox", { name: "省略右视图" })).toBeDefined();
    expect(within(common).queryByLabelText("细长物品省略长度")).toBeNull();
    expect(screen.queryByRole("button", { name: /视图省略说明/ })).toBeNull();
    const special = optionalSettings();
    expect(special.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("checkbox", { name: "细长物品省略长度" })).toBeNull();
    await userEvent.click(special);
    expect(screen.getByRole("checkbox", { name: "细长物品省略长度" })).toBeDefined();
  } finally {
    restore();
  }
});

test("collapsing special explanations retains omissions, saved values and imported pictures", async () => {
  const { design, save, restore } = setup((d) => {
    d.imageMode = "six-view";
    d.views = [{ ...d.views[0]!, kind: "front", label: "主视图" }];
  });
  try {
    await open();
    await userEvent.click(screen.getByRole("checkbox", { name: "省略左视图" }));
    await userEvent.selectOptions(screen.getByLabelText("左视图省略原因"), "other");
    fireEvent.change(screen.getByLabelText("左视图其他省略原因（条件必填）"), {
      target: { value: "左面使用时不易看到" },
    });
    await userEvent.click(optionalSettings());
    await userEvent.click(screen.getByRole("checkbox", { name: "细长物品省略长度" }));
    await userEvent.click(optionalSettings());
    expect(optionalSettings().textContent).toContain("已填写 1 项");
    const next: DesignPatent = save.mock.lastCall![0];
    expect(next.brief.omissions[0]).toMatchObject({
      viewKind: "left",
      reason: "other",
      otherReason: "左面使用时不易看到",
    });
    expect(next.brief.elongatedObjectLengthOmitted).toBe(true);
    expect(next.views).toEqual(design.views);
    await userEvent.click(screen.getByRole("button", { name: "正文预览" }));
    expect(screen.getByLabelText("简要说明实时预览").textContent).toContain("省略左视图");
    expect(screen.getByLabelText("简要说明实时预览").textContent).toContain("省略长度");
  } finally {
    restore();
  }
});

test("clearing the last optional value does not close the panel", async () => {
  const { save, restore } = setup((d) => {
    d.brief.materialDescription = "透明材料";
  });
  try {
    await open();
    const header = optionalSettings();
    await userEvent.click(header);
    expect(header.getAttribute("aria-expanded")).toBe("true");
    fireEvent.change(screen.getByLabelText("材料说明（选填）"), { target: { value: "" } });
    expect(header.getAttribute("aria-expanded")).toBe("true");
    expect(save.mock.lastCall![0].brief.materialDescription).toBe("");
    await userEvent.click(header);
    expect(header.getAttribute("aria-expanded")).toBe("false");
  } finally {
    restore();
  }
});

test("partial description changes between required and optional without losing the draft", async () => {
  const { design, save, restore } = setup();
  try {
    await open();
    await userEvent.click(optionalSettings());
    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: "设计范围" }),
      "partial-design",
    );
    const partial = screen.getByRole("group", { name: "局部外观设计" });
    const requiredName = "局部设计保护部分及表示方式（条件必填）";
    const optionalName = "局部设计保护部分及表示方式（选填）";
    expect(within(partial).getByRole("textbox", { name: requiredName })).toBeDefined();
    expect(screen.queryByRole("textbox", { name: optionalName })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "定位必填项" }));
    expect(document.activeElement).toBe(partial);
    fireEvent.change(screen.getByRole("textbox", { name: requiredName }), {
      target: { value: "保护图中的面板局部。" },
    });
    const representation = screen.getByRole("combobox", { name: "局部保护部分的表示方式" });
    await userEvent.selectOptions(representation, "lines");
    expect(screen.queryByRole("textbox", { name: requiredName })).toBeNull();
    expect(screen.getByRole("textbox", { name: optionalName })).toHaveProperty(
      "value",
      "保护图中的面板局部。",
    );
    await userEvent.selectOptions(representation, "mask");
    await userEvent.click(optionalSettings());
    expect(screen.getByRole("textbox", { name: requiredName })).toHaveProperty(
      "value",
      "保护图中的面板局部。",
    );
    expect(save.mock.lastCall?.[0].views).toEqual(design.views);
  } finally {
    restore();
  }
});

test("a declared omission remains editable when that view has since been imported", async () => {
  const { save, restore } = setup((d) => {
    d.imageMode = "six-view";
    d.views = [{ ...d.views[0]!, kind: "left", label: "左视图" }];
    d.brief.omissions = [{ viewKind: "left", reason: "not-visible-during-use", otherReason: null }];
  });
  try {
    await open();
    await userEvent.click(screen.getByRole("checkbox", { name: "省略左视图" }));
    expect(save.mock.lastCall![0].brief.omissions).toEqual([]);
    expect(screen.queryByRole("checkbox", { name: "省略左视图" })).toBeNull();
  } finally {
    restore();
  }
});

test("optional GUI details collapse while required dynamic fields remain available", async () => {
  const { save, restore } = setup();
  try {
    await open();
    await userEvent.click(optionalSettings());
    await userEvent.selectOptions(screen.getByLabelText("图形用户界面（GUI）"), "dynamic");
    const header = optionalSettings();
    expect(header.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("textbox", { name: "动态变化过程（条件必填）" })).toBeDefined();
    fireEvent.change(screen.getByLabelText("人机交互方式（选填）"), {
      target: { value: "点击展开设置" },
    });
    await userEvent.click(header);
    expect(save.mock.lastCall![0].brief.details.gui.interaction).toBe("点击展开设置");
    expect(header.textContent).toContain("已填写 1 项");
    expect(screen.getByRole("textbox", { name: "GUI 用途（条件必填）" })).toBeDefined();
    expect(screen.queryByRole("textbox", { name: "人机交互方式（选填）" })).toBeNull();
    expect(screen.getByRole("combobox", { name: "添加变化状态图片" })).toBeDefined();
  } finally {
    restore();
  }
});

test("partial GUI purpose is conditionally required and scope warnings never clear images or drafts", async () => {
  const { design, save, restore } = setup();
  try {
    await open();
    await userEvent.click(optionalSettings());
    await userEvent.selectOptions(screen.getByLabelText("设计范围"), "partial-design");
    await userEvent.selectOptions(screen.getByLabelText("局部保护部分的表示方式"), "lines");
    await userEvent.selectOptions(screen.getByLabelText("图形用户界面（GUI）"), "static");
    await userEvent.selectOptions(screen.getByLabelText("GUI 设计要点范围"), "interface-part");
    expect(screen.getByLabelText("请求保护局部的用途（条件必填）")).toBeDefined();
    expect(screen.getByLabelText("简要说明填写提示").textContent).toContain(
      "请求保护的 GUI 局部的用途",
    );
    fireEvent.change(screen.getByLabelText("请求保护局部的用途（条件必填）"), {
      target: { value: "用于拍摄参数设置" },
    });
    expect(screen.getByLabelText("简要说明填写提示").textContent).not.toContain(
      "请填写请求保护的 GUI 局部的用途",
    );
    await userEvent.selectOptions(
      screen.getByLabelText("GUI 设计要点范围"),
      "interface-and-product",
    );
    expect(screen.getByLabelText("简要说明填写提示").textContent).toContain(
      "局部外观设计的 GUI 设计要点",
    );
    expect((screen.getByLabelText("请求保护局部的用途（选填）") as HTMLTextAreaElement).value).toBe(
      "用于拍摄参数设置",
    );
    await userEvent.selectOptions(screen.getByLabelText("GUI 设计要点范围"), "interface-part");
    await userEvent.selectOptions(screen.getByLabelText("图形用户界面（GUI）"), "none");
    await userEvent.selectOptions(screen.getByLabelText("图形用户界面（GUI）"), "static");
    expect(
      (screen.getByLabelText("请求保护局部的用途（条件必填）") as HTMLTextAreaElement).value,
    ).toBe("用于拍摄参数设置");
    expect(save.mock.lastCall![0].views).toEqual(design.views);
  } finally {
    restore();
  }
});

test("dynamic name and state-name warnings are visible and follow the current frame order", async () => {
  const { design, save, restore } = setup();
  try {
    await open();
    await userEvent.click(optionalSettings());
    await userEvent.selectOptions(screen.getByLabelText("图形用户界面（GUI）"), "dynamic");
    const frames = screen.getByLabelText("添加变化状态图片");
    await userEvent.selectOptions(frames, design.views[0]!.viewId);
    await userEvent.selectOptions(frames, design.views[1]!.viewId);
    expect(screen.getByLabelText("简要说明填写提示").textContent).toContain("动态”字样");
    expect(screen.getByLabelText("简要说明填写提示").textContent).toContain("起始状态图");
    fireEvent.change(screen.getByLabelText("产品名称（必填）"), {
      target: { value: "电子设备的设置动态图形用户界面" },
    });
    expect(screen.getByLabelText("简要说明填写提示").textContent).not.toContain("动态”字样");
    await userEvent.click(screen.getByRole("button", { name: "上移状态 2" }));
    expect(screen.getByLabelText("简要说明填写提示").textContent).toContain("“变化状态图1”");
    expect(save.mock.lastCall![0].brief.details.gui.frames).toEqual([
      design.views[1]!.viewId,
      design.views[0]!.viewId,
    ]);
    expect(save.mock.lastCall![0].views).toEqual(design.views);
  } finally {
    restore();
  }
});
test("a second brief operation preserves the first patch while the parent update is queued", async () => {
  const patent = createBlankPatent({ patentType: "design", name: "并发草稿" }),
    save = vi.fn();
  const previous = window.patentApi;
  Object.defineProperty(window, "patentApi", {
    configurable: true,
    value: { assets: { getPreview: async () => ({ ok: false }) } },
  });
  try {
    render(
      <DesignPatentWorkbench
        session={createPatentSession({
          patent,
          patentId: patent.patentId,
          sessionId: "queued",
          revision: 0,
          saveState: "saved",
        })}
        onUpdate={save}
      />,
    );
    await open();
    fireEvent.change(screen.getByLabelText("产品用途（必填）"), {
      target: { value: "保留当前用途" },
    });
    await userEvent.click(optionalSettings());
    await userEvent.selectOptions(screen.getByLabelText("单元图案连续方式（选填）"), "up-down");
    expect(save.mock.lastCall?.[0].brief.productUse).toBe("保留当前用途");
  } finally {
    Object.defineProperty(window, "patentApi", { configurable: true, value: previous });
  }
});
test("group picture limit remains editable without producing an unsavable aggregate", () => {
  const design = createBlankPatent({ patentType: "design", name: "批量图片" }).designPatent!;
  const details = getDesignBriefDetails(design.brief);
  details.applicationType = "set";
  const views = Array.from({ length: 1001 }, (_, i) => ({
    viewId: crypto.randomUUID(),
    assetId: crypto.randomUUID(),
    label: `图片${i}`,
    kind: "multi-image" as const,
    expression: "photo" as const,
    subjectBounds: null,
    subjectBoundsSource: null,
    subjectBoundsConfirmed: false,
    assignmentStatus: "confirmed" as const,
    assignmentEvidence: null,
    operations: [],
    note: null,
  }));
  details.groups = [
    { id: crypto.randomUUID(), name: "套件1", viewIds: views.slice(0, 1000).map((v) => v.viewId) },
  ];
  render(<DesignBriefGroups details={details} views={views} onChange={vi.fn()} />);
  expect((screen.getByLabelText("图片1000") as HTMLInputElement).disabled).toBe(true);
  expect((screen.getByLabelText("图片0") as HTMLInputElement).disabled).toBe(false);
});
test("GUI dynamic inputs link and reorder actual images, retaining drafts across type switches", async () => {
  const { save, restore } = setup();
  try {
    await open();
    await userEvent.click(optionalSettings());
    expect(screen.getByRole("combobox", { name: "图形用户界面（GUI）" })).toBeDefined();
    await userEvent.selectOptions(screen.getByLabelText("图形用户界面（GUI）"), "dynamic");
    await userEvent.type(screen.getByLabelText("GUI 用途（条件必填）"), "控制设备运行");
    await userEvent.type(screen.getByLabelText("所应用的产品（条件必填）"), "电子设备");
    await userEvent.type(screen.getByLabelText("动态变化过程（条件必填）"), "点击后切换到运行状态");
    await userEvent.selectOptions(screen.getByLabelText("添加变化状态图片"), "起始状态图");
    await userEvent.selectOptions(screen.getByLabelText("添加变化状态图片"), "变化状态图1");
    await userEvent.click(screen.getByRole("button", { name: "上移状态 2" }));
    expect(save.mock.lastCall![0].brief.details.gui.frames).toHaveLength(2);
    await userEvent.selectOptions(screen.getByLabelText("图形用户界面（GUI）"), "none");
    await userEvent.click(screen.getByRole("button", { name: "正文预览" }));
    expect(screen.getByRole("region", { name: "简要说明实时预览" }).textContent).not.toContain(
      "控制设备运行",
    );
    await userEvent.click(screen.getByRole("button", { name: "填写内容" }));
    await userEvent.selectOptions(screen.getByLabelText("图形用户界面（GUI）"), "dynamic");
    expect((screen.getByLabelText("GUI 用途（条件必填）") as HTMLTextAreaElement).value).toBe(
      "控制设备运行",
    );
    expect(DesignPatentSchema.safeParse(save.mock.lastCall![0]).success).toBe(true);
  } finally {
    restore();
  }
});
test("similar designs provide image groups and an explicit basic design without clearing existing views", async () => {
  const { design, save, restore } = setup();
  try {
    await open();
    await userEvent.click(optionalSettings());
    await userEvent.selectOptions(screen.getByLabelText("申请组织类型"), "similar");
    await userEvent.click(screen.getByRole("button", { name: "添加设计" }));
    await userEvent.click(screen.getByRole("button", { name: "添加设计" }));
    const groups = screen.getAllByRole("group", { name: /设计 [12]$/ });
    await userEvent.click(within(groups[0]!).getByLabelText("起始状态图"));
    await userEvent.click(within(groups[1]!).getByLabelText("变化状态图1"));
    await userEvent.selectOptions(
      screen.getByLabelText("基本设计（条件必填）"),
      save.mock.lastCall![0].brief.details.groups[0].id,
    );
    const next: DesignPatent = save.mock.lastCall![0];
    expect(next.views).toEqual(design.views);
    expect(next.brief.details!.basicDesignId).toBe(next.brief.details!.groups[0]!.id);
    await userEvent.selectOptions(screen.getByLabelText("申请组织类型"), "set");
    expect(screen.getByLabelText("套件 1 名称（条件必填）")).toBeDefined();
    await userEvent.selectOptions(screen.getByLabelText("申请组织类型"), "component");
    await userEvent.selectOptions(screen.getByLabelText("组装关系（条件必填）"), "unique");
    expect(save.mock.lastCall![0].brief.details.groups).toHaveLength(2);
  } finally {
    restore();
  }
});
test("text boundaries retain an existing draft on oversized paste", async () => {
  const { save, restore } = setup();
  try {
    await open();
    const use = screen.getByLabelText("产品用途（必填）");
    await userEvent.type(use, "用于座椅");
    fireEvent.paste(use, { clipboardData: { getData: () => "长".repeat(2001) } });
    expect((use as HTMLTextAreaElement).value).toBe("用于座椅");
    expect(screen.getByRole("alert").textContent).toContain("2000");
    expect(use.getAttribute("maxlength")).toBe("2000");
  } finally {
    restore();
  }
});

test("one color checkbox adds and removes the declaration in the preview", async () => {
  const { save, restore } = setup((design) => {
    design.brief.designPoints = ["shape"];
  });
  try {
    await open();
    const color = () => screen.getByRole("checkbox", { name: "色彩" });
    const preview = () => screen.getByRole("region", { name: "简要说明实时预览" });
    await userEvent.click(color());
    expect(save.mock.lastCall?.[0].brief).toMatchObject({
      designPoints: ["shape", "color"],
      colorProtectionRequested: true,
    });
    await userEvent.click(screen.getByRole("button", { name: "正文预览" }));
    expect(preview().textContent).toContain("请求保护的外观设计包含色彩。");
    await userEvent.click(screen.getByRole("button", { name: "填写内容" }));
    await userEvent.click(color());
    expect(save.mock.lastCall?.[0].brief).toMatchObject({
      designPoints: ["shape"],
      colorProtectionRequested: false,
    });
    await userEvent.click(screen.getByRole("button", { name: "正文预览" }));
    expect(preview().textContent).not.toContain("请求保护的外观设计包含色彩。");
  } finally {
    restore();
  }
});

test.each([true, false])(
  "opening a legacy color mismatch does not rewrite its declaration (%s)",
  async (requested) => {
    const { design, save, restore } = setup((design) => {
      design.brief.designPoints = requested ? ["shape"] : ["shape", "color"];
      design.brief.colorProtectionRequested = requested;
    });
    try {
      await open();
      const color = screen.getByRole("checkbox", { name: "色彩" });
      expect(color).toHaveProperty("indeterminate", true);
      await userEvent.click(screen.getByRole("button", { name: "正文预览" }));
      expect(
        screen
          .getByRole("region", { name: "简要说明实时预览" })
          .textContent?.includes("请求保护的外观设计包含色彩。"),
      ).toBe(requested);
      expect(save).not.toHaveBeenCalled();
      await userEvent.click(screen.getByRole("button", { name: "填写内容" }));
      await userEvent.click(screen.getByRole("checkbox", { name: "色彩" }));
      expect(save.mock.lastCall?.[0].brief).toMatchObject({
        designPoints: requested ? ["shape"] : ["shape", "color"],
        colorProtectionRequested: !requested,
      });
      expect(save.mock.lastCall?.[0].views).toEqual(design.views);
    } finally {
      restore();
    }
  },
);
