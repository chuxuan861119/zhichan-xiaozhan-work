import { act, render } from "@testing-library/react";
import { createElement, useRef } from "react";
import { createPortal } from "react-dom";
import { PatentGlobalFunctionRail } from "../patent-global-function-rail";
import { PatentFunctionRailScope } from "./function-rail-context";
import {
  measureDockedRailViewport,
  measureRailVisibleHeight,
  useRailVisibleHeight,
} from "./use-rail-visible-height";

test("a retained book's rail remeasures on activation without waiting for a scroll", () => {
  vi.useFakeTimers();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const originalBounds = HTMLElement.prototype.getBoundingClientRect;
  let visibleSlotTop = 140;
  const bounds = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains("patent-global-function-rail-slot")) {
        return new DOMRect(0, this.hidden ? 0 : visibleSlotTop, 280, 0);
      }
      return originalBounds.call(this);
    });
  function Probe({ active }: { active: boolean }) {
    return createElement(PatentFunctionRailScope, {
      scopeKey: "retained-position",
      initialSpace: "fits",
      children: createElement(
        "div",
        { className: "patent-book-transition-surface", "data-active": active },
        createElement(PatentGlobalFunctionRail, {
          title: "说明书",
          bookKind: "description",
          children: "书册工具",
        }),
      ),
    });
  }
  const view = render(createElement(Probe, { active: true }));
  try {
    const slot = view.getByRole("complementary").parentElement;
    const offset = () => slot?.style.getPropertyValue("--rail-viewport-offset");
    expect(offset()).toBe("-140px");

    view.rerender(createElement(Probe, { active: false }));
    act(() => document.dispatchEvent(new Event("scroll")));
    act(() => vi.advanceTimersByTime(32));
    expect(offset()).toBe("-140px");

    visibleSlotTop = 160;
    view.rerender(createElement(Probe, { active: true }));
    expect(offset()).toBe("-160px");
  } finally {
    view.unmount();
    bounds.mockRestore();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

test.each(["tablet", "desktop"])(
  "reveals an input after geometry changes without fighting manual scrolling: %s",
  (form) => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    document.documentElement.dataset.deviceForm = form;
    function Probe() {
      const ref = useRef<HTMLDivElement>(null);
      useRailVisibleHeight(ref, "overlay:true");
      return createElement(
        "div",
        { ref },
        createElement(
          "aside",
          { className: "patent-global-function-rail", "data-testid": "rail" },
          createElement("input", { "data-testid": "field" }),
        ),
      );
    }
    const view = render(createElement(Probe));
    try {
      const rail = view.getByTestId("rail");
      const field = view.getByTestId("field");
      rail.getBoundingClientRect = () => ({ top: 120, bottom: 240 }) as DOMRect;
      field.getBoundingClientRect = () => ({ top: 230, bottom: 260 }) as DOMRect;
      act(() => field.focus());
      act(() => vi.advanceTimersByTime(32));
      expect(rail.scrollTop).toBe(form === "tablet" ? 26 : 0);
      rail.scrollTop = 0;
      act(() => rail.dispatchEvent(new Event("scroll")));
      act(() => vi.advanceTimersByTime(32));
      expect(rail.scrollTop).toBe(0);
      act(() => window.dispatchEvent(new Event("workbench-tablet-metrics")));
      act(() => vi.advanceTimersByTime(32));
      expect(rail.scrollTop).toBe(form === "tablet" ? 26 : 0);
    } finally {
      view.unmount();
      delete document.documentElement.dataset.deviceForm;
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  },
);

test("an initially expanded rail remeasures after its portal host becomes available", () => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const host = document.createElement("div");
  document.body.append(host);
  function Probe({ target }: { target: HTMLElement | null }) {
    const ref = useRef<HTMLDivElement>(null);
    useRailVisibleHeight(ref, "overlay:true", target);
    const rail = createElement("div", {
      ref,
      "data-layout": "overlay",
      "data-testid": "measured-rail",
    });
    return target ? createPortal(rail, target) : rail;
  }
  const view = render(createElement(Probe, { target: null }));
  expect(
    view.getByTestId("measured-rail").style.getPropertyValue("--rail-visible-height"),
  ).not.toBe("");
  act(() => view.rerender(createElement(Probe, { target: host })));
  expect(
    view.getByTestId("measured-rail").style.getPropertyValue("--rail-visible-height"),
  ).not.toBe("");
  view.unmount();
  host.remove();
  vi.unstubAllGlobals();
});

test("tablet overlay and docked rails use native keyboard bounds and restore after hiding", () => {
  const slot = document.createElement("div");
  document.body.append(slot);
  slot.getBoundingClientRect = () => ({ top: 120 }) as DOMRect;
  vi.stubGlobal("innerHeight", 586);
  document.documentElement.dataset.deviceForm = "tablet";
  try {
    document.documentElement.style.setProperty("--harmony-content-height", "255px");
    expect(measureRailVisibleHeight(slot)).toBe(123);
    expect(measureDockedRailViewport(slot).height).toBe(255);
    document.documentElement.style.setProperty("--harmony-content-height", "548px");
    expect(measureRailVisibleHeight(slot)).toBe(416);
    delete document.documentElement.dataset.deviceForm;
    expect(measureRailVisibleHeight(slot)).toBe(454);
  } finally {
    delete document.documentElement.dataset.deviceForm;
    document.documentElement.style.removeProperty("--harmony-content-height");
    slot.remove();
    vi.unstubAllGlobals();
  }
});

test("docked scrolling fills the workspace including its padding at every page position", () => {
  const workspace = document.createElement("div");
  const slot = document.createElement("div");
  workspace.style.cssText = "overflow-y:auto;padding:20px";
  workspace.append(slot);
  document.body.append(workspace);
  Object.defineProperty(workspace, "clientHeight", { value: 600 });
  workspace.getBoundingClientRect = () => ({ top: 120 }) as DOMRect;
  vi.stubGlobal("innerHeight", 800);
  try {
    for (const top of [140, 120, 80, -300]) {
      slot.getBoundingClientRect = () => ({ top }) as DOMRect;
      expect(measureDockedRailViewport(slot)).toEqual({ offset: 120 - top, height: 600 });
    }
  } finally {
    workspace.remove();
    vi.unstubAllGlobals();
  }
});

test("reserves scrollport bottom padding so the sticky rail can return to its top", () => {
  const workspace = document.createElement("div");
  const slot = document.createElement("div");
  workspace.style.overflowY = "auto";
  workspace.style.paddingBottom = "20px";
  workspace.append(slot);
  document.body.append(workspace);
  Object.defineProperty(workspace, "clientHeight", { value: 600 });
  workspace.getBoundingClientRect = () => ({ top: 120 }) as DOMRect;
  slot.getBoundingClientRect = () => ({ top: 120 }) as DOMRect;
  vi.stubGlobal("innerHeight", 800);
  try {
    expect(measureRailVisibleHeight(slot)).toBe(568);
  } finally {
    workspace.remove();
    vi.unstubAllGlobals();
  }
});

test("does not expand the rail into offscreen space when the page has scrolled", () => {
  const workspace = document.createElement("div");
  const slot = document.createElement("div");
  workspace.style.overflowY = "auto";
  workspace.append(slot);
  document.body.append(workspace);
  Object.defineProperty(workspace, "clientHeight", { value: 600 });
  workspace.getBoundingClientRect = () => ({ top: 120 }) as DOMRect;
  slot.getBoundingClientRect = () => ({ top: -300 }) as DOMRect;
  vi.stubGlobal("innerHeight", 800);
  try {
    expect(measureRailVisibleHeight(slot)).toBe(588);
  } finally {
    workspace.remove();
    vi.unstubAllGlobals();
  }
});

test("keeps the rail above the clipped workspace bottom including a bottom gap", () => {
  const workspace = document.createElement("div");
  const slot = document.createElement("div");
  workspace.style.overflowY = "auto";
  workspace.append(slot);
  document.body.append(workspace);
  Object.defineProperty(workspace, "clientHeight", { value: 734 });
  workspace.getBoundingClientRect = () => ({ top: 112 }) as DOMRect;
  slot.getBoundingClientRect = () => ({ top: 132 }) as DOMRect;
  vi.stubGlobal("innerHeight", 872);
  try {
    expect(measureRailVisibleHeight(slot)).toBe(702);
  } finally {
    workspace.remove();
    vi.unstubAllGlobals();
  }
});
