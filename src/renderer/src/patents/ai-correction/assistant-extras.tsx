import type { Editor } from "@tiptap/core";
import { useCallback, useEffect, useMemo, useState } from "react";
import { collectPatentStructureIssues } from "../../../../shared/patent/document-structure-ruler";
import type { CanonicalPatent } from "../../../../shared/patent/model";
import type { ReferenceMarkMutationPlan } from "../../../../shared/patent/reference-mark-operations";
import { visiblePatentBookText } from "../../../../shared/patent/text";
import { runPatentInspection } from "../../../../shared/patent-inspection/engine";
import {
  claimMultipleReferenceBaseRule,
  claimMultipleReferenceChoiceRule,
  claimReferenceCycleRule,
} from "../../../../shared/patent-inspection/rules/claim-drafting";
import {
  claimKeywordReferenceRule,
  claimReferenceRule,
} from "../../../../shared/patent-inspection/rules/claims";
import {
  referenceMarkDescriptionPresenceRule,
  referenceMarkLegendMatchRule,
} from "../../../../shared/patent-inspection/rules/reference-marks";
import { prepareTurnWithdrawal, resolveAIRevisions } from "../../editor/extensions/ai-revision";
import { confirmAppAction } from "../../shared/app-dialog";
import {
  bookNames,
  buildTermEdits,
  findQuotedSources,
  type Source,
  type TextBook,
  termCounts,
} from "./assistant-patent-tools";

export type PatentTools = {
  patentId: string;
  sessionId: string;
  editor: Editor | null;
  reviewByTurn: Record<string, string[]>;
  snapshot(): CanonicalPatent;
  apply(plan: ReferenceMarkMutationPlan): boolean;
  locate(source: Source): Promise<void>;
};
export function TurnExtras({
  tools,
  turnId,
  text,
}: {
  tools: PatentTools;
  turnId: string;
  text: string;
}) {
  const ids = tools.reviewByTurn[turnId];
  const { editor } = tools;
  const pending = ids ?? [];
  const [sources, setSources] = useState<Source[] | null>(null);
  const quoted = /“[^”]+”|「[^」]+」|"[^"]+"/u.test(text);
  if (!pending.length && !quoted) return null;
  return (
    <div className="assistant-turn-extras">
      {pending.length > 0 && editor && (
        <>
          <button type="button" onClick={() => resolveAIRevisions(editor, pending, true)}>
            接受本轮
          </button>
          <button
            type="button"
            onClick={async () => {
              const doc = editor.state.doc;
              const restore = prepareTurnWithdrawal(editor, pending);
              if (
                (await confirmAppAction(
                  restore
                    ? "撤回本轮修改？重叠部分将恢复到上一版待审稿。"
                    : "撤回本轮待审标记？合并过的修订会恢复到原文，已接受的文字不会改变。",
                  { confirmLabel: "撤回本轮", cancelLabel: "取消" },
                )) &&
                !editor.isDestroyed &&
                editor.state.doc === doc
              ) {
                if (restore) restore();
                else resolveAIRevisions(editor, pending, false);
              }
            }}
          >
            撤回本轮
          </button>
        </>
      )}
      {quoted && (
        <button
          type="button"
          aria-expanded={!!sources}
          onClick={() => setSources(sources ? null : findQuotedSources(tools.snapshot(), text))}
        >
          查引文
        </button>
      )}
      {sources?.length === 0 && <small>未找到唯一匹配的引文</small>}
      {sources?.map((s) => (
        <button key={s.text} type="button" title={s.text} onClick={() => void tools.locate(s)}>
          {bookNames[s.kind]} · {s.text.slice(0, 12)}
        </button>
      ))}
    </div>
  );
}

async function referenceFromFile(file: File, tools: PatentTools) {
  if (file.size > 12 * 1024 * 1024) throw Error("请选择 12 MB 以内的文件。");
  if (/\.txt$/i.test(file.name))
    return new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
  if (/\.docx$/i.test(file.name)) {
    const response = await window.patentApi.aiCorrection.polishWorkspace({
      patentId: tools.patentId,
      sessionId: tools.sessionId,
      conversationId: null,
      action: "extract-docx",
      docx: new Uint8Array(await file.arrayBuffer()),
    });
    if (!response.ok) throw Error(response.error.message);
    return response.value.draft.referenceText ?? "";
  }
  if (!/\.pdf$/i.test(file.name)) throw Error("请选择 DOCX、PDF 或 UTF-8 文本。");
  const pdf = await import("pdfjs-dist/legacy/build/pdf.mjs");
  pdf.GlobalWorkerOptions.workerSrc = (
    await import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url")
  ).default;
  const task = pdf.getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
  try {
    const doc = await task.promise;
    if (doc.numPages > 100) throw Error("请选择 100 页以内的文件。");
    let text = "";
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      text +=
        content.items
          .map((item) => ("str" in item ? item.str + (item.hasEOL ? "\n" : "") : ""))
          .join("") + "\n";
      page.cleanup();
      if (text.length > 20000) break;
    }
    return text;
  } finally {
    await task.destroy();
  }
}

export function AssistantExtras({
  tools,
  reference,
  onAttach,
  onClose,
}: {
  tools: PatentTools;
  reference: string;
  onAttach: (value: string) => void;
  onClose: () => void;
}) {
  const { patentId, sessionId } = tools;
  const [tab, setTab] = useState("约定");
  const [notes, setNotes] = useState<string | null>(null);
  const [material, setMaterial] = useState(reference);
  const [word, setWord] = useState("");
  const [next, setNext] = useState("");
  const [feedback, setFeedback] = useState("");
  const [busy, setBusy] = useState(false);
  const patent = tools.snapshot();
  const counts = useMemo(() => termCounts(patent, word.trim()), [patent, word]);
  const abstract = patent.books.find((b) => b.kind === "abstract");
  const report = useMemo(
    () =>
      tab === "核对"
        ? runPatentInspection(patent, [
            claimReferenceRule,
            claimKeywordReferenceRule,
            claimReferenceCycleRule,
            claimMultipleReferenceBaseRule,
            claimMultipleReferenceChoiceRule,
            referenceMarkLegendMatchRule,
            referenceMarkDescriptionPresenceRule,
          ])
        : null,
    [tab, patent],
  );
  const stats = useMemo(
    () => ({
      issues: collectPatentStructureIssues(patent),
      length: abstract
        ? Array.from(visiblePatentBookText(abstract.document).replace(/\s/g, "")).length
        : 0,
    }),
    [patent, abstract],
  );
  const run = useCallback(async (job: () => Promise<void>) => {
    setBusy(true);
    setFeedback("");
    try {
      await job();
    } catch (e) {
      setFeedback(e instanceof Error ? e.message : "操作失败，请重试。");
    } finally {
      setBusy(false);
    }
  }, []);
  useEffect(() => {
    let active = true;
    void run(async () => {
      const result = await window.patentApi.aiCorrection.polishWorkspace({
        patentId,
        sessionId,
        action: "preferences",
        conversationId: null,
      });
      if (!result.ok) throw Error(result.error.message);
      if (active) setNotes(result.value.patentNotes ?? "");
    });
    return () => {
      active = false;
    };
  }, [patentId, sessionId, run]);
  const summary = (values: typeof counts) =>
    (Object.keys(bookNames) as TextBook[])
      .map((kind) => bookNames[kind] + " " + values[kind] + " 处")
      .join(" · ");
  return (
    <section className="assistant-extras" aria-label="专利工具">
      <div className="assistant-turn-extras">
        {["约定", "参考材料", "术语", "核对"].map((name) => (
          <button
            key={name}
            type="button"
            disabled={busy}
            aria-pressed={tab === name}
            onClick={() => {
              setFeedback("");
              setTab(name);
            }}
          >
            {name}
          </button>
        ))}
        <button type="button" onClick={onClose} disabled={busy}>
          返回
        </button>
      </div>
      {tab === "约定" && (
        <>
          <p>仅限本专利。保存后随新提问发送给模型，清空保存可停用。历史消息不会随之删除。</p>
          <textarea
            aria-label="本专利约定"
            disabled={busy || notes === null}
            maxLength={2000}
            placeholder="术语、已确认事实、不可改变的条件…"
            value={notes ?? ""}
            onChange={(e) => setNotes(e.target.value)}
          />
          <button
            type="button"
            disabled={busy || notes === null}
            onClick={() =>
              void run(async () => {
                const r = await window.patentApi.aiCorrection.polishWorkspace({
                  patentId,
                  sessionId,
                  action: "preferences",
                  conversationId: null,
                  patentNotes: notes?.trim(),
                });
                if (!r.ok) throw Error(r.error.message);
                onClose();
              })
            }
          >
            保存约定
          </button>
        </>
      )}
      {tab === "参考材料" && (
        <>
          <p>
            本地提取文字，不读取附图。确认后随提问发送，保存在对话中并可能用于后续上下文。请核对提取结果。
          </p>
          <input
            type="file"
            aria-label="本地参考文件"
            disabled={busy}
            accept=".docx,.pdf,.txt"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file)
                void run(async () => {
                  const text = (await referenceFromFile(file, tools)).trim();
                  if (!text || text.length > 20000)
                    throw Error("未提取到文字或超出 20000 字符，请复制所需段落。");
                  setMaterial(text);
                });
            }}
          />
          <textarea
            aria-label="核对参考文字"
            maxLength={20000}
            disabled={busy}
            value={material}
            onChange={(e) => setMaterial(e.target.value)}
          />
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              onAttach(material.trim());
              onClose();
            }}
          >
            {material.trim() ? "附到本轮" : "移除材料"}
          </button>
        </>
      )}
      {tab === "术语" && (
        <>
          <input
            aria-label="原术语"
            value={word}
            placeholder="查找术语"
            maxLength={100}
            onChange={(e) => {
              setWord(e.target.value);
              setFeedback("");
            }}
          />
          {word.trim() && <small>{summary(counts)}</small>}
          <input
            aria-label="新术语"
            value={next}
            placeholder="统一为…"
            maxLength={100}
            onChange={(e) => setNext(e.target.value)}
          />
          <button
            type="button"
            disabled={busy || !word.trim() || !next.trim()}
            onClick={() =>
              void run(async () => {
                const plan = buildTermEdits(tools.snapshot(), word.trim(), next.trim());
                if (
                  !(await confirmAppAction(
                    "将所有匹配的「" +
                      word.trim() +
                      "」统一为「" +
                      next.trim() +
                      "」？\n" +
                      summary(plan.counts) +
                      "\n仅生成待审标记，不修改附图和标记表。",
                    { title: "跨文档修订", confirmLabel: "生成待审标记", cancelLabel: "取消" },
                  ))
                )
                  return;
                if (!tools.apply(plan)) throw Error("文档已变化或当前不可编辑，未写入，请重试。");
                setFeedback("已添加待审标记。可在当前文档撤销本次操作。");
              })
            }
          >
            预览统一术语
          </button>
        </>
      )}
      {tab === "核对" && (
        <>
          <p>
            摘要 {stats.length} 字符（不含空白） · 附图标记 {patent.referenceMarks.length} 项
          </p>
          <strong>权利要求编号和说明书章节</strong>
          {!stats.issues.length && <p>未发现章节或编号缺失、重复。</p>}
          {stats.issues.map((item) => (
            <p key={item.id}>{item.summary}</p>
          ))}
          <strong>引用关系、主题名称与附图标记</strong>
          {report?.degradedRules.length ? (
            <p>有检查项未完成，请在检查问题面板复核。</p>
          ) : (
            !report?.issues.length && <p>本地规则未发现异常。</p>
          )}
          {report?.issues.map((item) => (
            <p key={item.fingerprint}>{item.summary}</p>
          ))}
        </>
      )}
      {busy ? <small role="status">正在处理…</small> : feedback && <p role="status">{feedback}</p>}
    </section>
  );
}
