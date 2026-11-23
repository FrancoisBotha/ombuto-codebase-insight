// The Indexing Rails note (epic 31 §6, NFR-062, RAILS-009): one line per Rails
// app detected in the open commit, from its detection record
// (metric_rails_app over pipeline:rails-apps), e.g.
//   "Rails app detected at apps/shop · 42 routes (3 skipped as dynamic) · 7 constants unresolved".
// A non-Rails repo has no apps, so there are no lines. Pure.

/** How the note names an app at the repository root (app_root ''). */
export const REPO_ROOT_LABEL = 'the repository root';

const count = (v) => (Number.isFinite(v) && v >= 0 ? v : 0);
const plural = (n, one, many) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

/**
 * @param {Array<{root: string, routeCount?: number, skippedRouteCount?: number, unresolvedConstantCount?: number}>|null|undefined} apps
 * @returns {Array<{root: string, text: string}>}  one entry per valid app, in order
 */
export function railsNotes(apps) {
  if (!Array.isArray(apps)) return [];
  return apps
    .filter((a) => a !== null && typeof a === 'object' && typeof a.root === 'string')
    .map((a) => {
      const at = a.root === '' ? REPO_ROOT_LABEL : a.root;
      const routes = plural(count(a.routeCount), 'route', 'routes');
      const skipped = count(a.skippedRouteCount).toLocaleString();
      const unresolved = plural(count(a.unresolvedConstantCount), 'constant', 'constants');
      return { root: a.root, text: `Rails app detected at ${at} · ${routes} (${skipped} skipped as dynamic) · ${unresolved} unresolved` };
    });
}

/** The note lines' text only. */
export function railsNoteLines(apps) {
  return railsNotes(apps).map((n) => n.text);
}
