# CXPERF-003: screen read-query timing sweep

Ticket CXPERF-003, epic 54 (`docs/Epics/epic_54_COMPLEXITY_LOAD_PERFORMANCE.md`,
§4 "Sweep of the other screen queries", §13 item 3). Investigation only: no
file under `src/` changed, `Schema.ddl` is untouched and nothing was added to
the test suite. These are the ticket notes, kept here so they can be read from
the worktree. The same text is in the CXPERF-003 ticket notes.

Measured 2026-12-03 at commit `dcbeea47` (after CXPERF-001's single-pass
`getComplexity`).

## Result

**No screen read query is over 500 ms**, so no follow-up ticket was needed
and none was written. The slowest are `getDuplication` (cold cache, 442 ms on
`65620e`) and `symbolQueries.getInventorySymbols` (276 ms on `dcaeaf`).
Before CXPERF-001, `getComplexity` was the only query over 500 ms (213,517 ms
on `dcaeaf` in this ticket's first sweep, 134,815 ms in epic 54 §1). It now
takes 92 ms there, and that ticket fixed it.

## Method

- Node **v24.22.3**, better-sqlite3 from this worktree. Each `insight.db` was
  opened `{ readonly: true, fileMustExist: true }` with the app's pragmas
  (`journal_mode = WAL`, `foreign_keys = ON`).
- Each query was called through its exported function in
  `src/main/queries/*.js`, with the arguments the screen passes on first load
  (traced from `src/renderer/data/insightData.js`, the views and the IPC
  handlers in `src/main/main.js`). A separate "(Help)" row covers each call
  where the Help screen context (`src/main/help/screenContext.js`) passes
  different arguments. The commit is the repo's last completed run.
- Each figure is the **best of three** consecutive runs in one process.
  `getDuplication` and `getDuplicationEvidence` keep a per-connection cache,
  so `invalidateDuplicationCaches()` ran before every run (cold).
- Settings: thresholds warn 10 / critical 20, `showAuditFindings` false, an
  empty egress allowlist, the downloaded embedding model id for
  `getRunOrigin`, and the machine's timezone offset (-660) for commit stats.
- "selection" rows are queries that run when the user picks something (a
  file, module, commit, package, finding, destination or duplicate cluster),
  or on Hotspots and History, where a file is auto-selected. Samples: the
  repo's #1 report hotspot file, its largest module, its newest commit, its
  first dependency row, its first security finding, its first egress
  destination and its first duplicate cluster.
- The scratch scripts (`sweep.mjs`, `extra.mjs`, `args.json`, `merge.mjs`,
  `repos.mjs`) and the raw JSON stayed in `%TEMP%\cxperf-003\`, outside the
  repo.

## Repos

- **`dcaeaf`** is the target: the largest local repo, with 22,985 functions
  and 4,860 files at commit `00034968`. Its `insight.db` is at **schema
  version 30**, but the code expects 52 and in-place migration starts at 38.
  Every query that reads a table or column added after v30 fails on it. Those
  rows are marked n/t (not timed), with the missing table or column as the
  reason. The app itself could not open this file as it is: a read-only open
  fails `checkVersion`, and a writable open discards and rebuilds it.
  Re-analysing it would rewrite the user's data, so that was not done. It has
  **no previous snapshot**, so its trend queries return `hasTrend: false`.
- **`3b0024`** has 14,196 functions and 2,287 files at commit `f122addb`, at
  schema v51. It is the largest repo with a current-enough schema and the
  **only local repo with a previous snapshot** (`6e9be791`), so
  **`getComplexityDeltas` is timed here: 97 ms** (`risingOnly: false`, default
  limit 1000). Every query that is n/t on `dcaeaf` is timed here, except
  `getDependencySummary`, which needs `metric_dependency_skipped_lockfile`
  (v52).
- **`65620e`** is the only repo at schema v52: 745 files at commit `edb3663d`.
  It covers `getDependencySummary` (3.6 ms).

## Timings

Best of 3, in ms. **Bold** would mean over 500 ms; nothing is. n/t means not
timed, with the reason.

| Query | Arguments (screen default) | dcaeaf ms | 3b0024 ms | 65620e ms |
|---|---|---|---|---|
| repoQueries.getRepoInfo | `headSha` | 0.3 | 0.3 | 0.1 |
| repoQueries.getRunStatus | `null, {commitSha: headSha}` | 0.1 | 0.1 | 0.1 |
| repoQueries.getRunStatus (Help) | `no sha` | 0.1 | 0.1 | 0.1 |
| originQueries.getRunOrigin | `headSha, {modelId: jina-embeddings-v2-base-code-q8_0}` | 0.1 | 0.1 | 2.1 |
| railsQueries.getRailsApps | `headSha` | n/t: no table `metric_rails_app` | 0.1 | 0.0 |
| parseQueries.getParseSummary | `headSha` | 1.7 | 0.9 | 0.4 |
| parseQueries.getPartialParseCount (Help) | `headSha` | 1.6 | 0.7 | 0.4 |
| reportQueries.getHealthScore | `headSha` | 0.1 | 0.0 | 0.1 |
| reportQueries.getHealthScore (Welcome) | `null (latest)` | 0.1 | 0.1 | 0.1 |
| authorIdentityQueries.getAuthorIdentities | `(none)` | 0.0 | 0.1 | 0.7 |
| reportQueries.getReportOverview | `{ownershipRisksSetting:'auto'}` | n/t: no table `metric_author` | 11 | 17 |
| reportQueries.getReportRisks | `{}` | 0.1 | 0.1 | 0.1 |
| reportQueries.getTopHotspots | `{"limit":6,"treemapLimit":200}` | n/t: no table `metric_author` | 2.3 | 1.6 |
| reportQueries.getReportRisks (Help) | `{limit:10}` | 0.0 | 0.0 | 0.1 |
| reportQueries.getTopHotspots (Help) | `{limit:6, treemapLimit:1}` | n/t: no table `metric_author` | 0.3 | 0.2 |
| inventoryQueries.getInventory | `{"largestLimit":6}` | 29 | 14 | 5.9 |
| inventoryQueries.getInventory (Help) | `{largestLimit:10, folderLimit:10}` | 31 | 15 | 6.0 |
| symbolQueries.getInventorySymbols | `{"largestLimit":6}` | 276 | 120 | 40 |
| fileQueries.getFileTree | `headSha` | 8.7 | 3.7 | 1.8 |
| fileQueries.getFileContent | `selection` | 0.4 | 0.2 | 0.1 |
| fileQueries.searchFilePaths | `'src', {limit:5} (palette)` | 7.2 | 2.2 | 1.0 |
| complexityQueries.getFileMetrics | `selection` | 0.3 | 0.6 | 0.2 |
| complexityQueries.getFileMetrics (Help) | `selection, {warn:10, critical:20}` | 0.3 | 0.5 | 0.1 |
| historyQueries.getFileHistory | `selection` | n/t: no table `metric_author` | 9.7 | 30 |
| ownershipQueries.getBlameStrip | `selection` | n/t: no table `metric_author` | 0.3 | 0.6 |
| moduleQueries.getFileDependencies | `selection` | 0.3 | 0.2 | 0.1 |
| secretQueries.getFileSecretLines | `selection` | 0.0 | 0.0 | 0.0 |
| securityQueries.getFileSecurityLines | `selection` | n/t: no table `metric_security_finding` | 0.0 | 0.0 |
| flowQueries.getFlowReach | `selection` | 44 | 3.8 | 0.2 |
| complexityQueries.getComplexity | `{"warn":10,"critical":20,"limit":100}` | 92 | 40 | 8.9 |
| complexityQueries.getComplexity (Help) | `{warn:10, critical:20, limit:50, moduleLimit:10}` | 67 | 35 | 7.7 |
| historyQueries.getHotspots | `{"metric":"churn_x_complexity","includeTests":false}` | n/t: no table `metric_author` | 34 | 46 |
| historyQueries.getHotspots (Help) | `{metric:'churn_x_complexity', includeTests:false}` | n/t: no table `metric_author` | 39 | 46 |
| historyQueries.getFileTimeline | `selection` | n/t: no table `metric_author` | 12 | 32 |
| ownershipQueries.getFileOwnership | `selection, {limit:5}` | n/t: no table `metric_author` | 0.4 | 0.8 |
| moduleQueries.getCochangePartners | `selection, {limit:5}` | 2.8 | 0.2 | 0.2 |
| historyQueries.getHistoryStatus | `headSha` | 0.2 | 0.1 | 0.1 |
| commitHistoryQueries.getCommitStats | `{tzOffsetMinutes:-660}` | n/t: no table `metric_author` | 4.1 | 7.8 |
| commitHistoryQueries.getCommitHeatmap | `{tzOffsetMinutes:-660}` | n/t: no table `metric_author` | 2.0 | 7.6 |
| commitHistoryQueries.getCommitInsights | `headSha` | n/t: no table `metric_author` | 2.3 | 9.3 |
| commitHistoryQueries.getCommitList | `{"offset":0,"limit":100,"firstParent":false}` | n/t: no table `metric_author` | 3.0 | 8.0 |
| commitHistoryQueries.getCommitList (Help) | `{limit:15, firstParent:false}` | n/t: no table `metric_author` | 2.5 | 7.1 |
| commitHistoryQueries.getCommitDetail | `selection` | n/t: no table `metric_author` | 6.6 | 8.8 |
| moduleQueries.getModuleGraph | `{includeTestOnly:false}` | n/t: no column `test_only` | 0.2 | 0.1 |
| moduleQueries.getModuleGraph (Help) | `{includeTestOnly:true}` | n/t: no column `test_only` | 0.2 | 0.1 |
| moduleQueries.getModuleDetail | `selection` | n/t: no column `e.test_only` | 15 | 0.1 |
| qualityQueries.getQualityStats | `headSha` | n/t: no table `metric_duplication_analysis` | 1.9 | 1.3 |
| qualityQueries.getDuplication (cold cache) | `{"minSimilarity":90}` | n/t: no table `metric_duplication_analysis` | 135 | 442 |
| qualityQueries.getDuplication (Help, cold) | `{limit:20}` | n/t: no table `metric_duplication_analysis` | 108 | 423 |
| qualityQueries.getDeadCode | `{}` | 2.9 | 0.5 | 0.4 |
| qualityQueries.getSmells | `{}` | 2.8 | 0.2 | 0.4 |
| qualityQueries.getDocsTodos | `{}` | 10.0 | 2.5 | 2.0 |
| qualityQueries.getUntestedFiles | `{}` | n/t: no column `inline_test_start_line` | 1.5 | 1.3 |
| qualityQueries.getDeadCode/Smells/DocsTodos/Untested (Help) | `{limit:20} each` | n/t: no column `inline_test_start_line` | 3.9 | 4.2 |
| antipatternQueries.getAntipatternStats | `{includeAudit:false}` | n/t: no table `metric_antipattern_finding` | 1.9 | 1.0 |
| antipatternQueries.getAntipatternStats (Help) | `(no options)` | n/t: no table `metric_antipattern_finding` | 1.6 | 1.0 |
| antipatternQueries.getAntipatternFindings [no screen caller] | `{"includeAudit":false}` | n/t: no table `metric_antipattern_finding` | 0.1 | 0.2 |
| antipatternQueries.getAntipatternGroups | `{includeAudit:false}` | n/t: no table `metric_antipattern_finding` | 0.1 | 0.2 |
| antipatternRuleHealth.getAntipatternRuleHealth | `{includeAudit:false}` | n/t: no table `metric_antipattern_finding` | 0.2 | 0.3 |
| antipatternDismissals.listDismissedFindings | `headSha` | n/t: no table `metric_antipattern_finding` | 0.0 | 0.1 |
| dependencyQueries.getDependencySummary | `headSha` | n/t: no column `registry_status` | n/t: no table `metric_dependency_skipped_lockfile` | 3.6 |
| dependencyQueries.getDependencies | `{"filter":"all"}` | n/t: no column `registry_status` | 1.0 | 2.9 |
| dependencyQueries.getDependencies (Help) | `{limit:30}` | n/t: no column `registry_status` | 1.2 | 2.9 |
| dependencyQueries.getDependencyAdvisories | `selection` | n/t: no dependency rows | 0.1 | 0.1 |
| dependencyQueries.getDependencyUsage | `selection` | n/t: no dependency rows | 1.5 | 1.0 |
| secretQueries.getSecretFindings | `{}` | n/t: no table `user_finding_dismissal` | 0.2 | 0.0 |
| secretQueries.getSecretFindings (Help) | `{limit:20}` | n/t: no table `user_finding_dismissal` | 0.2 | 0.0 |
| securityQueries.getSecurityStats | `headSha` | n/t: no table `metric_security_finding` | 0.9 | 0.2 |
| securityQueries.getSecurityFindings | `{"suppressed":"all"}` | n/t: no table `metric_security_finding` | 0.9 | 0.1 |
| securityQueries.getSecurityFinding | `selection` | n/t: no security findings at this commit | 0.1 | 0.3 |
| flowQueries.listFlowReach | `headSha` | 4.1 | 1.9 | 0.5 |
| flowQueries.getEntryPoints [no screen caller] | `headSha` | 30 | 8.5 | 0.8 |
| egressQueries.getEgressStats | `allowlist [], {lastAudit: egressAuditSummary}` | n/t: no table `metric_egress_site` | 3.3 | 8.6 |
| egressQueries.getEgressDestinations | `allowlist [], filters {}` | n/t: no table `metric_egress_site` | 0.2 | 0.1 |
| egressQueries.getEgressDestination | `selection` | n/t: no egress destinations at this commit | 6.7 | 1.8 |
| egressQueries.getEgressPackages | `headSha` | n/t: no table `metric_egress_site` | 1.9 | 5.3 |
| egressQueries.getEgressDeclared | `headSha` | n/t: no table `metric_egress_declared` | 0.1 | 0.0 |
| trendQueries.getHealthTrend | `headSha` | 0.1 | 0.3 | 0.1 |
| trendQueries.getRiskChanges | `headSha` | 0.1 | 0.3 | 0.1 |
| trendQueries.getComplexityDeltas | `{risingOnly:false} (default limit 1000)` | 0.1 | 97 | 0.1 |
| trendQueries.getChangeSummary | `headSha` | 0.2 | 0.8 | 0.2 |
| trendQueries.getChangeSummary (Welcome) | `null (latest)` | 0.2 | 0.6 | 0.2 |
| repoQueries.findCompletedRun (repo open) | `headSha` | 0.0 | 0.0 | 0.1 |
| repoQueries.findLastCompletedRun (repo open) | `(none)` | 0.0 | 0.0 | 0.1 |
| duplicationQueries.getDuplicationEvidence (cold) | `{clusterId: first cluster}` | n/t: no table `metric_duplication_analysis` | 0.7 | 0.7 |

The 0.1 ms figures for the trend queries on `dcaeaf` and `65620e` are the
`hasTrend: false` early exit (no previous snapshot). The real
`getComplexityDeltas` time is the `3b0024` column.

## Not timed, and why

- **On `dcaeaf` (schema v30)**: every row marked n/t in the `dcaeaf` column.
  The reason in each cell is the table or column the query needs that v30
  lacks. The four selection rows there (`getDependencyAdvisories`,
  `getDependencyUsage`, `getSecurityFinding` and `getEgressDestination`) had
  no sample to select, because the list query they hang off fails on v30. All
  of these rows were timed on `3b0024` and `65620e`.
- **`getDependencySummary` on `3b0024`**: needs
  `metric_dependency_skipped_lockfile` (v52). Timed on `65620e`.
- **Outside the sweep** (exported from `src/main/queries/` but not a read that
  a screen or the Help context calls):
  - Writes: `dismissFinding`, `saveDismissal`, `restoreFinding`,
    `dismissSecretFinding`, `restoreSecretFinding`.
  - AI, code-map and report-worker callers only: `getDuplicationCoverage`,
    `getInventoryTotals`, `getDeadCodeCounts`.
  - Internal helpers, constants and SQL fragments composed into the queries
    above: for example `identityQueries.*`, `todoAge.*`, `findPreviousSnapshot`,
    `getLinesByLanguage`, `getReportHotspotRanks`, `getInlineTestedFiles`,
    `getEmbedCoverage` and `traceFileCommits`.
  - `getAntipatternFindings` and `getEntryPoints` have IPC handlers, but no
    screen or Help context calls them. They are in the table anyway, marked
    `[no screen caller]`.

## Over 500 ms, and follow-up tickets

None. No follow-up ticket was written with `ticket-write.cjs`, because no
query qualifies.

## Close to the threshold

- **`qualityQueries.getDuplication`**, cold cache: 442 ms on `65620e`
  (500 clusters) and 135 ms on `3b0024`. It scales with duplicate clusters,
  not files. It could not be timed on `dcaeaf`, which lacks
  `metric_duplication_analysis`. Re-time it once that repo is re-analysed on
  the current schema; it may pass 500 ms there. Warm-cache calls are near
  zero.
- **`symbolQueries.getInventorySymbols`**: 276 ms on `dcaeaf`, 120 ms on
  `3b0024`, 40 ms on `65620e`. It grows with repo size.
