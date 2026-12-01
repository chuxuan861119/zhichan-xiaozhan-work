/** These styles position the live slice only, not its passive copies. */
function isLiveGeometry(root: HTMLElement, element: Node, name: string): boolean {
  if (element === root && name === "style") return true;
  if (!root.classList.contains("document-structure-ruler")) return false;
  if (element === root) return name === "data-navigation" || name === "data-center-marker";
  return (
    name === "style" &&
    element instanceof Element &&
    element.classList.contains("document-structure-ruler__panel")
  );
}

/** One inert copy of a live DOM slice. Keep unchanged nodes mounted across edits. */
export function createColumnMirror(root: HTMLElement) {
  const copies = new WeakMap<Node, Node>();
  const omit = (element: Node, name: string) =>
    name === "id" || name === "role" || name === "tabindex" || isLiveGeometry(root, element, name);

  function clone<T extends Node>(source: T): T {
    const result = source.cloneNode(true) as T;
    const link = (live: Node, copy: Node) => {
      copies.set(live, copy);
      if (copy instanceof Element) {
        for (const name of copy.getAttributeNames()) {
          if (omit(live, name)) copy.removeAttribute(name);
        }
        if (copy.hasAttribute("contenteditable")) copy.setAttribute("contenteditable", "false");
      }
      let child = live.firstChild;
      let mirrorChild = copy.firstChild;
      while (child && mirrorChild) {
        link(child, mirrorChild);
        child = child.nextSibling;
        mirrorChild = mirrorChild.nextSibling;
      }
    };
    link(source, result);
    return result;
  }

  const element = clone(root);
  function syncChildren(live: Node, copy: Node) {
    let cursor = copy.firstChild;
    for (let child = live.firstChild; child; child = child.nextSibling) {
      const existing = copies.get(child);
      // A moved/reinserted branch can have changed while outside this observer.
      const next = existing?.parentNode === copy ? existing : clone(child);
      if (next !== cursor) copy.insertBefore(next, cursor);
      cursor = next.nextSibling;
    }
    while (cursor) {
      const extra = cursor;
      cursor = cursor.nextSibling;
      copy.removeChild(extra);
    }
  }

  function accepts(record: MutationRecord) {
    return (
      root.contains(record.target) &&
      (record.type !== "attributes" || !omit(record.target, record.attributeName ?? ""))
    );
  }

  return {
    element,
    accepts,
    sync(records: readonly MutationRecord[]) {
      const changedParents = new Set<Node>();
      for (const record of records) {
        if (!accepts(record)) continue;
        const source = record.target;
        const copy = copies.get(source);
        if (!copy) continue; // Newly inserted branches are cloned in their final state.
        if (record.type === "childList") {
          if (changedParents.has(source)) continue;
          changedParents.add(source);
          syncChildren(source, copy);
        } else if (record.type === "characterData") {
          if (copy.nodeValue !== source.nodeValue) copy.nodeValue = source.nodeValue;
        } else if (source instanceof Element && copy instanceof Element && record.attributeName) {
          const name = record.attributeName;
          const namespace = record.attributeNamespace;
          const attribute = source.getAttributeNodeNS(namespace, name);
          if (!attribute) copy.removeAttributeNS(namespace, name);
          else {
            const value = name === "contenteditable" ? "false" : attribute.value;
            if (copy.getAttributeNS(namespace, name) !== value)
              copy.setAttributeNS(namespace, attribute.name, value);
          }
        }
      }
    },
  };
}
