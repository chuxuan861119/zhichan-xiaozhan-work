type Point = { x: number; y: number };
type View = { x: number; y: number; width: number; height: number };
type Matrix = Pick<DOMMatrixReadOnly, "a" | "b" | "c" | "d" | "e" | "f">;
type Pair = readonly [Point, Point];
const center = ([a, b]: Pair) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const distance = ([a, b]: Pair) => Math.hypot(a.x - b.x, a.y - b.y);

export function touchCanvasView(
  base: View,
  start: Pair,
  next: Pair,
  inverse: Matrix,
  min: number,
  max: number,
): View {
  const oldCenter = center(start),
    newCenter = center(next);
  const width = Math.max(
    min,
    Math.min(max, (base.width * distance(start)) / Math.max(8, distance(next))),
  );
  const ratio = width / base.width;
  const anchor = {
    x: oldCenter.x * inverse.a + oldCenter.y * inverse.c + inverse.e,
    y: oldCenter.x * inverse.b + oldCenter.y * inverse.d + inverse.f,
  };
  const dx = newCenter.x - oldCenter.x,
    dy = newCenter.y - oldCenter.y;
  return {
    x: anchor.x - (anchor.x - base.x) * ratio - (dx * inverse.a + dy * inverse.c) * ratio,
    y: anchor.y - (anchor.y - base.y) * ratio - (dx * inverse.b + dy * inverse.d) * ratio,
    width,
    height: base.height * ratio,
  };
}

/** Own only a two-finger navigation gesture; single-finger CAD editing keeps its existing path. */
export function installTabletCanvasTouch(
  canvas: SVGSVGElement,
  options: {
    enabled(): boolean;
    getView(): View;
    limits(view: View): { min: number; max: number };
    cancelPointer(): void;
    apply(view: View): void;
  },
) {
  const fingers = new Map<number, Point>();
  let gesture: {
    ids: [number, number];
    start: Pair;
    view: View;
    inverse: Matrix;
    min: number;
    max: number;
  } | null = null;
  let owned = false,
    suppressClick = false,
    frame = 0;
  let pending: View | null = null;
  const consume = (event: Event) => {
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const flush = () => {
    cancelAnimationFrame(frame);
    frame = 0;
    if (pending) options.apply(pending);
    pending = null;
  };
  const down = (event: PointerEvent) => {
    if (event.pointerType !== "touch") return;
    if (!owned && !options.enabled()) return;
    if (
      event.target instanceof Element &&
      event.target.closest("input,textarea,[contenteditable='true']")
    )
      return;
    if (!fingers.size) suppressClick = false;
    fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (owned) {
      consume(event);
      return;
    }
    if (fingers.size !== 2) return;
    const inverse = canvas.getScreenCTM()?.inverse();
    const ids = [...fingers.keys()] as [number, number];
    const start = ids.map((id) => fingers.get(id)!) as unknown as Pair;
    if (!inverse || distance(start) < 8) return;
    const view = options.getView();
    const limits = options.limits(view);
    options.cancelPointer();
    gesture = { ids, start, view, inverse, ...limits };
    owned = true;
    suppressClick = true;
    for (const id of ids) canvas.setPointerCapture(id);
    consume(event);
  };
  const move = (event: PointerEvent) => {
    if (!fingers.has(event.pointerId)) return;
    fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (!owned) return;
    consume(event);
    if (!gesture) return;
    const next = gesture.ids.map((id) => fingers.get(id));
    if (!next[0] || !next[1]) return;
    pending = touchCanvasView(
      gesture.view,
      gesture.start,
      [next[0], next[1]],
      gesture.inverse,
      gesture.min,
      gesture.max,
    );
    if (!frame) frame = requestAnimationFrame(flush);
  };
  const end = (event: PointerEvent) => {
    if (!fingers.has(event.pointerId)) return;
    fingers.delete(event.pointerId);
    if (!owned) return;
    consume(event);
    flush();
    gesture = null;
    if (!fingers.size) owned = false;
  };
  const click = (event: Event) => {
    if (suppressClick) {
      suppressClick = false;
      consume(event);
    }
  };
  const lost = (event: PointerEvent) => {
    if (!owned || !fingers.has(event.pointerId)) return;
    flush();
    fingers.clear();
    gesture = null;
    owned = false;
  };
  canvas.addEventListener("pointerdown", down, true);
  canvas.addEventListener("pointermove", move, true);
  canvas.addEventListener("pointerup", end, true);
  canvas.addEventListener("pointercancel", end, true);
  canvas.addEventListener("click", click, true);
  canvas.addEventListener("lostpointercapture", lost, true);
  return () => {
    cancelAnimationFrame(frame);
    pending = null;
    gesture = null;
    fingers.clear();
    canvas.removeEventListener("pointerdown", down, true);
    canvas.removeEventListener("pointermove", move, true);
    canvas.removeEventListener("pointerup", end, true);
    canvas.removeEventListener("pointercancel", end, true);
    canvas.removeEventListener("click", click, true);
    canvas.removeEventListener("lostpointercapture", lost, true);
  };
}
