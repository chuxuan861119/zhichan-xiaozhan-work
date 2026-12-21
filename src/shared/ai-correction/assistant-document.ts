import { z } from "zod";
import { projectAiRevisionBlocks } from "../document/ai-revisions.js";
import type { BlockNode } from "../document/model.js";
import { AiCorrectionBookKindSchema } from "./contract.js";
import { aiContentBlocks } from "./mixed-content.js";
import type { TextPolishConversationMessage } from "./text-polish-contract.js";

// Only this small descriptor belongs to a conversation turn. Never persist a copy of the book.
const focusSpan = z
  .object({
    blockId: z.uuid(),
    part: z.number().int().nonnegative(),
    from: z.number().int().nonnegative(),
    to: z.number().int().nonnegative(),
  })
  .strict()
  .refine((s) => s.to >= s.from);
export const AssistantDocumentTargetSchema = z
  .object({
    bookKind: AiCorrectionBookKindSchema,
    expectedRevision: z.number().int().nonnegative(),
    surface: z
      .discriminatedUnion("kind", [
        z.object({ kind: z.literal("auxiliary"), id: z.uuid() }).strict(),
        z
          .object({
            kind: z.literal("read-only"),
            view: z.enum(["description-drawings", "abstract-drawing", "overview"]),
          })
          .strict(),
      ])
      .optional(),
    scope: z.enum(["document", "selection", "cursor"]),
    focus: z.array(focusSpan).max(10000),
  })
  .strict()
  .refine((t) => t.scope === "document" || t.focus.length > 0);
export type AssistantDocumentTarget = z.infer<typeof AssistantDocumentTargetSchema>;
const AssistantLiteralSchema = z
  .object({
    source: z
      .string()
      .min(1)
      .max(2000)
      .regex(/^[^\r\n\uFFFC]+$/u),
    replacement: z
      .string()
      .max(2000)
      .regex(/^[^\r\n\uFFFC]*$/u),
  })
  .strict();
export type AssistantLiteral = z.infer<typeof AssistantLiteralSchema>;
export const MAX_ASSISTANT_LITERAL_MATCHES = 5000;

/** Keep the original routing prefix in stored turns for retries, never as part of a prompt. */
export function assistantPromptText(text: string) {
  return text.replace(/^\/harness(?:-edit|-auto)?\s+/u, "");
}

export function assistantCommandWords(text: string) {
  return text.replace(/“[^”]*”|‘[^’]*’|「[^」]*」|『[^』]*』|"[^"]*"|'[^']*'/gu, " ");
}
export function requestsCompleteAssistantEdit(text: string) {
  return /全部|所有|统一|全文|全篇|整篇|整份|每一处|每处|每个|逐段|一律|(?:都|均)\s*(?:改[成为]|替换|换[成为])/u.test(
    assistantCommandWords(text),
  );
}

export function exactAssistantCommand(instruction: string) {
  // Normalize the exact command forms only; leave quoted source and replacement untouched.
  const command = instruction
    .trim()
    .replace(/^(?=[“‘「『"'])/u, "把")
    .replace(/^(?:请)?\s*(?:全文|全部|全篇|统一)\s*(?:把|将)\s*/u, "把所有")
    .replace(
      /^(?:请)?\s*(?:全文\s*)?(?:统一|全部|全篇|全文)\s*替换\s*([“‘「『"'][^”’」』"'\r\n]+[”’」』"'])\s*[成为]\s*/u,
      "把所有$1改成",
    );
  const change =
    /^(?:请|帮我|请帮我)?\s*(?:把|将)\s*([^。；\n“‘「『"']{0,48})[“‘「『"']([^”’」』"'\r\n\uFFFC]+)[”’」』"']\s*((?:都|均|全部|统一|一律)?)\s*(?:改[成为]|替换[成为]|换[成为])\s*[“‘「『"']([^”’」』"'\r\n\uFFFC]*)[”’」』"']\s*(?:[，,；;。]\s*(?:请)?(?:保留|保持)(?:所有)?(?:其余|其他|剩余)(?:正文|内容|文字|部分)(?:不变|原样)?)?\s*[。！]?$/u.exec(
      command,
    );
  if (!change) return;
  const [, before = "", source = "", all = "", replacement = ""] = change;
  if (
    !/^\s*(?:(?:全文|全篇|整篇|整份|当前|本轮|本件)?\s*(?:当前文档|权利要求书|权利要求|说明书摘要|说明书|文档|选区|选中文字|正文)(?:中的?|里的?|内的?|的)?\s*)?(?:(?:所有|全部|每一处|每处|每个)(?:的)?)?\s*$/u.test(
      before,
    )
  )
    return;
  return {
    literal: { source, replacement },
    all: Boolean(requestsCompleteAssistantEdit(before) || all),
  };
}

/** Exact non-overlapping offsets in the projected row. Check capacity before joining strings. */
export function applyAssistantLiteral(
  text: string,
  literal: AssistantLiteral,
  from: number,
  to: number,
  maxMatches = MAX_ASSISTANT_LITERAL_MATCHES,
) {
  if (!literal.source || from < 0 || to < from || to > text.length) return null;
  const edits: { from: number; to: number; text: string }[] = [];
  for (
    let i = text.indexOf(literal.source, from);
    i >= 0 && i + literal.source.length <= to;
    i = text.indexOf(literal.source, i + literal.source.length)
  ) {
    if (edits.length >= maxMatches) return null;
    edits.push({ from: i, to: i + literal.source.length, text: literal.replacement });
  }
  if (!edits.length) return { text, edits };
  if (text.length + edits.length * (literal.replacement.length - literal.source.length) > 100000)
    return null;
  let start = 0;
  const parts = edits.map((e) => {
    const part = text.slice(start, e.from) + e.text;
    start = e.to;
    return part;
  });
  parts.push(text.slice(start));
  return { text: parts.join(""), edits };
}
export const AssistantDocumentEditsSchema = z
  .array(
    z
      .object({
        blockId: z.uuid(),
        part: z.number().int().nonnegative(),
        originalText: z.string().max(100000),
        replacement: z.string().max(100000),
        offset: z.number().int().nonnegative().optional(),
        literal: AssistantLiteralSchema.optional(),
      })
      .strict(),
  )
  .min(1)
  .max(500)
  .refine(
    (xs) => xs.reduce((n, x) => n + x.originalText.length + x.replacement.length, 0) <= 220000,
  );
export type AssistantDocumentEdit = z.infer<typeof AssistantDocumentEditsSchema>[number];
export type AssistantDocumentBlock = {
  block: number;
  blockId: string;
  part: number;
  structure: string;
  text: string;
  readOnly?: true;
  focus?: { from: number; to: number };
  /** Absolute offset of a bounded, exact selection sent instead of the full paragraph. */
  windowStart?: number;
};
export type AssistantDocument = {
  bookKind: AssistantDocumentTarget["bookKind"];
  scope: AssistantDocumentTarget["scope"];
  blocks: AssistantDocumentBlock[];
  activeTitle?: string;
  references?: { title: string; lines: string[] }[];
  readingBudget?: number;
  incompleteEditScope?: boolean;
  directory?: {
    total: number;
    documents: { document: number; title: string; lines: number }[];
    excerpt: true;
  };
};
export const unitKey = (id: string, part: number) => id + ":" + part;

/** A row is editable text between two structural objects. Block UUIDs stay local. */
export function readAssistantDocument(
  content: BlockNode[],
  target: AssistantDocumentTarget,
): AssistantDocument {
  const focus = new Map(target.focus.map((f) => [unitKey(f.blockId, f.part), f]));
  if (focus.size !== target.focus.length) throw Error("选区位置重复，请重新发送。");
  const blocks: AssistantDocumentBlock[] = [];
  for (const b of aiContentBlocks(projectAiRevisionBlocks(content))) {
    let part = 0,
      run = "";
    const add = (text: string, readOnly = false) => {
      const key = unitKey(b.id, part),
        span = focus.get(key);
      if (span && (readOnly || span.to > text.length)) throw Error("本轮选区已变化，请重新发送。");
      focus.delete(key);
      blocks.push({
        block: blocks.length + 1,
        blockId: b.id,
        part: part++,
        structure: b.structure,
        text,
        ...(readOnly ? { readOnly: true } : {}),
        ...(span ? { focus: { from: span.from, to: span.to } } : {}),
      });
    };
    if (b.type === "object") {
      add(b.parts[0]?.description ?? "只读对象", true);
      continue;
    }
    for (const p of b.parts) {
      if (!p.description) {
        run += p.text;
        continue;
      }
      add(run);
      run = "";
      add(p.description, true);
    }
    add(run);
  }
  if (focus.size) throw Error("本轮选区已变化，请重新发送。");
  return { bookKind: target.bookKind, scope: target.scope, blocks };
}

export function assistantDocumentBlockForModel({
  blockId: _id,
  part: _part,
  windowStart: _window,
  focus,
  ...block
}: AssistantDocumentBlock) {
  return {
    ...block,
    ...(focus ? { focus: { ...focus, text: block.text.slice(focus.from, focus.to) } } : {}),
  };
}

export function assistantDocumentForModel(doc: AssistantDocument) {
  return {
    bookKind: doc.bookKind,
    scope: doc.scope,
    activeDocument: doc.activeTitle,
    directory: doc.directory,
    ...(doc.incompleteEditScope ? { incompleteEditScope: true } : {}),
    readOnlyDocuments: doc.references,
    blocks: doc.blocks.map(assistantDocumentBlockForModel),
  };
}

/** Do not feed prior write operations, block identifiers or old selections back into the model. */
export function omitDocumentInternals(
  message: TextPolishConversationMessage,
): TextPolishConversationMessage {
  if (message.role === "user" && message.document) {
    const { document: _target, ...rest } = message;
    return rest;
  }
  if (
    message.role === "assistant" &&
    message.reply.kind === "answer" &&
    message.reply.documentEdits
  ) {
    const { documentEdits: _operations, ...reply } = message.reply;
    return { ...message, reply };
  }
  return message;
}
