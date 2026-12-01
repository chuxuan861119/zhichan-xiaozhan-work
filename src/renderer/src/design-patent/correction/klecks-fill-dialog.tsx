import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  DEFAULT_FILL,
  type FillOptions,
  FillOptionsSchema,
} from "../../../../shared/settings/design-fill";
import type { KlecksFrameClient } from "./klecks-frame-client";
import type { KlecksToolCommand } from "./klecks-tool-port";

export const FILL_BLEND_OPTIONS = [
  ["normal", "正常"],
  ["multiply", "正片叠底"],
  ["screen", "滤色"],
  ["overlay", "叠加"],
  ["darken", "变暗"],
  ["lighten", "变亮"],
  ["difference", "差值"],
] as const;

const contents = [
  ["foreground", "前景色"],
  ["background", "背景色"],
  ["color", "颜色…"],
  ["black", "黑色"],
  ["gray", "50% 灰色"],
  ["white", "白色"],
] as const;

export function KlecksFillDialog({
  state,
  initialOptions = DEFAULT_FILL,
  frame,
  send,
}: {
  state: { busy: boolean; error: string };
  initialOptions: FillOptions | undefined;
  frame: KlecksFrameClient;
  send(command: KlecksToolCommand): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const identity = useRef(frame.state.snapshot()?.identity);
  const [options, setOptions] = useState(initialOptions);
  const [opacity, setOpacity] = useState(String(initialOptions.opacity));
  const parsed = FillOptionsSchema.safeParse({
    ...options,
    opacity: opacity.trim() ? Number(opacity) : NaN,
  });
  const patch = (update: Partial<FillOptions>) =>
    setOptions((previous) => ({ ...previous, ...update }));
  const cancel = () => send({ action: "fill", operation: "cancel" });
  const { color } = options;
  const hex = `#${[color.r, color.g, color.b].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;

  useEffect(() => {
    const node = dialog.current;
    node?.showModal();
    return () => {
      node?.close();
      if (identity.current)
        void frame.tools.send(identity.current, { action: "focus" }).catch(() => {});
    };
  }, [frame]);

  return createPortal(
    <dialog
      className="klecks-size-dialog"
      aria-label="填充"
      ref={dialog}
      onCancel={(event) => {
        event.preventDefault();
        cancel();
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (parsed.success && !state.busy)
            send({ action: "fill", operation: "apply", options: parsed.data });
        }}
      >
        <h2>填充</h2>
        <fieldset disabled={state.busy}>
          <label>
            内容
            <select
              value={options.source}
              onChange={(event) =>
                patch({ source: event.currentTarget.value as FillOptions["source"] })
              }
            >
              {contents.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          {options.source === "color" && (
            <label>
              填充颜色
              <input
                type="color"
                value={hex}
                onChange={(event) => {
                  const value = Number.parseInt(event.currentTarget.value.slice(1), 16);
                  patch({
                    color: { r: (value >> 16) & 255, g: (value >> 8) & 255, b: value & 255 },
                  });
                }}
              />
            </label>
          )}
          <label>
            模式
            <select
              value={options.blend}
              onChange={(event) =>
                patch({ blend: event.currentTarget.value as FillOptions["blend"] })
              }
            >
              {FILL_BLEND_OPTIONS.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label>
            不透明度 %
            <input
              type="number"
              min="0"
              max="100"
              step="any"
              value={opacity}
              required
              onChange={(event) => setOpacity(event.currentTarget.value)}
            />
          </label>
          <label className="klecks-size-dialog__check">
            <input
              type="checkbox"
              checked={options.preserveTransparency}
              onChange={(event) => patch({ preserveTransparency: event.currentTarget.checked })}
            />
            保留透明度
          </label>
        </fieldset>
        {state.error && <p role="alert">{state.error}</p>}
        <footer>
          <button type="button" onClick={cancel}>
            取消
          </button>
          <button type="submit" className="primary-button" disabled={!parsed.success || state.busy}>
            {state.busy ? "正在填充…" : "确定"}
          </button>
        </footer>
      </form>
    </dialog>,
    document.body,
  );
}
