import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { app, BrowserWindow, clipboard, ipcMain, Menu, nativeImage } from "electron";
import writeFileAtomic from "write-file-atomic";
import { ClipboardImageSchema, IPC_CHANNELS } from "../shared/ipc/contract.js";
import { APP_ERROR_PRESENTATIONS, type AppResult } from "../shared/ipc/result.js";
import { RETOUCH_CHANNELS } from "../shared/ipc/standalone-retouch.js";
import { validateEditorBinaryHeader } from "../shared/patent/design-editor-binary.js";
import { DesignEditorPreferencesSchema } from "../shared/settings/design-editor-preferences.js";
import { installAppProtocol, registerAppProtocolScheme } from "./app-protocol.js";
import { registerEditorWorkspaceResources } from "./design-patent/editor-workspace-ipc.js";
import { EditorWorkspaceLeases } from "./design-patent/editor-workspace-leases.js";
import { createTemporaryImageDialogServices } from "./design-patent/temporary-image-dialog-services.js";
import { registerTemporaryImageIpc } from "./design-patent/temporary-image-ipc.js";
import { TemporaryImageJobs } from "./design-patent/temporary-image-jobs.js";
import { isAllowedRendererUrl } from "./security.js";

const developmentUrl = process.env.RETOUCH_DEV_RENDERER_URL;
const development =
  !app.isPackaged && developmentUrl && isAllowedRendererUrl(developmentUrl, false)
    ? developmentUrl
    : undefined;
const entryUrl = development ?? "patent-app://app/index.html";
const windowTitle = development ? "小栈修图 · 热更新" : "小栈修图";
const offscreenArg = process.argv.find((value) => value.startsWith("--offscreen-profile="));
const offscreenProfile = offscreenArg?.slice("--offscreen-profile=".length);
const offscreen = !!offscreenProfile && isAbsolute(offscreenProfile);
let mainWindow: BrowserWindow | null = null;
app.setName("小栈修图");
app.setAppUserModelId(
  development ? "cn.local.zhichanxiaozhan.retouch.dev" : "cn.local.zhichanxiaozhan.retouch",
);
app.setPath(
  "userData",
  offscreen
    ? offscreenProfile
    : development
      ? join(app.getAppPath(), "..", "user-data")
      : join(app.getPath("appData"), "zhichan-xiaozhan-retouch"),
);
registerAppProtocolScheme();

function failure(error: unknown): AppResult<never> {
  const message =
    error instanceof Error && error.name !== "ZodError" ? error.message.slice(0, 500) : "";
  return {
    ok: false,
    error: {
      code: "INVALID_INPUT",
      message: message || APP_ERROR_PRESENTATIONS.INVALID_INPUT.message,
    },
  };
}

async function openWorkspace() {
  const root = fileURLToPath(new URL(".", import.meta.url));
  installAppProtocol(join(root, "renderer"), undefined, {
    editorRoot: join(root, "design-editor"),
    developmentRendererUrl: development,
  });
  Menu.setApplicationMenu(null);
  const window = new BrowserWindow({
    title: windowTitle,
    icon: join(root, "retouch-icon.png"),
    width: 1360,
    height: 900,
    minWidth: 760,
    minHeight: 520,
    backgroundColor: "#eef2f6",
    show: false,
    webPreferences: {
      preload: join(root, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      devTools: offscreen,
      backgroundThrottling: !offscreen,
    },
  });
  mainWindow = window;
  if (!offscreen)
    window.once("ready-to-show", () => {
      window.show();
      window.focus();
    });
  const contents = window.webContents;
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-frame-navigate", (event) => {
    if (
      event.isMainFrame ? event.url !== entryUrl : !event.url.startsWith("patent-app://editor/")
    ) {
      event.preventDefault();
    }
  });
  contents.session.setPermissionRequestHandler((_sender, _permission, callback) => callback(false));
  contents.session.setPermissionCheckHandler(() => false);
  const authorized = (event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) =>
    event.sender === contents &&
    event.senderFrame === contents.mainFrame &&
    event.senderFrame?.url === entryUrl;
  const register = (channel: string, handler: (...args: unknown[]) => unknown) =>
    ipcMain.handle(channel, (event, input) =>
      authorized(event)
        ? handler(event, input)
        : {
            ok: false,
            error: {
              code: "NO_PERMISSION",
              message: APP_ERROR_PRESENTATIONS.NO_PERMISSION.message,
            },
          },
    );

  let pendingClose = false;
  let approvedClose = false;
  let readyToClose = false;
  window.on("close", (event) => {
    if (approvedClose || !readyToClose || contents.isCrashed()) return;
    event.preventDefault();
    if (pendingClose) return;
    pendingClose = true;
    contents.send(RETOUCH_CHANNELS.closeRequested);
  });
  ipcMain.on(RETOUCH_CHANNELS.closeDecision, (event, close: unknown) => {
    if (!authorized(event) || !pendingClose || typeof close !== "boolean") return;
    pendingClose = false;
    if (close) {
      approvedClose = true;
      window.close();
    }
  });

  const sessionId = randomUUID();
  const leases = new EditorWorkspaceLeases(undefined, {
    workspaceBytes: 2 * 1024 ** 3,
    headroomBytes: 768 * 1024 ** 2,
  });
  window.on("closed", () => {
    mainWindow = null;
    leases.dispose();
  });
  register(RETOUCH_CHANNELS.session, () => {
    if (development && !readyToClose) console.info(`小栈修图页面已连接 ${entryUrl}`);
    readyToClose = true;
    return sessionId;
  });
  registerEditorWorkspaceResources(register, {
    leases,
    requireActive: (id) => {
      if (id !== sessionId) throw new Error("图片编辑会话已失效。");
    },
    failure,
  });
  const jobs = new TemporaryImageJobs(
    (options) => new Worker(new URL("./image-worker.mjs", import.meta.url), options),
  );
  const { files, batch } = createTemporaryImageDialogServices(jobs, window);
  registerTemporaryImageIpc(register, jobs, files, failure, batch);

  const preferencesFile = join(app.getPath("userData"), "editor-preferences.json");
  register(RETOUCH_CHANNELS.readPreferences, async () => {
    try {
      const saved: unknown = JSON.parse(await readFile(preferencesFile, "utf8"));
      return {
        ok: true,
        value: { designEditorPreferences: DesignEditorPreferencesSchema.parse(saved) },
      };
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ENOENT"
        ? { ok: true, value: {} }
        : failure(error);
    }
  });
  register(RETOUCH_CHANNELS.updatePreferences, async (_event, input) => {
    try {
      const preferences = DesignEditorPreferencesSchema.parse(
        (input as { designEditorPreferences?: unknown } | null)?.designEditorPreferences,
      );
      await writeFileAtomic(preferencesFile, JSON.stringify(preferences));
      return { ok: true, value: undefined };
    } catch (error) {
      return failure(error);
    }
  });
  register(IPC_CHANNELS.clipboardReadImage, () => {
    try {
      const image = clipboard.readImage();
      if (image.isEmpty()) return { ok: true, value: null };
      const { width, height } = image.getSize(1);
      if (width > 10000 || height > 10000 || width * height > 40_000_000)
        throw new Error("剪贴板图片尺寸超过安全范围。");
      const bytes = new Uint8Array(image.toPNG({ scaleFactor: 1 }));
      return { ok: true, value: ClipboardImageSchema.parse({ bytes, width, height }) };
    } catch (error) {
      return failure(error);
    }
  });
  register(IPC_CHANNELS.clipboardWriteImage, (_event, input) => {
    try {
      const image = ClipboardImageSchema.parse(input);
      validateEditorBinaryHeader(image.bytes, "png", image);
      const decoded = nativeImage.createFromBuffer(Buffer.from(image.bytes));
      const size = decoded.getSize(1);
      if (size.width !== image.width || size.height !== image.height)
        throw new Error("剪贴板图片无法解码或尺寸不一致。");
      clipboard.writeImage(decoded);
      return { ok: true, value: undefined };
    } catch (error) {
      return failure(error);
    }
  });
  await window.loadURL(entryUrl);
}

if (app.requestSingleInstanceLock()) {
  app.on("second-instance", () => {
    if (!mainWindow || offscreen) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });
  app.on("window-all-closed", () => app.quit());
  void app
    .whenReady()
    .then(openWorkspace)
    .catch((error) => {
      console.error(error);
      app.exit(1);
    });
} else app.quit();
