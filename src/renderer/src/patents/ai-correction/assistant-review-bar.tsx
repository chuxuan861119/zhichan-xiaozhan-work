import type { Editor } from "@tiptap/core";
import { ChevronDown, ChevronUp, Ellipsis } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { resolveAIRevisions } from "../../editor/extensions/ai-revision";
import { confirmAppAction } from "../../shared/app-dialog";
import "./assistant-review-bar.css";

type Stop = { id: string; from: number; to: number };

function revisionStops(editor: Editor): Stop[] {
  const stops = new Map<string, Stop>();
  editor.state.doc.descendants((node, pos) => {
    if (!node.isText) return;
    const mark = node.marks.find(({ type }) => type.name === "aiRevision");
    if (!mark) return;
    const id = mark.attrs.id as string;
    const existing = stops.get(id);
    if (existing) existing.to = pos + node.nodeSize;
    else stops.set(id, { id, from: pos, to: pos + node.nodeSize });
  });
  return [...stops.values()];
}

export function AssistantReviewBar({ editor, label }: { editor: Editor | null; label: string }) {
  const [stops, setStops] = useState<Stop[]>([]);
  const [more, setMore] = useState(false);
  const targetScope = useRef<object | null>(null);
  const menu = useRef<HTMLFieldSetElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    targetScope.current = {};
    setMore(false);
    const update = () => setStops(editor && !editor.isDestroyed ? revisionStops(editor) : []);
    update();
    const changed = ({ transaction }: { transaction: { docChanged: boolean } }) => {
      if (transaction.docChanged) {
        setMore(false);
        update();
      }
    };
    editor?.on("transaction", changed);
    return () => {
      targetScope.current = null;
      editor?.off("transaction", changed);
    };
  }, [editor]);
  useEffect(() => {
    if (!more) return;
    menu.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true });
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !menu.current?.contains(event.target)) setMore(false);
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [more]);
  if (!stops.length || !editor || editor.isDestroyed) return null;
  const navigate = (forward: boolean) => {
    const { from, to } = editor.state.selection;
    const target = forward
      ? (stops.find((stop) => stop.from >= to && stop.to > to) ?? stops[0])
      : (stops.findLast((stop) => stop.to <= from && stop.from < from) ?? stops.at(-1));
    if (!target) return;
    editor.chain().setTextSelection({ from: target.from, to: target.to }).scrollIntoView().run();
    editor.view.focus();
  };
  const decide = async (accept: boolean) => {
    setMore(false);
    const scope = targetScope.current;
    const snapshot = editor.state.doc;
    const ids = stops.map(({ id }) => id);
    if (
      !accept &&
      !(await confirmAppAction(
        `撤回${label}中的 ${ids.length} 处 AI 修订？新增文字将移除，拟删原文将保留。`,
        { confirmLabel: "全部撤回", cancelLabel: "取消" },
      ))
    )
      return;
    if (scope === targetScope.current && !editor.isDestroyed && editor.state.doc === snapshot) {
      resolveAIRevisions(editor, ids, accept);
    }
  };
  return (
    <section className="assistant-review-bar" aria-label="当前文档待审修订">
      <strong>{label}</strong>
      <div className="assistant-review-navigation">
        <button
          type="button"
          aria-label="上一处修订"
          title="上一处修订"
          onClick={() => navigate(false)}
        >
          <ChevronUp size={14} aria-hidden="true" />
        </button>
        <button
          type="button"
          aria-label="下一处修订"
          title="下一处修订"
          onClick={() => navigate(true)}
        >
          <ChevronDown size={14} aria-hidden="true" />
        </button>
      </div>
      <button
        type="button"
        disabled={!editor.isEditable}
        onClick={() => void decide(true)}
        title="接受当前文档的全部修订（可撤销）"
      >
        全部接受
      </button>
      <fieldset
        ref={menu}
        className="assistant-review-more"
        aria-label="修订操作"
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setMore(false);
        }}
        onKeyDown={(event) => {
          if (more && event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            setMore(false);
            trigger.current?.focus();
          }
        }}
      >
        <button
          ref={trigger}
          type="button"
          aria-label="更多修订操作"
          title="更多修订操作"
          aria-haspopup="menu"
          aria-expanded={more}
          onClick={() => setMore((value) => !value)}
        >
          <Ellipsis size={15} aria-hidden="true" />
        </button>
        {more ? (
          <div role="menu" aria-label="更多修订操作" className="assistant-review-more-menu">
            <button
              type="button"
              role="menuitem"
              disabled={!editor.isEditable}
              onClick={() => void decide(false)}
            >
              全部撤回
            </button>
          </div>
        ) : null}
      </fieldset>
    </section>
  );
}
