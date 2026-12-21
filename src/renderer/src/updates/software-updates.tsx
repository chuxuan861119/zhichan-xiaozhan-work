import { ArrowUpRight, Download, RefreshCw, Sparkles, X } from "lucide-react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { UPDATE_OPEN_EVENT, type UpdateState } from "../../../shared/updates/model";
import { MotionPresence, useMotionPresenceClosing } from "../app/motion-presence";
import qqGroupQrCode from "../assets/feedback-qq-group.jpg";
import { StandardDialog } from "../shared/standard-dialog";
import { BundledInvitation } from "./bundled-invitation";
import { useSoftwareUpdates } from "./use-software-updates";
import "./software-updates.css";

const MANUAL_INSTALL_NOTE = "请保存文档并退出 Work，再双击安装包完成更新。";
const DOWNLOAD_INSTALL_NOTE = "安装包将保存到系统的「下载」文件夹，并在资源管理器中选中。";

const FEEDBACK_EMAIL = "反馈邮箱：yyqc861@163.com";
const FEEDBACK_WECHAT = "反馈微信：huxiulong777";
// Older clients display this compatibility line as part of the 2.2.3 feed.
const FEEDBACK_FEED_NOTE = `${FEEDBACK_EMAIL} · ${FEEDBACK_WECHAT}`;

export function SoftwareUpdates() {
  const { state, check } = useSoftwareUpdates();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const api = window.patentApi?.updates;
    void api?.start().catch(() => {});
    const show = (event: Event) => {
      setOpen(true);
      setError("");
      if ((event as CustomEvent<{ check?: boolean }>).detail?.check !== false) void check();
    };
    window.addEventListener(UPDATE_OPEN_EVENT, show);
    return () => window.removeEventListener(UPDATE_OPEN_EVENT, show);
  }, [check]);
  const dismiss = async (action: "later" | "skip", close = true) => {
    if (!state.release || busy) return;
    setBusy(true);
    setError("");
    if (close) setOpen(false);
    try {
      const result = await window.patentApi?.updates?.dismiss({
        version: state.release.version,
        action,
      });
      if (!result?.ok) throw Error("dismiss");
    } catch {
      setError("未能保存提醒偏好，请重试。");
    } finally {
      setBusy(false);
    }
  };
  const changeInstaller = async (
    action: "download" | "cancelDownload" | "showInstaller" | "openDownload",
  ) => {
    if (!state.release || busy) return;
    if (action !== "download" && action !== "cancelDownload") setBusy(true);
    setError("");
    try {
      const result = await window.patentApi?.updates?.[action]?.(state.release.version);
      if (!result?.ok) throw Error("download");
    } catch {
      setError(
        action === "openDownload"
          ? "无法打开官方下载地址，请稍后重试。"
          : action === "showInstaller"
            ? "无法查看安装包，请重试或重新下载。"
            : "更新操作未完成，请稍后重试。",
      );
    } finally {
      if (action !== "download" && action !== "cancelDownload") setBusy(false);
    }
  };
  const release = state.release;
  const installer = state.installer;
  const ready = installer?.phase === "ready";
  const transferring = installer?.phase === "downloading" || installer?.phase === "verifying";
  const primaryLabel = ready
    ? "查看安装包"
    : installer?.phase === "partial"
      ? "继续下载"
      : installer?.phase === "error"
        ? "重新下载"
        : "立即更新";
  const startUpdate = () =>
    void changeInstaller(installer ? (ready ? "showInstaller" : "download") : "openDownload");
  return (
    <>
      {createPortal(
        <BundledInvitation blocked={open || state.notification || transferring} />,
        document.body,
      )}
      {createPortal(
        <MotionPresence kind="panel">
          {state.notification && !open && release ? (
            <UpdateNotice
              release={release}
              currentVersion={state.currentVersion}
              installer={installer}
              message={state.message}
              busy={busy}
              error={error}
              onPrimary={startUpdate}
              primaryLabel={installer ? primaryLabel : "前往官方下载"}
              onCancelDownload={() => void changeInstaller("cancelDownload")}
              onClose={() => void dismiss("later", false)}
            />
          ) : null}
        </MotionPresence>,
        document.body,
      )}
      <StandardDialog
        open={open}
        portal
        title="软件更新"
        subtitle="每一次改进，都为更顺畅的撰写"
        size="m"
        className="software-update-dialog"
        onCancel={() => {
          if (!busy && !transferring) {
            if (state.notification && release) void dismiss("later");
            else setOpen(false);
          }
        }}
        closeDisabled={busy || transferring}
        footer={
          installer?.phase === "verifying" ? null : installer?.phase === "downloading" ? (
            <button
              type="button"
              className="secondary-button"
              onClick={() => void changeInstaller("cancelDownload")}
            >
              取消下载
            </button>
          ) : release ? (
            <>
              <button
                type="button"
                className="update-skip-button"
                disabled={busy || state.status === "checking"}
                onClick={() => void dismiss("skip")}
              >
                跳过此版本
              </button>
              <button
                type="button"
                className="secondary-button"
                disabled={busy}
                onClick={() => void dismiss("later")}
              >
                {ready ? "稍后安装" : "稍后提醒"}
              </button>
              <button
                type="button"
                className="primary-button"
                disabled={busy || (!installer && state.status !== "available")}
                onClick={startUpdate}
              >
                <Download size={16} />
                {installer ? primaryLabel : "前往官方下载"}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="secondary-button"
                disabled={state.status === "checking"}
                onClick={() => void check()}
              >
                {state.status === "checking" ? "正在检查…" : "重新检查"}
              </button>
              <button type="button" className="primary-button" onClick={() => setOpen(false)}>
                关闭
              </button>
            </>
          )
        }
      >
        <div className="update-detail-heading">
          <div className="update-version-card__icon" aria-hidden="true">
            <Sparkles size={26} />
          </div>
          <div>
            <h3>
              {release
                ? `新版本 ${release.version}`
                : state.status === "latest"
                  ? state.message
                  : "保持软件常新"}
            </h3>
            <p>
              当前版本 {state.currentVersion}
              {state.channel === "preview" ? " · 预览通道" : ""}
              {release
                ? ` · ${new Date(release.publishedAt).toLocaleDateString("zh-CN")} 发布`
                : ""}
            </p>
          </div>
        </div>
        <p className="update-detail-status" role="status" aria-live="polite">
          {state.status === "checking" ? (
            <RefreshCw size={16} className="update-check-spinner" aria-hidden="true" />
          ) : null}
          {state.message}
        </p>
        {release && (
          <>
            <UpdateFeedbackInvitation />
            <UpdateReleaseNotes release={release} />
            {transferring && <UpdateProgress installer={installer} />}
            {installer && !transferring && (
              <p className="update-install-note">
                {ready ? MANUAL_INSTALL_NOTE : DOWNLOAD_INSTALL_NOTE}
              </p>
            )}
            {installer && !transferring && !ready && (
              <button
                className="update-notice-view"
                type="button"
                disabled={busy || state.status !== "available"}
                onClick={() => void changeInstaller("openDownload")}
              >
                前往官方下载 <ArrowUpRight size={15} />
              </button>
            )}
            {!installer && (
              <p className="update-install-note">
                将在浏览器中打开官方下载地址。安装前请保存文档并退出软件。
              </p>
            )}
          </>
        )}
        {error && (
          <p className="update-action-error" role="alert">
            {error}
          </p>
        )}
      </StandardDialog>
    </>
  );
}
function UpdateReleaseNotes({ release }: { release: NonNullable<UpdateState["release"]> }) {
  return (
    <>
      <section className="update-release-notes">
        <h4>本次更新</h4>
        <ul>
          {[...new Set(release.notes)]
            .filter((note) => note !== FEEDBACK_FEED_NOTE)
            .map((note) => (
              <li key={note}>{note}</li>
            ))}
        </ul>
      </section>
      <div className="update-detail-metadata">
        {release.classificationVersion && (
          <span>分类号数据库：{release.classificationVersion}</span>
        )}
        {release.systemRequirement && <span>系统要求：{release.systemRequirement}</span>}
        <span>下载渠道：{new URL(release.downloadUrl).hostname}</span>
      </div>
    </>
  );
}

function UpdateFeedbackInvitation() {
  return (
    <section className="update-feedback" aria-label="反馈交流群">
      <div>
        <h4>知产小栈邀请您加入反馈交流群</h4>
        <p>遇到问题或有改进建议？欢迎扫码进群和我们交流。</p>
        <p className="update-feedback-group">QQ 群 · 1126433961</p>
        <p className="update-feedback-contact">{FEEDBACK_EMAIL}</p>
        <p className="update-feedback-contact">{FEEDBACK_WECHAT}</p>
      </div>
      <div className="update-feedback-qr">
        <img src={qqGroupQrCode} alt="QQ 群 1126433961 加群二维码" />
      </div>
    </section>
  );
}

function UpdateNotice({
  release,
  currentVersion,
  installer,
  message,
  busy,
  error,
  onClose,
  onPrimary,
  primaryLabel,
  onCancelDownload,
}: {
  release: NonNullable<UpdateState["release"]>;
  currentVersion: string;
  installer: UpdateState["installer"];
  message: string;
  busy: boolean;
  error: string;
  onClose(): void;
  onPrimary(): void;
  primaryLabel: string;
  onCancelDownload(): void;
}) {
  const closing = useMotionPresenceClosing();
  const ready = installer?.phase === "ready";
  const downloading = installer?.phase === "downloading";
  const transferring = downloading || installer?.phase === "verifying";
  return (
    <aside
      className="software-update-notice"
      data-motion={closing ? "exit" : "enter"}
      inert={closing ? true : undefined}
      aria-hidden={closing ? true : undefined}
      aria-label="新版本提醒"
    >
      {!transferring && (
        <button
          className="update-notice-close"
          type="button"
          aria-label="关闭更新提醒"
          disabled={busy}
          onClick={onClose}
        >
          <X size={16} />
        </button>
      )}
      <div className="update-notice-heading">
        <Download size={20} aria-hidden="true" />
        <strong>
          {ready ? `版本 ${release.version} 已下载` : `新版本 ${release.version} 已发布`}
        </strong>
      </div>
      <p className="update-notice-version">当前版本 {currentVersion}</p>
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: Keyboard users need to scroll long update details. */}
      <section className="update-notice-content" tabIndex={0} aria-label="更新内容">
        <UpdateFeedbackInvitation />
        <UpdateReleaseNotes release={release} />
      </section>
      {ready && <p className="update-notice-message">{MANUAL_INSTALL_NOTE}</p>}
      {transferring && <UpdateProgress installer={installer} />}
      {(installer?.phase === "error" || installer?.phase === "partial") && (
        <p role="status" className="update-notice-message">
          {message}
        </p>
      )}
      {installer?.phase === "available" && (
        <p className="update-notice-message">{DOWNLOAD_INSTALL_NOTE}</p>
      )}
      <div className="update-notice-actions">
        {downloading && (
          <button className="update-notice-secondary" type="button" onClick={onCancelDownload}>
            取消下载
          </button>
        )}
        {!transferring && (
          <>
            <button
              className="update-notice-secondary"
              type="button"
              disabled={busy}
              onClick={onClose}
            >
              {ready ? "稍后安装" : "稍后提醒"}
            </button>
            <button className="primary-button" type="button" disabled={busy} onClick={onPrimary}>
              {primaryLabel}
            </button>
          </>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
    </aside>
  );
}

function UpdateProgress({ installer }: { installer: NonNullable<UpdateState["installer"]> }) {
  const verifying = installer.phase === "verifying";
  const percent =
    !verifying && installer.total !== undefined
      ? Math.floor(((installer.received ?? 0) * 100) / installer.total)
      : undefined;
  const label = verifying ? "正在校验安装包" : "正在下载";
  return (
    <div className="update-transfer-progress">
      <div>
        <span role="status">{label}</span>
        {percent !== undefined && <span>{percent}%</span>}
      </div>
      <progress max={100} value={percent} aria-label={label} />
    </div>
  );
}
