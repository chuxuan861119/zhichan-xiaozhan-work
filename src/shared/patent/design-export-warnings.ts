import { isHeldForOmittedView, resolvedOrthographicOmissions } from "./design-omission-status.js";
import {
  type DesignPatent,
  type DesignPatentIssue,
  inspectDesignPatent,
  isAssignedDesignView,
} from "./design-patent.js";
export const CORRECTION_ISSUE_CODES = new Set<DesignPatentIssue["code"]>([
  "subject-bounds-unavailable",
  "subject-bounds-unconfirmed",
  "view-width-mismatch",
  "view-height-mismatch",
  "view-depth-mismatch",
]);
export function designExportWarnings(design: DesignPatent, productName: string | null) {
  const messages = inspectDesignPatent(design, productName)
    .filter(
      (issue) =>
        !CORRECTION_ISSUE_CODES.has(issue.code) &&
        issue.code !== "missing-images" &&
        issue.code !== "unassigned-images",
    )
    .map((issue) => issue.message);
  const omitted = resolvedOrthographicOmissions(design);
  const held = design.views.filter(
    (view) => !isAssignedDesignView(view) && !isHeldForOmittedView(view, omitted),
  );
  if (held.length) messages.unshift(`暂存区有 ${held.length} 张待分配图片，不参与导出。`);
  if (!design.views.some(isAssignedDesignView))
    messages.unshift("没有已分配的图片，本次仅导出简要说明。");
  return [...new Set(messages)];
}
