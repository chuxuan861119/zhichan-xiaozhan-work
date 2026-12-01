import {
  type KlecksViewport,
  panViewport,
  type ViewportPoint,
  zoomViewport,
} from "./klecks-viewport";

type Wheel = Pick<WheelEvent, "deltaX" | "deltaY" | "deltaMode" | "altKey">;
export function wheelViewport(
  view: KlecksViewport,
  event: Wheel,
  anchor: ViewportPoint,
  pageHeight: number,
  zoomWithWheel: boolean,
): KlecksViewport {
  if (![event.deltaX, event.deltaY, pageHeight].every(Number.isFinite))
    throw new Error("滚轮导航参数无效。");
  const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? pageHeight : 1;
  if (zoomWithWheel || event.altKey) {
    const exponent = Math.max(-10, Math.min(10, (-event.deltaY * unit) / 500));
    return zoomViewport(
      view,
      Math.max(0.01, Math.min(128, view.zoom * Math.exp(exponent))),
      anchor,
    );
  }
  return panViewport(view, { x: -event.deltaX * unit, y: -event.deltaY * unit });
}

export function bindKlecksWheelInput(
  element: HTMLElement,
  driver: {
    platform: "windows" | "mac" | "harmony";
    viewport(): KlecksViewport | null;
    enabled(): boolean;
    zoomWithWheel(): boolean;
    changed(view: KlecksViewport): void;
    error(error: unknown): void;
  },
): () => void {
  const wheel = (event: WheelEvent) => {
    const view = driver.viewport();
    if (!view || event.defaultPrevented) return;
    // Own wheel events only over the canvas. A pending gesture must not scroll the page.
    event.preventDefault();
    event.stopPropagation();
    // Chromium represents a macOS trackpad pinch as a Ctrl-modified pixel wheel event.
    const macPinch = driver.platform === "mac" && event.ctrlKey && event.deltaMode === 0;
    if (!driver.enabled() || event.metaKey || (event.ctrlKey && !macPinch)) return;
    const box = element.getBoundingClientRect();
    try {
      driver.changed(
        wheelViewport(
          view,
          event,
          { x: event.clientX - box.left, y: event.clientY - box.top },
          box.height,
          macPinch || driver.zoomWithWheel(),
        ),
      );
    } catch (error) {
      driver.error(error);
    }
  };
  element.addEventListener("wheel", wheel, { passive: false });
  return () => element.removeEventListener("wheel", wheel);
}
