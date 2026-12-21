import { z } from "zod";

export type ExportIssue = {
  severity: "warning" | "error";
  code:
    | "FORMULA_RASTERIZED"
    | "CHEMISTRY_RENDERED_AS_IMAGE"
    | "FLOWCHART_RENDERED_AS_IMAGE"
    | "FONT_SUBSTITUTED"
    | "MISSING_ASSET"
    | "UNSUPPORTED_STYLE"
    | "PENDING_AI_REVISIONS"
    | "EXPORT_FAILED";
  nodeId: string | null;
  message: string;
};

export const ExportIssueSchema: z.ZodType<ExportIssue> = z
  .object({
    severity: z.enum(["warning", "error"]),
    code: z.enum([
      "FORMULA_RASTERIZED",
      "CHEMISTRY_RENDERED_AS_IMAGE",
      "FLOWCHART_RENDERED_AS_IMAGE",
      "FONT_SUBSTITUTED",
      "MISSING_ASSET",
      "UNSUPPORTED_STYLE",
      "PENDING_AI_REVISIONS",
      "EXPORT_FAILED",
    ]),
    nodeId: z.string().nullable(),
    message: z.string(),
  })
  .strict();

export const pendingAiRevisionExportIssue: ExportIssue = {
  severity: "warning",
  code: "PENDING_AI_REVISIONS",
  nodeId: null,
  message: "文稿有未处理的 AI 修订，本次输出包含新增文字，不包含待删除文字。原稿中的修订仍然保留。",
};

export type ExportReport = {
  format: "docx" | "pdf" | "patdoc";
  outputPath: string;
  issues: ExportIssue[];
};
