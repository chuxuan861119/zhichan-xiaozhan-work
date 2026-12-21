export const MAX_WORKSPACE_CALLS = 96;

// Input is the host's readAssistantPatent projection, never the source file.
export function workspace({ activeTitle, blocks, references = [] }, signal) {
  const docs = [
    { title: activeTitle, lines: blocks.map((b) => b.text) },
    ...references.map(({ title, lines }) => ({ title, lines: [...lines] })),
  ];
  let remaining = MAX_WORKSPACE_CALLS;
  function check(ok) {
    if (!ok) throw Error("Denied or out of budget");
  }
  function bounded(result) {
    check(JSON.stringify(result).length <= 8192);
    return result;
  }
  return (name, args) => {
    signal?.throwIfAborted();
    check(--remaining >= 0 && args && Object.getPrototypeOf(args) === Object.prototype);
    const keys = Object.keys(args).sort();
    if (name === "list" && !keys.length)
      return bounded(
        docs.map(({ title, lines }, i) => ({ document: i + 1, title, blocks: lines.length })),
      );
    if (
      name === "search" &&
      ((keys.length === 1 && keys[0] === "query") ||
        (keys.length === 2 && keys[0] === "offset" && keys[1] === "query"))
    ) {
      const { query, offset = 0 } = args;
      check(typeof query === "string" && query.trim() && query.length <= 128);
      check(Number.isSafeInteger(offset) && offset >= 0);
      const hits = [];
      let matched = 0;
      for (const [i, doc] of docs.entries()) {
        for (const [j, line] of doc.lines.entries()) {
          if (!line.includes(query)) continue;
          if (matched++ < offset) continue;
          if (hits.length === 128) return bounded({ hits, nextOffset: offset + hits.length });
          hits.push({ document: i + 1, block: j + 1 });
        }
      }
      return bounded(offset ? { hits, nextOffset: null } : hits);
    }
    check(name === "read" && keys.length === 2 && keys[0] === "block" && keys[1] === "document");
    const { document, block } = args;
    check(
      Number.isSafeInteger(document) && document > 0 && Number.isSafeInteger(block) && block > 0,
    );
    const line = docs[document - 1]?.lines[block - 1];
    check(typeof line === "string");
    return bounded(line);
  };
}
