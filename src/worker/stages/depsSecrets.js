// Stage 4, Dependencies & secrets (Architecture §3; epic 8 and epic 9).
//
// Dependencies half, lockfile extraction (DEPHL-001, FR-049): finds the
// supported lockfiles at the analysed commit, respecting the run's
// exclusions, and parses them into raw_lockfile and raw_lockfile_entry with
// direct and dev flags. Parsers come from the format registry in
// src/worker/deps/lockfiles/index.js; see src/worker/deps/extractLockfiles.js
// for the re-use and malformed-lockfile rules.
//
// Advisory lookups (DEPHL-004, FR-050): when ctx.onlineLookups is on and a
// lookup is wired in, the commit's package versions are checked against
// OSV.dev into raw_advisory / raw_advisory_query, with a freshness cache; see
// src/worker/deps/advisoryLookups.js. The registered `depsSecretsStage` has
// no lookup wired in, so it never touches the network (tests use it); the
// real worker (src/worker/pipeline.js) swaps in
// `createDepsSecretsStage({ lookupAdvisories: createSyncAdvisoryLookup() })`.
//
// Registry lookups (DEPHL-005, FR-051): likewise, the commit's package
// versions are looked up on npm, PyPI, Maven Central, NuGet, the Go proxy and
// crates.io into raw_package / raw_package_version, with a freshness cache;
// see src/worker/deps/registryLookups.js. The real worker wires in
// `lookupRegistries: createSyncRegistryLookup()` too.
// Secret scanning (epic 9) arrives in a later ticket.
//
// Dependency transform (DEPHL-006, FR-052): last, the commit's lockfile
// entries and the lookup caches become metric_dependency and
// metric_dependency_advisory (checked / not_checked, outdated, major behind,
// licence flag, advisories); see src/worker/deps/dependencyMetrics.js. It
// runs here rather than in the Transform stage because it needs this stage's
// raw rows.
//
// Runs synchronously inside the runner's transaction. Returns
// `{ rowsWritten }`, or `{ rowsWritten, warning }` when some lockfile could
// not be parsed or some package could not be checked online; neither ever
// fails the run.
import { extractLockfiles } from '../deps/extractLockfiles.js';
import { runAdvisoryLookups } from '../deps/advisoryLookups.js';
import { runRegistryLookups } from '../deps/registryLookups.js';
import { transformDependencies } from '../deps/dependencyMetrics.js';

export const DEPS_SECRETS_STAGE_ID = 'deps_secrets';

/**
 * @param {{db: import('better-sqlite3').Database, commitSha: string, onlineLookups?: boolean,
 *          isExcluded?: (path: string) => boolean, progress?: Function}} ctx
 * @param {{registry?: object, warn?: (message: string) => void,
 *          lookupAdvisories?: Function|null, lookupRegistries?: Function|null, now?: () => number}} [deps]
 *        lookupAdvisories: synchronous OSV lookup (see advisoryLookups.js); none = no advisory lookups.
 *        lookupRegistries: synchronous registry lookup (see registryLookups.js); none = no registry lookups.
 *        now: seconds, for the lookup caches (tests).
 * @returns {{rowsWritten: number, warning?: string}}
 */
export function runDepsSecrets(ctx, deps = {}) {
  const lockfiles = extractLockfiles(ctx, deps);
  const advisories = runAdvisoryLookups(ctx, {
    blobShas: lockfiles.blobShas,
    lookupAdvisories: deps.lookupAdvisories ?? null,
    ...(deps.now ? { now: deps.now } : {}),
  });
  const registries = runRegistryLookups(ctx, {
    blobShas: lockfiles.blobShas,
    lookupRegistries: deps.lookupRegistries ?? null,
    ...(deps.now ? { now: deps.now } : {}),
  });
  const metrics = transformDependencies(ctx, {
    ...(deps.registry ? { registry: deps.registry } : {}),
    ...(deps.now ? { now: deps.now } : {}),
  });
  const rowsWritten = lockfiles.rowsWritten + advisories.rowsWritten + registries.rowsWritten + metrics.rowsWritten;
  const warnings = [lockfiles.warning, advisories.warning, registries.warning].filter(Boolean);
  return warnings.length ? { rowsWritten, warning: warnings.join('; ') } : { rowsWritten };
}

/**
 * Builds the stage with its online lookups wired in.
 *
 * @param {{lookupAdvisories?: Function|null, lookupRegistries?: Function|null, now?: () => number}} [deps]
 */
export function createDepsSecretsStage(deps = {}) {
  return Object.freeze({
    id: DEPS_SECRETS_STAGE_ID,
    label: 'Dependencies & secrets',
    run: (ctx) => runDepsSecrets(ctx, deps),
  });
}

/** Registry entry for src/worker/stages/index.js (no network lookups wired in). */
export const depsSecretsStage = createDepsSecretsStage();
