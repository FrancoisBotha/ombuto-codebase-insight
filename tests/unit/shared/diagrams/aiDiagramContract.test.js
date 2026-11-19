// AIDIAG-002 (FR-120, FR-121, NFR-034): the shared contract for AI-assisted
// diagrams — the skeleton the code builds and the JSON output schema the
// model must follow, one per kind.
import { describe, it, expect } from 'vitest';
import {
  AI_DIAGRAM_KINDS,
  OUTPUT_SCHEMAS,
  outputSchemaFor,
  assertSkeleton,
  canonicalSkeletonJson,
  skeletonIds,
  parseDiagramOutput,
  checkOutputShape,
} from '../../../../src/shared/diagrams/aiDiagramContract.js';

const SKELETON = {
  kind: 'domain',
  scopeRef: '',
  elements: [
    { id: 'm:src/auth', kind: 'module', label: 'src/auth', path: 'src/auth/session.js', startLine: 1, endLine: 7 },
    { id: 'm:src/util', kind: 'module', label: 'src/util', path: 'src/util/log.js', startLine: 1, endLine: 1 },
  ],
  edges: [{ id: 'e:1', from: 'm:src/auth', to: 'm:src/util', kind: 'import', path: 'src/auth/session.js', startLine: 1, endLine: 1 }],
};

describe('shared/diagrams/aiDiagramContract', () => {
  it('lists the five AI diagram kinds and an output schema for each', () => {
    expect(AI_DIAGRAM_KINDS).toEqual(['sequence', 'c4', 'domain', 'annotation', 'question']);
    for (const kind of AI_DIAGRAM_KINDS) {
      const schema = outputSchemaFor(kind);
      expect(schema, kind).toBe(OUTPUT_SCHEMAS[kind]);
      expect(schema.type).toBe('object');
      expect(Array.isArray(schema.required)).toBe(true);
    }
    expect(() => outputSchemaFor('bogus')).toThrow(TypeError);
  });

  it('accepts a skeleton whose elements and edges have stable IDs tied to a file and line range', () => {
    expect(() => assertSkeleton(SKELETON)).not.toThrow();
    const ids = skeletonIds(SKELETON);
    expect([...ids.elements]).toEqual(['m:src/auth', 'm:src/util']);
    expect([...ids.edges]).toEqual(['e:1']);
  });

  it.each([
    ['a duplicate id', { ...SKELETON, elements: [SKELETON.elements[0], { ...SKELETON.elements[1], id: 'm:src/auth' }] }],
    ['an element without a path', { ...SKELETON, elements: [{ ...SKELETON.elements[0], path: '' }, SKELETON.elements[1]] }],
    ['a reversed line range', { ...SKELETON, elements: [{ ...SKELETON.elements[0], startLine: 9, endLine: 2 }, SKELETON.elements[1]] }],
    ['a line below 1', { ...SKELETON, elements: [{ ...SKELETON.elements[0], startLine: 0 }, SKELETON.elements[1]] }],
    ['an edge to an unknown element', { ...SKELETON, edges: [{ ...SKELETON.edges[0], to: 'm:nope' }] }],
    ['an unknown kind', { ...SKELETON, kind: 'bogus' }],
  ])('rejects a skeleton with %s', (_name, skeleton) => {
    expect(() => assertSkeleton(skeleton)).toThrow(TypeError);
  });

  it('serialises a skeleton canonically, independent of element and key order', () => {
    const shuffled = {
      edges: SKELETON.edges.map((e) => ({ endLine: e.endLine, ...e })),
      elements: [...SKELETON.elements].reverse(),
      scopeRef: '',
      kind: 'domain',
    };
    expect(canonicalSkeletonJson(shuffled)).toBe(canonicalSkeletonJson(SKELETON));
    const changed = { ...SKELETON, elements: [SKELETON.elements[0], { ...SKELETON.elements[1], endLine: 2 }] };
    expect(canonicalSkeletonJson(changed)).not.toBe(canonicalSkeletonJson(SKELETON));
  });

  it('parses model JSON, including fenced JSON with prose around it', () => {
    const value = { title: 'Domains', domains: [{ id: 'd1', name: 'Auth', members: ['m:src/auth'] }] };
    expect(parseDiagramOutput('domain', JSON.stringify(value))).toEqual({ ok: true, value });
    expect(parseDiagramOutput('domain', `Here you go:\n\`\`\`json\n${JSON.stringify(value)}\n\`\`\`\nDone.`)).toEqual({ ok: true, value });
  });

  it.each([
    ['not JSON', 'domain', 'I think there are two domains.'],
    ['truncated JSON', 'domain', '{"domains": [{"id": "d1"'],
    ['an array', 'domain', '[1, 2]'],
    ['a missing required list', 'domain', '{"title": "x"}'],
    ['a list of the wrong type', 'c4', '{"containers": "all of them", "externals": [], "relationships": []}'],
    ['a missing caption', 'annotation', '{"notes": []}'],
  ])('reports invalid output with a reason: %s', (_name, kind, text) => {
    const r = parseDiagramOutput(kind, text);
    expect(r.ok).toBe(false);
    expect(typeof r.reason).toBe('string');
    expect(r.reason.length).toBeGreaterThan(0);
  });

  it('checks the top-level shape per kind', () => {
    expect(checkOutputShape('sequence', { participants: [], messages: [] }).ok).toBe(true);
    expect(checkOutputShape('c4', { containers: [], externals: [], relationships: [] }).ok).toBe(true);
    expect(checkOutputShape('domain', { domains: [] }).ok).toBe(true);
    expect(checkOutputShape('annotation', { caption: 'c', notes: [] }).ok).toBe(true);
    expect(checkOutputShape('question', { elements: [], edges: [] }).ok).toBe(true);
    expect(checkOutputShape('question', { elements: [] }).ok).toBe(false);
  });
});
