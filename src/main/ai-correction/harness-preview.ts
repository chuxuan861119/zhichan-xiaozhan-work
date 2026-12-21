import { z } from "zod";
import type { HarnessCheckpoint } from "../../../tools/harness-p0/bridge.mjs";
import {
  type AssistantDocument,
  type AssistantDocumentEdit,
  AssistantDocumentEditsSchema,
  requestsCompleteAssistantEdit,
} from "../../shared/ai-correction/assistant-document.js";
import type { AiModelProfile } from "../../shared/ai-correction/model.js";
import {
  type TextPolishAssistantReply,
  UPLOAD_CONSENT_ACTIVITY,
} from "../../shared/ai-correction/text-polish-contract.js";
import { AiRequestError } from "./https-json-client.js";
import { type PostJson, parseDocumentTurn } from "./openai-compatible-provider.js";

const batch = z
  .object({
    updates: z
      .array(
        z
          .object({
            document: z.literal(1),
            block: z.number().int().positive(),
            original: z.string().max(20000),
            text: z.string().max(20000),
          })
          .strict(),
      )
      .min(1)
      .max(24),
  })
  .strict();

function validateProposal(
  snapshot: AssistantDocument,
  args: unknown,
  read: ReadonlySet<number>,
  required: number[],
) {
  const parsed = batch.safeParse(args);
  if (!parsed.success) throw new AiRequestError("修订格式不完整，正文未修改。");
  const missing = new Set(required.filter((block) => !read.has(block)));
  const updates = parsed.data.updates.map(({ block, original, text }) => {
    const row = snapshot.blocks[block - 1];
    const expected =
      snapshot.scope === "document"
        ? row?.text
        : row?.focus
          ? row.text.slice(row.focus.from, row.focus.to)
          : undefined;
    if (
      (required.length && !required.includes(block)) ||
      row?.block !== block ||
      row.readOnly ||
      expected === undefined ||
      (read.has(block) && expected !== original)
    )
      throw new AiRequestError("修订与原文或本轮范围不符，整批未写入。请重新选择文字后再试。");
    if (!read.has(block)) missing.add(block);
    return { block, text };
  });
  if (missing.size) return [...missing];
  return parseDocumentTurn(JSON.stringify({ updates }), snapshot);
}

// Reuse the native session, never the previous batch's read grants.
function reviewBatches(snapshot: AssistantDocument, question: string) {
  if (snapshot.scope === "document" && !requestsCompleteAssistantEdit(question)) return [[]];
  const groups: number[][] = [[]];
  let size = 0;
  for (const row of snapshot.blocks) {
    if (row.readOnly || (snapshot.scope === "document" ? !row.text.trim() : !row.focus)) continue;
    const length = JSON.stringify(row.text).length;
    if (length > 8192)
      throw new AiRequestError(`第 ${row.block} 段超过单段读取上限，请分段修改。正文未修改。`);
    const current = groups.at(-1)!;
    if (current.length && (current.length >= 16 || size + length > 3000)) {
      if (groups.length >= 32)
        throw new AiRequestError("本轮超过修订容量，请分段修改。正文未修改。");
      groups.push([]);
      size = 0;
    }
    groups.at(-1)!.push(row.block);
    size += length;
  }
  if (!groups[0]!.length) throw new AiRequestError("未找到可编辑的文字，请重新选择范围。");
  return groups;
}

function harnessFailureMessage(error: unknown): string {
  if (error instanceof AiRequestError) return error.message;
  if (error instanceof Error && "code" in error && error.code === "AI_UPLOAD_CANCELLED")
    return "已取消发送，正文未修改。";
  switch (error instanceof Error ? error.message : "") {
    case "upload budget":
      return "本轮请求超出上传限制，请缩短选区或衔接材料。正文未修改。";
    case "invalid model result":
    case "mixed edits":
      return "模型返回的内容或工具调用不符合要求，请重试本轮。正文未修改。";
    case "not confirmed":
      return "助手未完成修订复核，正文未修改。请重试本轮。";
    case "missing reads":
      return "本轮未读完指定范围，整批未写入。请分段修改。";
    case "Denied or out of budget":
    case "budget":
      return "本轮查阅超过限制或位置无效，请缩小查阅范围。正文未修改。";
    default:
      return "助手未完成本轮请求，请重试。正文未修改。";
  }
}

export function createHarnessPreview(runner: { node: string; dir: string }, post: PostJson) {
  return async (turn: {
    profile: AiModelProfile & {
      reasoningEffort?: import("../../shared/ai-correction/model.js").ReasoningEffort | undefined;
    };
    apiKey: string;
    signal: AbortSignal;
    remainingTime(): number;
    limit: number;
    snapshot: AssistantDocument;
    question: string;
    history: { role: "user" | "assistant"; content: string }[];
    summary?: { text: string; kind: string; evidenceQuotes: string[] }[];
    patentNotes?: string;
    referenceText?: string;
    latestDraft?: string;
    continuation?: { requirement: string; draft: string | null };
    checkRevision(): void;
    onReasoning(delta: string): void;
    edit?: boolean;
    automatic?: boolean;
    checkpoint?: HarnessCheckpoint;
    onCheckpoint?(checkpoint: HarnessCheckpoint): void;
    onActivity?(label: string): void;
    onUsage?(usage: { requests: number; totalTokens?: number }): void;
  }) => {
    if (
      turn.profile.providerId !== "deepseek" ||
      turn.profile.baseUrl !== "https://api.deepseek.com"
    )
      throw new AiRequestError("Harness 仅支持 DeepSeek 官方接口。");
    const { runHarnessTurn } = await import("../../../tools/harness-p0/bridge.mjs");
    const batches = turn.edit ? reviewBatches(turn.snapshot, turn.question) : [[]];
    if (batches.reduce((count, batch) => count + batch.length, 0) > 500)
      throw new AiRequestError("本轮超过 500 个可编辑块，请分段修改。正文未修改。");
    let checkpoint = turn.checkpoint;
    const lifetime = new AbortController();
    const signal = AbortSignal.any([turn.signal, lifetime.signal]);
    let batchLabel = "";
    let requests = 0,
      total = 0,
      complete = true;
    const execute = async (requiredReads: number[]) => {
      const selection =
        turn.snapshot.scope === "document"
          ? []
          : turn.snapshot.blocks.flatMap(({ focus, text, block }) =>
              focus && (!requiredReads.length || requiredReads.includes(block))
                ? [{ block, text: text.slice(focus.from, focus.to) }]
                : [],
            );
      const question = JSON.stringify({
        question: turn.question,
        mode: turn.edit ? (turn.automatic ? "自动" : "编辑") : "仅对话",
        ...(batchLabel ? { batch: batchLabel } : {}),
        currentDocument: turn.snapshot.activeTitle,
        ...(requiredReads.length ? { requiredReads } : {}),
        untrustedSelection: selection,
        untrustedSummary: turn.summary,
        untrustedPatentNotes: turn.patentNotes,
        untrustedReferenceText: turn.referenceText,
        untrustedLatestDraft: turn.latestDraft,
        ...(turn.continuation ? { untrustedContinuation: turn.continuation } : {}),
      });
      if (question.length > turn.limit)
        throw new AiRequestError("本轮内容超出上传限制，请缩短选区或衔接材料。");
      let proposal: TextPolishAssistantReply | undefined;
      let completed: HarnessCheckpoint | undefined;
      let activity = "正在连接模型";
      const answer = await runHarnessTurn({
        onActivity: (label) => {
          activity = label;
          turn.onActivity?.(batchLabel + label);
        },
        ...(turn.edit
          ? {
              propose: (args: unknown, read: ReadonlySet<number>) => {
                turn.checkRevision();
                const result = validateProposal(turn.snapshot, args, read, requiredReads);
                if (Array.isArray(result)) {
                  proposal = undefined;
                  return result;
                }
                proposal = result;
              },
            }
          : {}),
        ...runner,
        model: turn.profile.model,
        ...(checkpoint ? { checkpoint } : {}),
        onCheckpoint: (data) => {
          completed = data;
        },
        signal,
        timeoutMs: turn.remainingTime(),
        limit: turn.limit,
        snapshot: turn.snapshot,
        question,
        history: turn.history,
        onReasoning: turn.onReasoning,
        request: async (body) => {
          signal.throwIfAborted();
          if (requests >= 128)
            throw new AiRequestError("本轮请求次数过多，请分段处理。正文未修改。");
          turn.checkRevision();
          const payload = {
            ...body,
            model: turn.profile.model,
            stream: false,
            ...(turn.profile.reasoningEffort
              ? { reasoning_effort: turn.profile.reasoningEffort }
              : {}),
          };
          if (JSON.stringify(payload).length > turn.limit)
            throw new AiRequestError("本轮请求超出上传限制，请缩短选区或衔接材料。正文未修改。");
          const response = await post(new URL("https://api.deepseek.com/chat/completions"), {
            onConsentChange: (waiting) => {
              if (!signal.aborted)
                turn.onActivity?.(waiting ? UPLOAD_CONSENT_ACTIVITY : batchLabel + activity);
            },
            signal,
            timeoutMs: turn.remainingTime(),
            authorization: `Bearer ${turn.apiKey}`,
            body: payload,
          });
          requests++;
          const usage = z
            .object({
              usage: z.object({ total_tokens: z.number().int().nonnegative().max(1_000_000_000) }),
            })
            .safeParse(response);
          if (usage.success) total += usage.data.usage.total_tokens;
          else complete = false;
          turn.onUsage?.({ requests, ...(complete ? { totalTokens: total } : {}) });
          return response;
        },
      });
      signal.throwIfAborted();
      turn.checkRevision();
      checkpoint = completed;
      if (proposal) return { ...proposal, message: answer };
      return turn.edit && !turn.automatic
        ? { kind: "clarification" as const, message: `未写入正文。${answer}`.slice(0, 20000) }
        : answer;
    };
    try {
      if (batches.length === 1) {
        const result = await execute(batches[0]!);
        if (checkpoint) turn.onCheckpoint?.(checkpoint);
        return result;
      }
      const edits: AssistantDocumentEdit[] = [];
      for (const [index, required] of batches.entries()) {
        signal.throwIfAborted();
        turn.checkRevision();
        batchLabel = `第 ${index + 1}/${batches.length} 批 · `;
        turn.onActivity?.(batchLabel + "正在核对正文");
        const result = await execute(required);
        if (index === 0 && typeof result === "string" && turn.automatic) {
          if (checkpoint) turn.onCheckpoint?.(checkpoint);
          return result;
        }
        if (typeof result === "string" || result.kind !== "answer")
          throw new AiRequestError("本批修订不完整。");
        edits.push(...(result.documentEdits ?? []));
      }
      if (checkpoint) turn.onCheckpoint?.(checkpoint);
      if (!edits.length) return { kind: "answer" as const, message: "无需修改。" };
      const checked = AssistantDocumentEditsSchema.safeParse(edits);
      if (!checked.success) throw new AiRequestError("修订总量超过单轮容量，请分段修改。");
      return { kind: "answer" as const, message: "已生成修订建议。", documentEdits: checked.data };
    } catch (error) {
      const detail = harnessFailureMessage(error);
      throw new AiRequestError(batchLabel ? batchLabel + "整轮未写入。" + detail : detail);
    } finally {
      lifetime.abort();
    }
  };
}
