import { Download, FileText, Images } from "lucide-react";
import { isAssignedDesignView } from "../../../shared/patent/design-patent";
import type { CanonicalPatent } from "../../../shared/patent/model";
import { getDesignWorkflowStatuses } from "../design-patent/design-workflow";
import { StandardDialog } from "../shared/standard-dialog";
import "./patent-folder-dialog.css";

export type DesignFolderStep = "images" | "brief" | "review";

/** Material shortcuts, not a separate exporter: the design workflow validates and exports the package. */
export function DesignPatentFolder({
  patent,
  busy = false,
  onNavigate,
  onClose,
}: {
  patent: CanonicalPatent;
  busy?: boolean;
  onNavigate(step: DesignFolderStep): void;
  onClose(): void;
}) {
  const design = patent.designPatent;
  const views = design?.views ?? [];
  const assigned = views.filter(isAssignedDesignView).length;
  const briefComplete =
    design && getDesignWorkflowStatuses(design, patent.name).brief === "complete";
  return (
    <StandardDialog
      open
      title={patent.name ?? "未命名专利"}
      subtitle="外观设计材料"
      closeLabel="关闭文件夹"
      size="xl"
      onCancel={onClose}
      closeDisabled={busy}
      className="patent-folder"
      bodyClassName="design-patent-folder__body"
      footer={
        <>
          <button type="button" disabled={busy} onClick={onClose}>
            关闭
          </button>
          <button
            type="button"
            className="primary-button"
            disabled={busy || !design}
            onClick={() => onNavigate("review")}
          >
            <Download size={16} aria-hidden="true" /> 前往导出
          </button>
        </>
      }
    >
      <section aria-label="视图与照片">
        <div className="design-patent-folder__heading">
          <h3>
            <Images size={17} aria-hidden="true" />
            视图与照片
          </h3>
          <button type="button" disabled={busy || !design} onClick={() => onNavigate("images")}>
            打开图片整理
          </button>
        </div>
        {views.length ? (
          <>
            <p>
              共 {views.length} 张 · 已分配 {assigned} 张 · 待分配 {views.length - assigned} 张
            </p>
            <ul aria-label="案件图片" className="design-patent-folder__views">
              {views.map((view) => (
                <li key={view.viewId}>
                  <span title={view.label}>{view.label}</span>
                  <small>{isAssignedDesignView(view) ? "已分配" : "待分配"}</small>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p>{design ? "尚未导入图片，可到图片整理添加。" : "外观设计材料不可用。"}</p>
        )}
      </section>
      <section aria-label="简要说明">
        <div className="design-patent-folder__heading">
          <h3>
            <FileText size={17} aria-hidden="true" />
            简要说明
          </h3>
          <button type="button" disabled={busy || !design} onClick={() => onNavigate("brief")}>
            打开简要说明
          </button>
        </div>
        <p>{briefComplete ? "已填写" : "待完善"} · 支持导出 DOCX 或 PDF</p>
      </section>
    </StandardDialog>
  );
}
