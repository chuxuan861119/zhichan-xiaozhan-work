import type { CadBounds } from "./cad-bounds-index";

const number = /[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/giu;
/** Line-only bounds; unsupported curves retain their complete path. */
export function cadLinePathBounds(path: string): CadBounds | null {
  if (!/^\s*[Mm]/u.test(path) || path.replace(number, "").replace(/[MLHVZ\s,]/giu, "")) return null;
  const box: CadBounds = [Infinity, Infinity, -Infinity, -Infinity];
  let x = 0,
    y = 0,
    sx = 0,
    sy = 0;
  for (const match of path.matchAll(/([MLHVZ])([^MLHVZ]*)/giu)) {
    const cmd = match[1]!,
      kind = cmd.toUpperCase(),
      input = match[2]!;
    const values = input.match(number)?.map(Number) ?? [];
    const pair = kind === "M" || kind === "L";
    if (
      input.replace(number, "").replace(/[\s,]/gu, "") ||
      values.some((v) => !Number.isFinite(v)) ||
      (kind === "Z" ? values.length : !values.length || (pair && values.length % 2))
    )
      return null;
    if (kind === "Z") {
      x = sx;
      y = sy;
    }
    for (let i = 0; i < values.length; i += pair ? 2 : 1) {
      if (kind !== "V") x = values[i]! + (cmd !== kind ? x : 0);
      if (kind !== "H") y = values[i + (pair ? 1 : 0)]! + (cmd !== kind ? y : 0);
      if (kind === "M" && i === 0) {
        sx = x;
        sy = y;
      }
      box[0] = Math.min(box[0], x);
      box[1] = Math.min(box[1], y);
      box[2] = Math.max(box[2], x);
      box[3] = Math.max(box[3], y);
    }
  }
  return box;
}

/** Worker-owned display optimization, restricted to self-contained flat CAD
 * strokes. Unknown CSS, references, transforms and compositing retain the full
 * source. No vector simplification, resolution change or export rewrite. */
export function cadSvgViewport(root: Element, serialize: (node: Node) => string) {
  const rootAttributes = new Set([
    "xmlns",
    "xmlns:xlink",
    "version",
    "viewBox",
    "width",
    "height",
    "preserveAspectRatio",
    "data-cad-stroke-unit",
  ]);
  const paint = new Set([
    "stroke",
    "stroke-width",
    "stroke-opacity",
    "fill",
    "fill-opacity",
    "stroke-linecap",
    "stroke-linejoin",
  ]);
  const attributes = new Set([...paint, "d", "class", "vector-effect"]);
  if (Array.from(root.attributes).some((a) => !rootAttributes.has(a.name))) return null;
  let maxStroke = 1;
  const stroke = (value: string) => {
    if (!value.trim() || !Number.isFinite(Number(value)) || Number(value) < 0) return false;
    maxStroke = Math.max(maxStroke, Number(value));
    return true;
  };
  for (const e of Array.from(root.getElementsByTagName("*"))) {
    if (e.localName === "style") {
      if (e.attributes.length) return null;
      const css = e.textContent ?? "";
      if (css.replace(/\.[\w-]+\s*\{[^{}]*\}/gu, "").trim()) return null;
      for (const rule of css.matchAll(/\.[\w-]+\s*\{([^{}]*)\}/gu)) {
        for (const declaration of rule[1]!.split(";")) {
          if (!declaration.trim()) continue;
          const [key, value, extra] = declaration.split(":").map((s) => s.trim());
          if (
            !key ||
            !value ||
            extra ||
            !paint.has(key) ||
            (key === "stroke-width" && !stroke(value))
          )
            return null;
        }
      }
    } else {
      if (
        !["path", "g"].includes(e.localName) ||
        Array.from(e.attributes).some((a) => !attributes.has(a.name))
      )
        return null;
      const width = e.getAttribute("stroke-width");
      // xmldom returns an empty string for missing attributes, browsers null.
      if (e.hasAttribute("stroke-width") && !stroke(width!)) return null;
    }
  }
  const parts: { xml: string; bounds: CadBounds | null }[] = [];
  const visit = (node: Node) => {
    const e = node as Element;
    if (node.nodeType === 1 && e.localName === "g") {
      parts.push({ xml: serialize(e.cloneNode(false)).replace(/\s*\/>$/u, ">"), bounds: null });
      for (const child of Array.from(e.childNodes)) visit(child);
      parts.push({ xml: "</g>", bounds: null });
    } else
      parts.push({
        xml: serialize(node),
        bounds:
          node.nodeType === 1 && e.localName === "path"
            ? cadLinePathBounds(e.getAttribute("d") ?? "")
            : null,
      });
  };
  for (const child of Array.from(root.childNodes)) visit(child);
  return {
    maxStroke,
    body: (box: CadBounds, padding: number) =>
      parts
        .filter(
          ({ bounds: b }) =>
            !b ||
            (b[0] <= box[2] + padding &&
              b[2] >= box[0] - padding &&
              b[1] <= box[3] + padding &&
              b[3] >= box[1] - padding),
        )
        .map((p) => p.xml)
        .join(""),
  };
}
