import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DomSnapshot, Rect, Requirement } from '@kernel';
import { inlineMeasureClient } from '@measure';
import { describe, expect, it } from 'vitest';
import { runHandler } from '../../../src/features/run/handlers';
import type { HandlerResult, ResultOutcome, ViewportCtx } from '../../../src/features/run/types';
import { createNodeImageCodec } from '../../helpers/node-codec';
import { imageRef, requirement, thresholds } from '../../helpers/samples';

// Two real design/implementation pairs (1440 x 900, tests/fixtures/realcheck) with deliberate deviations. Each test
// is one deviation the contract can express, measured against the page's DOM snapshot and the design image.

const dir = (set: string, name: string) => join(process.cwd(), 'tests/fixtures/realcheck', set, name);
const codec = createNodeImageCodec();
const png = (set: string, name: string) =>
  codec.pixels(new Blob([readFileSync(dir(set, name))], { type: 'image/png' }));

async function ctx(set: 'a' | 'b', withDom = true): Promise<ViewportCtx> {
  const design = await png(set, 'design.png');
  const capture = await png(set, 'impl.png');
  const dom = JSON.parse(readFileSync(dir(set, 'impl-snapshot.json'), 'utf8')) as DomSnapshot;
  return {
    viewport: 'desktop',
    t: thresholds(),
    m: inlineMeasureClient(),
    ...(withDom && { dom }),
    designImage: imageRef({ width: 1440, height: 900, cssWidth: 1440 }),
    captureImage: imageRef({ width: 1440, height: 900, cssWidth: 1440 }),
    alignment: { ok: true, widthDeltaPct: 0, heightDesign: 900, heightCapture: 900, issues: [] },
    designPx: async () => design,
    capturePx: async () => capture,
  };
}

const done = (r: HandlerResult): ResultOutcome => {
  if (r.kind !== 'result') throw new Error(`expected a result, got ${r.kind}`);
  return r;
};
const nums = (r: ResultOutcome) => r.facts.measurements[0];
const snapped = (rect: Rect) => ({ rect, source: 'snapped' as const });

const GET_STARTED: Rect = { x: 400, y: 317, w: 145, h: 49 };
const SEE_PRICING: Rect = { x: 557, y: 316, w: 148, h: 51 };
const CREATE_BTN: Rect = { x: 510, y: 444, w: 420, h: 48 };

const colourReq = (region: Requirement['region']): Requirement =>
  requirement({
    id: 'R-01',
    category: 'colour',
    statement: 'The primary button uses the brand colour',
    condition: 'The button background is the design colour',
    check: { kind: 'colour', match: { tag: 'button', text: 'Get started' }, property: 'background' },
    region,
  });

describe('pair A (hero card): deviations the contract can express', () => {
  it('button colour blue to pink fails with the measured colour difference', async () => {
    const r = done(await runHandler(colourReq(snapped(GET_STARTED)), await ctx('a')));
    expect(r).toMatchObject({ status: 'fail', confidence: 'high' });
    expect(nums(r)?.observed).toBeGreaterThan(thresholds().colour_delta_e);
    expect(r.statement).toMatch(/colour differs from the design \(deltaE \d/);
  });

  it('the removed See pricing button fails presence in the DOM snapshot', async () => {
    const r = done(
      await runHandler(
        requirement({
          id: 'R-02',
          category: 'presence',
          statement: "The button 'See pricing' is present",
          check: { kind: 'presence', match: { tag: 'button', text: 'See pricing' } },
          region: snapped(SEE_PRICING),
          primary: false,
        }),
        await ctx('a'),
      ),
    );
    expect(r).toMatchObject({ status: 'fail', severity: 'critical' });
  });

  it('the unchanged Get started button is still present (no invented fail)', async () => {
    const r = done(
      await runHandler(
        requirement({
          id: 'R-03',
          category: 'presence',
          check: { kind: 'presence', match: { tag: 'button', text: 'Get started' } },
          region: snapped(GET_STARTED),
        }),
        await ctx('a'),
      ),
    );
    expect(r.status).toBe('pass');
  });

  it('the Get started colour check still gives numbers when its design region is unresolved but the DOM has the button', async () => {
    const r = done(
      await runHandler(colourReq({ unresolved: true, suggested: { x: 395, y: 310, w: 150, h: 60 } }), await ctx('a')),
    );
    // Located by its text in the DOM and measured against the design near the suggestion; a loose region never makes a Fail.
    expect(r.status).toBe('needs-review');
    expect(nums(r)?.observed).toBeGreaterThan(thresholds().colour_delta_e);
    expect(r.confidence).toBe('low');
  });
});

describe('pair B (signup form): deviations the contract can express', () => {
  it('the Create account button 420 px wide in the design and 160 px in the page fails with both numbers', async () => {
    const r = done(
      await runHandler(
        requirement({
          id: 'R-01',
          category: 'size',
          statement: "The 'Create account' button keeps the design's width",
          check: { kind: 'size', match: { tag: 'button', text: 'Create account' }, dimension: 'width' },
          region: snapped(CREATE_BTN),
        }),
        await ctx('b'),
      ),
    );
    expect(r.status).toBe('fail');
    expect(nums(r)).toMatchObject({ design: 420, observed: 160, unit: 'px' });
    expect(r.statement).toMatch(/160 px wide vs 420 px/);
  });

  it('the gap between the Full name and Email fields, 42 px in the design and 34 px in the page, fails with both numbers', async () => {
    const r = done(
      await runHandler(
        requirement({
          id: 'R-02',
          category: 'spacing',
          statement: 'The gap between the form fields matches the design',
          check: {
            kind: 'spacing',
            a: { tag: 'input' },
            b: { tag: 'input' },
            axis: 'y',
            aRect: { x: 510, y: 202, w: 420, h: 46 },
            bRect: { x: 510, y: 290, w: 420, h: 46 },
          },
          region: snapped({ x: 510, y: 202, w: 420, h: 134 }),
        }),
        await ctx('b'),
      ),
    );
    expect(r.status).toBe('fail');
    expect(nums(r)).toMatchObject({ design: 42, observed: 34 });
  });

  it('the nav link gap, 24 px in the design and 20 px... stays measured between the two links', async () => {
    const r = done(
      await runHandler(
        requirement({
          id: 'R-03',
          category: 'spacing',
          check: {
            kind: 'spacing',
            a: { text: 'Home' },
            b: { text: 'Features' },
            axis: 'x',
            aRect: { x: 1167, y: 23, w: 43, h: 18 },
            bRect: { x: 1242, y: 23, w: 63, h: 18 },
          },
          region: snapped({ x: 1167, y: 23, w: 138, h: 18 }),
        }),
        await ctx('b'),
      ),
    );
    expect(nums(r)?.design).toBe(32);
    expect(nums(r)?.observed).toBe(12);
    expect(r.status).toBe('fail');
  });

  it('a size check whose region is unresolved never becomes a Fail, but still says what the page has', async () => {
    const r = done(
      await runHandler(
        requirement({
          id: 'R-04',
          category: 'size',
          check: { kind: 'size', match: { tag: 'button', text: 'Create account' }, dimension: 'width' },
          region: { unresolved: true, suggested: { x: 500, y: 430, w: 440, h: 70 } },
        }),
        await ctx('b'),
      ),
    );
    expect(r.status).toBe('needs-review');
    expect(r.statement).toMatch(/160 px/);
  });

  it('a requirement about an element nothing in the page matches stays Needs review, not Fail, without a region', async () => {
    const r = done(
      await runHandler(
        requirement({
          id: 'R-05',
          category: 'size',
          check: { kind: 'size', match: { text: 'Totally absent' }, dimension: 'width' },
          region: { unresolved: true, suggested: { x: 0, y: 0, w: 10, h: 10 } },
        }),
        await ctx('b'),
      ),
    );
    expect(r.status).toBe('needs-review');
  });
});

describe('text read from the design by a small model', () => {
  const textReq = (expected: string): Requirement =>
    requirement({
      id: 'R-02',
      category: 'content',
      statement: 'The subtext under the main heading is shown',
      check: { kind: 'text', match: { text: 'Turn every' }, expected },
      region: snapped({ x: 400, y: 273, w: 640, h: 27 }),
    });

  it('a one-character misread of the design text is Needs review, not an invented Fail', async () => {
    const r = done(
      await runHandler(
        textReq('Turn every mockup into acheckable contract and keep your pages faithful.'),
        await ctx('a'),
      ),
    );
    expect(r.status).toBe('needs-review');
    expect(r.statement).toMatch(/nearly identical/);
  });

  it('text that really differs is still a Fail with what the page says', async () => {
    const r = done(
      await runHandler(textReq('Join thousands of teams shipping faithful pages every single day.'), await ctx('a')),
    );
    expect(r.status).toBe('fail');
    expect(r.statement).toMatch(/Turn every mockup/);
  });

  it('the exact text passes', async () => {
    const r = done(
      await runHandler(
        textReq('Turn every mockup into a checkable contract and keep your pages faithful.'),
        await ctx('a'),
      ),
    );
    expect(r.status).toBe('pass');
  });
});
