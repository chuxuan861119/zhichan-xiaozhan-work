import { describe, expect, it, vi } from "vitest";
import { bindKlecksKeyboard, resolveKlecksShortcut } from "./klecks-keyboard";

const key = (value: string, extra = {}) => ({
  key: value,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  isComposing: false,
  keyCode: 0,
  defaultPrevented: false,
  ...extra,
});
const context = { platform: "windows" as const, editingText: false, enabled: true, pending: false };

describe("editor keyboard routing", () => {
  it("uses G for the unified bucket on all supported keyboard mappings", () => {
    for (const platform of ["windows", "mac", "harmony"] as const) {
      expect(resolveKlecksShortcut(key("g"), { ...context, platform })).toEqual({
        action: "tool",
        group: "bucket",
        cycle: false,
      });
      expect(
        resolveKlecksShortcut(key("g"), { ...context, platform, editingText: true }),
      ).toBeNull();
    }
  });
  it("consumes repeated fill shortcuts during a pending operation but keeps text editing untouched", () => {
    const scope = document.createElement("div"),
      input = document.createElement("input");
    scope.append(input);
    document.body.append(scope);
    const dispatch = vi.fn(() => true),
      release = bindKlecksKeyboard(scope, () => ({ ...context, pending: true }), dispatch);
    try {
      const event = new KeyboardEvent("keydown", {
        key: "F5",
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      });
      scope.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
      expect(dispatch).not.toHaveBeenCalled();
      const editing = new KeyboardEvent("keydown", {
        key: "Backspace",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      });
      input.dispatchEvent(editing);
      expect(editing.defaultPrevented).toBe(false);
    } finally {
      release();
      scope.remove();
    }
  });
  it("matches Photoshop fill shortcuts without stealing text input or unfinished gestures", () => {
    for (const platform of ["windows", "mac", "harmony"] as const) {
      const primary = platform === "mac" ? { metaKey: true } : { ctrlKey: true };
      for (const [event, want] of [
        [key("F5", { shiftKey: true }), { action: "fillDialog" }],
        [key("Backspace", { shiftKey: true }), { action: "fillDialog" }],
        [key("Backspace", { altKey: true }), { action: "fillForeground" }],
        [key("Backspace", primary), { action: "fillBackground" }],
        [key("Backspace", { altKey: true, shiftKey: true }), { action: "fillForegroundPreserve" }],
        [key("Backspace", { ...primary, shiftKey: true }), { action: "fillBackgroundPreserve" }],
      ] as const) {
        expect(resolveKlecksShortcut(event, { ...context, platform })).toEqual(want);
        expect(
          resolveKlecksShortcut(event, { ...context, platform, editingText: true }),
        ).toBeNull();
        expect(resolveKlecksShortcut(event, { ...context, platform, pending: true })).toBeNull();
      }
    }
  });
  it.each(["windows", "mac", "harmony"] as const)(
    "supports W and selection nudging without stealing text input on %s",
    (platform) => {
      expect(resolveKlecksShortcut(key("w"), { ...context, platform })).toEqual({
        action: "tool",
        group: "magicWand",
        cycle: false,
      });
      expect(
        resolveKlecksShortcut(key("w"), { ...context, platform, editingText: true }),
      ).toBeNull();
      expect(
        resolveKlecksShortcut(key("ArrowRight"), { ...context, platform, activeTool: "magicWand" }),
      ).toEqual({ action: "nudge", target: "selection", dx: 1, dy: 0 });
    },
  );
  it("selects adjacent layers and extends selection with Alt/Option brackets without touching text", () => {
    for (const platform of ["windows", "mac", "harmony"] as const) {
      for (const [value, shiftKey, action] of [
        ["[", false, "selectLayerBelow"],
        ["]", false, "selectLayerAbove"],
        ["[", true, "extendLayerBelow"],
        ["]", true, "extendLayerAbove"],
      ] as const) {
        const event = key(value, { altKey: true, shiftKey });
        expect(resolveKlecksShortcut(event, { ...context, platform })).toEqual({ action });
        expect(
          resolveKlecksShortcut(event, { ...context, platform, editingText: true }),
        ).toBeNull();
        expect(resolveKlecksShortcut(event, { ...context, platform, pending: true })).toBeNull();
      }
    }
  });
  it("allows only transform undo/redo while the preview is pending and preserves text editing", () => {
    const draft = { ...context, pending: true, transformHistoryWhilePending: true };
    for (const [value, extra, action] of [
      ["z", {}, "undo"],
      ["y", {}, "redo"],
      ["z", { shiftKey: true }, "redo"],
    ] as const) {
      expect(resolveKlecksShortcut(key(value, { ctrlKey: true, ...extra }), draft)).toEqual({
        action,
      });
      expect(
        resolveKlecksShortcut(key(value, { ctrlKey: true, ...extra }), {
          ...draft,
          editingText: true,
        }),
      ).toBeNull();
    }
    for (const k of ["c", "s", "v", "t"])
      expect(resolveKlecksShortcut(key(k, { ctrlKey: true }), draft)).toBeNull();
    const scope = document.createElement("div"),
      dispatch = vi.fn(() => true);
    const release = bindKlecksKeyboard(scope, () => draft, dispatch);
    scope.dispatchEvent(
      new KeyboardEvent("keydown", { key: "y", ctrlKey: true, bubbles: true, cancelable: true }),
    );
    expect(dispatch).toHaveBeenCalledWith({ action: "redo" });
    release();
  });
  it("permits only canvas navigation while a polygon is pending, keeping document commands blocked", () => {
    const draft = { ...context, pending: true, navigationWhilePending: true };
    expect(resolveKlecksShortcut(key("+", { ctrlKey: true }), draft)).toEqual({ action: "zoomIn" });
    expect(resolveKlecksShortcut(key("0", { ctrlKey: true }), draft)).toEqual({
      action: "fitCanvas",
    });
    for (const k of ["s", "z", "j", "c", "e"])
      expect(resolveKlecksShortcut(key(k, { ctrlKey: true }), draft)).toBeNull();
    const scope = document.createElement("div"),
      dispatch = vi.fn(() => true);
    const release = bindKlecksKeyboard(scope, () => draft, dispatch);
    scope.dispatchEvent(
      new KeyboardEvent("keydown", { key: "+", ctrlKey: true, bubbles: true, cancelable: true }),
    );
    expect(dispatch).toHaveBeenCalledWith({ action: "zoomIn" });
    release();
  });
  it("maps layer merge, stamp, order and delete without stealing text input", () => {
    for (const platform of ["windows", "mac"] as const) {
      const primary = platform === "mac" ? { metaKey: true } : { ctrlKey: true };
      for (const [value, modifiers, action] of [
        ["e", {}, "mergeLayers"],
        ["e", { shiftKey: true }, "mergeVisible"],
        ["e", { altKey: true }, "stampLayers"],
        ["e", { altKey: true, shiftKey: true }, "stampVisible"],
        ["]", {}, "layerForward"],
        ["[", { shiftKey: true }, "layerToBack"],
        ["a", { altKey: true }, "selectAllLayers"],
      ] as const) {
        expect(
          resolveKlecksShortcut(key(value, { ...primary, ...modifiers }), { ...context, platform }),
        ).toEqual({ action });
      }
    }
    expect(resolveKlecksShortcut(key("Delete"), { ...context, activeTool: "move" })).toEqual({
      action: "deleteLayers",
    });
    for (const keyName of ["Delete", "Backspace"]) {
      expect(
        resolveKlecksShortcut(key(keyName), {
          ...context,
          activeTool: "move",
          hasPixelSelection: true,
        }),
      ).toEqual({ action: "clear" });
    }
    expect(resolveKlecksShortcut(key("Delete"), { ...context, activeTool: "rectangle" })).toEqual({
      action: "clear",
    });
    expect(
      resolveKlecksShortcut(key("e", { ctrlKey: true }), { ...context, editingText: true }),
    ).toBeNull();
  });
  it("restores a held spring-loaded tool after release but retains a short tool tap", () => {
    const scope = document.createElement("div");
    let tool: "brush" | "hand" = "brush",
      time = 0;
    const release = bindKlecksKeyboard(
      scope,
      () => ({ ...context, activeTool: tool }),
      (command) => {
        if (command.action === "tool") tool = command.group as typeof tool;
        return true;
      },
      () => time,
    );
    const send = (type: string) =>
      scope.dispatchEvent(new KeyboardEvent(type, { key: "h", bubbles: true, cancelable: true }));
    send("keydown");
    expect(tool).toBe("hand");
    time = 300;
    send("keyup");
    expect(tool).toBe("brush");
    send("keydown");
    time = 350;
    send("keyup");
    expect(tool).toBe("hand");
    release();
  });
  it("routes document zoom shortcuts separately from brush numeric opacity", () => {
    for (const [keyValue, action] of [
      ["+", "zoomIn"],
      ["=", "zoomIn"],
      ["-", "zoomOut"],
      ["0", "fitCanvas"],
      ["1", "actualPixels"],
    ])
      expect(resolveKlecksShortcut(key(keyValue!, { ctrlKey: true }), context)).toEqual({ action });
    expect(
      resolveKlecksShortcut(key("0", { ctrlKey: true }), { ...context, editingText: true }),
    ).toBeNull();
  });
  it("uses Ctrl/Cmd J for layer via copy and leaves text inputs alone", () => {
    expect(resolveKlecksShortcut(key("j", { ctrlKey: true }), context)).toEqual({
      action: "layerViaCopy",
    });
    expect(
      resolveKlecksShortcut(key("j", { metaKey: true }), { ...context, platform: "mac" }),
    ).toEqual({ action: "layerViaCopy" });
    expect(
      resolveKlecksShortcut(key("j", { ctrlKey: true }), { ...context, editingText: true }),
    ).toBeNull();
  });
  it("blocks browser save/paste fallthrough during an unfinished canvas gesture but not text input", () => {
    const scope = document.createElement("div"),
      input = document.createElement("input");
    scope.append(input);
    const release = bindKlecksKeyboard(
      scope,
      () => ({ ...context, pending: true }),
      () => false,
    );
    const save = new KeyboardEvent("keydown", {
      key: "s",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    scope.dispatchEvent(save);
    expect(save.defaultPrevented).toBe(true);
    const text = new KeyboardEvent("keydown", {
      key: "v",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    input.dispatchEvent(text);
    expect(text.defaultPrevented).toBe(false);
    release();
  });
  it("routes brush diameter and hardness only for painting tools", () => {
    for (const paintingTool of ["brush", "eraser"] as const) {
      const settings = { ...context, paintingTool };
      expect(resolveKlecksShortcut(key("["), settings)).toEqual({ action: "smallerBrush" });
      expect(resolveKlecksShortcut(key("]"), settings)).toEqual({ action: "largerBrush" });
      expect(resolveKlecksShortcut(key("{", { shiftKey: true }), settings)).toEqual({
        action: "softerBrush",
      });
      expect(resolveKlecksShortcut(key("}", { shiftKey: true }), settings)).toEqual({
        action: "harderBrush",
      });
      expect(resolveKlecksShortcut(key("[", { shiftKey: true }), settings)).toEqual({
        action: "softerBrush",
      });
      expect(resolveKlecksShortcut(key("["), { ...settings, editingText: true })).toBeNull();
    }
    expect(resolveKlecksShortcut(key("["), context)).toBeNull();
  });
  it("restores the previous selection with the primary Shift-D shortcut", () => {
    expect(resolveKlecksShortcut(key("D", { ctrlKey: true, shiftKey: true }), context)).toEqual({
      action: "reselect",
    });
    expect(
      resolveKlecksShortcut(key("D", { metaKey: true, shiftKey: true }), {
        ...context,
        platform: "mac",
      }),
    ).toEqual({ action: "reselect" });
    expect(
      resolveKlecksShortcut(key("D", { ctrlKey: true, shiftKey: true }), {
        ...context,
        editingText: true,
      }),
    ).toBeNull();
  });
  it("nudges selection boundaries or pixels by document pixels only in applicable tools", () => {
    for (const platform of ["windows", "mac", "harmony"] as const) {
      for (const activeTool of ["rectangle", "ellipse", "lasso", "polygon", "move"] as const) {
        const settings = { ...context, platform, activeTool };
        const target = activeTool === "move" ? "pixels" : "selection";
        expect(resolveKlecksShortcut(key("ArrowRight"), settings)).toEqual({
          action: "nudge",
          target,
          dx: 1,
          dy: 0,
        });
        expect(resolveKlecksShortcut(key("ArrowUp", { shiftKey: true }), settings)).toEqual({
          action: "nudge",
          target,
          dx: 0,
          dy: -10,
        });
        expect(
          resolveKlecksShortcut(key("ArrowRight"), { ...settings, editingText: true }),
        ).toBeNull();
        expect(resolveKlecksShortcut(key("ArrowRight"), { ...settings, pending: true })).toBeNull();
      }
    }
    expect(
      resolveKlecksShortcut(key("ArrowRight"), { ...context, activeTool: "brush" }),
    ).toBeNull();
  });
  it("sets brush opacity and Shift-number flow with bounded two-digit entry", () => {
    const scope = document.createElement("div"),
      input = document.createElement("input");
    scope.append(input);
    let now = 0,
      strokeScope = "a:brush";
    const commands: unknown[] = [];
    const release = bindKlecksKeyboard(
      scope,
      () => ({ ...context, paintingTool: "brush", strokeScope }),
      (command) => {
        commands.push(command);
        return true;
      },
      () => now,
    );
    const send = (key: string, extra: KeyboardEventInit = {}, target = scope) => {
      const event = new KeyboardEvent("keydown", {
        key,
        bubbles: true,
        cancelable: true,
        ...extra,
      });
      target.dispatchEvent(event);
      now += 50;
      return event.defaultPrevented;
    };
    expect(send("5")).toBe(true);
    send("4");
    now += 600;
    send("0");
    send("3");
    send("!", { code: "Digit1", shiftKey: true });
    send("%", { code: "Digit5", shiftKey: true });
    strokeScope = "b:brush";
    send("2");
    expect(send("9", {}, input)).toBe(false);
    send("4");
    scope.dispatchEvent(new Event("blur"));
    send("3");
    expect(send("7", { isComposing: true })).toBe(false);
    expect(commands).toEqual([
      { action: "strokeValue", field: "opacity", value: 0.5 },
      { action: "strokeValue", field: "opacity", value: 0.54 },
      { action: "strokeValue", field: "opacity", value: 1 },
      { action: "strokeValue", field: "opacity", value: 0.03 },
      { action: "strokeValue", field: "flow", value: 0.1 },
      { action: "strokeValue", field: "flow", value: 0.15 },
      { action: "strokeValue", field: "opacity", value: 0.2 },
      { action: "strokeValue", field: "opacity", value: 0.4 },
      { action: "strokeValue", field: "opacity", value: 0.3 },
    ]);
    release();
    expect(send("5")).toBe(false);
  });
  it("maps color keys consistently while leaving text and IME input untouched", () => {
    for (const platform of ["windows", "mac", "harmony"] as const) {
      for (const [letter, action] of [
        ["d", "defaultColors"],
        ["x", "swapColors"],
      ] as const) {
        expect(resolveKlecksShortcut(key(letter), { ...context, platform })).toEqual({ action });
        expect(
          resolveKlecksShortcut(key(letter), { ...context, platform, editingText: true }),
        ).toBeNull();
        expect(
          resolveKlecksShortcut(key(letter, { isComposing: true }), { ...context, platform }),
        ).toBeNull();
      }
    }
  });
  it("consumes only handled editor events and releases its listener", () => {
    const scope = document.createElement("div");
    const input = document.createElement("input");
    scope.append(input);
    const received: string[] = [];
    const release = bindKlecksKeyboard(
      scope,
      () => context,
      (command) => {
        received.push(command.action);
        return command.action !== "transform";
      },
    );
    const send = (target: HTMLElement, letter: string) => {
      const event = new KeyboardEvent("keydown", {
        key: letter,
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      });
      target.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(send(input, "s")).toBe(false);
    expect(send(scope, "s")).toBe(true);
    expect(send(scope, "t")).toBe(false);
    release();
    expect(send(scope, "s")).toBe(false);
    expect(received).toEqual(["saveProject", "transform"]);
  });
  it("maps current Photoshop history, clipboard and explicit project save", () => {
    expect(resolveKlecksShortcut(key("z", { ctrlKey: true }), context)).toEqual({ action: "undo" });
    expect(resolveKlecksShortcut(key("Z", { ctrlKey: true, shiftKey: true }), context)).toEqual({
      action: "redo",
    });
    expect(resolveKlecksShortcut(key("C", { ctrlKey: true, shiftKey: true }), context)).toEqual({
      action: "copyMerged",
    });
    expect(resolveKlecksShortcut(key("V", { ctrlKey: true, shiftKey: true }), context)).toEqual({
      action: "pasteInPlace",
    });
    expect(resolveKlecksShortcut(key("s", { ctrlKey: true }), context)).toEqual({
      action: "saveProject",
    });
  });
  it("uses Command on Mac without treating Control as Command", () => {
    const mac = { ...context, platform: "mac" as const };
    expect(resolveKlecksShortcut(key("c", { metaKey: true }), mac)).toEqual({ action: "copy" });
    expect(resolveKlecksShortcut(key("c", { ctrlKey: true }), mac)).toBeNull();
  });
  it("never steals text input, composition, AltGr or consumed events", () => {
    expect(
      resolveKlecksShortcut(key("a", { ctrlKey: true }), { ...context, editingText: true }),
    ).toBeNull();
    for (const extra of [
      { isComposing: true },
      { keyCode: 229 },
      { defaultPrevented: true },
      { ctrlKey: true, altKey: true },
    ]) {
      expect(resolveKlecksShortcut(key("b", extra), context)).toBeNull();
    }
    expect(resolveKlecksShortcut(key("b"), { ...context, enabled: false })).toBeNull();
  });
  it("keeps tool group cycling explicit and leaves space to pointer navigation", () => {
    expect(resolveKlecksShortcut(key("L", { shiftKey: true }), context)).toEqual({
      action: "tool",
      group: "lasso",
      cycle: true,
    });
    expect(resolveKlecksShortcut(key("b"), context)).toEqual({
      action: "tool",
      group: "brush",
      cycle: false,
    });
    expect(resolveKlecksShortcut(key(" "), context)).toBeNull();
  });
  it("does not perform pixel commands in an unfinished gesture", () => {
    const pending = { ...context, pending: true };
    expect(resolveKlecksShortcut(key("v", { ctrlKey: true }), pending)).toBeNull();
    expect(resolveKlecksShortcut(key("Delete"), pending)).toBeNull();
    expect(resolveKlecksShortcut(key("Enter"), pending)).toBeNull();
    expect(resolveKlecksShortcut(key("Escape"), pending)).toBeNull();
  });
});
