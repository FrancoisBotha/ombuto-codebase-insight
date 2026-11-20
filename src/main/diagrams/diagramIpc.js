// IPC handlers for diagrams:list and diagrams:get (CDIAG-007). Electron-free
// so they can be unit tested: main passes its `query` (runs a function
// against the open repo's readonly insight.db, or returns null without a repo
// or database) and `headSha` (the open repo's analysed commit, or null).
// Arguments from the renderer are validated here; without data every type is
// unavailable with a reason, never an error. The list also carries the AI
// types (epic 18 AIDIAG-005) as aiGroups, each available or unavailable with
// a reason, from the injected aiTypes() (src/main/ai/aiDiagramIpc.js), and
// the Epic 19 call graph / request flow as callGroups plus the detected
// routes (CALLG-007, ./callDiagrams.js), the Epic 20 module API as
// apiGroups (STAPI-006, ./apiDiagrams.js), the Epic 20 state machines as
// stateGroups (STAPI-004, ./stateDiagrams.js) and the route surface as
// surfaceGroups (STAPI-008, ./apiDiagrams.js).
import { listDiagrams, getDiagram, emptyDiagramList, unavailableDiagram, requireType, normaliseScope } from './diagramQueries.js';

/**
 * @param {{query: (fn: (db: import('better-sqlite3').Database, repo: {headSha: string}) => any) => any,
 *          headSha: () => string|null,
 *          aiTypes?: () => Array<{kind: string, label: string, available: boolean, code: string|null, reason: string|null}>}} deps
 */
export function createDiagramHandlers({ query, headSha, aiTypes = null }) {
  const aiGroups = () => {
    if (typeof aiTypes !== 'function') return [];
    try {
      return aiTypes() ?? [];
    } catch {
      return [];
    }
  };
  return {
    list() {
      const list = query((db, repo) => listDiagrams(db, repo.headSha)) ?? emptyDiagramList(headSha());
      return { ...list, aiGroups: aiGroups() };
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
