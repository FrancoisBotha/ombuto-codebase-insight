// The Code Map Flows, Modules and Report tabs (epic 26 §3 "Built-in tabs",
// FR-165, FR-164, FR-166). Pure: rows for the components in
// components/codemap/, from a CODEMAP_LATEST row (the validated map with its
// computed object, and the validation report). Model text stays plain
// strings: the components render it as text, never as HTML. Computed values
// (reach, chokepoints, tested share, step moves) are kept in their own fields.
import { routeFlowScope } from './flowReachModel.js';
import { cleanRepoPath } from './codemapFrame.js';

/** Step move tooltips. Unverified means not found in the static graph, not wrong (epic 27 NFR-055). */
export const MOVE_TIPS = Object.freeze({
  strong: 'Strong (computed): the static call graph has a path of resolved calls between these modules.',
  weak: 'Weak (computed): the static call graph links these modules only through name-only (unresolved) calls.',
  unverified:
    'Unverified (computed): this move was not found in the static graph. It may still be real (dependency injection, events, dynamic calls); unverified does not mean wrong.',
});

const KIND_LABELS = {
  main: 'Main',
  http_route: 'HTTP route',
  cli_command: 'CLI command',
  job: 'Job',
  message: 'Message handler',
  ipc: 'IPC handler',
  event: 'Event handler',
  public_api: 'Public API',
  test: 'Test',
  user: 'User entry point',
};

/** "HTTP route" for an entry point kind. */
export const entryKindLabel = (kind) => KIND_LABELS[kind] ?? String(kind ?? '');

const arr = (v) => (Array.isArray(v) ? v : []);
const str = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v));
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const posInt = (v) => (Number.isInteger(v) && v >= 1 ? v : null);

/**
 * Where a path-like text opens: a file in the analysed tree (with a line from a
 * ":12" suffix), a folder, or null (shown as plain text).
 * @param {string} text
 * @param {{files: Set<string>, dirs: Set<string>}} sets
 * @returns {{kind: 'file', path: string, line: number|null} | {kind: 'dir', path: string} | null}
 */
export function pathTarget(text, sets) {
  if (typeof text !== 'string' || !sets) return null;
  const t = text.trim();
  const direct = cleanRepoPath(t.replace(/\/+$/, ''));
  if (direct !== null && sets.files.has(direct)) return { kind: 'file', path: direct, line: null };
  if (direct !== null && sets.dirs.has(direct)) return { kind: 'dir', path: direct };
  // "src/x.js:12", "src/x.js:main", "src/x.js#main".
  const m = /^(.+?)(?::(\d+)|[:#].*)$/.exec(t);
  if (m) {
    const p = cleanRepoPath(m[1]);
    if (p !== null && sets.files.has(p)) return { kind: 'file', path: p, line: m[2] ? posInt(Number(m[2])) : null };
  }
  return null;
}

const nodesOf = (row) => arr(row?.map?.nodes);
const computedOf = (row) => obj(row?.map?.computed);

/** Node id → node, for step and edge labels. */
function nodeIndex(row) {
  return new Map(nodesOf(row).map((n) => [str(n.id), n]));
}

/**
 * The Flows tab: one card per validated flow.
 * @returns {Array<{id, name, anchored, entry, unanchored, trigger, narrative, steps, outcome}>}
 */
export function flowCards(row) {
  const byId = nodeIndex(row);
  const cflows = obj(computedOf(row).flows);
  return arr(row?.map?.flows).map((f) => {
    const id = str(f.id);
    const c = obj(cflows[id]);
    const ep = c.anchor === 'anchored' && c.entryPoint ? c.entryPoint : null;
    const entry = ep
      ? {
          entryId: str(ep.entryId),
          kind: str(ep.kind),
          kindLabel: entryKindLabel(ep.kind),
          label: str(ep.label) || str(ep.path),
          path: str(ep.path),
          line: posInt(ep.line),
          requestFlow: routeFlowScope({ kind: ep.kind, label: ep.label, path: ep.path }),
        }
      : null;
    const moves = arr(c.steps);
    const steps = arr(f.steps).map((s, i) => {
      const node = str(s.node);
      const move = i === 0 ? (c.entryMove ?? null) : (moves[i - 1] ?? null);
      return {
        n: i + 1,
        node,
        path: str(byId.get(node)?.path) || node,
        does: str(s.does),
        move,
        moveTip: move ? MOVE_TIPS[move] ?? '' : '',
        moveFrom: i === 0 ? 'from the entry point' : `from step ${i}`,
      };
    });
    return {
      id,
      name: str(f.name) || id,
      anchored: entry !== null,
      entry,
      unanchored: entry ? null : { entryPoint: str(f.entry_point) || null },
      trigger: str(f.trigger),
      narrative: str(f.narrative),
      steps,
      outcome: str(f.outcome),
    };
  });
}

/** "75%" for a tested share, "—" when there is nothing testable. */
export function testedText(share) {
  return Number.isFinite(share) ? `${Math.round(share * 100)}%` : '—';
}

/**
 * The Modules tab: the overview, "start here" and one row per node.
 */
export function modulesView(row) {
  const ov = obj(row?.map?.overview);
  const cnodes = obj(computedOf(row).nodes);
  return {
    whatItDoes: str(ov.what_it_does),
    startHere: arr(ov.start_here).map((s) => ({ path: str(s.path), why: str(s.why) })),
    rows: nodesOf(row).map((n) => {
      const id = str(n.id);
      const c = obj(cnodes[id]);
      const checked = arr(c.evidence);
      return {
        id,
        path: str(n.path),
        type: str(n.type),
        role: str(n.role),
        summary: str(n.summary),
        entrypoints: arr(n.entrypoints).map(str),
        tests: arr(n.tests).map(str),
        evidence: arr(n.evidence).map((e, i) => ({ path: str(e.path), symbol: str(e.symbol), verified: checked[i]?.verified === true })),
        reach: Number.isFinite(c.reach) ? c.reach : null,
        chokepoints: Number.isFinite(c.chokepoints) ? c.chokepoints : null,
        testedShare: Number.isFinite(c.testedShare) ? c.testedShare : null,
        tested: testedText(c.testedShare),
      };
    }),
  };
}

const edgeLabel = (e) => `${str(e.from)} → ${str(e.to)}`;

/**
 * The Report tab sections.
 * @param {{row: object|null, failed: object|null, stale: object|null}} input
 *   row: the latest ok map; failed: a newer failed run; stale: CODEMAP_STALE stale ({changed, added, removed}) or null
 */
export function reportView({ row = null, failed = null, stale = null } = {}) {
  const src = failed ?? row;
  const v = obj(row?.validation);
  const dropped = obj(v.dropped);
  const graph = obj(v.graph);
  const update = row?.mode === 'update' ? obj(v.update) : null;
  const cov = obj(v.coverage);
  const staleList = stale
    ? [
        ...arr(stale.changed).map((m) => ({ module: str(m), change: 'changed' })),
        ...arr(stale.added).map((m) => ({ module: str(m), change: 'new' })),
        ...arr(stale.removed).map((m) => ({ module: str(m), change: 'removed' })),
      ]
    : [];
  return {
    run: src
      ? {
          provider: str(src.provider),
          model: str(src.model),
          durationMs: Number.isFinite(src.durationMs) ? src.durationMs : null,
          commitSha: str(src.commitSha),
          dirty: src.worktreeDirty === true,
          mode: src.mode === 'update' ? 'update' : 'full',
          status: str(src.status),
        }
      : null,
    stale: staleList,
    affectedFlows: update ? arr(update.affectedFlows).map((f) => ({ id: str(f.id), name: str(f.name) || str(f.id), entryPoint: str(f.entryPoint), files: arr(f.files).map(str) })) : null,
    dropped: [
      ...arr(dropped.nodes).map((d) => ({ what: 'Module', label: `${str(d.id)}${d.path ? ` (${str(d.path)})` : ''}`, reason: str(d.reason) })),
      ...arr(dropped.edges).map((d) => ({ what: 'Edge', label: `${edgeLabel(d)}${d.type ? ` (${str(d.type)})` : ''}`, reason: str(d.reason) })),
      ...arr(dropped.steps).map((d) => ({ what: 'Flow step', label: `${str(d.flow)} step ${Number(d.index) + 1}: ${str(d.node)}`, reason: str(d.reason) })),
      ...arr(dropped.flows).map((d) => ({ what: 'Flow', label: str(d.id), reason: str(d.reason) })),
      ...arr(dropped.startHere).map((d) => ({ what: 'Start here', label: str(d.path), reason: str(d.reason) })),
    ],
    droppedCount: Number.isFinite(row?.droppedCount) ? row.droppedCount : null,
    unverified: arr(v.unverified).map((u) => ({
      owner: u.node != null ? `module ${str(u.node)}` : u.from != null ? `edge ${edgeLabel(u)}` : '',
      path: str(u.path),
      symbol: str(u.symbol),
      reason: str(u.reason),
    })),
    unanchored: arr(v.unanchoredFlows).map((u) => ({ flow: str(u.flow), entryPoint: u.entryPoint ? str(u.entryPoint) : null, reason: str(u.reason) })),
    moves: arr(v.stepMoves).map((m) => ({ flow: str(m.flow), step: Number(m.index) + 1, label: `${str(m.from)} → ${str(m.to)}`, status: str(m.status), reason: str(m.reason) })),
    edges: [
      ...arr(graph.weak).map((e) => ({ label: edgeLabel(e), type: str(e.type), status: 'weak', reason: str(e.reason) })),
      ...arr(graph.notInGraph).map((e) => ({ label: edgeLabel(e), type: str(e.type), status: 'not in graph', reason: str(e.reason) })),
    ],
    coverage: {
      top: Number.isFinite(cov.top) ? cov.top : null,
      considered: Number.isFinite(cov.considered) ? cov.considered : null,
      uncovered: arr(cov.uncovered).map((e) => ({
        entryId: str(e.entryId),
        kind: str(e.kind),
        kindLabel: entryKindLabel(e.kind),
        label: str(e.label) || str(e.path),
        path: str(e.path),
        line: posInt(e.line),
        reachFiles: Number.isFinite(e.reachFiles) ? e.reachFiles : null,
      })),
    },
    unknowns: arr(v.unknownEdges).map((e) => ({ label: edgeLabel(e), type: str(e.type), reason: str(e.reason) })),
    html: v.html && typeof v.html === 'object' ? { stored: v.html.stored === true, reason: str(v.html.reason) } : null,
    failure: failed
      ? { code: str(failed.validation?.code) || 'failed', message: str(failed.validation?.error || failed.validation?.message) || 'The run failed.', rawOutput: typeof failed.rawOutput === 'string' ? failed.rawOutput : null }
      : null,
  };
}
