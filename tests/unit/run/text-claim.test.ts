import type { JudgeOutput } from '@kernel';
import { describe, expect, it } from 'vitest';
import { crossCheckTextClaim } from '../../../src/features/run/text-claim';
import { domElement, domSnapshot, requirement } from '../../helpers/samples';

// SPEC-RUN-03: a Judged fail that rests on a text difference is cross-checked against the DOM snapshot text.

const dom = (...texts: string[]) => domSnapshot({ elements: texts.map((text) => domElement({ text, name: text })) });
const req = (over: Parameters<typeof requirement>[0] = {}) =>
  requirement({
    id: 'R-09',
    category: 'content',
    checkType: 'judged',
    statement: 'The headline reads "Turn every mockup into a checkable contract"',
    condition: 'The headline text matches the design',
    check: { kind: 'judged', question: 'Does the headline text match?' },
    ...over,
  });
const failOut = (explanation: string, over: Partial<JudgeOutput> = {}): JudgeOutput => ({
  verdict: 'fail',
  confidence: 'high',
  explanation,
  suggestedFix: 'Fix the word.',
  ...over,
});
const PAGE = dom('Turn every mockup into a checkable contract', 'Get started');

describe('crossCheckTextClaim', () => {
  it('a misread "acheckable" that the DOM spells "checkable" on a text requirement becomes pass', () => {
    const out = crossCheckTextClaim(
      failOut('The implementation reads "acheckable" instead of "checkable".'),
      req(),
      PAGE,
    );
    expect(out.verdict).toBe('pass');
  });

  it('the same slip on a requirement with other concerns becomes uncertain', () => {
    const out = crossCheckTextClaim(
      failOut('The implementation reads "acheckable" instead of "checkable".'),
      req({ category: 'typography' }),
      PAGE,
    );
    expect(out.verdict).toBe('uncertain');
  });

  it('a near-identical DOM text (similarity >= 0.9) also downgrades', () => {
    const near = dom('Turn every mockup into a checkable contract.');
    const out = crossCheckTextClaim(failOut('It reads "acheckable".'), req(), near);
    expect(out.verdict).toBe('pass');
  });

  it('a genuine wording change still fails', () => {
    const changed = dom('Turn every mockup into a testable contract', 'Get started');
    const out = crossCheckTextClaim(failOut('It reads "testable" instead of "checkable".'), req(), changed);
    expect(out.verdict).toBe('fail');
  });

  it('a claimed read that the DOM really contains still fails', () => {
    const out = crossCheckTextClaim(
      failOut('It reads "acheckable".'),
      req(),
      dom('Turn every mockup into a acheckable contract'),
    );
    expect(out.verdict).toBe('fail');
  });

  it('keeps the verdict without a DOM snapshot', () => {
    expect(crossCheckTextClaim(failOut('It reads "acheckable".'), req(), undefined).verdict).toBe('fail');
  });

  it('keeps the verdict for an empty explanation, an empty DOM text and an empty design text', () => {
    expect(crossCheckTextClaim(failOut(''), req(), PAGE).verdict).toBe('fail');
    expect(crossCheckTextClaim(failOut('It reads "acheckable".'), req(), dom('', '  ')).verdict).toBe('fail');
    expect(crossCheckTextClaim(failOut('It reads "".'), req({ statement: 'Headline ""' }), PAGE).verdict).toBe('fail');
    expect(crossCheckTextClaim(failOut('It reads "acheckable".'), req(), domSnapshot({ elements: [] })).verdict).toBe(
      'fail',
    );
  });

  it('leaves pass and uncertain verdicts and fails without a quoted claim untouched', () => {
    expect(crossCheckTextClaim(failOut('x', { verdict: 'pass' }), req(), PAGE).verdict).toBe('pass');
    expect(crossCheckTextClaim(failOut('x', { verdict: 'uncertain' }), req(), PAGE).verdict).toBe('uncertain');
    expect(crossCheckTextClaim(failOut('The colour is wrong.'), req(), PAGE).verdict).toBe('fail');
  });
});
