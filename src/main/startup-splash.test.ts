import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import {
  createStartupSplash,
  resolveStartupSplashBounds,
  resolveStartupSplashPath,
} from "./startup-splash.js";

function createWindow() {
  return {
    destroy: vi.fn(),
    isDestroyed: vi.fn(() => false),
    loadFile: vi.fn<(path: string) => Promise<void>>(async () => undefined),
    loadURL: vi.fn<(url: string) => Promise<void>>(async () => undefined),
    showInactive: vi.fn(),
    webContents: { executeJavaScript: vi.fn(async () => undefined) },
  };
}

describe("startup splash", () => {
  test("shows a local branded window and updates its visible status", async () => {
    const window = createWindow();
    const splash = createStartupSplash({
      createWindow: () => window as never,
      splashHtmlPath: () => "C:/app/resources/startup-splash.html",
    });

    await splash.show();
    splash.setStatus("正在打开本地专利库");

    expect(window.loadFile).toHaveBeenCalledWith("C:/app/resources/startup-splash.html");
    expect(window.loadURL).not.toHaveBeenCalled();
    expect(window.showInactive).toHaveBeenCalledOnce();
    expect(window.webContents.executeJavaScript).toHaveBeenCalledWith(
      expect.stringContaining("正在打开本地专利库"),
    );
  });

  test("closing while the local page is loading prevents a late flash", async () => {
    const window = createWindow();
    let finishLoading = () => {};
    window.loadFile.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finishLoading = resolve;
      }),
    );
    const splash = createStartupSplash({
      createWindow: () => window as never,
      splashHtmlPath: () => "C:/app/resources/startup-splash.html",
    });

    const showing = splash.show();
    splash.close();
    splash.close();
    finishLoading();
    await showing;

    expect(window.showInactive).not.toHaveBeenCalled();
    expect(window.destroy).toHaveBeenCalledOnce();
  });

  test("a failed splash resource never interrupts app startup", async () => {
    const window = createWindow();
    window.loadFile.mockRejectedValueOnce(new Error("missing local page"));
    const splash = createStartupSplash({ createWindow: () => window as never });

    await expect(splash.show()).resolves.toBeUndefined();
    expect(window.showInactive).not.toHaveBeenCalled();
    expect(window.destroy).toHaveBeenCalledOnce();
  });
});

test.each([
  [1280, 680],
  [3840, 2080],
])("uses the same frame at %i × %i and centers the artwork", (width, height) => {
  expect(resolveStartupSplashBounds({ x: -width, y: 40, width, height })).toEqual({
    x: -width + Math.floor((width - 573) / 2),
    y: 40 + height / 2 - 168,
    width: 573,
    height: 370,
  });
});

test("fits even if the work area cannot fit the normal card", () => {
  const area = { x: 61, y: 23, width: 380, height: 220 };
  const bounds = resolveStartupSplashBounds(area);
  expect(bounds.x).toBeGreaterThanOrEqual(area.x);
  expect(bounds.y).toBeGreaterThanOrEqual(area.y);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(area.x + area.width);
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(area.y + area.height);
});

test.each(["openharmony", "ohos"])(
  "uses installed splash resources on %s even when isPackaged is false",
  (platform) => {
    expect(resolveStartupSplashPath(false, platform, "/installed", "/app/workbench/main")).toBe(
      join("/installed", "resources", "startup-splash.html"),
    );
  },
);
