import { expect, it, vi } from "vitest";
import { bindKlecksPointerInput, pointerToDocument } from "./klecks-pointer-input";

it("magic wand clicks use selection modifiers and never start a brush stroke or boundary drag", () => {
  const canvas = document.createElement("canvas"),
    wand = vi.fn(),
    paint = vi.fn(),
    move = vi.fn();
  canvas.setPointerCapture = vi.fn();
  canvas.hasPointerCapture = () => false;
  const release = bindKlecksPointerInput(canvas, {
    getViewport: () => ({ x: 0, y: 0, zoom: 2, pixelRatio: 1 }),
    setViewport: vi.fn(),
    getTool: () => "magicWand",
    magicWand: wand,
    hasSelection: () => true,
    selectionContains: () => true,
    moveSelection: move,
    beginStroke: paint,
    moveStroke: paint,
    endStroke: paint,
    cancelStroke: paint,
    redraw() {},
    onError(e) {
      throw e;
    },
  });
  try {
    for (const [shiftKey, altKey, mode] of [
      [false, false, "replace"],
      [true, false, "add"],
      [false, true, "subtract"],
      [true, true, "intersect"],
    ] as const) {
      const event = new MouseEvent("pointerdown", {
        clientX: 20,
        clientY: 40,
        button: 0,
        shiftKey,
        altKey,
      });
      Object.defineProperties(event, { pointerId: { value: 1 }, pressure: { value: 1 } });
      canvas.dispatchEvent(event);
      expect(wand).toHaveBeenLastCalledWith([10, 20, 1], mode);
    }
    expect(paint).not.toHaveBeenCalled();
    expect(move).not.toHaveBeenCalled();
  } finally {
    release();
  }
});
it.each([false, true])(
  "rectangle click clears an existing selection inside or outside its boundary (%s)",
  (inside) => {
    const canvas = document.createElement("canvas"),
      deselect = vi.fn(),
      select = vi.fn(),
      moveSelection = vi.fn();
    canvas.setPointerCapture = vi.fn();
    canvas.hasPointerCapture = () => false;
    const release = bindKlecksPointerInput(canvas, {
      getViewport: () => ({ x: 0, y: 0, zoom: 1, pixelRatio: 1 }),
      setViewport: vi.fn(),
      getTool: () => "rectangle",
      hasSelection: () => true,
      selectionContains: () => inside,
      deselect,
      select,
      moveSelection,
      beginStroke: vi.fn(),
      moveStroke: vi.fn(),
      endStroke: vi.fn(),
      cancelStroke: vi.fn(),
      redraw() {},
      onError(error) {
        throw error;
      },
    });
    const click = (shiftKey = false, altKey = false) => {
      for (const type of ["pointerdown", "pointerup"]) {
        const event = new MouseEvent(type, {
          button: 0,
          clientX: 10,
          clientY: 10,
          shiftKey,
          altKey,
        });
        Object.defineProperty(event, "pointerId", { value: 1 });
        canvas.dispatchEvent(event);
      }
    };
    click();
    expect(deselect).toHaveBeenCalledOnce();
    click(true);
    click(false, true);
    expect(deselect).toHaveBeenCalledOnce();
    for (const [type, x, y] of [
      ["pointerdown", 10, 10],
      ["pointermove", 30, 30],
      ["pointerup", 30, 30],
    ] as const) {
      const event = new MouseEvent(type, { button: 0, clientX: x, clientY: y });
      Object.defineProperty(event, "pointerId", { value: 1 });
      canvas.dispatchEvent(event);
    }
    expect(deselect).toHaveBeenCalledOnce();
    if (inside) expect(moveSelection).toHaveBeenLastCalledWith(20, 20, "commit");
    else expect(select).toHaveBeenCalledOnce();
    release();
  },
);
it("temporarily fits an image while H is held, pans its proxy and restores the previous zoom", () => {
  const canvas = document.createElement("canvas");
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 300 }) as DOMRect;
  canvas.setPointerCapture = vi.fn();
  canvas.hasPointerCapture = () => false;
  let view = { x: 0, y: 0, zoom: 2, pixelRatio: 1 };
  const original = { ...view },
    paint = vi.fn(),
    preview = vi.fn();
  const release = bindKlecksPointerInput(canvas, {
    getImageSize: () => ({ width: 800, height: 600 }),
    getViewport: () => view,
    setViewport: (next) => {
      view = next;
    },
    getTool: () => "hand",
    beginStroke: paint,
    moveStroke: paint,
    endStroke: paint,
    cancelStroke: paint,
    previewZoom: preview,
    redraw() {},
    onError(error) {
      throw error;
    },
  });
  const pointer = (type: string, x: number, y: number) => {
    const event = new MouseEvent(type, { clientX: x, clientY: y, button: 0 });
    Object.defineProperty(event, "pointerId", { value: 1 });
    canvas.dispatchEvent(event);
  };
  canvas.dispatchEvent(new KeyboardEvent("keydown", { key: "h" }));
  pointer("pointerdown", 100, 80);
  expect(view.zoom).toBe(0.5);
  pointer("pointermove", 140, 100);
  pointer("pointerup", 140, 100);
  expect(view.zoom).toBe(original.zoom);
  expect(view.x).not.toBe(original.x);
  expect(paint).not.toHaveBeenCalled();
  expect(preview).toHaveBeenLastCalledWith(null);
  canvas.dispatchEvent(new KeyboardEvent("keyup", { key: "h" }));
  release();
});
it("temporarily uses Move with the primary modifier without changing the selected tool", () => {
  const canvas = document.createElement("canvas"),
    paint = vi.fn(),
    move = vi.fn(),
    prepareMove = vi.fn();
  canvas.setPointerCapture = vi.fn();
  canvas.hasPointerCapture = () => false;
  const release = bindKlecksPointerInput(canvas, {
    getViewport: () => ({ x: 0, y: 0, zoom: 1, pixelRatio: 1 }),
    getTool: () => "brush",
    setViewport: vi.fn(),
    beginStroke: paint,
    moveStroke: paint,
    endStroke: paint,
    cancelStroke: paint,
    movePixels: move,
    prepareMove,
    redraw() {},
    onError(error) {
      throw error;
    },
  });
  for (const type of ["pointerdown", "pointerup"]) {
    const event = new MouseEvent(type, { ctrlKey: true, button: 0, clientX: 5, clientY: 5 });
    Object.defineProperty(event, "pointerId", { value: 1 });
    canvas.dispatchEvent(event);
  }
  expect(prepareMove).toHaveBeenCalledOnce();
  expect(move).toHaveBeenCalled();
  expect(paint).not.toHaveBeenCalled();
  release();
});

it("temporarily draws freehand segments in polygonal lasso and retains the unfinished selection", () => {
  const element = document.createElement("canvas"),
    select = vi.fn(),
    pending = vi.fn();
  element.setPointerCapture = vi.fn();
  element.hasPointerCapture = () => false;
  const release = bindKlecksPointerInput(element, {
    getViewport: () => ({ x: 0, y: 0, zoom: 1, pixelRatio: 1 }),
    getTool: () => "polygon",
    setViewport: vi.fn(),
    select,
    onPendingChange: pending,
    beginStroke: vi.fn(),
    moveStroke: vi.fn(),
    endStroke: vi.fn(),
    cancelStroke: vi.fn(),
    redraw() {},
    onError(error) {
      throw error;
    },
  });
  const send = (type: string, x: number, y: number, altKey = false) => {
    const event = new MouseEvent(type, { clientX: x, clientY: y, altKey, button: 0 });
    Object.defineProperty(event, "pointerId", { value: 1 });
    element.dispatchEvent(event);
  };
  send("pointerdown", 0, 0);
  send("pointerup", 0, 0);
  send("pointerdown", 10, 0);
  send("pointerup", 10, 0);
  send("pointerdown", 10, 2, true);
  send("pointermove", 12, 5, true);
  send("pointermove", 10, 10, true);
  send("pointerup", 10, 10, true);
  expect(select).not.toHaveBeenCalled();
  expect(pending).toHaveBeenLastCalledWith(true);
  element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
  expect(select).toHaveBeenCalledOnce();
  expect(select.mock.calls[0]![0][0][0]).toContainEqual([12, 5]);
  release();
});

it("supports zoom marquee, scrub zoom and Escape without editing pixels", () => {
  const element = document.createElement("canvas");
  element.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600 }) as DOMRect;
  element.setPointerCapture = vi.fn();
  element.hasPointerCapture = () => false;
  let view = { x: 0, y: 0, zoom: 1, pixelRatio: 1 },
    mode: "marquee" | "scrubby" = "marquee";
  const paint = vi.fn();
  const release = bindKlecksPointerInput(element, {
    getViewport: () => view,
    setViewport: (next) => {
      view = next;
    },
    getTool: () => "zoom",
    getNavigation: () => ({ mode, center: false }),
    beginStroke: paint,
    moveStroke: paint,
    endStroke: paint,
    cancelStroke: paint,
    redraw() {},
    onError: (error) => {
      throw error;
    },
  });
  const send = (type: string, x: number, y: number) => {
    const event = new MouseEvent(type, { clientX: x, clientY: y, button: 0 });
    Object.defineProperty(event, "pointerId", { value: 1 });
    element.dispatchEvent(event);
  };
  send("pointerdown", 100, 50);
  send("pointermove", 300, 150);
  send("pointerup", 300, 150);
  expect(view).toEqual({ x: -400, y: -100, zoom: 4, pixelRatio: 1 });
  view = { x: 0, y: 0, zoom: 1, pixelRatio: 1 };
  mode = "scrubby";
  send("pointerdown", 100, 100);
  send("pointermove", 200, 100);
  expect(view.zoom).toBe(2);
  element.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  expect(view.zoom).toBe(1);
  expect(paint).not.toHaveBeenCalled();
  release();
});

it("moves only an existing selection boundary and cancels without creating a new selection", () => {
  const element = document.createElement("div"),
    moveSelection = vi.fn(),
    select = vi.fn(),
    movePixels = vi.fn();
  element.setPointerCapture = vi.fn();
  element.hasPointerCapture = () => false;
  const release = bindKlecksPointerInput(element, {
    getViewport: () => ({ x: 0, y: 0, zoom: 2, pixelRatio: 1 }),
    getTool: () => "rectangle",
    setViewport: vi.fn(),
    selectionContains: () => true,
    moveSelection,
    movePixels,
    select,
    beginStroke: vi.fn(),
    moveStroke: vi.fn(),
    endStroke: vi.fn(),
    cancelStroke: vi.fn(),
    redraw: vi.fn(),
    onError: (error) => {
      throw error;
    },
  });
  const send = (type: string, x: number, y: number, shiftKey = false) => {
    const event = new MouseEvent(type, { clientX: x, clientY: y, button: 0, shiftKey });
    Object.defineProperties(event, {
      pointerId: { value: 1 },
      pointerType: { value: "mouse" },
      pressure: { value: 1 },
    });
    element.dispatchEvent(event);
  };
  send("pointerdown", 10, 10);
  send("pointermove", 20, 16);
  send("pointermove", 20.1, 16.1);
  send("pointerup", 20, 16);
  expect(moveSelection.mock.calls).toEqual([
    [0, 0, "preview"],
    [5, 3, "preview"],
    [5, 3, "commit"],
  ]);
  expect(select).not.toHaveBeenCalled();
  expect(movePixels).not.toHaveBeenCalled();
  send("pointerdown", 10, 10);
  send("pointercancel", 10, 10);
  expect(moveSelection).toHaveBeenLastCalledWith(0, 0, "cancel");
  const count = moveSelection.mock.calls.length;
  send("pointerdown", 10, 10, true);
  send("pointermove", 20, 16, true);
  send("pointerup", 20, 16, true);
  expect(moveSelection).toHaveBeenCalledTimes(count);
  expect(select).toHaveBeenCalledOnce();
  release();
});

it("moves a drawing marquee with Space without resizing it or panning the viewport", () => {
  const element = document.createElement("div"),
    preview = vi.fn(),
    select = vi.fn(),
    pan = vi.fn();
  element.setPointerCapture = vi.fn();
  element.hasPointerCapture = () => false;
  const release = bindKlecksPointerInput(element, {
    getViewport: () => ({ x: 0, y: 0, zoom: 2, pixelRatio: 1 }),
    getTool: () => "rectangle",
    setViewport: pan,
    select,
    previewSelection: preview,
    beginStroke: vi.fn(),
    moveStroke: vi.fn(),
    endStroke: vi.fn(),
    cancelStroke: vi.fn(),
    redraw: vi.fn(),
    onError: (error) => {
      throw error;
    },
  });
  const send = (type: string, x: number, y: number) => {
    const event = new MouseEvent(type, { clientX: x, clientY: y, button: 0 });
    Object.defineProperties(event, {
      pointerId: { value: 1 },
      pointerType: { value: "mouse" },
      pressure: { value: 1 },
    });
    element.dispatchEvent(event);
  };
  send("pointerdown", 10, 10);
  send("pointermove", 30, 20);
  element.dispatchEvent(new KeyboardEvent("keydown", { key: " ", code: "Space" }));
  send("pointermove", 40, 30);
  expect(preview.mock.calls.at(-1)?.[0]?.[0]?.[0]).toEqual([
    [10, 10],
    [20, 10],
    [20, 15],
    [10, 15],
    [10, 10],
  ]);
  element.dispatchEvent(new KeyboardEvent("keyup", { key: " ", code: "Space" }));
  send("pointermove", 50, 50);
  send("pointerup", 50, 50);
  expect(select.mock.calls[0]?.[0]?.[0]?.[0]).toEqual([
    [10, 10],
    [25, 10],
    [25, 25],
    [10, 25],
    [10, 10],
  ]);
  expect(pan).not.toHaveBeenCalled();
  release();
});

it("locks Shift-drag to the initial dominant document axis and releases it immediately", () => {
  const element = document.createElement("div"),
    moved = vi.fn();
  element.setPointerCapture = vi.fn();
  element.hasPointerCapture = () => false;
  const release = bindKlecksPointerInput(element, {
    getViewport: () => ({ x: 0, y: 0, zoom: 2, pixelRatio: 1 }),
    getTool: () => "brush",
    setViewport: vi.fn(),
    beginStroke: vi.fn(),
    moveStroke: moved,
    endStroke: vi.fn(),
    cancelStroke: vi.fn(),
    redraw: vi.fn(),
    onError: (error) => {
      throw error;
    },
  });
  const send = (type: string, x: number, y: number, shiftKey: boolean) => {
    const event = new MouseEvent(type, { clientX: x, clientY: y, shiftKey, button: 0 });
    Object.defineProperties(event, {
      pointerId: { value: 1 },
      pointerType: { value: "mouse" },
      pressure: { value: 1 },
    });
    element.dispatchEvent(event);
  };
  send("pointerdown", 10, 10, true);
  send("pointermove", 30, 14, true);
  send("pointermove", 32, 40, true);
  element.dispatchEvent(new KeyboardEvent("keyup", { key: "Shift", code: "ShiftLeft" }));
  send("pointermove", 32, 40, true);
  send("pointermove", 34, 42, false);
  send("pointermove", 36, 62, true);
  expect(moved.mock.calls.map((call) => call[0])).toEqual([
    [15, 5, 1],
    [16, 5, 1],
    [16, 20, 1],
    [17, 21, 1],
    [17, 31, 1],
  ]);
  send("pointerup", 36, 62, true);
  release();
});

it("forwards Shift at stroke start without turning the gesture into viewport movement", () => {
  const element = document.createElement("div"),
    beginStroke = vi.fn(),
    endStroke = vi.fn();
  element.setPointerCapture = vi.fn();
  element.hasPointerCapture = () => false;
  const setViewport = vi.fn();
  const release = bindKlecksPointerInput(element, {
    getViewport: () => ({ x: 0, y: 0, zoom: 1, pixelRatio: 1 }),
    getTool: () => "brush",
    setViewport,
    beginStroke,
    endStroke,
    moveStroke: vi.fn(),
    cancelStroke: vi.fn(),
    redraw: vi.fn(),
    onError: (error) => {
      throw error;
    },
  });
  const send = (type: string, shiftKey: boolean) => {
    const event = new MouseEvent(type, {
      clientX: 10,
      clientY: 5,
      shiftKey,
      button: 0,
      bubbles: true,
    });
    Object.defineProperties(event, {
      pointerId: { value: 1 },
      pointerType: { value: "mouse" },
      pressure: { value: 1 },
    });
    element.dispatchEvent(event);
  };
  send("pointerdown", false);
  send("pointerup", false);
  send("pointerdown", true);
  send("pointerup", true);
  expect(beginStroke.mock.calls).toEqual([
    [[10, 5, 1], false],
    [[10, 5, 1], true],
  ]);
  expect(endStroke).toHaveBeenCalledTimes(2);
  expect(setViewport).not.toHaveBeenCalled();
  release();
});

it("converts client coordinates into unrounded document pixels", () => {
  expect(
    pointerToDocument(
      { clientX: 115.5, clientY: 230.5 },
      { left: 100, top: 200 },
      { zoom: 2, pixelRatio: 2, x: 5, y: 10 },
    ),
  ).toEqual({ x: 10.5, y: 20.5 });
});
