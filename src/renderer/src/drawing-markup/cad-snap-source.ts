import { type CadBounds, cadBoundsIndex } from "./cad-bounds-index";
import { bulgeArc } from "./cad-drafting-geometry";
import type { CadScene } from "./cadcraft-client";

const empty: CadBounds = [Infinity, Infinity, -Infinity, -Infinity];

function pointBounds(points: readonly (readonly number[])[]): CadBounds {
  const box: CadBounds = [Infinity, Infinity, -Infinity, -Infinity];
  for (const p of points) {
    box[0] = Math.min(box[0], p[0]!);
    box[1] = Math.min(box[1], p[1]!);
    box[2] = Math.max(box[2], p[0]!);
    box[3] = Math.max(box[3], p[1]!);
  }
  return box;
}

function sourceIndex(scene: CadScene) {
  const order = new WeakMap<CadScene["entities"][number], number>();
  const largeBounds = new WeakMap<object, CadBounds>();
  const byHandle = new Map<string, CadScene["entities"][number]>();
  for (const e of scene.entities) byHandle.set(e.handle, e);
  let epsilon = 0;
  let primitives: Map<string, CadScene["primitives"][number]> | undefined;
  const primitive = (handle: string) => {
    primitives ??= new Map(
      scene.primitives.filter((p) => p.kind === "polyline").map((p) => [p.handle, p]),
    );
    return primitives.get(handle);
  };
  const index = {
    byHandle,
    order,
    primitive,
    get epsilon() {
      return epsilon;
    },
    entities: cadBoundsIndex(scene.entities, (e, position) => {
      if (e.visible === false) return empty;
      const cached = largeBounds.get(e);
      if (cached) return cached;
      const box = pointBounds(e.grips ?? []);
      const g = e.geometry,
        type = e.type.toLowerCase();
      const add = (x: number, y: number) => {
        box[0] = Math.min(box[0], x);
        box[1] = Math.min(box[1], y);
        box[2] = Math.max(box[2], x);
        box[3] = Math.max(box[3], y);
      };
      const circle = (x: number, y: number, radius: number) => {
        order.set(e, position);
        epsilon = Math.max(epsilon, radius * 1e-9);
        add(x - radius, y - radius);
        add(x + radius, y + radius);
      };
      if (type === "line") {
        const fallback = g?.a && g.b ? undefined : primitive(e.handle);
        if (g?.a) add(g.a.x, g.a.y);
        else if (fallback?.points[0]) add(...fallback.points[0]);
        if (g?.b) add(g.b.x, g.b.y);
        else if (fallback?.points[1]) add(...fallback.points[1]);
      } else if (type === "circle" || type === "arc") {
        const c = g?.center;
        const grip = e.grips?.[type === "circle" ? 0 : 3];
        const radius = g?.radius ?? e.radius;
        if ((c || grip) && radius && radius > 0) circle(c?.x ?? grip![0], c?.y ?? grip![1], radius);
        if (type === "circle" && grip && e.radius && e.radius > 0)
          circle(grip[0], grip[1], e.radius);
      } else if (g?.type === "lwPolyline") {
        const vertices = g.vertices ?? [];
        for (let i = 0; i < vertices.length; i++) {
          const a = vertices[i]!,
            b = vertices[(i + 1) % vertices.length];
          if (a.p) add(a.p.x, a.p.y);
          if (a.p && b?.p && a.bulge && (g.closed || i < vertices.length - 1)) {
            const arc = bulgeArc(e.handle, "", a.p, b.p, a.bulge);
            if (arc) circle(arc.center.x, arc.center.y, arc.radius);
          }
        }
      }
      if ((e.grips?.length ?? 0) > 64 || (g?.vertices?.length ?? 0) > 64) largeBounds.set(e, box);
      return box;
    }),
    primitives: cadBoundsIndex(scene.primitives, (p) => {
      if (
        (p.kind !== "polyline" && p.kind !== "point") ||
        byHandle.get(p.handle)?.visible === false
      )
        return empty;
      const cached = largeBounds.get(p);
      if (cached) return cached;
      const box = pointBounds(p.points);
      if (p.points.length > 64) largeBounds.set(p, box);
      return box;
    }),
  };
  let last: { x: number; y: number; radius: number; entities: CadScene["entities"] } | undefined;
  return {
    ...index,
    get epsilon() {
      return epsilon;
    },
    entities: (p: { x: number; y: number }, radius: number) => {
      if (last && last.x === p.x && last.y === p.y && last.radius === radius) return last.entities;
      const entities = index.entities(p, radius);
      last = { x: p.x, y: p.y, radius, entities };
      return entities;
    },
  };
}
const sources = new WeakMap<CadScene, ReturnType<typeof sourceIndex>>();

/** Index existing coordinates before deriving snap objects. No full-scene
 * feature/segment copies, idle warmup or persistence changes on the UI thread. */
export function cadSnapSource(scene: CadScene) {
  let source = sources.get(scene);
  if (!source) {
    source = sourceIndex(scene);
    sources.set(scene, source);
  }
  return source;
}
