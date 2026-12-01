import { cadBoundsIndex } from "./cad-bounds-index";
import { type DraftCurve, type DraftEdge, draftingGeometry } from "./cad-drafting-geometry";
import { cadSnapSource } from "./cad-snap-source";
import type { CadScene } from "./cadcraft-client";

function createIndex(scene: CadScene) {
  const source = cadSnapSource(scene);
  const order = new Map<DraftCurve, number>();
  const cache = new WeakMap<
    CadScene["entities"][number],
    {
      edges: ReturnType<typeof cadBoundsIndex<DraftEdge>>;
      curves: ReturnType<typeof cadBoundsIndex<DraftCurve>>;
    }
  >();
  const query = (point: { x: number; y: number }, radius: number) =>
    source.entities(point, radius).map((entity) => {
      let data = cache.get(entity);
      if (!data) {
        const p =
          entity.type.toLowerCase() === "line" && !(entity.geometry?.a && entity.geometry.b)
            ? source.primitive(entity.handle)
            : undefined;
        const geometry = draftingGeometry({
          ...scene,
          entities: [entity],
          primitives: p ? [p] : [],
        });
        data = {
          edges: cadBoundsIndex(geometry.edges, (e) => [
            Math.min(e.a.x, e.b.x),
            Math.min(e.a.y, e.b.y),
            Math.max(e.a.x, e.b.x),
            Math.max(e.a.y, e.b.y),
          ]),
          curves: cadBoundsIndex(geometry.curves, (c) => [
            c.center.x - c.radius,
            c.center.y - c.radius,
            c.center.x + c.radius,
            c.center.y + c.radius,
          ]),
        };
        // Only nearby curves need tie-order entries; do not allocate an entry
        // for every remote edge when the first pointer event arrives.
        if (geometry.curves.length) {
          const position = source.order.get(entity)!;
          geometry.curves.forEach((c, i) => {
            order.set(c, position + i / (geometry.curves.length + 1));
          });
        }
        cache.set(entity, data);
      }
      return data;
    });
  return {
    edges: (point: { x: number; y: number }, radius: number): DraftEdge[] =>
      query(point, radius).flatMap((g) => g.edges(point, radius)),
    curves: (point: { x: number; y: number }, radius: number): DraftCurve[] =>
      query(point, radius).flatMap((g) => g.curves(point, radius)),
    order,
    get epsilon() {
      return source.epsilon;
    },
  };
}
const indexes = new WeakMap<CadScene, ReturnType<typeof createIndex>>();
export function cadDraftingIndex(scene: CadScene) {
  let index = indexes.get(scene);
  if (!index) {
    index = createIndex(scene);
    indexes.set(scene, index);
  }
  return index;
}
