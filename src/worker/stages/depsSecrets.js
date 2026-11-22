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
//
// Secret scan (SECRT-003, FR-057, NFR-015): the commit's text blobs (minus
// lockfiles, generated, binary and excluded files) are scanned with the shared
// secret-rules module into metric_secret_finding, with first_seen_sha from
// blame; see src/worker/secrets/scanSecrets.js. ctx.secretScan === false skips
// it (and clears the commit's old findings). Full secret values never leave
// the detector: rows, warnings and progress carry masked previews only.
//
// Dependency transform (DEPHL-006, FR-052): last, the commit's lockfile
// entries and the lookup caches become metric_dependency and
// metric_dependency_advisory (checked / not_checked, outdated, major behind,
// licence flag, advisories); see src/worker/deps/dependencyMetrics.js. It
// runs here rather than in the Transform stage because it needs this stage's
// raw rows.
//
// Per-repo switches (epic 32, PIPE-004): ctx.dependenciesSwitch === false
// skips the dependency part (lockfiles, lookups, dependency transform) and
// ctx.secretScanSwitch === false skips the secret scan. A part that is off is
// skipped, not cleared: its earlier rows stay, and the runner carries them
// forward to a new commit (src/worker/carryForward.js).
//
// Runs synchronously inside the runner's transaction. Returns
// `{ rowsWritten }`, or `{ rowsWritten, warning }` when some lockfile could
// not be parsed, some package could not be checked online or some file could
// not be scanned for secrets; none of these ever fails the run.
import { extractLockfiles } from '../deps/extractLockfiles.js';
import { scanSecrets } from '../secrets/scanSecrets.js';
import { runAdvisoryLookups } from '../deps/advisoryLookups.js';
import { runRegistryLookups } from '../deps/registryLookups.js';
import { transformDependencies } from '../deps/dependencyMetrics.js';

export const DEPS_SECRETS_STAGE_ID = 'deps_secrets';

/**
 * @param {{db: import('better-sqlite3').Database, commitSha: string, onlineLookups?: boolean,
 *          secretScan?: boolean, dependenciesSwitch?: boolean, secretScanSwitch?: boolean,
 *          isExcluded?: (path: string) => boolean, progress?: Function}} ctx
 * @param {{registry?: object, warn?: (message: string) => void,
 *          lookupAdvisories?: Function|null, lookupRegistries?: Function|null, now?: () => number,
 *          detectSecrets?: Function}} [deps]
 *        detectSecrets: the secret detector (tests); default src/shared/secretRules.js detect.
 *        lookupAdvisories: synchronous OSV lookup (see advisoryLookups.js); none = no advisory lookups.
 *        lookupRegistries: synchronous registry lookup (see registryLookups.js); none = no registry lookups.
 *        now: seconds, for the lookup caches (tests).
 * @returns {{rowsWritten: number, warning?: string}}
 */
export function runDepsSecrets(ctx, deps = {}) {
  // Per-repo switches (epic 32, PIPE-004): a part that is off is skipped, not
  // cleared, so its earlier rows stay. Only an explicit false turns a part
  // off. The global ctx.secretScan === false keeps its own behaviour (the
  // scan runs and clears the commit's findings); the runner never sets
  // secretScanSwitch false for it.
  const dependenciesOn = ctx.dependenciesSwitch !== false;
  const secretsOn = ctx.secretScanSwitch !== false;
  const none = { rowsWritten: 0, warning: null };
  const parts = dependenciesOn ? runDependencyPart(ctx, deps) : [none];
  const secrets = secretsOn ? runSecretScan(ctx, deps) : none;
  const rowsWritten = parts.reduce((n, p) => n + p.rowsWritten, 0) + secrets.rowsWritten;
  const warnings = [...parts.map((p) => p.warning), secrets.warning].filter(Boolean);
  return warnings.length ? { rowsWritten, warning: warnings.join('; ') } : { rowsWritten };
}

/** Lockfiles, advisory and registry lookups, then the dependency transform. */
function runDependencyPart(ctx, deps) {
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
  return [lockfiles, advisories, registries, { rowsWritten: metrics.rowsWritten, warning: null }];
}

/**
 * The secret scan, guarded so that nothing in it can fail the run: an
 * unexpected error becomes a warning (named by kind only, NFR-015). Nested in
 * the runner's transaction, db.transaction is a savepoint, so a failed scan
 * rolls back its own partial writes and nothing else.
 */
function runSecretScan(ctx, deps) {
  try {
    const scan = () =>
      scanSecrets(ctx, {
        ...(deps.registry ? { registry: deps.registry } : {}),
        ...(deps.warn ? { warn: deps.warn } : {}),
        ...(deps.detectSecrets ? { detectSecrets: deps.detectSecrets } : {}),
      });
    return ctx.db.transaction(scan)();
  } catch (err) {
    const kind = err && typeof err.name === 'string' && err.name !== '' ? err.name : 'Error';
    return { rowsWritten: 0, warning: `Secret scan could not run (${kind})` };
  }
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
