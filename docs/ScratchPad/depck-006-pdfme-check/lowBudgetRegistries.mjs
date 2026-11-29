// DEPCK-006 test hook for the throw-away run only: the real registry clients
// with a lowered per-registry time budget, read from
// DEPCK006_REGISTRY_BUDGET_MS (set by analyse.mjs --budget-ms). Loaded in the
// sync bridge's worker thread in place of registries/index.js.
import { lookupRegistries } from '../../../src/worker/deps/lookups/registries/index.js';

export async function lookupRegistriesLowBudget({ packages }) {
  const budgetMs = Number(process.env.DEPCK006_REGISTRY_BUDGET_MS);
  return lookupRegistries(packages, Number.isFinite(budgetMs) && budgetMs >= 0 ? { budgetMs } : {});
}
