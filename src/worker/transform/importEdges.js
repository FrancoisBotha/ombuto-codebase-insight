// Import edges (MODST-001, FR-035): the language-neutral core of import
// resolution. Each raw import is handed to the resolver registered for the
// importing file's language (src/worker/transform/imports/), and every
// resolved target becomes a file → file edge. import_count is the number of
// imports in `from_path` that resolve to `to_path` (two imports of one file
// count 2). Imports that resolve to nothing are external and produce no edge;
// a file importing itself produces no edge either.
//
// Stats: an import that resolves counts as resolved; one whose specifier looks
// local (the resolver says inRepo) but does not resolve counts as unresolved;
// externals are not counted. The transform stage keeps these counts in its
// pipeline_stage row (no schema change): STAGE_COMPLETED carries them as
// `stats.imports`, and when anything is unresolved the stage's warning note
// (pipeline_stage.error on a done stage) is formatImportStats' text, which
// parseImportStats reads back for the UI.
//
// Besides the aggregated edges, the per-import `resolutions` (one per resolved
// import and target, with the import's kind and imported names) are returned
// for the dead-code detector (CQUAL-003), which needs to know *which* names
// each edge carries and whether the target is taken whole or dynamically. A
// resolver may return `importedNames` with its result to override the raw
// import's (the Ruby constant resolver returns null: its raw importedNames are
// the lexical nesting, not names, RAILS-002).
//
// A resolver may also have `summarize(ctx)`, returning an object of
// language-specific counts that is merged into `details` (Ruby: `rails`, the
// per-app constant counts, RAILS-002); `details` is left out when no resolver
// reports anything. The transform stage sends them out as stats next to
// `imports`.
import { IMPORT_RESOLVERS } from './imports/index.js';

/**
 * @param {object} args
 * @param {Iterable<string>} args.paths   every path in the commit's tree
 * @param {Array<{path: string, language: string|null, specifier: string, kind: string, importedNames: string[]|null}>} args.imports
 * @param {(path: string) => string|null} args.readText   text content of a tree path, or null
 * @param {Record<string, {createContext: Function, resolve: Function}>} [args.resolvers]
 * @returns {{edges: Array<{fromPath: string, toPath: string, importCount: number}>,
 *            resolutions: Array<{fromPath: string, toPath: string, kind: string, importedNames: string[]|null, specifier: string}>,
 *            stats: {resolved: number, unresolved: number},
 *            details?: Record<string, unknown>}}
 */
export function resolveImportEdges({ paths, imports, readText, resolvers = IMPORT_RESOLVERS }) {
  const pathSet = paths instanceof Set ? paths : new Set(paths);
  const textCache = new Map();
  const cachedReadText = (p) => {
    if (!textCache.has(p)) textCache.set(p, pathSet.has(p) ? readText(p) ?? null : null);
    return textCache.get(p);
  };
  const contexts = new Map(); // resolver object → its context for this commit
  const counts = new Map(); // from \0 to → count
  const resolutions = [];
  let resolved = 0;
  let unresolved = 0;

  for (const imp of imports) {
    const resolver = imp.language ? resolvers[imp.language] : null;
    if (!resolver) continue;
    if (!contexts.has(resolver)) contexts.set(resolver, resolver.createContext({ paths: pathSet, readText: cachedReadText }));
    const out = resolver.resolve(imp, imp.path, contexts.get(resolver));
    const targets = [...new Set(Array.isArray(out?.targets) ? out.targets : [])].filter((t) => pathSet.has(t));
    if (targets.length > 0) resolved++;
    else if (out?.inRepo) unresolved++;
    const names = out && 'importedNames' in out ? out.importedNames : imp.importedNames;
    for (const to of targets) {
      if (to === imp.path) continue;
      const key = `${imp.path}\0${to}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
      resolutions.push({
        fromPath: imp.path,
        toPath: to,
        kind: imp.kind,
        importedNames: Array.isArray(names) ? names : null,
        specifier: imp.specifier,
      });
    }
  }

  const edges = [...counts.entries()]
    .map(([key, importCount]) => {
      const [fromPath, toPath] = key.split('\0');
      return { fromPath, toPath, importCount };
    })
    .sort((a, b) => cmp(a.fromPath, b.fromPath) || cmp(a.toPath, b.toPath));
  const details = {};
  for (const [resolver, ctx] of contexts) {
    if (typeof resolver.summarize === 'function') Object.assign(details, resolver.summarize(ctx));
  }
  const result = { edges, resolutions, stats: { resolved, unresolved } };
  if (Object.keys(details).length > 0) result.details = details;
  return result;
}

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

const NOTE_RE = /^Imports: (\d+) of (\d+) in-repo imports did not resolve to a repo file\b/;

/**
 * The transform stage's note for the unresolved share, e.g.
 * "Imports: 3 of 40 in-repo imports did not resolve to a repo file (7.5%); 37 resolved."
 *
 * @param {{resolved: number, unresolved: number}} stats
 */
export function formatImportStats({ resolved, unresolved }) {
  const total = resolved + unresolved;
  const pct = total > 0 ? Math.round((unresolved / total) * 1000) / 10 : 0;
  return `Imports: ${unresolved} of ${total} in-repo imports did not resolve to a repo file (${pct}%); ${resolved} resolved.`;
}

/**
 * Reads formatImportStats' text back (from pipeline_stage.error of the
 * transform stage). Null when the text is not such a note — a done transform
 * stage without one had no unresolved in-repo imports.
 *
 * @param {string|null|undefined} text
 * @returns {{resolved: number, unresolved: number}|null}
 */
export function parseImportStats(text) {
  if (typeof text !== 'string') return null;
  const m = NOTE_RE.exec(text);
  if (!m) return null;
  const unresolved = Number(m[1]);
  return { resolved: Number(m[2]) - unresolved, unresolved };
}
