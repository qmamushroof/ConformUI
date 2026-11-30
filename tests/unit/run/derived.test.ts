import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DomSnapshot, Rect, Requirement, RequirementResult } from '@kernel';
import { inlineMeasureClient } from '@measure';
import { describe, expect, it } from 'vitest';
import { deriveChecks } from '../../../src/features/run/derived';
import type { ViewportCtx } from '../../../src/features/run/types';
import { createNodeImageCodec } from '../../helpers/node-codec';
import { imageRef, requirement, thresholds } from '../../helpers/samples';

// Derived measured checks (SPEC-RUN-14) on two real design and implementation pairs (tests/fixtures/realcheck).
// faithful-* is the design page itself rendered and snapshotted: a faithful implementation must give zero Fails.

const dir = (set: string, name: string) => join(process.cwd(), 'tests/fixtures/realcheck', set, name);
const codec = createNodeImageCodec();
const measure = inlineMeasureClient();
const png = (set: string, name: string) =>
  codec.pixels(new Blob([readFileSync(dir(set, name))], { type: 'image/png' }));
const snapshot = (set: string, name: string) => JSON.parse(readFileSync(dir(set, name), 'utf8')) as DomSnapshot;

async function ctx(set: 'a' | 'b', page: 'impl' | 'faithful', over: Partial<ViewportCtx> = {}): Promise<ViewportCtx> {
  const design = await png(set, 'design.png');
  const capture = await png(set, `${page}.png`);
  return {
    viewport: 'desktop',
    t: thresholds(),
    m: measure,
    dom: snapshot(set, `${page === 'impl' ? 'impl' : 'faithful'}-snapshot.json`),
    designImage: imageRef({ width: 1440, height: 900, cssWidth: 1440 }),
    captureImage: imageRef({ width: 1440, height: 900, cssWidth: 1440 }),
    alignment: { ok: true, widthDeltaPct: 0, heightDesign: 900, heightCapture: 900, issues: [] },
    designPx: async () => design,
    capturePx: async () => capture,
    ...over,
  };
}

const grow = (r: Rect, m: number): Rect => ({ x: r.x - m, y: r.y - m, w: r.w + 2 * m, h: r.h + 2 * m });

type Matcher = { tag?: string; text?: string; nth?: number };
const SPECS: Record<'a' | 'b', { id: string; match: Matcher; primary?: boolean }[]> = {
  a: [
    { id: 'R-01', match: { tag: 'section' } },
    { id: 'R-02', match: { tag: 'span', text: 'New release' } },
    { id: 'R-03', match: { tag: 'h1', text: 'Ship designs that match' } },
    { id: 'R-04', match: { tag: 'p', text: 'Turn every mockup' } },
    { id: 'R-05', match: { tag: 'button', text: 'Get started' }, primary: true },
    { id: 'R-06', match: { tag: 'button', text: 'See pricing' } },
    { id: 'R-07', match: { tag: 'a', text: 'Product' } },
    { id: 'R-08', match: { tag: 'a', text: 'Pricing' } },
    { id: 'R-09', match: { tag: 'a', text: 'Docs' } },
  ],
  b: [
    { id: 'R-01', match: { tag: 'a', text: 'Home' } },
    { id: 'R-02', match: { tag: 'a', text: 'Features' } },
    { id: 'R-03', match: { tag: 'a', text: 'Contact' } },
    { id: 'R-04', match: { tag: 'h2', text: 'Create your account' } },
    { id: 'R-05', match: { tag: 'input', nth: 0 } },
    { id: 'R-06', match: { tag: 'input', nth: 1 } },
    { id: 'R-07', match: { tag: 'button', text: 'Create account' }, primary: true },
  ],
};

/** Presence requirements whose regions are what the design-image snapper finds around each element. */
async function contractFor(set: 'a' | 'b', source: 'snapped' | 'user' = 'snapped'): Promise<Requirement[]> {
  const faithful = snapshot(set, 'faithful-snapshot.json');
  const design = await png(set, 'design.png');
  const out: Requirement[] = [];
  for (const spec of SPECS[set]) {
    const [el] = await measure.matchElements(faithful, spec.match);
    if (!el) throw new Error(`fixture element missing: ${spec.id}`);
    const snapped = await measure.snapRegion(design, grow(el.box, 3), thresholds());
    const rect = 'rect' in snapped ? snapped.rect : el.box;
    out.push(
      requirement({
        id: spec.id,
        category: 'presence',
        statement: `The element ${spec.id} is present`,
        condition: 'It is present',
        check: { kind: 'presence', match: spec.match },
        region: { rect: source === 'user' && el.tag === 'section' ? el.box : rect, source },
        primary: spec.primary === true,
      }),
    );
  }
  return out;
}

const fails = (rs: RequirementResult[]) => rs.filter((r) => r.status === 'fail');
const byId = (rs: RequirementResult[], id: string) => rs.find((r) => r.requirementId === id);
const text = (rs: RequirementResult[]) =>
  rs
    .map(
      (r) =>
        `${r.requirementId}: ${r.finding?.statement} ${JSON.stringify(r.finding?.evidence.measurements.map((m) => [m.name.slice(-22), m.design, m.observed]))}`,
    )
    .join('\n');

describe('derived checks on a faithful implementation (no Fail allowed)', () => {
  for (const set of ['a', 'b'] as const) {
    it(`pair ${set}: the faithful page gives zero Fails`, async () => {
      const r = await deriveChecks(await contractFor(set), await ctx(set, 'faithful'), 'run');
      expect(fails(r), text(r)).toHaveLength(0);
      expect(r.length, text(r)).toBeLessThanOrEqual(1);
    });

    it(`pair ${set}: a user-drawn container region gives zero Fails too`, async () => {
      const r = await deriveChecks(await contractFor(set, 'user'), await ctx(set, 'faithful'), 'run');
      expect(fails(r), text(r)).toHaveLength(0);
    });
  }
});

describe('derived checks on the deviated pages', () => {
  it('A: the card padding 24 to 16 px is a Fail with both numbers', async () => {
    const r = await deriveChecks(await contractFor('a'), await ctx('a', 'impl'), 'run');
    const f = byId(r, 'R-01+padding');
    expect(f?.status, text(r)).toBe('fail');
    expect(f?.finding?.statement).toMatch(/left 16 px vs 24 px/);
    expect(f?.finding?.evidence.measurements[0]).toMatchObject({ design: 24, observed: 16 });
  });

  it('A: right padding next to text is measured from text ink, not left out', async () => {
    const r = await deriveChecks(await contractFor('a'), await ctx('a', 'impl'), 'run');
    const names = byId(r, 'R-01+padding')?.finding?.evidence.measurements.map((m) => m.name) ?? [];
    expect(names.some((n) => n.endsWith('right padding'))).toBe(true);
  });

  it('A: the primary button background blue to pink is a Fail', async () => {
    const r = await deriveChecks(await contractFor('a'), await ctx('a', 'impl'), 'run');
    const f = byId(r, 'R-05+fill');
    expect(f?.status, text(r)).toBe('fail');
    expect(f?.finding?.statement).toMatch(/background colour differs from the design \(deltaE \d/);
    expect(f?.finding?.suggestedFix).toMatch(/background colour/);
  });

  it('A: the headline font size 32 to 28 px is a Fail naming both sizes', async () => {
    const r = await deriveChecks(await contractFor('a'), await ctx('a', 'impl'), 'run');
    const f = byId(r, 'R-03+font-size');
    expect(f?.status, text(r)).toBe('fail');
    expect(f?.finding?.statement).toMatch(/set at 28 px but its text is about 32 px/);
  });

  it('B: the nav link gap 32 to 12 px is a Fail', async () => {
    const r = await deriveChecks(await contractFor('b'), await ctx('b', 'impl'), 'run');
    const gaps = r.filter((x) => /^R-0[123]\+gap/.test(x.requirementId));
    expect(gaps.length, text(r)).toBeGreaterThan(0);
    expect(gaps[0]?.finding?.evidence.measurements[0]).toMatchObject({ design: 32, observed: 12 });
  });

  it('B: the field gap 42 to 34 px is a Fail', async () => {
    const r = await deriveChecks(await contractFor('b'), await ctx('b', 'impl'), 'run');
    const f = byId(r, 'R-06+gap-R-05');
    expect(f?.status, text(r)).toBe('fail');
    expect(f?.finding?.evidence.measurements[0]).toMatchObject({ design: 42, observed: 34 });
  });

  it('B: the button width 420 to 160 px is a Fail', async () => {
    const r = await deriveChecks(await contractFor('b'), await ctx('b', 'impl'), 'run');
    const f = byId(r, 'R-07+width');
    expect(f?.status, text(r)).toBe('fail');
    expect(f?.finding?.evidence.measurements[0]).toMatchObject({ design: 420, observed: 160 });
  });

  it('B: the button font size 18 to 14 px is a Fail', async () => {
    const r = await deriveChecks(await contractFor('b'), await ctx('b', 'impl'), 'run');
    const f = byId(r, 'R-07+font-size');
    expect(f?.status, text(r)).toBe('fail');
    expect(f?.finding?.statement).toMatch(/set at 14 px but its text is about 18 px/);
  });

  it('B: the form moved from x 510 to x 120 is one grouped position Fail', async () => {
    const r = await deriveChecks(await contractFor('b'), await ctx('b', 'impl'), 'run');
    const moved = r.filter((x) => x.requirementId.endsWith('+x'));
    expect(moved, text(r)).toHaveLength(1);
    expect(moved[0]?.finding?.statement).toMatch(/390 px further left/);
    expect(moved[0]?.finding?.statement).toMatch(/more element/);
  });

  it('every derived Finding has a statement, a fix, a condition and evidence with both sides', async () => {
    for (const set of ['a', 'b'] as const) {
      const r = await deriveChecks(await contractFor(set), await ctx(set, 'impl'), 'run');
      expect(r.length).toBeGreaterThan(0);
      for (const x of r) {
        expect(x.finding?.statement.length).toBeGreaterThan(10);
        expect(x.finding?.suggestedFix.length).toBeGreaterThan(10);
        expect(x.finding?.condition.length).toBeGreaterThan(5);
        expect(x.finding?.evidence.designCrop).toBeDefined();
        expect(x.finding?.evidence.captureCrop).toBeDefined();
        expect(x.finding?.evidence.measurements.length).toBeGreaterThan(0);
        expect(x.requirementId).toContain('+');
        expect(x.finding?.severity).not.toBe('critical');
      }
    }
  });

  it('does not flood: at most 3 derived results per element and 12 per viewport', async () => {
    for (const set of ['a', 'b'] as const) {
      const r = await deriveChecks(await contractFor(set), await ctx(set, 'impl'), 'run');
      expect(r.length).toBeLessThanOrEqual(12);
      const per = new Map<string, number>();
      for (const x of r) {
        const id = x.requirementId.split('+')[0] as string;
        per.set(id, (per.get(id) ?? 0) + 1);
      }
      for (const n of per.values()) expect(n).toBeLessThanOrEqual(3);
    }
  });

  it('is deterministic', async () => {
    const reqs = await contractFor('b');
    const a = await deriveChecks(reqs, await ctx('b', 'impl'), 'run');
    const b = await deriveChecks(reqs, await ctx('b', 'impl'), 'run');
    expect(b).toEqual(a);
  });
});

describe('derived checks stay silent when they cannot be sure', () => {
  it('gives nothing without a DOM snapshot', async () => {
    const { dom: _dom, ...noDom } = await ctx('b', 'impl');
    expect(await deriveChecks(await contractFor('b'), noDom, 'run')).toEqual([]);
  });

  it('gives nothing for unresolved regions', async () => {
    const reqs = (await contractFor('b')).map((r) => ({
      ...r,
      region: { unresolved: true as const, suggested: { x: 0, y: 0, w: 50, h: 50 } },
    }));
    expect(await deriveChecks(reqs, await ctx('b', 'impl'), 'run')).toEqual([]);
  });

  it('gives nothing when no DOM element matches', async () => {
    const reqs = (await contractFor('b')).map((r) => ({
      ...r,
      check: { kind: 'presence' as const, match: { text: 'Nothing like this' } },
    }));
    expect(await deriveChecks(reqs, await ctx('b', 'impl'), 'run')).toEqual([]);
  });

  it('gives nothing for a match that fits several elements equally', async () => {
    const reqs = (await contractFor('b')).map((r) => ({
      ...r,
      check: { kind: 'presence' as const, match: { tag: 'input' } },
      region: { rect: { x: 0, y: 0, w: 50, h: 50 }, source: 'snapped' as const },
    }));
    expect(await deriveChecks(reqs, await ctx('b', 'impl'), 'run')).toEqual([]);
  });

  it('gives nothing when the capture is misaligned or there is no design', async () => {
    const reqs = await contractFor('b');
    const c = await ctx('b', 'impl');
    const bad = { ok: false, widthDeltaPct: 20, heightDesign: 900, heightCapture: 900, issues: [] };
    expect(await deriveChecks(reqs, { ...c, alignment: bad } as ViewportCtx, 'run')).toEqual([]);
    const { designImage: _d, ...noDesign } = c;
    expect(await deriveChecks(reqs, noDesign, 'run')).toEqual([]);
  });

  it('skips zero-size boxes and tiny regions', async () => {
    const zero = (await contractFor('b')).map((r) => ({
      ...r,
      region: { rect: { x: 510, y: 444, w: 0, h: 0 }, source: 'snapped' as const },
    }));
    expect(await deriveChecks(zero, await ctx('b', 'impl'), 'run')).toEqual([]);
    const tiny = (await contractFor('b')).map((r) => ({
      ...r,
      region: { rect: { x: 510, y: 444, w: 3, h: 3 }, source: 'snapped' as const },
    }));
    expect(await deriveChecks(tiny, await ctx('b', 'impl'), 'run')).toEqual([]);
  });

  it('ignores Inferred, unaccepted and Judged Requirements', async () => {
    const none = (await contractFor('b')).map((r, n) => {
      if (n % 3 === 0) return { ...r, label: 'inferred' as const };
      if (n % 3 === 1) return { ...r, accepted: false };
      return { ...r, checkType: 'judged' as const };
    });
    expect(await deriveChecks(none, await ctx('b', 'impl'), 'run')).toEqual([]);
  });

  it('does not repeat what an explicit size or colour Requirement already checks', async () => {
    const base = await contractFor('b');
    const sizeReq = requirement({
      id: 'R-20',
      category: 'size',
      check: { kind: 'size', match: { tag: 'button', text: 'Create account' }, dimension: 'width' },
      region: base[6]?.region as Requirement['region'],
    });
    const r = await deriveChecks([...base, sizeReq], await ctx('b', 'impl'), 'run');
    expect(r.some((x) => x.requirementId.endsWith('+width'))).toBe(false);

    const baseA = await contractFor('a');
    const colourReq = requirement({
      id: 'R-21',
      category: 'colour',
      check: { kind: 'colour', match: { tag: 'button', text: 'Get started' }, property: 'background' },
      region: baseA[4]?.region as Requirement['region'],
    });
    const a = await deriveChecks([...baseA, colourReq], await ctx('a', 'impl'), 'run');
    expect(a.some((x) => x.requirementId.endsWith('+fill'))).toBe(false);
  });

  it('does not repeat a dominant-text Requirement as a text size Fail', async () => {
    const base = await contractFor('a');
    const dominant = requirement({
      id: 'R-40',
      category: 'typography',
      check: { kind: 'dominant-text', match: { tag: 'h1' } },
      region: base[2]?.region as Requirement['region'],
    });
    const r = await deriveChecks([dominant, ...base.filter((x) => x.id !== 'R-03')], await ctx('a', 'impl'), 'run');
    expect(r.some((x) => x.requirementId.endsWith('+font-size') && x.requirementId.startsWith('R-40'))).toBe(false);
  });

  it('a region that covers more than the element (a logo mark and its words) gives no text size or position Fail', async () => {
    const base = await contractFor('b');
    const wide = base.map((r, n) => {
      const reg = r.region && 'rect' in r.region ? r.region.rect : undefined;
      return n === 0 && reg
        ? { ...r, region: { rect: { ...reg, x: reg.x - 40, w: reg.w + 40 }, source: 'snapped' as const } }
        : r;
    });
    const r = await deriveChecks(wide, await ctx('b', 'faithful'), 'run');
    expect(fails(r), text(r)).toHaveLength(0);
  });

  it('does not repeat an explicit spacing Requirement for the same two elements', async () => {
    const base = await contractFor('b');
    const rectOf = (n: number) => {
      const reg = base[n]?.region;
      return reg && 'rect' in reg ? reg.rect : { x: 0, y: 0, w: 1, h: 1 };
    };
    const spacing = requirement({
      id: 'R-30',
      category: 'spacing',
      check: {
        kind: 'spacing',
        a: { tag: 'a', text: 'Home' },
        b: { tag: 'a', text: 'Features' },
        axis: 'x',
        aRect: rectOf(0),
        bRect: rectOf(1),
      },
    });
    const r = await deriveChecks([...base, spacing], await ctx('b', 'impl'), 'run');
    expect(r.some((x) => x.requirementId === 'R-02+gap-R-01')).toBe(false);
    expect(r.some((x) => x.requirementId === 'R-03+gap-R-02')).toBe(true);
  });
});
