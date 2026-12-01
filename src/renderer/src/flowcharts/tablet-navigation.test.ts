import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

function setup(deviceForm = "tablet", realignScroll = false, touchOptimized?: string) {
  const container = document.createElement("div");
  const nativeUps: Event[] = [];
  container.addEventListener("pointerup", (event) => nativeUps.push(event));
  const listeners: Record<string, (event: unknown) => void> = {};
  const frames = new Map<number, () => void>();
  let sequence = 0;
  const view = {
    scale: 1,
    translate: { x: 0, y: 0 },
    scaleAndTranslate: vi.fn((scale, x, y) => {
      view.scale = scale;
      view.translate = { x, y };
      if (realignScroll) {
        container.scrollLeft += 40;
        container.scrollTop += 40;
      }
    }),
  };
  const graph = {
    container,
    view,
    escape: vi.fn(),
    isEditing: () => false,
    isEnabled: () => true,
    panningHandler: { reset: vi.fn() },
  };
  const ui = {
    editor: { graph },
    typingShim: document.createElement("textarea"),
    showTypingShim: vi.fn(),
    hideTypingShim: vi.fn(),
  };
  const originalTypingShim = ui.showTypingShim;
  const context = {
    globalThis: {},
    document: { documentElement: { dataset: { deviceForm, touchOptimized } } },
    window: {
      PointerEvent: class extends Event {
        pointerId: number;
        pointerType: string;
        constructor(type: string, init: PointerEventInit) {
          super(type, init);
          this.pointerId = init.pointerId ?? 0;
          this.pointerType = init.pointerType ?? "";
        }
      },
      addEventListener: (type: string, fn: (event: unknown) => void) => {
        listeners[type] = fn;
      },
      removeEventListener: vi.fn(),
      requestAnimationFrame: (fn: () => void) => {
        frames.set(++sequence, fn);
        return sequence;
      },
      cancelAnimationFrame: (id: number) => {
        frames.delete(id);
      },
    },
  };
  runInNewContext(readFileSync("resources/drawio/runtime/tablet-navigation.js", "utf8"), context);
  const runtime = (
    context.globalThis as {
      PatentTabletNavigation?: {
        install: (options: unknown) => { reset: () => void; dispose: () => void };
      };
    }
  ).PatentTabletNavigation!;
  const navigation = runtime.install({
    editorUi: ui,
    document: context.document,
    window: context.window,
  });
  const send = (type: string, id: number, x = 0, y = 0, pointerType = "touch") => {
    const event = {
      target: container,
      pointerId: id,
      pointerType,
      clientX: x,
      clientY: y,
      preventDefault: vi.fn(),
      stopImmediatePropagation: vi.fn(),
    };
    listeners[type]!(event);
    return event;
  };
  const paint = () => {
    const callbacks = [...frames.values()];
    frames.clear();
    for (const fn of callbacks) fn();
  };
  return {
    send,
    paint,
    frames,
    graph,
    view,
    navigation,
    nativeUps,
    ui,
    originalTypingShim,
    container,
  };
}

test("desktop density on Harmony PC still supports touch navigation and avoids the typing shim on tap", () => {
  const s = setup("desktop", false, "true");
  s.send("pointerdown", 1, 100, 100, "mouse");
  s.ui.showTypingShim();
  expect(s.originalTypingShim).toHaveBeenCalledOnce();
  s.send("pointerdown", 1, 100, 100);
  s.ui.showTypingShim();
  expect(s.ui.hideTypingShim).toHaveBeenCalledOnce();
  s.send("pointerdown", 2, 300, 100);
  s.send("pointermove", 2, 400, 100);
  s.paint();
  expect(s.view.scale).toBe(1.5);
  s.navigation.dispose();
});

test("two-finger navigation pans and pinches around the midpoint once per frame without editing", () => {
  const s = setup();
  expect(s.send("pointerdown", 1, 100, 100).preventDefault).not.toHaveBeenCalled();
  expect(s.send("pointerdown", 2, 300, 100).preventDefault).toHaveBeenCalled();
  expect(s.graph.escape).toHaveBeenCalledOnce();
  expect(s.nativeUps).toHaveLength(1);
  expect((s.nativeUps[0] as Event & { isConsumed: boolean }).isConsumed).toBe(true);
  s.send("pointermove", 1, 120, 130);
  s.send("pointermove", 2, 320, 130);
  expect(s.frames.size).toBe(1);
  s.paint();
  expect(s.view.scaleAndTranslate).toHaveBeenLastCalledWith(1, 20, 30);
  s.send("pointermove", 1, 20, 130);
  s.send("pointermove", 2, 420, 130);
  s.paint();
  expect(s.view.scaleAndTranslate).toHaveBeenLastCalledWith(2, -90, -35);
  s.send("pointerdown", 3, 500, 100);
  s.send("pointerup", 3);
  s.send("pointermove", 2, 420, 140);
  s.paint();
  expect(s.view.scaleAndTranslate).toHaveBeenCalledTimes(3);
  s.send("pointerup", 1);
  expect(s.send("pointermove", 2, 500, 200).preventDefault).toHaveBeenCalled();
  s.send("pointerup", 2);
  expect(s.send("click", 2).preventDefault).toHaveBeenCalled();
  expect(s.send("pointerdown", 4).preventDefault).not.toHaveBeenCalled();
  s.navigation.dispose();
});

test("keeps pan under the fingers when native page layout adjusts scrollbars", () => {
  const s = setup("tablet", true);
  s.send("pointerdown", 1, 100, 100);
  s.send("pointerdown", 2, 300, 100);
  s.send("pointermove", 1, 120, 130);
  s.send("pointermove", 2, 320, 130);
  s.paint();
  expect((200 + s.view.translate.x) * s.view.scale - s.container.scrollLeft).toBe(220);
  expect((100 + s.view.translate.y) * s.view.scale - s.container.scrollTop).toBe(130);
  s.navigation.dispose();
});

test.each(["tablet", "desktop"])(
  "shape selection typing shim uses the right keyboard policy on %s",
  (form) => {
    const s = setup(form);
    s.ui.showTypingShim();
    expect(s.ui.hideTypingShim).toHaveBeenCalledTimes(form === "tablet" ? 1 : 0);
    expect(s.originalTypingShim).toHaveBeenCalledTimes(form === "tablet" ? 0 : 1);
    s.navigation.dispose();
    expect(s.ui.showTypingShim).toBe(s.originalTypingShim);
    expect(s.ui.typingShim.hasAttribute("inputmode")).toBe(false);
  },
);

test.each(["desktop", "tablet"])(
  "leaves mouse and single contact native on %s; resets queued work",
  (form) => {
    const s = setup(form);
    s.send("pointerdown", 1, 100, 100, "mouse");
    s.send("pointerdown", 2, 300, 100, "mouse");
    expect(s.graph.escape).not.toHaveBeenCalled();
    s.send("pointerdown", 1, 100, 100);
    s.send("pointermove", 1, 200, 100);
    expect(s.view.scaleAndTranslate).not.toHaveBeenCalled();
    s.send("pointerdown", 2, 300, 100);
    s.send("pointermove", 1, 150, 100);
    s.navigation.reset();
    s.paint();
    expect(s.view.scaleAndTranslate).not.toHaveBeenCalled();
    expect(s.send("pointermove", 1).preventDefault).not.toHaveBeenCalled();
    s.navigation.dispose();
  },
);
