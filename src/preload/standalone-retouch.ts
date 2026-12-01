import { contextBridge, ipcRenderer } from "electron";
import { IPC_CHANNELS } from "../shared/ipc/contract.js";
import { RETOUCH_CHANNELS, type StandaloneRetouchApi } from "../shared/ipc/standalone-retouch.js";

const invoke = (channel: string, input?: unknown) => ipcRenderer.invoke(channel, input);

const api: StandaloneRetouchApi = {
  assets: {
    acquireDesignEditorWorkspace: (input) =>
      invoke(IPC_CHANNELS.assetsAcquireDesignEditorWorkspace, input),
    releaseDesignEditorWorkspace: (input) =>
      invoke(IPC_CHANNELS.assetsReleaseDesignEditorWorkspace, input),
  },
  clipboard: {
    readImage: () => invoke(IPC_CHANNELS.clipboardReadImage),
    writeImage: (input) => invoke(IPC_CHANNELS.clipboardWriteImage, input),
  },
  imageEditor: {
    beginBatch: (input) => invoke(IPC_CHANNELS.imageEditorBeginBatch, input),
    writeBatchRaster: (input) => invoke(IPC_CHANNELS.imageEditorWriteBatchRaster, input),
    writeBatchPsd: (input) => invoke(IPC_CHANNELS.imageEditorWriteBatchPsd, input),
    finishBatch: (input) => invoke(IPC_CHANNELS.imageEditorFinishBatch, input),
    decodePsd: (input) => invoke(IPC_CHANNELS.imageEditorDecodePsd, input),
    exportPsd: (input) => invoke(IPC_CHANNELS.imageEditorExportPsd, input),
    decodeRaster: (input) => invoke(IPC_CHANNELS.imageEditorDecodeRaster, input),
    exportRaster: (input) => invoke(IPC_CHANNELS.imageEditorExportRaster, input),
  },
  retouch: {
    session: () => invoke(RETOUCH_CHANNELS.session),
    onCloseRequested: (listener) => {
      const notify = () => listener();
      ipcRenderer.on(RETOUCH_CHANNELS.closeRequested, notify);
      return () => ipcRenderer.removeListener(RETOUCH_CHANNELS.closeRequested, notify);
    },
    closeDecision: (close) => ipcRenderer.send(RETOUCH_CHANNELS.closeDecision, close),
    read: () => invoke(RETOUCH_CHANNELS.readPreferences),
    update: (input) => invoke(RETOUCH_CHANNELS.updatePreferences, input),
  },
};

if (process.isMainFrame) {
  contextBridge.exposeInMainWorld("standaloneRetouch", api);
}
