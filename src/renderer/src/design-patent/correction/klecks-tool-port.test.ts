import { MessageChannel } from "node:worker_threads";
import { describe, expect, it, vi } from "vitest";
import { KlecksOperationRejected } from "./klecks-operation-error";
import {
  bindKlecksToolPort,
  createKlecksToolClient,
  handleKlecksToolRequest,
  isKlecksToolCommand,
} from "./klecks-tool-port";

describe("bounded editor tool controls", () => {
  it("validates exact bounded whitespace controls", () => {
    const options = {
      trim: true,
      pad: true,
      tolerance: 0,
      linked: true,
      top: 10,
      right: 10,
      bottom: 10,
      left: 10,
      color: "white",
    };
    for (const operation of ["apply", "cancel"])
      expect(isKlecksToolCommand({ action: "whitespace", operation })).toBe(true);
    expect(isKlecksToolCommand({ action: "whitespace", operation: "begin", mode: "trim" })).toBe(
      true,
    );
    expect(isKlecksToolCommand({ action: "whitespace", operation: "options", options })).toBe(true);
    for (const patch of [
      { top: 2001 },
      { left: 0.5 },
      { color: "red" },
      { trim: false, pad: false },
      { extra: true },
    ])
      expect(
        isKlecksToolCommand({
          action: "whitespace",
          operation: "options",
          options: { ...options, ...patch },
        }),
      ).toBe(false);
    expect(isKlecksToolCommand({ action: "whitespace", operation: "begin", mode: "unknown" })).toBe(
      false,
    );
    expect(isKlecksToolCommand({ action: "whitespace", operation: "cancel", extra: true })).toBe(
      false,
    );
  });
  it("validates exact fill commands and refuses extra or unbounded options", () => {
    const options = {
      source: "foreground",
      color: { r: 255, g: 255, b: 255 },
      opacity: 100,
      blend: "normal",
      preserveTransparency: false,
    };
    for (const operation of ["begin", "cancel"])
      expect(isKlecksToolCommand({ action: "fill", operation })).toBe(true);
    expect(isKlecksToolCommand({ action: "fill", operation: "apply", options })).toBe(true);
    for (const patch of [
      { opacity: 101 },
      { blend: "evil" },
      { color: { r: 0, g: 0, b: Infinity } },
      { extra: true },
    ])
      expect(
        isKlecksToolCommand({
          action: "fill",
          operation: "apply",
          options: { ...options, ...patch },
        }),
      ).toBe(false);
  });
  it("validates partial color range updates and numeric draft validity without widening the command boundary", () => {
    expect(
      isKlecksToolCommand({
        action: "colorRange",
        operation: "patch",
        change: { fuzziness: 55, invert: true },
      }),
    ).toBe(true);
    expect(
      isKlecksToolCommand({
        action: "colorRange",
        operation: "inputValidity",
        field: "range",
        valid: false,
      }),
    ).toBe(true);
    for (const change of [
      { fuzziness: 201 },
      { range: 0 },
      { preview: "unknown" },
      { extra: true },
    ])
      expect(isKlecksToolCommand({ action: "colorRange", operation: "patch", change })).toBe(false);
    expect(
      isKlecksToolCommand({
        action: "colorRange",
        operation: "inputValidity",
        field: "extra",
        valid: true,
      }),
    ).toBe(false);
    expect(
      isKlecksToolCommand({
        action: "colorRange",
        operation: "inputValidity",
        field: "fuzziness",
        valid: "yes",
      }),
    ).toBe(false);
  });
  it("validates all magic wand controls and rejects unbounded or extra input", () => {
    const options = {
      action: "wandOptions",
      tolerance: 32,
      contiguous: true,
      antiAlias: true,
      sampleSize: 1,
      sampleAllLayers: false,
    };
    expect(isKlecksToolCommand(options)).toBe(true);
    expect(isKlecksToolCommand({ action: "tool", tool: "magicWand" })).toBe(true);
    expect(isKlecksToolCommand({ action: "cancelWand" })).toBe(true);
    for (const value of [
      { ...options, tolerance: -1 },
      { ...options, tolerance: 1.5 },
      { ...options, sampleSize: 2 },
      { ...options, contiguous: "yes" },
      { ...options, extra: true },
    ])
      expect(isKlecksToolCommand(value)).toBe(false);
  });
  it("accepts only explicit mirror directions and scopes", () => {
    for (const axis of ["horizontal", "vertical"])
      for (const target of ["canvas", "pixels"])
        expect(isKlecksToolCommand({ action: "flip", axis, target })).toBe(true);
    for (const value of [
      { action: "flip", axis: "diagonal", target: "canvas" },
      { action: "flip", axis: "horizontal" },
      { action: "flip", axis: "horizontal", target: "allDocuments" },
      { action: "flip", axis: "vertical", target: "pixels", id: "other" },
    ])
      expect(isKlecksToolCommand(value)).toBe(false);
  });
  it("admits only bounded tool keys from the host chrome", () => {
    expect(isKlecksToolCommand({ action: "toolKey", key: "B", shiftKey: false })).toBe(true);
    expect(isKlecksToolCommand({ action: "toolKey", key: "m", shiftKey: true })).toBe(true);
    for (const key of ["Delete", "Enter", "Control+s", "secret text", ""]) {
      expect(isKlecksToolCommand({ action: "toolKey", key, shiftKey: false })).toBe(false);
    }
    expect(
      isKlecksToolCommand({ action: "toolKey", key: "b", shiftKey: false, text: "extra" }),
    ).toBe(false);
  });
  it("returns a bounded recoverable explanation for refused layer operations without exposing arbitrary exceptions", () => {
    const identity = { sessionId: "case", viewId: "front", generation: 1 },
      request = {
        type: "klecks:tools",
        version: 1,
        sequence: 1,
        identity,
        command: { action: "layer", operation: "delete", id: "locked" },
      };
    expect(
      handleKlecksToolRequest(request, identity, 0, () => {
        throw new KlecksOperationRejected("请先解锁图层。");
      }),
    ).toEqual({ sequence: 1, code: "COMMAND_FAILED", message: "请先解锁图层。" });
    expect(
      handleKlecksToolRequest(request, identity, 0, () => {
        throw Error("private exception");
      }),
    ).toEqual({ sequence: 1, code: "COMMAND_FAILED" });
  });
  it("bounds document dimensions and exposes a shared transform link preference", () => {
    expect(isKlecksToolCommand({ action: "transformLinked", enabled: false })).toBe(true);
    expect(
      isKlecksToolCommand({
        action: "resizeImage",
        width: 333,
        height: 250,
        interpolation: "smooth",
        allowDistortion: false,
      }),
    ).toBe(true);
    expect(
      isKlecksToolCommand({
        action: "resizeCanvas",
        width: 10000,
        height: 10000,
        anchor: { horizontal: "center", vertical: "center" },
      }),
    ).toBe(false);
    expect(isKlecksToolCommand({ action: "rotateCanvas", degrees: 90 })).toBe(true);
    expect(isKlecksToolCommand({ action: "rotateCanvas", degrees: 45 })).toBe(false);
  });
  it("validates navigation, selection and crop controls with bounded exact fields", () => {
    expect(
      isKlecksToolCommand({
        action: "navigation",
        mode: "scrubby",
        center: true,
        wheel: false,
        pixelGrid: true,
        selectionEdges: true,
      }),
    ).toBe(true);
    expect(
      isKlecksToolCommand({
        action: "selectionOptions",
        mode: "replace",
        style: "ratio",
        width: 4,
        height: 3,
        feather: 2,
        antiAlias: true,
      }),
    ).toBe(true);
    expect(
      isKlecksToolCommand({
        action: "crop",
        operation: "preview",
        rect: { left: 2, top: 3, width: 20, height: 16 },
        deletePixels: false,
      }),
    ).toBe(true);
    expect(isKlecksToolCommand({ action: "crop", operation: "apply" })).toBe(true);
    expect(
      isKlecksToolCommand({
        action: "crop",
        operation: "preview",
        rect: { left: 0, top: 0, width: 10000, height: 10000 },
        deletePixels: false,
      }),
    ).toBe(false);
    expect(
      isKlecksToolCommand({
        action: "selectionOptions",
        mode: "replace",
        style: "ratio",
        width: 0,
        height: 3,
        feather: 2,
        antiAlias: true,
      }),
    ).toBe(false);
  });
  it("validates transform lifecycle and finite invertible matrices", () => {
    for (const operation of ["begin", "apply", "cancel"])
      expect(isKlecksToolCommand({ action: "transform", operation })).toBe(true);
    const matrix = { a: 1, b: 0, c: 0, d: 1, e: -20, f: 10 };
    expect(isKlecksToolCommand({ action: "transform", operation: "preview", matrix })).toBe(true);
    for (const invalid of [
      { ...matrix, a: 0 },
      { ...matrix, e: Infinity },
      { ...matrix, e: 100001 },
      { ...matrix, script: "x" },
    ])
      expect(
        isKlecksToolCommand({ action: "transform", operation: "preview", matrix: invalid }),
      ).toBe(false);
    expect(isKlecksToolCommand({ action: "transform", operation: "apply", matrix })).toBe(false);
  });
  it("validates bounded layer commands", () => {
    expect(isKlecksToolCommand({ action: "layer", operation: "new", name: "修正" })).toBe(true);
    expect(
      isKlecksToolCommand({ action: "layer", operation: "opacity", id: "layer1", opacity: 0.5 }),
    ).toBe(true);
    expect(
      isKlecksToolCommand({ action: "layer", operation: "opacity", id: "layer1", opacity: 3 }),
    ).toBe(false);
    expect(isKlecksToolCommand({ action: "layer", operation: "new", name: " " })).toBe(false);
    expect(
      isKlecksToolCommand({ action: "layer", operation: "delete", id: "layer1", script: "x" }),
    ).toBe(false);
  });
  it("does not acknowledge a crop before its asynchronous result and reports rejections", async () => {
    const channel = new MessageChannel();
    const current = { sessionId: "case", viewId: "front", generation: 1 };
    let fail!: (reason: Error) => void;
    const pending = new Promise<void>((_, reject) => {
      fail = reject;
    });
    void pending.catch(() => {});
    const release = bindKlecksToolPort(
      channel.port1 as unknown as MessagePort,
      () => current,
      () => pending,
    );
    const client = createKlecksToolClient(channel.port2 as unknown as MessagePort, 1000);
    try {
      const reply = client.send(current, {
        action: "autoTrim",
        options: { mode: "transparent", tolerance: 0 },
      });
      const result = expect(reply).rejects.toThrow("未检测到透明边缘");
      fail(new KlecksOperationRejected("未检测到透明边缘"));
      await result;
    } finally {
      client.close();
      release();
      channel.port1.close();
      channel.port2.close();
    }
  });
  it("pairs real port responses and rejects commands after close", async () => {
    const channel = new MessageChannel();
    const current = { sessionId: "case", viewId: "front", generation: 1 };
    const execute = vi.fn();
    const release = bindKlecksToolPort(
      channel.port1 as unknown as MessagePort,
      () => current,
      execute,
    );
    const client = createKlecksToolClient(channel.port2 as unknown as MessagePort, 1000);
    try {
      await client.send(current, { action: "tool", tool: "ellipse" });
      expect(execute).toHaveBeenCalledWith({ action: "tool", tool: "ellipse" });
      await expect(client.send({ ...current, viewId: "old" }, { action: "fit" })).rejects.toThrow();
      expect(execute).toHaveBeenCalledOnce();
      client.close();
      await expect(client.send(current, { action: "fit" })).rejects.toThrow();
    } finally {
      client.close();
      release();
      channel.port1.close();
      channel.port2.close();
    }
  });
  it.each([
    { action: "tool", tool: "lasso" },
    { action: "tool", tool: "polygon" },
    {
      action: "brush",
      size: 12,
      opacity: 0.4,
      flow: 0.6,
      hardness: 0.8,
      color: { r: 0, g: 128, b: 255 },
    },
    { action: "fit" },
    { action: "zoom", zoom: 1 },
  ])("accepts supported controls %j", (command) => {
    expect(isKlecksToolCommand(command)).toBe(true);
  });
  it.each([
    { action: "tool", tool: "script" },
    { action: "fit", other: true },
    { action: "zoom", zoom: Number.NaN },
    { action: "zoom", zoom: 0 },
    { action: "brush", size: -1, opacity: 1, flow: 1, hardness: 1, color: { r: 0, g: 0, b: 0 } },
    { action: "brush", size: 10, opacity: 2, flow: 1, hardness: 1, color: { r: 0, g: 0, b: 0 } },
  ])("rejects malformed controls %j", (command) => {
    expect(isKlecksToolCommand(command)).toBe(false);
  });
  it("rejects stale targets and replays before executing", () => {
    const identity = { sessionId: "case", viewId: "front", generation: 2 };
    const execute = vi.fn();
    const request = {
      type: "klecks:tools",
      version: 1,
      sequence: 1,
      identity,
      command: { action: "fit" },
    };
    expect(handleKlecksToolRequest(request, identity, 0, execute).code).toBe("ACCEPTED");
    expect(execute).toHaveBeenCalledOnce();
    expect(handleKlecksToolRequest(request, identity, 1, execute).code).toBe("REPLAY");
    expect(
      handleKlecksToolRequest(
        { ...request, sequence: 2 },
        { ...identity, generation: 3 },
        1,
        execute,
      ).code,
    ).toBe("STALE_TARGET");
    expect(execute).toHaveBeenCalledOnce();
  });
});
