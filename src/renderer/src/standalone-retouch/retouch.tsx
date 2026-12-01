import { useEffect, useRef, useState } from "react";
import type { StandaloneRetouchApi } from "../../../shared/ipc/standalone-retouch";
import { activateKlecksView } from "../design-patent/correction/klecks-activate-view";
import { KlecksCaseDocuments } from "../design-patent/correction/klecks-case-documents";
import { KlecksEditorPanels } from "../design-patent/correction/klecks-editor-panels";
import type { KlecksFrameClient } from "../design-patent/correction/klecks-frame-client";
import { KlecksNativeClipboard } from "../design-patent/correction/klecks-native-clipboard";
import { createOwnedKlecksFrame } from "../design-patent/correction/klecks-owned-frame";
import { bindKlecksPreferences } from "../design-patent/correction/klecks-preferences-binding";
import type { KlecksEditorState } from "../design-patent/correction/klecks-state-port";
import { useKlecksTemporaryImages } from "../design-patent/correction/use-klecks-temporary-images";
import "./retouch.css";

declare global {
  interface Window {
    standaloneRetouch: StandaloneRetouchApi;
  }
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : "图片操作未完成，请重试。";
}

export function Retouch() {
  const api = window.standaloneRetouch;
  const canvas = useRef<HTMLDivElement>(null);
  const [started, setStarted] = useState(false);
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [preferenceError, setPreferenceError] = useState<string | null>(null);
  const [session, setSession] = useState<string | null>(null);
  const [frame, setFrame] = useState<KlecksFrameClient | null>(null);
  const [state, setState] = useState<KlecksEditorState | null>(null);
  const [controller, setController] = useState<KlecksCaseDocuments | null>(null);
  const [, changed] = useState(0);
  const temporary = useKlecksTemporaryImages(
    controller,
    frame,
    () => setStarted(true),
    api.imageEditor,
  );
  const close = useRef(temporary.closeAll);
  close.current = frame ? temporary.closeAll : async () => true;

  useEffect(() => {
    const unsubscribe = api.retouch.onCloseRequested(() => {
      void close.current().then(api.retouch.closeDecision, () => api.retouch.closeDecision(false));
    });
    void api.retouch.session().then(setSession, (failure) => setError(errorMessage(failure)));
    return unsubscribe;
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: The retry button starts a new isolated canvas after a startup failure.
  useEffect(() => {
    if (!started || !session || !canvas.current) return;
    let live = true;
    setError(null);
    const owner = createOwnedKlecksFrame({
      container: canvas.current,
      sessionId: session,
      platform: "windows",
      api: api.assets,
      connected: (client) => {
        const documents = new KlecksCaseDocuments(session, {
          documents: client.documents,
          changed: () => changed((count) => count + 1),
        });
        const stopState = client.state.subscribe(setState);
        const stopSaving = client.onSaveRequested?.((identity) => {
          void documents
            .saveTemporary(identity)
            .catch((failure) => setError(errorMessage(failure)));
        });
        const clipboard = new KlecksNativeClipboard(client, api.clipboard, setError);
        const stopClipboard = client.onClipboardRequested?.(session, (action, identity) => {
          if (documents.isCurrent(identity))
            void clipboard.execute(action).catch((failure) => setError(errorMessage(failure)));
        });
        const stopPreferences = bindKlecksPreferences(client, api.retouch, {
          ready: () => {},
          error: setPreferenceError,
        });
        setFrame(client);
        setController(documents);
        return () => {
          stopState();
          stopSaving?.();
          stopClipboard?.();
          stopPreferences();
          clipboard.dispose();
          documents.dispose();
        };
      },
    });
    void owner.ready.catch((failure) => {
      if (live) setError(errorMessage(failure));
    });
    return () => {
      live = false;
      void owner.dispose().catch(console.error);
    };
  }, [api, started, session, retry]);

  const snapshot = controller?.snapshot();
  const documents = (controller?.temporaryDocuments() ?? []).map((item) => ({
    ...item,
    label: item.name,
    temporary: true,
    dirty: temporary.dirty(item.viewId),
  }));
  const activeId = state?.activeId;
  const save = async () => {
    if (activeId) await temporary.exportOne(activeId);
  };

  return (
    <main className="standalone-retouch">
      {temporary.dialogs}
      {error ? (
        <div className="retouch-banner" role="alert">
          {error}
          {started && !frame && session ? (
            <button type="button" onClick={() => setRetry((count) => count + 1)}>
              重试加载
            </button>
          ) : null}
        </div>
      ) : null}
      {preferenceError ? (
        <div className="retouch-banner" role="status">
          {preferenceError}
        </div>
      ) : null}
      <KlecksEditorPanels
        standalone
        frame={frame}
        state={state}
        documents={documents}
        canvas={<div ref={canvas} className="retouch-canvas" />}
        onActivate={(id) => {
          if (!controller) return;
          setError(null);
          void activateKlecksView(controller, frame, id, () => true).catch((failure) =>
            setError(errorMessage(failure)),
          );
        }}
        onAddImages={temporary.chooseImport}
        onSave={save}
        onFocusCanvas={() => {
          const identity = frame?.state.snapshot()?.identity;
          if (identity) void frame?.tools.send(identity, { action: "focus" }).catch(() => {});
        }}
        loadingId={snapshot?.loadingId ?? (started && !frame && !error ? "starting" : null)}
        loadError={
          snapshot?.syncError ??
          (snapshot?.requestedId ? (snapshot.errors[snapshot.requestedId] ?? null) : null)
        }
        temporaryFiles={{
          busy: temporary.busy,
          active: !!activeId,
          import: temporary.chooseImport,
          drop: temporary.dropFiles,
          export: () => void save(),
          exportAll: () => void temporary.exportAll(),
          close: (id) => void temporary.closeOne(id),
        }}
        notice={
          temporary.busy || temporary.message ? (
            <div className="klecks-temporary-message">
              <span role="status" title={temporary.message ?? undefined}>
                {temporary.batchActive
                  ? temporary.message
                  : temporary.busy
                    ? "正在处理图片…"
                    : temporary.message}
              </span>
              {temporary.batchActive ? (
                <button
                  type="button"
                  disabled={temporary.batchCancelRequested}
                  onClick={temporary.cancelBatch}
                >
                  {temporary.batchCancelRequested ? "正在停止…" : "停止批量导出"}
                </button>
              ) : null}
            </div>
          ) : null
        }
      />
    </main>
  );
}
