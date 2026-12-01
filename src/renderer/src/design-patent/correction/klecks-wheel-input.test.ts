import { describe, expect, it, vi } from "vitest";
import { screenToImage } from "./klecks-viewport";
import { bindKlecksWheelInput, wheelViewport } from "./klecks-wheel-input";

const view = { x: 10, y: 20, zoom: 2, pixelRatio: 2 };
const event = { deltaX: 0, deltaY: 100, deltaMode: 0, altKey: false };
describe("editor wheel navigation", () => {
  it.each(["mac", "windows", "harmony"] as const)(
    "only handles trackpad pinch wheel input on Mac (%s)",
    (platform) => {
      const canvas = document.createElement("canvas");
      const changed = vi.fn();
      const release = bindKlecksWheelInput(canvas, {
        platform,
        viewport: () => view,
        enabled: () => true,
        zoomWithWheel: () => false,
        changed,
        error: vi.fn(),
      });
      const anchor = { x: 123, y: 140 };
      try {
        canvas.dispatchEvent(
          new WheelEvent("wheel", {
            ...event,
            ctrlKey: true,
            clientX: anchor.x,
            clientY: anchor.y,
            cancelable: true,
          }),
        );
        if (platform === "mac") {
          const next = changed.mock.calls[0]?.[0];
          expect(next.zoom).toBeLessThan(view.zoom);
          expect(screenToImage(next, anchor).x).toBeCloseTo(screenToImage(view, anchor).x, 10);
          expect(screenToImage(next, anchor).y).toBeCloseTo(screenToImage(view, anchor).y, 10);
        } else {
          expect(changed).not.toHaveBeenCalled();
        }
      } finally {
        release();
      }
    },
  );
  it("pans by default without changing physical zoom", () => {
    expect(wheelViewport(view, event, { x: 100, y: 100 }, 500, false)).toEqual({ ...view, y: -80 });
    expect(view.y).toBe(20);
  });
  it("zooms around pointer only when enabled or Alt is held", () => {
    const anchor = { x: 123, y: 140 };
    const next = wheelViewport(view, { ...event, altKey: true }, anchor, 500, false);
    expect(next.zoom).toBeLessThan(view.zoom);
    expect(screenToImage(next, anchor).x).toBeCloseTo(screenToImage(view, anchor).x, 10);
    expect(screenToImage(next, anchor).y).toBeCloseTo(screenToImage(view, anchor).y, 10);
    expect(wheelViewport(view, event, anchor, 500, true)).toEqual(next);
  });
  it("normalizes line and page wheel units", () => {
    expect(
      wheelViewport(view, { ...event, deltaY: 1, deltaMode: 1 }, { x: 0, y: 0 }, 500, false).y,
    ).toBe(4);
    expect(
      wheelViewport(view, { ...event, deltaY: 1, deltaMode: 2 }, { x: 0, y: 0 }, 500, false).y,
    ).toBe(-480);
  });
});
