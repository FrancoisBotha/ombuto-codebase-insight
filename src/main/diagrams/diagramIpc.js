// IPC handlers for diagrams:list and diagrams:get (CDIAG-007). Electron-free
// so they can be unit tested: main passes its `query` (runs a function
// against the open repo's readonly insight.db, or returns null without a repo
// or database) and `headSha` (the open repo's analysed commit, or null).
// Arguments from the renderer are validated here; without data every type is
// unavailable with a reason, never an error.
import { listDiagrams, getDiagram, emptyDiagramList, unavailableDiagram, requireType, normaliseScope } from './diagramQueries.js';

/**
 * @param {{query: (fn: (db: import('better-sqlite3').Database, repo: {headSha: string}) => any) => any,
 *          headSha: () => string|null}} deps
 */
export function createDiagramHandlers({ query, headSha }) {
  return {
    list() {
      return query((db, repo) => listDiagrams(db, repo.headSha)) ?? emptyDiagramList(headSha());
    },
    get(type, scope = null, options = null) {
      requireType(type);
      normaliseScope(type, scope);
      if (options !== null && options !== undefined && (typeof options !== 'object' || Array.isArray(options))) {
        throw new TypeError('diagrams: options must be an object');
      }
      return query((db, repo) => getDiagram(db, repo.headSha, type, scope, options)) ?? unavailableDiagram(headSha(), type, scope);
    },
  };
}
