import {
  ArrowLeft,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Expand,
  Eye,
  FileText,
  GitBranchPlus,
  History,
  Minimize2,
  Pencil,
  Plus,
  RotateCcw,
  Settings2,
  Square,
  SquarePen,
  X,
} from "lucide-react";
import {
  type SetStateAction,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { assistantPromptText } from "../../../../shared/ai-correction/assistant-document";
import { resolveChatModel, sameRoute } from "../../../../shared/ai-correction/assistant-model";
import { mixedTextForDisplay } from "../../../../shared/ai-correction/mixed-content";
import type { AiModelProfile } from "../../../../shared/ai-correction/model";
import { confirmAppAction } from "../../shared/app-dialog";
import { SpatialCollapse } from "../../shared/spatial-collapse";
import { SpatialPresence } from "../../shared/spatial-presence";
import { useRetainedTransientVisibility } from "../../shared/transient-function-rail-slot";
import { useSpatialViewMotion } from "../../shared/use-spatial-view-motion";
import { useSurfaceResizeMotion } from "../../shared/use-surface-resize-motion";
import { harnessTurnMode, hasEditorInstruction } from "./assistant-edit-intent";
import { AssistantExtras, type PatentTools, TurnExtras } from "./assistant-extras";
import { AssistantModelPicker } from "./assistant-model-picker";
import "./text-polish-panel.css";
import type { AiCorrectionPhase } from "../../../../shared/ai-correction/contract";
import { textPolishCapacity } from "../../../../shared/ai-correction/text-polish-capacity";
import type {
  TextPolishConversationMessage,
  TextPolishConversationModel,
  TextPolishConversationSource,
  TextPolishConversationSummary,
  TextPolishInputDraft,
  TextPolishReplacementResult,
  TextPolishResult,
  TextPolishWorkspace,
} from "../../../../shared/ai-correction/text-polish-contract";
import { UPLOAD_CONSENT_ACTIVITY } from "../../../../shared/ai-correction/text-polish-contract";
import { AiExperimentalNotice } from "../../shared/ai-experimental-notice";
import { DialogCloseIcon } from "../../shared/dialog-close-icon";
import { StandardDialog } from "../../shared/standard-dialog";
import { AiTaskStatus, useThinkingActivity } from "./ai-thinking-feedback";
import type { AssistantSelection } from "./text-polish-anchor";
import { type HistoryAction, TextPolishHistory } from "./text-polish-history";
import type { TextPolishStatus } from "./use-text-polish";

function turnModeLabel(text: string) {
  const mode = harnessTurnMode(text);
  if (!mode) return null;
  return (
    <small className="harness-turn-mode">
      {mode === "standard" ? "自动" : mode === "read" ? "仅对话" : "编辑"}
    </small>
  );
}

const PHASE_LABELS: Record<AiCorrectionPhase, string> = {
  retrying: "未收到正式答案，正在重试（1/1）",
  preparing: "正在准备请求",
  connecting: "正在连接 AI 服务",
  thinking: "正在思考",
  structuring: "正在生成回答",
  summarizing: "正在整理较早对话",
};

const COMMON_REQUIREMENTS = [
  { label: "专业严谨", value: "表达更加专业、严谨，符合专利文书风格。" },
  { label: "精简表达", value: "在保持原意不变的前提下，使表达更加简洁。" },
  { label: "通顺流畅", value: "优化语序和衔接，使文字更加通顺流畅。" },
  { label: "统一术语", value: "统一术语和句式，使全文风格保持一致。" },
  { label: "消除歧义", value: "消除可能的歧义，使技术含义更加明确。" },
] as const;

function combinedRequirement(text: string, selected: readonly string[]) {
  return [
    text.trim(),
    ...COMMON_REQUIREMENTS.filter((item) => selected.includes(item.label)).map(
      (item) => item.value,
    ),
  ]
    .filter(Boolean)
    .join("\n");
}

// Async actions keep writing to the patent/chat that initiated them, even after a switch.
function useScopedState<T>(key: string, initial: T) {
  const [values, setValues] = useState<Record<string, T>>({});
  const setValue = useCallback(
    (value: SetStateAction<T>) => {
      setValues((current) => ({
        ...current,
        [key]:
          typeof value === "function"
            ? (value as (previous: T) => T)(current[key] ?? initial)
            : value,
      }));
    },
    [key, initial],
  );
  return [values[key] ?? initial, setValue] as const;
}

export function TextPolishPanel({
  tools,
  open,
  hidden = false,
  status,
  selection,
  result,
  error = null,
  modelConfigured = true,
  configuredModelName,
  profiles,
  configuredModel,
  onChangeModel,
  phase = null,
  harnessActivity = null,
  summaryBatch = null,
  conversationId = null,
  documentKey = "default",
  messages = [],
  source = null,
  model = null,
  summary = null,
  latestValidDraft = null,
  canRetry = false,
  readableReply,
  inputDraft,
  onInputDraftChange,
  history = [],
  onOpenHistory,
  onRefreshHistory,
  onManageHistory,
  maxUploadCharacters = 50_000,
  historyLoading = false,
  storageError = null,
  onRecoverHistory,
  historyRecoveryAvailable = false,
  onStart,
  onSend,
  onRetry,
  onReset,
  onCancel,
  onClose,
  onOpenSettings,
  onApplyResult,
  reviewBar,
  editNotice,
  editBookLabel,
  canEditDocument = true,
  onCopyText = async () => false,
}: {
  open: boolean;
  tools?: PatentTools | undefined;
  hidden?: boolean;
  status: TextPolishStatus;
  selection: AssistantSelection;
  result: TextPolishResult | null;
  error?: string | null;
  modelConfigured?: boolean;
  configuredModelName?: string | undefined;
  profiles?: readonly AiModelProfile[];
  configuredModel?: TextPolishConversationModel | null;
  onChangeModel?(model: TextPolishConversationModel): Promise<void>;
  phase?: AiCorrectionPhase | null;
  harnessActivity?: string | null;
  summaryBatch?: number | null;
  conversationId?: string | null;
  documentKey?: string;
  messages?: TextPolishConversationMessage[];
  source?: TextPolishConversationSource | null;
  model?: TextPolishConversationModel | null;
  summary?: TextPolishConversationSummary | null;
  latestValidDraft?: string | null;
  canRetry?: boolean;
  readableReply?: string | undefined;
  inputDraft?: TextPolishInputDraft;
  onInputDraftChange?(draft: TextPolishInputDraft): void;
  history?: TextPolishWorkspace["history"];
  onOpenHistory?(id: string): Promise<void>;
  onRefreshHistory?(): Promise<void>;
  onManageHistory?(
    action: HistoryAction | "continue-new",
    id: string,
    value?: string,
  ): Promise<void>;
  maxUploadCharacters?: number;
  historyLoading?: boolean;
  storageError?: string | null;
  onRecoverHistory?: (conversationId?: string) => Promise<void>;
  historyRecoveryAvailable?: boolean;
  onStart(
    requirement: string,
    model?: TextPolishConversationModel,
    referenceText?: string,
  ): void | Promise<boolean>;
  onSend?(instruction: string, referenceText?: string): Promise<boolean>;
  onRetry?(): Promise<boolean>;
  onReset?(): Promise<void>;
  onCancel(): void;
  onClose(): void;
  onOpenSettings(): void;
  onApplyResult?(result: TextPolishReplacementResult): void;
  reviewBar?: import("react").ReactNode;
  editNotice?: string | null;
  editBookLabel?: string;
  canEditDocument?: boolean;
  onCopyText?(text: string): boolean | Promise<boolean>;
}) {
  const visible = useRetainedTransientVisibility(open);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [localPresets, setPresets] = useState<Record<string, string[]>>({});
  const [expanded, setExpanded] = useState(false);
  const panelRef = useRef<HTMLElement>(null);
  useSurfaceResizeMotion(panelRef, expanded, { anchored: true });
  const [historyVisible, setHistoryVisible] = useScopedState(documentKey, false);
  const [historyBusy, setHistoryBusy] = useScopedState(documentKey, false);
  const [historyError, setHistoryError] = useScopedState<string | null>(documentKey, null);
  useEffect(() => {
    if (!historyVisible || hidden || !open || !onRefreshHistory) return;
    let pending = false;
    let live = true;
    const timer = window.setInterval(() => {
      if (pending) return;
      pending = true;
      void onRefreshHistory()
        .then(() => {
          if (live) setHistoryError(null);
        })
        .catch((error) => {
          if (live) setHistoryError(error instanceof Error ? error.message : "历史刷新失败");
        })
        .finally(() => {
          pending = false;
        });
    }, 3_000);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [historyVisible, hidden, open, onRefreshHistory, setHistoryError]);
  const modelChanged = Boolean(
    conversationId &&
      model &&
      configuredModel &&
      (model.pinned
        ? !resolveChatModel(profiles ?? [], model)
        : !sameRoute(model, configuredModel)),
  );
  const modelBlocked = modelChanged || !modelConfigured;
  const draftRefs = useRef<Record<string, TextPolishInputDraft | undefined>>({});
  const [readers, setReaders] = useState<
    Record<string, { messageId: string | null; original: boolean } | undefined>
  >({});
  const launchKey = `launch:${documentKey}`;
  const [launchModel, setLaunchModel] = useScopedState<TextPolishConversationModel | null>(
    launchKey,
    null,
  );
  const launchUnavailable = Boolean(launchModel && !resolveChatModel(profiles ?? [], launchModel));
  const conversationKey = `conversation:${conversationId ?? documentKey}`;
  const currentDraftKey = conversationId ? conversationKey : launchKey;
  const extrasKey = (tools?.sessionId ?? "") + currentDraftKey;
  const [extras, setExtras] = useScopedState(extrasKey, false);
  const [material, setMaterial] = useScopedState(extrasKey, "");
  const [inputError, setInputError] = useScopedState<string | null>(currentDraftKey, null);
  const [continuation, setContinuation] = useScopedState<string | null>(currentDraftKey, null);
  const [continuationBusy, setContinuationBusy] = useScopedState(currentDraftKey, false);
  const [continuationError, setContinuationError] = useScopedState<string | null>(
    currentDraftKey,
    null,
  );
  draftRefs.current[currentDraftKey] = inputDraft;
  const presets = inputDraft
    ? { ...localPresets, [currentDraftKey]: inputDraft.presets }
    : localPresets;
  const requirement = (!conversationId ? inputDraft?.text : undefined) ?? drafts[launchKey] ?? "";
  const conversationInstruction =
    (conversationId ? inputDraft?.text : undefined) ?? drafts[conversationKey] ?? "";
  const launchRequest = combinedRequirement(requirement, presets[launchKey] ?? []);
  const conversationRequest = combinedRequirement(
    conversationInstruction,
    presets[conversationKey] ?? [],
  );
  const reader = readers[conversationKey];
  const readerMessage = messages.find((message) => message.messageId === reader?.messageId);
  const readerTurn = readerMessage?.role === "assistant" ? readerMessage.turnId : undefined;
  const liveTurns = new Set(
    messages.flatMap((m) => (m.role === "user" && m.document ? [m.turnId] : [])),
  );
  const legacyTurn = (turnId: string | undefined) => !turnId || !liveTurns.has(turnId);
  const displayText = (text: string, turnId?: string) =>
    (legacyTurn(turnId) && source?.kind === "selection" && source.anchor.formatVersion === 2) ||
    (result && "anchor" in result && result.anchor.formatVersion === 2)
      ? mixedTextForDisplay(text)
      : text;
  const rawReaderText =
    reader?.original && source
      ? source.kind === "selection"
        ? source.anchor.originalText
        : assistantPromptText(source.requirement)
      : readerMessage?.role === "assistant" && readerMessage.reply.kind === "revision"
        ? readerMessage.reply.revisedText
        : "";
  const readerText = displayText(rawReaderText, readerTurn);
  const setRequirement = (value: string | ((current: string) => string)) => {
    const next = typeof value === "function" ? value(requirement) : value;
    if (next.length > 2_000) {
      setInputError("本次内容超过 2000 字符，未写入；原草稿已保留，请精简或分段粘贴。");
      return;
    }
    setInputError(null);
    if (inputDraft && onInputDraftChange) {
      onInputDraftChange({
        ...inputDraft,
        presets: [],
        text: next,
      });
      return;
    }
    setDrafts((current) => ({
      ...current,
      [launchKey]: typeof value === "function" ? value(current[launchKey] ?? "") : value,
    }));
  };
  const setConversationInstruction = (value: string | ((current: string) => string)) => {
    const next = typeof value === "function" ? value(conversationInstruction) : value;
    if (next.length > 2_000) {
      setInputError("本次内容超过 2000 字符，未写入；原草稿已保留，请精简或分段粘贴。");
      return;
    }
    setInputError(null);
    if (inputDraft && onInputDraftChange) {
      onInputDraftChange({
        ...inputDraft,
        presets: [],
        text: next,
      });
      return;
    }
    setDrafts((current) => ({
      ...current,
      [conversationKey]:
        typeof value === "function" ? value(current[conversationKey] ?? "") : value,
    }));
  };
  const [resetError, setResetError] = useState<{ key: string; message: string } | null>(null);
  const [submitting, setSubmitting] = useScopedState(conversationKey, false);
  const previousPrompt = conversationId ? messages.findLast((m) => m.role === "user")?.text : "";
  const initialMode = harnessTurnMode(previousPrompt ?? "") ?? "standard";
  const [mode, setMode] = useScopedState<string>(currentDraftKey, initialMode);
  const selectedModel = conversationId
    ? (model ?? configuredModel)
    : (launchModel ?? configuredModel);
  const harness =
    typeof __HARNESS_PREVIEW__ !== "undefined" &&
    __HARNESS_PREVIEW__ &&
    selectedModel?.providerId === "deepseek" &&
    selectedModel.baseUrl === "https://api.deepseek.com";
  const forcedRead = !canEditDocument || Boolean(material);
  const readOnly = harness && (mode === "read" || forcedRead);
  const revising = harness && mode === "edit" && !forcedRead;
  const ready = selection.status === "ready";
  const validateMode = (text: string) => {
    if (material && (!text.trim() || (!harness && hasEditorInstruction(text)))) {
      setInputError("参考材料仅用于提问，请填写问题并选择仅对话，或移除材料。");
      return false;
    }
    return true;
  };
  const currentRequest = conversationId ? conversationRequest : launchRequest;
  const editTarget =
    revising ||
    (!harness && canEditDocument && currentRequest && hasEditorInstruction(currentRequest));
  const target =
    editBookLabel && (editTarget || harness)
      ? (editTarget ? "修订" : readOnly ? "查阅" : "自动") + " · " + editBookLabel
      : null;
  const contextLine = (target || ready) && (
    <div className="polish-context-line">
      {target && (
        <span className="assistant-edit-target" title={target}>
          {target}
        </span>
      )}
      {ready && (
        <span className="polish-selection-status">本轮已选中 {selection.characterCount} 字</span>
      )}
    </div>
  );
  const prepare = (text: string) => {
    if (!harness) return text;
    if (mode === "standard") return `/harness-auto ${text || "润色选中文字"}`;
    return readOnly ? `/harness ${text}` : `/harness-edit ${text}`;
  };
  const modeToggle = harness && (
    <select
      className="harness-preview"
      aria-label="助手模式"
      value={forcedRead && mode === "edit" ? "read" : mode}
      disabled={submitting || status === "running" || status === "preparing"}
      title="自动模式由助手判断是否建议修改。仅对话不会修改正文，编辑可生成待审标记。每轮可能产生多次请求。"
      onChange={(event) => {
        setInputError(null);
        setMode(event.target.value);
      }}
    >
      <option value="standard">自动</option>
      <option value="read">仅对话</option>
      <option value="edit" disabled={forcedRead}>
        编辑
      </option>
    </select>
  );
  const [copiedMessageId, setCopiedMessageId] = useState<string | null>(null);
  const [copyErrors, setCopyErrors] = useState<Record<string, string>>({});
  const [summaryExpanded, setSummaryExpanded] = useScopedState(conversationKey, false);
  const [hasNewReply, setHasNewReply] = useScopedState(conversationKey, false);
  const messagesRef = useRef<HTMLDivElement>(null);
  const followInput = useRef<HTMLTextAreaElement>(null);
  const last = messages.findLast((m) => m.role !== "system");
  const failedRequest =
    harness &&
    (status === "failed" || status === "cancelled") &&
    last?.role === "user" &&
    harnessTurnMode(last.text)
      ? last.text
      : null;
  const positions = useRef<
    Record<string, { top: number; follow: boolean; lastId: string | undefined }>
  >({});
  const scrollKey = `${conversationKey}:${reader ? `${reader.messageId}:${reader.original}` : "log"}`;
  useSpatialViewMotion(messagesRef, scrollKey);
  const restored = useRef(false);
  const observedMessages = useRef<Record<string, string | undefined>>({});
  const lastMessageId = messages.at(-1)?.messageId;
  const followMessages = useRef(true);
  const thinkingTaskKey = `${conversationKey}:${messages.filter((message) => message.role === "user").at(-1)?.turnId ?? "legacy"}`;
  const activity = useThinkingActivity(
    status === "running" || status === "preparing",
    thinkingTaskKey,
    harnessActivity ?? phase,
  );
  const liveTranscriptActivity =
    status === "running" || status === "failed" || status === "cancelled"
      ? `${status}:${status === "running" ? (phase ?? "preparing") : ""}:${thinkingTaskKey}`
      : "";

  // biome-ignore lint/correctness/useExhaustiveDependencies: restore only on navigation; message arrivals use the separate effect below.
  useLayoutEffect(() => {
    if (!open || hidden) return;
    const element = messagesRef.current;
    if (!element) return;
    const saved = positions.current[scrollKey];
    element.scrollTop = saved?.top ?? 0;
    followMessages.current = saved?.follow ?? true;
    restored.current = Boolean(saved);
    setHasNewReply(Boolean(saved && saved.lastId !== lastMessageId));
  }, [scrollKey, open, hidden]);

  useEffect(() => {
    const element = messagesRef.current;
    if (!element || !open || hidden || reader || messages.length === 0) return;
    if (restored.current) {
      restored.current = false;
      observedMessages.current[conversationKey] = lastMessageId;
      return;
    }
    if (observedMessages.current[conversationKey] === lastMessageId) return;
    observedMessages.current[conversationKey] = lastMessageId;
    if (followMessages.current) {
      const latest = messages.at(-1);
      const target =
        latest?.role === "assistant"
          ? element.querySelector<HTMLElement>(`[data-message-id="${latest.messageId}"]`)
          : null;
      element.scrollTo?.({
        top: target ? target.offsetTop : element.scrollHeight,
        behavior: "auto",
      });
      setHasNewReply(false);
    } else {
      setHasNewReply(true);
    }
  }, [messages, open, hidden, reader, conversationKey, lastMessageId, setHasNewReply]);

  useEffect(() => {
    if (!liveTranscriptActivity || !open || hidden || reader) return;
    const element = messagesRef.current;
    if (!element || !followMessages.current) return;
    element.scrollTo?.({ top: element.scrollHeight, behavior: "auto" });
  }, [liveTranscriptActivity, open, hidden, reader]);

  if (!visible) return null;
  const conversationMode = Boolean(conversationId);
  const launchVisible =
    !conversationMode &&
    !historyVisible &&
    !historyLoading &&
    (status === "idle" || status === "preparing" || status === "failed" || status === "cancelled");
  const runningLabel =
    harnessActivity === UPLOAD_CONSENT_ACTIVITY
      ? UPLOAD_CONSENT_ACTIVITY
      : harnessActivity
        ? "正在处理"
        : phase === "connecting" && model?.providerId !== "deepseek"
          ? "正在等待模型回复"
          : `${PHASE_LABELS[phase ?? "preparing"]}${phase === "summarizing" && summaryBatch ? ` · 第 ${summaryBatch} 批` : ""}`;
  const isGeneration = selection.status === "empty";
  const launchLabel =
    status === "preparing"
      ? "正在保存并准备…"
      : readOnly
        ? "只读提问"
        : revising
          ? "提交修订"
          : isGeneration
            ? "开始生成"
            : "开始润色";

  const canStart =
    launchRequest.length <= 2_000 &&
    ((!readOnly && !revising && ready) || launchRequest.trim().length > 0);
  const openReader = (messageId: string | null, original: boolean) => {
    const element = messagesRef.current;
    if (element)
      positions.current[scrollKey] = {
        top: element.scrollTop,
        follow: followMessages.current,
        lastId: lastMessageId,
      };
    setReaders((current) => ({ ...current, [conversationKey]: { messageId, original } }));
  };
  const submitConversationInstruction = async () => {
    const value = conversationRequest;
    if (
      !value ||
      value.length > 2_000 ||
      !onSend ||
      submitting ||
      status === "running" ||
      modelBlocked ||
      historyBusy
    )
      return;
    if (!validateMode(value)) return;
    followMessages.current = true;
    setHasNewReply(false);
    setSubmitting(true);
    try {
      if (material && !(await confirmMaterial())) return;
      if (await (material ? onSend(prepare(value), material) : onSend(prepare(value)))) {
        setMaterial("");
        const latestDraft = draftRefs.current[conversationKey];
        if (
          inputDraft &&
          onInputDraftChange &&
          latestDraft?.text === inputDraft.text &&
          latestDraft.referenceText === inputDraft.referenceText &&
          JSON.stringify(latestDraft.presets) === JSON.stringify(inputDraft.presets)
        )
          onInputDraftChange({ text: "", presets: [] });
        setDrafts((current) =>
          current[conversationKey]?.trim() === conversationInstruction.trim()
            ? { ...current, [conversationKey]: "" }
            : current,
        );
        setPresets((current) => ({ ...current, [conversationKey]: [] }));
      }
    } finally {
      setSubmitting(false);
    }
  };
  const copyMessage = async (messageId: string, text: string) => {
    setCopiedMessageId(null);
    setCopyErrors((current) => {
      const next = { ...current };
      delete next[messageId];
      return next;
    });
    try {
      const copied = messages.find((m) => m.messageId === messageId);
      const turnId = copied?.role === "assistant" ? copied.turnId : undefined;
      if (
        (await onCopyText(messageId.startsWith("reader:") ? text : displayText(text, turnId))) ===
        false
      )
        throw new Error("复制失败");
      setCopiedMessageId(messageId);
    } catch {
      setCopyErrors((current) => ({ ...current, [messageId]: "复制失败，请稍后重试。" }));
    }
  };
  const latestDraft =
    latestValidDraft ??
    messages.reduce(
      (draft, message) =>
        message.role === "assistant" && message.reply.kind === "revision"
          ? message.reply.revisedText
          : draft,
      "",
    );
  const capacity = textPolishCapacity(
    source,
    messages,
    latestDraft,
    conversationRequest,
    maxUploadCharacters,
  );

  const fullModelName = selectedModel?.displayName ?? configuredModelName ?? "";
  const confirmMaterial = () =>
    confirmAppAction(
      "将已核对的 " +
        material.length +
        " 字符参考文字发送给 " +
        fullModelName +
        "？正文将保存在本机对话中，可能用于后续上下文。",
      { title: "授权发送参考文字", confirmLabel: "允许并发送", cancelLabel: "取消" },
    );
  const extraButton = tools && (
    <button
      type="button"
      className="polish-icon-action"
      title="专利约定、参考材料和本地工具"
      aria-label="专利工具"
      aria-expanded={extras}
      disabled={submitting || historyBusy || status === "running" || status === "preparing"}
      onClick={() => setExtras(!extras)}
    >
      <Plus size={16} />
    </button>
  );
  const chip = material && (
    <button
      type="button"
      className="assistant-material"
      aria-label="移除参考材料"
      onClick={() => setMaterial("")}
    >
      参考文字 · {material.length} 字符 ×
    </button>
  );
  const shortModelName = fullModelName.replace(/^深度求索\s*·\s*/, "").trim();
  const modelTag =
    selectedModel && profiles?.length ? (
      <AssistantModelPicker
        key={currentDraftKey}
        current={selectedModel}
        profiles={profiles}
        disabled={
          !open ||
          Boolean(hidden) ||
          submitting ||
          historyBusy ||
          historyLoading ||
          status === "running" ||
          status === "preparing" ||
          Boolean(conversationId && !onChangeModel)
        }
        onManage={onOpenSettings}
        onChoose={async (target) => {
          if (!conversationId) {
            setLaunchModel(target);
            return;
          }
          if (
            !onChangeModel ||
            (model &&
              sameRoute(target, model) &&
              target.reasoningEffort === model.reasoningEffort &&
              target.pinned === model.pinned &&
              !modelChanged)
          )
            return;
          setHistoryBusy(true);
          try {
            await onChangeModel(target);
            setHistoryError(null);
          } catch (error) {
            setHistoryError(error instanceof Error ? error.message : "切换失败，原对话已保留。");
          } finally {
            setHistoryBusy(false);
          }
        }}
      />
    ) : (
      shortModelName && (
        <small className="polish-composer-model" title={fullModelName}>
          {shortModelName}
        </small>
      )
    );
  return (
    <aside
      ref={panelRef}
      className={`assistant-side-panel ai-correction-panel text-polish-panel${expanded ? " is-expanded" : ""}`}
      aria-label="小栈AI助手"
      hidden={hidden}
      data-motion={open ? "enter" : "exit"}
      aria-hidden={!open || undefined}
      inert={!open || undefined}
    >
      <header className="assistant-side-panel__header ai-correction-panel__header">
        <div className="assistant-side-panel__header-title">
          <h2>小栈AI助手</h2>
          <AiExperimentalNotice feature="小栈AI助手" />
        </div>
        <div className="assistant-side-panel__header-actions">
          <button
            type="button"
            className="polish-icon-action"
            aria-label={expanded ? "收起小栈AI助手面板" : "展开小栈AI助手面板"}
            title={expanded ? "收起面板" : "展开面板"}
            aria-expanded={expanded}
            onClick={() => setExpanded((value) => !value)}
          >
            {expanded ? <Minimize2 size={17} /> : <Expand size={17} />}
          </button>
          {onOpenHistory ? (
            <button
              type="button"
              className="polish-icon-action"
              aria-label="历史对话"
              title="历史对话"
              aria-expanded={historyVisible}
              disabled={historyBusy || historyLoading}
              onClick={async () => {
                if (historyVisible) {
                  setHistoryError(null);
                  setHistoryVisible(false);
                  return;
                }
                setHistoryBusy(true);
                setHistoryError(null);
                try {
                  await onRefreshHistory?.();
                  setHistoryVisible(true);
                } catch (error) {
                  setHistoryError(error instanceof Error ? error.message : "历史读取失败");
                } finally {
                  setHistoryBusy(false);
                }
              }}
            >
              <History size={17} />
            </button>
          ) : null}
          {onReset ? (
            <button
              type="button"
              className="polish-icon-action"
              aria-label="新对话"
              title="新对话"
              disabled={
                status === "preparing" ||
                (status === "running" && !conversationId) ||
                submitting ||
                historyBusy ||
                historyLoading
              }
              onClick={async () => {
                setHistoryBusy(true);
                try {
                  await onReset();
                  setHistoryVisible(false);
                  setResetError(null);
                } catch (error) {
                  setResetError({
                    key: conversationKey,
                    message: error instanceof Error ? error.message : "新建对话失败，请重试。",
                  });
                } finally {
                  setHistoryBusy(false);
                }
              }}
            >
              <SquarePen size={17} aria-hidden="true" />
            </button>
          ) : null}
          <button
            type="button"
            className="ai-icon-button"
            aria-label="小栈AI助手设置"
            title="小栈AI助手设置"
            onClick={onOpenSettings}
          >
            <Settings2 size={16} strokeWidth={1.6} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="ai-icon-button dialog-close-button dialog-close-control"
            aria-label="关闭小栈AI助手"
            title="关闭小栈AI助手"
            onClick={onClose}
          >
            <DialogCloseIcon />
          </button>
        </div>
      </header>
      {tools && extras && open && (
        <AssistantExtras
          key={extrasKey}
          tools={tools}
          reference={material}
          onAttach={setMaterial}
          onClose={() => setExtras(false)}
        />
      )}
      {reviewBar}
      {editNotice && !inputError && !error && status !== "running" && status !== "preparing" && (
        <div className="assistant-edit-notice" role="status">
          {editNotice}
        </div>
      )}

      <SpatialPresence>
        {conversationId && modelBlocked ? (
          <div className="polish-storage-message" role="status">
            {configuredModel && modelChanged ? (
              <>
                <strong>模型配置已变化</strong>
                <p>
                  {model?.displayName}（{model?.model}） → {configuredModel.displayName}（
                  {configuredModel.model}）
                </p>
                <p>确认后保留历史、参考来源和草稿。后续发送将使用新配置，不会自动发送当前输入。</p>
                {configuredModel.providerId === "deepseek" ? (
                  <button
                    type="button"
                    disabled={
                      historyBusy ||
                      historyLoading ||
                      submitting ||
                      status === "preparing" ||
                      status === "running" ||
                      !onChangeModel
                    }
                    onClick={async () => {
                      if (!onChangeModel) return;
                      setHistoryBusy(true);
                      try {
                        await onChangeModel(configuredModel);
                        setHistoryError(null);
                      } catch (error) {
                        setHistoryError(
                          error instanceof Error ? error.message : "切换失败，原对话已保留。",
                        );
                      } finally {
                        setHistoryBusy(false);
                      }
                    }}
                  >
                    确认使用新配置继续
                  </button>
                ) : (
                  <p>目前仅支持 DeepSeek，请在模型设置中选择受支持的配置。</p>
                )}
              </>
            ) : (
              <p>尚未配置模型，历史和草稿仍保留。</p>
            )}
            <button type="button" onClick={onOpenSettings}>
              配置模型
            </button>
          </div>
        ) : null}
      </SpatialPresence>

      <SpatialPresence>
        {storageError || historyError ? (
          <p role="alert" className="ai-form-error polish-storage-message">
            {historyError ?? storageError}
            {storageError && historyRecoveryAvailable && onRecoverHistory ? (
              <button
                type="button"
                disabled={historyBusy || status === "preparing" || status === "running"}
                title="保留异常原文件并重试恢复，不删除历史对话"
                onClick={async () => {
                  setHistoryBusy(true);
                  try {
                    await onRecoverHistory();
                    setHistoryError(null);
                  } catch (error) {
                    setHistoryError(
                      error instanceof Error ? error.message : "恢复失败，请稍后重试。",
                    );
                  } finally {
                    setHistoryBusy(false);
                  }
                }}
              >
                保留异常文件并恢复
              </button>
            ) : null}
          </p>
        ) : null}
      </SpatialPresence>
      <SpatialPresence>
        {historyLoading ? (
          <p role="status" className="polish-storage-message">
            正在恢复历史对话与草稿…
          </p>
        ) : null}
      </SpatialPresence>
      <SpatialPresence>
        {history.some((item) => item.error) ? (
          <p role="status" className="polish-storage-message">
            部分历史对话无法读取，现有文件未作更改；其他对话和新对话仍可使用。
          </p>
        ) : null}
      </SpatialPresence>
      {historyVisible ? (
        <section
          className="polish-history assistant-side-panel__body spatial-view"
          aria-label="历史对话列表"
        >
          <div className="polish-history__heading">
            <button
              type="button"
              className="polish-icon-action"
              aria-label="返回当前对话"
              title="返回当前对话"
              onClick={() => {
                setHistoryError(null);
                setHistoryVisible(false);
              }}
            >
              <ArrowLeft size={17} />
            </button>
            <h3>历史对话</h3>
            {onManageHistory && conversationId ? (
              <button
                type="button"
                className="polish-icon-action"
                title="携带约定开启新对话"
                aria-label="携带约定开启新对话"
                disabled={status === "running" || submitting || continuationBusy}
                onClick={() => {
                  setContinuationError(null);
                  setContinuation(
                    [
                      ...(summary?.items.map((item) => item.text) ?? []),
                      ...messages
                        .slice(
                          summary?.coveredThroughMessageId
                            ? messages.findIndex(
                                (message) => message.messageId === summary.coveredThroughMessageId,
                              ) + 1
                            : 0,
                        )
                        .filter((message) => message.role === "user")
                        .map((message) => assistantPromptText(message.text)),
                    ].join("\n") ||
                      (source?.kind === "generation"
                        ? assistantPromptText(source.requirement)
                        : "请填写后续需要保留的术语、约定与目标。"),
                  );
                }}
              >
                <GitBranchPlus size={16} />
              </button>
            ) : null}
          </div>
          <TextPolishHistory
            key={documentKey}
            patentId={documentKey}
            sessionId={tools?.sessionId}
            onRefresh={onRefreshHistory}
            items={history}
            currentId={conversationId}
            busy={
              historyBusy ||
              historyLoading ||
              submitting ||
              status === "preparing" ||
              (status === "running" && !conversationId)
            }
            onOpen={async (id) => {
              await onOpenHistory?.(id);
              setHistoryError(null);
              setHistoryVisible(false);
            }}
            {...(onManageHistory ? { onManage: onManageHistory } : {})}
            {...(onRecoverHistory ? { onRecover: onRecoverHistory } : {})}
          />
        </section>
      ) : null}
      {launchVisible ? (
        <div className="assistant-side-panel__body text-polish-launch spatial-view">
          {!modelConfigured ? (
            <div className="ai-model-required" role="status">
              <strong>尚未配置模型</strong>
              <span>
                请先
                <button type="button" onClick={onOpenSettings}>
                  配置模型
                </button>
                后再发送
              </span>
            </div>
          ) : null}
          <section className="polish-welcome" aria-label="新对话">
            <p>从一个想法，到一段好文字。</p>
          </section>
          <div className="text-polish-requirement">
            {contextLine}
            {chip}
            <textarea
              id="text-polish-requirement"
              aria-label={isGeneration ? "生成需求" : "润色需求"}
              value={presets[launchKey]?.length ? launchRequest : requirement}
              onChange={(event) => setRequirement(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing)
                  return;
                event.preventDefault();
                event.currentTarget
                  .closest(".text-polish-requirement")
                  ?.querySelector<HTMLButtonElement>(".polish-launch-actions .ai-primary-action")
                  ?.click();
              }}
            />
            {inputError ? (
              <p role="alert" className="ai-form-error">
                {inputError}
              </p>
            ) : null}
            {launchUnavailable && (
              <p role="alert" className="ai-form-error">
                模型配置已变化，请重新选择模型。
              </p>
            )}
            <div className="polish-launch-actions">
              {extraButton}
              {modeToggle}
              {modelTag}
              <button
                type="button"
                className="ai-primary-action"
                aria-label={launchLabel}
                title={launchLabel}
                disabled={
                  !modelConfigured ||
                  launchUnavailable ||
                  !canStart ||
                  status === "preparing" ||
                  historyLoading ||
                  historyBusy ||
                  Boolean(storageError)
                }
                onClick={async () => {
                  if (!validateMode(launchRequest)) return;
                  const instruction = prepare(launchRequest);
                  if (material && !(await confirmMaterial())) return;
                  if (
                    await (material
                      ? onStart(instruction, launchModel ?? undefined, material)
                      : launchModel
                        ? onStart(instruction, launchModel)
                        : onStart(instruction))
                  ) {
                    setMaterial("");
                    setMode("standard");
                    setLaunchModel(null);
                  }
                }}
              >
                <ArrowUp size={18} aria-hidden="true" />
              </button>
            </div>
          </div>

          <SpatialPresence>
            {error ? (
              <p role="alert" className="ai-form-error">
                {error}
              </p>
            ) : null}
          </SpatialPresence>
          <SpatialPresence>
            {launchRequest.length > 2_000 ? (
              <p role="alert" className="ai-form-error">
                需求合计超过 2000 字符，请精简文字后再发送。
              </p>
            ) : null}
          </SpatialPresence>
        </div>
      ) : null}

      {conversationMode && !historyVisible ? (
        <div className="assistant-side-panel__body text-polish-conversation spatial-view">
          <SpatialPresence>
            {resetError?.key === conversationKey ? (
              <p className="ai-form-error" role="alert">
                {resetError.message}
              </p>
            ) : null}
          </SpatialPresence>
          <SpatialPresence>
            {reader ? (
              <div className="polish-reader-toolbar">
                <button
                  type="button"
                  className="polish-icon-action"
                  aria-label="返回对话"
                  title="返回对话"
                  onClick={() =>
                    setReaders((current) => ({ ...current, [conversationKey]: undefined }))
                  }
                >
                  <ArrowLeft size={17} aria-hidden="true" />
                </button>
                {legacyTurn(readerTurn) && source?.kind === "selection" && !reader.original ? (
                  <button
                    type="button"
                    className="polish-icon-action"
                    aria-label="查看原文"
                    title="查看原文"
                    onClick={() => openReader(reader.messageId, true)}
                  >
                    <Eye size={17} aria-hidden="true" />
                  </button>
                ) : null}
                {reader.original && reader.messageId ? (
                  <button
                    type="button"
                    className="polish-icon-action"
                    aria-label="查看润色稿"
                    title="查看润色稿"
                    onClick={() => openReader(reader.messageId, false)}
                  >
                    <FileText size={17} aria-hidden="true" />
                  </button>
                ) : null}
              </div>
            ) : null}
          </SpatialPresence>
          <div
            className="text-polish-conversation__messages"
            role="log"
            aria-label="连续对话记录"
            ref={messagesRef}
            onScroll={(event) => {
              const element = event.currentTarget;
              followMessages.current =
                element.scrollHeight - element.scrollTop - element.clientHeight < 32;
              if (followMessages.current) setHasNewReply(false);
              if (open && !hidden)
                positions.current[scrollKey] = {
                  top: element.scrollTop,
                  follow: followMessages.current,
                  lastId: lastMessageId,
                };
            }}
          >
            {reader ? (
              <section className="polish-full-text" aria-label="完整文本">
                <h3>
                  {reader.original
                    ? source?.kind === "generation"
                      ? "生成需求"
                      : "原文"
                    : "润色稿"}
                </h3>
                {reader.original ? <p>{readerText}</p> : <AssistantReplyBody text={readerText} />}
              </section>
            ) : (
              messages.map((message) => (
                <article
                  key={message.messageId}
                  data-message-id={message.messageId}
                  className={`text-polish-conversation__message is-${message.role}`}
                >
                  <strong className="polish-sr-only">
                    {message.role === "user" ? "你" : message.role === "assistant" ? "AI" : "系统"}
                  </strong>
                  {message.role === "user" ? (
                    <>
                      {turnModeLabel(message.text)}
                      <p>{assistantPromptText(message.text)}</p>
                      {message.referenceText ? (
                        <details className="spatial-disclosure">
                          <summary>参考文字 · {message.referenceText.length} 字符</summary>
                          <p>{message.referenceText}</p>
                        </details>
                      ) : null}
                    </>
                  ) : message.role === "assistant" ? (
                    <>
                      <AssistantReplyBody text={message.reply.message} />
                      {tools && (
                        <TurnExtras
                          tools={tools}
                          turnId={message.turnId}
                          text={message.reply.message}
                        />
                      )}
                      {message.reply.kind === "revision" ? (
                        <section aria-label="润色稿">
                          <h3 className="polish-draft-heading">润色稿</h3>
                          <AssistantReplyBody
                            text={displayText(message.reply.revisedText, message.turnId)}
                          />
                          {legacyTurn(message.turnId) &&
                          source?.kind === "selection" &&
                          source.anchor.formatVersion === 2 &&
                          !message.reply.editorEdit &&
                          !message.reply.editorEdits &&
                          onApplyResult ? (
                            <>
                              <details className="spatial-disclosure">
                                <summary>查看修改对比</summary>
                                <p>原文：{displayText(source.anchor.originalText)}</p>
                                <span>修改稿：</span>
                                <AssistantReplyBody text={displayText(message.reply.revisedText)} />
                              </details>
                              <button
                                type="button"
                                disabled={status === "running"}
                                onClick={() => {
                                  if (message.reply.kind === "revision")
                                    onApplyResult({
                                      anchor: source.anchor,
                                      polishedText: message.reply.revisedText,
                                    });
                                }}
                              >
                                采纳文字修改
                              </button>
                            </>
                          ) : null}
                        </section>
                      ) : null}
                      <div className="text-polish-conversation__message-actions">
                        {message.reply.kind === "revision" ? (
                          <button
                            type="button"
                            className="polish-icon-action"
                            aria-label="查看完整润色稿"
                            title="查看完整润色稿"
                            onClick={() => openReader(message.messageId, false)}
                          >
                            <Expand size={17} aria-hidden="true" />
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className="polish-icon-action"
                          aria-label={copiedMessageId === message.messageId ? "已复制" : "复制"}
                          title={copiedMessageId === message.messageId ? "已复制" : "复制"}
                          onClick={() => {
                            void copyMessage(
                              message.messageId,
                              message.reply.kind === "revision"
                                ? message.reply.revisedText
                                : replyPlainText(message.reply.message),
                            );
                          }}
                        >
                          {copiedMessageId === message.messageId ? (
                            <Check size={17} aria-hidden="true" />
                          ) : (
                            <Copy size={17} aria-hidden="true" />
                          )}
                        </button>
                      </div>
                      {
                        <SpatialPresence>
                          {copyErrors[message.messageId] ? (
                            <p role="alert">{copyErrors[message.messageId]}</p>
                          ) : null}
                        </SpatialPresence>
                      }
                    </>
                  ) : (
                    <>
                      <p>{message.text}</p>
                      {summary && message.summaryId === summary.summaryId ? (
                        <button
                          type="button"
                          className="polish-icon-action"
                          aria-label={summaryExpanded ? "收起摘要" : "查看摘要"}
                          title={summaryExpanded ? "收起摘要" : "查看摘要"}
                          onClick={() => setSummaryExpanded((current) => !current)}
                        >
                          {summaryExpanded ? (
                            <ChevronUp size={17} aria-hidden="true" />
                          ) : (
                            <ChevronDown size={17} aria-hidden="true" />
                          )}
                        </button>
                      ) : null}
                    </>
                  )}
                </article>
              ))
            )}
            {status === "failed" && readableReply && !reader ? (
              <article className="text-polish-conversation__message" aria-label="未应用的回复">
                <strong>模型回复 · 未写入正文</strong>
                <AssistantReplyBody text={readableReply} />
              </article>
            ) : null}
            {!reader &&
            (error || status === "cancelled" || (status === "failed" && canRetry && onRetry)) ? (
              <div className="polish-turn-notice">
                {error ? (
                  <p role="alert">{error}</p>
                ) : status === "cancelled" ? (
                  <p role="status">本轮已停止。</p>
                ) : null}
                {failedRequest && (
                  <button
                    type="button"
                    className="polish-icon-action"
                    aria-label="重新编辑本轮要求"
                    title={conversationRequest ? "请先处理输入框中的草稿" : "重新编辑本轮要求"}
                    disabled={Boolean(conversationRequest) || submitting || historyBusy}
                    onClick={() => {
                      setMode(harnessTurnMode(failedRequest) ?? "standard");
                      setConversationInstruction(assistantPromptText(failedRequest));
                      followInput.current?.focus({ preventScroll: true });
                    }}
                  >
                    <Pencil size={15} aria-hidden="true" />
                  </button>
                )}
                {(status === "failed" || status === "cancelled") && canRetry && onRetry ? (
                  <button
                    type="button"
                    className="polish-icon-action"
                    aria-label="重试本轮"
                    title="重试本轮"
                    disabled={modelBlocked || historyBusy}
                    onClick={() => {
                      followMessages.current = true;
                      setHasNewReply(false);
                      void onRetry();
                    }}
                  >
                    <RotateCcw size={16} aria-hidden="true" />
                  </button>
                ) : null}
              </div>
            ) : null}
            {status === "running" && !reader ? (
              <AiTaskStatus label={runningLabel} activity={activity} />
            ) : null}
            {summary ? (
              <SpatialCollapse key={conversationKey} open={summaryExpanded}>
                <section aria-label="对话摘要">
                  {summary.items.map((item) => (
                    <article key={`${item.kind}:${item.sourceMessageIds.join(":")}`}>
                      <p>{item.text}</p>
                      <small>依据：{item.evidenceQuotes.join("；")}</small>
                    </article>
                  ))}
                </section>
              </SpatialCollapse>
            ) : null}
          </div>
          <SpatialPresence>
            {hasNewReply ? (
              <button
                type="button"
                className="ai-secondary-action"
                onClick={() => {
                  followMessages.current = true;
                  messagesRef.current?.scrollTo?.({
                    top:
                      messagesRef.current.querySelector<HTMLElement>(
                        `[data-message-id="${lastMessageId}"]`,
                      )?.offsetTop ?? 0,
                    behavior: "auto",
                  });
                  setHasNewReply(false);
                }}
              >
                有新回复
              </button>
            ) : null}
          </SpatialPresence>
          <fieldset className="polish-composer" aria-label="对话操作">
            {!reader ? (
              <>
                {latestDraft && messages.length === 0 ? (
                  <details className="polish-carried-context spatial-disclosure">
                    <summary>已携带约定和最新稿 · 尚未发送</summary>
                    <AssistantReplyBody text={displayText(latestDraft)} />
                  </details>
                ) : null}
                {capacity.warning && <small role="status">对话接近容量上限</small>}
                {status !== "running" && contextLine}
                {chip}

                <textarea
                  ref={followInput}
                  aria-label="继续对话"
                  value={
                    presets[conversationKey]?.length ? conversationRequest : conversationInstruction
                  }
                  disabled={submitting}
                  onChange={(event) => setConversationInstruction(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing)
                      return;
                    if (status === "running") return;
                    event.preventDefault();
                    void submitConversationInstruction();
                  }}
                />
                {inputError ? (
                  <p role="alert" className="ai-form-error">
                    {inputError}
                  </p>
                ) : null}
                <SpatialPresence>
                  {conversationRequest.length > 2_000 ? (
                    <p role="alert" className="ai-form-error">
                      需求合计超过 2000 字符，请精简文字后再发送。
                    </p>
                  ) : null}
                </SpatialPresence>
              </>
            ) : null}
            <div className="text-polish-conversation__actions">
              {status === "running" ? (
                <button
                  type="button"
                  className="ai-stop-action"
                  aria-label="停止本轮"
                  title="停止思考"
                  onClick={onCancel}
                >
                  <Square size={14} fill="currentColor" aria-hidden="true" />
                </button>
              ) : !reader ? (
                <>
                  {extraButton}
                  {modeToggle}
                  {modelTag}
                  <button
                    type="button"
                    className="ai-primary-action"
                    aria-label={submitting ? "发送中" : "发送"}
                    title={submitting ? "发送中" : "发送"}
                    disabled={
                      !conversationRequest ||
                      conversationRequest.length > 2_000 ||
                      !onSend ||
                      modelBlocked ||
                      historyBusy ||
                      submitting
                    }
                    onClick={() => void submitConversationInstruction()}
                  >
                    <ArrowUp size={18} aria-hidden="true" />
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="polish-icon-action"
                  aria-label={
                    copiedMessageId === `reader:${reader.messageId}:${reader.original}`
                      ? "已复制"
                      : reader.original
                        ? source?.kind === "generation"
                          ? "复制需求"
                          : "复制原文"
                        : "复制润色稿"
                  }
                  title={
                    copiedMessageId === `reader:${reader.messageId}:${reader.original}`
                      ? "已复制"
                      : reader.original
                        ? source?.kind === "generation"
                          ? "复制需求"
                          : "复制原文"
                        : "复制润色稿"
                  }
                  onClick={() =>
                    void copyMessage(`reader:${reader.messageId}:${reader.original}`, readerText)
                  }
                >
                  {copiedMessageId === `reader:${reader.messageId}:${reader.original}` ? (
                    <Check size={17} aria-hidden="true" />
                  ) : (
                    <Copy size={17} aria-hidden="true" />
                  )}
                </button>
              )}
            </div>
            {
              <SpatialPresence>
                {reader && copyErrors[`reader:${reader.messageId}:${reader.original}`] ? (
                  <p role="alert">{copyErrors[`reader:${reader.messageId}:${reader.original}`]}</p>
                ) : null}
              </SpatialPresence>
            }
          </fieldset>
        </div>
      ) : null}

      {!historyVisible && status === "running" && !conversationMode ? (
        <div className="assistant-side-panel__body ai-correction-running is-thinking">
          <AiTaskStatus label={runningLabel} activity={activity} />
          <button type="button" className="ai-stop-action" onClick={onCancel}>
            停止思考
          </button>
        </div>
      ) : null}

      {!historyVisible && status === "completed" && result ? (
        <div className="assistant-side-panel__body text-polish-result">
          <div>
            <span>{"generatedText" in result ? "生成结果" : "润色结果"}</span>
            <AssistantReplyBody
              text={displayText(
                "generatedText" in result ? result.generatedText : result.polishedText,
              )}
            />
          </div>
          <SpatialPresence>
            {error || copyErrors.legacy ? (
              <p role="alert" className="ai-form-error">
                {error || copyErrors.legacy}
              </p>
            ) : null}
          </SpatialPresence>
          <footer>
            <button
              type="button"
              className="polish-icon-action"
              aria-label="关闭"
              title="关闭"
              onClick={onClose}
            >
              <X size={17} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="polish-icon-action"
              aria-label={
                copiedMessageId === "legacy"
                  ? "已复制"
                  : "generatedText" in result
                    ? "复制文案"
                    : "复制润色稿"
              }
              title={
                copiedMessageId === "legacy"
                  ? "已复制"
                  : "generatedText" in result
                    ? "复制文案"
                    : "复制润色稿"
              }
              onClick={() =>
                void copyMessage(
                  "legacy",
                  "generatedText" in result ? result.generatedText : result.polishedText,
                )
              }
            >
              {copiedMessageId === "legacy" ? (
                <Check size={17} aria-hidden="true" />
              ) : (
                <Copy size={17} aria-hidden="true" />
              )}
            </button>
          </footer>
        </div>
      ) : null}
      {continuation !== null && open && !hidden ? (
        <StandardDialog
          open
          title="衔接到新对话"
          size="m"
          portal
          closeDisabled={continuationBusy}
          onCancel={() => {
            if (!continuationBusy) setContinuation(null);
          }}
          footer={
            <>
              <button
                type="button"
                disabled={continuationBusy}
                onClick={() => setContinuation(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="primary-button"
                disabled={
                  continuationBusy ||
                  !continuation.trim() ||
                  continuation.length > 2000 ||
                  status === "running"
                }
                onClick={async () => {
                  if (!conversationId || !onManageHistory) return;
                  setContinuationBusy(true);
                  setContinuationError(null);
                  try {
                    await onManageHistory("continue-new", conversationId, continuation.trim());
                    setContinuation(null);
                    setHistoryVisible(false);
                  } catch (error) {
                    setContinuationError(
                      error instanceof Error ? error.message : "衔接失败，旧对话已保留。",
                    );
                  } finally {
                    setContinuationBusy(false);
                  }
                }}
              >
                {continuationBusy ? "正在创建…" : "确认并新建"}
              </button>
            </>
          }
        >
          <p>
            旧对话完整保留。新对话仅携带以下约定{latestDraft ? "及最新稿" : ""}
            ，不会携带完整原文、全部历史或思考过程，也不会立即请求 AI。
          </p>
          <label>
            请审阅并精简要保留的约定
            <textarea
              className="polish-continuation-input"
              aria-label="衔接约定"
              value={continuation}
              disabled={continuationBusy}
              onChange={(event) => setContinuation(event.target.value)}
            />
          </label>
          <p>
            {continuation.length}/2000{" "}
            {continuation.length > 2000 ? "请精简后再继续，内容未截断。" : ""}
          </p>
          {latestDraft ? (
            <details>
              <summary>将携带的最新稿（{latestDraft.length} 字符）</summary>
              <div className="polish-carried-draft">
                <AssistantReplyBody text={displayText(latestDraft)} />
              </div>
            </details>
          ) : null}
          {continuationError ? (
            <p role="alert" className="ai-form-error">
              {continuationError}
            </p>
          ) : null}
        </StandardDialog>
      ) : null}
    </aside>
  );
}

import { AssistantReplyBody, replyPlainText } from "./assistant-reply-body";
