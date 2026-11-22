// The evidence ladder (SECF-007, epic 29 §3 Transform, FR-175): confidence
// from the argument's evidence kind, a sanitiser one step down, and reach of
// the enclosing function from production entry points (epic 27).
import { describe, it, expect } from 'vitest';
import {
  confidenceFor,
  findingReach,
  computeSecurityFindings,
} from '../../../../src/worker/transform/securityFindings.js';

const rule = (over = {}) => ({
  id: 'js-child-process-exec',
  language: 'javascript',
  title: 'Shell command built from a value',
  cwe: ['CWE-78'],
  owasp: 'A03',
  severity: 'high',
  baseConfidence: 'low',
  matcher: { kind: 'call', callee: ['exec'], argument: { index: 0, predicate: ['nonliteral', 'interpolated', 'source'] } },
  ...over,
});

const weakHash = rule({
  id: 'js-weak-hash',
  cwe: ['CWE-327', 'CWE-328'],
  owasp: 'A02',
  severity: 'medium',
  matcher: { kind: 'call', callee: ['createHash'], argument: { index: 0, predicate: ['literal'] } },
});

const patternOnly = rule({ id: 'js-insecure-random', matcher: { kind: 'call', callee: ['random'] } });

describe('confidenceFor (the ladder)', () => {
  it('pattern-only matches are low, with evidence "pattern"', () => {
    expect(confidenceFor({ argKind: null, sanitised: false }, patternOnly)).toEqual({ confidence: 'low', evidence: ['pattern'] });
  });

  it('a literal argument is dropped unless the rule asks for literals', () => {
    expect(confidenceFor({ argKind: 'literal', sanitised: false }, rule())).toBeNull();
    expect(confidenceFor({ argKind: 'literal', sanitised: false }, weakHash)).toEqual({ confidence: 'low', evidence: ['literal'] });
  });

  it('a non-literal or interpolated argument is medium', () => {
    expect(confidenceFor({ argKind: 'nonliteral', sanitised: false }, rule()).confidence).toBe('medium');
    expect(confidenceFor({ argKind: 'interpolated', sanitised: false }, rule())).toEqual({ confidence: 'medium', evidence: ['interpolated'] });
  });

  it('a request source in the same function is high', () => {
    expect(confidenceFor({ argKind: 'source', sanitised: false }, rule())).toEqual({ confidence: 'high', evidence: ['source'] });
  });

  it('reach from a production entry point raises a non-literal argument to high', () => {
    const r = confidenceFor({ argKind: 'nonliteral', sanitised: false }, rule(), { entryPointsReached: 3 });
    expect(r).toEqual({ confidence: 'high', evidence: ['nonliteral', 'reach'] });
  });

  it('reach does not raise a literal or pattern-only match, nor a rule with reachPromotes false', () => {
    expect(confidenceFor({ argKind: 'literal', sanitised: false }, weakHash, { entryPointsReached: 2 }).confidence).toBe('low');
    expect(confidenceFor({ argKind: null, sanitised: false }, patternOnly, { entryPointsReached: 2 }).confidence).toBe('low');
    const html = rule({ reachPromotes: false });
    expect(confidenceFor({ argKind: 'nonliteral', sanitised: false }, html, { entryPointsReached: 2 }).confidence).toBe('medium');
  });

  it('a sanitiser lowers the confidence one step and is recorded in the evidence', () => {
    expect(confidenceFor({ argKind: 'source', sanitised: true }, rule())).toEqual({ confidence: 'medium', evidence: ['source', 'sanitiser'] });
    expect(confidenceFor({ argKind: 'interpolated', sanitised: true }, rule())).toEqual({ confidence: 'low', evidence: ['interpolated', 'sanitiser'] });
    expect(confidenceFor({ argKind: 'nonliteral', sanitised: true }, rule(), { entryPointsReached: 1 })).toEqual({
      confidence: 'medium',
      evidence: ['nonliteral', 'reach', 'sanitiser'],
    });
    // Never below low.
    expect(confidenceFor({ argKind: null, sanitised: true }, patternOnly).confidence).toBe('low');
  });
});

// A small graph: two routes whose handlers (1, 2) call run (3) in db.js;
// a test entry calls other (4); a CLI main reaches cli.js by imports only.
const graph = () => ({
  entries: [
    { entryId: 'route:a', kind: 'http_route', path: 'src/routes.js', symbolId: 1 },
    { entryId: 'route:b', kind: 'http_route', path: 'src/routes.js', symbolId: 2 },
    { entryId: 'test:t', kind: 'test', path: 'src/db.test.js', symbolId: 9 },
    { entryId: 'main:cli', kind: 'main', path: 'src/cli.js', symbolId: null },
  ],
  entryFiles: [
    { entryId: 'route:a', path: 'src/routes.js', level: 'call', strong: 1 },
    { entryId: 'route:a', path: 'src/db.js', level: 'call', strong: 1 },
    { entryId: 'route:b', path: 'src/routes.js', level: 'call', strong: 1 },
    { entryId: 'route:b', path: 'src/db.js', level: 'call', strong: 1 },
    { entryId: 'test:t', path: 'src/db.js', level: 'call', strong: 1 },
    { entryId: 'main:cli', path: 'src/cli.js', level: 'import', strong: 1 },
  ],
  callEdges: [
    { fromSymbolId: 1, toSymbolId: 3, resolution: 'import' },
    { fromSymbolId: 2, toSymbolId: 3, resolution: 'import' },
    { fromSymbolId: 9, toSymbolId: 4, resolution: 'exact' },
  ],
  symbols: [
    { id: 1, parentId: null, kind: 'function' },
    { id: 2, parentId: null, kind: 'function' },
    { id: 3, parentId: null, kind: 'function' },
    { id: 4, parentId: null, kind: 'function' },
    { id: 5, parentId: 3, kind: 'function' }, // closure inside run
    { id: 6, parentId: null, kind: 'function' }, // in cli.js
    { id: 9, parentId: null, kind: 'function' },
  ],
});

describe('findingReach (epic 27 flow reach, per enclosing function)', () => {
  it('counts the production entry points whose call walk reaches the function', () => {
    const reachOf = findingReach(graph());
    expect(reachOf('src/db.js', 3)).toEqual({ entryPointsReached: 2, reach: 'call' });
    expect(reachOf('src/db.js', 5)).toEqual({ entryPointsReached: 2, reach: 'call' }); // nested in a reached function
  });

  it('a function only test entry points reach, or none reach, is not reached', () => {
    const reachOf = findingReach(graph());
    expect(reachOf('src/db.js', 4)).toEqual({ entryPointsReached: 0, reach: 'none' });
    expect(reachOf('src/other.js', 7)).toEqual({ entryPointsReached: 0, reach: 'none' });
  });

  it('import-level entry points reach the whole file, as reach import', () => {
    const reachOf = findingReach(graph());
    expect(reachOf('src/cli.js', 6)).toEqual({ entryPointsReached: 1, reach: 'import' });
    expect(reachOf('src/cli.js', null)).toEqual({ entryPointsReached: 1, reach: 'import' });
  });

  it('an import-level entry point with a handler reaches only what its handler reaches', () => {
    const g = graph();
    g.entries.push({ entryId: 'public_api:quiet', kind: 'public_api', path: 'src/db.js', symbolId: 4 });
    g.entryFiles.push({ entryId: 'public_api:quiet', path: 'src/db.js', level: 'import', strong: 1 });
    const reachOf = findingReach(g);
    expect(reachOf('src/db.js', 4)).toEqual({ entryPointsReached: 1, reach: 'call' });
    expect(reachOf('src/db.js', 3)).toEqual({ entryPointsReached: 2, reach: 'call' }); // the routes, not public_api:quiet
  });

  it('top-level code of a file a call walk reaches runs on load: reach import', () => {
    const reachOf = findingReach(graph());
    expect(reachOf('src/db.js', null)).toEqual({ entryPointsReached: 2, reach: 'import' });
  });

  it('name_only edges and weak rows do not count', () => {
    const g = graph();
    g.callEdges = g.callEdges.map((e) => ({ ...e, resolution: 'name_only' }));
    expect(findingReach(g)('src/db.js', 3)).toEqual({ entryPointsReached: 0, reach: 'none' });
  });

  it('without flow data every finding has reach none', () => {
    const reachOf = findingReach({ entries: [], entryFiles: [], callEdges: [], symbols: [] });
    expect(reachOf('src/db.js', 3)).toEqual({ entryPointsReached: 0, reach: 'none' });
  });
});

describe('computeSecurityFindings', () => {
  const rules = new Map([rule(), weakHash, patternOnly].map((r) => [r.id, r]));
  const match = (over) => ({
    path: 'src/db.js',
    language: 'javascript',
    ruleId: 'js-child-process-exec',
    startLine: 4,
    endLine: 4,
    symbolId: 3,
    argKind: 'nonliteral',
    sanitised: 0,
    suppressedInline: 0,
    ...over,
  });

  it('a sink reached from two HTTP routes is high confidence with the route count', () => {
    const { findings } = computeSecurityFindings({ ...graph(), matches: [match()], rules });
    expect(findings).toEqual([
      {
        path: 'src/db.js',
        startLine: 4,
        endLine: 4,
        ruleId: 'js-child-process-exec',
        language: 'javascript',
        cwe: '["CWE-78"]',
        owasp: 'A03',
        severity: 'high',
        confidence: 'high',
        evidence: '["nonliteral","reach"]',
        entryPointsReached: 2,
        reach: 'call',
        symbolId: 3,
        suppressed: 0,
        suppression: null,
      },
    ]);
  });

  it('the same sink with a literal argument is not reported; a literal rule reports it low', () => {
    const { findings, stats } = computeSecurityFindings({
      ...graph(),
      matches: [match({ argKind: 'literal' }), match({ ruleId: 'js-weak-hash', argKind: 'literal', startLine: 9, endLine: 9 })],
      rules,
    });
    expect(findings.map((f) => [f.ruleId, f.confidence])).toEqual([['js-weak-hash', 'low']]);
    expect(stats.droppedLiteral).toBe(1);
  });

  it('without flow data the ladder stops at the same-function source', () => {
    const { findings } = computeSecurityFindings({
      matches: [match(), match({ argKind: 'source', startLine: 6, endLine: 6 })],
      rules,
    });
    expect(findings.map((f) => [f.confidence, f.reach, f.entryPointsReached])).toEqual([
      ['medium', 'none', 0],
      ['high', 'none', 0],
    ]);
  });

  it('keeps inline-suppressed matches with suppressed = 1 and suppression inline', () => {
    const { findings, stats } = computeSecurityFindings({ ...graph(), matches: [match({ suppressedInline: 1 })], rules });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ suppressed: 1, suppression: 'inline', confidence: 'high' });
    expect(stats.suppressed).toBe(1);
  });

  it('skips matches of rules no longer in the catalogue', () => {
    const { findings, stats } = computeSecurityFindings({ matches: [match({ ruleId: 'js-gone' })], rules });
    expect(findings).toEqual([]);
    expect(stats.unknownRule).toBe(1);
  });
});
