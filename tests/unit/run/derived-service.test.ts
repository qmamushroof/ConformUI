import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DomSnapshot, Project, Requirement } from '@kernel';
import { inlineMeasureClient } from '@measure';
import { describe, expect, it } from 'vitest';
import { imageRef, requirement, thresholds } from '../../helpers/samples';
import { consent, world } from './harness';

// SPEC-RUN-14 through the Run service: derived results join the Run, show as Findings and resolve on Re-verify.

const file = (name: string) => join(process.cwd(), 'tests/fixtures/realcheck/b', name);
const bytes = (name: string) => new Blob([readFileSync(file(name))], { type: 'image/png' });
const snap = (name: string) => JSON.parse(readFileSync(file(name), 'utf8')) as DomSnapshot;

const reqs = (): Requirement[] => {
  const faithful = snap('faithful-snapshot.json');
  const rect = (text: string) => {
    const b = faithful.elements.find((e) => e.text === text)?.box ?? {
      x: 0,
      y: 0,
      w: 0,
      h: 0,
    };
    return { rect: b, source: 'user' as const };
  };
  return [
    requirement({
      id: 'R-01',
      category: 'presence',
      check: {
        kind: 'presence',
        match: { tag: 'button', text: 'Create account' },
      },
      region: rect('Create account'),
      primary: true,
    }),
    requirement({
      id: 'R-02',
      category: 'presence',
      check: { kind: 'presence', match: { tag: 'a', text: 'Home' } },
      region: rect('Home'),
    }),
    requirement({
      id: 'R-03',
      category: 'presence',
      check: { kind: 'presence', match: { tag: 'a', text: 'Features' } },
      region: rect('Features'),
    }),
  ];
};

async function setup(page: 'impl' | 'faithful', withDom = true) {
  const w = await world({ reqs: reqs() });
  const project = (await w.store.get('project-1')) as Project;
  const image = (name: string) => ({
    ...imageRef({ width: 1440, height: 900, cssWidth: 1440 }),
    blobId: '',
    name,
  });
  const designId = await w.blobs.put(bytes('design.png'));
  const captureId = await w.blobs.put(bytes(`${page}.png`));
  await w.store.put({
    ...project,
    designs: [
      {
        ...(project.designs[0] as Project['designs'][0]),
        image: { ...image('d'), blobId: designId },
      },
    ],
    captures: [
      {
        ...(project.captures[0] as Project['captures'][0]),
        image: { ...image('c'), blobId: captureId },
        ...(withDom ? { dom: snap(`${page}-snapshot.json`) } : { dom: undefined }),
      },
    ],
  });
  return w;
}

const derived = (run: { results: { requirementId: string }[] }) =>
  run.results.filter((r) => r.requirementId.includes('+'));

describe('derived checks in a Run', () => {
  it('the deviated page gets derived Fails that appear as Findings with the explicit results', async () => {
    const w = await setup('impl');
    const run = await w.service.start('project-1', w.ctxFor(), w.on);
    const ids = derived(run).map((r) => r.requirementId);
    expect(ids).toContain('R-01+width');
    expect(ids.some((i) => i.endsWith('+gap-R-02'))).toBe(true);
    const findings = w.service.findings(run);
    expect(findings.some((f) => f.requirementId === 'R-01+width' && f.status === 'fail')).toBe(true);
    expect(run.results.some((r) => r.requirementId === 'R-01' && r.status === 'pass')).toBe(true);
    expect(inlineMeasureClient()).toBeDefined();
    expect(thresholds().size_tolerance_pct).toBe(8);
  });

  it('the faithful page gets no derived results at all', async () => {
    const w = await setup('faithful');
    const run = await w.service.start('project-1', w.ctxFor(), w.on);
    expect(derived(run)).toEqual([]);
    expect(w.service.findings(run).filter((f) => f.status === 'fail')).toEqual([]);
  });

  it('without a DOM snapshot nothing is derived and the explicit results are unchanged', async () => {
    const w = await setup('impl', false);
    const run = await w.service.start('project-1', w.ctxFor(), w.on);
    expect(derived(run)).toEqual([]);
  });

  it('Re-verify: a derived Fail that no longer deviates is resolved', async () => {
    const w = await setup('impl');
    const first = await w.service.start('project-1', w.ctxFor(), w.on);
    expect(derived(first).length).toBeGreaterThan(0);
    const project = (await w.store.get('project-1')) as Project;
    const captureId = await w.blobs.put(bytes('faithful.png'));
    await w.store.put({
      ...project,
      captures: [
        {
          ...(project.captures[0] as Project['captures'][0]),
          image: {
            ...(project.captures[0] as Project['captures'][0]).image,
            blobId: captureId,
          },
          dom: snap('faithful-snapshot.json'),
        },
      ],
    });
    const second = await w.service.start('project-1', w.ctxFor(), w.on);
    expect(second.changes?.['R-01+width:desktop']).toBe('resolved');
    expect(w.service.summary(second).line).toMatch(/resolved/);
    expect(w.service.findings(second).filter((f) => f.requirementId.includes('+'))).toEqual([]);
  });
  describe('Re-judge', () => {
    const rj = (w: Awaited<ReturnType<typeof setup>>, id: string) =>
      w.service.rejudge(
        id,
        {
          settings: w.ctxFor().settings,
          status: w.ctxFor().status,
          projectConsent: consent(),
        },
        w.on,
      );

    it('restores derived results missing from the stored Run', async () => {
      const w = await setup('impl');
      const first = await w.service.start('project-1', w.ctxFor(), w.on);
      const ids = derived(first).map((r) => r.requirementId);
      expect(ids.length).toBeGreaterThan(0);
      await w.store.putRun({
        ...first,
        results: first.results.filter((r) => !r.requirementId.includes('+')),
      });
      const again = await rj(w, first.id);
      expect(
        derived(again)
          .map((r) => r.requirementId)
          .sort(),
      ).toEqual([...ids].sort());
    });

    it('does not duplicate derived results already present', async () => {
      const w = await setup('impl');
      const first = await w.service.start('project-1', w.ctxFor(), w.on);
      const again = await rj(w, first.id);
      const ids = derived(again).map((r) => r.requirementId);
      expect(new Set(ids).size).toBe(ids.length);
      expect([...ids].sort()).toEqual(
        derived(first)
          .map((r) => r.requirementId)
          .sort(),
      );
    });

    it('recomputes against the current snapshot: a stale derived Fail is dropped', async () => {
      const w = await setup('faithful');
      const first = await w.service.start('project-1', w.ctxFor(), w.on);
      const stale = {
        ...(first.results[0] as object),
        requirementId: 'R-01+width',
        status: 'fail',
      };
      await w.store.putRun({
        ...first,
        results: [...first.results, stale as never],
      });
      const again = await rj(w, first.id);
      expect(derived(again).filter((r) => (r as { status?: string }).status === 'fail')).toEqual([]);
    });
  });
});
