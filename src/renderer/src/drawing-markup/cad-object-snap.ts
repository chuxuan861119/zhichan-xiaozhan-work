import type { DrawingPoint } from "../../../shared/drawing-markup/model";
import { cadBoundsIndex } from "./cad-bounds-index";
import { cadSnapSource } from "./cad-snap-source";
import type { CadScene } from "./cadcraft-client";

export type CadSnapType =
  | "endpoint"
  | "midpoint"
  | "center"
  | "quadrant"
  | "intersection"
  | "nearest"
  | "node"
  | "insertion"
  | "tangent"
  | "tangent-pending"
  | "perpendicular"
  | "extension"
  | "parallel"
  | "tracking"
  | "polar";
export type CadSnapResult = { point: DrawingPoint; type: CadSnapType };
type Segment = {
  handle: string;
  a: DrawingPoint;
  dx: number;
  dy: number;
  length2: number;
  straight: boolean;
};
type Circle = { handle: string; center: DrawingPoint; radius: number };
type Geometry = { features: CadSnapResult[]; segments: Segment[]; circles: Circle[] };
function indexedGeometry(data: Geometry) {
  return {
    features: cadBoundsIndex(data.features, ({ point: p }) => [p.x, p.y, p.x, p.y]),
    segments: cadBoundsIndex(data.segments, (s) => [
      Math.min(s.a.x, s.a.x + s.dx),
      Math.min(s.a.y, s.a.y + s.dy),
      Math.max(s.a.x, s.a.x + s.dx),
      Math.max(s.a.y, s.a.y + s.dy),
    ]),
    circles: cadBoundsIndex(data.circles, (c) => [
      c.center.x - c.radius,
      c.center.y - c.radius,
      c.center.x + c.radius,
      c.center.y + c.radius,
    ]),
  };
}
const snapshots = new WeakMap<CadScene, WeakMap<object, ReturnType<typeof indexedGeometry>>>();
const priority: Record<CadSnapType, number> = {
  endpoint: 0,
  intersection: 1,
  midpoint: 2,
  center: 3,
  quadrant: 4,
  node: 5,
  insertion: 6,
  nearest: 7,
  tangent: 2,
  "tangent-pending": 8,
  perpendicular: 2,
  extension: 6,
  parallel: 6,
  tracking: 6,
  polar: 6,
};

export function cadGripSnapType(type: string, index: number): CadSnapType {
  switch (type.toLowerCase()) {
    case "line":
      return index === 1 ? "midpoint" : "endpoint";
    case "lwpolyline":
    case "polyline":
      return index % 2 ? "midpoint" : "endpoint";
    case "arc":
      return index === 3 ? "center" : index === 1 ? "midpoint" : "endpoint";
    case "circle":
    case "ellipse":
      return index === 0 ? "center" : "quadrant";
    case "polyline3d":
    case "3d polyline":
    case "leader":
    case "solid":
    case "trace":
    case "3dface":
      return "endpoint";
    case "text":
    case "mtext":
    case "block reference":
    case "insert":
    case "image":
      return "insertion";
    default:
      return "node";
  }
}
function geometry(scene: CadScene, entities: Map<string, CadScene["entities"][number]>): Geometry {
  const result: Geometry = { features: [], segments: [], circles: [] };
  for (const entity of scene.entities) {
    if (entity.visible === false) continue;
    entity.grips?.forEach(([x, y], index) => {
      if (entity.gear && index > 0) return; // Parameter handles are not source geometry.
      result.features.push({ point: { x, y }, type: cadGripSnapType(entity.type, index) });
    });
    if (
      entity.type.toLowerCase() === "circle" &&
      entity.radius &&
      entity.radius > 0 &&
      entity.grips?.[0]
    ) {
      const [x, y] = entity.grips[0];
      result.circles.push({ handle: entity.handle, center: { x, y }, radius: entity.radius });
    }
  }
  scene.primitives.forEach((primitive, primitiveIndex) => {
    const entity = entities.get(primitive.handle);
    if (entity?.visible === false || (primitive.kind !== "polyline" && primitive.kind !== "point"))
      return;
    const points = primitive.points;
    const circle = entity?.type.toLowerCase() === "circle" && entity.radius && entity.grips?.[0];
    if (!entity?.grips?.length) {
      points.forEach(([x, y], index) => {
        result.features.push({
          point: { x, y },
          type: primitive.kind === "point" ? "node" : "endpoint",
        });
        const b = points[index + 1];
        if (b)
          result.features.push({
            point: { x: (x + b[0]) / 2, y: (y + b[1]) / 2 },
            type: "midpoint",
          });
      });
    }
    if (primitive.kind !== "polyline" || circle) return;
    // Tessellated curved polylines remain eligible for nearest-point capture,
    // but their display chords must not be advertised as exact intersections.
    const type = entity?.type.toLowerCase();
    const straight =
      !entity ||
      type === "line" ||
      ((type === "lwpolyline" || type === "polyline") &&
        entity.geometry?.type === "lwPolyline" &&
        !!entity.geometry.vertices?.length &&
        entity.geometry.vertices.every((vertex) => vertex.bulge === 0));
    for (let index = 1; index < points.length; index++) {
      const a = points[index - 1]!,
        b = points[index]!;
      const dx = b[0] - a[0],
        dy = b[1] - a[1],
        length2 = dx * dx + dy * dy;
      if (length2)
        result.segments.push({
          handle: primitive.handle ?? `primitive:${primitiveIndex}`,
          a: { x: a[0], y: a[1] },
          dx,
          dy,
          length2,
          straight,
        });
    }
  });
  return result;
}
function onSegment(segment: Segment, t: number): DrawingPoint {
  return { x: segment.a.x + t * segment.dx, y: segment.a.y + t * segment.dy };
}
function segmentIntersectionParameter(a: Segment, b: Segment): number {
  const cross = a.dx * b.dy - a.dy * b.dx;
  if (Math.abs(cross) <= 1e-12 * Math.sqrt(a.length2 * b.length2)) return NaN;
  const dx = b.a.x - a.a.x,
    dy = b.a.y - a.a.y;
  const t = (dx * b.dy - dy * b.dx) / cross,
    u = (dx * a.dy - dy * a.dx) / cross;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? t : NaN;
}
function circleSegment(circle: Circle, segment: Segment): DrawingPoint[] {
  const dx = circle.center.x - segment.a.x,
    dy = circle.center.y - segment.a.y;
  const t = (dx * segment.dx + dy * segment.dy) / segment.length2;
  const foot = onSegment(segment, t);
  const height2 =
    circle.radius ** 2 - (foot.x - circle.center.x) ** 2 - (foot.y - circle.center.y) ** 2;
  if (height2 < 0) return [];
  const offset = Math.sqrt(height2 / segment.length2);
  return [t - offset, t + offset]
    .filter((value) => value >= 0 && value <= 1)
    .map((value) => onSegment(segment, value));
}
function circleIntersection(a: Circle, b: Circle): DrawingPoint[] {
  const dx = b.center.x - a.center.x,
    dy = b.center.y - a.center.y,
    distance = Math.hypot(dx, dy);
  if (!distance || distance > a.radius + b.radius || distance < Math.abs(a.radius - b.radius))
    return [];
  const along = (a.radius ** 2 - b.radius ** 2 + distance ** 2) / (2 * distance);
  const height = Math.sqrt(Math.max(0, a.radius ** 2 - along ** 2));
  const x = a.center.x + (along * dx) / distance,
    y = a.center.y + (along * dy) / distance;
  return [
    { x: x - (height * dy) / distance, y: y + (height * dx) / distance },
    { x: x + (height * dy) / distance, y: y - (height * dx) / distance },
  ];
}
/** A typed, read-only capture; no aperture box or serialized document state. */
export function resolveCadSnap(
  point: DrawingPoint,
  scene: CadScene,
  aperture: number,
  enabled?: ReadonlySet<CadSnapType>,
): CadSnapResult | null {
  if (!Number.isFinite(aperture) || aperture <= 0) return null;
  const source = cadSnapSource(scene);
  let snapshot = snapshots.get(scene);
  if (!snapshot) {
    snapshot = new WeakMap();
    snapshots.set(scene, snapshot);
  }
  const data: Geometry = { features: [], segments: [], circles: [] };
  const append = (
    item: object,
    entities: CadScene["entities"],
    primitives: CadScene["primitives"],
  ) => {
    let index = snapshot!.get(item);
    if (!index) {
      index = indexedGeometry(geometry({ ...scene, entities, primitives }, source.byHandle));
      snapshot!.set(item, index);
    }
    for (const feature of index.features(point, aperture)) data.features.push(feature);
    for (const segment of index.segments(point, aperture)) data.segments.push(segment);
    for (const circle of index.circles(point, aperture)) data.circles.push(circle);
  };
  for (const entity of source.entities(point, aperture)) append(entity, [entity], []);
  for (const primitive of source.primitives(point, aperture)) append(primitive, [], [primitive]);
  const limit = aperture * aperture;
  const state = { best: null as CadSnapResult | null, distance: limit };
  const consider = (candidate: DrawingPoint, type: CadSnapType) => {
    if (enabled && !enabled.has(type)) return;
    const distance = (candidate.x - point.x) ** 2 + (candidate.y - point.y) ** 2;
    if (
      distance < limit &&
      (!state.best ||
        distance < state.distance - limit * 1e-12 ||
        (Math.abs(distance - state.distance) <= limit * 1e-12 &&
          state.best &&
          priority[type] < priority[state.best.type]))
    ) {
      state.distance = distance;
      state.best = { point: candidate, type };
    }
  };
  for (const feature of data.features) consider(feature.point, feature.type);
  const intersections = !enabled || enabled.has("intersection");
  if (state.best && (!intersections || (state.distance === 0 && state.best.type === "endpoint")))
    return state.best;
  if (!intersections && enabled && !enabled.has("nearest")) return null;
  const segments: { segment: Segment; closest: DrawingPoint; distance2: number }[] = [];
  for (const segment of data.segments) {
    const endX = segment.a.x + segment.dx,
      endY = segment.a.y + segment.dy;
    if (
      point.x < Math.min(segment.a.x, endX) - aperture ||
      point.x > Math.max(segment.a.x, endX) + aperture ||
      point.y < Math.min(segment.a.y, endY) - aperture ||
      point.y > Math.max(segment.a.y, endY) + aperture
    )
      continue;
    const t = Math.max(
      0,
      Math.min(
        1,
        ((point.x - segment.a.x) * segment.dx + (point.y - segment.a.y) * segment.dy) /
          segment.length2,
      ),
    );
    const closest = onSegment(segment, t);
    const distance2 = (point.x - closest.x) ** 2 + (point.y - closest.y) ** 2;
    if (distance2 < limit) segments.push({ segment, closest, distance2 });
  }
  const circles = data.circles.filter(
    (circle) =>
      Math.abs(Math.hypot(point.x - circle.center.x, point.y - circle.center.y) - circle.radius) <
      aperture,
  );
  // Pairwise intersection checks use nearby geometry, not all pairs across
  // the entire drawing. Scene geometry itself is cached between pointer frames.
  if (intersections) {
    const straight = segments.filter(({ segment }) => segment.straight);
    const tie = limit * 1e-12;
    // No later intersection can beat a winner within the existing tie band.
    const optimal = () => state.best?.type === "intersection" && state.distance <= tie;
    // An intersection cannot be closer than the nearest point on either line.
    // Keep original visit/tie order and give the projection numeric headroom.
    const viable = ({ segment, distance2 }: (typeof segments)[number]) => {
      if (!state.best) return true;
      const rounding =
        Number.EPSILON *
        64 *
        Math.max(
          1,
          Math.abs(point.x),
          Math.abs(point.y),
          Math.abs(segment.a.x),
          Math.abs(segment.a.y),
          Math.abs(segment.dx),
          Math.abs(segment.dy),
        );
      return distance2 <= (Math.sqrt(state.distance + tie) + rounding) ** 2;
    };
    const candidates = straight.filter(viable);
    for (let i = 0; i < candidates.length; i++) {
      const item = candidates[i]!;
      if (!viable(item)) continue;
      const a = item.segment;
      for (let j = i + 1; j < candidates.length; j++) {
        // Don't allocate a point or run the general candidate resolver for
        // every crossing; keep their exact distance and tie semantics.
        const t = segmentIntersectionParameter(a, candidates[j]!.segment);
        if (Number.isNaN(t)) continue;
        const x = a.a.x + a.dx * t;
        const y = a.a.y + a.dy * t;
        const distance = (x - point.x) ** 2 + (y - point.y) ** 2;
        if (!(distance < limit)) continue;
        if (
          state.best &&
          !(distance < state.distance - tie) &&
          !(
            Math.abs(distance - state.distance) <= tie &&
            priority.intersection < priority[state.best.type]
          )
        )
          continue;
        state.distance = distance;
        state.best = { point: { x, y }, type: "intersection" };
        if (distance <= tie) return state.best;
      }
      for (const circle of circles)
        for (const hit of circleSegment(circle, a)) {
          consider(hit, "intersection");
          if (optimal()) return state.best;
        }
    }
    const circleCandidates = circles.map((circle) => ({
      circle,
      // Distance to the circumference is a lower bound for any intersection.
      // Near tangency, allow square-root-scale numerical error.
      distance: Math.abs(
        Math.hypot(point.x - circle.center.x, point.y - circle.center.y) - circle.radius,
      ),
      rounding:
        Math.sqrt(Number.EPSILON) *
        16 *
        Math.max(1, circle.radius, Math.abs(circle.center.x), Math.abs(circle.center.y)),
    }));
    const viableCircle = (item: (typeof circleCandidates)[number], max: number) =>
      item.distance <= max + item.rounding;
    let max = Math.sqrt(state.distance + tie);
    const viableCircles = circleCandidates.filter((item) => viableCircle(item, max));
    for (let i = 0; i < viableCircles.length; i++) {
      const a = viableCircles[i]!;
      if (!viableCircle(a, max)) continue;
      for (let j = i + 1; j < viableCircles.length; j++) {
        const b = viableCircles[j]!;
        if (!viableCircle(b, max)) continue;
        const previousDistance = state.distance;
        for (const hit of circleIntersection(a.circle, b.circle)) {
          consider(hit, "intersection");
          if (optimal()) return state.best;
        }
        if (state.distance !== previousDistance) {
          max = Math.sqrt(state.distance + tie);
          if (!viableCircle(a, max)) break;
        }
      }
    }
  }
  if (state.best) return state.best;
  for (const item of segments) consider(item.closest, "nearest");
  for (const circle of circles) {
    const dx = point.x - circle.center.x,
      dy = point.y - circle.center.y,
      distance = Math.hypot(dx, dy);
    if (distance)
      consider(
        {
          x: circle.center.x + (dx * circle.radius) / distance,
          y: circle.center.y + (dy * circle.radius) / distance,
        },
        "nearest",
      );
  }
  return state.best;
}
