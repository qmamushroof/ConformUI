import type { Rect, RgbaImage, Thresholds } from '@kernel';
import { backgroundOf, boxIsEmpty, inkMask, toBox } from './ink';

// snapRegion (SPEC-MEAS-07): ink mask in the suggested rect + 24 px, gaps <= 6 px closed, 4-connected components,
// union of components touching the suggestion. When that finds nothing believable, the nearest ink component of a
// comparable size within a bounded search is used (models place boxes a few dozen pixels off). Pure and deterministic.

const SEARCH_MARGIN = 24;
const NEAR_MIN = 48;
const NEAR_MAX = 160;
const MAX_GAP = 6;
const MIN_COVER = 0.25;
/** A suggestion covering this much of the image is the page, not an element. */
const WHOLE_IMAGE = 0.9;
/** Size a nearby component may differ from the suggestion by, per side. */
const SIZE_RATIO = 4;
/** A component smaller than this many pixels is a speck, not an element. */
const MIN_COMPONENT_AREA = 6;

function closeRuns(mask: Uint8Array, w: number, h: number): Uint8Array {
  const out = Uint8Array.from(mask);
  const fill = (start: number, step: number, len: number) => {
    let last = -1;
    for (let i = 0; i < len; i++) {
      if (!mask[start + i * step]) continue;
      if (last >= 0 && i - last - 1 <= MAX_GAP) for (let k = last + 1; k < i; k++) out[start + k * step] = 1;
      last = i;
    }
  };
  for (let y = 0; y < h; y++) fill(y * w, 1, w);
  for (let x = 0; x < w; x++) fill(x, w, h);
  return out;
}

const area = (r: Rect) => Math.max(0, r.w) * Math.max(0, r.h);

export function iou(a: Rect, b: Rect): number {
  const iw = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const ih = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  if (iw <= 0 || ih <= 0) return 0;
  const inter = iw * ih;
  return inter / (area(a) + area(b) - inter);
}

/** 4-connected components of the closed ink mask in `margin` around `suggested`, as bboxes in image pixels. */
function components(img: RgbaImage, suggested: Rect, margin: number): Rect[] {
  const box = toBox(suggested, img, margin);
  const w = box.x1 - box.x0;
  const h = box.y1 - box.y0;
  const mask = closeRuns(inkMask(img, box, backgroundOf(img, suggested)), w, h);
  const seen = new Uint8Array(mask.length);
  const stack: number[] = [];
  const out: Rect[] = [];
  for (let s = 0; s < mask.length; s++) {
    if (!mask[s] || seen[s]) continue;
    let x0 = w;
    let y0 = h;
    let x1 = -1;
    let y1 = -1;
    seen[s] = 1;
    stack.push(s);
    while (stack.length > 0) {
      const p = stack.pop() as number;
      const px = p % w;
      const py = (p - px) / w;
      x0 = Math.min(x0, px);
      x1 = Math.max(x1, px);
      y0 = Math.min(y0, py);
      y1 = Math.max(y1, py);
      for (const [nx, ny] of [
        [px - 1, py],
        [px + 1, py],
        [px, py - 1],
        [px, py + 1],
      ] as const) {
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const n = ny * w + nx;
        if (mask[n] && !seen[n]) {
          seen[n] = 1;
          stack.push(n);
        }
      }
    }
    out.push({ x: x0 + box.x0, y: y0 + box.y0, w: x1 + 1 - x0, h: y1 + 1 - y0 });
  }
  return out;
}

/** True when a component runs into the search window (not the image edge): it may continue beyond it. */
function clippedByWindow(c: Rect, window: Rect, img: RgbaImage): boolean {
  const left = c.x <= window.x && window.x > 0;
  const top = c.y <= window.y && window.y > 0;
  const right = c.x + c.w >= window.x + window.w && window.x + window.w < img.width;
  const bottom = c.y + c.h >= window.y + window.h && window.y + window.h < img.height;
  return left || top || right || bottom;
}

const grow = (r: Rect, m: number): Rect => ({ x: r.x - m, y: r.y - m, w: r.w + 2 * m, h: r.h + 2 * m });

const touches = (c: Rect, s: Rect) => c.x < s.x + s.w && c.x + c.w > s.x && c.y < s.y + s.h && c.y + c.h > s.y;

/** The component of a comparable size whose centre is closest to the suggestion's, if any is within reach. */
function nearest(comps: Rect[], s: Rect, reach: number): Rect | undefined {
  const cx = s.x + s.w / 2;
  const cy = s.y + s.h / 2;
  let best: Rect | undefined;
  let bestD = Number.POSITIVE_INFINITY;
  for (const c of comps) {
    if (area(c) < MIN_COMPONENT_AREA) continue;
    const wr = c.w / s.w;
    const hr = c.h / s.h;
    if (wr < 1 / SIZE_RATIO || wr > SIZE_RATIO || hr < 1 / SIZE_RATIO || hr > SIZE_RATIO) continue;
    const gapX = Math.max(0, Math.max(c.x - (s.x + s.w), s.x - (c.x + c.w)));
    const gapY = Math.max(0, Math.max(c.y - (s.y + s.h), s.y - (c.y + c.h)));
    if (Math.hypot(gapX, gapY) > reach) continue;
    const d = Math.hypot(c.x + c.w / 2 - cx, c.y + c.h / 2 - cy);
    if (d < bestD) {
      best = c;
      bestD = d;
    }
  }
  return best;
}

export function snapRegion(
  img: RgbaImage,
  suggested: Rect,
  t: Thresholds,
): { rect: Rect; iou: number } | { unresolved: true } {
  const unresolved = { unresolved: true } as const;
  const clamped = toBox(suggested, img);
  if (boxIsEmpty(clamped)) return unresolved;
  const covered = ((clamped.x1 - clamped.x0) * (clamped.y1 - clamped.y0)) / (img.width * img.height);
  if (covered >= WHOLE_IMAGE) return unresolved;

  const window0 = grow(suggested, SEARCH_MARGIN);
  const near = components(img, suggested, SEARCH_MARGIN).filter((c) => touches(c, suggested));
  const clipped = near.some((c) => clippedByWindow(c, window0, img));
  let fallback: { rect: Rect; iou: number } | undefined;
  if (near.length > 0) {
    const x0 = Math.min(...near.map((c) => c.x));
    const y0 = Math.min(...near.map((c) => c.y));
    const x1 = Math.max(...near.map((c) => c.x + c.w));
    const y1 = Math.max(...near.map((c) => c.y + c.h));
    const rect: Rect = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    const score = iou(rect, suggested);
    const inside =
      rect.x >= suggested.x &&
      rect.y >= suggested.y &&
      rect.x + rect.w <= suggested.x + suggested.w &&
      rect.y + rect.h <= suggested.y + suggested.h;
    if (score >= t.snap_min_iou || (inside && area(rect) >= MIN_COVER * area(suggested))) {
      // Cut by the search window, the union may be only part of the element: look wider before believing it.
      if (!clipped) return { rect, iou: score };
      fallback = { rect, iou: score };
    }
  }

  const reach = Math.min(NEAR_MAX, Math.max(NEAR_MIN, 1.25 * Math.max(suggested.w, suggested.h)));
  let margin = reach;
  let found = nearest(components(img, suggested, margin), suggested, reach);
  // A component that runs into the window continues beyond it: widen the window until it is whole (bounded).
  for (let i = 0; found && i < 3 && clippedByWindow(found, grow(suggested, margin), img); i++) {
    margin += reach;
    found = nearest(components(img, suggested, margin), suggested, margin);
  }
  if (found) return { rect: found, iou: iou(found, suggested) };
  return fallback ?? unresolved;
}
