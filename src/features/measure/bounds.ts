import type { Oklab, Rect, RgbaImage } from '@kernel';
import { boxIsEmpty, INK_DISTANCE, toBox } from './ink';
import { oklabDistance, pixelOklab, rgbToOklab } from './oklab';

// Derived-check helpers (SPEC-MEAS-17): the tight bounds of the content inside a rect and the extent of a flat fill.
// Both read the same way on the design and on the capture, so a comparison between the two is like for like.

/** Most frequent 5-bit colour (averaged) of every pixel in the box. */
function fillOf(img: RgbaImage, b: ReturnType<typeof toBox>): Oklab {
  const bins = new Map<number, { n: number; r: number; g: number; b: number }>();
  for (let y = b.y0; y < b.y1; y++) {
    for (let x = b.x0; x < b.x1; x++) {
      const i = (y * img.width + x) * 4;
      const r = img.data[i] ?? 0;
      const g = img.data[i + 1] ?? 0;
      const bl = img.data[i + 2] ?? 0;
      const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (bl >> 3);
      const e = bins.get(key) ?? { n: 0, r: 0, g: 0, b: 0 };
      e.n++;
      e.r += r;
      e.g += g;
      e.b += bl;
      bins.set(key, e);
    }
  }
  let bestKey = -1;
  let best = { n: 0, r: 0, g: 0, b: 0 };
  for (const [key, e] of bins) {
    if (e.n > best.n || (e.n === best.n && key < bestKey)) {
      best = e;
      bestKey = key;
    }
  }
  return rgbToOklab(best.r / best.n, best.g / best.n, best.b / best.n);
}

/**
 * Bounding box of the pixels that differ from the rect's own most frequent colour, in image pixels. `touchesEdge` is
 * true when content reaches the rect's border: it may continue outside, so the bounds are not trustworthy.
 */
export function contentBounds(img: RgbaImage, r: Rect): { rect: Rect; touchesEdge: boolean } | undefined {
  const b = toBox(r, img);
  if (boxIsEmpty(b)) return undefined;
  const fill = fillOf(img, b);
  let x0 = b.x1;
  let y0 = b.y1;
  let x1 = b.x0 - 1;
  let y1 = b.y0 - 1;
  for (let y = b.y0; y < b.y1; y++) {
    for (let x = b.x0; x < b.x1; x++) {
      if (oklabDistance(pixelOklab(img, x, y), fill) <= INK_DISTANCE) continue;
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
    }
  }
  if (x1 < x0) return undefined;
  return {
    rect: { x: x0, y: y0, w: x1 + 1 - x0, h: y1 + 1 - y0 },
    touchesEdge: x0 === b.x0 || y0 === b.y0 || x1 === b.x1 - 1 || y1 === b.y1 - 1,
  };
}

const FILL_SHARE = 0.9;
const FILL_STEP_LIMIT = 2000;

/**
 * Grows `seed` outward, one pixel row or column at a time, while at least 90% of the next line is within `tolerance`
 * (OKLab) of `fill`. Gives the extent of a flat-coloured box (a card) whose content sits inside the seed.
 */
export function growFill(img: RgbaImage, seed: Rect, fill: Oklab, tolerance: number): Rect {
  const b = toBox(seed, img);
  if (boxIsEmpty(b)) return seed;
  const near = (x: number, y: number) => oklabDistance(pixelOklab(img, x, y), fill) <= tolerance;
  const lineOk = (fixed: number, from: number, to: number, horizontal: boolean) => {
    let hit = 0;
    for (let k = from; k < to; k++) if (horizontal ? near(k, fixed) : near(fixed, k)) hit++;
    return to > from && hit >= FILL_SHARE * (to - from);
  };
  let { x0, y0, x1, y1 } = b;
  for (let n = 0; n < FILL_STEP_LIMIT; n++) {
    let moved = false;
    if (x0 > 0 && lineOk(x0 - 1, y0, y1, false)) x0--, (moved = true);
    if (x1 < img.width && lineOk(x1, y0, y1, false)) x1++, (moved = true);
    if (y0 > 0 && lineOk(y0 - 1, x0, x1, true)) y0--, (moved = true);
    if (y1 < img.height && lineOk(y1, x0, x1, true)) y1++, (moved = true);
    if (!moved) break;
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
