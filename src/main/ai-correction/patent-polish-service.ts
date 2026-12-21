import { createHash, randomUUID } from "node:crypto";
import type {
  AssistantDocument,
  AssistantDocumentTarget,
} from "../../shared/ai-correction/assistant-document.js";
import { assistantPromptText } from "../../shared/ai-correction/assistant-document.js";
import {
  resolveChatModel,
  sameRoute as sameModel,
} from "../../shared/ai-correction/assistant-model.js";
import type { AiCorrectionPhase } from "../../shared/ai-correction/contract.js";
import { mixedTextForDisplay } from "../../shared/ai-correction/mixed-content.js";
import type {
  AiCorrectionSettings,
  AiModelProfile,
  AiProviderId,
} from "../../shared/ai-correction/model.js";
import { AiModelProfileSchema, activeAiModel } from "../../shared/ai-correction/model.js";
import { textPolishHistoryCapacity } from "../../shared/ai-correction/text-polish-capacity.js";
import type {
  AssistantReplyMode,
  TextPolishConversationCancelRequest,
  TextPolishConversationEvent,
  TextPolishConversationMessage,
  TextPolishConversationModel,
  TextPolishConversationResetRequest,
  TextPolishConversationSendRequest,
  TextPolishConversationSnapshot,
  TextPolishConversationSnapshotRequest,
  TextPolishConversationSource,
  TextPolishConversationStartRequest,
  TextPolishConversationStartResult,
  TextPolishConversationSummary,
  TextPolishConversationTurnOutcome,
  TextPolishEvent,
  TextPolishStartRequest,
  TextPolishWorkspace,
  TextPolishWorkspaceRequest,
} from "../../shared/ai-correction/text-polish-contract.js";
import {
  TEXT_POLISH_MAX_TURN_COUNT,
  type TextPolishAssistantReply,
  TextPolishConversationModelSchema,
  TextPolishConversationSnapshotSchema,
} from "../../shared/ai-correction/text-polish-contract.js";
import type { CanonicalPatent } from "../../shared/patent/model.js";
import {
  exactGlobalReplacement,
  type PatentReader,
  preparePatentReading,
} from "./assistant-patent-reading.js";
import { readAssistantPatent } from "./assistant-patent-workspace.js";
import { AiRequestError } from "./https-json-client.js";
import {
  AssistantTurnFormatError,
  ContextWindowExceededError,
  IncompatibleModelError,
  IncompleteModelOutputError,
} from "./openai-compatible-provider.js";
import { buildPatentPolishSelection } from "./patent-context-builder.js";
import { PatentCorrectionServiceError } from "./patent-correction-service.js";
import {
  buildTextPolishContext,
  estimateTextPolishContextCharacters,
  splitTextPolishSummaryMessages,
  TextPolishContextError,
  type TextPolishContextPackage,
  validateTextPolishConversationSummary,
} from "./text-polish-context.js";
import type { TextPolishHistoryStore } from "./text-polish-history-store.js";
import { DEFAULT_TEXT_POLISH_REQUIREMENT } from "./text-polish-prompt.js";

const MAX_POLISH_CHARACTERS = 20_000;
const THINKING_TIMEOUT_MS = 600_000;
const MAX_CONVERSATION_REQUEST_RECEIPTS = 256;

type ConversationRequestReceipt = {
  operation: "start" | "send";
  turnId: string;
};

type ConversationState = {
  // Native event log, never part of #snapshot(), history, renderer IPC or backups.
  harnessMemory?: {
    key: string;
    data: import("../../../tools/harness-p0/bridge.mjs").HarnessCheckpoint;
  };
  historySaveFailed?: boolean;
  reasoningByTurn?: TextPolishConversationSnapshot["reasoningByTurn"];
  ownerToken: string;
  identity: {
    conversationId: string;
    patentId: string;
    sessionId: string;
    bookKind: TextPolishStartRequest["scope"]["bookKind"];
  };
  source: TextPolishConversationSource;
  model: TextPolishConversationModel;
  profileId: string;
  revision: number;
  messages: TextPolishConversationMessage[];
  latestValidDraft: string | null;
  summary: TextPolishConversationSummary | null;
  activeTurn: TextPolishConversationSnapshot["activeTurn"];
  lastTurnOutcome: TextPolishConversationTurnOutcome | null;
  controller: AbortController | null;
  requestResults: Map<string, ConversationRequestReceipt>;
};

function rememberRequest(
  conversation: ConversationState,
  clientRequestId: string,
  receipt: ConversationRequestReceipt,
): void {
  conversation.requestResults.set(clientRequestId, receipt);
  while (conversation.requestResults.size > MAX_CONVERSATION_REQUEST_RECEIPTS) {
    const oldest = conversation.requestResults.keys().next().value;
    if (oldest === undefined) return;
    conversation.requestResults.delete(oldest);
  }
}

function conversationKey(patentId: string, sessionId: string, _bookKind: string): string {
  return `${patentId}\u0000${sessionId}`;
}

type ChatProfile = AiModelProfile & TextPolishConversationModel;

function selectedProfile(
  settings: AiCorrectionSettings,
  selection?: TextPolishConversationModel,
): ChatProfile | null {
  if (!selection?.pinned) return activeAiModel(settings);
  const profile = settings.profiles.find((item) => item.profileId === selection.profileId);
  if (!profile || !AiModelProfileSchema.safeParse(profile).success) return null;
  const resolved = resolveChatModel([profile], selection);
  return resolved && { ...resolved, providerId: profile.providerId };
}

function requirePatentReadRecipient(
  approved: TextPolishConversationModel | undefined,
  recipient: TextPolishConversationModel,
  credentialRevision: number,
) {
  if ((approved?.credentialRevision ?? 0) !== credentialRevision)
    throw new PatentCorrectionServiceError("MODEL_CHANGED", "模型密钥已变化，请重新授权后发送。");
  if (!approved || !sameModel(approved, recipient))
    throw new PatentCorrectionServiceError(
      "MODEL_CHANGED",
      "本轮未授权向这个模型发送整件专利，请核对模型后再次发送。",
    );
}

function modelFromProfile(profile: ChatProfile): TextPolishConversationModel {
  return TextPolishConversationModelSchema.parse({
    ...(profile.pinned ? { pinned: true } : {}),
    ...(profile.reasoningEffort ? { reasoningEffort: profile.reasoningEffort } : {}),
    profileId: profile.profileId,
    providerId: profile.providerId,
    displayName: profile.displayName,
    baseUrl: profile.baseUrl,
    model: profile.model,
  });
}

type Provider = {
  polish(input: {
    providerId: AiProviderId;
    baseUrl: string;
    model: string;
    apiKey: string;
    timeoutMs: number;
    thinkingEnabled: boolean;
    signal: AbortSignal;
    mode: "selection" | "generation";
    selectedText?: string;
    requirement: string;
    onPhase?(phase: AiCorrectionPhase): void;
    onReasoningDelta?(delta: string): void;
  }): Promise<string>;
  converseTextPolish?(input: {
    reasoningEffort?: TextPolishConversationModel["reasoningEffort"];
    document?: AssistantDocument;
    readDocument?: PatentReader;
    providerId: AiProviderId;
    baseUrl: string;
    model: string;
    apiKey: string;
    timeoutMs: number;
    thinkingEnabled: boolean;
    signal: AbortSignal;
    source: TextPolishConversationSource;
    messages: readonly TextPolishConversationMessage[];
    summary: TextPolishConversationSummary | null;
    latestValidDraft: string | null;
    instruction: string;
    patentNotes?: string;
    referenceText?: string;
    replyMode?: AssistantReplyMode;
    maxUploadCharacters?: number;
    onPhase?(phase: AiCorrectionPhase): void;
    onReasoningDelta?(delta: string): void;
  }): Promise<
    import("../../shared/ai-correction/text-polish-contract.js").TextPolishAssistantReply
  >;
  summarizeTextPolishConversation?(input: {
    reasoningEffort?: TextPolishConversationModel["reasoningEffort"];
    providerId: AiProviderId;
    baseUrl: string;
    model: string;
    apiKey: string;
    timeoutMs: number;
    thinkingEnabled: boolean;
    signal: AbortSignal;
    messages: readonly TextPolishConversationMessage[];
    coveredThroughMessageId: string | null;
    previousSummary?: TextPolishConversationSummary | null;
    maxSummaryUpload?: number;
    onPhase?(phase: AiCorrectionPhase): void;
    onReasoningDelta?(delta: string): void;
  }): Promise<{
    coveredThroughMessageId: string | null;
    items: TextPolishConversationSummary["items"];
  }>;
};

type Vault = {
  readonly credentialRevision?: number;
  hasApiKey(profileId: string): Promise<boolean>;
  withApiKey<T>(profileId: string, use: (apiKey: string) => Promise<T>): Promise<T>;
};

export class PatentPolishService {
  readonly #jobs = new Map<
    string,
    {
      sessionId: string;
      bookKind: TextPolishStartRequest["scope"]["bookKind"];
      controller: AbortController;
    }
  >();
  readonly #conversations = new Map<string, ConversationState>();
  // Viewing a different conversation must not dispose its background task.
  readonly #liveConversations = new Map<string, ConversationState>();
  readonly #pendingSaves = new Map<ConversationState, Promise<void>>();
  readonly #closing = new WeakSet<ConversationState>();

  constructor(
    private readonly dependencies: {
      history?: TextPolishHistoryStore;
      harness?: ReturnType<typeof import("./harness-preview.js").createHarnessPreview>;
      readSettings(): Promise<AiCorrectionSettings>;
      vault: Vault;
      patents: { requireActiveReadSession(sessionId: string, patentId: string): CanonicalPatent };
      provider: Provider;
      emit(event: TextPolishEvent | TextPolishConversationEvent, ownerToken?: string): void;
    },
  ) {}

  async workspace(
    ownerToken: string,
    request: TextPolishWorkspaceRequest,
  ): Promise<TextPolishWorkspace> {
    this.dependencies.patents.requireActiveReadSession(request.sessionId, request.patentId);
    const store = this.dependencies.history;
    if (!store) throw new Error("小栈AI助手历史保存尚未接入。");
    if (request.action === "extract-docx" && request.docx) {
      const { extractAssistantDocx } = await import("./assistant-docx.js");
      const referenceText = await extractAssistantDocx(request.docx);
      this.dependencies.patents.requireActiveReadSession(request.sessionId, request.patentId);
      return { snapshot: null, draft: { text: "", presets: [], referenceText }, history: [] };
    }
    if (request.action === "extract-docx") throw Error("请选择参考文件。");
    if (request.action === "preferences") {
      return {
        snapshot: null,
        draft: { text: "", presets: [] },
        history: [],
        patentNotes: store.preferences(request.patentId, request).patentNotes,
      };
    }
    if (request.action !== "draft" && request.action !== "stop") {
      await store.waitForDraftWrites(request.patentId);
      this.dependencies.patents.requireActiveReadSession(request.sessionId, request.patentId);
    }
    let listedHistory =
      request.action === "draft" ||
      request.action === "stop" ||
      ((request.action === "open" || request.action === "load") && request.includeHistory === false)
        ? []
        : await store.list(
            request.patentId,
            request.action === "search" ? request.query : undefined,
          );
    const pendingSaves = this.#waitForSaves(request.patentId);
    if (pendingSaves && request.action !== "stop" && request.action !== "draft") await pendingSaves;
    this.dependencies.patents.requireActiveReadSession(request.sessionId, request.patentId);
    const history = (): TextPolishWorkspace["history"] =>
      listedHistory.map((item) => {
        const live = this.#liveConversations.get(item.conversationId);
        return live
          ? {
              ...item,
              status: live.activeTurn ? "running" : (live.lastTurnOutcome?.status ?? "idle"),
            }
          : item;
      });
    const key = conversationKey(request.patentId, request.sessionId, "");
    let current = this.#conversations.get(key);
    const unavailableHistory: TextPolishWorkspace["history"] = [];
    if (current && current.ownerToken !== ownerToken)
      throw new PatentCorrectionServiceError("NOT_FOUND", "当前对话不属于此窗口。");
    if (request.action === "search")
      return {
        snapshot: null,
        draft: { text: "", presets: [] },
        history: history().filter(
          (item) => (item.folder ?? "active") === (request.searchFolder ?? "active"),
        ),
      };
    const moving =
      request.action === "archive" ||
      request.action === "trash" ||
      request.action === "restore" ||
      request.action === "purge";
    if (moving || ["draft", "recover", "rename", "stop", "continue-new"].includes(request.action)) {
      // Recovery also touches the shared active pointer. Check ownership before
      // saving drafts or moving unreadable files, not only when opening afterwards.
      for (const live of this.#liveConversations.values()) {
        if (
          live.identity.patentId === request.patentId &&
          (request.action === "recover" ||
            live.identity.conversationId === request.conversationId) &&
          (live.ownerToken !== ownerToken || live.identity.sessionId !== request.sessionId)
        )
          throw new PatentCorrectionServiceError("NOT_FOUND", "当前对话不属于此窗口或专利。");
      }
    }
    if (moving || ["rename", "stop", "continue-new"].includes(request.action)) {
      const id = request.conversationId;
      if (!id) throw new Error("请选择对话。");
      const live = this.#liveConversations.get(id);
      if (
        live &&
        (live.ownerToken !== ownerToken ||
          live.identity.patentId !== request.patentId ||
          live.identity.sessionId !== request.sessionId)
      )
        throw new PatentCorrectionServiceError("NOT_FOUND", "当前对话不属于此窗口或专利。");
      const saved = live ? this.#snapshot(live) : store.snapshot(request.patentId, id);
      if (!saved) throw new Error("未找到历史对话。");
      // Prepare fallible response reads before changing persistent history.
      const responseDraft =
        request.action === "continue-new" || request.action === "stop"
          ? { text: "", presets: [] }
          : store.draft(
              request.patentId,
              moving && current?.identity.conversationId === id
                ? null
                : (current?.identity.conversationId ?? null),
            );
      if (request.action === "stop") {
        if (live?.activeTurn)
          this.cancelConversation(ownerToken, {
            identity: live.identity,
            turnId: live.activeTurn.turnId,
          });
      } else {
        if (live?.activeTurn)
          throw new PatentCorrectionServiceError("BUSY", "请先停止思考，再管理此对话。");
        if (request.action === "rename") {
          if (!request.title) throw new Error("请输入对话名称。");
          const title = request.title;
          store.rename(request.patentId, id, title);
          listedHistory = listedHistory.map((item) =>
            item.conversationId === id ? { ...item, title } : item,
          );
        } else if (moving) {
          if (live?.historySaveFailed) this.#save(live);
          if (request.action === "purge") {
            if (store.folder(request.patentId, id) !== "trash")
              throw new Error("只能永久删除回收站中的对话。");
            store.remove(request.patentId, id);
            listedHistory = listedHistory.filter((item) => item.conversationId !== id);
          } else if (
            request.action === "archive" ||
            request.action === "trash" ||
            request.action === "restore"
          ) {
            const folder = store.move(request.patentId, id, request.action);
            listedHistory = listedHistory.map((item) =>
              item.conversationId === id ? { ...item, folder } : item,
            );
          }
          this.#liveConversations.delete(id);
          if (current?.identity.conversationId === id) {
            this.#conversations.delete(key);
            current = undefined;
          }
        } else {
          if (
            !current ||
            current.identity.conversationId !== id ||
            current.revision !== request.expectedConversationRevision
          )
            throw new PatentCorrectionServiceError(
              "REVISION_CONFLICT",
              "对话状态已变化，请重新确认衔接内容。",
            );
          if (!request.continuation?.trim()) throw new Error("请填写需要携带的约定。");
          const next: ConversationState = {
            ownerToken,
            identity: { ...current.identity, conversationId: randomUUID() },
            source: {
              kind: "generation",
              requirement: request.continuation,
              bookKind: current.identity.bookKind,
            },
            model: current.model,
            profileId: current.profileId,
            revision: 0,
            messages: [],
            latestValidDraft:
              current.latestValidDraft &&
              current.source.kind === "selection" &&
              current.source.anchor.formatVersion === 2
                ? mixedTextForDisplay(current.latestValidDraft)
                : current.latestValidDraft,
            summary: null,
            activeTurn: null,
            lastTurnOutcome: null,
            controller: null,
            requestResults: new Map(),
          };
          this.#save(next);
          store.rename(request.patentId, next.identity.conversationId, "衔接对话");
          store.activate(request.patentId, next.identity.conversationId);
          this.#liveConversations.set(next.identity.conversationId, next);
          this.#conversations.set(key, next);
          current = next;
          listedHistory.unshift({
            conversationId: next.identity.conversationId,
            title: "衔接对话",
            updatedAt: new Date().toISOString(),
            status: "idle",
          });
        }
      }
      return {
        snapshot: current ? this.#snapshot(current) : null,
        draft: responseDraft,
        history: history(),
      };
    }
    if (request.action === "recover") {
      if (
        current?.activeTurn ||
        (request.conversationId && this.#liveConversations.get(request.conversationId)?.activeTurn)
      )
        throw new PatentCorrectionServiceError("BUSY", "请先停止思考，再恢复历史状态。");
      store.recoverState(
        request.patentId,
        request.conversationId ?? current?.identity.conversationId,
      );
    }
    if (request.action === "change-model") {
      const selected = current;
      if (!selected || selected.identity.conversationId !== request.conversationId)
        throw new PatentCorrectionServiceError("NOT_FOUND", "请先打开需要继续的历史对话。");
      if (selected.activeTurn)
        throw new PatentCorrectionServiceError("BUSY", "请先停止思考，再切换模型配置。");
      if (selected.revision !== request.expectedConversationRevision)
        throw new PatentCorrectionServiceError("REVISION_CONFLICT", "对话状态已更新，请重新确认。");
      const profile = selectedProfile(await this.dependencies.readSettings(), request.targetModel);
      if (!profile || !request.targetModel || !sameModel(request.targetModel, profile))
        throw new PatentCorrectionServiceError(
          "MODEL_CHANGED",
          "模型配置再次变化，请重新确认当前配置。",
        );
      if (profile.providerId !== "deepseek")
        throw new PatentCorrectionServiceError(
          "AI_PROVIDER_UNAVAILABLE",
          "当前仅支持切换到 DeepSeek 配置继续对话。",
        );
      if (!(await this.dependencies.vault.hasApiKey(profile.profileId)))
        throw new PatentCorrectionServiceError("AI_CREDENTIAL_UNAVAILABLE", "请先配置 API Key。");
      // Awaiting credentials/settings must not let a concurrent send or switch bypass the guard.
      const latest = selectedProfile(await this.dependencies.readSettings(), request.targetModel);
      if (
        current !== this.#conversations.get(key) ||
        selected.activeTurn ||
        this.#pendingSaves.has(selected) ||
        selected.revision !== request.expectedConversationRevision
      )
        throw new PatentCorrectionServiceError("REVISION_CONFLICT", "对话状态已更新，请重新确认。");
      if (!latest || !sameModel(request.targetModel, latest))
        throw new PatentCorrectionServiceError(
          "MODEL_CHANGED",
          "模型配置再次变化，请重新确认当前配置。",
        );
      const previous = {
        model: selected.model,
        profileId: selected.profileId,
        revision: selected.revision,
      };
      // Prepare response data before committing the model, so a read failure cannot
      // leave the caller on an old revision after the model has already changed.
      const draft = store.draft(request.patentId, selected.identity.conversationId);
      const entries = history();
      selected.model = modelFromProfile(latest);
      selected.profileId = latest.profileId;
      delete selected.harnessMemory;
      selected.revision++;
      try {
        this.#save(selected);
      } catch (error) {
        Object.assign(selected, previous);
        throw error;
      }
      return { snapshot: this.#snapshot(selected), draft, history: entries };
    }
    if (request.action === "draft") {
      if (!request.draft) throw new Error("缺少输入草稿。");
      await store.saveDraftAsync(request.patentId, request.conversationId, request.draft, true);
      return { snapshot: null, draft: request.draft, history: [] };
    } else {
      let id =
        request.action === "open"
          ? request.conversationId
          : (current?.identity.conversationId ?? store.active(request.patentId));
      if (id !== current?.identity.conversationId) {
        if (current?.historySaveFailed) this.#save(current);
        const live = id ? this.#liveConversations.get(id) : undefined;
        if (
          live &&
          (live.ownerToken !== ownerToken ||
            live.identity.patentId !== request.patentId ||
            live.identity.sessionId !== request.sessionId)
        )
          throw new PatentCorrectionServiceError("NOT_FOUND", "当前对话不属于此窗口或专利。");
        let saved: TextPolishConversationSnapshot | null = null;
        if (id) {
          try {
            saved = live ? this.#snapshot(live) : store.snapshot(request.patentId, id);
            if (saved && store.folder(request.patentId, id)) {
              if (request.action === "open") throw new Error("请先恢复对话。");
              id = null;
              saved = null;
            }
          } catch (error) {
            if (request.action === "open") throw error;
            // Keep damaged records untouched; loading the workspace can still offer a new dialogue.
            id = null;
            saved = null;
          }
        }
        if (id && !saved) {
          if (request.action === "open") throw new Error("未找到历史对话，原记录未作更改。");
          unavailableHistory.push({
            conversationId: id,
            title: "无法读取的历史对话",
            updatedAt: "",
            error: "上次活动对话的记录文件缺失，其他记录未作更改。",
          });
          id = null;
        }
        // Validate recoverable state before replacing the currently visible conversation.
        store.active(request.patentId);
        const draft = store.draft(request.patentId, id);
        const entries = [...history(), ...unavailableHistory];
        let next: ConversationState | undefined = live;
        if (saved && !live) {
          next = {
            ownerToken,
            identity: {
              conversationId: saved.conversationId,
              patentId: request.patentId,
              sessionId: request.sessionId,
              bookKind: saved.bookKind,
            },
            source: saved.source,
            model: saved.model,
            profileId: saved.model.profileId,
            revision: saved.conversationRevision + (saved.activeTurn ? 1 : 0),
            messages: saved.messages,
            latestValidDraft: saved.latestValidDraft,
            summary: saved.summary,
            activeTurn: null,
            lastTurnOutcome: saved.activeTurn
              ? { status: "cancelled", turnId: saved.activeTurn.turnId }
              : saved.lastTurnOutcome,
            reasoningByTurn: saved.reasoningByTurn,
            controller: null,
            requestResults: new Map(),
          };
        }
        const snapshot = next ? this.#snapshot(next) : null;
        // Commit the active pointer only after all response data is readable.
        // Failed reads/writes must leave both the renderer and main on the old conversation.
        store.activate(request.patentId, id);
        if (next) {
          this.#conversations.set(key, next);
          this.#liveConversations.set(next.identity.conversationId, next);
        } else this.#conversations.delete(key);
        return { snapshot, draft, history: entries };
      }
    }
    const activeId = current?.identity.conversationId ?? null;
    return {
      snapshot: current ? this.#snapshot(current) : null,
      draft: store.draft(request.patentId, activeId),
      history: [...history(), ...unavailableHistory],
    };
  }

  #save(conversation: ConversationState) {
    try {
      this.dependencies.history?.save(this.#snapshot(conversation));
      conversation.historySaveFailed = false;
    } catch (error) {
      conversation.historySaveFailed = true;
      throw error;
    }
  }

  #waitForSaves(patentId: string, conversationId?: string): Promise<void> | undefined {
    const pending = [...this.#pendingSaves].filter(
      ([{ identity }]) =>
        identity.patentId === patentId &&
        (!conversationId || identity.conversationId === conversationId),
    );
    if (pending.length)
      return Promise.allSettled(pending.map(([, write]) => write)).then(() =>
        this.#waitForSaves(patentId, conversationId),
      );
  }

  async #persist(
    conversation: ConversationState,
    snapshot = this.#snapshot(conversation),
  ): Promise<void> {
    const store = this.dependencies.history;
    if (!store) return;
    const before = this.#pendingSaves.get(conversation);
    const write = (before?.catch(() => {}) ?? Promise.resolve())
      .then(() => store.saveAsync(snapshot))
      .then(
        () => {
          conversation.historySaveFailed = false;
        },
        (error: unknown) => {
          conversation.historySaveFailed = true;
          throw error;
        },
      )
      .finally(() => {
        if (this.#pendingSaves.get(conversation) === write) this.#pendingSaves.delete(conversation);
      });
    this.#pendingSaves.set(conversation, write);
    await write;
  }

  #releaseConversation(conversation: ConversationState) {
    const turn = conversation.activeTurn;
    conversation.controller?.abort();
    if (turn) {
      conversation.activeTurn = null;
      conversation.lastTurnOutcome = { status: "cancelled", turnId: turn.turnId };
      conversation.revision += 1;
    }
    if (turn || conversation.historySaveFailed) this.#save(conversation);
  }

  async startConversation(
    ownerToken: string,
    request: TextPolishConversationStartRequest,
  ): Promise<TextPolishConversationStartResult> {
    const settings = await this.dependencies.readSettings();
    const profile = await this.#requireProfile(settings, null, true, request.authorizedModel);
    if (request.document)
      requirePatentReadRecipient(
        request.authorizedModel,
        profile,
        this.dependencies.vault.credentialRevision ?? 0,
      );
    const pending = this.#waitForSaves(request.patentId);
    if (pending) await pending;
    const key = conversationKey(request.patentId, request.sessionId, request.scope.bookKind);
    // A delayed start acknowledgement may be retried after the user switches chats.
    const accepted = [...this.#liveConversations.values()].find(
      (item) =>
        item.ownerToken === ownerToken &&
        item.identity.patentId === request.patentId &&
        item.identity.sessionId === request.sessionId &&
        item.requestResults.get(request.clientRequestId)?.operation === "start",
    );
    const receipt = accepted?.requestResults.get(request.clientRequestId);
    if (accepted && receipt)
      return {
        conversationId: accepted.identity.conversationId,
        turnId: receipt.turnId,
        snapshot: this.#snapshot(accepted),
      };
    const existing = this.#conversations.get(key);
    if (existing) {
      if (existing.ownerToken !== ownerToken) {
        throw new PatentCorrectionServiceError("NOT_FOUND", "未找到当前专利书册的连续对话。\n");
      }
      const previous = existing.requestResults.get(request.clientRequestId);
      if (previous?.operation === "start") {
        return {
          conversationId: existing.identity.conversationId,
          turnId: previous.turnId,
          snapshot: structuredClone(this.#snapshot(existing)),
        };
      }
      throw new PatentCorrectionServiceError("CONVERSATION_EXISTS", "当前专利已经有连续对话。\n");
    }
    const patent = this.dependencies.patents.requireActiveReadSession(
      request.sessionId,
      request.patentId,
    );
    if (patent.revision !== request.expectedPatentRevision) {
      throw new PatentCorrectionServiceError(
        "REVISION_CONFLICT",
        "专利内容已变化，请重新选择后开始连续对话。",
      );
    }
    const instruction = request.instruction.trim() || DEFAULT_TEXT_POLISH_REQUIREMENT;
    const source: TextPolishConversationSource =
      request.scope.kind === "selection"
        ? (() => {
            const selection = buildPatentPolishSelection(
              patent,
              request.scope,
              Math.min(settings.maxUploadCharacters, MAX_POLISH_CHARACTERS),
            );
            return {
              kind: "selection",
              anchor: {
                bookKind: request.scope.bookKind,
                blocks: selection.blocks,
                ...(selection.formatVersion ? { formatVersion: selection.formatVersion } : {}),
                originalText: selection.text,
                originalTextHash: createHash("sha256").update(selection.text).digest("hex"),
              },
            };
          })()
        : { kind: "generation", requirement: instruction, bookKind: request.scope.bookKind };
    const conversation: ConversationState = {
      ownerToken,
      identity: {
        conversationId: randomUUID(),
        patentId: request.patentId,
        sessionId: request.sessionId,
        bookKind: request.scope.bookKind,
      },
      source,
      model: modelFromProfile(profile),
      profileId: profile.profileId,
      revision: 0,
      messages: [],
      latestValidDraft: null,
      summary: null,
      activeTurn: null,
      lastTurnOutcome: null,
      controller: null,
      requestResults: new Map(),
    };
    this.#conversations.set(key, conversation);
    this.#liveConversations.set(conversation.identity.conversationId, conversation);
    let turnId: string;
    try {
      turnId = await this.#appendUserTurn(
        conversation,
        request.clientRequestId,
        instruction,
        undefined,
        request.referenceText,
        request.replyMode,
        request.document,
        request.patentNotes,
      );
    } catch (error) {
      this.#conversations.delete(key);
      this.#liveConversations.delete(conversation.identity.conversationId);
      throw error;
    }
    const snapshot = this.#snapshot(conversation);
    const result = { conversationId: conversation.identity.conversationId, turnId, snapshot };
    rememberRequest(conversation, request.clientRequestId, { operation: "start", turnId });
    if (!this.#closing.has(conversation))
      void this.#runConversationTurn(
        conversation,
        turnId,
        instruction,
        request.document ? request.authorizedModel : undefined,
      );
    return structuredClone(result);
  }

  async sendConversation(
    ownerToken: string,
    request: TextPolishConversationSendRequest,
  ): Promise<{ snapshot: TextPolishConversationSnapshot }> {
    const pending = this.#waitForSaves(request.identity.patentId, request.identity.conversationId);
    if (pending) await pending;
    const conversation = this.#requireConversation(ownerToken, request.identity);
    const readsPatent =
      request.kind === "new"
        ? request.document
        : conversation.messages.some(
            (m) => m.role === "user" && m.turnId === request.turnId && m.document,
          );
    if (readsPatent)
      requirePatentReadRecipient(
        request.authorizedModel,
        conversation.model,
        this.dependencies.vault.credentialRevision ?? 0,
      );
    const previous = conversation.requestResults.get(request.clientRequestId);
    if (previous?.operation === "send") {
      return { snapshot: structuredClone(this.#snapshot(conversation)) };
    }
    if (conversation.activeTurn) {
      throw new PatentCorrectionServiceError("BUSY", "当前对话仍在等待 AI 回复。请先停止本轮。\n");
    }
    if (conversation.revision !== request.expectedConversationRevision) {
      throw new PatentCorrectionServiceError(
        "REVISION_CONFLICT",
        "对话状态已更新，请刷新当前对话后重试。",
      );
    }
    let turnId: string;
    let instruction: string;
    if (
      !textPolishHistoryCapacity(
        conversation.messages,
        conversation.latestValidDraft ?? "",
        request.kind === "new"
          ? request.instruction + (request.referenceText ?? "") + (request.patentNotes ?? "")
          : "",
      ).canSend
    ) {
      throw new PatentCorrectionServiceError(
        "CONTEXT_CAPACITY_EXCEEDED",
        "对话历史容量不足以保存下一轮完整回复，请携带约定开启新对话。已有内容已保留。",
      );
    }
    if (request.kind === "new") {
      instruction = request.instruction.trim();
      const userTurns = conversation.messages.filter((message) => message.role === "user").length;
      if (userTurns >= TEXT_POLISH_MAX_TURN_COUNT) {
        throw new PatentCorrectionServiceError(
          "CONTEXT_CAPACITY_EXCEEDED",
          "对话已达到 100 轮上限，请新建对话。",
        );
      }
      turnId = randomUUID();
      await this.#appendUserTurn(
        conversation,
        request.clientRequestId,
        instruction,
        turnId,
        request.referenceText,
        request.replyMode,
        request.document,
        request.patentNotes,
      );
    } else {
      const userMessage = conversation.messages.find(
        (message): message is Extract<TextPolishConversationMessage, { role: "user" }> =>
          message.role === "user" && message.turnId === request.turnId,
      );
      if (
        !userMessage ||
        conversation.messages.some(
          (message) => message.role === "assistant" && message.turnId === request.turnId,
        )
      ) {
        throw new PatentCorrectionServiceError("INVALID_REQUEST", "只能重试未完成的对话轮次。\n");
      }
      turnId = request.turnId;
      instruction = userMessage.text;
      const previousReasoning = conversation.reasoningByTurn;
      const previousOutcome = conversation.lastTurnOutcome;
      conversation.controller = new AbortController();
      conversation.reasoningByTurn = {
        ...conversation.reasoningByTurn,
        [turnId]: { text: "", truncated: false },
      };
      conversation.activeTurn = {
        turnId,
        clientRequestId: request.clientRequestId,
        instruction,
        status: "preparing",
      };
      conversation.lastTurnOutcome = null;
      conversation.revision += 1;
      try {
        await this.#persist(conversation);
      } catch (error) {
        conversation.reasoningByTurn = previousReasoning;
        conversation.activeTurn = null;
        conversation.controller = null;
        conversation.lastTurnOutcome = previousOutcome;
        conversation.revision -= 1;
        throw error;
      }
    }
    const snapshot = this.#snapshot(conversation);
    const result = { snapshot };
    rememberRequest(conversation, request.clientRequestId, { operation: "send", turnId });
    if (!this.#closing.has(conversation))
      void this.#runConversationTurn(
        conversation,
        turnId,
        instruction,
        readsPatent ? request.authorizedModel : undefined,
      );
    return structuredClone(result);
  }

  cancelConversation(ownerToken: string, request: TextPolishConversationCancelRequest): boolean {
    const conversation = this.#requireConversation(ownerToken, request.identity);
    if (!conversation.activeTurn || conversation.activeTurn.turnId !== request.turnId) return false;
    conversation.controller?.abort();
    return true;
  }

  async resetConversation(
    ownerToken: string,
    request: TextPolishConversationResetRequest,
  ): Promise<{ snapshot: TextPolishConversationSnapshot }> {
    const pending = this.#waitForSaves(request.identity.patentId);
    if (pending) await pending;
    const conversation = this.#requireConversation(ownerToken, request.identity);
    const key = conversationKey(
      conversation.identity.patentId,
      conversation.identity.sessionId,
      "",
    );
    // New chat only changes the viewing pointer; streaming revisions need not match.
    if (this.#conversations.get(key) !== conversation) {
      throw new PatentCorrectionServiceError(
        "REVISION_CONFLICT",
        "对话状态已更新，请刷新后重试。\n",
      );
    }
    const snapshot = this.#snapshot(conversation);
    this.#save(conversation);
    this.dependencies.history?.activate(conversation.identity.patentId, null);
    this.#conversations.delete(
      conversationKey(
        conversation.identity.patentId,
        conversation.identity.sessionId,
        conversation.identity.bookKind,
      ),
    );
    return { snapshot };
  }

  async snapshotConversation(
    ownerToken: string,
    request: TextPolishConversationSnapshotRequest,
  ): Promise<TextPolishConversationSnapshot> {
    const pending = this.#waitForSaves(request.patentId, request.conversationId);
    if (pending) await pending;
    const conversation = request.conversationId
      ? this.#liveConversations.get(request.conversationId)
      : this.#conversations.get(
          conversationKey(request.patentId, request.sessionId, request.bookKind),
        );
    if (
      !conversation ||
      conversation.ownerToken !== ownerToken ||
      conversation.identity.patentId !== request.patentId ||
      conversation.identity.sessionId !== request.sessionId
    ) {
      throw new PatentCorrectionServiceError("NOT_FOUND", "未找到当前专利书册的连续对话。\n");
    }
    return this.#snapshot(conversation);
  }

  assertReadyForDataTransfer(): void {
    if (
      this.#jobs.size > 0 ||
      this.#pendingSaves.size > 0 ||
      [...this.#liveConversations.values()].some((item) => item.activeTurn)
    ) {
      throw new PatentCorrectionServiceError(
        "BUSY",
        "小栈AI助手正在思考，请等待完成或停止思考后再迁移数据。",
      );
    }
    for (const conversation of this.#liveConversations.values()) {
      if (conversation.historySaveFailed) this.#save(conversation);
    }
  }

  async releaseSession(sessionId: string, patentId?: string): Promise<void> {
    const targets = [...this.#liveConversations].filter(
      ([, state]) =>
        state.identity.sessionId === sessionId &&
        (!patentId || state.identity.patentId === patentId),
    );
    for (const [, state] of targets) {
      this.#closing.add(state);
      state.controller?.abort();
    }
    const pending = targets.flatMap(([, state]) => {
      const write = this.#pendingSaves.get(state);
      return write ? [write] : [];
    });
    if (pending.length) await Promise.allSettled(pending);
    for (const [id, conversation] of this.#liveConversations) {
      if (
        conversation.identity.sessionId === sessionId &&
        (!patentId || conversation.identity.patentId === patentId)
      ) {
        this.#releaseConversation(conversation);
        this.#liveConversations.delete(id);
        this.#conversations.delete(conversationKey(conversation.identity.patentId, sessionId, ""));
      }
    }
  }

  async releaseOwner(ownerToken: string): Promise<void> {
    const targets = [...this.#liveConversations.values()].filter(
      (state) => state.ownerToken === ownerToken,
    );
    for (const state of targets) {
      this.#closing.add(state);
      state.controller?.abort();
    }
    const pending = targets.flatMap((state) => {
      const write = this.#pendingSaves.get(state);
      return write ? [write] : [];
    });
    if (pending.length) await Promise.allSettled(pending);
    for (const [id, conversation] of this.#liveConversations) {
      if (conversation.ownerToken === ownerToken) {
        try {
          this.#releaseConversation(conversation);
        } catch {
          console.warn("小栈AI助手关闭时保存失败，已保留上次成功保存的记录。");
        }
        this.#liveConversations.delete(id);
        this.#conversations.delete(
          conversationKey(conversation.identity.patentId, conversation.identity.sessionId, ""),
        );
      }
    }
  }

  #requireConversation(
    ownerToken: string,
    identity: TextPolishConversationSendRequest["identity"],
  ): ConversationState {
    const conversation = this.#liveConversations.get(identity.conversationId);
    if (
      !conversation ||
      this.#closing.has(conversation) ||
      conversation.ownerToken !== ownerToken ||
      conversation.identity.patentId !== identity.patentId ||
      conversation.identity.sessionId !== identity.sessionId ||
      conversation.identity.conversationId !== identity.conversationId
    ) {
      throw new PatentCorrectionServiceError("NOT_FOUND", "未找到当前专利书册的连续对话。\n");
    }
    return conversation;
  }

  async #requireProfile(
    settings: AiCorrectionSettings,
    conversation: ConversationState | null,
    starting: boolean,
    selection = conversation?.model,
  ): Promise<ChatProfile> {
    const profile = selection?.pinned
      ? selectedProfile(settings, selection)
      : conversation
        ? (settings.profiles.find((candidate) => candidate.profileId === conversation.profileId) ??
          null)
        : activeAiModel(settings);
    if (selection?.pinned && !profile)
      throw new PatentCorrectionServiceError(
        "MODEL_CHANGED",
        "所选模型或推理强度已不可用，请重新选择。",
      );
    if (!profile || (!selection?.pinned && !AiModelProfileSchema.safeParse(profile).success)) {
      throw new PatentCorrectionServiceError(
        starting ? "AI_DISABLED" : "MODEL_CHANGED",
        starting
          ? "请先选择用于小栈AI助手的模型。"
          : "当前模型配置已变化，请在面板确认使用新配置继续对话。",
      );
    }
    if (conversation && !sameModel(conversation.model, profile)) {
      throw new PatentCorrectionServiceError(
        "MODEL_CHANGED",
        "当前模型配置已变化，请在面板确认使用新配置继续对话。",
      );
    }
    if (
      profile.providerId !== "ollama" &&
      !(await this.dependencies.vault.hasApiKey(profile.profileId))
    ) {
      throw new PatentCorrectionServiceError("AI_CREDENTIAL_UNAVAILABLE", "请先配置 API Key。\n");
    }
    return profile;
  }

  async #appendUserTurn(
    conversation: ConversationState,
    clientRequestId: string,
    instruction: string,
    requestedTurnId: string = randomUUID(),
    referenceText?: string,
    replyMode?: AssistantReplyMode,
    document?: AssistantDocumentTarget,
    patentNotes?: string,
  ): Promise<string> {
    const message: TextPolishConversationMessage = {
      role: "user",
      messageId: randomUUID(),
      turnId: requestedTurnId,
      text: instruction,
      ...(patentNotes ? { patentNotes } : {}),
      ...(document ? { document } : {}),
      ...(replyMode ? { replyMode } : {}),
      ...(referenceText ? { referenceText } : {}),
    };
    const previousMessages = conversation.messages;
    const previousActiveTurn = conversation.activeTurn;
    const previousLastTurnOutcome = conversation.lastTurnOutcome;
    const previousController = conversation.controller;
    conversation.messages = [...previousMessages, message];
    conversation.activeTurn = {
      turnId: requestedTurnId,
      clientRequestId,
      instruction,
      status: "preparing",
    };
    conversation.lastTurnOutcome = null;
    conversation.controller = new AbortController();
    conversation.revision += 1;
    const store = this.dependencies.history;
    let previousActiveId: string | null = null;
    let activationChanged = false;
    try {
      const snapshot = this.#snapshot(conversation);
      if (
        store &&
        this.#conversations.get(
          conversationKey(conversation.identity.patentId, conversation.identity.sessionId, ""),
        ) === conversation
      ) {
        previousActiveId = store.active(conversation.identity.patentId);
        if (previousActiveId !== conversation.identity.conversationId) {
          // Fail before storing a running turn when the viewing pointer cannot be written.
          store.activate(conversation.identity.patentId, conversation.identity.conversationId);
          activationChanged = true;
        }
      }
      await this.#persist(conversation, snapshot);
    } catch (error) {
      conversation.messages = previousMessages;
      conversation.activeTurn = previousActiveTurn;
      conversation.lastTurnOutcome = previousLastTurnOutcome;
      conversation.controller = previousController;
      conversation.revision -= 1;
      if (activationChanged) {
        try {
          store?.activate(conversation.identity.patentId, previousActiveId);
        } catch {
          // No AI request has started. The missing-history recovery path handles this pointer.
          throw new Error(
            "新对话保存失败，活动记录未能恢复。请检查磁盘空间与目录权限后重新打开专利。",
            { cause: error },
          );
        }
      }
      if (error instanceof Error && /上限|超过/iu.test(error.message)) {
        throw new PatentCorrectionServiceError(
          "CONTEXT_CAPACITY_EXCEEDED",
          "对话内容已达到内存上限，请新建对话。\n",
        );
      }
      throw error;
    }
    this.#emitConversation({
      type: "message",
      conversationId: conversation.identity.conversationId,
      conversationRevision: conversation.revision,
      message,
    });
    return requestedTurnId;
  }

  #snapshot(conversation: ConversationState): TextPolishConversationSnapshot {
    return TextPolishConversationSnapshotSchema.parse({
      conversationId: conversation.identity.conversationId,
      patentId: conversation.identity.patentId,
      sessionId: conversation.identity.sessionId,
      bookKind: conversation.identity.bookKind,
      conversationRevision: conversation.revision,
      source: conversation.source,
      model: conversation.model,
      messages: conversation.messages,
      latestValidDraft: conversation.latestValidDraft,
      summary: conversation.summary,
      activeTurn: conversation.activeTurn,
      lastTurnOutcome: conversation.lastTurnOutcome,
      ...(conversation.reasoningByTurn ? { reasoningByTurn: conversation.reasoningByTurn } : {}),
    });
  }

  #emitConversation(event: TextPolishConversationEvent): void {
    const conversation = this.#liveConversations.get(event.conversationId);
    this.dependencies.emit(event, conversation?.ownerToken ?? "");
  }

  #emitPhase(
    conversation: ConversationState,
    turnId: string,
    phase: AiCorrectionPhase,
    summaryBatch?: number,
    activity?: string,
  ): void {
    if (!conversation.activeTurn || conversation.activeTurn.turnId !== turnId) return;
    const { summaryBatch: _previousBatch, ...activeTurn } = conversation.activeTurn;
    conversation.activeTurn = {
      ...activeTurn,
      ...(phase === "summarizing" && summaryBatch ? { summaryBatch } : {}),
      status:
        phase === "summarizing" ? "summarizing" : phase === "preparing" ? "preparing" : "running",
    };
    conversation.revision += 1;
    this.#emitConversation({
      type: "phase",
      conversationId: conversation.identity.conversationId,
      conversationRevision: conversation.revision,
      turnId,
      phase,
      ...(activity ? { activity } : {}),
      ...(phase === "summarizing" && summaryBatch ? { summaryBatch } : {}),
    });
  }

  #emitReasoning(conversation: ConversationState, turnId: string, delta: string): void {
    if (!conversation.activeTurn || conversation.activeTurn.turnId !== turnId) return;
    const previous = conversation.reasoningByTurn?.[turnId];
    const combined = (previous?.text ?? "") + delta;
    conversation.reasoningByTurn = {
      ...conversation.reasoningByTurn,
      [turnId]: {
        text: combined.slice(-20_000),
        truncated: Boolean(previous?.truncated || combined.length > 20_000),
      },
    };
    this.#emitConversation({
      type: "reasoning",
      conversationId: conversation.identity.conversationId,
      conversationRevision: conversation.revision,
      turnId,
      delta,
    });
  }

  async #runConversationTurn(
    conversation: ConversationState,
    turnId: string,
    instruction: string,
    approved?: TextPolishConversationModel,
  ): Promise<void> {
    const controller = conversation.controller ?? new AbortController();
    conversation.controller = controller;
    const deadline = performance.now() + THINKING_TIMEOUT_MS;
    const remainingTime = () => {
      const remaining = Math.ceil(deadline - performance.now());
      if (remaining <= 0)
        throw new AiRequestError("本轮 AI 对话已超过 10 分钟，请缩短任务后重试。");
      return remaining;
    };
    try {
      controller.signal.throwIfAborted();
      this.#emitPhase(conversation, turnId, "preparing");
      const settings = await this.dependencies.readSettings();
      const profile = { ...(await this.#requireProfile(settings, conversation, false)) };
      // A turn may make several summary/retry requests. Keep its credential paired
      // with the same endpoint, never reread a replacement profile's key mid-turn.
      const apiKey = await this.#withConversationApiKey(profile, controller.signal, async (key) => {
        const latestSettings = await this.dependencies.readSettings();
        if (approved)
          requirePatentReadRecipient(
            approved,
            profile,
            this.dependencies.vault.credentialRevision ?? 0,
          );
        const current = profile.pinned
          ? selectedProfile(latestSettings, profile)
          : latestSettings.profiles.find((candidate) => candidate.profileId === profile.profileId);
        if (!current || !sameModel(profile, current)) {
          throw new PatentCorrectionServiceError(
            "MODEL_CHANGED",
            "当前模型配置已变化，请在面板确认使用新配置继续对话。",
          );
        }
        if (controller.signal.aborted) throw controller.signal.reason;
        return key;
      });
      const provider = this.dependencies.provider;
      const converseTextPolish = provider.converseTextPolish;
      const summarizeTextPolishConversation = provider.summarizeTextPolishConversation;
      if (!converseTextPolish || !summarizeTextPolishConversation) {
        throw new PatentCorrectionServiceError(
          "AI_PROVIDER_UNAVAILABLE",
          "当前 AI 提供商暂不支持连续文字对话。\n",
        );
      }

      const currentUser = conversation.messages.find(
        (message) => message.role === "user" && message.turnId === turnId,
      );
      const referenceText = currentUser?.role === "user" ? currentUser.referenceText : undefined;
      const patentNotes = currentUser?.role === "user" ? currentUser.patentNotes : undefined;
      const target = currentUser?.role === "user" ? currentUser.document : undefined;
      let document: AssistantDocument | undefined;
      let readDocument: PatentReader | undefined;
      let localReply: TextPolishAssistantReply | undefined;
      let runPreview: (() => Promise<TextPolishAssistantReply>) | undefined;
      let checkPreviewRevision: (() => void) | undefined;
      const route = /^\/harness(-edit|-auto)?(?:\s|$)/u.exec(instruction.trim());
      const automatic = !route || route[1] === "-auto";
      const useHarness = !!(
        this.dependencies.harness &&
        target &&
        profile.providerId === "deepseek" &&
        profile.baseUrl === "https://api.deepseek.com"
      );
      if (route && !useHarness)
        throw new AiRequestError("当前模型或环境不支持 Harness，正文未修改。");
      let nextMemory: ConversationState["harnessMemory"];
      if (target) {
        const { sessionId, patentId } = conversation.identity;
        const patent = this.dependencies.patents.requireActiveReadSession(sessionId, patentId);
        if (patent.revision !== target.expectedRevision)
          throw new PatentCorrectionServiceError(
            "REVISION_CONFLICT",
            "文档版本已变化，请在当前文档重新发送指令。",
          );
        const snapshot = readAssistantPatent(patent, target);
        if (useHarness && this.dependencies.harness) {
          const question = assistantPromptText(instruction.trim()).trim();
          const canEdit =
            currentUser?.role === "user" &&
            currentUser.replyMode === "edit" &&
            target.surface?.kind !== "read-only" &&
            !referenceText;
          const edit = (automatic || route?.[1] === "-edit") && canEdit;
          if (route?.[1] === "-edit" && !canEdit)
            throw new AiRequestError("请切到可编辑文档，并明确要修改的文字或章节。正文未修改。");
          if (!question) throw new AiRequestError("请填写需要查询的问题。");
          const checkRevision = () => {
            if (
              this.dependencies.patents.requireActiveReadSession(sessionId, patentId).revision !==
              target.expectedRevision
            )
              throw new AiRequestError("专利已发生变化，请重新提问。");
          };
          checkPreviewRevision = checkRevision;
          const harness = this.dependencies.harness;
          if (edit) localReply = exactGlobalReplacement(snapshot, question);
          runPreview = async () => {
            const key = createHash("sha256")
              .update(
                JSON.stringify([
                  profile.profileId,
                  profile.baseUrl,
                  profile.model,
                  this.dependencies.vault.credentialRevision,
                  patentNotes,
                  settings.maxUploadCharacters,
                ]),
              )
              .digest("hex");
            const checkpoint =
              conversation.harnessMemory?.key === key ? conversation.harnessMemory.data : undefined;
            // Only cold starts (including restored local histories) need Work's history importer.
            const context: Pick<
              TextPolishContextPackage,
              "messages" | "summary" | "latestValidDraft"
            > = checkpoint
              ? { messages: [], summary: null, latestValidDraft: null }
              : await runSummaryIfNeeded();
            checkRevision();
            const history = context.messages
              .filter((item) => item.role !== "system")
              .map((item) => {
                const content =
                  item.role === "user"
                    ? [assistantPromptText(item.text), item.referenceText]
                        .filter(Boolean)
                        .join("\n")
                    : item.reply.kind === "revision"
                      ? [item.reply.message, item.reply.revisedText].join("\n")
                      : item.reply.message;
                return { role: item.role, content };
              });
            // A normal chat copies its first request into source. A continued chat starts
            // with a separately reviewed agreement and optionally a carried draft.
            const first = conversation.messages.find((item) => item.role === "user");
            const carriedDraft =
              conversation.latestValidDraft &&
              !conversation.messages.some(
                (item) => item.role === "assistant" && item.reply.kind === "revision",
              )
                ? conversation.latestValidDraft
                : null;
            const continuation =
              conversation.source.kind === "generation" &&
              (conversation.source.requirement !== first?.text || carriedDraft)
                ? {
                    requirement: assistantPromptText(conversation.source.requirement),
                    draft: carriedDraft,
                  }
                : undefined;
            this.#emitPhase(conversation, turnId, "connecting");
            let harnessUsage: { requests: number; totalTokens?: number } | undefined;
            const message = await harness({
              onUsage: (usage) => {
                harnessUsage = usage;
              },
              edit,
              automatic,
              ...(checkpoint ? { checkpoint } : {}),
              onCheckpoint: (data) => {
                nextMemory = { key, data };
              },
              ...(patentNotes ? { patentNotes } : {}),
              ...(referenceText ? { referenceText } : {}),
              ...(context.summary
                ? {
                    summary: context.summary.items.map(({ kind, text, evidenceQuotes }) => ({
                      kind,
                      text,
                      evidenceQuotes,
                    })),
                  }
                : {}),
              onActivity: (activity) =>
                this.#emitPhase(conversation, turnId, "connecting", undefined, activity),
              profile,
              apiKey,
              signal: controller.signal,
              remainingTime,
              question,
              history,
              snapshot,
              ...(continuation && !checkpoint ? { continuation } : {}),
              ...(context.latestValidDraft && !carriedDraft
                ? { latestDraft: context.latestValidDraft }
                : {}),
              limit: settings.maxUploadCharacters,
              checkRevision,
              // Harness handles reasoning for tool continuity. Do not publish it over IPC.
              onReasoning: () => undefined,
            });
            checkRevision();
            const result =
              typeof message === "string" ? { kind: "answer" as const, message } : message;
            if (!edit && result.kind === "answer" && result.documentEdits)
              throw new AiRequestError("只读模式不能提交修订。");
            if (result.kind === "answer" && harnessUsage) return { ...result, harnessUsage };
            return result;
          };
        } else {
          const access = preparePatentReading(
            snapshot,
            settings.maxUploadCharacters,
            currentUser?.role === "user" && currentUser.replyMode === "edit"
              ? instruction
              : undefined,
          );
          document = access.document;
          readDocument = access.read;
          localReply = access.localReply;
        }
      }
      let summaryBatch = 0;
      const runSummaryIfNeeded = async (overflowContext?: TextPolishContextPackage) => {
        let stagedSummary = conversation.summary;
        for (let pass = 0; pass <= TEXT_POLISH_MAX_TURN_COUNT; pass++) {
          if (controller.signal.aborted) throw controller.signal.reason;
          const contextResult = buildTextPolishContext({
            source: document
              ? { kind: "generation", bookKind: document.bookKind, requirement: instruction }
              : conversation.source,
            ...(document ? { document } : {}),
            ...(useHarness ? { recentTurnCount: 1, maxEstimatedContextCharacters: 36000 } : {}),
            // Notes belong to the submitted turn. Do not revive superseded or
            // removed notes from previous turns in history or model summaries.
            messages: conversation.messages.map((message) => {
              if (message.role !== "user" || !message.patentNotes) return message;
              const { patentNotes: _oldNotes, ...rest } = message;
              return rest;
            }),
            summary: stagedSummary,
            latestValidDraft: conversation.latestValidDraft,
            instruction,
            ...(referenceText ? { referenceText } : {}),
            activeTurnId: turnId,
            maxUploadCharacters: settings.maxUploadCharacters - (patentNotes?.length ?? 0),
            ...(overflowContext
              ? {
                  recentTurnCount: 1,
                  forceSummary: pass === 0,
                }
              : {}),
          });
          if (contextResult.kind === "ready") {
            if (
              overflowContext &&
              estimateTextPolishContextCharacters(contextResult.context) >=
                estimateTextPolishContextCharacters(overflowContext)
            ) {
              throw new PatentCorrectionServiceError(
                "CONTEXT_CAPACITY_EXCEEDED",
                "整理后仍无法缩小上下文，原对话已保留，请缩短任务或新建对话。",
              );
            }
            if (stagedSummary !== conversation.summary && stagedSummary) {
              const message: TextPolishConversationMessage = {
                role: "system",
                messageId: randomUUID(),
                code: "context-compacted",
                summaryId: stagedSummary.summaryId,
                text: "已整理较早的对话内容",
              };
              conversation.summary = stagedSummary;
              conversation.messages = [...conversation.messages, message];
              conversation.revision += 1;
              this.#emitConversation({
                type: "summary",
                conversationId: conversation.identity.conversationId,
                conversationRevision: conversation.revision,
                summary: stagedSummary,
                message,
              });
            }
            return contextResult.context;
          }
          if (contextResult.kind === "upload-limit-exceeded") {
            throw new PatentCorrectionServiceError(
              "CONTEXT_CAPACITY_EXCEEDED",
              contextResult.message,
            );
          }
          if (contextResult.kind === "capacity-failure") {
            throw new PatentCorrectionServiceError(
              "CONTEXT_CAPACITY_EXCEEDED",
              contextResult.message,
            );
          }
          let pending = contextResult.summaryMessages;
          while (pending.length) {
            if (controller.signal.aborted) throw controller.signal.reason;
            const summaryCharacters =
              stagedSummary?.items.reduce(
                (size, item) => size + item.text.length + item.evidenceQuotes.join("").length,
                0,
              ) ?? 0;
            const budget = Math.min(
              12_000,
              settings.maxUploadCharacters - summaryCharacters - (useHarness ? 2500 : 0),
            );
            if (budget < 2)
              throw new PatentCorrectionServiceError(
                "CONTEXT_CAPACITY_EXCEEDED",
                "现有摘要与本轮整理内容超过上传上限，原对话已保留。",
              );
            const [batch, ...remaining] = splitTextPolishSummaryMessages(pending, budget);
            if (!batch) break;
            summaryBatch++;
            this.#emitPhase(conversation, turnId, "summarizing", summaryBatch);
            pending = remaining.flat();
            const coveredThroughMessageId =
              batch.at(-1)?.messageId ?? contextResult.coveredThroughMessageId;
            checkPreviewRevision?.();
            const summaryOutput = await summarizeTextPolishConversation.call(provider, {
              ...(useHarness ? { maxSummaryUpload: settings.maxUploadCharacters } : {}),
              reasoningEffort: profile.reasoningEffort,
              providerId: profile.providerId,
              baseUrl: profile.baseUrl,
              model: profile.model,
              apiKey,
              timeoutMs: remainingTime(),
              thinkingEnabled: true,
              signal: controller.signal,
              messages: batch,
              coveredThroughMessageId,
              previousSummary: stagedSummary,
              onPhase: () => this.#emitPhase(conversation, turnId, "summarizing", summaryBatch),
              onReasoningDelta: (delta) => this.#emitReasoning(conversation, turnId, delta),
            });
            if (controller.signal.aborted) throw controller.signal.reason;
            if (summaryOutput.coveredThroughMessageId !== coveredThroughMessageId) {
              throw new PatentCorrectionServiceError(
                "SUMMARY_FAILED",
                "AI 没有返回可验证的摘要范围。\n",
              );
            }
            const nextSummary: TextPolishConversationSummary = {
              summaryId: randomUUID(),
              coveredThroughMessageId: summaryOutput.coveredThroughMessageId,
              items: summaryOutput.items,
            };
            const allowedIds = new Set([
              ...batch.map((message) => message.messageId),
              ...(stagedSummary?.items.flatMap((item) => item.sourceMessageIds) ?? []),
            ]);
            if (
              nextSummary.items.some((item) =>
                item.sourceMessageIds.some((id) => !allowedIds.has(id)),
              )
            ) {
              throw new TextPolishContextError(
                "INVALID_SUMMARY",
                "AI 摘要引用超出本次整理范围，原摘要已保留，可重试。",
              );
            }
            stagedSummary = validateTextPolishConversationSummary(
              nextSummary,
              conversation.messages,
            );
          }
        }
        throw new PatentCorrectionServiceError(
          "CONTEXT_CAPACITY_EXCEEDED",
          "对话整理未能收敛，原摘要已保留，请新建对话。",
        );
      };

      let reply: TextPolishAssistantReply;
      if (localReply) {
        reply = localReply;
      } else if (runPreview) {
        reply = await runPreview();
      } else {
        let context = await runSummaryIfNeeded();
        let retriedAfterOverflow = false;
        while (true) {
          try {
            this.#emitPhase(conversation, turnId, "connecting");
            if (controller.signal.aborted) throw controller.signal.reason;
            reply = await converseTextPolish.call(provider, {
              reasoningEffort: profile.reasoningEffort,
              providerId: profile.providerId,
              baseUrl: profile.baseUrl,
              model: profile.model,
              apiKey,
              timeoutMs: remainingTime(),
              thinkingEnabled: true,
              signal: controller.signal,
              source: context.source,
              ...(context.document ? { document: context.document } : {}),
              ...(readDocument ? { readDocument } : {}),
              messages: context.messages,
              summary: context.summary,
              latestValidDraft: context.latestValidDraft,
              instruction: context.instruction,
              ...(patentNotes ? { patentNotes } : {}),
              ...(currentUser?.role === "user" && currentUser.replyMode
                ? { replyMode: currentUser.replyMode }
                : {}),
              ...(context.referenceText ? { referenceText: context.referenceText } : {}),
              maxUploadCharacters: settings.maxUploadCharacters,
              onPhase: (phase) => this.#emitPhase(conversation, turnId, phase),
              onReasoningDelta: (delta) => this.#emitReasoning(conversation, turnId, delta),
            });
            break;
          } catch (error) {
            if (!(error instanceof ContextWindowExceededError) || retriedAfterOverflow) throw error;
            retriedAfterOverflow = true;
            context = await runSummaryIfNeeded(context);
          }
        }
      }
      if (conversation.controller !== controller) return;
      if (controller.signal.aborted) throw controller.signal.reason ?? new Error("cancelled");
      const assistantMessage: TextPolishConversationMessage = {
        role: "assistant",
        messageId: randomUUID(),
        turnId,
        reply,
      };
      const completion = {
        messages: [...conversation.messages, assistantMessage],
        latestValidDraft:
          reply.kind === "revision" ? reply.revisedText : conversation.latestValidDraft,
        activeTurn: null,
        lastTurnOutcome: { status: "completed" as const, turnId },
        controller: null,
        revision: conversation.revision + 1,
      };
      // Keep the live turn cancellable until the result can be published. A
      // provisional disk snapshot never grants the renderer permission to write.
      const completedSnapshot = this.#snapshot({ ...conversation, ...completion });
      let historyFailure = false;
      try {
        await this.#persist(conversation, completedSnapshot);
      } catch {
        historyFailure = true;
      }
      if (controller.signal.aborted) throw controller.signal.reason ?? Error("cancelled");
      if (
        conversation.controller !== controller ||
        this.#liveConversations.get(conversation.identity.conversationId) !== conversation
      )
        return;
      if (historyFailure && reply.kind === "answer" && reply.documentEdits?.length)
        throw new PatentCorrectionServiceError(
          "HISTORY_SAVE_FAILED",
          "保存修订结果失败，正文未写入。请检查磁盘空间与目录权限。",
        );
      Object.assign(conversation, completion);
      if (nextMemory) conversation.harnessMemory = nextMemory;
      else delete conversation.harnessMemory;
      this.#emitConversation({
        type: "message",
        conversationId: conversation.identity.conversationId,
        conversationRevision: conversation.revision,
        message: assistantMessage,
      });
      if (historyFailure)
        throw new PatentCorrectionServiceError(
          "HISTORY_SAVE_FAILED",
          "回复已生成，但历史保存失败。请先复制保留内容，并检查磁盘空间与目录权限。",
        );
    } catch (error) {
      if (this.#liveConversations.get(conversation.identity.conversationId) !== conversation)
        return;
      if (controller.signal.aborted) {
        conversation.activeTurn = null;
        conversation.lastTurnOutcome = { status: "cancelled", turnId };
        conversation.controller = null;
        conversation.revision += 1;
        this.#emitConversation({
          type: "turn-cancelled",
          conversationId: conversation.identity.conversationId,
          conversationRevision: conversation.revision,
          turnId,
        });
        return;
      }
      conversation.activeTurn = null;
      conversation.controller = null;
      conversation.revision += 1;
      const message =
        error instanceof TextPolishContextError ||
        error instanceof PatentCorrectionServiceError ||
        error instanceof AiRequestError ||
        error instanceof ContextWindowExceededError ||
        error instanceof IncompatibleModelError ||
        error instanceof IncompleteModelOutputError
          ? error.message.slice(0, 500)
          : "AI 回复失败，请重试或新建对话。";
      const retryable = !(
        error instanceof IncompatibleModelError ||
        error instanceof ContextWindowExceededError ||
        (error instanceof TextPolishContextError && error.code !== "INVALID_SUMMARY") ||
        (error instanceof PatentCorrectionServiceError &&
          [
            "MODEL_CHANGED",
            "CONTEXT_CAPACITY_EXCEEDED",
            "INVALID_REQUEST",
            "AI_PROVIDER_UNAVAILABLE",
            "HISTORY_SAVE_FAILED",
          ].includes(error.code))
      );
      const readable =
        error instanceof AssistantTurnFormatError && error.readableReply
          ? { readableReply: error.readableReply }
          : {};
      conversation.lastTurnOutcome = { status: "failed", turnId, message, retryable, ...readable };
      this.#emitConversation({
        type: "turn-failed",
        ...readable,
        conversationId: conversation.identity.conversationId,
        conversationRevision: conversation.revision,
        turnId,
        message,
        retryable,
      });
    } finally {
      if (conversation.controller === controller) conversation.controller = null;
      if (
        this.dependencies.history &&
        conversation.lastTurnOutcome?.status !== "completed" &&
        this.#liveConversations.get(conversation.identity.conversationId) === conversation
      ) {
        try {
          await this.#persist(conversation);
        } catch {
          conversation.revision += 1;
          const message = "对话保存失败，请先复制保留内容，并检查磁盘空间与目录权限。";
          conversation.lastTurnOutcome = { status: "failed", turnId, message, retryable: false };
          this.#emitConversation({
            type: "turn-failed",
            conversationId: conversation.identity.conversationId,
            conversationRevision: conversation.revision,
            turnId,
            message,
            retryable: false,
          });
        }
      }
    }
  }

  async #withConversationApiKey<T>(
    profile: AiModelProfile,
    signal: AbortSignal,
    use: (apiKey: string) => Promise<T>,
  ): Promise<T> {
    if (signal.aborted) throw signal.reason;
    return profile.providerId === "ollama"
      ? await use("ollama")
      : await this.dependencies.vault.withApiKey(profile.profileId, use);
  }

  async start(request: TextPolishStartRequest): Promise<{ jobId: string }> {
    const settings = await this.dependencies.readSettings();
    const profile = activeAiModel(settings);
    if (!profile) {
      throw new PatentCorrectionServiceError("AI_DISABLED", "请先选择用于小栈AI助手的模型。");
    }
    if (
      profile.providerId !== "ollama" &&
      !(await this.dependencies.vault.hasApiKey(profile.profileId))
    ) {
      throw new PatentCorrectionServiceError("AI_CREDENTIAL_UNAVAILABLE", "请先配置 API Key。");
    }
    if (
      [...this.#jobs.values()].some(
        (job) => job.sessionId === request.sessionId && job.bookKind === request.scope.bookKind,
      )
    ) {
      throw new PatentCorrectionServiceError("BUSY", "当前文档已有小栈AI助手任务运行中。");
    }
    const patent = this.dependencies.patents.requireActiveReadSession(
      request.sessionId,
      request.patentId,
    );
    if (patent.revision !== request.expectedRevision) {
      throw new PatentCorrectionServiceError(
        "REVISION_CONFLICT",
        "专利内容已变化，请重新选择后润色。",
      );
    }
    const selection =
      request.scope.kind === "selection"
        ? buildPatentPolishSelection(
            patent,
            request.scope,
            Math.min(settings.maxUploadCharacters, MAX_POLISH_CHARACTERS),
          )
        : null;
    if (this.#jobs.has(request.jobId)) {
      throw new PatentCorrectionServiceError("BUSY", "该小栈AI助手任务已在运行中。");
    }
    const controller = new AbortController();
    this.#jobs.set(request.jobId, {
      sessionId: request.sessionId,
      bookKind: request.scope.bookKind,
      controller,
    });
    this.dependencies.emit({ type: "started", jobId: request.jobId });
    void this.#run({ request, profile, selection, controller });
    return { jobId: request.jobId };
  }

  cancel(jobId: string): boolean {
    const job = this.#jobs.get(jobId);
    if (!job) return false;
    job.controller.abort();
    return true;
  }

  async #run(input: {
    request: TextPolishStartRequest;
    profile: AiModelProfile;
    selection: ReturnType<typeof buildPatentPolishSelection> | null;
    controller: AbortController;
  }): Promise<void> {
    const { jobId } = input.request;
    try {
      this.dependencies.emit({ type: "phase", jobId, phase: "preparing" });
      let lastPhase: AiCorrectionPhase | null = null;
      const emitPhase = (phase: AiCorrectionPhase) => {
        if (phase === lastPhase) return;
        lastPhase = phase;
        this.dependencies.emit({ type: "phase", jobId, phase });
      };
      const polish = async (apiKey: string) => {
        emitPhase("connecting");
        return await this.dependencies.provider.polish({
          providerId: input.profile.providerId,
          baseUrl: input.profile.baseUrl,
          model: input.profile.model,
          apiKey,
          timeoutMs: THINKING_TIMEOUT_MS,
          thinkingEnabled: true,
          signal: input.controller.signal,
          mode: input.request.scope.kind,
          ...(input.selection ? { selectedText: input.selection.text } : {}),
          requirement: input.request.requirement,
          onPhase: emitPhase,
          onReasoningDelta: (delta) => this.dependencies.emit({ type: "reasoning", jobId, delta }),
        });
      };
      const polishedText =
        input.profile.providerId === "ollama"
          ? await polish("ollama")
          : await this.dependencies.vault.withApiKey(input.profile.profileId, polish);
      if (input.controller.signal.aborted) {
        this.dependencies.emit({ type: "cancelled", jobId });
        return;
      }
      emitPhase("structuring");
      if (input.request.scope.kind === "selection" && !input.selection) {
        throw new Error("小栈AI助手选区未准备完成。");
      }
      const result =
        input.request.scope.kind === "generation"
          ? { kind: "generated" as const, generatedText: polishedText }
          : (() => {
              const selection = input.selection;
              if (!selection) throw new Error("小栈AI助手选区未准备完成。");
              return {
                anchor: {
                  bookKind: input.request.scope.bookKind,
                  blocks: selection.blocks,
                  ...(selection.formatVersion ? { formatVersion: selection.formatVersion } : {}),
                  originalText: selection.text,
                  originalTextHash: createHash("sha256").update(selection.text).digest("hex"),
                },
                polishedText,
              };
            })();
      this.dependencies.emit({
        type: "polish-completed",
        jobId,
        result,
      });
    } catch (error) {
      this.dependencies.emit(
        input.controller.signal.aborted
          ? { type: "cancelled", jobId }
          : {
              type: "failed",
              jobId,
              message: error instanceof Error ? error.message.slice(0, 500) : "小栈AI助手失败。",
            },
      );
    } finally {
      const current = this.#jobs.get(jobId);
      if (current?.controller === input.controller) this.#jobs.delete(jobId);
    }
  }
}
