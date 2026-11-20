// help:context IPC handler (epic 21 HELP-007, NFR-042). The renderer sends a
// small plain screen descriptor; main builds the screen's bounded summary
// from the query modules for the open repo at its HEAD. Read-only, and it
// never talks to a provider: opening the help panel or switching screens
// sends nothing anywhere (only a help question does, HELP-008).
import { buildScreenContext, emptyScreenContext, normaliseDescriptor } from './screenContext.js';

/** The Complexity thresholds preset ('10/20' | '15/30') as { warn, critical }; {} when unreadable. */
function parseThresholds(preset) {
  const m = typeof preset === 'string' ? /^(\d+)\/(\d+)$/.exec(preset) : null;
  return m ? { warn: Number(m[1]), critical: Number(m[2]) } : {};
}

/**
 * @param {object} deps
 * @param {(fn: (db: object, repo: {headSha: string}) => any) => any} deps.query
 *        runs fn against the open repo's insight.db; null with no repo open
 * @param {() => string} [deps.thresholds]  the saved Complexity thresholds preset
 * @param {typeof buildScreenContext} [deps.build]
 */
export function createHelpHandlers({ query, thresholds = () => null, build = buildScreenContext }) {
  return {
    /** IPC.HELP_CONTEXT (descriptor) → { screen, text, facts, truncated }; an empty context on any failure. */
    context(descriptor) {
      const d = normaliseDescriptor(descriptor);
      if (!d) return emptyScreenContext(null);
      try {
        const result = query((db, repo) => build(db, d, { commitSha: repo.headSha, thresholds: parseThresholds(thresholds()) }));
        return result ?? emptyScreenContext(d.screen);
      } catch {
        return emptyScreenContext(d.screen);
      }
    },
  };
}
