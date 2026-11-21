// CMAP-003 (epic 26 §3, FR-164, NFR-051): parsing the CLI reply into the map
// JSON and HTML, the schema check, validation against the analysed commit
// (raw_tree_entry, raw_symbol, file content, exclusions), the edge checks
// against metric_call_edge / metric_import_edge, the flow checks against the
// computed entry points and the call graph, coverage, and the computed facts
// per node.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  extractReplyText,
  parseCodemapOutput,
  checkCodemapSchema,
  validateCodemap,
  CODEMAP_MAX_HTML_BYTES,
} from '../../../../../src/main/ai/codemap/codemapValidate.js';
import { makeTempDb, COMMIT_A } from '../../queries/seedInsightDb.js';
import { seedValidationFixture, fixtureMap, replyOf, INVENTED_ENTRY, HTTP, MAIN, CLI, API } from './codemapValidateFixture.js';

let t;
let db;
beforeEach(() => {
  t = makeTempDb();
  db = t.db;
  seedValidationFixture(db, COMMIT_A);
});
afterEach(() => t.cleanup());

const validate = (map = fixtureMap(COMMIT_A), opts = {}) => validateCodemap(db, map, { commitSha: COMMIT_A, excluded: ['vendor/'], ...opts });
const reasons = (list) => list.map((x) => x.reason);

describe('parsing the reply blocks (AC1)', () => {
  const MAP = { a: 1 };
  const reply = replyOf(MAP, '<p>hi</p>');

  it('reads the two marked blocks from plain reply text', () => {
    const out = parseCodemapOutput(reply);
    expect(out.ok).toBe(true);
    expect(out.json).toEqual(MAP);
    expect(out.html).toBe('<p>hi</p>');
  });

  it('reads them from a Claude Code json result, a stream-json transcript and a Gemini json answer', () => {
    const claudeJson = JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: reply });
    const stream = [
      JSON.stringify({ type: 'system', subtype: 'init', model: 'x' }),
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: 'a' } }] } }),
      JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: reply }),
    ].join('\n');
    const gemini = JSON.stringify({ response: reply, stats: {} });
    for (const raw of [claudeJson, stream, gemini]) {
      expect(extractReplyText(raw)).toBe(reply);
      const out = parseCodemapOutput(raw);
      expect(out.ok).toBe(true);
      expect(out.json).toEqual(MAP);
      expect(out.html).toBe('<p>hi</p>');
    }
  });

  it('tolerates code fences inside a block', () => {
    const out = parseCodemapOutput('<<<CODEMAP_JSON\n```json\n{"a":1}\n```\nCODEMAP_JSON>>>');
    expect(out.ok).toBe(true);
    expect(out.json).toEqual(MAP);
    expect(out.html).toBeNull();
  });

  it('fails with a parse error when the JSON block is missing or does not parse', () => {
    const missing = parseCodemapOutput('Here is your map: {"a":1}');
    expect(missing.ok).toBe(false);
    expect(missing.error).toMatch(/CODEMAP_JSON/);
    const broken = parseCodemapOutput('<<<CODEMAP_JSON\n{"a": 1,,}\nCODEMAP_JSON>>>');
    expect(broken.ok).toBe(false);
    expect(broken.error).toMatch(/JSON/);
  });
});

describe('the schema check (AC2)', () => {
  it('accepts the fixture map', () => {
    expect(checkCodemapSchema(fixtureMap(COMMIT_A))).toEqual([]);
  });

  it('names missing top-level, node, edge and flow fields', () => {
    const map = fixtureMap(COMMIT_A);
    delete map.overview;
    delete map.nodes[0].summary;
    delete map.edges[0].evidence;
    delete map.flows[0].steps[0].does;
    delete map.flows[1].narrative;
    const errors = checkCodemapSchema(map).join('\n');
    expect(errors).toMatch(/overview/);
    expect(errors).toMatch(/nodes\[0\]\.summary/);
    expect(errors).toMatch(/edges\[0\]\.evidence/);
    expect(errors).toMatch(/flows\[0\]\.steps\[0\]\.does/);
    expect(errors).toMatch(/flows\[1\]\.narrative/);
  });

  it('limits edge types to imports, calls, reads, writes, publishes and subscribes', () => {
    for (const type of ['imports', 'calls', 'reads', 'writes', 'publishes', 'subscribes']) {
      const map = fixtureMap(COMMIT_A);
      map.edges[0].type = type;
      expect(checkCodemapSchema(map)).toEqual([]);
    }
    const map = fixtureMap(COMMIT_A);
    map.edges[0].type = 'uses';
    expect(checkCodemapSchema(map).join('\n')).toMatch(/edges\[0\]\.type/);
  });

  it('rejects evidence that is neither a {path, symbol} list nor "unknown"', () => {
    const map = fixtureMap(COMMIT_A);
    map.nodes[0].evidence = [{ path: 'src/index.js' }];
    map.edges[0].evidence = 'maybe';
    const errors = checkCodemapSchema(map).join('\n');
    expect(errors).toMatch(/nodes\[0\]\.evidence\[0\]\.symbol/);
    expect(errors).toMatch(/edges\[0\]\.evidence/);
  });
});

describe('validation against the analysed commit (AC3)', () => {
  it('drops nodes with a path not in the tree or under an excluded path, with reasons', () => {
    const { map, validation } = validate();
    expect(map.nodes.map((n) => n.id)).toEqual(['entry', 'routes', 'users', 'data', 'fmt', 'cli', 'lib']);
    const dropped = Object.fromEntries(validation.dropped.nodes.map((d) => [d.id, d.reason]));
    expect(dropped.ghost).toMatch(/not in the analysed commit/);
    expect(dropped.plans).toMatch(/excluded/);
    expect(dropped.vendor).toMatch(/excluded/);
    expect(map.nodes.find((n) => n.id === 'routes').path).toBe('src/routes.js');
  });

  it('keeps at most 20 primary nodes and counts the rest', () => {
    const map = fixtureMap(COMMIT_A);
    map.nodes = Array.from({ length: 24 }, (_, i) => ({ ...map.nodes[0], id: `n${i}` }));
    map.edges = [];
    map.flows = [];
    const out = validate(map);
    expect(out.map.nodes).toHaveLength(20);
    expect(out.validation.dropped.nodes.map((d) => d.id)).toEqual(['n20', 'n21', 'n22', 'n23']);
    expect(reasons(out.validation.dropped.nodes).every((r) => /20/.test(r))).toBe(true);
    expect(out.droppedCount).toBe(4);
  });

  it('drops edges and flow steps to missing nodes', () => {
    const { map, validation } = validate();
    expect(map.edges.map((e) => `${e.from}>${e.to}`)).not.toContain('users>nope');
    expect(map.edges.map((e) => `${e.from}>${e.to}`)).not.toContain('ghost>users');
    expect(validation.dropped.edges).toEqual([
      expect.objectContaining({ from: 'users', to: 'nope', reason: expect.stringMatching(/nope/) }),
      expect.objectContaining({ from: 'ghost', to: 'users', reason: expect.stringMatching(/ghost/) }),
    ]);
    expect(map.flows[0].steps.map((s) => s.node)).toEqual(['entry', 'routes', 'users', 'data', 'fmt']);
    expect(validation.dropped.steps).toEqual([expect.objectContaining({ flow: 'startup', index: 3, node: 'ghost', reason: expect.any(String) })]);
  });

  it('marks evidence not in raw_symbol or the file content unverified; content-only symbols verify', () => {
    const { computed, validation } = validate();
    expect(computed.nodes.users.evidence).toEqual([
      { path: 'src/users.js', symbol: 'getUsers', verified: true },
      { path: 'src/users.js', symbol: 'inventedSymbol', verified: false },
      { path: 'src/nowhere.js', symbol: 'getUsers', verified: false },
    ]);
    expect(computed.nodes.fmt.evidence).toEqual([{ path: 'src/fmt.js', symbol: 'CACHE_TTL', verified: true }]);
    const marks = validation.unverified.filter((u) => u.node === 'users');
    expect(marks.map((m) => m.symbol)).toEqual(['inventedSymbol', 'getUsers']);
    expect(marks[0].reason).toMatch(/not found/);
    expect(marks[1].reason).toMatch(/not in the analysed commit/);
  });

  it('shows an edge without verified evidence as unknown, with a reason', () => {
    const { map, computed, validation } = validate();
    const i = map.edges.findIndex((e) => e.from === 'users' && e.to === 'fmt');
    expect(map.edges[i].evidence).toBe('unknown');
    expect(computed.edges[i].evidence).toBe('unknown');
    expect(validation.unknownEdges).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ from: 'users', to: 'fmt', reason: expect.stringMatching(/no verified evidence/) }),
        expect.objectContaining({ from: 'cli', to: 'lib', reason: expect.any(String) }),
      ]),
    );
    const j = map.edges.findIndex((e) => e.from === 'entry' && e.to === 'routes');
    expect(computed.edges[j].evidence).toBe('verified');
    expect(map.edges[j].evidence).toEqual([{ path: 'src/index.js', symbol: 'main' }]);
  });

  it('matches qualified symbol names', () => {
    const { map, computed } = validate();
    const i = map.edges.findIndex((e) => e.type === 'writes');
    expect(computed.edges[i].evidence).toBe('verified');
  });
});

describe('edges against the call and import graphs (AC4)', () => {
  const statusOf = (out, from, to) => out.computed.edges[out.map.edges.findIndex((e) => e.from === from && e.to === to)].graph;

  it('graph-verifies calls and imports edges the graphs have, weak for name_only only, not in graph otherwise', () => {
    const out = validate();
    expect(statusOf(out, 'entry', 'routes')).toBe('graph-verified');
    expect(statusOf(out, 'routes', 'users')).toBe('graph-verified');
    expect(statusOf(out, 'cli', 'lib')).toBe('graph-verified');
    expect(statusOf(out, 'data', 'fmt')).toBe('weak');
    expect(statusOf(out, 'users', 'fmt')).toBe('not in graph');
    expect(statusOf(out, 'fmt', 'entry')).toBe('not in graph');
    expect(out.validation.graph.weak).toEqual([expect.objectContaining({ from: 'data', to: 'fmt' })]);
    expect(out.validation.graph.notInGraph.map((e) => `${e.from}>${e.to}`)).toEqual(['users>fmt', 'fmt>entry']);
  });

  it('keeps the evidence check only for reads, writes, publishes and subscribes', () => {
    const out = validate();
    expect(statusOf(out, 'users', 'data')).toBeNull();
  });

  it('uses every file under a folder node', () => {
    const map = fixtureMap(COMMIT_A);
    map.nodes.push({ ...map.nodes[0], id: 'src', path: 'src' });
    map.edges = [{ from: 'cli', to: 'src', type: 'calls', evidence: 'unknown' }, { from: 'src', to: 'routes', type: 'calls', evidence: 'unknown' }];
    const out = validate(map);
    expect(out.computed.edges.map((e) => e.graph)).toEqual(['not in graph', 'graph-verified']);
  });
});

describe('flows against the entry points and the call graph (AC5)', () => {
  it('anchors flows whose entry_point is a computed entry point and flags the rest', () => {
    const { map, computed, validation } = validate();
    expect(map.flows.map((f) => f.id)).toEqual(['startup', 'invented', 'http']);
    expect(computed.flows.startup.anchor).toBe('anchored');
    expect(computed.flows.startup.entryPoint).toEqual(expect.objectContaining({ entryId: MAIN, kind: 'main', path: 'src/index.js' }));
    expect(computed.flows.invented.anchor).toBe('unanchored');
    expect(validation.unanchoredFlows).toEqual([expect.objectContaining({ flow: 'invented', entryPoint: INVENTED_ENTRY, reason: expect.any(String) })]);
  });

  it('treats a missing entry_point as unanchored', () => {
    const map = fixtureMap(COMMIT_A);
    delete map.flows[2].entry_point;
    expect(checkCodemapSchema(map)).toEqual([]);
    const { computed } = validate(map);
    expect(computed.flows.http.anchor).toBe('unanchored');
  });

  it('rates each step move strong, weak or unverified by call-graph reachability', () => {
    const { computed, validation } = validate();
    expect(computed.flows.startup.entryMove).toBe('strong');
    expect(computed.flows.startup.steps).toEqual(['strong', 'strong', 'strong', 'weak']);
    expect(computed.flows.http.entryMove).toBe('strong');
    expect(computed.flows.http.steps).toEqual(['unverified']);
    expect(computed.flows.invented.entryMove).toBeNull();
    expect(computed.flows.invented.steps).toEqual(['unverified']);
    expect(validation.stepMoves).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ flow: 'startup', from: 'data', to: 'fmt', status: 'weak' }),
        expect.objectContaining({ flow: 'http', from: 'users', to: 'routes', status: 'unverified' }),
        expect.objectContaining({ flow: 'invented', from: 'fmt', to: 'entry', status: 'unverified' }),
      ]),
    );
    expect(validation.stepMoves.every((m) => m.status !== 'strong')).toBe(true);
  });

  it('checks the entry handler to the first step through several hops', () => {
    const map = fixtureMap(COMMIT_A);
    map.flows = [{ ...map.flows[0], steps: [{ node: 'data', does: 'q' }] }];
    const { computed } = validate(map);
    expect(computed.flows.startup.entryMove).toBe('strong');
    map.flows = [{ ...map.flows[0], steps: [{ node: 'fmt', does: 'f' }] }];
    expect(validate(map).computed.flows.startup.entryMove).toBe('weak');
    map.flows = [{ ...map.flows[0], entry_point: CLI, steps: [{ node: 'fmt', does: 'f' }] }];
    expect(validate(map).computed.flows.startup.entryMove).toBe('unverified');
  });
});

describe('coverage (AC6)', () => {
  it('lists the top-reach production entry points no flow starts from', () => {
    const { validation } = validate();
    expect(validation.coverage.uncovered.map((e) => e.entryId)).toEqual([CLI, API]);
    expect(validation.coverage.uncovered[0]).toEqual(expect.objectContaining({ kind: 'cli_command', label: 'cli sync', path: 'bin/cli.py', reachFiles: 2 }));
    expect(validation.coverage.considered).toBe(4);
  });

  it('lists none when flows start at every top entry point', () => {
    const map = fixtureMap(COMMIT_A);
    map.flows.push({ ...map.flows[2], id: 'cli', entry_point: CLI }, { ...map.flows[2], id: 'api', entry_point: API });
    expect(validate(map).validation.coverage.uncovered).toEqual([]);
  });
});

describe('computed facts per node (AC7)', () => {
  it('computes flow reach, chokepoints and tested share from metric_flow_file and metric_file', () => {
    const { computed } = validate();
    expect(computed.nodes.users).toEqual(
      expect.objectContaining({ files: 1, reach: 2, reachWeak: 2, entryPoints: [HTTP, MAIN], chokepoints: 1, tested: 1, testable: 1, testedShare: 1 }),
    );
    expect(computed.nodes.data).toEqual(expect.objectContaining({ reach: 3, chokepoints: 0, tested: 0, testable: 1, testedShare: 0 }));
    expect(computed.nodes.fmt).toEqual(expect.objectContaining({ reach: 1, reachWeak: 2, entryPoints: [API] }));
    expect(computed.nodes.entry).toEqual(expect.objectContaining({ testable: 0, testedShare: null }));
  });

  it('unions the entry points of every file under a folder node', () => {
    const map = fixtureMap(COMMIT_A);
    map.nodes.push({ ...map.nodes[0], id: 'src', path: 'src' });
    const { computed } = validate(map);
    expect(computed.nodes.src).toEqual(expect.objectContaining({ files: 6, reach: 3, entryPoints: [HTTP, MAIN, API], chokepoints: 2, tested: 2, testable: 4, testedShare: 0.5 }));
  });

  it('keeps computed facts apart from the model text', () => {
    const { map, computed } = validate();
    expect(map.computed).toBeUndefined();
    expect(Object.keys(map)).toEqual(['generated_at', 'generated_from_commit', 'scope', 'overview', 'nodes', 'edges', 'flows']);
    for (const n of map.nodes) expect(Object.keys(n)).toEqual(['id', 'path', 'type', 'role', 'summary', 'entrypoints', 'tests', 'constraints', 'evidence']);
    expect(computed.label).toMatch(/computed/i);
  });
});

describe('plain text (AC8)', () => {
  it('keeps model text as plain strings, markup unrendered, and drops unknown fields', () => {
    const map = fixtureMap(COMMIT_A);
    map.nodes[0].summary = 'Starts <script>alert(1)</script>\u0000 the app';
    map.nodes[0].html = '<b>x</b>';
    const out = validate(map);
    expect(out.map.nodes[0].summary).toBe('Starts <script>alert(1)</script> the app');
    expect(out.map.nodes[0].html).toBeUndefined();
    expect(out.map.flows[0].narrative).toBe('Main lists users <b>fast</b>.');
  });

  it('caps the HTML at 2 MB', () => {
    expect(CODEMAP_MAX_HTML_BYTES).toBe(2 * 1024 * 1024);
  });
});

describe('NFR-051: invented parts are never shown as verified (AC11)', () => {
  it('drops or marks every invented path, symbol, node id, entry point, edge and step move', () => {
    const out = validate();
    const { map, computed, validation } = out;
    // invented paths → dropped nodes
    expect(validation.dropped.nodes.map((d) => d.id)).toEqual(expect.arrayContaining(['ghost', 'plans', 'vendor']));
    expect(map.nodes.some((n) => ['ghost', 'plans', 'vendor'].includes(n.id))).toBe(false);
    // invented symbols and evidence paths → unverified
    expect(validation.unverified.map((u) => u.symbol)).toEqual(expect.arrayContaining(['inventedSymbol', 'madeUpCall']));
    // invented node ids → dropped edges and steps
    expect(validation.dropped.edges.map((e) => e.to)).toContain('nope');
    expect(validation.dropped.steps.map((s) => s.node)).toContain('ghost');
    // invented entry point → unanchored
    expect(computed.flows.invented.anchor).toBe('unanchored');
    // invented edges → unknown evidence and not in graph
    const fake = computed.edges[map.edges.findIndex((e) => e.from === 'users' && e.to === 'fmt')];
    expect(fake).toEqual(expect.objectContaining({ evidence: 'unknown', graph: 'not in graph' }));
    // invented step moves → unverified
    expect(computed.flows.http.steps).toEqual(['unverified']);
    expect(computed.flows.invented.steps).toEqual(['unverified']);
    // every edge or move shown as graph-verified / strong really is in the graph
    const verified = map.edges.filter((_, i) => computed.edges[i].graph === 'graph-verified').map((e) => `${e.from}>${e.to}`);
    expect(verified.sort()).toEqual(['cli>lib', 'entry>routes', 'routes>users']);
    // every drop and mark has a reason
    for (const list of [validation.dropped.nodes, validation.dropped.edges, validation.dropped.steps, validation.unverified, validation.unknownEdges, validation.unanchoredFlows, validation.stepMoves]) {
      for (const item of list) expect(typeof item.reason).toBe('string');
    }
    expect(out.droppedCount).toBe(3 + 2 + 1);
    expect(validation.droppedCount).toBe(6);
  });
});
