import { join } from "node:path";
import { app, BrowserWindow, type Rectangle, screen } from "electron";
import { usesInstalledResources } from "./platform/resource-layout.js";

export const STARTUP_SPLASH_STATUSES = [
  "正在准备工作台",
  "正在打开本地专利库",
  "正在检查数据安全状态",
  "正在加载编辑器",
  "启动仍在继续，请稍候",
] as const;

export type StartupSplashStatus = (typeof STARTUP_SPLASH_STATUSES)[number];

type SplashWindow = Pick<
  BrowserWindow,
  "destroy" | "isDestroyed" | "loadFile" | "showInactive" | "webContents"
>;

export type StartupSplash = Readonly<{
  show(): Promise<void>;
  setStatus(status: StartupSplashStatus): void;
  close(): void;
}>;

type StartupSplashOptions = Readonly<{
  createWindow?: () => SplashWindow;
  splashHtmlPath?: () => string;
}>;

const LONG_STARTUP_MS = 12_000;
// The 517 x 308 DIP artwork sits inside a transparent shadow gutter.
const CARD_WIDTH = 517;
const CARD_HEIGHT = 308;
const SHADOW_SIDE = 28;
const SHADOW_TOP = 14;
const SHADOW_BOTTOM = 48;

export function resolveStartupSplashBounds(workArea: Rectangle): Rectangle {
  const frameWidth = CARD_WIDTH + SHADOW_SIDE * 2;
  const frameHeight = CARD_HEIGHT + SHADOW_TOP + SHADOW_BOTTOM;
  const scale = Math.min(1, workArea.width / frameWidth, workArea.height / frameHeight);
  const width = Math.max(1, Math.round(frameWidth * scale));
  const height = Math.max(1, Math.round(frameHeight * scale));
  const artCenter = height * ((SHADOW_TOP + CARD_HEIGHT / 2) / frameHeight);
  return {
    x: workArea.x + Math.floor((workArea.width - width) / 2),
    y:
      workArea.y +
      Math.round(Math.min(workArea.height - height, Math.max(0, workArea.height / 2 - artCenter))),
    width,
    height,
  };
}

export function createStartupSplash(options: StartupSplashOptions = {}): StartupSplash {
  const createWindow = options.createWindow ?? createBrowserWindow;
  const splashHtmlPath = options.splashHtmlPath ?? resolveSplashHtmlPath;
  let window: SplashWindow | undefined;
  let closed = false;
  let longStartupTimer: ReturnType<typeof setTimeout> | undefined;

  const close = () => {
    if (closed) return;
    closed = true;
    if (longStartupTimer !== undefined) clearTimeout(longStartupTimer);
    if (window && !window.isDestroyed()) window.destroy();
  };

  const setStatus = (status: StartupSplashStatus) => {
    if (closed || !window || window.isDestroyed()) return;
    void window.webContents
      .executeJavaScript(`window.setStartupStatus(${JSON.stringify(status)});`)
      .catch(() => undefined);
  };

  return {
    async show() {
      if (closed || window) return;
      try {
        window = createWindow();
        await window.loadFile(splashHtmlPath());
        if (closed || window.isDestroyed()) return;
        window.showInactive();
        longStartupTimer = setTimeout(() => setStatus("启动仍在继续，请稍候"), LONG_STARTUP_MS);
      } catch {
        // This optional window must never prevent the main window from opening.
        close();
      }
    },
    setStatus,
    close,
  };
}

function createBrowserWindow(): SplashWindow {
  return new BrowserWindow({
    ...resolveStartupSplashBounds(screen.getPrimaryDisplay().workArea),
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    frame: false,
    show: false,
    alwaysOnTop: true,
    focusable: false,
    skipTaskbar: true,
    backgroundColor: "#00000000",
    transparent: true,
    hasShadow: false,
    roundedCorners: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
}

export function resolveStartupSplashPath(
  isPackaged: boolean,
  platform: string,
  resourcesPath: string,
  moduleDirectory: string,
): string {
  return usesInstalledResources(isPackaged, platform)
    ? join(resourcesPath, "resources", "startup-splash.html")
    : join(moduleDirectory, "../../resources/startup-splash.html");
}
function resolveSplashHtmlPath(): string {
  return resolveStartupSplashPath(
    app.isPackaged,
    process.platform,
    process.resourcesPath,
    __dirname,
  );
}
