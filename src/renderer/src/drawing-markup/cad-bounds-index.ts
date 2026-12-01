import type { DrawingPoint } from "../../../shared/drawing-markup/model";
export type CadBounds = [number, number, number, number];

/** Capture block bounds during the first query, not in a separate full-scene build.
 * Subsequent queries skip distant blocks. Source order and exact tests are preserved.
 * Memory is O(n/64); no duplicated grid entries for long lines or large circles.
 */
export function cadBoundsIndex<T>(
  items: readonly T[],
  bounds: (item: T, index: number) => CadBounds,
) {
  let blocks: CadBounds[] | undefined;
  return (point: DrawingPoint, radius: number): T[] => {
    const overlaps = (b: CadBounds) =>
      point.x >= b[0] - radius &&
      point.x <= b[2] + radius &&
      point.y >= b[1] - radius &&
      point.y <= b[3] + radius;
    const found: T[] = [];
    if (!blocks) {
      blocks = [];
      for (let start = 0; start < items.length; start += 64) {
        const box: CadBounds = [Infinity, Infinity, -Infinity, -Infinity];
        for (let i = start; i < Math.min(start + 64, items.length); i++) {
          const item = items[i]!;
          const b = bounds(item, i);
          // Empty geometry cannot enlarge a block, unlike corrupt coordinates.
          if (b[0] > b[2] || b[1] > b[3]) continue;
          // Non-finite imported coordinates cannot poison otherwise valid block bounds.
          if (
            Number.isFinite(b[0]) &&
            Number.isFinite(b[1]) &&
            Number.isFinite(b[2]) &&
            Number.isFinite(b[3])
          ) {
            box[0] = Math.min(box[0], b[0]);
            box[1] = Math.min(box[1], b[1]);
            box[2] = Math.max(box[2], b[2]);
            box[3] = Math.max(box[3], b[3]);
          } else {
            box[0] = -Infinity;
            box[1] = -Infinity;
            box[2] = Infinity;
            box[3] = Infinity;
          }
          if (overlaps(b)) found.push(item);
        }
        blocks.push(box);
      }
    } else {
      for (let block = 0; block < blocks.length; block++) {
        if (!overlaps(blocks[block]!)) continue;
        for (let i = block * 64; i < Math.min((block + 1) * 64, items.length); i++) {
          const item = items[i]!;
          if (overlaps(bounds(item, i))) found.push(item);
        }
      }
    }
    return found;
  };
}
