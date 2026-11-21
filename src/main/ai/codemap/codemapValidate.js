// Code map output parsing and validation (epic 26 §3, FR-164, NFR-051).
//
// - extractReplyText / parseCodemapOutput: the reply text from Claude Code's
//   stream-json or json output or Gemini CLI's json answer (or plain text),
//   and the CODEMAP_JSON and CODEMAP_HTML blocks in it. A missing or
//   unparseable JSON block is a parse error.
// - checkCodemapSchema: the JSON against the reply contract (codemapSchema.js);
//   any error fails the run.
// - validateCodemap: the map against the analysed commit and its graphs.
//   - Nodes: at most CODEMAP_MAX_NODES; a path not in raw_tree_entry, or under
//     an excluded path (.ombutocode/ and the Epic 15 exclusions), drops the
//     node. A node is the set of tracked, not excluded files under its path.
//   - Edges and flow steps naming a missing node are dropped.
//   - Evidence {path, symbol}: verified when the path is a tracked file and
//     the symbol is in raw_symbol for its blob or a word of its content;
//     otherwise unverified. An edge without verified evidence becomes unknown.
//   - calls edges against metric_call_edge (graph-verified, weak when only
//     name_only calls support it, not in graph), imports edges against
//     metric_import_edge; other edge types keep the evidence check only.
//   - Flows: anchored when entry_point is a metric_entry_point, otherwise
//     unanchored (kept, flagged). Each step move, and the entry handler's file
//     to the first step, is strong (a call path of non-name_only edges),
//     weak (a path only through name_only edges) or unverified.
//   - Coverage: the production entry points among the CODEMAP_COVERAGE_TOP
//     with the highest reach that no anchored flow starts from.
//   - Computed facts per node from metric_flow_entry_file, metric_flow_file
//     and metric_file: flow reach (the union of its files' production entry
//     points), chokepoint marks and tested share.
//   Every drop and mark carries a reason. The validated map holds only the
//   contract's fields, model text as plain strings; the computed object is
//   kept apart from it.
import { createPathMatcher, normalisePatterns } from '../../../shared/files/pathExclusions.js';
import { parseCliOutput } from '../providers/cli/cliProvider.js';
import { getEntryPoints } from '../../queries/flowQueries.js';
import { CODEMAP_BLOCKS, CODEMAP_EDGE_TYPES, CODEMAP_MAX_NODES } from './codemapSchema.js';

/** Model HTML above this many bytes is not stored (epic 26 §3). */
export const CODEMAP_MAX_HTML_BYTES = 2 * 1024 * 1024;

/** How many of the highest-reach production entry points the coverage check looks at. */
export const CODEMAP_COVERAGE_TOP = 10;

/** The longest model text field kept, in characters. */
export const CODEMAP_MAX_TEXT = 10_000;

const EDGE_TYPES = new Set(CODEMAP_EDGE_TYPES);
const GRAPH_CHECKED = new Set(['calls', 'imports']);
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isString = (v) => typeof v === 'string';
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// --- parsing ---------------------------------------------------------------

/**
 * The reply text in a CLI's output: the result of a Claude Code json /
 * stream-json transcript or the answer of a Gemini CLI json object; plain
 * text as it is.
 *
 * @param {string} raw
 * @returns {string}
 */
export function extractReplyText(raw) {
  const text = String(raw ?? '').trim();
  if (text.startsWith('{') || text.startsWith('[')) {
    try {
      const answer = parseCliOutput(text, { json: true });
      if (isString(answer)) return answer;
    } catch {
      // not a CLI envelope: the text itself
    }
  }
  return text;
}

function stripFences(text) {
  const m = /^```[\w-]*[ \t]*\r?\n([\s\S]*?)\r?\n?```$/.exec(text.trim());
  return (m ? m[1] : text).trim();
}

function block(text, { begin, end }) {
  const at = text.indexOf(begin);
  if (at < 0) return { found: false };
  const start = at + begin.length;
  const stop = text.indexOf(end, start);
  if (stop < 0) return { found: true, closed: false, body: stripFences(text.slice(start)) };
  return { found: true, closed: true, body: stripFences(text.slice(start, stop)) };
}

/**
 * The two marked blocks of the reply.
 *
 * @param {string} raw  the CLI output or the reply text
 * @returns {{ok: true, json: object, html: string|null, htmlNote: string|null} | {ok: false, error: string}}
 */
export function parseCodemapOutput(raw) {
  const text = extractReplyText(raw);
  const J = CODEMAP_BLOCKS.json;
  const H = CODEMAP_BLOCKS.html;
  const j = block(text, J);
  if (!j.found) return { ok: false, error: `The reply has no ${J.name} block (expected a line ${J.begin}).` };
  if (!j.closed) return { ok: false, error: `The ${J.name} block is not closed (expected a line ${J.end}).` };
  let json;
  try {
    json = JSON.parse(j.body);
  } catch (err) {
    return { ok: false, error: `The ${J.name} block is not valid JSON: ${err.message}` };
  }
  if (!isPlainObject(json)) return { ok: false, error: `The ${J.name} block is not a JSON object.` };
  const h = block(text, H);
  let html = null;
  let htmlNote = null;
  if (!h.found) htmlNote = `The HTML is missing: the reply has no ${H.name} block.`;
  else if (!h.closed) htmlNote = `The HTML is missing: the ${H.name} block is not closed.`;
  else if (h.body === '') htmlNote = `The HTML is missing: the ${H.name} block is empty.`;
  else html = h.body;
  return { ok: true, json, html, htmlNote };
}

// --- schema ----------------------------------------------------------------

/**
 * The schema errors of a map (epic 26 §3); empty when it matches.
 *
 * @param {unknown} map
 * @returns {string[]}
 */
export function checkCodemapSchema(map) {
  const errors = [];
  const need = (cond, where, what) => {
    if (!cond) errors.push(`${where} ${what}`);
    return cond;
  };
  const str = (obj, key, where) => need(isString(obj[key]), `${where}.${key}`, 'must be a string');
  const strList = (obj, key, where) =>
    need(Array.isArray(obj[key]) && obj[key].every(isString), `${where}.${key}`, 'must be a list of strings');
  const evidenceList = (value, where) => {
    if (!need(Array.isArray(value), where, 'must be a list of {path, symbol}')) return;
    value.forEach((e, i) => {
      if (!need(isPlainObject(e), `${where}[${i}]`, 'must be an object')) return;
      str(e, 'path', `${where}[${i}]`);
      str(e, 'symbol', `${where}[${i}]`);
    });
  };

  if (!need(isPlainObject(map), 'the map', 'must be a JSON object')) return errors;
  str(map, 'generated_at', 'map');
  str(map, 'generated_from_commit', 'map');
  strList(map, 'scope', 'map');
  if (need(isPlainObject(map.overview), 'map.overview', 'must be an object with what_it_does and start_here')) {
    str(map.overview, 'what_it_does', 'overview');
    if (need(Array.isArray(map.overview.start_here), 'overview.start_here', 'must be a list of {path, why}')) {
      map.overview.start_here.forEach((s, i) => {
        if (!need(isPlainObject(s), `overview.start_here[${i}]`, 'must be an object')) return;
        str(s, 'path', `overview.start_here[${i}]`);
        str(s, 'why', `overview.start_here[${i}]`);
      });
    }
  }
  if (need(Array.isArray(map.nodes), 'map.nodes', 'must be a list')) {
    map.nodes.forEach((n, i) => {
      const w = `nodes[${i}]`;
      if (!need(isPlainObject(n), w, 'must be an object')) return;
      for (const k of ['id', 'path', 'type', 'role', 'summary']) str(n, k, w);
      for (const k of ['entrypoints', 'tests', 'constraints']) strList(n, k, w);
      evidenceList(n.evidence, `${w}.evidence`);
    });
  }
  if (need(Array.isArray(map.edges), 'map.edges', 'must be a list')) {
    map.edges.forEach((e, i) => {
      const w = `edges[${i}]`;
      if (!need(isPlainObject(e), w, 'must be an object')) return;
      str(e, 'from', w);
      str(e, 'to', w);
      need(EDGE_TYPES.has(e.type), `${w}.type`, `must be one of ${CODEMAP_EDGE_TYPES.join(', ')}`);
      if (e.evidence !== 'unknown') {
        if (Array.isArray(e.evidence)) evidenceList(e.evidence, `${w}.evidence`);
        else errors.push(`${w}.evidence must be a list of {path, symbol} or "unknown"`);
      }
    });
  }
  if (need(Array.isArray(map.flows), 'map.flows', 'must be a list')) {
    map.flows.forEach((f, i) => {
      const w = `flows[${i}]`;
      if (!need(isPlainObject(f), w, 'must be an object')) return;
      for (const k of ['id', 'name', 'trigger', 'narrative', 'outcome']) str(f, k, w);
      // A missing entry_point makes the flow unanchored, not invalid.
      need(f.entry_point === undefined || f.entry_point === null || isString(f.entry_point), `${w}.entry_point`, 'must be a string');
      if (need(Array.isArray(f.steps), `${w}.steps`, 'must be a list of {node, does}')) {
        f.steps.forEach((s, k) => {
          if (!need(isPlainObject(s), `${w}.steps[${k}]`, 'must be an object')) return;
          str(s, 'node', `${w}.steps[${k}]`);
          str(s, 'does', `${w}.steps[${k}]`);
        });
      }
    });
  }
  return errors;
}

// --- helpers ---------------------------------------------------------------

/** Model text as a plain string: control characters removed, length capped. */
export function plainText(value) {
  const text = String(value ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
  return text.length > CODEMAP_MAX_TEXT ? text.slice(0, CODEMAP_MAX_TEXT) : text;
}

/** A repo-relative path, normalised; null when absolute or escaping the repo. '' is the repo root. */
function repoPath(value) {
  if (!isString(value)) return null;
  const text = value.trim().replace(/\\/g, '/');
  if (/^[A-Za-z]:/.test(text) || text.startsWith('/')) return null;
  const parts = text.split('/').filter((p) => p !== '' && p !== '.');
  if (parts.includes('..')) return null;
  return parts.join('/');
}

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The analysed commit's facts validation reads, loaded once per run. */
function loadFacts(db, commitSha, excluded) {
  const isExcluded = createPathMatcher(normalisePatterns(['.ombutocode/', ...(excluded ?? [])]));
  const tree = new Map(db.prepare('SELECT path, blob_sha FROM raw_tree_entry WHERE commit_sha = ? ORDER BY path').all(commitSha).map((r) => [r.path, r.blob_sha]));
  const paths = [...tree.keys()];

  const strong = new Map();
  const any = new Map();
  const addTo = (m, from, to) => {
    if (!m.has(from)) m.set(from, new Set());
    m.get(from).add(to);
  };
  for (const r of db
    .prepare(
      `SELECT from_path, to_path, MIN(CASE WHEN resolution = 'name_only' THEN 1 ELSE 0 END) AS weak_only
       FROM metric_call_edge WHERE commit_sha = ? GROUP BY from_path, to_path`,
    )
    .all(commitSha)) {
    addTo(any, r.from_path, r.to_path);
    if (r.weak_only === 0) addTo(strong, r.from_path, r.to_path);
  }
  const imports = new Map();
  for (const r of db.prepare('SELECT from_path, to_path FROM metric_import_edge WHERE commit_sha = ?').all(commitSha)) addTo(imports, r.from_path, r.to_path);

  const symbolStmt = db.prepare(
    `SELECT 1 FROM raw_symbol WHERE blob_sha = @blob AND (name = @symbol OR qualified_name = @symbol OR name = @last) LIMIT 1`,
  );
  const contentStmt = db.prepare('SELECT content FROM raw_blob_content WHERE blob_sha = ?');
  const contentCache = new Map();
  const contentOf = (blob) => {
    if (!contentCache.has(blob)) contentCache.set(blob, contentStmt.get(blob)?.content ?? null);
    return contentCache.get(blob);
  };

  const entryPoints = getEntryPoints(db, commitSha).entryPoints;

  const entryByFile = new Map();
  for (const r of db
    .prepare(
      `SELECT f.path, f.entry_id, f.strong FROM metric_flow_entry_file f
       JOIN metric_entry_point e ON e.commit_sha = f.commit_sha AND e.entry_id = f.entry_id
       WHERE f.commit_sha = ? AND e.kind <> 'test'`,
    )
    .all(commitSha)) {
    if (!entryByFile.has(r.path)) entryByFile.set(r.path, []);
    entryByFile.get(r.path).push({ entryId: r.entry_id, strong: r.strong === 1 });
  }
  const chokepoints = new Map(db.prepare('SELECT path, chokepoint_count FROM metric_flow_file WHERE commit_sha = ?').all(commitSha).map((r) => [r.path, r.chokepoint_count]));
  const fileFacts = new Map(db.prepare('SELECT path, is_test, has_test FROM metric_file WHERE commit_sha = ?').all(commitSha).map((r) => [r.path, r]));

  return {
    isExcluded,
    tree,
    /** Tracked files under a path ('' = all), excluded ones included. */
    filesUnder(p) {
      if (p === '') return paths;
      if (tree.has(p)) return [p];
      const prefix = `${p}/`;
      return paths.filter((x) => x.startsWith(prefix));
    },
    isTrackedFile: (p) => tree.has(p) && !isExcluded(p),
    symbolInFile(p, symbol) {
      const blob = tree.get(p);
      const last = symbol.split(/[.#:]+/).filter(Boolean).at(-1) ?? symbol;
      if (symbolStmt.get({ blob, symbol, last })) return true;
      const content = contentOf(blob);
      if (!content) return false;
      return new RegExp(`(?<![\\w$])${escapeRegExp(symbol)}(?![\\w$])`).test(content);
    },
    strong,
    any,
    imports,
    entryPoints,
    entryByFile,
    chokepoints,
    fileFacts,
  };
}

/** The direct graph edge status between two file sets. */
function directStatus(fromFiles, toFiles, strongAdj, anyAdj) {
  const to = new Set(toFiles);
  let weak = false;
  for (const f of fromFiles) {
    for (const t of strongAdj.get(f) ?? []) if (t !== f && to.has(t)) return 'graph-verified';
    if (anyAdj) for (const t of anyAdj.get(f) ?? []) if (t !== f && to.has(t)) weak = true;
  }
  return weak ? 'weak' : 'not in graph';
}

function reaches(fromFiles, toFiles, adj) {
  const to = new Set(toFiles);
  const seen = new Set(fromFiles);
  const queue = [...fromFiles];
  for (const f of queue) if (to.has(f)) return true;
  while (queue.length > 0) {
    const f = queue.shift();
    for (const t of adj.get(f) ?? []) {
      if (seen.has(t)) continue;
      if (to.has(t)) return true;
      seen.add(t);
      queue.push(t);
    }
  }
  return false;
}

/** A step move by call-graph reachability: strong, weak or unverified. */
function moveStatus(fromFiles, toFiles, facts) {
  if (reaches(fromFiles, toFiles, facts.strong)) return 'strong';
  if (reaches(fromFiles, toFiles, facts.any)) return 'weak';
  return 'unverified';
}

const MOVE_REASON = {
  weak: 'only a call path through name-only (unresolved) calls was found',
  unverified: 'no call path was found in the static call graph',
};

// --- validation ------------------------------------------------------------

/**
 * Validates a schema-checked map against the analysed commit.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {object} map  a map that passed checkCodemapSchema
 * @param {{commitSha: string, excluded?: string[]}} options
 * @returns {{map: object, computed: object, validation: object, droppedCount: number}}
 */
export function validateCodemap(db, map, { commitSha, excluded = [] } = {}) {
  const facts = loadFacts(db, commitSha, excluded);
  const validation = {
    commitSha,
    excluded: normalisePatterns(['.ombutocode/', ...(excluded ?? [])]),
    dropped: { nodes: [], edges: [], steps: [], flows: [], startHere: [] },
    unverified: [],
    unknownEdges: [],
    graph: { weak: [], notInGraph: [] },
    unanchoredFlows: [],
    stepMoves: [],
    coverage: { top: CODEMAP_COVERAGE_TOP, considered: 0, uncovered: [] },
    droppedCount: 0,
  };
  const computed = {
    label: 'Computed by Insight from static analysis of the analysed commit, not by the model.',
    commitSha,
    nodes: {},
    edges: [],
    flows: {},
  };

  const checkEvidence = (items, owner) =>
    items.map((e) => {
      const p = repoPath(e.path);
      const symbol = String(e.symbol ?? '').trim();
      let reason = null;
      if (p === null || !facts.isTrackedFile(p)) reason = 'path not in the analysed commit (or excluded)';
      else if (symbol === '') reason = 'no symbol given';
      else if (!facts.symbolInFile(p, symbol)) reason = 'symbol not found in raw_symbol or the file content';
      if (reason) validation.unverified.push({ ...owner, path: plainText(e.path), symbol: plainText(e.symbol), reason });
      return { path: plainText(e.path), symbol: plainText(e.symbol), verified: reason === null };
    });

  // Nodes.
  const nodes = [];
  const nodeFiles = new Map();
  for (const n of map.nodes) {
    const id = plainText(n.id);
    const drop = (reason) => validation.dropped.nodes.push({ id, path: plainText(n.path), reason });
    if (id === '') {
      drop('the node has no id');
      continue;
    }
    if (nodeFiles.has(id)) {
      drop(`duplicate node id "${id}"`);
      continue;
    }
    const p = repoPath(n.path);
    if (p === null) {
      drop('the path is not a repository-relative path');
      continue;
    }
    const all = facts.filesUnder(p);
    if (all.length === 0) {
      drop(`the path "${p}" is not in the analysed commit`);
      continue;
    }
    const files = all.filter((f) => !facts.isExcluded(f));
    if ((p !== '' && facts.isExcluded(p)) || files.length === 0) {
      drop(`the path "${p}" is under an excluded path`);
      continue;
    }
    if (nodes.length >= CODEMAP_MAX_NODES) {
      drop(`over the limit of ${CODEMAP_MAX_NODES} primary nodes`);
      continue;
    }
    nodeFiles.set(id, files);
    nodes.push({
      id,
      path: p === '' ? '.' : p,
      type: plainText(n.type),
      role: plainText(n.role),
      summary: plainText(n.summary),
      entrypoints: n.entrypoints.map(plainText),
      tests: n.tests.map(plainText),
      constraints: n.constraints.map(plainText),
      evidence: n.evidence.map((e) => ({ path: plainText(e.path), symbol: plainText(e.symbol) })),
    });
    computed.nodes[id] = { evidence: checkEvidence(n.evidence, { node: id }) };
  }

  // Computed facts per node.
  for (const node of nodes) {
    const files = nodeFiles.get(node.id);
    const strongIds = new Set();
    const anyIds = new Set();
    let chokepoints = 0;
    let chokepointFiles = 0;
    let tested = 0;
    let testable = 0;
    for (const f of files) {
      for (const e of facts.entryByFile.get(f) ?? []) {
        anyIds.add(e.entryId);
        if (e.strong) strongIds.add(e.entryId);
      }
      const c = facts.chokepoints.get(f) ?? 0;
      chokepoints += c;
      if (c > 0) chokepointFiles += 1;
      const mf = facts.fileFacts.get(f);
      if (mf && mf.is_test === 0 && mf.has_test !== null) {
        testable += 1;
        if (mf.has_test === 1) tested += 1;
      }
    }
    Object.assign(computed.nodes[node.id], {
      files: files.length,
      reach: strongIds.size,
      reachWeak: anyIds.size,
      entryPoints: [...strongIds].sort(cmp),
      chokepoints,
      chokepointFiles,
      tested,
      testable,
      testedShare: testable > 0 ? tested / testable : null,
    });
  }

  // Edges.
  const edges = [];
  map.edges.forEach((e, index) => {
    const from = plainText(e.from);
    const to = plainText(e.to);
    const missing = [from, to].filter((id) => !nodeFiles.has(id));
    if (missing.length > 0) {
      validation.dropped.edges.push({ index, from, to, type: e.type, reason: `references a missing node: ${missing.map((m) => `"${m}"`).join(', ')}` });
      return;
    }
    const owner = { edge: edges.length, from, to };
    const checked = e.evidence === 'unknown' ? [] : checkEvidence(e.evidence, owner);
    const verified = checked.filter((c) => c.verified).map(({ path, symbol }) => ({ path, symbol }));
    const evidence = verified.length > 0 ? 'verified' : 'unknown';
    if (evidence === 'unknown') {
      validation.unknownEdges.push({
        ...owner,
        type: e.type,
        reason: e.evidence === 'unknown' ? 'no verified evidence: the model gave none' : 'no verified evidence: none of its evidence was found in the analysed commit',
      });
    }
    let graph = null;
    if (GRAPH_CHECKED.has(e.type)) {
      graph =
        e.type === 'calls'
          ? directStatus(nodeFiles.get(from), nodeFiles.get(to), facts.strong, facts.any)
          : directStatus(nodeFiles.get(from), nodeFiles.get(to), facts.imports, null);
      if (graph === 'weak') validation.graph.weak.push({ ...owner, type: e.type, reason: 'only name-only (unresolved) calls support it' });
      if (graph === 'not in graph') {
        validation.graph.notInGraph.push({
          ...owner,
          type: e.type,
          reason: e.type === 'calls' ? 'metric_call_edge has no call between the two nodes' : 'metric_import_edge has no import between the two nodes',
        });
      }
    }
    edges.push({ from, to, type: e.type, evidence: verified.length > 0 ? verified : 'unknown' });
    computed.edges.push({ from, to, type: e.type, evidence, evidenceItems: checked, graph });
  });

  // Flows.
  const entryById = new Map(facts.entryPoints.map((e) => [e.entryId, e]));
  const flows = [];
  const startedAt = new Set();
  for (const f of map.flows) {
    const id = plainText(f.id);
    if (computed.flows[id]) {
      validation.dropped.flows.push({ id, reason: `duplicate flow id "${id}"` });
      continue;
    }
    const steps = [];
    f.steps.forEach((s, index) => {
      const node = plainText(s.node);
      if (!nodeFiles.has(node)) {
        validation.dropped.steps.push({ flow: id, index, node, reason: `references a missing node "${node}"` });
        return;
      }
      steps.push({ node, does: plainText(s.does) });
    });
    const entryId = isString(f.entry_point) ? f.entry_point.trim() : '';
    const entry = entryId ? entryById.get(entryId) : undefined;
    const anchor = entry ? 'anchored' : 'unanchored';
    if (entry) startedAt.add(entry.entryId);
    else {
      validation.unanchoredFlows.push({
        flow: id,
        entryPoint: entryId || null,
        reason: entryId ? 'the entry point is not one of the computed entry points' : 'the flow names no entry point',
      });
    }
    let entryMove = null;
    if (entry && steps.length > 0) {
      entryMove = moveStatus([entry.path], nodeFiles.get(steps[0].node), facts);
      if (entryMove !== 'strong') validation.stepMoves.push({ flow: id, index: 0, from: `entry:${entry.entryId}`, to: steps[0].node, status: entryMove, reason: `from the entry handler: ${MOVE_REASON[entryMove]}` });
    }
    const moves = [];
    for (let i = 1; i < steps.length; i += 1) {
      const status = moveStatus(nodeFiles.get(steps[i - 1].node), nodeFiles.get(steps[i].node), facts);
      moves.push(status);
      if (status !== 'strong') validation.stepMoves.push({ flow: id, index: i, from: steps[i - 1].node, to: steps[i].node, status, reason: MOVE_REASON[status] });
    }
    flows.push({
      id,
      name: plainText(f.name),
      entry_point: entryId || null,
      trigger: plainText(f.trigger),
      narrative: plainText(f.narrative),
      steps,
      outcome: plainText(f.outcome),
    });
    computed.flows[id] = {
      anchor,
      entryPoint: entry ? { entryId: entry.entryId, kind: entry.kind, label: entry.label, path: entry.path, line: entry.line } : null,
      entryMove,
      steps: moves,
    };
  }

  // Coverage.
  const order = new Map(facts.entryPoints.map((e, i) => [e.entryId, i]));
  const top = facts.entryPoints
    .filter((e) => e.kind !== 'test')
    .sort((a, b) => b.reachFiles - a.reachFiles || order.get(a.entryId) - order.get(b.entryId))
    .slice(0, CODEMAP_COVERAGE_TOP);
  validation.coverage.considered = top.length;
  validation.coverage.uncovered = top
    .filter((e) => !startedAt.has(e.entryId))
    .map((e) => ({ entryId: e.entryId, kind: e.kind, label: e.label, path: e.path, line: e.line, reachFiles: e.reachFiles, reason: 'no flow starts from this high-reach entry point' }));

  // Overview: start-here paths must be tracked files or folders.
  const startHere = [];
  for (const s of map.overview.start_here) {
    const p = repoPath(s.path);
    if (p === null || p === '' || facts.filesUnder(p).filter((f) => !facts.isExcluded(f)).length === 0) {
      validation.dropped.startHere.push({ path: plainText(s.path), reason: 'the path is not in the analysed commit (or excluded)' });
      continue;
    }
    startHere.push({ path: p, why: plainText(s.why) });
  }

  validation.droppedCount = validation.dropped.nodes.length + validation.dropped.edges.length + validation.dropped.steps.length + validation.dropped.flows.length;

  return {
    map: {
      generated_at: plainText(map.generated_at),
      generated_from_commit: plainText(map.generated_from_commit),
      scope: map.scope.map(plainText),
      overview: { what_it_does: plainText(map.overview.what_it_does), start_here: startHere },
      nodes,
      edges,
      flows,
    },
    computed,
    validation,
    droppedCount: validation.droppedCount,
  };
}
