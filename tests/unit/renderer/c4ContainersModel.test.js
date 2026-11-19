// Architecture → C4 · Containers view model (epic 18 AIDIAG-007, FR-123):
// the stored AI result becomes nodes, a system boundary and labelled
// relationships; the inspector lists the selected node's relationships; the
// notice strip names the model and adds dropped / out-of-date; graph steps get labels.
import { describe, it, expect } from 'vitest';
import {
  buildC4View, c4NodeStyle, c4Relationships, c4Notice, aiDiagramStepLabel, defaultC4Selection,
} from '../../../src/renderer/lib/c4ContainersModel.js';
import { c4Result } from '../../fixtures/c4/c4Result.js';

describe('c4ContainersModel · buildC4View', () => {
  it('turns containers and externals into nodes with their kinds', () => {
    const v = buildC4View(c4Result());
    const byId = Object.fromEntries(v.nodes.map((n) => [n.id, n]));
    expect(Object.keys(byId).sort()).toEqual(['api', 'db', 'external:stripe', 'worker']);
    expect(byId.api).toMatchObject({ kind: 'container', title: 'API', sub: 'Container · Node.js', desc: 'REST API for orders', inBoundary: true });
    expect(byId.db).toMatchObject({ kind: 'database', title: 'Orders DB', inBoundary: true });
    expect(byId['external:stripe']).toMatchObject({ kind: 'external', title: 'Stripe', sub: 'External System', desc: 'Payments', inBoundary: false });
  });

  it('maps relationship ends that are member elements to their container, and keeps labels', () => {
    const v = buildC4View(c4Result());
    expect(v.edges.map((e) => [e.from, e.to, e.label])).toEqual([
      ['api', 'db', 'Reads / writes'],
      ['api', 'external:stripe', 'Charges'],
      ['worker', 'db', 'Writes'],
    ]);
    for (const e of v.edges) expect(Number.isFinite(e.x1) && Number.isFinite(e.y2)).toBe(true);
  });

  it('places containers inside the boundary and externals outside it', () => {
    const v = buildC4View(c4Result());
    const b = v.boundary;
    for (const n of v.nodes) {
      const inside = n.x > b.x && n.x < b.x + b.w && n.y > b.y && n.y < b.y + b.h;
      expect(inside).toBe(n.inBoundary);
    }
    expect(v.width).toBeGreaterThan(b.x + b.w);
    expect(v.height).toBeGreaterThanOrEqual(b.y + b.h);
  });

  it('shows a skeleton element that a relationship names but no container holds, with its code label', () => {
    const r = c4Result();
    r.diagram.containers = r.diagram.containers.filter((c) => c.id !== 'worker');
    r.diagram.relationships.push({ from: 'module:src/worker', to: 'db', label: 'Polls' });
    const v = buildC4View(r);
    const n = v.nodes.find((x) => x.id === 'module:src/worker');
    expect(n).toMatchObject({ kind: 'container', title: 'src/worker' });
    expect(v.edges.some((e) => e.from === 'module:src/worker' && e.label === 'Polls')).toBe(true);
  });

  it('a person element renders as a person; unknown relationship ends and self-links are skipped', () => {
    const r = c4Result();
    r.skeleton = { ...r.skeleton, elements: [...r.skeleton.elements, { id: 'person:customer', kind: 'person', label: 'Customer' }] };
    r.diagram.externals.push({ id: 'person:customer', name: 'Customer' });
    r.diagram.relationships.push({ from: 'person:customer', to: 'api', label: 'Uses' }, { from: 'ghost', to: 'api' }, { from: 'module:src/api', to: 'api' });
    const v = buildC4View(r);
    expect(v.nodes.find((n) => n.id === 'person:customer').kind).toBe('person');
    expect(v.edges.some((e) => e.from === 'ghost')).toBe(false);
    expect(v.edges.some((e) => e.from === e.to)).toBe(false);
  });

  it('returns null without a result or diagram', () => {
    expect(buildC4View(null)).toBeNull();
    expect(buildC4View({ diagram: null })).toBeNull();
  });

  it('defaults the selection to the first container', () => {
    expect(defaultC4Selection(buildC4View(c4Result()))).toBe('api');
    expect(defaultC4Selection(null)).toBeNull();
  });
});

describe('c4ContainersModel · styles follow the handoff', () => {
  it('people round, systems blue-bordered, externals dashed grey, databases raised cards', () => {
    expect(c4NodeStyle('person').borderRadius).toBe('999px');
    expect(c4NodeStyle('container')).toMatchObject({ borderColor: 'var(--om-blue)', borderStyle: 'solid' });
    expect(c4NodeStyle('external')).toMatchObject({ borderColor: 'var(--om-gray-400)', borderStyle: 'dashed', background: 'var(--om-tone-neutral-bg)' });
    expect(c4NodeStyle('database').background).toBe('var(--om-card-raised)');
    expect(c4NodeStyle('database').boxShadow).toBeTruthy();
    expect(c4NodeStyle('container', true).borderColor).toBe('var(--om-mint)');
  });
});

describe('c4ContainersModel · inspector relationships', () => {
  it('lists the selected node relationships with direction, other end and label', () => {
    const v = buildC4View(c4Result());
    expect(c4Relationships(v, 'db')).toEqual([
      { dir: '←', other: 'API', label: 'Reads / writes' },
      { dir: '←', other: 'Job Worker', label: 'Writes' },
    ]);
    expect(c4Relationships(v, 'api')).toEqual([
      { dir: '→', other: 'Orders DB', label: 'Reads / writes' },
      { dir: '→', other: 'Stripe', label: 'Charges' },
    ]);
    expect(c4Relationships(null, 'api')).toEqual([]);
  });
});

describe('c4ContainersModel · notice strip', () => {
  it('names the model and the provider, and adds dropped and out-of-date when they apply', () => {
    const n = c4Notice(c4Result());
    expect(n.text).toBe('Structure traced from code; labels and grouping written by qwen2.5-coder-3b. Check against source before sharing.');
    expect(n.dropped).toBeNull();
    expect(n.outOfDate).toBe(false);
    expect(n.meta).toContain('On-device');
    expect(n.meta).toContain('qwen2.5-coder-3b');
    expect(n.meta).toContain('abcdef1');
    const m = c4Notice(c4Result({ dropped: 3, outOfDate: true }));
    expect(m.dropped).toBe('3 items dropped by validation');
    expect(m.outOfDate).toBe(true);
    expect(c4Notice(c4Result({ dropped: 1 })).dropped).toBe('1 item dropped by validation');
    expect(c4Notice(null)).toBeNull();
  });
});

describe('c4ContainersModel · graph step labels', () => {
  it('labels each diagram graph step', () => {
    expect(aiDiagramStepLabel('building_skeleton')).toBe('Building skeleton');
    expect(aiDiagramStepLabel('retrieving')).toBe('Retrieving snippets');
    expect(aiDiagramStepLabel('checking')).toBe('Checking with the outbound guard');
    expect(aiDiagramStepLabel('generating')).toBe('Generating');
    expect(aiDiagramStepLabel('validating')).toBe('Validating');
    expect(aiDiagramStepLabel('mystery')).toBe('mystery');
  });
});
