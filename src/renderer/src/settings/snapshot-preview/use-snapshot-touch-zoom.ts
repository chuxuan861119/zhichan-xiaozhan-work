import { type RefObject, useEffect } from "react";
import { hasOptimizedTouch } from "../../shared/tablet-input";

/** Scale only the read-only preview, keeping its controls and saved document untouched. */
export function useSnapshotTouchZoom(ref: RefObject<HTMLElement | null>, identity: string) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: each preview/book begins at its normal reading size.
  useEffect(() => {
    const viewport = ref.current;
    if (!viewport || !hasOptimizedTouch()) return;
    const content = viewport.querySelector<HTMLElement>("[data-snapshot-zoom-content]");
    if (!content) return;
    let scale = 1;
    let gesture: { ids: number[]; distance: number } | null = null;
    let finishing = false;
    const originalWidth = content.style.width;
    content.style.zoom = "1";
    const start = (event: TouchEvent) => {
      if (event.touches.length !== 2 || finishing) return;
      const touches = Array.from(event.touches);
      if (!touches.every((t) => t.target instanceof Node && viewport.contains(t.target))) return;
      const [a, b] = touches as [Touch, Touch];
      const distance = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      if (distance < 8) return;
      // CSS zoom on an auto-width block otherwise narrows its layout width,
      // reflowing the paper and its margins instead of magnifying the preview.
      const width = content.getBoundingClientRect().width / scale;
      if (width > 0) content.style.width = `${width}px`;
      gesture = { ids: touches.map((t) => t.identifier), distance };
      if (event.cancelable) event.preventDefault();
    };
    const move = (event: TouchEvent) => {
      if (!gesture) {
        if (finishing && event.cancelable) event.preventDefault();
        return;
      }
      const [a, b] = gesture.ids.map((id) =>
        Array.from(event.touches).find((t) => t.identifier === id),
      );
      if (!a || !b || !event.cancelable) {
        gesture = null;
        finishing = event.touches.length > 0;
        return;
      }
      event.preventDefault();
      const distance = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      if (distance < 8) return;
      const next = Math.min(2, Math.max(0.5, (scale * distance) / gesture.distance));
      const rect = viewport.getBoundingClientRect();
      const x = (a.clientX + b.clientX) / 2 - rect.left;
      const y = (a.clientY + b.clientY) / 2 - rect.top;
      const left = (viewport.scrollLeft + x) / scale;
      const top = (viewport.scrollTop + y) / scale;
      content.style.zoom = String(next);
      viewport.scrollLeft = left * next - x;
      viewport.scrollTop = top * next - y;
      scale = next;
      gesture.distance = distance;
    };
    const end = (event: TouchEvent) => {
      if (
        gesture &&
        !gesture.ids.every((id) => Array.from(event.touches).some((t) => t.identifier === id))
      )
        gesture = null;
      finishing = event.touches.length > 0;
    };
    viewport.addEventListener("touchstart", start, { passive: false });
    viewport.addEventListener("touchmove", move, { passive: false });
    viewport.addEventListener("touchend", end);
    viewport.addEventListener("touchcancel", end);
    return () => {
      content.style.removeProperty("zoom");
      content.style.width = originalWidth;
      viewport.removeEventListener("touchstart", start);
      viewport.removeEventListener("touchmove", move);
      viewport.removeEventListener("touchend", end);
      viewport.removeEventListener("touchcancel", end);
    };
  }, [ref, identity]);
}
