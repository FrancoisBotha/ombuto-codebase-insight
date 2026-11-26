# Duplication queries and coverage (DUPACC-005)

Code: `src/main/queries/duplicationQueries.js` (groups, coverage, pair
evidence, caches) and `src/shared/duplication/eligibility.js` (the path policy
shared with detection). Definitions consumers display:
`DUPLICATION_DEFINITIONS` in `src/shared/duplication/contract.js`, carried in
every DTO. No schema change: the queries read the schema-41 tables.

## Groups (`quality:duplication`, `getDuplication`)

- Only an analysis recorded by the current `DUPLICATION_VERSION` with status
  `complete` or `incomplete` is shown. Legacy rows, another version or status
  `unavailable` give `available: false`, `reason: 'reanalysis_required'`, no
  groups and `total: 0`. Group rows with an older version beside a current
  analysis are ignored.
- The envelope reports `algorithmVersion`, `status`, `incomplete`, `reason`,
  the `candidates`/`verified`/`skipped` counters, `total`/`returned`/`capped`,
  the applied `limit` (default 500) and `maxLimit` (5,000).
- A group's `verifiedMatchKind` is its weakest stored member evidence
  (exact < structural < changed_literal). `kind` equals it only when every
  instance's stored source is present. Otherwise `kind` is `unavailable` and
  `evidenceStatus` is `unavailable`, with `missingSourceCount`. A group with
  all sources missing is never exact. The Dice token-overlap score
  (`tokenSimilarity`) and `codeTokens` were removed; no similarity is reported.
- Ranking: `duplicatedTokens = sharedTokens × (instances − 1)` descending, then
  shared tokens, instance count and `cluster_id`. `rank` is the 1-based
  position.
- Instances carry `role` (anchor/member), `evidenceId`, `matchKind`, `blobSha`,
  token, offset and line spans and `source`.

## Coverage (`getDuplicationCoverage`, the stat strip)

- Denominator: physical lines of eligible files (supported language, parsed,
  not generated or vendored, not excluded; tests included). The worker's
  `metric_duplication_analysis.eligible_lines` uses the same policy and value.
- Numerator: lines from the first to the last matched token of each instance
  of a current group, unioned once per path. A blob shared by two paths counts
  per path on both sides. Instances outside the eligible set, without a
  verified token span, or ending past their file's last line are not counted.
  They are reported as `outOfScopeInstances`. Nothing is clamped.
- An empty denominator gives `share: 0`.

## Pair evidence (`quality:duplication-evidence`, `getDuplicationEvidence`)

`{ clusterId, evidenceId?, maxTokens?, maxChars? }`. The default is the
group's first pair. Tokens and listed changes default to 500 (cap 5,000). Text
per side defaults to 20,000 characters (cap 200,000). Each side's text comes
from `raw_blob_content` by the stored blob SHA, so working-tree edits cannot
change it. Tokens come from `raw_duplication_token`. Nothing is re-verified
when the view opens. Missing content gives a side `source: 'unavailable'` and
`kind: 'unavailable'`. Missing tokens give `tokens.status: 'unavailable'`.

## Caches

Results and blob sources are cached per connection. Each call compares
`PRAGMA data_version` (commits by the worker's connection, i.e. a reanalysis)
and `total_changes()`. Any change drops the caches. Main also calls
`invalidateDuplicationCaches()` when a run completes. Source is bounded to 16M
characters (LRU) and results to 64 entries.

## Not changed here

The report quality sub-score (`src/worker/report/providers.js`) still sums
`line_count × (instance_count − 1)`. The Code Quality view (`qualityModel.js`)
still maps any non-exact kind to "Near". Both belong to the comparison and
consumer tickets.
