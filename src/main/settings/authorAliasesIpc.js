// Handlers behind IPC.SETTINGS_AUTHOR_ALIASES_GET / _SET and
// SETTINGS_AUTHOR_IDENTITIES (epic 46 FR-228, AUTHID-009). Pure of Electron:
// main injects the aliases store, the open repo and a reader for the head
// analysis's identities (src/main/queries/authorIdentityQueries.js), so unit
// tests drive them without an insight.db.
//
// SET only saves. It never starts a run and never rebuilds the database: the
// aliases apply from the next analysis (main passes them to the worker as
// START_RUN.authorAliases; Transform rewrites metric_author and the ownership
// metrics). They are not part of the rebuild keys (exclusions, extractor
// version), so a re-analysis reuses every extracted blob. The answer always
// carries pending: true, a re-analysis is needed.

const NO_REPO = 'No repository is open.';

/**
 * @param {object} deps
 * @param {ReturnType<import('./authorAliasesStore.js').createAuthorAliasesStore>} deps.authorAliases
 * @param {() => ({repoId: string} | null)} deps.currentRepo  the repo open in the app, or null
 * @param {(repo: object) => ({identities: Array<object>, suggestions: Array<object>} | null)} deps.readIdentities
 *        the open repo's identities and suggested merges, or null when it has no database yet
 */
export function createAuthorAliasesHandlers({ authorAliases, currentRepo, readIdentities } = {}) {
  if (!authorAliases || typeof authorAliases.get !== 'function' || typeof authorAliases.set !== 'function') {
    throw new TypeError('createAuthorAliasesHandlers needs the author aliases store');
  }
  if (typeof currentRepo !== 'function') throw new TypeError('createAuthorAliasesHandlers needs currentRepo()');
  if (typeof readIdentities !== 'function') throw new TypeError('createAuthorAliasesHandlers needs readIdentities(repo)');

  return {
    /** @returns {{aliases: Array<object>} | null}  the open repo's saved list; null with no repo open */
    get() {
      const repo = currentRepo();
      return repo ? { aliases: authorAliases.get(repo.repoId) } : null;
    },

    /**
     * Validates and saves the open repo's list. Does not start a run or rebuild.
     * @param {unknown} aliases
     * @returns {{ok: true, aliases: Array<object>, pending: true} | {ok: false, message: string}}
     */
    set(aliases) {
      const repo = currentRepo();
      if (!repo) return { ok: false, message: NO_REPO };
      try {
        return { ok: true, aliases: authorAliases.set(repo.repoId, aliases), pending: true };
      } catch (err) {
        return { ok: false, message: err?.message ?? String(err) };
      }
    },

    /**
     * The Contributors section data: the saved aliases, the head analysis's
     * identities (members, kinds, commit counts, merge rules) and the
     * suggested same-name merges. Empty lists before the first analysis.
     * @returns {{aliases: Array<object>, identities: Array<object>, suggestions: Array<object>} | null}
     */
    identities() {
      const repo = currentRepo();
      if (!repo) return null;
      const data = readIdentities(repo);
      return {
        aliases: authorAliases.get(repo.repoId),
        identities: Array.isArray(data?.identities) ? data.identities : [],
        suggestions: Array.isArray(data?.suggestions) ? data.suggestions : [],
      };
    },
  };
}
