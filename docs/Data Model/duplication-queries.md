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
  (`tokenSimilarity`) and `codeTokens` were removed. The only similarity is
  the reference similarity below (AD_HOC-001), never a bag-of-tokens score.
- Ranking: `duplicatedTokens = sharedTokens × (instances − 1)` descending, then
  shared tokens, instance count and `cluster_id`. `rank` is the 1-based
  position.
- Instances carry `role` (anchor/member), `evidenceId`, `matchKind`, `blobSha`,
  token, offset and line spans, `source` and `referenceSimilarity`.

## Reference similarity and the minimum-similarity filter (AD_HOC-001)

- **Reference.** A group's displayed `reference` is the anchor of its first
  evidence row (the grouping's anchor), else its first instance in path/token
  order. The reference's `referenceSimilarity` is
  `{ status: 'reference', percent: 100 }`, or `unavailable` (`missing_source`)
  when its stored source is missing.
- **Measure.** Each other instance is compared with the reference using only
  its own `metric_duplication_evidence` row against that reference. The
  stored `raw_duplication_token` rows of both sides over the common region
  (`shared_tokens` from `anchor_start` / `member_start`) are compared position
  by position: `identical` = positions with the same kind and the same text,
  `compared` = `shared_tokens`, `percent = identical × 100 ÷ compared`
  (unrounded), and `changed` counts differing identifiers and literals. Tokens
  are stored after grammar-aware removal of comments and insignificant
  whitespace, so those never count. Identifiers, operators, keywords and
  literal spelling all count, so only identical regions reach 100%.
- **Unavailable, never 100%.** `status: 'unavailable'` with a `reason`:
  `no_reference_evidence` (no evidence row against the reference, such as an
  A-B / B-C overlap chain), `missing_source` (either blob's content is not
  stored), `missing_tokens` (the stored tokens do not cover the region) or
  `incompatible_evidence` (the stored tokens do not give the stored match
  kind under `classifyTokens`, such as a claimed Exact with a changed literal
  or reordered or misaligned tokens). Incompatible evidence also makes the
  group's `kind` `unavailable`. A missing-token similarity leaves the stored
  kind alone.
- `minReferenceSimilarity` is the lowest copy similarity, or null when the
  reference or any copy is unavailable.
- **Filter.** `getDuplication(db, sha, { minSimilarity })` takes a percentage
  rounded to tenths (`normalizeMinSimilarity`). Absent, 0 or invalid means no
  filter, and values are capped at 100. The filter runs over the full scored
  set of the commit before `limit`:
  - groups under `MIN_MATCHED_TOKENS` (50) shared tokens are omitted
    (`excluded.belowMinTokens`);
  - a copy qualifies when its similarity is available and
    `identical × 1000 ≥ tenths(minSimilarity) × compared` (unrounded,
    inclusive);
  - a group needs an available reference and at least one qualifying copy.
    Otherwise it counts as `excluded.belowThreshold` (some copy had a score)
    or `excluded.unavailable`;
  - kept groups list only the reference and the qualifying copies
    (`excludedInstanceCount` counts the rest). `kind` is the weakest stored
    kind of the shown copies. `duplicatedTokens` and `instanceCount` are
    recomputed, and the groups are ranked again with the same keys;
  - `total`, `returned` and `capped` describe the filtered list.
- `filter` is in every groups DTO:
  `{ minSimilarity, active, minMatchedTokens, matchingGroups, totalGroups, excluded }`.
  `totalGroups` is every stored group of the analysis. Coverage, the stat
  strip, reports and history stay unfiltered.
- **Calibration.** `tests/unit/main/queries/duplicationSimilarity.pipeline.test.js`
  runs the production parser and Transform stage on representative fixtures.
  Tiny repeated boilerplate (imports, one-line getters, flags) repeated over
  five files never forms a group. A copied function with two changed literals
  qualifies at 90% as Changed literals, below 100%.
- Pair evidence (`getDuplicationEvidence`) carries the same
  `referenceSimilarity` for its pair over the whole region (not the capped
  token list).
- Cost: the scored set is computed once per commit and connection (cached
  as below). It costs two indexed range reads of `raw_duplication_token` per
  copy, and every threshold and limit is served from it.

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

## Report, score and history consumers (DUPACC-006)

Coverage is computed once, by `computeDuplicationCoverage` in
`src/shared/duplication/coverage.js`. `getDuplicationCoverage` caches it in
main, and the worker's report providers call it directly. A group's match
kind comes from `groupMatchKind` in `contract.js`, which `getDuplication`
and the duplication risks share.

Affected-consumer inventory (traced from direct source reads; no code map was
available):

| Consumer | Before | Now |
|---|---|---|
| Quality sub-score (`providers.js` `qualityInputs`, `healthScore.js` `qualityScore`) | `SUM(line_count × (instance_count − 1))` over every stored cluster, legacy included, per source line | The Code Quality share: same numerator, denominator and test scope. The part reaches 0 at 40%. Without a current analysis the part is `null`, and the other parts are renormalised. `detail.duplication` records `status`, `algorithm_version`, `reason`, lines, `share` and `includes_tests`. `WEIGHTS_VERSION` is `provisional-6`. |
| Duplication risks (`providers.js` `duplicationRisks`) | Every cluster with ≥ 25 lines, "The same N lines of code…" | Current-version groups only, ≥ 200 shared tokens, ranked like `getDuplication`. Titled "N duplicated tokens in …". The detail names the stored match kind (exact / structural / changed literal / unavailable) and says when discovery was incomplete. Legacy rows give no risk. |
| Share Report model (`reportModel.js` quality and trend) | Coverage numbers only | Adds `available`, `incomplete`, `reason`, `algorithmVersion` and `includesTests`. The trend carries `comparability` and `excludedRisks`. |
| HTML / Markdown exports (`reportHtml.js`, `reportMarkdown.js`, wording in `duplicationText.js`) | "0% of lines" even without an analysis | "Not available: … re-analyse". Incomplete analyses and the test scope are labelled. Trend scores across a boundary read "Not comparable", with the boundary reason and the number of duplication risks left out. |
| Trend queries (`trendQueries.js`: health, risks, change summary) | Raw deltas across any change | Each snapshot's methodology is its `weights_version` plus the quality detail's `duplication.algorithm_version`. A missing value means `legacy`; a null one means `unavailable`. Across a boundary the affected deltas are `null` with `comparable: false`: a formula change affects every score, a duplication change affects health and quality. Duplication risks are left out of new/resolved. |
| Overview trend badges (`trendModel.js`, `OverviewView.vue`) | ▲/▼ coloured as better/worse | A neutral "Not comparable since <date>" badge with the reason as its tip. A boundary icon appears, and the risk summary says "duplication risks not compared". |
| AI tool `list_quality_findings` (`metricsTools.js`) | Groups only; a legacy analysis looked like zero groups | Adds `duplication: { available, algorithmVersion, status, incomplete, reason, capped, definitions }`. |
| Help glossary (`metrics.json`: `health_score`, `subscore_quality`, `trend_delta`) | provisional-5, "redundant lines per source line" | provisional-6, the verified share, the "Not comparable" rule. |

Not changed here: the Code Quality view, `quality.md` and help-screen context
(DUPACC-007). No schema change. Methodology is read from the existing
`report_snapshot.weights_version` and `report_subscore.detail` JSON.

Reanalysis: Transform rewrites the commit's duplication rows and Load
reporting rewrites every `report_*` row after it. Main's duplication caches
drop on `data_version` / `total_changes()` changes and on run completion. The
report model and trend queries are computed when requested. A snapshot
reported before this change keeps its stored legacy score. It is never
re-labelled, and trends against it show the boundary.

Verification (2026-11-26):
`npx vitest run tests/unit/worker/loadReportingDuplication.test.js
tests/unit/main/queries/trendQueries.duplication.test.js
tests/unit/shared/report/reportDuplication.test.js
tests/unit/renderer/trendModel.duplication.test.js
tests/unit/main/report/reportModel.duplication.test.js
tests/unit/main/ai/tools/metricsTools.test.js` passes. The existing suites for
the touched modules (load reporting, shared/report including the golden HTML,
trend, duplication and quality queries, report model/IPC, the trend model,
Overview, glossary) were run as well: 570 of 571 tests pass. The one failure,
`reportModel.test.js` "has counts for … dead code" (4 vs 3), fails identically
at HEAD and is outside this ticket.

## Code Quality review (DUPACC-007)

`src/renderer/lib/duplicationReview.js` and
`src/renderer/components/quality/DuplicationCompare.vue`. The list shows the
query's `kind` as Exact, Structural, Changed literals or Evidence unavailable.
There is no "Near" label and no percentage. It shows `sharedTokens` apart from
each instance's line span, `returned` of `total` with the cap, and the
analysis status, counters and reason. **Compare** fetches one pair at a time
by `evidenceId` (the group's member instances) and keeps up to 32 answers per
revision key. Marks come from `tokens.pairs` (identifier / literal changes)
and `matchStart`/`matchEnd`. Each side draws at most 300 lines.
