import { Check, ChevronDown, Settings2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { modelChoices, sameRoute } from "../../../../shared/ai-correction/assistant-model";
import type { AiModelProfile } from "../../../../shared/ai-correction/model";
import type { TextPolishConversationModel as Model } from "../../../../shared/ai-correction/text-polish-contract";

const effortNames = { low: "低", high: "高", max: "最高" };
const label = (model: Model) => model.displayName.replace(/^深度求索\s*·\s*/, "").trim();

export function AssistantModelPicker({
  profiles,
  current,
  disabled,
  onChoose,
  onManage,
}: {
  profiles: readonly AiModelProfile[];
  current: Model;
  disabled: boolean;
  onChoose(model: Model): void;
  onManage(): void;
}) {
  const [open, setOpen] = useState(false);
  const [credentials, setCredentials] = useState<string[] | null | undefined>(null);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    if (disabled) {
      setOpen(false);
      return;
    }
    let active = true;
    const settings = window.patentApi?.aiCorrection?.getSettings?.();
    if (settings) {
      void settings
        .then((result) => {
          if (active)
            setCredentials(
              !result.ok
                ? []
                : result.value.credentialStatusUnknown
                  ? null
                  : result.value.credentialProfileIds,
            );
        })
        .catch(() => {
          if (active) setCredentials([]);
        });
    }
    const outside = (event: Event) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    document.addEventListener("keydown", handleEscape, true);
    return () => {
      active = false;
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
      document.removeEventListener("keydown", handleEscape, true);
    };
  }, [open, disabled]);

  const choices = profiles.flatMap((profile, index) =>
    credentials !== null && !credentials?.includes(profile.profileId)
      ? []
      : modelChoices(profile).map((choice) => ({ ...choice, index })),
  );
  const selected = choices.find(({ target }) => sameRoute(target, current));
  const choose = (model: Model) => {
    setOpen(false);
    trigger.current?.focus();
    onChoose(model);
  };
  return (
    <div className="assistant-picker" ref={root}>
      <button
        type="button"
        className="assistant-picker-trigger"
        ref={trigger}
        title={current.displayName + " · " + current.model}
        aria-expanded={open}
        aria-label={"切换模型，当前 " + label(current)}
        disabled={disabled}
        onClick={() => {
          if (!open && window.patentApi?.aiCorrection) setCredentials(undefined);
          setOpen(!open);
        }}
      >
        <span className="polish-composer-model">{label(current)}</span>
        <ChevronDown size={13} aria-hidden="true" />
      </button>
      {open && (
        <fieldset className="assistant-picker-popup" aria-label="当前对话模型">
          <strong>当前对话</strong>
          {!choices.length && (
            <small>
              {credentials === undefined ? "正在读取配置…" : "请在模型管理中检查 API Key。"}
            </small>
          )}
          <div className="assistant-picker-list">
            {choices.map(({ target, index }) => {
              const active = sameRoute(target, current);
              return (
                <button
                  key={target.profileId + ":" + target.model}
                  type="button"
                  aria-pressed={active}
                  title={target.model}
                  onClick={() => choose(active && current.pinned ? current : target)}
                >
                  <span>{label(target)}</span>
                  {profiles.length > 1 && <small>配置 {index + 1}</small>}
                  {active && <Check size={15} aria-hidden="true" />}
                </button>
              );
            })}
          </div>
          {choices.length === 1 && !profiles[choices[0]!.index]?.catalog?.length && (
            <small>在「管理模型」中编辑配置，验证并读取更多模型。</small>
          )}
          {selected && selected.levels.length > 0 && (
            <div className="assistant-picker-effort">
              <span>推理强度</span>
              {selected.levels.map((level) => (
                <button
                  key={level}
                  type="button"
                  aria-pressed={(current.reasoningEffort ?? "high") === level}
                  onClick={() => choose({ ...selected.target, reasoningEffort: level })}
                >
                  {effortNames[level]}
                </button>
              ))}
            </div>
          )}
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              onManage();
            }}
          >
            <Settings2 size={14} aria-hidden="true" />
            管理模型
          </button>
        </fieldset>
      )}
    </div>
  );
}
