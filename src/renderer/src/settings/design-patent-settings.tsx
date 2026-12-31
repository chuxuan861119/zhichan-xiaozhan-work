import { useState } from "react";
import {
  type AutoTrimOptions,
  AutoTrimOptionsSchema,
  DEFAULT_AUTO_TRIM,
} from "../../../shared/settings/design-auto-trim";
import type { AppSettingsPatch } from "../../../shared/settings/model";
import "./preference-pages.css";

export function DesignPatentSettings({
  format = "docx",
  autoTrim = DEFAULT_AUTO_TRIM,
  onSave,
}: {
  format?: "docx" | "pdf" | undefined;
  autoTrim?: AutoTrimOptions | undefined;
  onSave?: ((patch: AppSettingsPatch) => Promise<boolean>) | undefined;
}) {
  const [formatOverride, setFormat] = useState<"docx" | "pdf">();
  const [trimOverride, setTrim] = useState<AutoTrimOptions>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const draftFormat = formatOverride ?? format;
  const draftTrim = trimOverride ?? autoTrim;
  const changed =
    draftFormat !== format ||
    draftTrim.mode !== autoTrim.mode ||
    draftTrim.tolerance !== autoTrim.tolerance;
  const save = async () => {
    if (!onSave || busy || !changed || !AutoTrimOptionsSchema.safeParse(draftTrim).success) return;
    setBusy(true);
    setMessage("");
    try {
      const saved = await onSave({
        designBriefExportFormat: draftFormat,
        designAutoTrimDefaults: draftTrim,
      });
      if (saved) {
        setFormat(undefined);
        setTrim(undefined);
      }
      setMessage(saved ? "已保存。" : "保存失败，请重试。");
    } catch {
      setMessage("保存失败，请重试。");
    } finally {
      setBusy(false);
    }
  };
  return (
    <section
      className="settings-page settings-preferences settings-compact"
      aria-label="外观设计设置"
    >
      <div className="preference-group">
        <h4>导出</h4>
        <div className="preference-card">
          <label className="preference-row">
            <span className="preference-copy">
              <span>简要说明默认导出格式</span>
              <small>导出前仍可临时切换格式。</small>
            </span>
            <select
              value={draftFormat}
              disabled={busy}
              onChange={(event) => {
                setMessage("");
                setFormat(event.currentTarget.value === "pdf" ? "pdf" : "docx");
              }}
            >
              <option value="docx">DOCX</option>
              <option value="pdf">PDF</option>
            </select>
          </label>
        </div>
      </div>
      <div className="preference-group">
        <h4>一键裁剪</h4>
        <div className="preference-card">
          <label className="preference-row">
            <span className="preference-copy">
              <span>默认裁剪边缘</span>
            </span>
            <select
              value={draftTrim.mode}
              disabled={busy}
              onChange={(event) => {
                setMessage("");
                setTrim({
                  ...draftTrim,
                  mode: event.currentTarget.value as AutoTrimOptions["mode"],
                  tolerance: Number.isNaN(draftTrim.tolerance)
                    ? autoTrim.tolerance
                    : draftTrim.tolerance,
                });
              }}
            >
              <option value="auto">自动（透明边或白边）</option>
              <option value="transparent">仅透明边缘</option>
              <option value="solid">纯色边缘</option>
            </select>
          </label>
          <label className="preference-row">
            <span className="preference-copy">
              <span>默认颜色容差</span>
              <small>用于白边或纯色边缘，范围为 0–50。仅裁透明边时不生效。</small>
            </span>
            <input
              type="number"
              min={0}
              max={50}
              step={1}
              aria-label="默认颜色容差"
              disabled={busy || draftTrim.mode === "transparent"}
              value={Number.isNaN(draftTrim.tolerance) ? "" : draftTrim.tolerance}
              onChange={(event) => {
                setMessage("");
                setTrim({ ...draftTrim, tolerance: event.currentTarget.valueAsNumber });
              }}
            />
          </label>
        </div>
      </div>
      <button
        className="primary-button"
        type="button"
        disabled={
          !onSave || busy || !changed || !AutoTrimOptionsSchema.safeParse(draftTrim).success
        }
        onClick={() => void save()}
      >
        保存外观设计设置
      </button>
      <p role="status">{message}</p>
    </section>
  );
}
