import type { DesignEditorPreferences } from "../settings/design-editor-preferences.js";
import type { PatentApi } from "./contract.js";
import type { AppResult } from "./result.js";

export const RETOUCH_CHANNELS = {
  session: "retouch:session",
  closeRequested: "retouch:close-requested",
  closeDecision: "retouch:close-decision",
  readPreferences: "retouch:read-preferences",
  updatePreferences: "retouch:update-preferences",
} as const;

export type StandaloneRetouchApi = {
  assets: Pick<
    PatentApi["assets"],
    "acquireDesignEditorWorkspace" | "releaseDesignEditorWorkspace"
  >;
  clipboard: Pick<PatentApi["clipboard"], "readImage" | "writeImage">;
  imageEditor: NonNullable<PatentApi["imageEditor"]>;
  retouch: {
    session(): Promise<string>;
    onCloseRequested(listener: () => void): () => void;
    closeDecision(close: boolean): void;
    read(): Promise<AppResult<{ designEditorPreferences?: DesignEditorPreferences }>>;
    update(input: {
      designEditorPreferences?: DesignEditorPreferences | undefined;
    }): Promise<AppResult<void>>;
  };
};
