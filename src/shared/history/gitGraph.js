// Git graph lane layout for the Commit History screen (epic 4, FR-027). Pure:
// given one page of commits, newest first (as the commit list query returns
// them), it assigns each commit a lane and lists the edges from each row to
// the next, from parent_shas alone. No refs: history is HEAD only.
//
// Lanes. Each lane waits for one sha. A commit takes the first lane waiting
// for it (else the first free lane, else a new one); the other lanes waiting
// for it end there. Its first parent continues in its lane, unless another
// lane already waits for that parent; each other parent joins the lane already
// waiting for it or takes the first free lane. HEAD and its first-parent chain
// therefore stay in lane 0.
//
// Edges. Row i's `edges` run from row i to row i + 1: `from` is the lane at
// row i, `to` the lane at row i + 1. A straight line has from === to; a fork
// or a merge has from !== to (the screen draws a bezier). The last row's edges
// lead to parents beyond the page and continue down their lane.
//
// Cap. Lanes at or beyond `maxLanes` (default MAX_VISIBLE_LANES) collapse into
// one overflow column at index `maxLanes`: their commits get `overflow: true`,
// edges inside the overflow column are dropped and the rest are clamped to it.
//
// First-parent mode follows only each commit's first parent, so the page is a
// single lane when it is the first-parent chain.

/** The most lanes the git graph draws; wider histories collapse into one overflow column. */
export const MAX_VISIBLE_LANES = 8;

/**
 * @param {ReadonlyArray<{sha: string, parentShas: ReadonlyArray<string>}>} commits  one page, newest first
 * @param {{firstParent?: boolean, maxLanes?: number}} [options]
 * @returns {{rows: Array<{sha: string, lane: number, isMerge: boolean, overflow: boolean,
 *                         edges: Array<{from: number, to: number}>}>,
 *            laneCount: number, maxLanes: number, truncated: boolean, firstParent: boolean}}
 *   `laneCount`: columns to draw, overflow column included.
 */
export function layoutGitGraph(commits, options = {}) {
  const firstParent = options.firstParent === true;
  const maxLanes = Number.isInteger(options.maxLanes) && options.maxLanes >= 1 ? options.maxLanes : MAX_VISIBLE_LANES;

  const active = []; // lane → sha it waits for, or null when free
  let pending = []; // edges leaving the previous row: { from, lane } (target resolved at the next row)
  const raw = [];
  let widest = 0;

  const freeLane = () => {
    const i = active.indexOf(null);
    if (i >= 0) return i;
    active.push(null);
    return active.length - 1;
  };

  for (const commit of commits) {
    let lane = active.indexOf(commit.sha);
    if (lane < 0) lane = freeLane();

    // Resolve the previous row's edges now that this commit's lane is known.
    if (raw.length > 0) raw[raw.length - 1].edges = pending.map((e) => ({ from: e.from, to: active[e.lane] === commit.sha ? lane : e.lane }));

    for (let j = 0; j < active.length; j++) if (active[j] === commit.sha) active[j] = null;
    // Lanes passing straight by this row: those still waiting for another commit.
    pending = [];
    for (let j = 0; j < active.length; j++) if (active[j] !== null) pending.push({ from: j, lane: j });

    const parents = firstParent ? commit.parentShas.slice(0, 1) : commit.parentShas;
    parents.forEach((p, i) => {
      let k = active.indexOf(p);
      if (k < 0) {
        k = i === 0 && active[lane] === null ? lane : freeLane();
        active[k] = p;
      }
      if (!pending.some((e) => e.from === lane && e.lane === k)) pending.push({ from: lane, lane: k });
    });

    while (active.length > 0 && active[active.length - 1] === null) active.pop();
    widest = Math.max(widest, active.length, lane + 1);

    raw.push({ sha: commit.sha, lane, isMerge: commit.parentShas.length > 1, edges: [] });
  }
  if (raw.length > 0) raw[raw.length - 1].edges = pending.map((e) => ({ from: e.from, to: e.lane }));

  // Collapse lanes beyond the cap into the overflow column.
  const clamp = (l) => Math.min(l, maxLanes);
  const rows = raw.map((r) => {
    const seen = new Set();
    const edges = [];
    for (const e of r.edges) {
      const from = clamp(e.from);
      const to = clamp(e.to);
      if (from === maxLanes && to === maxLanes) continue;
      const key = `${from}>${to}`;
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push({ from, to });
    }
    return { sha: r.sha, lane: clamp(r.lane), isMerge: r.isMerge, overflow: r.lane >= maxLanes, edges };
  });
  const truncated = widest > maxLanes;
  return { rows, laneCount: truncated ? maxLanes + 1 : widest, maxLanes, truncated, firstParent };
}
