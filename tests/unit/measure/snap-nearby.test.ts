import type { Rect, RgbaImage } from '@kernel';
import { measureApi } from '@measure';
import { describe, expect, it } from 'vitest';
import { solidImage } from '../../helpers/node-codec';
import { thresholds } from '../../helpers/samples';

// SPEC-MEAS-07 (nearby search): a suggestion that misses its element by a few dozen pixels, as on-device models
// do, snaps to the best-matching ink nearby instead of giving up. Anything that is not an element stays unresolved.

const t = thresholds();
type Rgb = [number, number, number];
const paint = (img: RgbaImage, r: Rect, rgb: Rgb) => {
  for (let y = r.y; y < r.y + r.h; y++) {
    for (let x = r.x; x < r.x + r.w; x++) img.data.set([...rgb, 255], (y * img.width + x) * 4);
  }
};
const page = (w = 600, h = 400) => solidImage(w, h, [255, 255, 255, 255]);
const BLUE: Rgb = [26, 95, 208];
const snap = (img: RgbaImage, r: Rect) => measureApi.snapRegion(img, r, t);

describe('SPEC-MEAS-07 nearby search', () => {
  const button: Rect = { x: 200, y: 200, w: 140, h: 48 };
  const withButton = () => {
    const img = page();
    paint(img, button, BLUE);
    return img;
  };

  it('snaps a suggestion that sits 35 px above the element to that element', () => {
    const r = snap(withButton(), { x: 205, y: 125, w: 130, h: 40 });
    expect('rect' in r && r.rect).toEqual(button);
  });

  it('snaps a suggestion shifted sideways and too narrow to the element', () => {
    const r = snap(withButton(), { x: 300, y: 205, w: 60, h: 36 });
    expect('rect' in r && r.rect).toEqual(button);
  });

  it('keeps the exact result when the suggestion already touches the element', () => {
    const r = snap(withButton(), { x: 190, y: 190, w: 160, h: 70 });
    expect('rect' in r && r.rect).toEqual(button);
  });

  it('stays unresolved when nothing is within reach', () => {
    const r = snap(withButton(), { x: 10, y: 10, w: 100, h: 40 });
    expect(r).toEqual({ unresolved: true });
  });

  it('stays unresolved for a blank region on a blank page', () => {
    expect(snap(page(), { x: 100, y: 100, w: 120, h: 60 })).toEqual({ unresolved: true });
  });

  it('stays unresolved for a box fully outside the image', () => {
    expect(snap(withButton(), { x: 900, y: 900, w: 80, h: 40 })).toEqual({ unresolved: true });
    expect(snap(withButton(), { x: -300, y: -200, w: 80, h: 40 })).toEqual({ unresolved: true });
  });

  it('stays unresolved for a box that covers the whole image', () => {
    expect(snap(withButton(), { x: 0, y: 0, w: 600, h: 400 })).toEqual({ unresolved: true });
    expect(snap(withButton(), { x: -20, y: -20, w: 700, h: 500 })).toEqual({ unresolved: true });
  });

  it('picks only the nearer of two adjacent elements, not their union', () => {
    const img = page();
    const left: Rect = { x: 100, y: 200, w: 120, h: 48 };
    const right: Rect = { x: 240, y: 200, w: 120, h: 48 };
    paint(img, left, BLUE);
    paint(img, right, [200, 40, 120]);
    const a = snap(img, { x: 100, y: 130, w: 120, h: 48 });
    expect('rect' in a && a.rect).toEqual(left);
    const b = snap(img, { x: 240, y: 130, w: 120, h: 48 });
    expect('rect' in b && b.rect).toEqual(right);
  });

  it('snaps a tiny element and ignores a one-pixel speck of the same distance', () => {
    const img = page();
    const icon: Rect = { x: 300, y: 150, w: 8, h: 8 };
    paint(img, icon, BLUE);
    paint(img, { x: 330, y: 150, w: 1, h: 1 }, BLUE);
    const r = snap(img, { x: 296, y: 128, w: 16, h: 16 });
    expect('rect' in r && r.rect).toEqual(icon);
  });

  it('does not pick an element of a very different size (a thin rule for a big card)', () => {
    const img = page();
    paint(img, { x: 50, y: 300, w: 500, h: 2 }, BLUE);
    expect(snap(img, { x: 150, y: 120, w: 300, h: 150 })).toEqual({ unresolved: true });
  });

  it('is deterministic', () => {
    const s: Rect = { x: 205, y: 125, w: 130, h: 40 };
    expect(snap(withButton(), s)).toEqual(snap(withButton(), s));
  });
});
