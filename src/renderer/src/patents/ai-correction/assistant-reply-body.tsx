import { Fragment, memo } from "react";

// Presentation only: never parse HTML or change the editor's revision payload.
type Block = { kind: "p" | "quote" | "list" | "ordered" | "code" | "heading"; lines: string[] };
const orderedItem = /^ {0,3}(\d{1,9})\.\s+(\S.*)$/;
function blocks(text: string) {
  const result: Block[] = [];
  let current: Block | undefined;
  for (const line of text.split(/\r?\n/)) {
    if (current?.kind === "code") {
      if (/^\s*```\s*$/.test(line)) current = undefined;
      else current.lines.push(line);
      continue;
    }
    if (/^\s*```[\w+-]*\s*$/.test(line)) {
      current = { kind: "code", lines: [] };
      result.push(current);
      continue;
    }
    if (!line.trim()) {
      current = undefined;
      continue;
    }
    const marker = line.match(/^ {0,3}(#{1,6}|>|[-*+])\s+(.*)$/);
    const kind = orderedItem.test(line)
      ? "ordered"
      : !marker
        ? "p"
        : marker[1] === ">"
          ? "quote"
          : marker[1]?.startsWith("#")
            ? "heading"
            : "list";
    if (!current || current.kind !== kind || kind === "heading") {
      current = { kind, lines: [] };
      result.push(current);
    }
    current.lines.push(marker?.[2] ?? line);
  }
  return result;
}
// Repeated passages and identical list items are common in patent replies.
function siblingKeys() {
  const occurrences = new Map<string, number>();
  return (value: string) => {
    const n = occurrences.get(value) ?? 0;
    occurrences.set(value, n + 1);
    return n + ":" + value;
  };
}
function inline(text: string) {
  const key = siblingKeys();
  return text
    .split(/(`[^`\n]+`|\*\*(?=\S)[^*\n]+?\*\*)/g)
    .map((part, i) =>
      i % 2 === 0 ? (
        part
      ) : part.startsWith("`") ? (
        <code key={key(part)}>{part.slice(1, -1)}</code>
      ) : (
        <strong key={key(part)}>{part.slice(2, -2)}</strong>
      ),
    );
}
export function replyPlainText(text: string) {
  return blocks(text)
    .map((b) =>
      b.lines
        .map((line) =>
          b.kind === "code"
            ? line
            : inline(line)
                .map((x) => (typeof x === "string" ? x : x.props.children))
                .join(""),
        )
        .join("\n"),
    )
    .join("\n\n");
}
// Streaming reasoning and composer input change independently of completed replies.
export const AssistantReplyBody = memo(function AssistantReplyBody({ text }: { text: string }) {
  const blockKey = siblingKeys();
  return (
    <div className="assistant-reply-body">
      {blocks(text).map((b) => {
        const value = b.lines.join("\n");
        const id = blockKey(b.kind + ":" + value);
        const lineKey = siblingKeys();
        if (b.kind === "list")
          return (
            <ul key={id}>
              {b.lines.map((line) => (
                <li key={lineKey(line)}>{inline(line)}</li>
              ))}
            </ul>
          );
        if (b.kind === "ordered") {
          return (
            <ol key={id}>
              {b.lines.map((line) => {
                const item = orderedItem.exec(line);
                return (
                  <li key={lineKey(line)} value={item ? Number(item[1]) : undefined}>
                    {inline(item?.[2] ?? line)}
                  </li>
                );
              })}
            </ol>
          );
        }
        if (b.kind === "quote")
          return (
            <blockquote key={id}>
              {b.lines.map((line) => (
                <p className="assistant-prose-paragraph" key={lineKey(line)}>
                  {inline(line.replace(/^　+/, ""))}
                </p>
              ))}
            </blockquote>
          );
        if (b.kind === "code") return <pre key={id}>{value}</pre>;
        if (b.kind === "heading")
          return (
            <p key={id}>
              <strong>{inline(value)}</strong>
            </p>
          );
        return (
          <Fragment key={id}>
            {b.lines.map((line) => (
              <p
                key={lineKey(line)}
                className={
                  /^\*\*[^*]+\*\*$/.test(line.trim()) ? undefined : "assistant-prose-paragraph"
                }
              >
                {inline(line.replace(/^　+/, ""))}
              </p>
            ))}
          </Fragment>
        );
      })}
    </div>
  );
});
