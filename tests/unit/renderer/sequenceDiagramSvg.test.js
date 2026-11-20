// @vitest-environment happy-dom
// CALLG-006 (epic 19 FR-133, handoff §12 Renderers): the sequence renderer.
// buildSequenceView lays out participants, dashed lifelines, numbered
// messages, dashed returns, self-calls and condition frames; diagramSvg draws
// it as the standalone SVG the Epic 17 .svg / .png exports write, escaped
// like every other diagram (NFR-032).
import { describe, it, expect, afterEach } from 'vitest';
import {
  buildSequenceView,
  SEQ_PARTICIPANT_WIDTH,
  SEQ_PARTICIPANT_HEIGHT,
} from '../../../src/renderer/lib/sequenceDiagramModel.js';
import { diagramSvg, svgToPng, setPngRasteriser } from '../../../src/renderer/lib/diagramSvg.js';
import { requestFlowModel, hostileRequestFlowModel, unavailableSequenceModel, HOSTILE } from '../../fixtures/diagrams/sequenceModels.js';
import { emptySequence } from '../../../src/shared/diagrams/sequenceModel.js';

afterEach(() => setPngRasteriser(null));

const ALLOWED = new Set(['svg', 'defs', 'marker', 'path', 'circle', 'rect', 'line', 'text', 'tspan', 'g', 'title']);

describe('buildSequenceView', () => {
  const view = buildSequenceView(requestFlowModel());

  it('puts the participants in a row, left to right, with a dashed lifeline each', () => {
    expect(view.participants.map((p) => p.label)).toEqual(['routes/orders.js', 'OrderService', 'OrderRepo', 'pg']);
    const xs = view.participants.map((p) => p.x);
    expect([...xs].sort((a, b) => a - b)).toEqual(xs);
    for (const p of view.participants) {
      expect(p.w).toBe(SEQ_PARTICIPANT_WIDTH);
      expect(p.h).toBe(SEQ_PARTICIPANT_HEIGHT);
      expect(p.y).toBe(0);
    }
    expect(view.lifelines).toHaveLength(4);
    for (const [i, l] of view.lifelines.entries()) {
      expect(l.x).toBe(view.participants[i].cx);
      expect(l.y1).toBe(SEQ_PARTICIPANT_HEIGHT);
      expect(l.y2).toBeGreaterThan(Math.max(...view.messages.map((m) => m.y)));
      expect(l.dash).toBeTruthy();
    }
  });

  it('numbers calls, dashes returns and loops self-calls back to the same lifeline', () => {
    const byId = Object.fromEntries(view.messages.map((m) => [m.id, m]));
    expect(view.messages.map((m) => m.id)).toEqual(['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8']);
    const ys = view.messages.map((m) => m.y);
    expect([...ys].sort((a, b) => a - b)).toEqual(ys);
    expect(new Set(ys).size).toBe(ys.length);

    expect(byId.m1).toMatchObject({ kind: 'call', number: 1, self: false, dash: null, label: 'createOrder(req.body)' });
    expect(byId.m1.title).toContain('src/routes/orders.js:12');
    expect(byId.m5).toMatchObject({ kind: 'return', number: null, label: 'QueryResult' });
    expect(byId.m5.dash).toBeTruthy();
    // a return points from callee back to caller
    const pg = view.participants[3].cx;
    const repo = view.participants[2].cx;
    expect(byId.m5.d.startsWith(`M${pg} `)).toBe(true);
    expect(byId.m5.d).toContain(`H${repo}`);

    expect(byId.m2.self).toBe(true);
    const svc = view.participants[1].cx;
    expect(byId.m2.d).toMatch(new RegExp(`^M${svc} [\\d.]+H[\\d.]+V[\\d.]+H${svc}$`));
  });

  it('frames conditional messages with their condition', () => {
    expect(view.blocks.map((b) => [b.kind, b.label])).toEqual([
      ['opt', 'input.valid'],
      ['loop', 'for each line'],
    ]);
    const opt = view.blocks[0];
    for (const id of ['m3', 'm4', 'm5', 'm6']) {
      const m = view.messages.find((x) => x.id === id);
      expect(m.y).toBeGreaterThan(opt.y);
      expect(m.y).toBeLessThan(opt.y + opt.h);
    }
    const m1 = view.messages.find((x) => x.id === 'm1');
    expect(m1.y < opt.y || m1.y > opt.y + opt.h).toBe(true);
  });

  it('is deterministic and fits everything in its width and height', () => {
    expect(buildSequenceView(requestFlowModel())).toEqual(view);
    for (const p of view.participants) expect(p.x + p.w).toBeLessThanOrEqual(view.width);
    for (const b of view.blocks) expect(b.x + b.w).toBeLessThanOrEqual(view.width);
    expect(view.height).toBeGreaterThanOrEqual(Math.max(...view.lifelines.map((l) => l.y2)));
  });

  it('draws participants with no messages', () => {
    const v = buildSequenceView(emptySequence('request_flow', null, null));
    expect(v.participants).toEqual([]);
    expect(v.messages).toEqual([]);
  });
});

describe('diagramSvg for a sequence', () => {
  it('draws a standalone SVG without a layout', () => {
    const pic = diagramSvg(requestFlowModel(), { readVar: () => '' });
    expect(pic).not.toBeNull();
    expect(pic.svg.startsWith('<?xml')).toBe(true);
    expect(pic.width).toBeGreaterThan(0);
    expect(pic.height).toBeGreaterThan(0);
    const doc = new DOMParser().parseFromString(pic.svg, 'image/svg+xml');
    const root = doc.documentElement;
    expect(root.localName).toBe('svg');
    // four participant boxes, four dashed lifelines
    expect(root.querySelectorAll('g[data-seq="participant"]')).toHaveLength(4);
    const lifelines = root.querySelectorAll('line[data-seq="lifeline"]');
    expect(lifelines).toHaveLength(4);
    for (const l of lifelines) expect(l.getAttribute('stroke-dasharray')).toBeTruthy();
    // eight messages: returns dashed, calls solid, numbers on calls
    const msgs = [...root.querySelectorAll('g[data-seq="message"]')];
    expect(msgs).toHaveLength(8);
    const returns = msgs.filter((g) => g.getAttribute('data-kind') === 'return');
    expect(returns).toHaveLength(3);
    for (const g of returns) expect(g.querySelector('path').getAttribute('stroke-dasharray')).toBeTruthy();
    for (const g of msgs.filter((x) => x.getAttribute('data-kind') === 'call')) expect(g.querySelector('path').getAttribute('stroke-dasharray')).toBeNull();
    expect(msgs.filter((g) => g.getAttribute('data-self') === 'true')).toHaveLength(2);
    expect(pic.svg).toContain('>1.</tspan>');
    expect(pic.svg).toContain('>5.</tspan>');
    expect(root.querySelectorAll('g[data-seq="block"]')).toHaveLength(2);
    expect(pic.svg).toContain('Promise&lt;Order&gt;');
  });

  it('is byte-identical for the same model', () => {
    const a = diagramSvg(requestFlowModel(), { readVar: () => '' });
    expect(diagramSvg(requestFlowModel(), { readVar: () => '' })).toEqual(a);
  });

  it('returns null for an unavailable sequence', () => {
    expect(diagramSvg(unavailableSequenceModel(), { readVar: () => '' })).toBeNull();
  });

  it('escapes hostile names and stays inert (NFR-032)', () => {
    const { svg } = diagramSvg(hostileRequestFlowModel(), { readVar: () => '' });
    expect(svg).not.toMatch(/<script/i);
    const tags = (svg.match(/<[^>]*>/g) ?? []).join('\n');
    expect(tags).not.toMatch(/\son\w+\s*=/i);
    expect(tags).not.toMatch(/href\s*=/i);
    for (const m of tags.matchAll(/url\(([^)]*)\)/g)) expect(m[1]).toMatch(/^#[\w-]+$/);
    const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
    for (const el of [doc.documentElement, ...doc.documentElement.querySelectorAll('*')]) {
      expect(ALLOWED.has(el.localName), el.localName).toBe(true);
    }
    expect(svg).toContain('&lt;script&gt;');
    expect(svg).not.toContain(HOSTILE[1]);
  });

  it('rasterises to PNG through the export path', async () => {
    const pic = diagramSvg(requestFlowModel(), { readVar: () => '' });
    let seen = null;
    setPngRasteriser(async (svg, w, h) => {
      seen = { svg, w, h };
      return new Uint8Array([137, 80, 78, 71]);
    });
    const bytes = await svgToPng(pic.svg, pic.width, pic.height);
    expect([...bytes]).toEqual([137, 80, 78, 71]);
    expect(seen).toEqual({ svg: pic.svg, w: pic.width * 2, h: pic.height * 2 });
  });
});
