import { X } from "lucide-react";
import { useEffect, useState } from "react";
import { APPLICATION_VERSION } from "../../../shared/branding";
import qr from "../assets/feedback-qq-group.jpg";
import "./bundled-invitation.css";

const day = 86400000;
export function BundledInvitation({
  version = APPLICATION_VERSION,
  blocked = false,
}: {
  version?: string;
  blocked?: boolean;
}) {
  const key = `work.feedback.invite.${version}`;
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    function sync() {
      clearTimeout(timer);
      let v: string | null;
      try {
        v = localStorage.getItem(key);
      } catch {
        return;
      }
      const remaining = Number(v) - Date.now();
      setVisible(v !== "never" && !(remaining > 0));
      if (remaining > 0) timer = setTimeout(sync, Math.min(day, remaining));
    }
    sync();
    window.addEventListener("storage", sync);
    window.addEventListener("focus", sync);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("storage", sync);
      window.removeEventListener("focus", sync);
    };
  }, [key]);
  function hide(never = false) {
    setVisible(false);
    try {
      localStorage.setItem(key, never ? "never" : String(Date.now() + day));
    } catch {
      return;
    }
    window.dispatchEvent(new StorageEvent("storage", { key }));
  }
  if (blocked || !visible) return null;
  return (
    <aside className="work-invite" aria-label="反馈群邀请函">
      <button
        type="button"
        className="invite-close"
        title="关闭，24 小时后再提醒"
        aria-label="关闭邀请函"
        onClick={() => hide()}
      >
        <X size={17} />
      </button>
      <div className="invite-head">
        <svg viewBox="0 0 48 46" width="40" height="40" aria-hidden="true">
          <path fill="#2565d8" d="M3 18 21 4q3-2 6 0l18 14v21H3Z" />
          <rect x="9" y="8" width="30" height="29" rx="3" fill="white" />
          <path stroke="#84b3ff" strokeWidth="2.3" strokeLinecap="round" d="M16 15h16m-16 5h10" />
          <path fill="#7eafff" d="M3 18 24 31 45 18v20q0 4-4 4H7q-4 0-4-4Z" />
          <path fill="#4684ef" d="M4 41 21 28q3-2 6 0l17 13q-1 1-4 1H8Z" />
        </svg>
        <div>
          知产小栈 Work<span>邀请函</span>
        </div>
      </div>
      <div className="invite-row">
        <div>
          <h2>邀请您加入反馈交流群</h2>
          <p>
            哪里用得顺手，哪里还不够好？
            <br />
            欢迎扫码进群，和我们聊聊。
          </p>
          <strong>QQ 群 · 1126433961</strong>
        </div>
        <div className="update-feedback-qr">
          <img src={qr} alt="QQ 群 1126433961 加群二维码" />
        </div>
      </div>
      <footer>
        <button type="button" title="当前版本内不再提示" onClick={() => hide(true)}>
          不再提示
        </button>
        <button type="button" className="invite-later" onClick={() => hide()}>
          下次再说
        </button>
      </footer>
    </aside>
  );
}
