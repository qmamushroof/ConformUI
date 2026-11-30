import type {
  DomElement,
  Measurement,
  Oklab,
  Rect,
  Requirement,
  RequirementResult,
  RgbaImage,
  Severity,
} from '@kernel';
import { contentBounds, gapBetween, geometryMeasurement, growFill } from '@measure';
import { resultFromOutcome } from './findings';
import {
  norm,
  observedColour,
  parseColour,
  resolvedRect,
  roundRect,
  scaleOf,
  signedPct,
  sizeSeverity,
  subject,
  union,
} from './handlers';
import type { Facts, ResultOutcome, ViewportCtx } from './types';

// Derived measured checks (SPEC-RUN-14). Where a Requirement's design region is resolved and the DOM snapshot holds the
// matching element, the same element is also compared on size, colour, text size, spacing, padding and horizontal
// position. Design and implementation are read the same way (box against box, ink against ink), so a faithful page
// reads as equal and only a real difference is reported. Pure over its inputs; no clock, no randomness.

const MAX_PER_ELEMENT = 3;
const MAX_PER_VIEWPORT = 12;
/** Pixel slack on top of the percentage tolerances: one rendering step is never a deviation. */
const SLACK_PX = 2;
/** Boxes and text smaller than this carry too little signal to compare. */
const MIN_BOX_PX = 8;
const MIN_INK_PX = 7;
const TEXT_INSET = 4;
const INK_PAD = 3;
const MIN_FILL_DELTA = 0.012;
const FILL_TOLERANCE = 0.006;
/** Text colour is read from antialiased pixels: it gets more room than a flat fill. */
const TEXT_COLOUR_FACTOR = 1.5;
const SAME_SHIFT_PX = 2;
const MIN_REGION_PX = 4;
const ASPECT_TOLERANCE = 0.06;
const comparableSize = (region: Rect, box: Rect): boolean =>
  box.w > 0 &&
  box.h > 0 &&
  region.w / box.w <= 15 &&
  box.w / region.w <= 15 &&
  region.h / box.h <= 5 &&
  box.h / region.h <= 5;

type Kind = 'size' | 'colour' | 'text-size' | 'spacing' | 'padding' | 'position';
type Matcher = Parameters<ViewportCtx['m']['matchElements']>[1];

interface Anchor {
  req: Requirement;
  el: DomElement;
  /** The design region, in capture pixels. */
  region: Rect;
  /** Design-side and implementation-side rects that mean the same thing (box for box, ink for ink). */
  design?: Rect;
  impl?: Rect;
  implSource: 'dom-snapshot' | 'capture-image';
  boxLike: boolean;
  hasChildren: boolean;
  own?: { lab: Oklab; css: string };
}

interface Draft {
  anchor: Anchor;
  id: string;
  kind: Kind;
  suffix: string;
  outcome: ResultOutcome;
  rank: number;
}

const grow = (r: Rect, m: number): Rect => ({ x: r.x - m, y: r.y - m, w: r.w + 2 * m, h: r.h + 2 * m });
const shrink = (r: Rect, m: number): Rect => ({
  x: r.x + m,
  y: r.y + m,
  w: Math.max(0, r.w - 2 * m),
  h: Math.max(0, r.h - 2 * m),
});
const overlap1 = (a0: number, a1: number, b0: number, b1: number) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
const SEVERITY_RANK: Record<Severity, number> = { critical: 0, major: 1, minor: 2 };
const px = (n: number) => `${Math.round(n)} px`;
const dist = (a: Oklab, b: Oklab) => Math.hypot(a.L - b.L, a.a - b.a, a.b - b.b);
const round3 = (n: number) => Math.round(n * 1000) / 1000;
const round1 = (n: number) => Math.round(n * 10) / 10;

function ancestorIds(dom: NonNullable<ViewportCtx['dom']>, el: DomElement): Set<number> {
  const byIndex = new Map(dom.elements.map((e) => [e.i, e]));
  const out = new Set<number>();
  let p = el.parent === null ? undefined : byIndex.get(el.parent);
  while (p && !out.has(p.i)) {
    out.add(p.i);
    p = p.parent === null ? undefined : byIndex.get(p.parent);
  }
  return out;
}

/** The one visible element a matcher means, or undefined when none or several equally fit (never a guess). */
async function uniqueMatch(v: ViewportCtx, m: Matcher, region: Rect): Promise<DomElement | undefined> {
  if (!v.dom) return undefined;
  const all = (await v.m.matchElements(v.dom, m)).filter((e) => e.visible);
  if (all.length <= 1) return all[0];
  const wanted = m.text ? norm(m.text) : undefined;
  const pool = wanted ? all.filter((e) => norm(e.text ?? e.name ?? '') === wanted) : all;
  if (pool.length === 1) return pool[0];
  const near = (pool.length > 0 ? pool : all).filter((e) => {
    const cx = e.box.x + e.box.w / 2;
    const cy = e.box.y + e.box.h / 2;
    return cx >= region.x && cx < region.x + region.w && cy >= region.y && cy < region.y + region.h;
  });
  return near.length === 1 ? near[0] : undefined;
}

function ownFill(el: DomElement): { lab: Oklab; css: string } | undefined {
  const c = parseColour(el.style.backgroundColor);
  return c && c.alpha >= 0.99 ? { lab: c.lab, css: el.style.backgroundColor } : undefined;
}

/** Matchers a Requirement names, each with the design rect it is about. */
function targets(req: Requirement): { match: Matcher; rect: Rect }[] {
  const c = req.check;
  if (c.kind === 'spacing') {
    return [...(c.aRect ? [{ match: c.a, rect: c.aRect }] : []), ...(c.bRect ? [{ match: c.b, rect: c.bRect }] : [])];
  }
  const rect = resolvedRect(req);
  if (!rect) return [];
  switch (c.kind) {
    case 'presence':
    case 'text':
    case 'size':
    case 'colour':
    case 'dominant-text':
    case 'visible':
    case 'position':
      return [{ match: c.match, rect }];
    default:
      return [];
  }
}

export async function deriveChecks(reqs: Requirement[], v: ViewportCtx, runId: string): Promise<RequirementResult[]> {
  const dom = v.dom;
  if (!dom || !v.designImage || (v.alignment && !v.alignment.ok)) return [];
  const s = scaleOf(v);
  if (s < 0.98 || s > 1.02) return [];
  const [design, capture] = await Promise.all([v.designPx(), v.capturePx()]);
  if (!design || !capture) return [];

  const explicit = reqs.filter((r) => r.accepted && r.label === 'explicit' && r.checkType !== 'judged');
  const t = v.t;

  // ---- anchors: one per DOM element, from the first Requirement that resolves to it ---------------------------------
  const anchors = new Map<number, Anchor>();
  const covered = {
    size: new Set<string>(),
    colour: new Set<string>(),
    type: new Set<number>(),
    pairs: new Set<string>(),
  };
  for (const req of explicit) {
    const found: DomElement[] = [];
    for (const tg of targets(req)) {
      const region = { x: tg.rect.x * s, y: tg.rect.y * s, w: tg.rect.w * s, h: tg.rect.h * s };
      const el = await uniqueMatch(v, tg.match, region);
      if (!el || region.w < MIN_REGION_PX || region.h < MIN_REGION_PX) continue;
      // A region of a very different size than the element is not this element (a wrong or loose region).
      if (!comparableSize(region, el.box)) continue;
      found.push(el);
      if (req.check.kind === 'size') covered.size.add(`${el.i}:${req.check.dimension}`);
      if (req.check.kind === 'dominant-text') covered.type.add(el.i);
      if (req.check.kind === 'colour') covered.colour.add(`${el.i}:${req.check.property}`);
      if (anchors.has(el.i)) continue;
      const fill = ownFill(el);
      const ancestorBg = observedColour(
        dom,
        { ...el, style: { ...el.style, backgroundColor: 'rgba(0, 0, 0, 0)' } },
        'background',
      );
      const distinct = fill !== undefined && (!ancestorBg || dist(fill.lab, ancestorBg) > MIN_FILL_DELTA);
      anchors.set(el.i, {
        req,
        el,
        region,
        boxLike: el.kind === 'button' || el.kind === 'control' || distinct,
        hasChildren: dom.elements.some((c) => c.parent === el.i),
        implSource: 'dom-snapshot',
        ...(fill && { own: fill }),
      });
    }
    if (req.check.kind === 'spacing' && found.length === 2 && found[0] && found[1])
      covered.pairs.add([found[0].i, found[1].i].sort((a, b) => a - b).join('-'));
  }
  if (anchors.size === 0) return [];

  // ---- comparable rects ------------------------------------------------------------------------------------------
  for (const a of anchors.values()) {
    if (a.boxLike) {
      a.design = a.region;
      a.impl = a.el.box;
    } else if (!a.hasChildren && (a.el.text ?? '').trim() !== '') {
      const d = contentBounds(design, grow(a.region, INK_PAD));
      const c = contentBounds(capture, grow(a.el.box, INK_PAD));
      if (d && c && !d.touchesEdge && !c.touchesEdge) {
        a.design = d.rect;
        a.impl = c.rect;
        a.implSource = 'capture-image';
      }
    }
  }

  const drafts: Draft[] = [];
  const draft = (a: Anchor, kind: Kind, suffix: string, outcome: ResultOutcome) => {
    drafts.push({
      anchor: a,
      id: `${a.req.id}+${suffix}`,
      kind,
      suffix,
      outcome,
      rank: SEVERITY_RANK[outcome.severity ?? 'minor'],
    });
  };
  const wordsOf = (a: Anchor) => {
    const text = (a.el.text ?? a.el.name ?? '').trim();
    return text !== '' ? `"${text.length > 40 ? `${text.slice(0, 39)}…` : text}"` : `the <${a.el.tag}>`;
  };
  const name = (a: Anchor) => (a.hasChildren && !a.req.primary ? `The <${a.el.tag}>` : subject(a.req, undefined, a.el));
  const stateOf = (a: Anchor, m: Measurement[], extra: Partial<Facts> = {}): Facts => ({
    measurements: m,
    selector: a.el.selector,
    designCrop: roundRect(a.design ?? a.region),
    captureCrop: roundRect(a.impl ?? a.el.box),
    ...extra,
  });
  const textBearing = (a: Anchor) => !a.hasChildren && (a.el.text ?? '').trim() !== '';

  // ---- size (box-like elements) ------------------------------------------------------------------------------------
  for (const a of anchors.values()) {
    if (!a.boxLike || !a.design || !a.impl) continue;
    for (const dimension of ['width', 'height'] as const) {
      if (covered.size.has(`${a.el.i}:${dimension}`)) continue;
      const dv = dimension === 'width' ? a.design.w : a.design.h;
      const ov = dimension === 'width' ? a.impl.w : a.impl.h;
      if (dv < MIN_BOX_PX || ov < MIN_BOX_PX) continue;
      const { measurement, pass } = geometryMeasurement('size', `${name(a)} ${dimension}`, dv, ov, 'dom-snapshot', t);
      if (pass || Math.abs(measurement.delta ?? 0) <= SLACK_PX) continue;
      const p = measurement.deltaPct ?? 0;
      draft(a, 'size', dimension, {
        kind: 'result',
        status: 'fail',
        confidence: 'high',
        severity: sizeSeverity(p, t.major_deviation_pct),
        statement: `${name(a)} is ${measurement.observed} px ${dimension === 'width' ? 'wide' : 'high'} vs ${measurement.design} px in the design (${signedPct(p)}), measured from DOM snapshot.`,
        fix: `Make \`${a.el.selector}\` ${measurement.design} px ${dimension} (or match the design's ${dimension} rule) at a ${dom.viewport.width} px viewport.`,
        facts: stateOf(a, [measurement]),
      });
    }
  }

  // ---- colour -----------------------------------------------------------------------------------------------------------
  const colourDraft = (a: Anchor, part: 'fill' | 'text', de: number, limit: number, confidence: 'high' | 'medium') => {
    const val = round3(de);
    const label = part === 'fill' ? 'background' : 'text';
    draft(a, 'colour', part, {
      kind: 'result',
      status: 'fail',
      confidence,
      severity: de > 3 * limit ? 'major' : 'minor',
      statement: `${name(a)} ${label} colour differs from the design (deltaE ${val.toFixed(2)} vs a limit of ${limit}), measured from ${part === 'fill' ? 'DOM snapshot and design image' : 'the design and capture images'}.`,
      fix: `Use the design's ${label} colour on \`${a.el.selector}\`.`,
      facts: stateOf(a, [
        {
          name: `${name(a)} ${label} colour`,
          design: 0,
          observed: val,
          unit: 'deltaE',
          delta: val,
          source: { design: 'design-image', observed: part === 'fill' ? 'dom-snapshot' : 'capture-image' },
        },
      ]),
    });
  };
  for (const a of anchors.values()) {
    if (a.boxLike && a.own && !covered.colour.has(`${a.el.i}:background`)) {
      const de = dist(await v.m.dominantColour(design, a.region, 'background'), a.own.lab);
      if (de > t.colour_delta_e) colourDraft(a, 'fill', de, t.colour_delta_e, 'high');
    }
    if (textBearing(a) && a.design && !covered.colour.has(`${a.el.i}:text`)) {
      const own = parseColour(a.el.style.color);
      const area = a.boxLike ? shrink(a.design, TEXT_INSET) : a.design;
      if (own && own.alpha >= 0.99 && area.h >= MIN_INK_PX) {
        const limit = round3(t.colour_delta_e * TEXT_COLOUR_FACTOR);
        const implArea = a.boxLike ? shrink(a.impl as Rect, TEXT_INSET) : (a.impl as Rect);
        // Both sides must show text; a flat fill has no text colour to compare.
        if (!contentBounds(design, area) || !contentBounds(capture, implArea)) continue;
        const seen = await v.m.dominantColour(capture, implArea, 'text');
        const de = dist(await v.m.dominantColour(design, area, 'text'), seen);
        if (de > limit) colourDraft(a, 'text', de, limit, 'medium');
      }
    }
  }

  // ---- text size: ink height of the design against ink height of the page ---------------------------------------
  for (const a of anchors.values()) {
    if (!textBearing(a) || covered.type.has(a.el.i)) continue;
    const fs = a.el.style.fontSize;
    const lines =
      (a.el.box.h - a.el.style.paddingTop - a.el.style.paddingBottom) / (a.el.style.lineHeight ?? fs * 1.25);
    if (fs <= 0 || (!a.boxLike && lines > 1.6)) continue;
    const dBox = a.boxLike ? shrink(a.region, TEXT_INSET) : grow(a.region, INK_PAD);
    const cBox = a.boxLike ? shrink(a.el.box, TEXT_INSET) : grow(a.el.box, INK_PAD);
    if (dBox.w < MIN_BOX_PX || dBox.h < MIN_BOX_PX || cBox.w < MIN_BOX_PX || cBox.h < MIN_BOX_PX) continue;
    const d = contentBounds(design, dBox);
    const c = contentBounds(capture, cBox);
    if (!d || !c || d.touchesEdge || c.touchesEdge) continue;
    const dh = d.rect.h;
    const ch = c.rect.h;
    if (dh < MIN_INK_PX || ch < MIN_INK_PX) continue;
    // The same words at another size change width and height together; when they do not, the words differ.
    const hRatio = ch / dh;
    if (Math.abs(c.rect.w / d.rect.w / hRatio - 1) > ASPECT_TOLERANCE) continue;
    const p = round1((hRatio - 1) * 100);
    if (Math.abs(ch - dh) <= SLACK_PX || Math.abs(p) <= t.size_tolerance_pct) continue;
    const wide = d.rect.w >= 60;
    const est = Math.round(fs / (wide ? c.rect.w / d.rect.w : hRatio));
    draft(a, 'text-size', 'font-size', {
      kind: 'result',
      status: 'fail',
      confidence: 'medium',
      severity: Math.abs(p) >= t.major_deviation_pct ? 'major' : 'minor',
      statement: `${name(a)} is set at ${px(fs)} but its text is about ${px(est)} in the design (text height ${dh} px in the design vs ${ch} px in the page, ${signedPct(p)}), measured from images and DOM snapshot.`,
      fix: `Set the font size of \`${a.el.selector}\` to about ${est} px.`,
      facts: stateOf(
        a,
        [
          {
            name: `${name(a)} text height`,
            design: dh,
            observed: ch,
            unit: 'px',
            delta: ch - dh,
            deltaPct: p,
            source: { design: 'design-image', observed: 'capture-image' },
          },
        ],
        { designCrop: roundRect(d.rect), captureCrop: roundRect(c.rect) },
      ),
    });
  }

  // ---- spacing between neighbours ------------------------------------------------------------------------------------
  // Ink of the same words at the same size agrees in both images; when it does not, the region or the text differs and
  // positions and gaps read from it would mislead.
  const agrees = (a: Anchor) => {
    const d = a.design as Rect;
    const i = a.impl as Rect;
    return (
      a.boxLike || (Math.abs(d.w - i.w) <= Math.max(3, 0.15 * d.w) && Math.abs(d.h - i.h) <= Math.max(3, 0.15 * d.h))
    );
  };
  const comparable = [...anchors.values()].filter((a) => a.design && a.impl && agrees(a));
  const rowMember = new Set<number>();
  const inkIn = (img: RgbaImage, r: Rect) => (r.w > 0 && r.h > 0 ? contentBounds(img, r)?.rect : undefined);
  const sameStuff = (p: Rect | undefined, q: Rect | undefined) =>
    (!p && !q) || (p !== undefined && q !== undefined && Math.abs(p.w - q.w) <= 3 && Math.abs(p.h - q.h) <= 3);
  const axisOf = (p: Rect, q: Rect): 'x' | 'y' | undefined => {
    const ox = overlap1(p.x, p.x + p.w, q.x, q.x + q.w);
    const oy = overlap1(p.y, p.y + p.h, q.y, q.y + q.h);
    if (ox >= 0.5 * Math.min(p.w, q.w) && oy === 0) return 'y';
    if (oy >= 0.5 * Math.min(p.h, q.h) && ox === 0) return 'x';
    return undefined;
  };
  const liesBetween = (o: Anchor, a: Anchor, b: Anchor, axis: 'x' | 'y'): boolean => {
    const within = (r: Rect, p: Rect, q: Rect) => {
      const lo = axis === 'y' ? Math.min(p.y + p.h, q.y + q.h) : Math.min(p.x + p.w, q.x + q.w);
      const hi = axis === 'y' ? Math.max(p.y, q.y) : Math.max(p.x, q.x);
      const centre = axis === 'y' ? r.y + r.h / 2 : r.x + r.w / 2;
      return centre > lo && centre < hi;
    };
    return (
      within(o.design as Rect, a.design as Rect, b.design as Rect) ||
      within(o.impl as Rect, a.impl as Rect, b.impl as Rect)
    );
  };
  const between = (img: RgbaImage, axis: 'x' | 'y', p: Rect, q: Rect): Rect | undefined => {
    if (axis === 'y') {
      const [top, bottom] = p.y <= q.y ? [p, q] : [q, p];
      const x0 = Math.max(p.x, q.x);
      const x1 = Math.min(p.x + p.w, q.x + q.w);
      return inkIn(img, { x: x0, y: top.y + top.h, w: x1 - x0, h: bottom.y - (top.y + top.h) });
    }
    const [left, right] = p.x <= q.x ? [p, q] : [q, p];
    const y0 = Math.max(p.y, q.y);
    const y1 = Math.min(p.y + p.h, q.y + q.h);
    return inkIn(img, { x: left.x + left.w, y: y0, w: right.x - (left.x + left.w), h: y1 - y0 });
  };
  for (let i = 0; i < comparable.length; i++) {
    for (let j = i + 1; j < comparable.length; j++) {
      const a = comparable[i] as Anchor;
      const b = comparable[j] as Anchor;
      if (ancestorIds(dom, a.el).has(b.el.i) || ancestorIds(dom, b.el).has(a.el.i)) continue;
      const da = a.design as Rect;
      const db = b.design as Rect;
      const ia = a.impl as Rect;
      const ib = b.impl as Rect;
      const axis = axisOf(da, db);
      if (!axis || axis !== axisOf(ia, ib)) continue;
      const aFirst = axis === 'y' ? da.y <= db.y : da.x <= db.x;
      if (aFirst !== (axis === 'y' ? ia.y <= ib.y : ia.x <= ib.x)) continue;
      if (axis === 'x') {
        rowMember.add(a.el.i);
        rowMember.add(b.el.i);
      }
      if (comparable.some((o) => o !== a && o !== b && liesBetween(o, a, b, axis))) continue;
      if (covered.pairs.has([a.el.i, b.el.i].sort((p, q) => p - q).join('-'))) continue;
      const dGap = Math.round(gapBetween(da, db, axis));
      const oGap = Math.round(gapBetween(ia, ib, axis));
      // The space between must hold the same thing in both images, else another element sits there in one of them.
      if (dGap > 0 && oGap > 0 && !sameStuff(between(design, axis, da, db), between(capture, axis, ia, ib))) continue;
      const word = axis === 'y' ? 'vertical' : 'horizontal';
      const fromDom = a.implSource === 'dom-snapshot' && b.implSource === 'dom-snapshot';
      const { measurement, pass } = geometryMeasurement(
        'gap',
        `${word} gap`,
        dGap,
        oGap,
        fromDom ? 'dom-snapshot' : 'capture-image',
        t,
      );
      if (pass || Math.abs(measurement.delta ?? 0) <= SLACK_PX) continue;
      const p = measurement.deltaPct ?? 0;
      const [x, y] = aFirst ? [a, b] : [b, a];
      draft(y, 'spacing', `gap-${x.req.id}`, {
        kind: 'result',
        status: 'fail',
        confidence: fromDom ? 'high' : 'medium',
        severity: Math.abs(p) >= 2 * t.major_deviation_pct ? 'major' : 'minor',
        statement: `The ${word} gap between ${wordsOf(x)} and ${wordsOf(y)} is ${measurement.observed} px vs ${measurement.design} px in the design (${signedPct(p)}), measured from ${fromDom ? 'DOM snapshot' : 'images and DOM snapshot'}.`,
        fix: `Set the space between \`${x.el.selector}\` and \`${y.el.selector}\` to ${measurement.design} px.`,
        facts: {
          measurements: [measurement],
          selector: y.el.selector,
          designCrop: union([da, db]) as Rect,
          captureCrop: union([ia, ib]) as Rect,
        },
      });
    }
  }

  // Text ink bounds cover every line (ragged ends included); they give a trustworthy right edge only when the words
  // wrapped the same way, i.e. the ink is the same size in both images.
  const sameInk = (a: Anchor) => {
    if (a.implSource !== 'capture-image' || !a.design || !a.impl) return false;
    const near = (x: number, y: number) => Math.abs(x - y) <= Math.max(SLACK_PX, 0.06 * Math.max(x, y));
    return near(a.design.w, a.impl.w) && near(a.design.h, a.impl.h);
  };

  // ---- padding of a filled container against its content ---------------------------------------------------------
  for (const c of anchors.values()) {
    if (!c.own || !c.hasChildren) continue;
    const kids = comparable.filter((k) => k.el.i !== c.el.i && ancestorIds(dom, k.el).has(c.el.i));
    if (kids.length === 0) continue;
    const seed = union(kids.map((k) => k.design as Rect)) as Rect;
    const trusted = c.req.region && 'rect' in c.req.region && c.req.region.source !== 'snapped';
    const cd = trusted ? c.region : growFill(design, grow(seed, 2), c.own.lab, FILL_TOLERANCE);
    const ci = c.el.box;
    if (cd.w <= seed.w && cd.h <= seed.h) continue;
    const sides = [
      { side: 'left', pick: (r: Rect) => r.x, edgeD: cd.x, edgeI: ci.x, dir: 1, best: Math.min, atImage: cd.x <= 0 },
      { side: 'top', pick: (r: Rect) => r.y, edgeD: cd.y, edgeI: ci.y, dir: 1, best: Math.min, atImage: cd.y <= 0 },
      {
        side: 'right',
        pick: (r: Rect) => r.x + r.w,
        edgeD: cd.x + cd.w,
        edgeI: ci.x + ci.w,
        dir: -1,
        best: Math.max,
        atImage: cd.x + cd.w >= design.width,
      },
      {
        side: 'bottom',
        pick: (r: Rect) => r.y + r.h,
        edgeD: cd.y + cd.h,
        edgeI: ci.y + ci.h,
        dir: -1,
        best: Math.max,
        atImage: cd.y + cd.h >= design.height,
      },
    ] as const;
    const measured: { side: string; d: number; o: number; fail: boolean }[] = [];
    for (const sd of sides) {
      if (sd.atImage) continue;
      // The content nearest this edge, taken from the design and read again on the page.
      const nearest = kids.reduce((p, q) =>
        sd.best(sd.pick(p.design as Rect), sd.pick(q.design as Rect)) === sd.pick(p.design as Rect) ? p : q,
      );
      if (sd.side === 'right' && !nearest.boxLike && !sameInk(nearest)) continue;
      const dEdge = sd.pick(nearest.design as Rect);
      const iEdge = sd.pick(nearest.impl as Rect);
      const dPad = Math.round((dEdge - sd.edgeD) * sd.dir);
      const oPad = Math.round((iEdge - sd.edgeI) * sd.dir);
      if (dPad < 0 || oPad < 0 || dPad > 400) continue;
      // Nothing else may sit between the container edge and that content, in either image.
      const band = (edge: number, inner: number, r: Rect): Rect => {
        const [lo, hi] = edge <= inner ? [edge, inner] : [inner, edge];
        return sd.side === 'left' || sd.side === 'right'
          ? { x: lo, y: r.y, w: hi - lo, h: r.h }
          : { x: r.x, y: lo, w: r.w, h: hi - lo };
      };
      if (
        dPad > 0 &&
        oPad > 0 &&
        !sameStuff(
          inkIn(design, shrink(band(sd.edgeD, dEdge, nearest.design as Rect), 1)),
          inkIn(capture, shrink(band(sd.edgeI, iEdge, nearest.impl as Rect), 1)),
        )
      )
        continue;
      const { pass } = geometryMeasurement('gap', 'padding', dPad, oPad, 'dom-snapshot', t);
      measured.push({ side: sd.side, d: dPad, o: oPad, fail: !pass && Math.abs(oPad - dPad) > SLACK_PX });
    }
    const failing = measured.filter((m) => m.fail);
    const relative = (m: { d: number; o: number }) => Math.abs(m.o - m.d) / Math.max(1, m.d);
    const worst = failing.reduce<(typeof failing)[number] | undefined>(
      (p, q) => (!p || relative(q) > relative(p) ? q : p),
      undefined,
    );
    if (!worst) continue;
    const p = round1(((worst.o - worst.d) / Math.max(1, worst.d)) * 100);
    draft(c, 'padding', 'padding', {
      kind: 'result',
      status: 'fail',
      confidence: 'medium',
      severity: Math.abs(p) >= 2 * t.major_deviation_pct ? 'major' : 'minor',
      statement: `${name(c)} has different inner padding than the design: ${failing.map((m) => `${m.side} ${m.o} px vs ${m.d} px`).join(', ')} (${signedPct(p)} at the largest), measured from DOM snapshot and images.`,
      fix: `Set the padding of \`${c.el.selector}\` to ${failing.map((m) => `${m.side} ${m.d} px`).join(', ')}.`,
      facts: {
        measurements: measured.map(
          (m): Measurement => ({
            name: `${name(c)} ${m.side} padding`,
            design: m.d,
            observed: m.o,
            unit: 'px',
            delta: m.o - m.d,
            deltaPct: round1(((m.o - m.d) / Math.max(1, m.d)) * 100),
            source: { design: 'design-image', observed: 'dom-snapshot' },
          }),
        ),
        selector: c.el.selector,
        designCrop: roundRect(cd),
        captureCrop: roundRect(ci),
      },
    });
  }

  // ---- horizontal position: elements that all moved by the same amount are one finding ---------------------------
  const limit = Math.max(8, 0.02 * dom.viewport.width);
  const area = (r: Rect) => r.w * r.h;
  const moved = comparable
    .filter((a) => !rowMember.has(a.el.i))
    .map((a) => ({ a, dx: Math.round((a.impl as Rect).x - (a.design as Rect).x) }))
    .filter((m) => Math.abs(m.dx) > limit);
  const used = new Set<number>();
  for (const m of moved) {
    if (used.has(m.a.el.i)) continue;
    const group = moved.filter((o) => !used.has(o.a.el.i) && Math.abs(o.dx - m.dx) <= SAME_SHIFT_PX);
    for (const g of group) used.add(g.a.el.i);
    const rep = group.reduce((p, q) => (area(q.a.impl as Rect) > area(p.a.impl as Rect) ? q : p));
    const others = group.length - 1;
    const dX = Math.round((rep.a.design as Rect).x);
    const oX = Math.round((rep.a.impl as Rect).x);
    draft(rep.a, 'position', 'x', {
      kind: 'result',
      status: 'fail',
      confidence: rep.a.implSource === 'dom-snapshot' ? 'high' : 'medium',
      severity: Math.abs(rep.dx) >= 0.1 * dom.viewport.width ? 'major' : 'minor',
      statement: `${name(rep.a)}${others > 0 ? ` and ${others} more ${others === 1 ? 'element' : 'elements'}` : ''} ${others > 0 ? 'sit' : 'sits'} ${Math.abs(rep.dx)} px further ${rep.dx < 0 ? 'left' : 'right'} than in the design (left edge at ${oX} px vs ${dX} px), measured from DOM snapshot and images.`,
      fix: `Move \`${rep.a.el.selector}\` so its left edge is at ${dX} px at a ${dom.viewport.width} px viewport (check the container's alignment and margins).`,
      facts: stateOf(rep.a, [
        {
          name: `${name(rep.a)} left edge`,
          design: dX,
          observed: oX,
          unit: 'px',
          delta: oX - dX,
          source: { design: 'design-image', observed: rep.a.implSource },
        },
      ]),
    });
  }

  // ---- limits and results ------------------------------------------------------------------------------------------------
  const perElement = new Map<number, number>();
  const kept: Draft[] = [];
  const ordered = drafts.map((d, n) => ({ d, n })).sort((p, q) => p.d.rank - q.d.rank || p.n - q.n);
  for (const { d } of ordered) {
    if (kept.length >= MAX_PER_VIEWPORT) break;
    const n = perElement.get(d.anchor.el.i) ?? 0;
    if (n >= MAX_PER_ELEMENT) continue;
    perElement.set(d.anchor.el.i, n + 1);
    kept.push(d);
  }
  return kept.map((d) =>
    resultFromOutcome({
      runId,
      req: {
        ...d.anchor.req,
        id: d.id,
        checkType: 'measured',
        primary: false,
        statement: `${d.anchor.req.statement} (${d.kind === 'text-size' ? 'text size' : d.kind})`,
        condition: conditionOf(d, v),
      },
      outcome: d.outcome,
    }),
  );
}

function conditionOf(d: Draft, v: ViewportCtx): string {
  const w = v.dom?.viewport.width ?? 0;
  const sel = d.anchor.el.selector;
  const at = `at a ${w} px viewport`;
  switch (d.kind) {
    case 'size':
      return `\`${sel}\` ${d.suffix} within ±${v.t.size_tolerance_pct}% of ${d.outcome.facts.measurements[0]?.design} px ${at}.`;
    case 'colour':
      return `\`${sel}\` ${d.suffix === 'fill' ? 'background' : 'text'} colour within deltaE ${v.t.colour_delta_e} of the design.`;
    case 'text-size':
      return `\`${sel}\` text the same size as in the design (within ±${v.t.size_tolerance_pct}%) ${at}.`;
    case 'spacing':
      return `The gap matches the design within ±${v.t.spacing_tolerance_pct}% ${at}.`;
    case 'padding':
      return `\`${sel}\` inner padding within ±${v.t.spacing_tolerance_pct}% of the design ${at}.`;
    default:
      return `\`${sel}\` left edge within ${Math.max(8, Math.round(0.02 * w))} px of the design ${at}.`;
  }
}
