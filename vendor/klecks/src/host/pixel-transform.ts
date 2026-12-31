import { invertKlecksTransform, klecksTransformPixelBounds, type KlecksTransformMatrix, type KlecksTransformBounds } from '../../../../src/renderer/src/design-patent/correction/klecks-transform';

export type TransformedPixels = { canvas: HTMLCanvasElement; x: number; y: number };
export function opaquePixelBounds(source: HTMLCanvasElement): KlecksTransformBounds | null {
    const width = source.width, height = source.height;
    if (width < 1 || height < 1 || width > 10000 || height > 10000 || width * height > 40000000) throw new Error('Invalid pixel bounds dimensions');
    const input = source.getContext('2d');
    if (!input) throw new Error('Transform source context unavailable');
    let left = width, top = height, right = -1, bottom = -1;
    // Read bounded bands. Once both horizontal edges are known, only the last
    // nonempty row remains to be found, so search from the bottom instead.
    for (let start = 0; start < height; start += 128) {
        const rows = Math.min(128, height - start);
        const pixels = input.getImageData(0, start, width, rows).data;
        for (let row = 0; row < rows; row++) {
            const offset = row * width * 4 + 3;
            let first = 0, last = width - 1;
            while (first < width && !pixels[offset + first * 4]) first++;
            if (first === width) continue;
            while (last > first && !pixels[offset + last * 4]) last--;
            left = Math.min(left, first);
            right = Math.max(right, last);
            top = Math.min(top, start + row);
            bottom = start + row;
        }
        if (left === 0 && right === width - 1) {
            for (let end = height; end > start + rows; end -= 128) {
                const from = Math.max(start + rows, end - 128);
                const tail = input.getImageData(0, from, width, end - from).data;
                for (let i = tail.length - 1; i >= 0; i -= 4) {
                    if (tail[i]) return { left, top, width, height: from + Math.floor(i / (4 * width)) - top + 1 };
                }
            }
            break;
        }
    }
    return right < left ? null : { left, top, width: right - left + 1, height: bottom - top + 1 };
}
/** New owned raster only; caller retains the original and must admit its memory reservation first. */
export function transformPixelCanvas(source: HTMLCanvasElement, origin: { x: number; y: number }, matrix: KlecksTransformMatrix, admitBounds?: (bounds: KlecksTransformBounds) => void, knownBounds?: KlecksTransformBounds | null): TransformedPixels | null {
    const width = source.width, height = source.height;
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 || width > 10000 || height > 10000 || width * height > 40000000 ||
        !Number.isFinite(origin.x) || !Number.isFinite(origin.y)) throw new Error('Invalid transform source dimensions or origin');
    invertKlecksTransform(matrix); // Fail before reading pixels when the transform cannot be hit-tested.
    const opaque = knownBounds === undefined ? opaquePixelBounds(source) : knownBounds;
    if (!opaque) return null;
    // Retain transparent neighboring samples for resampling at non-opaque edges.
    const minX = Math.max(0, opaque.left - 2), minY = Math.max(0, opaque.top - 2);
    const maxX = Math.min(width - 1, opaque.left + opaque.width + 1);
    const maxY = Math.min(height - 1, opaque.top + opaque.height + 1);
    const bounds = klecksTransformPixelBounds({ left: origin.x + minX, top: origin.y + minY, width: maxX - minX + 1, height: maxY - minY + 1 }, matrix);
    admitBounds?.(bounds);
    const output = document.createElement('canvas'); output.width = bounds.width; output.height = bounds.height;
    try {
        const context = output.getContext('2d');
        if (!context) throw new Error('Transform output context unavailable');
        // Signed unit-axis permutations map pixel centers exactly: mirrors, quarter
        // turns and integer translations need no resampling. Keep smooth sampling
        // for genuine scaling, rotation or subpixel positioning.
        const pixelAligned = [matrix.a,matrix.b,matrix.c,matrix.d].every(value=>value===-1||value===0||value===1) &&
            Math.abs(matrix.a)+Math.abs(matrix.c)===1 && Math.abs(matrix.b)+Math.abs(matrix.d)===1 &&
            Math.abs(matrix.a)+Math.abs(matrix.b)===1 && Math.abs(matrix.c)+Math.abs(matrix.d)===1 &&
            [matrix.e,matrix.f,origin.x,origin.y].every(Number.isInteger);
        context.imageSmoothingEnabled = !pixelAligned; context.imageSmoothingQuality = 'high';
        context.setTransform(matrix.a, matrix.b, matrix.c, matrix.d, matrix.e - bounds.left, matrix.f - bounds.top);
        context.drawImage(source, origin.x, origin.y);
        return { canvas: output, x: bounds.left, y: bounds.top };
    } catch (error) {
        output.width = 0; output.height = 0; throw error;
    }
}
