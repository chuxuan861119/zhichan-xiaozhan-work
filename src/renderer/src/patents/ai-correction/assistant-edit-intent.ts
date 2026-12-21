import type { Editor } from "@tiptap/core";
import {
  assistantCommandWords as commandWords,
  requestsCompleteAssistantEdit,
} from "../../../../shared/ai-correction/assistant-document";
import type { AiCorrectionBookKind } from "../../../../shared/ai-correction/contract";
import type { TextPolishAssistantReply } from "../../../../shared/ai-correction/text-polish-contract";

export function harnessTurnMode(text: string) {
  const route = /^\/harness(?:-(auto|edit))?(?:\s|$)/u.exec(text.trim());
  if (!route) return null;
  return route[1] === "auto" ? "standard" : route[1] === "edit" ? "edit" : "read";
}

export class AssistantScopeError extends Error {}

// A reply format alone cannot grant write access (e.g. a stand-alone alternative draft).
const targetNames = {
  claims: "权利要求书",
  description: "说明书",
  abstract: "说明书摘要",
} as const;
// Keep literals available for exact matching, but never read them as permissions or commands.
export function requestsCurrentSelection(text: string) {
  return /选中|选区/u.test(commandWords(text));
}
export function permitsAllOccurrences(text: string) {
  return requestsCompleteAssistantEdit(text);
}
const BOOK = /说明书摘要|摘要附图|说明书附图|权利要求(?:书|\s*[0-9]+)?|说明书|摘要/gu;
const SECTIONS = /技术领域|背景技术|发明内容|附图说明|具体实施方式/gu;
const number = String.raw`(?:\d+|[零〇一二两三四五六七八九十百千万]+(?![致样并律些般]))`;
const numberGroup = String.raw`${number}(?:\s*[项条]?\s*(?:至|到|[-~–—、,，]|和|及)\s*第?\s*${number})+`;
const claimGroup = String.raw`(?:权利要求(?:书)?\s*(?:的\s*)?第?\s*${numberGroup}\s*[项条]?|第\s*${numberGroup}\s*[项条]\s*权利要求(?:书)?)`;
const claimTarget = String.raw`(?:权利要求(?:书)?(?:\s*(?:中|内|里)?的?\s*第?\s*(${number})\s*[项条]?)?|第\s*(${number})\s*[项条]\s*权利要求(?:书)?)`;
const numberedClaim = new RegExp(claimTarget, "gu");
// Only in the active claims document, a term governed by an edit verb can omit
// “权利要求”: “参考第1项权利要求，只修改第3项” must not grant the entire book.
const bareClaimEdit = String.raw`(?:修改|改写|调整|润色|精简|重写|删除|改|把|将)\s*第\s*`;
const bareNumberedClaim = new RegExp(String.raw`${bareClaimEdit}(${number})\s*[项条]`, "gu");
const bareClaimGroup = new RegExp(String.raw`${bareClaimEdit}${numberGroup}\s*[项条]`, "u");
const referenceBook = String.raw`(?:说明书摘要|摘要附图|说明书附图|${claimGroup}|${claimTarget}|说明书|摘要)(?:(?:中(?:的)?|内(?:的)?|里(?:的)?|的)?(?:技术领域|背景技术|发明内容|附图说明|具体实施方式|实施方式|内容|表述|术语))?`;
const referenceTarget = `(?:${referenceBook}|技术领域|背景技术|发明内容|附图说明|具体实施方式)`;
const references = new RegExp(
  String.raw`(?:按照|对照|参照|参考|根据|依据|基于|结合|比对|参阅|借鉴)\s*(?:(?:本案|本专利|当前专利|该)的?)?\s*${referenceTarget}(?:\s*(?:以及|和|及|与|、)\s*${referenceTarget})*`,
  "gu",
);
const referenceComparison = new RegExp(
  String.raw`与\s*${referenceTarget}\s*(?=(?:保持)?(?:一致|相符|相同|对齐))`,
  "gu",
);
function targetWords(text: string) {
  return commandWords(text)
    .normalize("NFKC")
    .replace(references, " ")
    .replace(referenceComparison, " ");
}
export function ordinal(value: string) {
  if (/^\d+$/u.test(value)) return Number(value);
  const digits = "零一二三四五六七八九";
  const normalized = value.replaceAll("两", "二").replaceAll("〇", "零");
  const tens = /^([一二三四五六七八九]?)十([一二三四五六七八九]?)$/u.exec(normalized);
  if (tens)
    return (tens[1] ? digits.indexOf(tens[1]) : 1) * 10 + (tens[2] ? digits.indexOf(tens[2]) : 0);
  return normalized.length === 1 ? digits.indexOf(normalized) : -1;
}
export function mentionedClaimTargets(instruction: string) {
  const target = targetWords(instruction);
  if (new RegExp(claimGroup, "u").test(target) || bareClaimGroup.test(target))
    throw new AssistantScopeError("请选中需要修改的多项权利要求，或逐项指明编号，本轮未写入。");
  return [
    ...new Set(
      [...target.matchAll(numberedClaim), ...target.matchAll(bareNumberedClaim)].flatMap((m) => {
        const n = m[1] ?? m[2];
        return n === undefined ? [] : [ordinal(n)];
      }),
    ),
  ];
}
export function mentionedParagraph(instruction: string) {
  const words = targetWords(instruction);
  const targets = [
    ...words.matchAll(/第\s*([零〇一二两三四五六七八九十百\d]+)\s*(?:个)?段|\[(\d{4,})\]/gu),
  ];
  if (targets.length > 1 || new RegExp("第\\s*" + numberGroup + "\\s*段", "u").test(words))
    throw new AssistantScopeError("请选中需要修改的多个段落，或逐段指明编号，本轮未写入。");
  return targets[0]?.[1] ?? targets[0]?.[2];
}
export function quotedEditTarget(instruction: string) {
  const source = instruction.match(
    /[“「『‘"']([^”」』’"'\n]+)[”」』’"'](?=\s*(?:都|全部|统一)?(?:改写?[成为]|替换[成为]|换[成为]|(?:调整|精简|简化|润色|重写|优化)[成为]|删除|去掉))/u,
  );
  if (source) return source[1];
  // In “这段改成‘…’” the quote is the desired result, not a narrower source.
  // It can even be a suffix of the current draft when the user asks to shorten it.
  if (/(?:改写?|换|调整|精简|简化|润色|重写|优化)[成为]\s*[:：]?\s*[“「『‘"']/u.test(instruction))
    return undefined;
  return instruction.match(
    /(?:把|将|删除|删去|替换|去掉|修改|改)[^。！？\n“「『‘"']{0,60}[“「『‘"']([^”」』’"'\n]+)[”」』’"'](?=[。！]?\s*$)/u,
  )?.[1];
}
export function requestedDescriptionSections(instruction: string) {
  return [...new Set(targetWords(instruction).match(SECTIONS) ?? [])];
}
export function assertCurrentEditBook(book: AiCorrectionBookKind | null, instruction: string) {
  const activeTitle = book ? targetNames[book] : "当前其他文档";
  const command = targetWords(instruction);
  const names = [...command.matchAll(BOOK)].map(([match]) =>
    match.startsWith("权利要求") ? "权利要求书" : match === "摘要" ? "说明书摘要" : match,
  );
  if (requestedDescriptionSections(instruction).length) names.push("说明书");
  const other = names.find((name) => name !== activeTitle);
  if (other)
    throw new AssistantScopeError(
      `当前打开的是「${activeTitle}」。要修改「${other}」，请切到目标文档后发送；本次没有写入。`,
    );
}

export function assistantReplyMode(text: string): "chat" | "draft" | "edit" {
  const command = commandWords(text)
    .replace(/分别|识别|区别|特别|个别|类别/gu, " ")
    .trim();
  if (
    /(?:只|仅)(?:需要?|要|给我|提供|提|给出|给|输出|列出|看|想要)?[^，。！？；\n]{0,12}(?:建议|意见|思路|方案|分析|讨论)|(?:不要|别|不必|不用|禁止|请勿|无需|暂不|不得|不能|勿)(?:再|进行|做出?|直接|任何|实际|擅自|自动|对正文|\s)*(?:修改|编辑|改动|重写|重排|优化|精简|润色|写入|修正|修订|补充|统一|替换)(?!原意|技术含义|其他|其余|术语|参数|数值|原有)/u.test(
      command,
    )
  )
    return "chat";
  if (
    /(?:不要|不必|无需|别|禁止|请勿|不可|无须)(?:再|先|直接|擅自)?\s*(?:对|在)\s*(?:当前|该)?(?:正文|原文|文档|编辑区)(?:中|里|内)?\s*(?:做出?|作出?|进行|实施)?\s*(?:任何|实际|直接|进一步)?\s*(?:修改|改写|改动|调整|编辑|写入|替换)/u.test(
      command,
    )
  )
    return "chat";
  // An explicit prohibition is not a write grant, even when the forbidden action
  // contains the usual replacement verbs.
  if (
    /(?:别|不要|不可|不能|禁止|请勿|暂不要|先别|不用|不必|无需)(?:再|先|直接)?(?:把|将)[^。！？；\n]{0,60}(?:改|替换|换成|删|插入|移除)/u.test(
      command,
    )
  )
    return "chat";
  const preview =
    /(?:先(?:给我|让我)?看(?:看|一下)|先(?:给出|给我|提供|出)(?:一版|一份|一个)?|(?:给我|给出|提供|发我|输出|展示)(?:看)?(?:一版|一份|一个)(?![^，。；！？\n]*(?:写入|放进|替换原文))|仅供参考|供我参考|供参考|备选|(?:只|仅)(?:要|需|给|提供|输出|生成|展示|显示)[^，。；！？\n]{0,12}(?:草稿|文稿|修改稿|润色稿|建议稿))/u.test(
      command,
    );
  const draft =
    /起草|撰写|草拟|写一|生成|成稿|草稿|润色|改写|优化|精简|再短|再简洁|扩写|整理成|摘要.{0,4}稿/u.test(
      command,
    );
  const asksForVersions =
    /(?:给(?:我|出)?|提供|发(?:我|给我)?|输出|展示)\s*(?:\d+|[一二两三四五六七八九十几多]+)\s*(?:版|份|种)(?=.{0,36}(?:稿|版本|方案|改写|修改|优化|润色|精简))/u.test(
      command,
    );
  if (asksForVersions && !/(?:写入正文|替换原文|放进正文)/u.test(command)) return "draft";
  if (preview) return draft ? "draft" : "chat";
  // Distinguish a constraint on an edit from a veto on editing anything.
  const instruction = command
    .replace(
      /(?:^|[，,。；;！\n])\s*(?:请)?(?:不得|不能|不要|不)(?:改变|改动)(?:原有)?(?:技术特征|技术含义|技术事实|原意)(?=[，,。；;！\n]|$)/gu,
      "，",
    )
    .replace(
      /(?:不要|不必|无需|不)(?:直接)?(?:改变|修改|改动|改|调整|删除|替换)(?:原有)?(?:技术含义|技术事实|原意|原义|参数|数值|术语|其他(?:段落|文字|章节|内容|文档|部分)|其余(?:段落|文字|章节|内容|文档|部分))(?=[，。；！、\s]|$)/gu,
      "",
    )
    .trim();
  // Check vetoes after stripping explicit preservation constraints. A prohibition
  // may name a document or object between the negative and the action.
  if (
    /(?:不要|不可(?:以)?|不能|不允许|不需要|不必|不用|无需|禁止|不得|别|勿|暂不|不准|不应)[^，,。！？；;\n]{0,40}(?:改|删|动正文|编辑|替换|换成|移除|去掉|插入|写入|写进|补充|补写|补入|添加|增加|追加|扩写|重写|精简|简化|精炼|压缩|润色|优化|统一|调整|重述|重排|修订|修正)/u.test(
      instruction,
    )
  )
    return "chat";
  if (
    /(?:不要|不用|不必|无需|先别|请勿|暂不|禁止|别|不)(?:直接|实际)?(?:修改|润色|编辑|改写|调整|写入|替换|改|删|动|操作)|只讨论|仅讨论/u.test(
      instruction,
    )
  )
    return draft ? "draft" : "chat";
  if (
    /^(?:请|帮我|请帮我)?(?:检查|核对|校对)(?:一下)?[^?？。！；\n]{0,24}(?:并|并且|然后|后)(?:直接)?(?:修正|修改|更正|修复|改正|替换)/u.test(
      instruction,
    ) &&
    !/是否|怎么|如何|[?？]|建议|不要|不用|不必|无需|禁止/u.test(instruction)
  )
    return "edit";
  const polite = /^(?:请)?(?:能(?:否|不能)?|可否|可以)(?:请|帮我|帮忙|直接)*/u.test(instruction);
  if (
    /为什么|如何|怎么(?:写|改)|是否|有什么|有哪些|有何|哪里需要改|(?:先)?(?:评估|分析|讨论|解释|评价|检查|看看)|给.{0,4}建议|建议怎么/u.test(
      instruction,
    ) &&
    !/^(?:按|采用|应用)(?:这个|上述|上一版|刚才|上面|第)/u.test(instruction)
  )
    return "chat";
  const direct = instruction.replace(/[，,]\s*(?:可以吗|好吗|行吗)[？?]$/u, "");
  if (/[?？]/u.test(direct) && !polite) return "chat";
  if (
    /(?:把|将).{1,40}(?:用到|应用到|写进|放进|放到|替换进)(?:当前)?(?:正文|文档|编辑区)|(?:应用|采用|用上)(?:刚才|上述|上一版|上面的|这个|第.{1,3}个?).{0,10}(?:正文|文档|编辑区)|(?:按|照)(?:照)?(?:刚才|上面|上述|这个|该|第.{1,3}个?)(?:的)?(?:方案|写法|建议).{0,4}(?:做|处理|执行|实施|写)|^(?:请|帮我|请帮我)?(?:再短一点|专业严谨|更简洁|通顺流畅)[。！]?$/u.test(
      direct,
    )
  )
    return "edit";
  if (
    /改写|修改|改成|改为|改得|改短|改一下|改一改|(?:只|直接|继续|接着|帮我|请|再)改|^改|调整|润色|优化|精简|简化|精炼|压缩|扩写|重写|重述|删除|^删|删去|删掉|去掉|移除|替换|换成|插入|补入|补充|补写|添加|增加|追加|写入|统一|保持一致|整理(?:一下)?(?:背景技术|具体实施方式|说明书|当前文档)/u.test(
      direct,
    )
  )
    return "edit";
  return draft ? "draft" : "chat";
}
export function hasEditorInstruction(text: string) {
  return assistantReplyMode(text) === "edit";
}

export function revisionTextForAnchor(
  original: string,
  reply: TextPolishAssistantReply,
): { text: string } | { error: string } | null {
  if (reply.kind !== "revision" || !reply.editorEdit) return null;
  const { originalText, action } = reply.editorEdit;
  const offset = original.indexOf(originalText);
  if (!originalText || offset < 0 || original.indexOf(originalText, offset + 1) >= 0)
    return { error: "未写入正文：模型引用的原文不存在或不唯一，请缩小选区后重试。" };
  return {
    text:
      original.slice(0, offset) +
      (action === "delete" ? "" : reply.revisedText) +
      original.slice(offset + originalText.length),
  };
}

// No silent full-document upload: only explicitly named whole documents or quoted source.
export function explicitEditRange(
  editor: Editor,
  instruction: string,
): { from: number; to: number } | null {
  if (!hasEditorInstruction(instruction) || requestsCurrentSelection(instruction)) return null;
  const doc = editor.state.doc;
  const command = commandWords(instruction);
  const quote =
    instruction.match(/(?:把|将|删除|删去|替换|在)\s*[“‘「『"']([^”’」』"']+)[”’」』"']/u)?.[1] ??
    instruction.match(
      /[“‘「『"']([^”’」』"']+)[”’」』"']\s*(?:替换为|替换成|改为|改成|换成)/u,
    )?.[1] ??
    instruction.match(/(?:把|将)([^，。；“”\s]{1,40}?)(?:替换为|替换成|改为|改成|换成)/u)?.[1];
  {
    const section = command.match(/技术领域|背景技术|发明内容|附图说明|具体实施方式/u)?.[0];
    if (section) {
      const headings = /^(技术领域|背景技术|发明内容|附图说明|具体实施方式)$/u;
      let start = -1,
        end = doc.content.size,
        ambiguous = false;
      doc.forEach((node, pos) => {
        if (!node.isTextblock) return;
        const title = node.textContent.trim().replace(/[:：]$/u, "");
        if (title === section) {
          if (start >= 0) ambiguous = true;
          else start = pos + node.nodeSize;
        } else if (start >= 0 && end === doc.content.size && headings.test(title)) end = pos;
      });
      if (start >= 0 && start < end && !ambiguous) return { from: start, to: end };
      throw new Error("未能唯一定位指定章节，请选中需要修改的正文。");
    }
    const cursor = editor.state.selection.$from;
    if (
      /本段|当前段落|光标所在段/u.test(command) &&
      cursor.depth === 1 &&
      cursor.parent.isTextblock
    )
      return { from: cursor.start(), to: cursor.end() };
    if (
      /所有.{0,40}(?:替换|改为|改成)|(?:全部|统一)(?:替换|改为|改成)/u.test(command) ||
      (!quote && /全文|整篇|整份文档|全篇|整个文档|当前文档/u.test(command))
    )
      return { from: 0, to: doc.content.size };
  }
  if (!quote) return null;
  const found: { from: number; to: number }[] = [];
  editor.state.doc.descendants((node, pos) => {
    if (!node.isTextblock || !node.childCount) return;
    const text = node.textBetween(0, node.content.size, "", "\uFFFC");
    if (node.content.size !== text.length) return false;
    for (let i = text.indexOf(quote); i >= 0 && found.length < 2; i = text.indexOf(quote, i + 1))
      found.push({ from: pos + 1 + i, to: pos + 1 + i + quote.length });
    return false;
  });
  if (found.length !== 1) throw new Error("无法唯一定位所引原文，请先选中需要修改的文字。");
  return found[0]!;
}

export function explicitInsertion(editor: Editor | null, instruction: string) {
  const command = commandWords(instruction);
  if (
    !editor ||
    editor.isDestroyed ||
    !editor.state.selection.empty ||
    !hasEditorInstruction(instruction) ||
    requestsCurrentSelection(instruction) ||
    !/(?:插入|补入|添加|增加|追加|补写|写入)/u.test(command)
  )
    return null;
  const atStart = /(?:文首|文档开头|正文开头)/u.test(command);
  const atEnd = /(?:文末|文档末尾|正文末尾)/u.test(command);
  if (!atStart && !atEnd && !/光标/u.test(command)) return null;
  const doc = editor.state.doc;
  const where = atStart ? 1 : atEnd ? doc.content.size - 1 : editor.state.selection.from;
  const pos = doc.resolve(where),
    node = pos.parent;
  if (!node.isTextblock || pos.depth !== 1 || typeof node.attrs.nodeId !== "string")
    throw new Error("请先把光标放在可编辑的正文段落。");
  return {
    blockId: node.attrs.nodeId as string,
    offset: pos.parentOffset,
    originalBlockText: node.textContent,
  };
}
