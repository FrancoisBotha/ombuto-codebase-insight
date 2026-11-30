// IPC channel names shared by main, preload and renderer.
// Renderer → main queries are read-only (see docs/Architecture/Architecture.md §3).
// WINDOW_* channels drive the frameless window's custom title bar buttons.
//
// Epic 1 channels (all `ipcMain.handle` / `ipcRenderer.invoke` unless noted):
//   GIT_CHECK         → { available, version, message }                  (FR-002)
//   REPO_OPEN_DIALOG  → native folder dialog, then opens the pick        (FR-001)
//   REPO_OPEN_PATH    (path) → opens a dropped or recent folder          (FR-001, FR-003)
//   RECENTS_LIST      → recent repositories                               (FR-003)
//   RECENTS_REMOVE    (repoId) → Forget repository (epic 37, src/main/repo/repoForget.js): the
//                     entry, its data folder and every per-repo setting → { ok, message?, recents }
//   DATABASES_DELETE_DATA (repoId) → deletes <userData>/repos/<repoId> only; recents and settings
//                     stay (epic 37 FR-205, DBTAB-002) → { ok, reason?, message? }
//   DATABASES_FORGET  (repoId) → Forget repository: the data folder, the recents entry and every
//                     per-repo setting, also for an orphan id (epic 37 FR-205) → { ok, reason?, message? }
//   RUN_STATUS        → the current repo's latest pipeline run with stages (FR-006)
//   RUN_ORIGIN        → the open commit's run stage_switches, origin commit dates and, while Embed
//                       code was off, the index coverage, for the screens' origin notes (epic 32,
//                       PIPE-006; src/main/queries/originQueries.js): { runId, commitSha,
//                       stageSwitches, commits: { [sha]: committedAt }, embedCoverage } | null
//   RUN_RAILS_APPS    → the open commit's Rails detection record (metric_rails_app) for the Indexing
//                       note (epic 31 §6, RAILS-009; src/main/queries/railsQueries.js): [{ root,
//                       detectedVia, routeCount, skippedRouteCount, resolvedConstantCount,
//                       unresolvedConstantCount }], [] for a non-Rails repo
//   RUN_PARSE_SUMMARY → the open commit's parse summary for the Pipeline partial-parse note
//                       (epic 53 D2, CCPP-002; src/main/queries/parseQueries.js):
//                       { partialCFamilyFiles }
//   RUN_EVENT         main → renderer push (webContents.send) of worker events
//   REPO_REFRESH      → full re-run of the current repo
//   REPO_INFO         → name, path, branch, HEAD sha, analysed time, file count
//   INVENTORY         → Size & Inventory aggregates                       (FR-007)
//   FILE_TREE         → explorer tree                                     (FR-008)
//   FILE_CONTENT      (path) → one file's content and metadata           (FR-008)
//   FILE_SEARCH       (query, limit) → path search for the palette       (FR-008)
//
// Epic 2 channels (read-only, over metric_* joined back to raw_*; see
// src/main/queries/complexityQueries.js and symbolQueries.js):
//   COMPLEXITY        ({ warn, critical, limit }) → Complexity screen data  (FR-013, FR-014)
//   FILE_METRICS      (path) → one file's tiles and per-function rows      (FR-016)
//   INVENTORY_SYMBOLS ({ largestLimit }) → comment/blank lines, symbol counts,
//                     largest functions, per-language units               (FR-015)
//   SETTINGS_THRESHOLDS_GET → the Complexity thresholds preset, '10/20' | '15/30' (FR-014)
//   SETTINGS_THRESHOLDS_SET (preset) → stores it in main's electron-store settings
//
// Epic 3 channels (read-only, over metric_file and raw_commit / raw_commit_file;
// see src/main/queries/historyQueries.js). All scoped to the analysed commit;
// without history they return nulls / empty lists, never an error:
//   HOTSPOTS          ({ metric, limit }) → ranked files with every metric value (FR-020)
//   FILE_TIMELINE     (path) → inspector cells and the 26-week change timeline   (FR-021)
//   FILE_HISTORY      (path) → monthly change counts and the commit list          (FR-022)
//   HISTORY_STATUS    → whether history is available and, if not, why            (FR-023)
//
// Epic 4 Commit History channels (read-only, over raw_commit / raw_commit_file /
// raw_author and metric_file; see src/main/queries/commitHistoryQueries.js).
// Reachable commits only; windows end at HEAD's commit time; without history
// they return nulls / empty lists, never an error (FR-027):
//   HISTORY_STATS     ({ tzOffsetMinutes }) → stat strip: commits 90d, active authors,
//                     merged PRs (estimate), reverts, avg size, off-hours
//   HISTORY_HEATMAP   ({ tzOffsetMinutes }) → 26 weeks × 7 days of commit counts
//   HISTORY_INSIGHTS  → reverts card and review-concentration card
//   COMMIT_LIST       ({ offset, limit, firstParent }) → one page of commits for the git graph
//   COMMIT_DETAIL     (sha) → inspector: message, author, +/-, auto-notes, files changed
//
// Epic 4 ownership channels (read-only, over metric_file / metric_ownership and
// raw_blame_range; see src/main/queries/ownershipQueries.js). Without history
// or blame they return nulls / empty lists, never an error. The Hotspots
// Ownership metric is HOTSPOTS with { metric: 'ownership' }:
//   FILE_OWNERSHIP    (path, { limit }) → author count, bus factor, top owner, top authors (FR-026)
//   BLAME_STRIP       (path) → blamed line ranges with commit sha, authored_at, author (FR-028)
//
// Epic 5 report channels (read-only, over report_snapshot / report_subscore /
// report_hotspot / report_risk; see src/main/queries/reportQueries.js). Until
// the Load reporting stage has run they return nulls / empty lists, never an
// error. HOTSPOTS ranks churn × complexity from report_hotspot:
//   OVERVIEW          → summary strip, health score + tone, weights_version, provisional
//                     flag, sub-scores ('not_analysed' for known keys without a row) (FR-030, FR-031)
//   RISKS             ({ limit }) → ranked key risks with target_kind / target_ref   (FR-031)
//   TOP_HOTSPOTS      ({ limit, treemapLimit }) → first N report_hotspot rows with reason and
//                     top owner, plus the mini treemap rows                          (FR-031)
//   HEALTH_SCORE      (repoId?) → { score, tone, label } for the sidebar pill (open repo) or a
//                     Welcome recent row (any recent repoId)                         (FR-032)
//
// Epic 6 module structure channels (read-only, over metric_module /
// metric_module_edge / metric_cycle / metric_import_edge / metric_cochange; see
// src/main/queries/moduleQueries.js). Without structure metrics (or without an
// insight.db) they return empty lists / nulls, never an error:
//   MODULE_GRAPH      → modules, module edges with in_cycle, cycles, unresolved-import share (FR-037)
//   MODULE_DETAIL     (modulePath) → module stats, Imports / Imported By                     (FR-037)
//   FILE_DEPENDENCIES (path) → imports and importers with cycle flags, own module's cycle   (FR-038)
//   COCHANGE          (path, { limit }) → top co-change partners with confidence and
//                     has_import_edge (Hotspots "Changes Together With")                    (FR-040)
//
// Epic 15 analysis exclusions channels (per repo, stored in main's electron-store;
// see src/main/settings/exclusionsIpc.js). Saving never starts a run: re-analysis
// is REPO_REFRESH, which rebuilds when the lists differ (FR-095):
//   SETTINGS_EXCLUSIONS_GET → the open repo's { patterns (saved), applied (last completed
//                     run's list, or null), excludedFiles (that run's count, or null),
//                     pending (saved ≠ applied) }, or null when no repo is open (FR-093, FR-094)
//   SETTINGS_EXCLUSIONS_SET (patterns) → validates and saves the list:
//                     { ok: true, patterns, pending } | { ok: false, message }           (FR-093)
//
// Epic 5 single-owner risks setting (per repo, stored in main's electron-store
// keyed by repoId; see src/main/settings/ownershipRisksIpc.js). 'auto' (the
// default, nothing stored) counts bus-factor-1 files as risks only when the
// analysed history has more than one author. Main reads it at each run start
// and passes it to the worker as START_RUN.ownershipRisks; OVERVIEW reports the
// resolved value as ownershipRisks { counted, setting, fromAuto, pending, reason } (FR-150):
//   SETTINGS_OWNERSHIP_RISKS_GET → the open repo's 'auto' | true | false, or null when no repo is open
//   SETTINGS_OWNERSHIP_RISKS_SET (value: 'auto' | true | false) → saves it (applies from the next run):
//                     { ok: true, setting } | { ok: false, message }
//
// Epic 36 AI tool access scopes (TOOLS-002, FR-199; app-wide, stored in main's
// electron-store under toolAccess.scopes, never in insight.db; see
// src/main/settings/toolAccessIpc.js). metrics is always on; raw, source and
// ai are on unless turned off. Main passes the enabled scopes into every tool
// call (src/main/ai/tools/scopedTools.js); the Settings panel is TOOLS-005:
//   SETTINGS_TOOL_SCOPES_GET → { metrics: true, raw, source, ai } (booleans)
//   SETTINGS_TOOL_SCOPES_SET (patch: { raw?, source?, ai?: boolean }) → saves it (applies to the next call):
//                     { ok: true, scopes } | { ok: false, message }
//
// Epic 36 Settings > AI tool access panel (TOOLS-005, FR-201, NFR-070; app-wide,
// in the same electron-store file the insight-mcp server reads; see
// src/main/settings/toolAccessIpc.js). The switch is off by default:
//   TOOL_ACCESS_GET → { enabled: boolean, scopes: { metrics: true, raw, source, ai } }
//   TOOL_ACCESS_SET ({ enabled?: boolean, scopes?: { raw?, source?, ai?: boolean } }) → saves it:
//                     { ok: true, enabled, scopes } | { ok: false, message } (nothing saved)
//   TOOL_ACCESS_SNIPPETS → the open repo's external agent setup, or null when no repo is open:
//                     { repoPath, repoName, serverName, agents: [{ id ('claude-code'|'codex'|'cursor'),
//                       label, command, commandLabel, config, configFile, configLabel }] }
//                     (paths resolved by main; src/main/settings/toolAccessSnippets.js)
//   TOOL_ACCESS_RECENT_CALLS → { entries: [{ time, caller, tool, rows, truncated, status,
//                       durationMs }] (the last 50 of userData/tool-calls.jsonl, newest first), limit: 50 }
//   TOOL_ACCESS_TOOLS → { tools: [{ name, description, scope, rowCap, inputSchema }] }: every tool
//                       in the registry, whatever the scopes (Settings > MCP lists them, TOOLS-009)
//
// Epic 32 pipeline stage switches (PIPE-003, FR-189; per repo, stored in main's
// electron-store keyed by repoId, never in insight.db; see
// src/main/settings/analysisStagesIpc.js). The switch ids and the "needs"
// relation come from src/shared/pipeline/stageSwitches.js; nothing stored
// means every switch on. Main reads them at each run start and passes them to
// the worker as START_RUN.stages:
//   SETTINGS_ANALYSIS_STAGES_GET → the open repo's { [switchId]: boolean }, or null when no repo is open
//   SETTINGS_ANALYSIS_STAGES_SET (patch: { [switchId]: boolean }) → saves it (applies from the next
//                     run; unknown ids are rejected, Extract history off stores Extract blame off):
//                     { ok: true, switches } | { ok: false, message }
//
// Epic 33 per-repo preferences (REPSET-001; stored in main's electron-store
// keyed by repoId, never in insight.db; see src/main/settings/repoPreferencesIpc.js).
// Preferences: { titleBarColor: swatch hex | null, historyRange, onlineDependencyLookups,
// secretScan, moduleSummaries, autoReanalyseOnBranchSwitch, semanticSearch,
// defaultRetrievalMode }, validated as the Settings values are. A repo with nothing
// stored resolves to the new-repo defaults (the Settings values), which it copies
// when first opened:
//   SETTINGS_REPO_PREFERENCES_GET (repoId) → that repo's preferences, or null for a missing repoId
//   SETTINGS_REPO_PREFERENCES_SET (repoId, patch: any subset of the keys) → saves it (applies from
//                     the next run): { ok: true, preferences } | { ok: false, message }
//   SETTINGS_REPO_PREFERENCES_CURRENT → the open repo's preferences, or null when no repo is open
//
// Epic 27 user entry points (FLOW-002, FR-167; per repo, stored in main's
// electron-store keyed by repoId; see src/main/settings/entryPointsIpc.js).
// Each entry is a file path or path#symbol. Main reads the list at each run
// start and passes it to the worker as START_RUN.userEntryPoints; Transform
// applies it (no rebuild), keeping unknown paths and symbols as unresolved:
//   SETTINGS_ENTRY_POINTS_GET → the open repo's { entries: [{ spec, status, resolved }],
//                     pending (saved ≠ what the head commit applied) }, or null when no repo is
//                     open. status: resolved | unknown_path | unknown_symbol | ambiguous_symbol |
//                     excluded | pending (not applied yet; resolved null)
//   SETTINGS_ENTRY_POINTS_SET (entries: string[]) → validates and saves the list (applies from
//                     the next run): { ok: true, entries, pending } | { ok: false, message }
//
// Epic 29 security suppression rules (SECF-008, FR-177; per repo, stored in
// main's electron-store next to the repo's exclusions, keyed by repoId; see
// src/main/settings/securitySuppressionsIpc.js). A rule is { ruleId, path }:
// a security rule id and an optional path glob (null = every file; the
// exclusions glob syntax). Main reads the list at each run start and passes it
// to the worker as START_RUN.securitySuppressions; Transform marks matching
// findings suppressed = 1, suppression 'repo' (no rebuild, no blob re-matched):
//   SETTINGS_SECURITY_SUPPRESSIONS_LIST → the open repo's { rules: [{ ruleId, path }] }, or null
//                     when no repo is open
//   SETTINGS_SECURITY_SUPPRESSIONS_ADD (rule: { ruleId, path? }) → validates and adds it (applies
//                     from the next run): { ok: true, rules, pending: true } | { ok: false, message }
//   SETTINGS_SECURITY_SUPPRESSIONS_REMOVE (rule: { ruleId, path? }) → removes it (applies from the
//                     next run): { ok: true, rules, pending: true } | { ok: false, message }
//
// Epic 46 author aliases (AUTHID-009, FR-228; per repo, stored in main's
// electron-store author-aliases file keyed by repoId; see
// src/main/settings/authorAliasesIpc.js). An entry is { authors: [{ name, email }],
// kind?: 'human' | 'bot' | 'agent', standalone?: true }: records named by git's
// exact (name, email) merged into one identity, a kind override and "keep out
// of the automatic merge rules" (src/shared/history/authorAliases.js). Main
// reads the list at each run start and passes it to the worker as
// START_RUN.authorAliases; the stage runner resolves it to raw_author ids for
// Transform (no rebuild):
//   SETTINGS_AUTHOR_ALIASES_GET → the open repo's { aliases: [entry] }, or null when no repo is open
//   SETTINGS_AUTHOR_ALIASES_SET (aliases: entry[]) → validates and replaces the list (applies from the
//                     next run, a re-analysis is needed): { ok: true, aliases, pending: true } | { ok: false, message }
//   SETTINGS_AUTHOR_IDENTITIES → the Contributors section data, or null when no repo is open:
//                     { aliases: [entry], identities: [{ identityId, displayName, kind, commitCount,
//                       members: [{ authorId, name, email, mailmapName, mailmapEmail, commitCount,
//                       mergeRule }] }], suggestions: [{ name, identityIds }] } (metric_author of the
//                     last Transform; empty lists before the first analysis)
//
// Epic 8 online dependency lookups switch (app-wide, stored in main's
// electron-store settings; see src/main/settings/settingsStore.js). Main reads
// it at each run start and passes it to the worker as START_RUN.onlineLookups:
//   SETTINGS_ONLINE_LOOKUPS_GET → boolean, true by default (or when the stored value is corrupt) (FR-054)
//   SETTINGS_ONLINE_LOOKUPS_SET (enabled: boolean) → stores it and returns it; rejects non-booleans
//
// Epic 21 help panel (app-wide, stored in main's electron-store; see
// src/main/settings/helpPanelStore.js). Open state and width (280–560 px,
// default 340), restored at start-up (FR-144):
//   SETTINGS_HELP_PANEL_GET → { open: boolean, width: number }; closed at 340 px when unset or corrupt
//   SETTINGS_HELP_PANEL_SET ({ open?: boolean, width?: number }) → saves it (width clamped) and returns
//                     the stored { open, width }; rejects bad values, keeping the stored ones
//
// Epic 8 Dependencies screen channels (read-only, over metric_dependency /
// metric_dependency_advisory / raw_advisory and raw_import; see
// src/main/queries/dependencyQueries.js). One row per package version. Null
// without a repo or insight.db; zero counts / empty lists before the
// dependency transform has run, never an error (FR-053):
//   DEPENDENCY_SUMMARY    → header counts: total, direct, dev, vulnerable, major behind, outdated,
//                         licence issues, deprecated, not checked, and per max severity
//   DEPENDENCY_LIST       ({ filter, search, limit }) → table rows with latest, direct/dev, advisory
//                         count, max severity, licence and flags; filter is a screen pill
//   DEPENDENCY_ADVISORIES ({ ecosystem, package, version }) → that version's advisory details
//   DEPENDENCY_USED_IN    ({ ecosystem, package }) → files whose raw_import specifiers reference the
//                         package; importsAvailable false and no files when raw_import is empty ("-")
//
// Epic 9 secret scan switch (app-wide, same settings store). Main reads it at
// each run start and passes it to the worker as START_RUN.secretScan:
//   SETTINGS_SECRET_SCAN_GET → boolean, true by default (or when the stored value is corrupt) (FR-060)
//   SETTINGS_SECRET_SCAN_SET (enabled: boolean) → stores it and returns it; rejects non-booleans
//
// Epic 9 secret findings channels (read-only, over metric_secret_finding with
// the first-seen commit from raw_commit; see src/main/queries/secretQueries.js).
// NFR-015: payloads carry only the stored masked preview, never the secret
// value. Null without a repo or insight.db; zero counts / empty lists when the
// scan was off, found nothing or has not run, never an error:
//   SECRET_LIST       ({ limit }) → { commitSha, total, active, dismissed, counts: { critical, warning }
//                     (active only), findings: [{ id, ruleId, ruleLabel, severity ('provider'|'entropy'),
//                     tone ('critical'|'warning'), path, line, maskedPreview, entropy, firstSeen: { sha,
//                     shortSha, subject, committedAt } | null, fingerprint, dismissed (boolean), reason
//                     ('not_a_problem'|'intended'|null) }] }, active first, then critical first, then
//                     path / line (FR-058, QFP-007)
//   SECRET_FILE_LINES (path: string) → { path, lines: [{ line, ruleId, ruleLabel, severity, tone,
//                     maskedPreview }] } for the Files gutter (FR-059)
// Secret dismissals (QFP-007, epic 51 FR-255; src/main/queries/secretDismissals.js),
// by fingerprint (SHA-256 of rule id, path and masked preview). Written to the
// user_ dismissal table exactly as the anti-pattern dismissals are (never the
// analysed repository); SECRET_LIST shows it on its next read, the Secrets
// sub-score and risks on the next analysis. Null without a repo or insight.db:
//   SECRET_DISMISS    ({ fingerprint, reason: 'not_a_problem'|'intended' }) → { fingerprint, ruleId,
//                     reason, pathAtDismissal, dismissedAt, commitShaAtDismissal }, or null when no
//                     snapshot has the fingerprint
//   SECRET_RESTORE    (fingerprint: string) → { fingerprint, restored }
//
// Epic 29 security findings channels (read-only, over metric_security_finding
// with the rule text from the bundled catalogue and reach from metric_entry_point /
// metric_flow_entry_file / metric_call_edge; see src/main/queries/securityQueries.js).
// Suppressed findings are kept and counted, hidden by default. Null without a
// repo or insight.db; zero counts / empty lists before Transform has run:
//   SECURITY_STATS      → { commitSha, total, suppressed, bySeverity: { critical, high, medium, low },
//                       byConfidence: { high, medium, low }, byCwe: [{ cwe, count }],
//                       byLanguage: [{ language, count }] } (unsuppressed counts)
//   SECURITY_FINDINGS   ({ severity, confidence, cwe, language, rule (each a value or a list),
//                       suppressed (false | true | 'all'), limit }) → { commitSha, total, findings: [{ id,
//                       ruleId, title, language, path, startLine, endLine, cwe: string[], owasp, severity,
//                       confidence, evidence: string[], entryPointsReached, reach, symbolId, suppressed,
//                       suppression }] }, by confidence then severity, then path / line
//   SECURITY_FINDING    (id: number) → the finding plus { message, fix, owaspName, symbol: { id, name,
//                       qualifiedName, kind, startLine, endLine } | null, entryPoints: [{ entryId, kind,
//                       rule, label, path, line, reach ('call'|'import') }] }, or null for an unknown id
//   SECURITY_FILE_LINES (path: string) → { path, suppressed, lines: [{ id, line, startLine, endLine,
//                       ruleId, title, severity, confidence }] } for the Files gutter
//
// Epic 41 anti-pattern finding channels (read-only, over metric_antipattern_finding
// with the rule message and fix from the bundled catalogue; see
// src/main/queries/antipatternQueries.js). Shown: unsuppressed `warning` and
// `default` findings, plus `audit` ones (unverified) only with includeAudit: true
// (the developer setting); dismissed fingerprints are dropped through the shared
// helper. All three read the same findings, so their counts agree. Null without a
// repo or insight.db; zero counts / empty lists before Transform has run:
//   ANTIPATTERN_STATS    ({ includeAudit }) → { commitSha, previousCommitSha, includeAudit, total,
//                        changed, reached, dismissed, noiseBudgetRules, checked: { functions, rules },
//                        byTheme, bySeverity, byMaturity }
//   ANTIPATTERN_FINDINGS ({ includeAudit, limit }) → { commitSha, previousCommitSha, includeAudit, total,
//                        findings: [{ id, kind ('finding'|'noise_budget'), ruleId, theme, category, language,
//                        path, startLine, endLine, severity, maturity, unverified, confidence, message, fix,
//                        evidence, entryPointsReached, reach, symbolId, fingerprint, suppressed, changed,
//                        noiseBudget: { findings, budget, hidden } | null }] }, by production reach, then
//                        severity, then changed since the last snapshot
//   ANTIPATTERN_GROUPS   ({ includeAudit }) → { commitSha, previousCommitSha, includeAudit, total,
//                        themes: [{ theme, count, rules: [{ ruleId, count, severity, maturity, unverified,
//                        message, fix, noiseBudget, files: [{ path, count, findings }] }] }],
//                        noiseBudget: [{ id, ruleId, theme, path, startLine, findings, budget, hidden, label }] }
// Dismissals (XLAP-022, FR-211; src/main/queries/antipatternDismissals.js), by
// fingerprint. Dismiss and restore write only the user_ dismissal table in the
// per-repo database (never the analysed repository); every channel above hides a
// dismissal on its next read, without a re-run. Null without a repo or insight.db:
//   ANTIPATTERN_DISMISS    ({ fingerprint, reason: 'not_a_problem'|'intended' }) → { fingerprint, ruleId,
//                          reason, pathAtDismissal, dismissedAt, commitShaAtDismissal }, or null when no
//                          snapshot has the fingerprint
//   ANTIPATTERN_RESTORE    (fingerprint: string) → { fingerprint, restored }
//   ANTIPATTERN_DISMISSALS () → [{ fingerprint, ruleId, message, reason, path (last known), pathAtDismissal,
//                          dismissedAt, commitShaAtDismissal, inCommit }], newest first
// Rule health and the developer setting (XLAP-024, FR-213;
// src/main/queries/antipatternRuleHealth.js). The setting is app-wide
// (electron-store), off by default and when corrupt; while on, ANTIPATTERN_STATS /
// FINDINGS / GROUPS and RULE_HEALTH include `audit` findings, marked unverified:
//   SETTINGS_SHOW_AUDIT_FINDINGS_GET → boolean, false by default (or when the stored value is corrupt)
//   SETTINGS_SHOW_AUDIT_FINDINGS_SET (enabled: boolean) → stores it and returns it; rejects non-booleans
//   ANTIPATTERN_RULE_HEALTH () → { includeAudit, snapshots, latestCommitSha, rules: [{ ruleId, language, theme,
//                          message, maturity, shown, fixed, dismissed: { not_a_problem, intended, total },
//                          noiseBudgetTrips }] } across every analysed snapshot; null without a repo or insight.db
//
// Epic 27 flow reach channels (read-only, over metric_entry_point /
// metric_flow_entry_file / metric_flow_file / metric_entry_point_cap /
// metric_entry_point_user; see src/main/queries/flowQueries.js). Tests are
// counted apart from production entry points; weak (name-only) reach and
// import-level (approximate) reach are reported separately (NFR-055). Null
// without a repo or insight.db; zero counts / empty lists before Transform has
// run, never an error:
//   FLOW_REACH        (path: string) → { commitSha, path, reachProd, reachProdWeak, reachTest,
//                     chokepointCount, byKind, approximate, totalProd, totalTest, groups: [{ kind,
//                     entryPoints: [{ entryId, kind, rule, label, path, line, symbolId, chokepoint,
//                     level, strong, dominatedFiles }] }], tests: [same shape] } (FR-168 / FR-169)
//   FLOW_REACH_LIST   → { commitSha, totalProd, totalTest, files: [{ path, reachProd, reachProdWeak,
//                     reachTest, totalProd, chokepointCount, byKind, approximate }] } for Hotspots
//   FLOW_ENTRY_POINTS → { commitSha, counts: { total, prod, test, byKind }, entryPoints: [{ entryId,
//                     kind, rule, source, label, path, line, symbolId, reachFiles, level }],
//                     publicApiCap: { limit, candidates, kept, capped } | null,
//                     unresolvedUser: [{ spec, position, status }] } (FR-167)
//
// Epic 7 Code Quality channels (read-only, over metric_file /
// metric_duplication_* / metric_dead_code / metric_smell and raw_todo with blame;
// see src/main/queries/qualityQueries.js). Every finding has path, startLine and
// endLine for opening Files at its lines. Null without a repo or insight.db;
// empty lists and zero counts before Transform has run, never an error:
//   QUALITY_STATS       → stat strip and tab count pills: duplication, dead code, smells,
//                       doc/TODO gaps, untested files                                  (FR-047)
//   QUALITY_DUPLICATION ({ limit }) → verified groups (src/main/queries/duplicationQueries.js):
//                       stored match kind, shared tokens, instance spans, algorithm version,
//                       completeness, total / returned / capped and the definitions (FR-043, FR-047)
//   QUALITY_DUPLICATION_EVIDENCE ({ clusterId, evidenceId?, maxTokens?, maxChars? }) → one
//                       anchor/member pair from stored source at the analysed commit, bounded
//                       (DUPACC-005)
//   QUALITY_DEAD_CODE   ({ limit }) → likely dead code: reason, symbol name / lines, dynamic-use flag (FR-044)
//   QUALITY_SMELLS      ({ rule, language, limit }) → Type Safety findings, filterable by rule
//                       and language (a string or a list each), with rule / language facets (FR-045)
//   QUALITY_DOCS_TODOS  ({ limit }) → TODO rows with tag, text, line and blame age, and
//                       their counts per tag                                           (FR-046)
//   QUALITY_UNTESTED    ({ limit }) → source files without tests, churn descending    (FR-046, FR-047)
//
// Epic 10 Ask the Codebase channels (local AI; see src/main/ai/aiIpc.js). The
// renderer gets no file system path except the model folder, and downloads are
// by registry model id only, never a URL (NFR-027). Streams go only to the
// window that asked, and end when the stream finishes or the window closes:
//   MODELS_LIST       → { modelsDir, totalMemBytes, activeModelId, models: [{ id, name, sizeBytes,
//                     sha256, licence, licenceUrl, minRamMb, contextLength, default, state
//                     ('not_downloaded'|'downloading'|'ready'|'corrupt'), downloadedBytes, active,
//                     recommended (minRamMb fits this machine) }] }                          (FR-061, FR-099)
//   MODEL_DOWNLOAD    (modelId) → { ok: true, modelId, started } at once (started false: already
//                     running, this window joins its stream) | { ok: false, code: 'UNKNOWN_MODEL', message }
//   MODEL_DOWNLOAD_EVENT main → requesting window: { type: 'progress', modelId, receivedBytes, totalBytes }
//                     then one of { type: 'done', modelId, state } | { type: 'cancelled', modelId } |
//                     { type: 'error', modelId, code (e.g. CHECKSUM_MISMATCH), message }
//   MODEL_DOWNLOAD_CANCEL (modelId) → boolean (true when a download was running; the .partial is kept)
//   MODEL_DELETE      (modelId) → { ok: true, modelId } | { ok: false, code, message }
//   MODEL_SELECT      (modelId) → { ok: true, activeModelId } | { ok: false, code, message }
//   PROVIDER_SETTINGS_GET → { activeProvider ('embedded'|'ollama'), badge ('Local · Embedded'|'Local · Ollama'),
//                     ollama: { endpoint, model }, cpuOnly }                               (FR-067, FR-098, FR-099)
//   PROVIDER_SETTINGS_SET ({ activeProvider?, ollama?: { endpoint?, model? }, cpuOnly? }) → { ok: true, settings }
//                     | { ok: false, code ('not_loopback'|'invalid_endpoint'|'bad_request'), message };
//                     all or nothing, loopback Ollama endpoints only                        (NFR-017)
//   PROVIDER_TEST     ({ endpoint?, model? }) → Ollama connection test: { ok, status, message, endpoint?,
//                     models?: string[], modelAvailable? } with the saved or the candidate settings
//   PROVIDER_RUNTIME_STATUS → { activeProvider, badge, model, running, loaded, loadedModelId, generating,
//                     backend ('vulkan'|'cuda'|'metal'|'cpu'|null), cpuOnly (the setting), cpuOnlyInUse,
//                     contextSize, threads, localRuntime: { status, version } }               (FR-099, NPX-005)
//   LOCAL_RUNTIME_STATUS → { status ('bundled'|'installed'|'missing'), version, pinnedVersion, installing }:
//                     where node-llama-cpp (the built-in model and on-device embeddings) is   (epic 44 NPX-005)
//   LOCAL_RUNTIME_INSTALL → { ok: true, started } at once (started false: already running, this window
//                     joins its stream); nothing is installed until this is called. Then on
//                     LOCAL_RUNTIME_INSTALL_EVENT to the requesting window: { type: 'line', line } (npm's
//                     output) and one of { type: 'done', runtime } | { type: 'cancelled' } |
//                     { type: 'error', code ('npm_not_found'|'network_failure'|'install_failed'), message, tail? }
//   LOCAL_RUNTIME_INSTALL_CANCEL → boolean (true when an install was running)
//   ASK_START         ({ question, scope?: { path, mode?: 'restrict'|'boost' } }) → { ok: true, requestId } |
//                     { ok: false, code ('no_repo'|'bad_request'|'busy'|'model_not_downloaded'|
//                     'no_ollama_model'|'runtime_missing' (NPX-005)), message }; one Ask at a time (FR-063, FR-066)
//   ASK_EVENT         main → requesting window: { requestId, type: 'node', node, step, attempt } |
//                     { requestId, type: 'token', token, attempt } and finally one of
//                     { requestId, type: 'done', result } | { requestId, type: 'cancelled' } |
//                     { requestId, type: 'error', error: { code, message } }                 (FR-063, FR-065)
//   ASK_CANCEL        (requestId) → boolean; only the window that started the Ask can stop it
//   ASK_START also takes investigate: true (epic 36 TOOLS-008, FR-202): the Investigate graph runs
//                     instead (the reply adds mode: 'investigate'); events add { type: 'step', step:
//                     { seq, tool, args, status, rows, truncated, guardDecision, guardLogId, durationMs,
//                     label: 'Step 2 · list_chokepoints · 14 rows' } } and the done result has mode,
//                     stepCitations and steps (each with its stored result). investigate_unavailable
//                     when main has no tools wired
//   ASK_INVESTIGATE_SUPPORT → { supported, reason }: whether the active provider and model take tool
//                     calls (FR-203); reason says why not, for the disabled Investigate switch
//   ASK_HISTORY       ({ limit }) → the open repo's stored answers with citations, newest first, or
//                     null with no repo open                                                   (FR-064)
//
// Epic 11 remote AI with the outbound guard (see src/main/ai/aiIpc.js and
// src/main/ai/guard/guardIpc.js). NFR-020: no response carries an API key; the
// renderer only learns "key set / not set". With the guarded send path wired,
// PROVIDER_SETTINGS_SET also takes the remote providers and a non-loopback
// Ollama endpoint, and PROVIDER_SETTINGS_GET adds the remote config:
//   PROVIDER_SETTINGS_GET → also { ollama: { remote }, openRouter: { model, routing: { sort, allowFallbacks,
//                     dataCollection }, allowedProviders }, direct: { provider ('anthropic'|'openai'), model,
//                     models: { anthropic, openai }, askBeforeEachRequest }, keys: { openrouter, anthropic,
//                     openai } (booleans) }                                              (FR-068, FR-069)
//   PROVIDER_SETTINGS_SET ({ activeProvider? ('embedded'|'ollama'|'openrouter'|'direct'), ollama?, cpuOnly?,
//                     openRouter?: { model?, routing?, allowedProviders? }, direct?: { provider?, model?,
//                     askBeforeEachRequest? } }) → { ok: true, settings } | { ok: false, code, message }; all or nothing
//   PROVIDER_KEY_STATUS → { openrouter, anthropic, openai } booleans                        (FR-070)
//   PROVIDER_KEY_SET  (provider, key) → { ok: true, keys } | { ok: false, code ('bad_request'|
//                     'encryption_unavailable'|'key_store_failed'), message }; sets or replaces
//   PROVIDER_KEY_REMOVE (provider) → { ok: true, keys } | { ok: false, code, message }
//   PROVIDER_OPENROUTER_MODELS → { ok: true, models: [{ id, name, description, contextLength,
//                     pricing: { promptPerMillion, completionPerMillion } }] } | { ok: false, code, message };
//                     fetched in main with the stored key                                   (FR-068)
//   PRIVACY_MODE_GET  → { mode ('local_embedded'|'local_ollama'|'openrouter'|'direct'|'remote_ollama'), label
//                     ('Local · Embedded'|'Local · Ollama'|'OpenRouter'|'Direct API'|'Remote · Ollama'),
//                     remote, provider, model, readiness }                                   (FR-075, FR-149)
//                     provider: 'embedded' | 'ollama' | 'anthropic' | 'openai' (Direct API) | the OpenRouter
//                     routing provider when the allow-list pins one, else null | 'cli:<name>' (local CLI);
//                     model: the display name or id, or null when none is chosen;
//                     readiness ('ready'|'not_configured'|'model_missing'|'unreachable'|'downloading'),
//                     computed without sending a prompt: embedded = model file present and verified
//                     (downloading while it downloads); Ollama = a model chosen and, on a loopback
//                     endpoint, GET /api/tags answering within a short timeout with that model listed
//                     (a remote endpoint is not probed); OpenRouter / Direct API = a model and its API
//                     key present; local CLI = the CLI detected. Cached; refreshed on a provider or key
//                     change, on download progress and on a slow interval
//   PRIVACY_MODE_EVENT main → every window: the same object, whenever any of it changes (readiness too)
//   GUARD_SETTINGS_GET → { actions: { secrets, pii, denyList } ('off'|'warn'|'redact'|'block'), denyTerms,
//                     denyPaths, keepFullSentText }                                          (FR-072, FR-073)
//   GUARD_SETTINGS_SET ({ actions?, denyTerms?, denyPaths?, keepFullSentText? }) → { ok: true, settings } |
//                     { ok: false, code: 'bad_request', message }; all or nothing
//   GUARD_DECISION_EVENT main → the window whose Ask needs a decision (warn, or "ask before each
//                     request"): { type: 'request', requestId, askRequestId, provider, model, requestKind,
//                     decision, reason, askBeforeEachRequest, findings: [{ tier, rule, action, message, span,
//                     excerpt, context: { before, match, after } }], redactedPreview: [{ role, content }],
//                     payload: [{ role, content }] | null (set with "ask before each request"), choices,
//                     timeoutMs }, then { type: 'closed', requestId, choice, reason ('answered'|'timeout'|
//                     'cancelled'|'window_closed') }. A timeout or a closed window cancels    (FR-072)
//   GUARD_DECISION_RESPOND (requestId, choice: 'send_redacted'|'send_anyway'|'cancel') → boolean (true when
//                     it answered a pending request from this window)
//   GUARD_LOG_LIST    ({ offset, limit }) → { total, offset, limit, hasMore, entries: [{ id, createdAt, provider,
//                     model, requestKind, payloadSha256, payloadBytes, action, findingCount, findingsByTier:
//                     { secret, pii, denyList }, hasSentText, answerId }] }, newest first; null with no repo (FR-074)
//   GUARD_LOG_ENTRY   (id) → one entry plus findings ([{ tier, rule, action, span, message }]) and sentText
//                     (the exact sent text when "Keep full sent text" was on, else null); null when absent
//   GUARD_LOG_FOR_ANSWER (answerId) → the outbound log id of a stored answer, or null (local answers) (FR-074)
//
// Epic 12 AI explanations and module summaries (see src/main/ai/explanationIpc.js).
// Every result carries only what the AI block shows: the text, provider, model,
// commitSha (ai_*.commit_sha), createdAt (created_at) and guardLogId
// (guard_log_id, null for local providers); never a key or a prompt. Generation
// never rejects: failures resolve to { ok: false, code, message, guardLogId }
// with code 'bad_request'|'no_repo'|'no_database'|'busy'|'not_found'|'guard_blocked'|
// 'guard_failed_closed'|'cancelled'|'provider_failed' (plus providerCode)|'empty_answer'|
// 'model_not_downloaded'|'no_ollama_model'|'remote_unavailable'|'provider_changed':
//   EXPLANATION_GET   ({ kind: 'hotspot'|'commit'|'activity'|'egress', target }) → the cached explanation for the open
//                     commit, no AI request: { ok: true, explanation: { kind, target, bodyMd, provider, model,
//                     commitSha, createdAt, guardLogId, cached, files? (activity: analysed paths it names),
//                     sections? (egress: { service, purpose, data, trigger }) } | null }
//                     | { ok: false, code, message }; target is a path, a commit sha, a window ('14d' default)
//                     or an egress destination key (FR-081, FR-198)
//   EXPLANATION_GENERATE ({ kind, target, regenerate? }) → { ok: true, explanation } | { ok: false, code, message,
//                     guardLogId }; the cached one unless regenerate; a guard confirmation goes to this window
//                     (GUARD_DECISION_EVENT)                                              (FR-076, FR-077, FR-078)
//   MODULE_SUMMARY_GET (modulePath) → { ok: true, summary: { modulePath, summaryMd, provider, model, commitSha,
//                     createdAt, guardLogId } | null } | { ok: false, code, message }    (FR-080)
//   MODULE_SUMMARY_REGENERATE (modulePath) → { ok: true, summary } | { ok: false, code, message, guardLogId }
//   MODULE_SUMMARY_ESTIMATE → { commitSha, modules, cached, toSummarise, estimatedPromptTokens,
//                     estimatedOutputTokens } for the open commit; no AI request          (FR-079)
//   SETTINGS_MODULE_SUMMARIES_GET → boolean, the "Module summaries (LLM)" switch, false by default (FR-079)
//   SETTINGS_MODULE_SUMMARIES_SET (enabled: boolean) → the stored boolean | { ok: false, code: 'bad_request', message }
//
// Epic 13 local CLI providers and the local-LLM guard tier (see src/main/ai/cliIpc.js and
// src/main/ai/guard/guardIpc.js). Every handler validates first and answers { ok: false, code,
// message } instead of throwing; code 'unknown_cli' for a CLI id other than 'cli:claude' |
// 'cli:codex' | 'cli:gemini' (the bare 'claude' | 'codex' | 'gemini' are accepted too),
// 'invalid_template' for a template that is not an array of strings (or, for a bypass template,
// one that enables more than read-only tools), else 'bad_request'. A CLI is activated with the
// existing PROVIDER_SETTINGS_SET { activeProvider: 'cli:<name>' } (with the guarded send path),
// which badges it 'Local CLI · <name>'; PRIVACY_MODE_GET then answers { mode: 'local_cli', label,
// remote: true, provider, model, bypass, readiness }:
//   CLI_DETECT        ({ refresh? }) → { ok: true, clis: [{ id ('cli:claude'), cliId ('claude'), displayName,
//                     installed, path, version, signedIn (true|'unknown'), installCommand }], detectedAt } |
//                     { ok: false, code ('bad_request'|'detect_failed'), message }; cached until refresh (FR-082)
//   CLI_SETTINGS_GET  → { selected ('cli:<name>'), active (a CLI is the active provider), activeProvider, bypass,
//                     timeoutMs, templates: { 'cli:<name>': { args, defaultArgs, isDefault, bypassArgs,
//                     defaultBypassArgs, bypassIsDefault } } }                                  (FR-083, FR-084)
//   CLI_SELECT        (id) → { ok: true, settings } | { ok: false, code, message }; while a CLI is active the
//                     new one is activated through the provider flow
//   CLI_TEMPLATE_SET  ({ id, args: string[], bypass?: boolean }) → { ok: true, settings } | { ok: false, code,
//                     message }; a bypass template must pass the read-only validator           (FR-083, FR-084)
//   CLI_TEMPLATE_RESET ({ id, bypass?: boolean }) → { ok: true, settings } | { ok: false, code, message }
//   CLI_BYPASS_GET    → { bypass } — "Let the CLI read the repo directly (bypasses guardrails)"  (FR-084)
//   CLI_BYPASS_SET    (enabled: boolean) → { ok: true, bypass } | { ok: false, code: 'bad_request', message }
//   CLI_TEST          (id?) → runs the given (default: the selected) CLI once with a trivial prompt and
//                     guardrails on, whatever the bypass setting: { ok: true, provider, model, text, durationMs } |
//                     { ok: false, code ('unknown_cli'|'busy'|'cli_unavailable'|a runner code such as
//                     'cli_not_installed'|'cli_timeout'|'cli_exit_code'), message, provider? }
//   LLM_GUARD_SETTINGS_GET → { llmTierEnabled, llmTierAction ('off'|'warn'|'redact'|'block'), llmTierProvider
//                     ('embedded'|'ollama'|null), llmTierModel (string|null), llmTierLastLatencyMs (number|null) } (FR-085)
//   LLM_GUARD_SETTINGS_SET ({ llmTierEnabled?, llmTierAction?, llmTierProvider?, llmTierModel? }) →
//                     { ok: true, settings } | { ok: false, code: 'bad_request', message }; all or nothing
//   LLM_GUARD_LATENCY_GET → { latencyMs } — the last measured check latency, null before the first check
//
// Epic 14 trends, incremental re-analysis and HEAD-change detection (TREND-005; read-only
// queries in src/main/queries/trendQueries.js, the focus check in
// src/main/repo/headChangeMonitor.js). The previous snapshot is the latest other reported
// snapshot analysed before the open commit; with none (first analysis) every trend query
// answers hasTrend: false with no deltas. Null with no repo or insight.db, never an error:
//   TREND_HEALTH      → { commitSha, hasTrend, previous: { commitSha, shortSha, branch, committedAt, analysedAt,
//                     healthScore } | null, health: { current, previous, delta, direction ('up'|'down'|'same') } | null,
//                     subscores: [{ key, label, current, previous, delta, direction }],
//                     ownershipRisks: { current, previous, changed } | null }  (FR-089; FR-150: single-owner
//                     risks counted in each snapshot, report_snapshot.ownership_risks)
//   TREND_RISKS       → { commitSha, hasTrend, previous, newRisks, resolvedRisks (RISKS rows), counts: { new, resolved }
//                     ({ critical, warning, info, total }) }                                      (FR-089)
//   TREND_COMPLEXITY  ({ risingOnly, limit }) → { commitSha, hasTrend, previous, total, rising, functions: [{ symbolId,
//                     path, name, qualifiedName, kind, startLine, cyclomatic, cognitive, previousCyclomatic,
//                     previousCognitive, delta, cognitiveDelta, isNew, rising }] }, largest rise first (FR-089, Rising)
//   CHANGE_SUMMARY    (repoId?) → what changed at the last analysis, for a Welcome recent row (or the open repo):
//                     { commitSha, analysedAt, hasTrend, previous, healthScore, healthDelta, newRisks, resolvedRisks,
//                     label ('1 new critical' | 'No new risks' | ... | null on a first analysis) } | null  (FR-090)
//   REPO_REANALYSE    → incremental re-analysis of the open repo at its current HEAD (⌘R, sidebar refresh, Analyse
//                     Branch): the REPO_REFRESH result plus incremental (false only when changed exclusions force a
//                     rebuild); progress arrives on RUN_EVENT like any run. { ok: false, reason: 'busy' } mid-run (FR-090)
//   HEAD_CHANGED_EVENT main → every window, when a window regains focus and HEAD differs from the open commit:
//                     { changed: true, repoId, previousSha, headSha, branch, committedAt, hasSnapshot, autoReanalyse,
//                     started }. The open repo moves to the new HEAD; hasSnapshot false → "This branch has not been
//                     analysed"; started true when the auto setting began an incremental run           (FR-091)
//   SETTINGS_AUTO_REANALYSE_GET → boolean, "Auto re-analyse on branch switch", false by default (or when corrupt) (FR-091)
//   SETTINGS_AUTO_REANALYSE_SET (enabled: boolean) → stores it and returns it; rejects non-booleans
//
// Epic 14 Settings → Analysis history range and the period selects (TREND-007):
//   SETTINGS_HISTORY_RANGE_GET → 'all' | '24' | '12' | '6' | '3', the git history range in months back
//                     from the analysed commit ('all' by default, or when corrupt). Every run start sends it to
//                     the worker as START_RUN historyMonths; the window lands in raw_snapshot.history_since (FR-092)
//   SETTINGS_HISTORY_RANGE_SET (range) → stores it and returns it; rejects anything else. Applies from the next run
//   HISTORY_STATUS also answers historySince (raw_snapshot.history_since, null = full history) and
//                     headCommittedAt; HOTSPOTS ({ since }) and COMMIT_LIST ({ since }) count only commits from
//                     `since` on (the period selects; echoed back as `since`, null = the whole window)
//
// Epic 16 semantic search: Settings → Analysis → Semantic search, retrieval mode availability, the Ask mode
// override and "Ask again with…" (SEMRET-006; see src/main/ai/aiIpc.js):
//   SETTINGS_SEMANTIC_SEARCH_GET → boolean, "Semantic search", false by default (or when corrupt) (FR-100, FR-101)
//   SETTINGS_SEMANTIC_SEARCH_SET (enabled: boolean) → the stored boolean | { ok: false, code: 'bad_request', message }.
//                     Applies to the next run's Embed code stage and the next Ask
//   SETTINGS_RETRIEVAL_MODE_GET → 'lexical' | 'semantic' | 'hybrid' | null, the saved default retrieval mode
//                     (null = automatic)                                                     (FR-100)
//   SETTINGS_RETRIEVAL_MODE_SET (mode | null) → the stored mode | { ok: false, code: 'bad_request', message }
//   ASK_RETRIEVAL_MODES → for the open repo: { repoOpen, semanticSearchEnabled, embeddingModel: { id, name, state } |
//                     null, modelDownloaded, vectorsPresent, savedDefaultMode, defaultMode (the effective default:
//                     the saved mode when available, else 'hybrid' when model and vectors exist, else 'lexical'),
//                     modes: { lexical|semantic|hybrid: { available, reason (string, null when available) } } } (FR-104)
//   ASK_START         also takes retrievalMode?: 'lexical'|'semantic'|'hybrid' (else the effective default) and
//                     answers { ok: true, requestId, retrievalMode }. The done result and ASK_HISTORY answers carry
//                     retrievalMode; result snippets carry leg / legs, and citations (returned and listed) carry
//                     leg: 'lexical' | 'semantic' | 'lexical+semantic' | null                  (FR-102, FR-103)
//   ASK_AGAIN         ({ answerId, retrievalMode }) → { ok: true, requestId, retrievalMode, sourceAnswerId } | { ok:
//                     false, code ('no_repo'|'bad_request'|'not_found'|'busy'|...), message }: re-runs the stored
//                     answer's question in that mode as a new answer on ASK_EVENT; the original is left as it is
//   MODELS_LIST       also answers embeddingModels: [{ id, name, kind: 'embedding', sizeBytes, dimensions, licence,
//                     state, downloadedBytes, active }]; MODEL_DOWNLOAD / _CANCEL / MODEL_DELETE take their ids
//
// Epic 17 computed diagrams (read-only, built in main from raw_* / metric_* for the analysed commit;
// see src/main/diagrams/diagramQueries.js, model shape in src/shared/diagrams/diagramModel.js). Each
// type is unavailable, with a reason, until the stage it reads from has finished (FR-119); excluded
// paths never appear. Without a repo or insight.db every type is unavailable, never an error:
//   DIAGRAMS_LIST     → { commitSha, groups: [{ type, label, kind ('box'|'graph'|'git'), stage, scopes,
//                     available, reason, diagrams: [{ type, scope, title, source, counts }] }] }, one
//                     group per type in gallery order                                       (FR-112)
//   DIAGRAMS_GET      (type, scope?, options?) → the diagram model: boxes / nodes / edges / commits with
//                     source locations and completeness { shown, total, limit, truncated, notes }.
//                     options: limit (boxes / nodes; over it the largest are kept), hops (import
//                     neighbourhood, 1 or 2), commits (git graph, capped at GIT_GRAPH_MAX_COMMITS);
//                     a bad type or scope rejects with a TypeError                       (FR-118, FR-119)
//   DIAGRAMS_LIST     also answers callGroups (epic 19 CALLG-007, src/main/diagrams/callDiagrams.js):
//                     [{ type ('call_graph'|'request_flow'), label, kind ('graph'|'sequence'), stage, scopes,
//                     available, reason, diagrams }] (request flow: one card per route), and routes:
//                     [{ method, path, framework, file, line, handler, handlerResolved, source, scope }]
//   DIAGRAMS_GET      also takes 'call_graph' (scope { kind: 'function', path, name, line? } or a route;
//                     options depth 1-3, external) and 'request_flow' (scope { kind: 'route', path, method,
//                     route, line? } or a function; options depth, cap, external, participants), see
//                     src/shared/diagrams/callDiagramModel.js                              (FR-131, FR-132)
//   DIAGRAMS_LIST     also answers apiGroups (epic 20 STAPI-006, src/main/diagrams/apiDiagrams.js):
//                     [{ type ('module_api'), label, kind ('box'), stage, scopes, available, reason,
//                     diagrams }] (one card per module with exported symbols)
//   DIAGRAMS_GET      also takes 'module_api' (scope { kind: 'module', path }, required; options limit):
//                     the module's exported symbols with kind and signature, and its consuming modules,
//                     see src/shared/diagrams/moduleApiModel.js                             (FR-141)
//   DIAGRAMS_LIST     also answers stateGroups (epic 20 STAPI-004, src/main/diagrams/stateDiagrams.js):
//                     [{ type ('state_machine'), label, kind ('graph'), stage, scopes, available, reason,
//                     diagrams }] (one card per metric_state_machine row: inferred, counts { states,
//                     transitions })
//   DIAGRAMS_GET      also takes 'state_machine' (scope { kind: 'machine', path, name, line? }, required;
//                     options limit): the machine's states and transitions, see
//                     src/shared/diagrams/stateMachineModel.js                              (FR-138)
//   DIAGRAMS_LIST     also answers surfaceGroups (epic 20 STAPI-008, src/main/diagrams/apiDiagrams.js):
//                     [{ type ('route_surface'), label, kind ('graph'), stage, scopes (['repo']), available,
//                     reason, diagrams }] (one repo card when routes or unmatched OpenAPI operations exist)
//   DIAGRAMS_GET      also takes 'route_surface' (scope { kind: 'repo' }, the default; options limit): the
//                     routes grouped by path prefix with method, path, handler, module and OpenAPI tag, and
//                     the declared-but-not-found operations, see src/shared/diagrams/routeSurfaceModel.js
//                                                                                            (FR-140, FR-142)
//   DIAGRAMS_EXPORT   ({ format ('mmd'|'puml'|'svg'|'png'), fileName, data (text, or PNG bytes) }) → a
//                     native save dialog in main at <repo>-<diagram>-<short sha>.<ext>, then the file is
//                     written: { ok: true, path } | { ok: false, canceled, error? }. The renderer builds
//                     the data (src/shared/diagrams/diagramExport.js, src/renderer/lib/diagramSvg.js);
//                     a bad request rejects with a TypeError                                    (FR-117)
//   DIAGRAMS_COPY     (text) → { ok: true }: Copy Mermaid, through Electron's clipboard          (FR-117)
//
// Epic 18 AI-assisted diagrams (AIDIAG-005; see src/main/ai/aiDiagramIpc.js, graph in
// src/main/ai/diagramGraph.js). kind: 'sequence'|'c4'|'domain'|'annotation'|'question'; scope: the
// scope reference string (a route or function, a module path, a computed diagram id; '' or null = the
// whole repo); options: { question } for kind question. Like Ask: one run at a time, events to the
// requesting window only, remote providers only through the outbound guard (request_kind 'diagram'):
//   DIAGRAMS_LIST     also answers aiGroups: [{ kind, label, ai: true, available, code ('no_repo'|
//                     'no_provider'|'no_call_paths'|'no_builder'|null), reason }], one per AI type. Sequence
//                     is unavailable without an Epic 19 call path; every type without an AI provider set up
//   DIAGRAMS_GENERATE_AI (kind, scope?, options?) → { ok: true, requestId, kind, scopeRef } | { ok: false, code
//                     ('bad_request'|'no_repo'|'busy'|'no_provider'|'no_call_paths'|'no_builder'), message }
//   DIAGRAMS_AI_EVENT main → requesting window: { requestId, type: 'node', node, step ('building_skeleton'|
//                     'retrieving'|'checking'|'loading'|'generating'|'validating'|'storing'), attempt } |
//                     { requestId, type: 'token', token, attempt } | { requestId, type: 'retry', attempt, reason }
//                     and finally one of { requestId, type: 'done', result } | { requestId, type: 'cancelled' }
//                     (nothing stored) | { requestId, type: 'error', error: { code, message } } |
//                     { requestId, type: 'unavailable', kind, code, reason } (the type can't be built for this
//                     target, e.g. no Epic 19 call path for the route; nothing stored)
//   DIAGRAMS_CANCEL_AI (requestId) → boolean; only the window that started the run can stop it
//   DIAGRAMS_GET_AI   (kind, scope?, options?) → { ok: true, kind, scopeRef, available, code, reason, result:
//                     { id, kind, scopeRef, question, commitSha, provider, model, createdAt, diagram, dropped,
//                     citations: [{ ordinal, targetId, path, blobSha, startLine, endLine }], skeletonSha256,
//                     skeleton, guard: { guarded, guardLogId, action, findingCount }, outOfDate } | null }:
//                     the latest stored result for the open commit; no AI request             (FR-127)
//
// Epic 21 in-app help (HELP-007; see src/main/help/screenContext.js and helpIpc.js). Read-only; never
// sends anything to a provider (NFR-042: only a help question does):
//   HELP_CONTEXT      ({ screen, selection?, tab?, filters? }, a plain descriptor) → { screen, text, facts,
//                     truncated }: a summary of what the screen shows for the open repo's HEAD, built from the
//                     query modules, at most 2,000 estimated tokens, cut at whole rows (truncated: rows left out).
//                     Welcome, Settings, Ask, Diagrams, no repo open or a bad descriptor → { screen, text: '',
//                     facts: {}, truncated: false }
//
// Epic 21 help chatbot (HELP-008; see src/main/ai/helpAskIpc.js, graph in src/main/ai/helpGraph.js). Answers
// only from the screen's help, its glossary entries and the screen context; one run at a time, events to
// the requesting window only, remote providers only through the outbound guard (request_kind 'help'), local
// providers not logged. History is per screen, in main's memory, for the session only (no ai_* table):
//   HELP_ASK          ({ screen, question, descriptor?: { selection?, tab?, filters? } }, plain objects) →
//                     { ok: true, requestId, screen } | { ok: true, handoff: { target: 'ask', question, message } }
//                     (a question about the code, by a fixed rule: open Ask the Codebase with the question
//                     prefilled; nothing is sent) | { ok: false, code ('bad_request'|'no-provider'|'no_repo'|
//                     'busy'), message } (no-provider: link to Settings → LLM Provider)
//   HELP_EVENT        main → requesting window: { requestId, screen, type: 'node', node, step ('reading_help'|
//                     'reading_screen'|'checking'|'loading'|'generating'|'validating'), attempt } |
//                     { requestId, screen, type: 'token', token, attempt } | { requestId, screen, type: 'retry',
//                     attempt, reason } and finally one of { requestId, screen, type: 'done', result: { answer
//                     (markers removed), sources (['help'|'glossary:<id>'|'screen data']), sourceLabels, answered
//                     (false: the material does not answer it), unverified (no source even after the one retry),
//                     provider, model, guarded, guardLogId, attempts } } | { ..., type: 'cancelled' } |
//                     { ..., type: 'error', error: { code, message } }
//   HELP_CANCEL       (requestId) → boolean; only the window that started the run can stop it (within 1 s)
//
// SHARE-004 report export (src/main/report/reportExportIpc.js):
//   REPORT_EXPORT ({ format: 'html'|'md'|'pdf', sections?, includeNames? }) resolves
//                 { ok: true, path } | { ok: false, canceled: true } | { ok: false, error }.
//                 Builds the model in main, opens a Downloads save dialog, writes locally.
//                 Markdown includes a same-base SVG when architecture is selected and available.
//                 PDF prints the HTML in a sandboxed, scriptless, network-blocked hidden window.
// Epic 22 Share Report (SHARE-001; see src/main/report/reportModel.js and reportIpc.js). Read-only over the
// query modules for the open repo's HEAD; metrics, file paths and package / rule names only (FR-152,
// NFR-044: never raw_blob_content, secret values or previews). Arguments are plain objects (ipcPlain):
//   REPORT_MODEL      ({ sections?, includeNames? } | null) → { version, commitSha, shortSha, available, reason,
//                     repo: { name, branch }, analysedAt, generatedAt, options: { sections, includeNames },
//                     contributors: { hidden, count }, availability: [{ key, label, available, reason, selected }],
//                     sections: { [key]: { key, label, available, reason, ...data } } }: sections summary, health,
//                     trend, hotspots, risks, quality, deps, secrets, architecture, narrative (selected ones only,
//                     in that order). Missing option parts take the repo's stored choice. Contributor names read
//                     "Contributor A", "Contributor B", ... unless includeNames. No repo / database → every section
//                     unavailable with "Analyse a repository first."                                (FR-151, FR-152)
//   REPORT_SETTINGS_GET → the open repo's { sections, includeNames } (electron-store keyed by repoId; every
//                     section but the narrative, names hidden, when unset), or null with no repo open
//   REPORT_SETTINGS_SET ({ sections?, includeNames? }) → { ok: true, settings } | { ok: false, message }
//   AI narrative (SHARE-006, FR-154): 3-5 sentences written from the serialised report model only (never code
//   or secret values), request kind 'summary' (remote providers through the outbound guard), stored per commit
//   and section set (the selected sections and includeNames) in the AI service. REPORT_MODEL's narrative section
//   carries it: { available, state ('ready'|'generating'|'not-generated'|'unavailable'), code, reason, aiWritten:
//   true, text, provider, model, createdAt, guarded }, so the preview and every export reuse the stored text.
//   REPORT_NARRATIVE_GET ({ sections?, includeNames? } | null) → { ok: true, commitSha, sectionsKey, state, code
//                     ('no-provider'|'not-generated'|'no_report'|null), reason, narrative: { text, provider, model,
//                     createdAt, guardLogId, guarded } | null, requestId (of a running generation) | null } |
//                     { ok: false, code, message }. Never makes an AI request
//   REPORT_NARRATIVE_GENERATE ({ sections?, includeNames?, regenerate? }) → { ok: true, reused: true, sectionsKey,
//                     narrative } (stored for this choice; no request unless regenerate) | { ok: true, requestId,
//                     sectionsKey } | { ok: false, code ('bad_request'|'no_repo'|'no_report'|'no-provider'|'busy'),
//                     message }. A done run replaces the stored narrative (Regenerate)
//   REPORT_NARRATIVE_EVENT main → requesting window: { requestId, sectionsKey, type: 'node', node, step
//                     ('reading_report'|'checking'|'loading'|'generating'|'validating'|'storing'), attempt } |
//                     { ..., type: 'token', token, attempt } | { ..., type: 'retry', attempt, reason } (the narrative
//                     named files or numbers not in the report; asked once more) and finally one of { ..., type:
//                     'done', narrative, attempts } | { ..., type: 'cancelled' } | { ..., type: 'error', error:
//                     { code ('no-provider'|'guard_required'|'narrative_invalid'|...), message } }
//   REPORT_NARRATIVE_CANCEL (requestId) → boolean; only the window that started the run can stop it
//
// README badges (SHARE-005, FR-155; src/main/report/reportBadgesIpc.js, src/shared/report/badges.js): health,
// critical hotspots, cycles and tested files (the share of source files with a mapped test, never "coverage"),
// rendered locally as SVG. The app never writes into the repo by itself (NFR-001): only REPORT_SAVE_BADGES
// writes, and only to the folder picked in its dialog. Snippet paths are relative to the repo root when that
// folder is inside the repo, otherwise just the file name.
//   REPORT_BADGES     ({ style? ('flat'|'square'|'large') } | null) → { available, reason, commitSha, shortSha, style,
//                     styles, folder, note, badges: [{ id, label, value, tone, colour, style, fileName, svg, markdown }] }
//   REPORT_COPY       ({ id, format ('svg'|'markdown'), style? } | { format, text }) → { ok: true, format } |
//                     { ok: false, message }: Copy SVG / Copy Markdown through Electron's clipboard
//   REPORT_SAVE_BADGES ({ ids, style }) → { ok: true, folder, insideRepo, files: [{ id, path, markdown }] } |
//                     { ok: false, canceled, error?, message? }: asks for a folder, writes <id>.svg there
//
// Epic 25 prompts (PROMPT-001, FR-159, FR-160; src/main/ai/prompts/promptRegistry.js and promptsIpc.js). Every
// prompt the app sends to a model, as ordered editable / locked / placeholder parts. Edits are app-wide
// (electron-store key promptOverrides) and apply to the next request; locked and placeholder parts always come
// from code. The LLM guard prompt is view only:
//   PROMPTS_LIST      → [{ id, title, flow, usedBy, description, viewOnly, customised, defaultChanged }]
//   PROMPTS_GET       (id) → the list fields plus messages (the composed preview, placeholders as «label»
//                     markers) and parts [{ key, kind, role, text, default?, customised?, defaultChanged?,
//                     savedAt?, reason?, label?, description?, note? }], or null for an unknown id. defaultChanged:
//                     the stored defaultSha256 differs from the current shipped default
//   PROMPTS_SAVE      ({ id, parts: { [key]: text } }) → { ok: true, prompt } | { ok: false, code, message }; rejects
//                     empty text, text over 20,000 characters (40,000 for codemap.*), unknown ids / parts and parts
//                     that are not editable
//   PROMPTS_RESET     (id, part?) → { ok: true, prompt } | { ok: false, code, message }: back to the shipped default
//
// Epic 26 code map run channels (CMAP-002, FR-161, FR-163, FR-166, FR-173; src/main/ai/codemap/codemapIpc.js).
// A local CLI (Claude Code or Gemini CLI only) reads the open repo with read-only tools, from the repo root, with
// the code map template for this run only (the "Let the CLI read the repo directly" setting is not changed). One
// run per repo; each run is logged in "What was sent" as codemap / bypassed. Failures resolve to
// { ok: false, code, message }, never a rejected invoke:
//   CODEMAP_PREFLIGHT → { ok: true, repoId, repoName, clis: [{ id, displayName, version }], defaultProvider,
//                     size: { files, loc }, commit: { analysed, head, differs, dirty }, mode ('full'|'update'),
//                     stale: { changed, added, removed } | null, previousMapId, excluded, timeoutMs, running }
//                     | { ok: false, code ('no_repo'|'no_analysis'), message }
//   CODEMAP_START     ({ provider? ('cli:claude'|'cli:gemini'), mode? ('full'|'update') } | null) → { ok: true, runId,
//                     provider, mode, startedAt, guardLogId } | { ok: false, code ('busy'|'unsupported_provider'|
//                     'cli_not_installed'|'invalid_template'|'no_analysis'|'log_failed'|'bad_request'|'no_repo'),
//                     message }. Without a previous map the run is a full generation
//   CODEMAP_CANCEL    → { ok: true } | { ok: false, code: 'not_running' }: kills the CLI process tree
//   CODEMAP_STATUS    → { ok: true, running, run }: the open repo's current or last run, kept in main so it
//                     survives renderer reloads. run: { runId, repoId, provider, model, mode, state ('running'|
//                     'validating'|'done'|'failed'|'cancelled'|'timeout'), startedAt, finishedAt?, elapsedMs,
//                     filesRead, toolCalls, recentActions, streamed, commitSha, worktreeDirty, guardLogId,
//                     timeoutMs, stale, affectedFlows, omittedEntryPoints, code?, error?, result? } | null
//   CODEMAP_EVENT     main → every window: { type ('started'|'progress'|'done'|'failed'|'cancelled'|'timeout'),
//                     run } (the CODEMAP_STATUS run shape); progress every second and on each tool action
// CMAP-003 (src/main/ai/codemap/codemapStore.js, codemapValidate.js): a finished run is validated and stored in
// ai_code_map (run.result: { ok: true, id, status: 'ok', droppedCount, htmlStored } | { ok: false, id, status:
// 'failed', code ('parse_failed'|'schema_failed'), message }).
//   CODEMAP_LATEST    → { ok: true, map, failed }: map is the latest ok row, failed the latest failed run when it is
//                     newer (else null). A row: { id, commitSha, mode, provider, model, createdAt (unix s),
//                     durationMs, worktreeDirty, status, map (validated map JSON with its computed object, i.e.
//                     window.CODEMAP), html (null when missing or over 2 MB), lock, validation, droppedCount,
//                     rawOutput (failed runs only), guardLogId } | { ok: false, code ('no_repo'|'read_failed'), message }
//   CODEMAP_STALE     → { ok: true, hasMap, mapId, mapCommit, currentCommit, isStale, stale: { changed, added,
//                     removed } | null }: the latest map's lock against the analysed commit's module fingerprints
//                     | { ok: false, code ('no_repo'|'read_failed'), message }
//
// Epic 23 channel (NAV-002):
//   NAV_COMMAND_EVENT main → the window: 'back' | 'forward' when the BrowserWindow emits the app-command
//                     browser-backward / browser-forward (mouse side buttons on Windows). The renderer runs Back /
//                     Forward, pairing it with the DOM mouse event of the same press so it is handled once (FR-156)
//
// Epic 28 channel (MDPRV-002; src/main/shell/openExternalIpc.js):
//   SHELL_OPEN_EXTERNAL (url) → { ok: true, url } | { ok: false, code, message }: opens an external Markdown link
//                     in the system browser / mail client. Only absolute http:, https: and mailto: URLs (up to
//                     2,048 characters, no credentials) are opened; anything else is rejected and nothing is
//                     opened. codes: bad_request, too_long, invalid_url, scheme_not_allowed,
//                     credentials_not_allowed, open_failed                                      (FR-172)
// EGRESS_STATS ? External Service Calls query / expected-services operation.
// EGRESS_DESTINATIONS ? External Service Calls query / expected-services operation.
// EGRESS_DESTINATION ? External Service Calls query / expected-services operation.
// EGRESS_PACKAGES ? External Service Calls query / expected-services operation.
// EGRESS_DECLARED ? External Service Calls query / expected-services operation.
// EGRESS_ALLOWLIST_GET ? External Service Calls query / expected-services operation.
// EGRESS_ALLOWLIST_ADD ? External Service Calls query / expected-services operation.
// EGRESS_ALLOWLIST_REMOVE ? External Service Calls query / expected-services operation.
//
// Epic 35 phone-home audit channels (EGRS-008; src/main/ai/egress/egressAuditIpc.js):
//   EGRESS_AUDIT_PREFLIGHT → { ok: true, providers: [{ id, kind, label, remote }], defaultProvider (a local one,
//                     else null), size: { bytes, tokens, destinations, sites, telemetry }, running } | a failure
//   EGRESS_AUDIT_START ({ provider: 'llm' | 'cli:claude' | 'cli:gemini' }) → { ok: true, runId, provider, startedAt }
//                     | { ok: false, code, message }
//   EGRESS_AUDIT_CANCEL → { ok: true } | { ok: false, code: 'not_running' }
//   EGRESS_AUDIT_STATUS → { ok: true, running, run }
//   EGRESS_AUDIT_LATEST → { ok: true, audit } | { ok: false, code, message }: the analysed commit's newest audit
//   EGRESS_AUDIT_EVENT main → every window: { type: started | progress | done | failed | cancelled | timeout, run }
//
// Epic 37 database inventory channels (DBTAB-001; src/main/repo/databaseInventory.js). Read-only: they never
// open a database for writing, migrate it or create a file (NFR-071).
//   DATABASES_LIST ({ withStats?: boolean }) → { ok: true, databases, totals: { count, databaseBytes, modelsBytes } }
//                     | { ok: false, message }. One row per <userData>/repos/<32-hex id> folder, largest first:
//                     { repoId, name, path, tracked, folderExists, isOpen, isRunning, dataDir, dbPath, sizeBytes,
//                     statsLoaded, snapshotCount, runCount, lastRunFinishedAt, schemaVersion, extractorVersion,
//                     state: current | migrates_on_open | rebuilds_on_next_run | unreadable, reason: { kind:
//                     'schema' | 'extractor', from, to } | null, error }. Without withStats the statistics are
//                     null (statsLoaded false), so the list never waits on a large file.
//   DATABASES_STATS (repoId) → { ok: true, database } (one row with its statistics) | { ok: false, message }
//
// Epic 44 command-line open (NPX-002; src/main/shell/launchOpen.js). A repository path on the command line
// (first launch, or a second launch handed over by the single-instance lock) waits in main until a window asks:
//   APP_LAUNCH_OPEN   → opens the waiting path through openRepo (exactly as Open Folder) and returns its
//                     OpenResult, or null when no path is waiting
//   APP_LAUNCH_OPEN_EVENT main → every window (no payload): a path is waiting; the renderer calls APP_LAUNCH_OPEN
export const IPC = Object.freeze({
  EGRESS_STATS: 'egress:stats',
  EGRESS_DESTINATIONS: 'egress:destinations',
  EGRESS_DESTINATION: 'egress:destination',
  EGRESS_PACKAGES: 'egress:packages',
  EGRESS_DECLARED: 'egress:declared',
  EGRESS_ALLOWLIST_GET: 'egress:allowlist:get',
  EGRESS_ALLOWLIST_ADD: 'egress:allowlist:add',
  EGRESS_ALLOWLIST_REMOVE: 'egress:allowlist:remove',
  EGRESS_AUDIT_PREFLIGHT: 'egress:audit:preflight',
  EGRESS_AUDIT_START: 'egress:audit:start',
  EGRESS_AUDIT_CANCEL: 'egress:audit:cancel',
  EGRESS_AUDIT_STATUS: 'egress:audit:status',
  EGRESS_AUDIT_LATEST: 'egress:audit:latest',
  EGRESS_AUDIT_EVENT: 'egress:audit:event',
  APP_INFO: 'app:info',
  APP_LAUNCH_OPEN: 'app:launch-open',
  APP_LAUNCH_OPEN_EVENT: 'app:launch-open-event',
  WINDOW_MINIMIZE: 'window:minimize',
  WINDOW_TOGGLE_MAXIMIZE: 'window:toggle-maximize',
  WINDOW_CLOSE: 'window:close',
  GIT_CHECK: 'git:check',
  REPO_OPEN_DIALOG: 'repo:open-dialog',
  REPO_OPEN_PATH: 'repo:open-path',
  RECENTS_LIST: 'recents:list',
  RECENTS_REMOVE: 'recents:remove',
  DATABASES_LIST: 'databases:list',
  DATABASES_STATS: 'databases:stats',
  DATABASES_DELETE_DATA: 'databases:delete-data',
  DATABASES_FORGET: 'databases:forget',
  RUN_STATUS: 'pipeline:status',
  RUN_ORIGIN: 'pipeline:origin',
  RUN_RAILS_APPS: 'pipeline:rails-apps',
  RUN_PARSE_SUMMARY: 'pipeline:parse-summary',
  RUN_EVENT: 'pipeline:event',
  REPO_REFRESH: 'repo:refresh',
  REPO_INFO: 'repo:info',
  INVENTORY: 'inventory:summary',
  FILE_TREE: 'files:tree',
  FILE_CONTENT: 'files:content',
  FILE_SEARCH: 'files:search',
  COMPLEXITY: 'complexity:summary',
  FILE_METRICS: 'files:metrics',
  INVENTORY_SYMBOLS: 'inventory:symbols',
  SETTINGS_THRESHOLDS_GET: 'settings:thresholds:get',
  SETTINGS_THRESHOLDS_SET: 'settings:thresholds:set',
  HOTSPOTS: 'hotspots:summary',
  FILE_TIMELINE: 'hotspots:file-timeline',
  FILE_HISTORY: 'files:history',
  HISTORY_STATUS: 'history:status',
  HISTORY_STATS: 'history:stats',
  HISTORY_HEATMAP: 'history:heatmap',
  HISTORY_INSIGHTS: 'history:insights',
  COMMIT_LIST: 'history:commits',
  COMMIT_DETAIL: 'history:commit-detail',
  FILE_OWNERSHIP: 'hotspots:file-ownership',
  BLAME_STRIP: 'files:blame',
  OVERVIEW: 'overview:summary',
  RISKS: 'overview:risks',
  TOP_HOTSPOTS: 'overview:top-hotspots',
  HEALTH_SCORE: 'report:score',
  MODULE_GRAPH: 'architecture:module-graph',
  MODULE_DETAIL: 'architecture:module',
  FILE_DEPENDENCIES: 'files:dependencies',
  COCHANGE: 'hotspots:cochange',
  SETTINGS_EXCLUSIONS_GET: 'settings:exclusions:get',
  SETTINGS_EXCLUSIONS_SET: 'settings:exclusions:set',
  SETTINGS_OWNERSHIP_RISKS_GET: 'settings:ownership-risks:get',
  SETTINGS_OWNERSHIP_RISKS_SET: 'settings:ownership-risks:set',
  SETTINGS_TOOL_SCOPES_GET: 'settings:tool-scopes:get',
  SETTINGS_TOOL_SCOPES_SET: 'settings:tool-scopes:set',
  TOOL_ACCESS_GET: 'toolAccess:get',
  TOOL_ACCESS_SET: 'toolAccess:set',
  TOOL_ACCESS_SNIPPETS: 'toolAccess:snippets',
  TOOL_ACCESS_RECENT_CALLS: 'toolAccess:recentCalls',
  TOOL_ACCESS_TOOLS: 'toolAccess:tools',
  SETTINGS_ANALYSIS_STAGES_GET: 'settings:analysis-stages:get',
  SETTINGS_ANALYSIS_STAGES_SET: 'settings:analysis-stages:set',
  SETTINGS_REPO_PREFERENCES_GET: 'settings:repo-preferences:get',
  SETTINGS_REPO_PREFERENCES_SET: 'settings:repo-preferences:set',
  SETTINGS_REPO_PREFERENCES_CURRENT: 'settings:repo-preferences:current',
  SETTINGS_ENTRY_POINTS_GET: 'settings:entry-points:get',
  SETTINGS_ENTRY_POINTS_SET: 'settings:entry-points:set',
  SETTINGS_SECURITY_SUPPRESSIONS_LIST: 'settings:security-suppressions:list',
  SETTINGS_SECURITY_SUPPRESSIONS_ADD: 'settings:security-suppressions:add',
  SETTINGS_SECURITY_SUPPRESSIONS_REMOVE: 'settings:security-suppressions:remove',
  SETTINGS_AUTHOR_ALIASES_GET: 'settings:author-aliases:get',
  SETTINGS_AUTHOR_ALIASES_SET: 'settings:author-aliases:set',
  SETTINGS_AUTHOR_IDENTITIES: 'settings:author-identities',
  SETTINGS_HELP_PANEL_GET: 'settings:help-panel:get',
  SETTINGS_HELP_PANEL_SET: 'settings:help-panel:set',
  SETTINGS_ONLINE_LOOKUPS_GET: 'settings:online-lookups:get',
  SETTINGS_ONLINE_LOOKUPS_SET: 'settings:online-lookups:set',
  SETTINGS_SECRET_SCAN_GET: 'settings:secret-scan:get',
  SETTINGS_SECRET_SCAN_SET: 'settings:secret-scan:set',
  QUALITY_STATS: 'quality:stats',
  QUALITY_DUPLICATION: 'quality:duplication',
  QUALITY_DUPLICATION_EVIDENCE: 'quality:duplication-evidence',
  QUALITY_DEAD_CODE: 'quality:dead-code',
  QUALITY_SMELLS: 'quality:smells',
  QUALITY_DOCS_TODOS: 'quality:docs-todos',
  QUALITY_UNTESTED: 'quality:untested',
  DEPENDENCY_SUMMARY: 'dependencies:summary',
  DEPENDENCY_LIST: 'dependencies:list',
  DEPENDENCY_ADVISORIES: 'dependencies:advisories',
  DEPENDENCY_USED_IN: 'dependencies:used-in',
  SECRET_LIST: 'secrets:list',
  SECRET_FILE_LINES: 'secrets:file-lines',
  SECRET_DISMISS: 'secrets:dismiss',
  SECRET_RESTORE: 'secrets:restore',
  FLOW_REACH: 'flow:reach',
  FLOW_REACH_LIST: 'flow:reach-list',
  FLOW_ENTRY_POINTS: 'flow:entry-points',
  SECURITY_STATS: 'security:stats',
  SECURITY_FINDINGS: 'security:findings',
  SECURITY_FINDING: 'security:finding',
  SECURITY_FILE_LINES: 'security:fileLines',
  ANTIPATTERN_STATS: 'antipatterns:stats',
  ANTIPATTERN_FINDINGS: 'antipatterns:findings',
  ANTIPATTERN_GROUPS: 'antipatterns:groups',
  ANTIPATTERN_DISMISS: 'antipatterns:dismiss',
  ANTIPATTERN_RESTORE: 'antipatterns:restore',
  ANTIPATTERN_DISMISSALS: 'antipatterns:dismissals',
  ANTIPATTERN_RULE_HEALTH: 'antipatterns:rule-health',
  SETTINGS_SHOW_AUDIT_FINDINGS_GET: 'settings:show-audit-findings:get',
  SETTINGS_SHOW_AUDIT_FINDINGS_SET: 'settings:show-audit-findings:set',
  MODELS_LIST: 'models:list',
  MODEL_DOWNLOAD: 'models:download',
  MODEL_DOWNLOAD_EVENT: 'models:download-event',
  MODEL_DOWNLOAD_CANCEL: 'models:download-cancel',
  MODEL_DELETE: 'models:delete',
  MODEL_SELECT: 'models:select',
  PROVIDER_SETTINGS_GET: 'providers:settings:get',
  PROVIDER_SETTINGS_SET: 'providers:settings:set',
  PROVIDER_TEST: 'providers:test',
  PROVIDER_RUNTIME_STATUS: 'providers:runtime-status',
  LOCAL_RUNTIME_STATUS: 'local-runtime:status',
  LOCAL_RUNTIME_INSTALL: 'local-runtime:install',
  LOCAL_RUNTIME_INSTALL_EVENT: 'local-runtime:install-event',
  LOCAL_RUNTIME_INSTALL_CANCEL: 'local-runtime:install-cancel',
  ASK_START: 'ask:start',
  ASK_EVENT: 'ask:event',
  ASK_CANCEL: 'ask:cancel',
  ASK_HISTORY: 'ask:history',
  PROVIDER_KEY_STATUS: 'providers:keys:status',
  PROVIDER_KEY_SET: 'providers:keys:set',
  PROVIDER_KEY_REMOVE: 'providers:keys:remove',
  PROVIDER_OPENROUTER_MODELS: 'providers:openrouter:models',
  PRIVACY_MODE_GET: 'privacy:mode:get',
  PRIVACY_MODE_EVENT: 'privacy:mode:event',
  GUARD_SETTINGS_GET: 'guard:settings:get',
  GUARD_SETTINGS_SET: 'guard:settings:set',
  GUARD_DECISION_EVENT: 'guard:decision:event',
  GUARD_DECISION_RESPOND: 'guard:decision:respond',
  GUARD_LOG_LIST: 'guard:log:list',
  GUARD_LOG_ENTRY: 'guard:log:entry',
  GUARD_LOG_FOR_ANSWER: 'guard:log:for-answer',
  EXPLANATION_GET: 'explanations:get',
  EXPLANATION_GENERATE: 'explanations:generate',
  MODULE_SUMMARY_GET: 'module-summaries:get',
  MODULE_SUMMARY_REGENERATE: 'module-summaries:regenerate',
  MODULE_SUMMARY_ESTIMATE: 'module-summaries:estimate',
  SETTINGS_MODULE_SUMMARIES_GET: 'settings:module-summaries:get',
  SETTINGS_MODULE_SUMMARIES_SET: 'settings:module-summaries:set',
  CLI_DETECT: 'cli:detect',
  CLI_SETTINGS_GET: 'cli:settings:get',
  CLI_SELECT: 'cli:select',
  CLI_TEMPLATE_SET: 'cli:template:set',
  CLI_TEMPLATE_RESET: 'cli:template:reset',
  CLI_BYPASS_GET: 'cli:bypass:get',
  CLI_BYPASS_SET: 'cli:bypass:set',
  CLI_TEST: 'cli:test',
  LLM_GUARD_SETTINGS_GET: 'guard:llm:settings:get',
  LLM_GUARD_SETTINGS_SET: 'guard:llm:settings:set',
  LLM_GUARD_LATENCY_GET: 'guard:llm:latency:get',
  TREND_HEALTH: 'trends:health',
  TREND_RISKS: 'trends:risks',
  TREND_COMPLEXITY: 'trends:complexity',
  CHANGE_SUMMARY: 'trends:change-summary',
  REPO_REANALYSE: 'repo:reanalyse',
  HEAD_CHANGED_EVENT: 'repo:head-changed',
  SETTINGS_AUTO_REANALYSE_GET: 'settings:auto-reanalyse:get',
  SETTINGS_AUTO_REANALYSE_SET: 'settings:auto-reanalyse:set',
  SETTINGS_HISTORY_RANGE_GET: 'settings:history-range:get',
  SETTINGS_HISTORY_RANGE_SET: 'settings:history-range:set',
  SETTINGS_SEMANTIC_SEARCH_GET: 'settings:semantic-search:get',
  SETTINGS_SEMANTIC_SEARCH_SET: 'settings:semantic-search:set',
  SETTINGS_RETRIEVAL_MODE_GET: 'settings:retrieval-mode:get',
  SETTINGS_RETRIEVAL_MODE_SET: 'settings:retrieval-mode:set',
  ASK_RETRIEVAL_MODES: 'ask:retrieval-modes',
  ASK_AGAIN: 'ask:again',
  ASK_INVESTIGATE_SUPPORT: 'ask:investigate-support',
  DIAGRAMS_LIST: 'diagrams:list',
  DIAGRAMS_GET: 'diagrams:get',
  DIAGRAMS_EXPORT: 'diagrams:export',
  DIAGRAMS_COPY: 'diagrams:copy',
  DIAGRAMS_GENERATE_AI: 'diagrams:generateAi',
  DIAGRAMS_CANCEL_AI: 'diagrams:cancelAi',
  DIAGRAMS_GET_AI: 'diagrams:getAi',
  DIAGRAMS_AI_EVENT: 'diagrams:aiEvent',
  HELP_CONTEXT: 'help:context',
  HELP_ASK: 'help:ask',
  HELP_CANCEL: 'help:cancel',
  HELP_EVENT: 'help:event',
  REPORT_MODEL: 'report:model',
  REPORT_EXPORT: 'report:export',
  REPORT_SETTINGS_GET: 'report:settings:get',
  REPORT_SETTINGS_SET: 'report:settings:set',
  REPORT_BADGES: 'report:badges',
  REPORT_COPY: 'report:copy',
  REPORT_SAVE_BADGES: 'report:saveBadges',
  REPORT_NARRATIVE_GET: 'report:narrative:get',
  REPORT_NARRATIVE_GENERATE: 'report:narrative:generate',
  REPORT_NARRATIVE_CANCEL: 'report:narrative:cancel',
  REPORT_NARRATIVE_EVENT: 'report:narrative:event',
  NAV_COMMAND_EVENT: 'nav:command',
  PROMPTS_LIST: 'prompts:list',
  PROMPTS_GET: 'prompts:get',
  PROMPTS_SAVE: 'prompts:save',
  PROMPTS_RESET: 'prompts:reset',
  CODEMAP_PREFLIGHT: 'codemap:preflight',
  CODEMAP_START: 'codemap:start',
  CODEMAP_CANCEL: 'codemap:cancel',
  CODEMAP_STATUS: 'codemap:status',
  CODEMAP_EVENT: 'codemap:event',
  SHELL_OPEN_EXTERNAL: 'shell:openExternal',
  CODEMAP_LATEST: 'codemap:latest',
  CODEMAP_STALE: 'codemap:stale',
});

// Messages between main and the pipeline worker (utilityProcess).
// main → worker: PING, START_RUN { repoPath, repoId, userDataDir, headSha, branch?, committedAt?,
//                exclusions?, onlineLookups?, secretScan?, ownershipRisks?, moduleSummaries? } (onlineLookups: the
//                FR-054 setting, default true; secretScan: the FR-060 setting, default true;
//                ownershipRisks: the repo's single-owner risks setting, FR-150, 'auto' | true | false,
//                default 'auto';
//                moduleSummaries: the "Module summaries (LLM)" setting, FR-079, default false;
//                userEntryPoints?: the repo's user entry points, FLOW-002 FR-167, default [];
//                securitySuppressions?: the repo's security suppression rules, SECF-008 FR-177,
//                [{ ruleId, path }], default [];
//                authorAliases?: the repo's author aliases, AUTHID-009 FR-228,
//                [{ authors: [{ name, email }], kind?, standalone? }], default [];
//                stages?: the repo's pipeline stage switches, PIPE-003 FR-189,
//                { [switchId]: boolean } from src/shared/pipeline/stageSwitches.js, default every switch on)
//                AI_RESPONSE { requestId, ok: true, reused, provider, model, guardLogId }
//                          | { requestId, ok: false, error }   (the answer to an AI_REQUEST)
// worker → main: PONG and the run/stage progress events (see src/worker/stageRunner.js
// for each event's fields), and
//                AI_REQUEST { requestId, kind: 'module_summary', runId, repoId, commitSha, modulePath }
//                (AIEXP-002: the AI enrichment stage asks main's AI service for one module
//                summary; main builds the prompt, picks the provider, runs the outbound guard
//                and stores the result. The worker holds no keys and builds no provider clients.)
export const WORKER_MSG = Object.freeze({
  PING: 'ping',
  PONG: 'pong',
  START_RUN: 'run:start',
  RUN_STARTED: 'run:started',
  RUN_COMPLETED: 'run:completed',
  RUN_FAILED: 'run:failed',
  STAGE_STARTED: 'stage:started',
  STAGE_PROGRESS: 'stage:progress',
  STAGE_COMPLETED: 'stage:completed',
  STAGE_SKIPPED: 'stage:skipped',
  STAGE_FAILED: 'stage:failed',
  AI_REQUEST: 'ai:request',
  AI_RESPONSE: 'ai:response',
});
