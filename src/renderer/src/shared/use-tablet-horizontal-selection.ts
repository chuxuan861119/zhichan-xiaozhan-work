import { type RefObject, useLayoutEffect } from "react";
import { isTabletLayout } from "./tablet-input";

/** Reveal the selected item within a portrait strip, without scrolling the dialog or page. */
export function useTabletHorizontalSelection(
  ref: RefObject<HTMLElement | null>,
  selection: string | null,
  selector: string,
) {
  useLayoutEffect(() => {
    const reveal = () => {
      const strip = ref.current;
      if (!strip || selection === null || !isTabletLayout() || window.innerWidth > 760) return;
      const selected = strip.querySelector<HTMLElement>(selector);
      if (!selected || strip.scrollWidth <= strip.clientWidth) return;
      const bounds = strip.getBoundingClientRect();
      const item = selected.getBoundingClientRect();
      if (item.left < bounds.left) strip.scrollLeft += item.left - bounds.left;
      else if (item.right > bounds.right) strip.scrollLeft += item.right - bounds.right;
    };
    reveal();
    window.addEventListener("resize", reveal);
    window.addEventListener("workbench-tablet-metrics", reveal);
    return () => {
      window.removeEventListener("resize", reveal);
      window.removeEventListener("workbench-tablet-metrics", reveal);
    };
  }, [ref, selection, selector]);
}
