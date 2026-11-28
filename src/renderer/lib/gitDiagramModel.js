// Git graph renderer view model (CDIAG-010, epic 17 FR-115, NFR-032). Lays a
// git_graph diagram's commits (newest first, parents inside the shown range;
// src/main/diagrams/builders/gitGraph.js) out in lanes with the Commit History
// lane layout (src/shared/history/gitGraph.js) and its SVG geometry
// (commitHistoryModel.graphGeometry): each branch in its own lane, forks and
// merges as curves, merge commits hollow. Rows carry the commit text for the
// list beside the graph; branch tips (no child in the range) are marked and
// show their refs. Bot and agent commits carry a `badge` ("Bot" / "AI agent",
// lib/authorKindModel.js; AUTHID-011, epic 46 FR-229).
//
// The range is bounded: gitCountChoices() offers commit counts up to the
// documented cap GIT_GRAPH_MAX_COMMITS (src/shared/diagrams/diagramModel.js),
// which the main process enforces whatever is asked for. Pure, no I/O.
import { layoutGitGraph } from '../../shared/history/gitGraph.js';
import { graphGeometry, ROW_HEIGHT } from './commitHistoryModel.js';
import { clip } from './boxDiagramModel.js';
import { authorKindBadge } from './authorKindModel.js';
import { DEFAULT_GIT_COMMITS, GIT_GRAPH_MAX_COMMITS } from '../../shared/diagrams/diagramModel.js';

export const GIT_ROW_HEIGHT = ROW_HEIGHT;

const COUNT_STEPS = [50, 100, DEFAULT_GIT_COMMITS, 300, GIT_GRAPH_MAX_COMMITS];

/** Commit counts the git graph offers, ascending, never above GIT_GRAPH_MAX_COMMITS. */
export function gitCountChoices() {
  return [...new Set(COUNT_STEPS.filter((n) => n >= 1 && n <= GIT_GRAPH_MAX_COMMITS))].sort((a, b) => a - b);
}

/**
 * Lanes, nodes and rows to draw.
 * @param {object|null} model  a git_graph diagram model
 * @param {string|null} selectedSha  the commit to ring
 */
export function buildGitView(model, selectedSha) {
  const commits = Array.isArray(model?.commits) ? model.commits : [];
  const layout = layoutGitGraph(commits.map((c) => ({ sha: c.sha, parentShas: Array.isArray(c.parents) ? c.parents : [] })));
  const geo = graphGeometry(layout, selectedSha ?? null);
  const hasChild = new Set();
  for (const c of commits) for (const p of c.parents ?? []) hasChild.add(p);
  const rows = commits.map((c, i) => ({
    sha: c.sha,
    short: clip(c.shortSha ?? String(c.sha).slice(0, 7), 12),
    subject: clip(c.subject, 200),
    author: clip(c.authorName, 40),
    badge: authorKindBadge(c.authorKind),
    refs: (Array.isArray(c.refs) ? c.refs : []).map((r) => clip(r, 40)),
    isMerge: c.isMerge === true || (c.parents?.length ?? 0) > 1,
    isTip: !hasChild.has(c.sha),
    selected: c.sha === selectedSha,
    lane: layout.rows[i]?.lane ?? 0,
    y: i * ROW_HEIGHT,
  }));
  return {
    width: geo.width,
    height: geo.height,
    laneCount: layout.laneCount,
    lines: geo.lines,
    curves: geo.curves,
    circles: geo.circles,
    rows,
    stats: {
      commits: rows.length,
      merges: rows.filter((r) => r.isMerge).length,
      branches: rows.filter((r) => r.isTip).length,
    },
  };
}
