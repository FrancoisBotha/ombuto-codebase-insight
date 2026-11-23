// Saving expected services takes effect on the next query, without a pipeline run.
export function createEgressAllowlistHandlers({ allowlist, currentRepo }) {
  const mutate = (method, entry) => {
    const repo = currentRepo();
    if (!repo) return { ok: false, message: 'No repository is open.' };
    try { return { ok: true, entries: allowlist[method](repo.repoId, entry) }; }
    catch (error) { return { ok: false, message: error.message }; }
  };
  return {
    get: () => { const repo = currentRepo(); return repo ? allowlist.get(repo.repoId) : null; },
    add: entry => mutate('add', entry),
    remove: entry => mutate('remove', entry),
  };
}
