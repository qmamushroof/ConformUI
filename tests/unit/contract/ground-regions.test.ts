import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  type AiRequest,
  DEFAULT_RUNTIME_VALUES,
  type EngineStatus,
  iou,
  type Rect,
  type Requirement,
  type RuntimeConfig,
  type Settings,
} from '@kernel';
import { inlineMeasureClient } from '@measure';
import { beforeAll, describe, expect, it } from 'vitest';
import { createFakeAiEngine, type FakeAiEngine } from '../../../src/app/testing/fake-ai-engine';
import { createContractService } from '../../../src/features/contract';
import { fixedClock, sequentialIds } from '../../helpers/clock-ids';
import { InMemoryBlobStore, InMemoryProjectStore } from '../../helpers/memory-stores';
import { createNodeImageCodec } from '../../helpers/node-codec';
import { designRef, imageRef, project, settings } from '../../helpers/samples';

// Two real design pages (1440 x 900, tests/fixtures/realcheck) and the boxes Gemma 4 returned for them on a device:
// the one-shot list put every box tens of pixels off (above and narrower than the element); asking for each
// element on its own placed it within a few pixels. Regions must resolve from that, not stay "region not found".

type Box = [number, number, number, number];
const fixture = (set: string) =>
  new Blob([readFileSync(join(process.cwd(), 'tests/fixtures/realcheck', set, 'design.png'))], { type: 'image/png' });

const item = (statement: string, text: string, box_2d: Box, over: object = {}) => ({
  category: 'presence',
  statement,
  condition: `The element with the text ${text} is visible`,
  checkKind: 'presence',
  box_2d,
  matchHint: { text },
  ...over,
});

// What the list pass returned (displaced boxes), and what the per-element pass returned.
const LIST_A = [
  item('The header navigation bar is present', 'Acme', [163, 23, 181, 67]),
  item("The page title is 'Ship designs that match'", 'Ship designs that match', [211, 316, 232, 534], {
    category: 'content',
    checkKind: 'text',
    expectedText: 'Ship designs that match',
  }),
  item("The button 'Get started' is present", 'Get started', [371, 283, 395, 396], {
    matchHint: { tag: 'button', text: 'Get started' },
  }),
  item("The button 'See pricing' is present", 'See pricing', [371, 416, 395, 527], {
    matchHint: { tag: 'button', text: 'See pricing' },
  }),
];
const GROUND_A: Record<string, Box> = {
  Acme: [218, 25, 233, 57],
  'Ship designs that match': [354, 276, 376, 534],
  'Get started': [431, 273, 454, 381],
  'See pricing': [440, 434, 464, 515],
};
// Where those elements are in the design (CSS px), from the page that was rendered.
const TRUTH_A: Record<string, Rect> = {
  Acme: { x: 64, y: 23, w: 54, h: 15 },
  'Ship designs that match': { x: 400, y: 224, w: 330, h: 37 },
  'Get started': { x: 400, y: 317, w: 145, h: 49 },
  'See pricing': { x: 557, y: 316, w: 148, h: 51 },
};
const STATEMENT_A: Record<string, string> = {
  Acme: 'header navigation',
  'Ship designs that match': 'page title',
  'Get started': "'Get started'",
  'See pricing': "'See pricing'",
};

const LIST_B = [
  item("The page title is 'Create your account'", 'Create your account', [276, 341, 294, 536], {
    category: 'content',
    checkKind: 'text',
    expectedText: 'Create your account',
  }),
  item("The button 'Create account' is present", 'Create account', [413, 341, 435, 659], {
    matchHint: { tag: 'button', text: 'Create account' },
  }),
];
const GROUND_B: Record<string, Box> = {
  'Create your account': [285, 334, 306, 567],
  'Create account': [512, 395, 548, 636],
};
const TRUTH_B: Record<string, Rect> = {
  'Create your account': { x: 510, y: 128, w: 300, h: 32 },
  'Create account': { x: 510, y: 444, w: 420, h: 48 },
};
const STATEMENT_B: Record<string, string> = {
  'Create your account': 'page title',
  'Create account': "'Create account'",
};

const status: EngineStatus = { device: 'available', deviceImage: true, online: true, cloud: 'enabled' };
const config: RuntimeConfig = { get: () => DEFAULT_RUNTIME_VALUES, refresh: async () => undefined };
const ctx = (s: Partial<Settings> = {}) => ({ settings: settings({ mode: 'auto', ...s }), status });

async function extractFor(
  set: 'a' | 'b',
  list: unknown[],
  ground: Record<string, Box>,
  opts: { groundFails?: boolean } = {},
) {
  const store = new InMemoryProjectStore();
  const blobs = new InMemoryBlobStore();
  const base = createNodeImageCodec();
  const blobId = await blobs.put(fixture(set));
  await store.put(
    project({
      id: 'p',
      designs: [
        designRef({
          id: 'd',
          viewport: 'desktop',
          image: imageRef({ blobId, width: 1440, cssWidth: 1440, height: 900 }),
        }),
      ],
      captures: [],
    }),
  );
  const ai: FakeAiEngine = createFakeAiEngine(
    {
      status: 'available+image',
      outputs: {
        'extract-contract': (req: AiRequest) => ({ requirements: req.user.includes('band 1 of') ? list : [] }),
        'ground-box': (req: AiRequest) => {
          const hit = Object.keys(ground).find((k) => req.user.includes(k));
          return hit ? { box_2d: ground[hit] } : { box_2d: [0, 0, 5, 5] };
        },
      },
      ...(opts.groundFails && { errors: { 'ground-box': 'AI_FAILED' as const } }),
    },
    {},
  );
  const svc = createContractService({
    ai,
    config,
    store,
    blobs,
    // The node codec encodes PNG only; the fake engine does not decode what it is sent.
    codec: { ...base, crop: (b, r, m, _mime, o) => base.crop(b, r, m, 'image/png', o) },
    clock: fixedClock(),
    ids: sequentialIds('c'),
    measure: inlineMeasureClient(),
  });
  const out = await svc.extract('p', ctx(), () => undefined);
  if (out.kind !== 'done') throw new Error(`expected done, got ${out.kind}`);
  return { contract: out.contract, ai };
}

const rectOf = (r: Requirement | undefined): Rect | undefined =>
  r?.region && 'rect' in r.region ? r.region.rect : undefined;
const find = (reqs: Requirement[], text: string) => reqs.find((r) => r.statement.includes(text));

describe('region resolution for on-device boxes (real pages)', () => {
  let a: Awaited<ReturnType<typeof extractFor>>;
  let b: Awaited<ReturnType<typeof extractFor>>;
  beforeAll(async () => {
    a = await extractFor('a', LIST_A, GROUND_A);
    b = await extractFor('b', LIST_B, GROUND_B);
  });

  it('pair A: every requirement resolves to its element within a few pixels', () => {
    for (const [name, truth] of Object.entries(TRUTH_A)) {
      const rect = rectOf(find(a.contract.requirements, STATEMENT_A[name] as string));
      expect(rect, `${name} region`).toBeDefined();
      expect(iou(rect as Rect, truth), `${name} IoU`).toBeGreaterThan(0.6);
    }
  });

  it('pair B: the title and the button resolve to their elements', () => {
    for (const [name, truth] of Object.entries(TRUTH_B)) {
      const rect = rectOf(find(b.contract.requirements, STATEMENT_B[name] as string));
      expect(rect, `${name} region`).toBeDefined();
      expect(iou(rect as Rect, truth), `${name} IoU`).toBeGreaterThan(0.6);
    }
  });

  it('asks the model for each element on its own, with the same square image, after the list', () => {
    const grounds = a.ai.calls.filter((c) => c.task === 'ground-box');
    expect(grounds).toHaveLength(LIST_A.length);
    for (const g of grounds) {
      expect(g.images).toHaveLength(1);
      expect(g.mode).toBe('ONLY_ON_DEVICE');
      expect(g.user).toMatch(/square canvas/);
    }
    const order = a.ai.calls.map((c) => c.task);
    expect(order.indexOf('ground-box')).toBeGreaterThan(order.indexOf('extract-contract'));
  });

  it('keeps the list box and the requirements when the per-element pass fails', async () => {
    const r = await extractFor('a', LIST_A, GROUND_A, { groundFails: true });
    expect(r.contract.requirements.filter((x) => x.label === 'explicit')).toHaveLength(LIST_A.length);
  });

  it('a per-element box outside the picture leaves that requirement unresolved, never pinned to an edge', async () => {
    const r = await extractFor('a', LIST_A, { ...GROUND_A, 'Get started': [990, 990, 1000, 1000] });
    expect(rectOf(find(r.contract.requirements, "'Get started'"))).toBeUndefined();
  });
});

describe('blank bands are not sent to the model', () => {
  it('the 36 px strip of empty page under the card is never asked about (models invent a divider there)', async () => {
    const r = await extractFor('a', LIST_A, GROUND_A);
    const extractCalls = r.ai.calls.filter((c) => c.task === 'extract-contract');
    expect(extractCalls).toHaveLength(1);
    expect(extractCalls[0]?.user).toMatch(/band 1 of 2/);
  });
});
