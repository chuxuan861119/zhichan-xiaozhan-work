import type { Editor } from "@tiptap/core";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { resolveAIRevisions } from "../extensions/ai-revision";
import "./ai-revision-overlay.css";

type Line = {
  id: string;
  kind: "insert" | "delete";
  left: number;
  right: number;
  top: number;
  bottom: number;
};

function revisionLines(dom: HTMLElement, host: HTMLElement): Line[] {
  const lines: Line[] = [];
  const marks = dom.querySelectorAll<HTMLElement>("[data-ai-revision-id][data-ai-revision-kind]");
  if (!marks.length) return lines;
  const origin = host.getBoundingClientRect();
  const scale = host.offsetWidth && origin.width ? origin.width / host.offsetWidth : 1;
  for (const mark of marks) {
    const { aiRevisionId: id, aiRevisionKind: kind } = mark.dataset;
    if (!id || (kind !== "insert" && kind !== "delete")) continue;
    for (const rect of mark.getClientRects()) {
      if (!rect.width || !rect.height) continue;
      const left = (rect.left - origin.left) / scale;
      const right = (rect.right - origin.left) / scale;
      const top = (rect.top - origin.top) / scale;
      const bottom = (rect.bottom - origin.top) / scale;
      const previous = lines.at(-1);
      const adjacent =
        previous &&
        Math.abs(left - previous.right) < 1.6 &&
        Math.min(bottom, previous.bottom) - Math.max(top, previous.top) > 0;
      // Formatting can split a single revision into multiple inline elements on the same line.
      if (adjacent && previous.id === id && previous.kind === kind) {
        previous.right = right + 1.3;
        previous.top = Math.min(previous.top, top - 3.5);
        previous.bottom = Math.max(previous.bottom, bottom + 3.5);
      } else {
        if (adjacent) previous.right = left - 0.85;
        lines.push({
          id,
          kind,
          left: left + (adjacent ? 0.85 : -1.3),
          right: right + 1.3,
          top: top - 3.5,
          bottom: bottom + 3.5,
        });
      }
    }
  }
  return lines;
}

// Keep the actions inside both the window and scrolling panes, including split-screen editors.
function actionPlacement(anchor: HTMLElement) {
  const bounds = anchor.getBoundingClientRect();
  let right = window.innerWidth;
  let top = 0;
  let bottom = window.innerHeight;
  for (let pane = anchor.parentElement; pane; pane = pane.parentElement) {
    const style = getComputedStyle(pane);
    const clips = /auto|scroll|hidden|clip/;
    if (clips.test(style.overflowX)) right = Math.min(right, pane.getBoundingClientRect().right);
    if (clips.test(style.overflowY)) {
      const paneBox = pane.getBoundingClientRect();
      top = Math.max(top, paneBox.top);
      bottom = Math.min(bottom, paneBox.bottom);
    }
  }
  const halfHeight = bounds.height;
  const center = Math.max(
    top + halfHeight,
    Math.min(bottom - halfHeight, bounds.top + halfHeight / 2),
  );
  return {
    left: right - bounds.right < 4 * bounds.width + 2,
    centerPercent: halfHeight ? (100 * (center - bounds.top)) / halfHeight : 50,
  };
}

export function AIRevisionOverlay({ editor }: { editor: Editor }) {
  const [host, setHost] = useState<{ container: HTMLElement; portal: HTMLElement } | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [active, setActive] = useState<
    ({ key: string } & ReturnType<typeof actionPlacement>) | null
  >(null);
  const group = useRef<HTMLFieldSetElement>(null);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const delayClose = useCallback(() => {
    clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => setActive(null), 180);
  }, []);
  useEffect(() => {
    if (!host) return;
    const { container, portal } = host;
    const move = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (target.closest(".ai-revision-controls")) {
        clearTimeout(hideTimer.current);
        return;
      }
      const mark = target.closest<HTMLElement>("[data-ai-revision-id]");
      if (!mark || !editor.isEditable) {
        delayClose();
        return;
      }
      const frames = portal.querySelectorAll<HTMLElement>(".ai-revision-frame");
      for (const frame of frames) {
        if (
          frame.dataset.id !== mark.dataset.aiRevisionId ||
          frame.dataset.kind !== mark.dataset.aiRevisionKind
        )
          continue;
        const r = frame.getBoundingClientRect();
        if (
          event.clientX < r.left - 2 ||
          event.clientX > r.right + 2 ||
          event.clientY < r.top ||
          event.clientY > r.bottom
        )
          continue;
        clearTimeout(hideTimer.current);
        const badge = frame.querySelector("button");
        if (badge) setActive({ key: frame.dataset.key!, ...actionPlacement(badge) });
        return;
      }
    };
    container.addEventListener("mouseover", move);
    container.addEventListener("mousemove", move);
    container.addEventListener("mouseleave", delayClose);
    return () => {
      container.removeEventListener("mouseover", move);
      container.removeEventListener("mousemove", move);
      container.removeEventListener("mouseleave", delayClose);
      clearTimeout(hideTimer.current);
    };
  }, [host, editor, delayClose]);
  useLayoutEffect(() => {
    const dom = editor.view.dom;
    const container = dom.parentElement;
    if (!container) return;
    // Tiptap moves the editor container's children during EditorContent teardown.
    // Move a dedicated host as a unit so React's portal children keep their parent.
    const portal = dom.ownerDocument.createElement("div");
    portal.className = "ai-revision-portal";
    container.append(portal);
    setHost({ container, portal });
    let frame = 0;
    const measure = () => {
      frame = 0;
      const next = revisionLines(dom, container);
      container.classList.toggle("ai-revision-host", next.length > 0);
      setLines((previous) => (!next.length && !previous.length ? previous : next));
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    const update = ({ transaction }: { transaction: { docChanged: boolean } }) => {
      if (transaction.docChanged) schedule();
    };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    observer?.observe(dom);
    editor.on("transaction", update);
    window.addEventListener("resize", schedule);
    document.fonts?.addEventListener("loadingdone", schedule);
    // A scroll inside the editor (e.g. a wide table) moves marked text relative to the host.
    dom.addEventListener("scroll", schedule, true);
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
      editor.off("transaction", update);
      window.removeEventListener("resize", schedule);
      document.fonts?.removeEventListener("loadingdone", schedule);
      dom.removeEventListener("scroll", schedule, true);
      container.classList.remove("ai-revision-host");
      portal.remove();
    };
  }, [editor]);
  useEffect(() => {
    if (!active) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (group.current?.contains(document.activeElement)) {
        group.current.querySelector("button")?.focus({ preventScroll: true });
        event.stopPropagation();
      }
      setActive(null);
    };
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !group.current?.contains(event.target)) setActive(null);
    };
    document.addEventListener("keydown", closeOnEscape, true);
    document.addEventListener("pointerdown", outside, true);
    return () => {
      document.removeEventListener("keydown", closeOnEscape, true);
      document.removeEventListener("pointerdown", outside, true);
    };
  }, [active]);
  if (!host || !lines.length) return null;
  return createPortal(
    <div className="ai-revision-overlay" contentEditable={false}>
      {lines.map((line, index) => {
        const key = `${line.id}:${line.kind}:${index}`;
        const open = active?.key === key;
        const expand = (anchor: HTMLElement) => setActive({ key, ...actionPlacement(anchor) });
        const resolve = (accept: boolean) => {
          setActive(null);
          if (editor.isEditable && resolveAIRevisions(editor, [line.id], accept))
            editor.view.focus();
        };
        const title = line.kind === "insert" ? "AI 新增修订" : "AI 删除修订";
        return (
          <div
            key={key}
            data-kind={line.kind}
            data-id={line.id}
            data-key={key}
            data-active={active?.key.startsWith(line.id + ":") || undefined}
            className="ai-revision-frame"
            style={{
              left: line.left,
              top: line.top,
              width: Math.max(1, line.right - line.left),
              height: line.bottom - line.top,
            }}
          >
            <fieldset
              className="ai-revision-controls"
              ref={open ? group : undefined}
              data-open={open || undefined}
              data-left={(open && active.left) || undefined}
              aria-label={title}
              onMouseLeave={() => {
                if (open) delayClose();
              }}
              onBlur={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget)) setActive(null);
              }}
            >
              <button
                type="button"
                className="ai-revision-badge"
                aria-label={title}
                title={title}
                aria-expanded={open}
                disabled={!editor.isEditable}
                onMouseEnter={(event) => {
                  if (editor.isEditable) expand(event.currentTarget);
                }}
                onFocus={(event) => expand(event.currentTarget)}
                onMouseDown={(event) => event.preventDefault()}
                onClick={(event) => expand(event.currentTarget)}
              >
                AI
              </button>
              {open && editor.isEditable ? (
                <div className="ai-revision-actions" style={{ top: `${active.centerPercent}%` }}>
                  <button
                    type="button"
                    aria-label="接受此修订"
                    title="接受此修订"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => resolve(true)}
                  >
                    ✓
                  </button>
                  <button
                    type="button"
                    aria-label="拒绝此修订"
                    title="拒绝此修订"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => resolve(false)}
                  >
                    ×
                  </button>
                </div>
              ) : null}
            </fieldset>
          </div>
        );
      })}
    </div>,
    host.portal,
  );
}
