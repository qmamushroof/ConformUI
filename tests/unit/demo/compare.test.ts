import type { Rect, Requirement } from '@kernel';
import { describe, expect, it } from 'vitest';
import { compareWithVerified, describeComparison } from '../../../src/features/demo';

const req = (id: string, over: Partial<Requirement> & { rect?: Rect } = {}): Requirement => {
  const { rect, ...rest } = over;
  return {
    id,
    viewport: 'desktop',
    category: 'size',
    label: 'explicit',
    checkType: 'measured',
    statement: `stmt ${id}`,
    condition: id,
    check: { kind: 'layout-fits' },
    region: { rect: rect ?? { x: 0, y: 0, w: 100, h: 100 }, source: 'sample' },
    accepted: true,
    origin: 'sample',
    ...rest,
  };
};

describe('compare rule (SPEC-DEMO-03)', () => {
  it('empty lists give empty results', () => {
    expect(describeComparison([], [])).toEqual({
      matched: [],
      missing: [],
      extra: [],
    });
  });

  it('a different-category item at IoU 0.7 is matched, not extra', () => {
    const a = req('A', {
      category: 'colour',
      rect: { x: 0, y: 0, w: 70, h: 100 },
    });
    const res = describeComparison([a], [req('V')]);
    expect(res).toEqual({ matched: ['A'], missing: [], extra: [] });
  });

  it('a verified item is never matched twice', () => {
    const res = compareWithVerified(
      [req('A1', { category: 'colour' }), req('A2'), req('A3', { category: 'spacing' })],
      [req('V')],
    );
    expect(res.matched).toHaveLength(1);
    expect(res.extra).toHaveLength(2);
  });

  it('the same category is preferred over a better-overlapping other category', () => {
    const v = [req('V1', { category: 'colour' }), req('V2', { category: 'size', rect: { x: 0, y: 0, w: 60, h: 100 } })];
    expect(compareWithVerified([req('A')], v)).toEqual({
      matched: ['A'],
      missing: ['V1'],
      extra: [],
    });
  });
});
