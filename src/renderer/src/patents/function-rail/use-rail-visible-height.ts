import { type RefObject, useLayoutEffect } from "react";
import { hasOptimizedTouch, isTextEntry } from "../../shared/tablet-input";

function contentViewportBottom() {
  const root = document.documentElement;
  const nativeHeight =
    root.dataset.deviceForm === "tablet" || root.dataset.tabletKeyboard === "true"
      ? Number.parseFloat(root.style.getPropertyValue("--harmony-content-height"))
      : NaN;
  return Number.isFinite(nativeHeight) && nativeHeight > 0
    ? Math.min(window.innerHeight, nativeHeight)
    : window.innerHeight;
}

export function measureDockedRailViewport(slot: HTMLElement) {
  let top = 0;
  let bottom = contentViewportBottom();
  for (let parent = slot.parentElement; parent; parent = parent.parentElement) {
    if (!/auto|scroll|hidden|clip/.test(getComputedStyle(parent).overflowY)) continue;
    const edge = parent.getBoundingClientRect().top + parent.clientTop;
    top = Math.max(top, edge);
    bottom = Math.min(bottom, edge + parent.clientHeight);
  }
  return { offset: top - slot.getBoundingClientRect().top, height: Math.max(0, bottom - top) };
}

export function measureRailVisibleHeight(slot: HTMLElement): number {
  let top = Math.max(0, slot.getBoundingClientRect().top);
  let bottom = contentViewportBottom();
  for (let parent = slot.parentElement; parent; parent = parent.parentElement) {
    const style = getComputedStyle(parent);
    if (!/auto|scroll|hidden|clip/.test(style.overflowY)) continue;
    top = Math.max(top, parent.getBoundingClientRect().top + parent.clientTop);
    bottom = Math.min(
      bottom,
      // Sticky positioning is constrained by the content bottom, not the
      // scrollport's padding. Keep that padding out of the rail's height.
      parent.getBoundingClientRect().top +
        parent.clientTop +
        parent.clientHeight -
        (Number.parseFloat(style.paddingBottom) || 0),
    );
  }
  const configuredGap = Number.parseFloat(
    getComputedStyle(slot).getPropertyValue("--rail-bottom-gap"),
  );
  const bottomGap = Number.isFinite(configuredGap) ? Math.max(0, configuredGap) : 12;
  return Math.max(0, Math.floor(bottom - top - bottomGap));
}

export function useRailVisibleHeight(
  ref: RefObject<HTMLElement | null>,
  stateKey: string,
  portalHost: HTMLElement | null = null,
) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: A portal host change replaces the ref node without changing the expanded layout state.
  useLayoutEffect(() => {
    const slot = ref.current;
    if (!slot || stateKey.endsWith(":false")) return;
    let frame = 0;
    let revealInput = false;
    const measure = () => {
      frame = 0;
      if (slot.dataset.layout === "docked") {
        const viewport = measureDockedRailViewport(slot);
        slot.style.setProperty("--rail-viewport-offset", `${viewport.offset}px`);
        slot.style.setProperty("--rail-visible-height", `${viewport.height}px`);
      } else {
        slot.style.setProperty("--rail-visible-height", `${measureRailVisibleHeight(slot)}px`);
      }
      const shouldReveal = revealInput;
      revealInput = false;
      const active = document.activeElement;
      if (!shouldReveal || !hasOptimizedTouch() || !isTextEntry(active) || !slot.contains(active))
        return;
      const rail = slot.querySelector<HTMLElement>(".patent-global-function-rail");
      if (!rail) return;
      const scroller =
        rail.dataset.customHeader === "true"
          ? rail.querySelector<HTMLElement>(".patent-global-function-rail__body")
          : rail;
      if (!scroller) return;
      const visible = scroller.getBoundingClientRect();
      const field = active.getBoundingClientRect();
      // Reveal within this panel only; never scroll the document or refocus an input.
      if (field.bottom > visible.bottom - 6)
        scroller.scrollTop += field.bottom - visible.bottom + 6;
      else if (field.top < visible.top + 6) scroller.scrollTop -= visible.top + 6 - field.top;
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    const scheduleReveal = () => {
      revealInput = true;
      schedule();
    };
    const observer = new ResizeObserver(schedule);
    const inputFocused = (event: FocusEvent) => {
      if (hasOptimizedTouch() && event.target instanceof Node && slot.contains(event.target))
        scheduleReveal();
    };
    for (let parent = slot.parentElement; parent; parent = parent.parentElement) {
      observer.observe(parent);
    }
    measure();
    window.addEventListener("resize", scheduleReveal);
    window.addEventListener("workbench-tablet-metrics", scheduleReveal);
    window.addEventListener("focusin", inputFocused);
    document.addEventListener("scroll", schedule, true);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", scheduleReveal);
      window.removeEventListener("workbench-tablet-metrics", scheduleReveal);
      window.removeEventListener("focusin", inputFocused);
      document.removeEventListener("scroll", schedule, true);
    };
  }, [ref, stateKey, portalHost]);
}
