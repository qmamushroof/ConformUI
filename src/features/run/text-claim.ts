import type { DomSnapshot, JudgeOutput, Requirement } from '@kernel';
import { similarity } from './handlers';

// SPEC-RUN-03: a Judged fail that rests on a text difference is cross-checked against the DOM snapshot text.
// The DOM is the implementation's real text, so a claimed misread (an OCR-style slip such as "acheckable") that the
// DOM contradicts cannot become a Fail. Real wording changes show up in the DOM and keep their Fail.

const RELATED = 0.8;
const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();
/** Case, spacing and punctuation do not count as a text difference. */
const loose = (s: string) => norm(s.replace(/[^\p{L}\p{N}]+/gu, ' '));

/** Strings in straight, curly or back quotes. */
function quoted(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/(?<!\w)(?:"([^"]*)"|“([^”]*)”|‘([^’]*)’|'([^']*)'(?!\w)|`([^`]*)`)/g)) {
    const s = norm(m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5] ?? '');
    if (s !== '') out.push(s);
  }
  return out;
}

export function crossCheckTextClaim(out: JudgeOutput, req: Requirement, dom: DomSnapshot | undefined): JudgeOutput {
  if (out.verdict !== 'fail' || !dom) return out;
  const claims = quoted(out.explanation);
  const designTexts = quoted(
    [req.statement, req.condition, req.check.kind === 'judged' ? req.check.question : ''].join('\n'),
  );
  if (claims.length === 0 || designTexts.length === 0) return out;
  const page = dom.elements.filter((e) => e.visible).map((e) => norm(e.text ?? e.name ?? ''));
  if (page.every((t) => t === '')) return out;

  const refuted = claims.some((x) => {
    if (page.some((t) => t !== '' && loose(t).includes(loose(x)))) return false; // the DOM really has the claimed read
    return designTexts.some((y) => {
      const related = similarity(x, y) >= 0.5 || y.split(' ').some((w) => w.length > 3 && similarity(x, w) >= RELATED);
      return related && page.some((t) => t !== '' && loose(t).includes(loose(y)));
    });
  });
  if (!refuted) return out;
  // Only text was claimed: Pass. A requirement with other concerns: Needs review.
  return req.category === 'content'
    ? { ...out, verdict: 'pass', explanation: '', suggestedFix: '' }
    : { ...out, verdict: 'uncertain' };
}
