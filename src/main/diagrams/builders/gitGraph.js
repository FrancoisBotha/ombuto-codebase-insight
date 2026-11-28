// Git graph builder (CDIAG-007, FR-115): branches and merges for a bounded
// commit range, from raw_commit (Extract history; commits that only touched
// excluded paths were never written, EXCL-008).
//
// Range: { kind: 'range', from?, to? }: the commits reachable from `to`
// (default the analysed commit) and not reachable from `from`, newest first
// in the same topological order as Commit History (orderNewestFirst). At
// most options.commits are shown (default DEFAULT_GIT_COMMITS), never more
// than GIT_GRAPH_MAX_COMMITS (src/shared/diagrams/diagramModel.js); the
// footer says "showing N of M commits" when the range is longer.
//
//   commit  { id, sha, shortSha, parents (shas inside the shown set), subject,
//           authorName, authorKind (human | bot | agent) and identityName
//           (metric_author; AUTHID-011, epic 46 FR-229; without metric_author
//           rows: the record, kind human), committedAt, isMerge, refs (the
//           analysed branch on the analysed commit) }
//   edge    child to parent, id '<child>-><parent>', kind 'parent' for the
//           first parent and 'merge' for the others, between shown commits.
import { orderNewestFirst } from '../../../worker/transform/churn.js';
import {
  emptyDiagram,
  makeEdge,
  compareEdges,
  note,
  gitCommitLimit,
} from '../../../shared/diagrams/diagramModel.js';
import { identityColumns, identityJoin } from '../../queries/identityQueries.js';

const splitParents = (s) => (s === '' ? [] : s.split(' '));

function loadCommits(db) {
  const info = new Map();
  for (const r of db
    .prepare(
      `SELECT c.sha, c.parent_shas, c.committed_at, c.subject, a.name AS author_name, ${identityColumns('a', 'ma')}
         FROM raw_commit c JOIN raw_author a ON a.id = c.author_id
         ${identityJoin('ma', 'c.author_id')}`,
    )
    .all()) {
    info.set(r.sha, {
      sha: r.sha,
      parentShas: splitParents(r.parent_shas),
      committedAt: r.committed_at,
      subject: r.subject,
      authorName: r.author_name,
      authorKind: r.author_kind,
      identityName: r.identity_name,
    });
  }
  return info;
}

function reachable(start, info) {
  const seen = new Set();
  const stack = info.has(start) ? [start] : [];
  while (stack.length > 0) {
    const sha = stack.pop();
    if (seen.has(sha)) continue;
    seen.add(sha);
    for (const p of info.get(sha).parentShas) if (info.has(p) && !seen.has(p)) stack.push(p);
  }
  return seen;
}

/** The range's commits, newest first (all of them, before the cap). */
function rangeOrder(ctx, scope, info) {
  const to = scope.to ?? ctx.commitSha;
  const order = orderNewestFirst(to, info.values());
  if (!scope.from) return order;
  const base = reachable(scope.from, info);
  return order.filter((sha) => !base.has(sha));
}

export function buildGitGraph(ctx, scope, options) {
  const limit = gitCommitLimit(options.commits);
  const info = loadCommits(ctx.db);
  const order = rangeOrder(ctx, scope, info);
  const shownShas = order.slice(0, limit);
  const shown = new Set(shownShas);
  const edges = [];
  const commits = shownShas.map((sha) => {
    const c = info.get(sha);
    c.parentShas.forEach((p, i) => {
      if (shown.has(p)) edges.push(makeEdge({ id: `${sha}->${p}`, from: sha, to: p, kind: i === 0 ? 'parent' : 'merge' }));
    });
    return {
      id: sha,
      sha,
      shortSha: sha.slice(0, 7),
      parents: c.parentShas.filter((p) => shown.has(p)),
      subject: c.subject,
      authorName: c.authorName,
      authorKind: c.authorKind,
      identityName: c.identityName,
      committedAt: c.committedAt,
      isMerge: c.parentShas.length > 1,
      refs: sha === ctx.commitSha && ctx.branch ? [ctx.branch] : [],
    };
  });
  edges.sort(compareEdges);
  const truncated = order.length > shownShas.length;
  return {
    ...emptyDiagram('git_graph', ctx.commitSha, scope),
    title: 'Git graph',
    source: ctx.branch ?? ctx.commitSha.slice(0, 7),
    commits,
    edges,
    completeness: {
      shown: commits.length,
      total: order.length,
      limit,
      truncated,
      edgesShown: edges.length,
      edgesTotal: edges.length,
      notes: truncated ? [note('truncated', commits.length, `showing ${commits.length} of ${order.length} commits`)] : [],
    },
  };
}

export const gitGraphBuilder = {
  build: buildGitGraph,
  /** One git graph card when the analysed commit is in the extracted history. */
  cards(ctx) {
    const info = loadCommits(ctx.db);
    if (!info.has(ctx.commitSha)) return [];
    const total = orderNewestFirst(ctx.commitSha, info.values()).length;
    return [
      {
        type: 'git_graph',
        scope: { kind: 'range', path: null },
        title: 'Git graph',
        source: ctx.branch ?? ctx.commitSha.slice(0, 7),
        counts: { commits: Math.min(total, gitCommitLimit()), total },
      },
    ];
  },
};
