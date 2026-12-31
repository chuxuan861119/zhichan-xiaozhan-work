import { describe, expect, test } from "vitest";
import { designExportWarnings } from "../../../shared/patent/design-export-warnings";
import { createBlankDesignPatent, type DesignPatent } from "../../../shared/patent/design-patent";
import { setViewOmission } from "../../../shared/patent/design-view-omissions";
import { getDesignWorkflowStatuses } from "./design-workflow";

function readyDesign(): DesignPatent {
  const design = createBlankDesignPatent();
  const kinds = ["front", "rear", "left", "right", "top", "bottom"] as const;
  design.primaryExpression = "line-drawing";
  design.brief.productUse = "用于支撑使用者。";
  design.brief.designPoints = ["shape"];
  design.views = kinds.map((kind, index) => ({
    viewId: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
    kind,
    label: kind,
    assetId: `00000000-0000-4000-8000-${String(index + 101).padStart(12, "0")}`,
    expression: "line-drawing",
    subjectBounds: { leftPx: 0, topPx: 0, widthPx: 100, heightPx: 100 },
    subjectBoundsSource: "manual",
    subjectBoundsConfirmed: true,
    operations: [],
    note: null,
  }));
  design.representativeViewId = design.views[0]?.viewId ?? null;
  return design;
}

describe("getDesignWorkflowStatuses", () => {
  test("does not interrupt complete exports for automatic measurements or intentionally omitted images", () => {
    const design = readyDesign();
    for (const view of design.views) {
      view.subjectBoundsSource = "automatic";
      view.subjectBoundsConfirmed = false;
    }
    expect(designExportWarnings(design, "座椅")).toEqual([]);
    const right = design.views.find((v) => v.kind === "right")!;
    right.kind = "unassigned";
    right.label = "右视图";
    expect(
      designExportWarnings(setViewOmission(design, "right", "not-visible-during-use"), "座椅"),
    ).toEqual([]);
  });
  test("marks a blank design as needing image import and brief completion", () => {
    expect(getDesignWorkflowStatuses(createBlankDesignPatent())).toMatchObject({
      images: "needs-attention",
      correction: "not-started",
      brief: "needs-attention",
      review: "needs-attention",
    });
  });

  test("keeps unassigned images in the assignment step", () => {
    const design = readyDesign();
    design.views.push({
      ...design.views[0]!,
      viewId: "00000000-0000-4000-8000-000000000099",
      assetId: "00000000-0000-4000-8000-000000000199",
      kind: "unassigned",
      label: "待确认.png",
    });

    expect(getDesignWorkflowStatuses(design).images).toBe("needs-attention");
  });

  test("does not require assignment of a retained image for a valid omitted slot", () => {
    const design = readyDesign();
    const right = design.views.find((view) => view.kind === "right")!;
    right.kind = "unassigned";
    right.label = "右视图";
    const omitted = setViewOmission(design, "right", "not-visible-during-use");
    expect(getDesignWorkflowStatuses(omitted).images).toBe("complete");
    expect(getDesignWorkflowStatuses(setViewOmission(omitted, "right", null)).images).toBe(
      "needs-attention",
    );
    expect(
      getDesignWorkflowStatuses({
        ...omitted,
        views: [...omitted.views, { ...right, viewId: "extra", label: "未分类照片.jpg" }],
      }).images,
    ).toBe("needs-attention");
    const referenceLost = setViewOmission(omitted, "right", "same");
    referenceLost.views = referenceLost.views.filter((view) => view.kind !== "left");
    expect(getDesignWorkflowStatuses(referenceLost).images).toBe("needs-attention");
  });

  test("marks correction as needing attention when an orthographic view has no measurement", () => {
    const design = readyDesign();
    design.views[0]!.subjectBounds = null;

    expect(getDesignWorkflowStatuses(design).correction).toBe("needs-attention");
  });

  test("marks correction and review as needing attention until measured views are manually confirmed", () => {
    const design = readyDesign();
    design.views[0]!.subjectBoundsSource = "automatic";
    design.views[0]!.subjectBoundsConfirmed = false;

    expect(getDesignWorkflowStatuses(design)).toMatchObject({
      correction: "needs-attention",
      review: "needs-attention",
    });

    design.views[0]!.subjectBoundsSource = "manual";
    design.views[0]!.subjectBoundsConfirmed = true;
    expect(getDesignWorkflowStatuses(design)).toMatchObject({
      correction: "complete",
      review: "complete",
    });
  });

  test("marks brief as needing attention when the brief is incomplete", () => {
    const design = readyDesign();
    design.brief.productUse = "";

    expect(getDesignWorkflowStatuses(design).brief).toBe("needs-attention");
  });

  test("marks correction in progress after an image is assigned but before a measurable six-view set exists", () => {
    const design = createBlankDesignPatent();
    design.views = [
      {
        ...readyDesign().views[0]!,
        kind: "perspective",
        label: "立体图1",
      },
    ];

    expect(getDesignWorkflowStatuses(design).correction).toBe("in-progress");
  });

  test("marks every workflow step complete when inspection has no unresolved issue", () => {
    expect(getDesignWorkflowStatuses(readyDesign())).toEqual({
      images: "complete",
      correction: "complete",
      brief: "complete",
      review: "complete",
    });
  });
});
