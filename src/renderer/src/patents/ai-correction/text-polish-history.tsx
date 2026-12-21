import {
  Archive,
  MessagesSquare,
  Pencil,
  Pin,
  PinOff,
  RotateCcw,
  Search,
  Square,
  Trash2,
} from "lucide-react";
import { Fragment, useEffect, useState } from "react";
import type { TextPolishWorkspace } from "../../../../shared/ai-correction/text-polish-contract";
import { confirmAppAction, promptAppText } from "../../shared/app-dialog";

export type HistoryAction = "rename" | "trash" | "stop" | "archive" | "restore" | "purge";
const folders = { active: "最近", archive: "已归档", trash: "回收站" };

function highlight(text: string, needle: string) {
  if (!needle) return text;
  const lower = text.toLocaleLowerCase();
  const parts = [];
  let offset = 0;
  for (let at = lower.indexOf(needle); at >= 0; at = lower.indexOf(needle, offset)) {
    parts.push(text.slice(offset, at), <mark key={at}>{text.slice(at, at + needle.length)}</mark>);
    offset = at + needle.length;
  }
  return [...parts, text.slice(offset)];
}
const labels = {
  running: "思考中",
  completed: "",
  failed: "失败",
  cancelled: "已停止",
  idle: "",
};

export function TextPolishHistory({
  items,
  patentId = "",
  sessionId,
  onRefresh,
  busy,
  currentId,
  onOpen,
  onManage,
  onRecover,
}: {
  items: TextPolishWorkspace["history"];
  patentId?: string;
  sessionId?: string | undefined;
  onRefresh?: (() => Promise<void>) | undefined;
  busy: boolean;
  currentId?: string | null;
  onOpen(id: string): Promise<void>;
  onManage?(action: HistoryAction, id: string, title?: string): Promise<void>;
  onRecover?(id: string): Promise<void>;
}) {
  const [query, setQuery] = useState("");
  const [count, setCount] = useState(20);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [folder, setFolder] = useState<keyof typeof folders>("active");
  const [matches, setMatches] = useState<Map<string, string | undefined> | null>(null);
  const needle = query.trim().toLocaleLowerCase();
  const [retry, setRetry] = useState(0);
  const [searchFailed, setSearchFailed] = useState(false);
  // Polling replaces the array even when the searchable content hasn't changed.
  const searchKey =
    needle && sessionId
      ? JSON.stringify([
          retry,
          items.map(({ conversationId, title, updatedAt, status, error }) => [
            conversationId,
            title,
            updatedAt,
            status,
            error,
          ]),
        ])
      : "";
  useEffect(() => {
    setMatches(null);
    setSearchFailed(false);
    if (!needle || !sessionId || !searchKey) return;
    let live = true;
    const timer = setTimeout(async () => {
      try {
        const result = await window.patentApi.aiCorrection.polishWorkspace({
          patentId,
          sessionId,
          action: "search",
          searchFolder: folder,
          query: needle,
          conversationId: null,
        });
        if (!result.ok) throw Error(result.error.message);
        if (live)
          setMatches(new Map(result.value.history.map((m) => [m.conversationId, m.snippet])));
      } catch {
        if (live) {
          setMatches(new Map());
          setSearchFailed(true);
        }
      }
    }, 300);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [needle, patentId, sessionId, searchKey, folder]);
  const waiting = Boolean(needle && sessionId && !matches);
  const group = (item: (typeof items)[number]) => {
    if (item.pinned) return "置顶";
    if (item.status === "running") return "进行中";
    const today = new Date();
    const day = new Date(item.updatedAt).toDateString();
    if (day === today.toDateString()) return "今天";
    today.setDate(today.getDate() - 1);
    return day === today.toDateString() ? "昨天" : "更早";
  };
  const filtered = items
    .filter((item) => (item.folder ?? "active") === folder)
    .filter((item) =>
      sessionId
        ? !needle || (!item.error && matches?.has(item.conversationId))
        : item.title.toLocaleLowerCase().includes(needle),
    )
    .sort(
      (a, b) =>
        Number(!!b.pinned) - Number(!!a.pinned) ||
        Number(b.status === "running") - Number(a.status === "running") ||
        b.updatedAt.localeCompare(a.updatedAt),
    );
  const run = async (work: () => Promise<void>) => {
    if (pending || busy) return;
    setPending(true);
    setError(null);
    try {
      await work();
    } catch (error) {
      setError(error instanceof Error ? error.message : "操作失败，请重试。");
    } finally {
      setPending(false);
    }
  };
  return (
    <>
      {(items.length > 0 || query || folder !== "active") && (
        <fieldset className="polish-history-folders" aria-label="对话分类">
          {(["active", "archive", "trash"] as const).map((key) => (
            <button
              type="button"
              key={key}
              aria-pressed={folder === key}
              disabled={pending}
              onClick={() => {
                setFolder(key);
                setQuery("");
                setError(null);
                setCount(20);
              }}
            >
              {folders[key]}
            </button>
          ))}
        </fieldset>
      )}
      {(items.some((item) => (item.folder ?? "active") === folder) || query) && (
        <div className="polish-history-search">
          <Search size={15} aria-hidden="true" />
          <input
            type="search"
            aria-label="搜索历史对话"
            placeholder={sessionId ? "搜索对话" : "搜索对话名称"}
            maxLength={200}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setError(null);
              setCount(20);
            }}
          />
        </div>
      )}
      <div className="polish-history-list" key={folder + ":" + needle}>
        {error ? (
          <p role="alert" className="ai-form-error">
            {error}
          </p>
        ) : null}
        {searchFailed ? (
          <p role="alert">
            搜索失败{" "}
            <button type="button" onClick={() => setRetry((value) => value + 1)}>
              重试
            </button>
          </p>
        ) : waiting ? (
          <p role="status">正在搜索…</p>
        ) : filtered.length === 0 ? (
          <p className="polish-history-empty" role="status">
            {needle ? <Search size={26} /> : <MessagesSquare size={30} />}
            {needle
              ? "没有匹配的对话"
              : folder === "trash"
                ? "回收站为空"
                : folder === "archive"
                  ? "暂无归档对话"
                  : "暂无历史对话"}
          </p>
        ) : null}
        {filtered.slice(0, count).map((item, index) => (
          <Fragment key={item.conversationId}>
            {(!index || group(filtered[index - 1]!) !== group(item)) && <h4>{group(item)}</h4>}
            <div key={item.conversationId} className="polish-history-row">
              <button
                type="button"
                className="polish-history__item"
                aria-label={folder === "active" ? `打开${item.title}` : item.title}
                aria-current={item.conversationId === currentId ? "true" : undefined}
                disabled={busy || pending || Boolean(item.error) || folder !== "active"}
                onClick={() => void run(() => onOpen(item.conversationId))}
              >
                <strong title={item.title}>{highlight(item.title, needle)}</strong>
                {needle && matches?.get(item.conversationId) && (
                  <small className="polish-history-snippet">
                    {highlight(matches.get(item.conversationId) ?? "", needle)}
                  </small>
                )}
                <span>
                  {item.updatedAt && (
                    <time
                      dateTime={item.updatedAt}
                      title={new Date(item.updatedAt).toLocaleString()}
                    >
                      {new Date(item.updatedAt).toLocaleString("zh-CN", {
                        ...(new Date(item.updatedAt).toDateString() === new Date().toDateString()
                          ? {}
                          : { dateStyle: "short" as const }),
                        timeStyle: "short",
                      })}
                    </time>
                  )}
                  {item.error ?? labels[item.status ?? "idle"]}
                </span>
              </button>
              {item.error && onRecover ? (
                <button
                  type="button"
                  disabled={busy || pending}
                  onClick={() => void run(() => onRecover(item.conversationId))}
                >
                  保留异常文件并隔离此对话
                </button>
              ) : null}
              {!item.error && onManage ? (
                <div className="polish-history-actions">
                  {folder === "active" && sessionId && (
                    <button
                      type="button"
                      className="polish-icon-action"
                      aria-label={(item.pinned ? "取消置顶" : "置顶") + item.title}
                      title={item.pinned ? "取消置顶" : "置顶"}
                      disabled={busy || pending}
                      onClick={() =>
                        void run(async () => {
                          const result = await window.patentApi.aiCorrection.polishWorkspace({
                            patentId,
                            sessionId,
                            action: "preferences",
                            conversationId: item.conversationId,
                            pinned: !item.pinned,
                          });
                          if (!result.ok) throw Error(result.error.message);
                          await onRefresh?.();
                        })
                      }
                    >
                      {item.pinned ? <PinOff size={15} /> : <Pin size={15} />}
                    </button>
                  )}
                  {item.status === "running" ? (
                    <button
                      type="button"
                      className="polish-icon-action"
                      title="停止思考"
                      aria-label={`停止${item.title}`}
                      disabled={busy || pending}
                      onClick={() => void run(() => onManage("stop", item.conversationId))}
                    >
                      <Square size={15} />
                    </button>
                  ) : null}
                  {item.status !== "running" && (
                    <button
                      type="button"
                      className="polish-icon-action"
                      aria-label={(folder === "active" ? "归档" : "恢复") + item.title}
                      title={folder === "active" ? "归档" : "恢复到最近"}
                      disabled={busy || pending}
                      onClick={() =>
                        void run(() =>
                          onManage(
                            folder === "active" ? "archive" : "restore",
                            item.conversationId,
                          ),
                        )
                      }
                    >
                      {folder === "active" ? <Archive size={15} /> : <RotateCcw size={15} />}
                    </button>
                  )}
                  {folder === "active" && (
                    <button
                      type="button"
                      className="polish-icon-action"
                      title="重命名"
                      aria-label={`重命名${item.title}`}
                      disabled={busy || pending || item.status === "running"}
                      onClick={() =>
                        void run(async () => {
                          const title = await promptAppText("对话名称（最多 80 字符）", item.title);
                          if (title === null) return;
                          if (!title.trim() || title.trim().length > 80)
                            throw new Error("名称需要 1 至 80 字符。");
                          await onManage("rename", item.conversationId, title.trim());
                        })
                      }
                    >
                      <Pencil size={15} />
                    </button>
                  )}
                  <button
                    type="button"
                    className="polish-icon-action"
                    title={folder === "trash" ? "永久删除" : "移入回收站"}
                    aria-label={(folder === "trash" ? "永久删除" : "删除") + item.title}
                    disabled={busy || pending || item.status === "running"}
                    onClick={() =>
                      void run(async () => {
                        if (
                          await confirmAppAction(
                            folder === "trash"
                              ? `永久删除“${item.title}”及其草稿？此操作不可撤销，专利正文和已有备份不受影响。`
                              : `将“${item.title}”及其草稿移入回收站？可随时恢复。`,
                          )
                        )
                          await onManage(
                            folder === "trash" ? "purge" : "trash",
                            item.conversationId,
                          );
                      })
                    }
                  >
                    <Trash2 size={15} />
                  </button>
                </div>
              ) : null}
            </div>
          </Fragment>
        ))}
        {filtered.length > count ? (
          <button type="button" onClick={() => setCount((value) => value + 20)}>
            显示更多
          </button>
        ) : null}
      </div>
    </>
  );
}
