// Preload bridge. Must be CommonJS: sandboxed preloads cannot be ES modules.
// Exposes a narrow, read-only API (`window.insight`) to the renderer, plus
// window controls for the custom title bar. The renderer never sees
// ipcRenderer, Node or the filesystem (NFR-002): every call is an invoke on a
// named channel and main validates the arguments.
const { contextBridge, ipcRenderer, webUtils } = require('electron');

// Keep in sync with src/shared/ipcChannels.js (a sandboxed preload cannot import ESM).
// tests/unit/preload/preloadBridge.test.js fails if the two drift.
const IPC = {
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
};

/**
 * @typedef {{ ok: false, reason: string, message: string }} OpenError
 * @typedef {{ path: string, repoId: string, name: string, headSha: string, branch: string|null,
 *             committedAt: number|null, lastAnalysedAt: string|null }} RepoSummary
 * @typedef {{ runId: number, commitSha: string, status: string, startedAt: number,
 *             finishedAt: number|null, error: string|null }} RunSummary
 * @typedef {{ ok: true, status: 'ready'|'indexing', repo: RepoSummary, run: RunSummary|null } | OpenError} OpenResult
 * @typedef {{ path: string, repoId: string, displayName: string, lastAnalysedAt: string|null, lastOpenedAt: string }} RecentEntry
 * @typedef {RunSummary & { stages: Array<{ stage: string, status: string, startedAt: number|null,
 *             finishedAt: number|null, rowsWritten: number|null, error: string|null }> }} RunStatus
 * @typedef {{ type: string, runId: number|null, repoId: string|null, commitSha: string|null,
 *             stage?: string, label?: string, done?: number|null, total?: number|null, unit?: string|null,
 *             message?: string|null, rowsWritten?: number, durationMs?: number, reason?: string,
 *             error?: string, stages?: Array<object> }} RunEvent
 * @typedef {{ path: string, blobSha: string, language: string|null, lines: number, bytes: number,
 *             isBinary: boolean, isGenerated: boolean }} FileSummary
 * @typedef {{ type: 'dir', name: string, path: string, children: Array<TreeNode>, fileCount: number, lines: number, bytes: number }
 *         | (FileSummary & { type: 'file', name: string })} TreeNode
 *
 * @typedef {{ symbolId: number, name: string, qualifiedName: string|null, kind: string, path: string,
 *             startLine: number, endLine: number, lines: number, cyclomatic: number, cognitive: number,
 *             maxNesting: number, params: number, band: string, severity: 'info'|'warning'|'critical' }} FunctionMetrics
 * @typedef {{ commitSha: string, thresholds: { warn: number, critical: number },
 *             stats: { functions: number, files: number, medianCc: number, p90Cc: number, overWarn: number, overCritical: number },
 *             histogram: Array<{ label: string, min: number, max: number|null, functions: number }>,
 *             longTail: { threshold: number, functionsOver: number, excessTotal: number, topShare: number,
 *                         top: Array<{ symbolId: number, name: string, qualifiedName: string|null, path: string, cyclomatic: number, excess: number, share: number }>,
 *                         others: { functions: number, excess: number } },
 *             modules: Array<{ modulePath: string, functions: number, avgCc: number, maxCc: number, overWarn: number, overCritical: number }>,
 *             topFunctions: FunctionMetrics[] }} ComplexitySummary
 * @typedef {{ commitSha: string, path: string,
 *             file: { language: string|null, modulePath: string, lines: number, loc: number, functionCount: number,
 *                     complexitySum: number, complexityMax: number, complexityAvg: number, isTest: boolean } | null,
 *             functions: Array<Omit<FunctionMetrics, 'path'>> }} FileMetrics
 * @typedef {{ commitSha: string,
 *             lines: { total: number, code: number|null, comment: number|null, blank: number|null },
 *             linesByLanguage: Array<{ language: string|null, files: number, total: number, code: number, comment: number, blank: number }>,
 *             symbols: { functions: number, classes: number, methods: number, types: number, kinds: Record<string, number> },
 *             largestFunctions: Array<{ symbolId: number, name: string, qualifiedName: string|null, kind: string, path: string,
 *                                       startLine: number, endLine: number, lines: number, cyclomatic: number|null }>,
 *             languageUnits: Array<{ language: string|null, symbols: number, exports: number, kinds: Record<string, number> }> }} InventorySymbols
 *
 * @typedef {'churn_x_complexity'|'churn'|'complexity'|'code_age'|'ownership'|'bug_fixes'} HotspotMetric
 * @typedef {{ rank: number, path: string, modulePath: string, language: string|null, lines: number, loc: number,
 *             functionCount: number, complexitySum: number, complexityMax: number,
 *             churnCommits: number|null, churnLines: number|null, firstCommitAt: number|null, lastCommitAt: number|null,
 *             codeAgeDays: number|null, fixCommits: number|null,
 *             authorCount: number|null, busFactor: number|null, topOwnerName: string|null, topOwnerShare: number|null,
 *             isTest: boolean, isGenerated: boolean, reason: string|null,
 *             metrics: Record<HotspotMetric, number|null> }} HotspotFile
 * @typedef {{ commitSha: string, path: string, historyAvailable: boolean, blamed: boolean, lines: number|null,
 *             authorCount: number|null, busFactor: number|null,
 *             topOwner: { name: string, email: string, share: number } | null,
 *             authors: Array<{ name: string, email: string, linesOwned: number, share: number, commitCount: number }> }} FileOwnership
 * @typedef {{ commitSha: string, path: string, historyAvailable: boolean, blamed: boolean, lines: number|null,
 *             headCommittedAt: number|null, oldestAt: number|null, newestAt: number|null,
 *             ranges: Array<{ startLine: number, endLine: number, lineCount: number, sha: string,
 *                             authoredAt: number, authorName: string }> }} BlameStrip
 * @typedef {{ commitSha: string, metric: HotspotMetric, rankingSource: 'report_hotspot'|'computed',
 *             historyAvailable: boolean, headCommittedAt: number|null, includeTests: boolean,
 *             fixKeywords: string[], files: HotspotFile[] }} Hotspots
 * @typedef {{ commitSha: string, path: string, modulePath: string, language: string|null, lines: number, loc: number,
 *             functionCount: number, complexitySum: number, complexityMax: number, historyAvailable: boolean,
 *             headCommittedAt: number|null, churnCommits: number|null, churnLines: number|null,
 *             firstCommitAt: number|null, lastCommitAt: number|null, codeAgeDays: number|null,
 *             fixCommits: number|null, fixRatio: number|null,
 *             timeline: Array<{ weekStart: number, weekEnd: number, commits: number }> | null }} FileTimeline
 * @typedef {{ commitSha: string, path: string, historyAvailable: boolean,
 *             months: Array<{ month: string, commits: number }>,
 *             commits: Array<{ sha: string, subject: string, authorName: string, authoredAt: number, committedAt: number,
 *                              path: string, oldPath: string|null, changeType: string,
 *                              linesAdded: number|null, linesDeleted: number|null, isFix: boolean }> }} FileHistory
 * @typedef {{ commitSha: string, available: boolean, reason: 'shallow'|'git_error'|'not_analysed'|null,
 *             message: string|null, stageStatus: string|null }} HistoryStatus
 *
 * @typedef {{ commitSha: string, historyAvailable: boolean, headCommittedAt: number|null, windowDays: number,
 *             commits: number|null, commitsPrior: number|null, activeAuthors: number|null, totalAuthors: number|null,
 *             mergedPrs: { count: number, merges: number, prSubjects: number, estimate: true } | null,
 *             reverts: number|null, avgSize: { commits: number, added: number, deleted: number, lines: number } | null,
 *             offHours: { commits: number, share: number } | null }} CommitStats
 * @typedef {{ commitSha: string, historyAvailable: boolean, headCommittedAt: number|null,
 *             startDate: string|null, endDate: string|null, total: number, max: number,
 *             weeks: Array<{ weekStart: string, days: Array<{ date: string, commits: number|null }> }> }} CommitHeatmap
 * @typedef {{ commitSha: string, historyAvailable: boolean, headCommittedAt: number|null, windowDays: number,
 *             reverts: { count: number, windowDays: number, topFile: { path: string, reverts: number } | null,
 *                        commits: Array<{ sha: string, subject: string, authorName: string, committedAt: number, revertedSha: string|null }> } | null,
 *             reviewConcentration: { merges: number, windowDays: number, topShare: number,
 *                                    top: Array<{ name: string, merges: number, share: number }>,
 *                                    committers: Array<{ name: string, merges: number, share: number }> } | null }} CommitInsights
 * @typedef {{ sha: string, parentShas: string[], subject: string, authorName: string, authoredAt: number, committedAt: number,
 *             linesAdded: number, linesDeleted: number, filesChanged: number, isMerge: boolean, isRevert: boolean }} CommitListItem
 * @typedef {{ commitSha: string, historyAvailable: boolean, firstParent: boolean, offset: number, limit: number,
 *             total: number, hasMore: boolean, commits: CommitListItem[] }} CommitPage
 * @typedef {{ commitSha: string, sha: string, parentShas: string[], subject: string, body: string|null, message: string,
 *             authorName: string, authorEmail: string, authoredAt: number, committerName: string, committerEmail: string,
 *             committedAt: number, linesAdded: number, linesDeleted: number, isMerge: boolean, isRevert: boolean,
 *             notes: Array<{ kind: 'revert', revertedSha: string|null } | { kind: 'large_change', lines: number, threshold: number }
 *                         | { kind: 'hotspot_touched', paths: string[] }>,
 *             files: Array<{ path: string, oldPath: string|null, changeType: string, linesAdded: number|null,
 *                            linesDeleted: number|null, isHotspot: boolean }> }} CommitDetail
 *
 * @typedef {'green'|'yellow'|'red'|'neutral'} Tone
 * @typedef {{ key: string, label: string, status: 'analysed'|'not_analysed', score: number|null, weight: number|null,
 *             tone: Tone, detail: object|null }} SubScore
 * @typedef {{ commitSha: string, available: boolean, generatedAt: number|null, healthScore: number|null,
 *             tone: { tone: Tone, label: 'GOOD'|'FAIR'|'POOR'|null }, weightsVersion: string|null, provisional: boolean|null,
 *             summary: { files: number, loc: number, languages: Array<{ language: string, loc: number, share: number }>,
 *                        contributors: number, activeContributors: number, commits: number,
 *                        firstCommitAt: number|null, headCommittedAt: number|null, ageDays: number|null } | null,
 *             subscores: SubScore[] }} Overview
 * @typedef {{ commitSha: string, risks: Array<{ rank: number, category: string, severity: 'low'|'medium'|'high'|'critical',
 *             level: 'critical'|'warning'|'info', title: string, detail: string, targetKind: string, targetRef: string }> }} Risks
 * @typedef {{ commitSha: string, total: number,
 *             hotspots: Array<{ rank: number, path: string, modulePath: string, language: string|null, loc: number, score: number,
 *                               churnCommits: number, complexitySum: number, busFactor: number, topOwnerName: string|null, reason: string }>,
 *             treemap: Array<{ rank: number, path: string, modulePath: string, language: string|null, loc: number, score: number }> }} TopHotspots
 * @typedef {{ commitSha: string, score: number, tone: Tone, label: 'GOOD'|'FAIR'|'POOR'|null,
 *             weightsVersion: string, provisional: boolean }} HealthScore
 *
 * @typedef {{ path: string, fileCount: number, loc: number, fanIn: number, fanOut: number, instability: number|null,
 *             busFactor: number, cycleId: number|null }} ModuleStats
 * @typedef {{ commitSha: string|null, modules: ModuleStats[],
 *             edges: Array<{ from: string, to: string, importCount: number, inCycle: boolean, testOnly: boolean }>,
 *             cycles: Array<{ cycleId: number, moduleCount: number, edgeCount: number }>,
 *             unresolvedImports: { resolved: number|null, unresolved: number, total: number|null, share: number } | null }} ModuleGraph
 *           edges leave out test-only edges unless ModuleGraphOptions.includeTestOnly (epic 48 FR-237)
 * @typedef {{ includeTestOnly?: boolean }} ModuleGraphOptions  includeTestOnly default false
 * @typedef {{ path: string, importCount: number, inCycle: boolean, cycleId: number|null, testOnly: boolean,
 *             importPairs: Array<{ from: string, to: string, importCount: number }> }} ModuleNeighbour
 *           importPairs: up to 10 (from file, to file) imports behind a test-only edge; [] for a production edge
 * @typedef {{ commitSha: string|null, path: string, module: ModuleStats|null,
 *             imports: ModuleNeighbour[], importedBy: ModuleNeighbour[] }} ModuleDetail
 * @typedef {{ commitSha: string|null, path: string, modulePath: string|null, inCycle: boolean, cycleId: number|null,
 *             imports: Array<{ path: string, modulePath: string, importCount: number, inCycle: boolean }>,
 *             importers: Array<{ path: string, modulePath: string, importCount: number, inCycle: boolean }> }} FileDependencies
 * @typedef {{ commitSha: string|null, path: string,
 *             partners: Array<{ path: string, coCommits: number, support: number, confidence: number, hasImportEdge: boolean }> }} Cochange
 *
 * @typedef {{ patterns: string[], applied: string[]|null, excludedFiles: number|null, pending: boolean }} ExclusionsState
 *           saved patterns, the last completed run's applied list and excluded file count (null before one),
 *           and whether saved ≠ applied (re-analyse with repo.refresh)
 * @typedef {{ ok: true, patterns: string[], pending: boolean } | { ok: false, message: string }} SetExclusionsResult
 *
 * @typedef {object} InsightApi
 * @property {() => Promise<{ name: string, version: string }>} getAppInfo
 * @property {{ minimize: () => void, toggleMaximize: () => void, close: () => void }} window
 * @property {{ check: () => Promise<{ available: boolean, version: string|null, raw: string|null, message: string|null }> }} git
 * @property {{
 *   openDialog: () => Promise<OpenResult | { ok: false, reason: 'cancelled' }>,
 *   openPath: (folderPath: string) => Promise<OpenResult>,
 *   openDropped: (file: File) => Promise<OpenResult>,
 *   pathForFile: (file: File) => string,
 *   refresh: () => Promise<OpenResult>,
 *   reanalyse: () => Promise<(OpenResult & { incremental?: boolean }) | { ok: false, reason: 'busy', message: string }>,
 *   changeSummary: (repoId?: string) => Promise<ChangeSummary|null>,
 *   onHeadChanged: (cb: (event: HeadChangedEvent) => void) => () => void,
 *   takeLaunchOpen: () => Promise<OpenResult|null>,
 *   onLaunchOpen: (cb: () => void) => () => void,
 *   info: () => Promise<(RepoSummary & { analysedAt: number|null, fileCount: number, lastRun: RunSummary|null }) | null>,
 *   score: (repoId?: string) => Promise<HealthScore|null>,
 * }} repo
 * @property {{ list: () => Promise<RecentEntry[]>, remove: (repoId: string) => Promise<{ ok: boolean, message?: string, recents: RecentEntry[] }> }} recents
 * @property {{ list: (options?: { withStats?: boolean }) => Promise<object>, stats: (repoId: string) => Promise<object>, deleteData: (repoId: string) => Promise<{ ok: boolean, reason?: string, message?: string }>, forget: (repoId: string) => Promise<{ ok: boolean, reason?: string, message?: string }> }} databases
 * @property {{ status: () => Promise<RunStatus|null>, origin: () => Promise<object|null>, railsApps: () => Promise<object[]|null>, parseSummary: () => Promise<{ partialCFamilyFiles: number }|null>, onEvent: (cb: (event: RunEvent) => void) => () => void }} run
 * @property {{
 *   summary: (options?: { largestLimit?: number, folderDepth?: number, folderLimit?: number }) => Promise<object|null>,
 *   symbols: (options?: { largestLimit?: number }) => Promise<InventorySymbols|null>,
 * }} inventory
 * @property {{
 *   tree: () => Promise<{ commitSha: string, fileCount: number, children: TreeNode[] } | null>,
 *   content: (path: string) => Promise<(FileSummary & { content: string|null }) | null>,
 *   search: (query: string, limit?: number) => Promise<FileSummary[]>,
 *   metrics: (path: string) => Promise<FileMetrics|null>,
 *   history: (path: string) => Promise<FileHistory|null>,
 *   blame: (path: string) => Promise<BlameStrip|null>,
 *   dependencies: (path: string) => Promise<FileDependencies>,
 * }} files
 * @property {{
 *   summary: (options?: { metric?: HotspotMetric, limit?: number, since?: number, includeTests?: boolean }) => Promise<Hotspots|null>,
 *   fileTimeline: (path: string) => Promise<FileTimeline|null>,
 *   fileOwnership: (path: string, options?: { limit?: number }) => Promise<FileOwnership|null>,
 *   cochange: (path: string, options?: { limit?: number }) => Promise<Cochange>,
 * }} hotspots
 * @property {{
 *   moduleGraph: (options?: ModuleGraphOptions) => Promise<ModuleGraph>,
 *   module: (modulePath: string) => Promise<ModuleDetail>,
 * }} architecture
 * @property {{
 *   status: () => Promise<HistoryStatus|null>,
 *   stats: (options?: { tzOffsetMinutes?: number }) => Promise<CommitStats|null>,
 *   heatmap: (options?: { tzOffsetMinutes?: number }) => Promise<CommitHeatmap|null>,
 *   insights: () => Promise<CommitInsights|null>,
 *   commits: (options?: { offset?: number, limit?: number, firstParent?: boolean }) => Promise<CommitPage|null>,
 *   commit: (sha: string) => Promise<CommitDetail|null>,
 * }} history
 * @property {{
 *   summary: () => Promise<Overview|null>,
 *   risks: (options?: { limit?: number }) => Promise<Risks|null>,
 *   topHotspots: (options?: { limit?: number, treemapLimit?: number }) => Promise<TopHotspots|null>,
 * }} overview
 * @property {{ summary: (options?: { warn?: number, critical?: number, limit?: number, moduleLimit?: number, tailLimit?: number }) => Promise<ComplexitySummary|null> }} complexity
 * @property {{
 *   health: () => Promise<object|null>,
 *   risks: () => Promise<object|null>,
 *   complexity: (options?: { risingOnly?: boolean, limit?: number }) => Promise<object|null>,
 * }} trends  Trends versus the previous snapshot (epic 14 FR-089); the shapes are documented in src/main/queries/trendQueries.js
 * @property {{
 *   stats: () => Promise<object|null>,
 *   duplication: (options?: { limit?: number, minSimilarity?: number }) => Promise<object|null>,
 *   duplicationEvidence: (request: { clusterId: number, evidenceId?: number, maxTokens?: number, maxChars?: number }) => Promise<object|null>,
 *   deadCode: (options?: { limit?: number }) => Promise<object|null>,
 *   smells: (options?: { rule?: string|string[], language?: string|string[], limit?: number }) => Promise<object|null>,
 *   docsTodos: (options?: { limit?: number }) => Promise<object|null>,
 *   untested: (options?: { limit?: number }) => Promise<object|null>,
 * }} quality  Code Quality (epic 7); the shapes are documented in src/main/queries/qualityQueries.js
 * @property {{
 *   summary: () => Promise<object|null>,
 *   list: (options?: { filter?: 'all'|'vulnerable'|'major_behind'|'license_issues'|'deprecated'|'not_checked',
 *                      search?: string, limit?: number }) => Promise<object|null>,
 *   advisories: (target: { ecosystem: string, package: string, version: string }) => Promise<object|null>,
 *   usedIn: (target: { ecosystem: string, package: string }) => Promise<object|null>,
 * }} dependencies  Dependencies (epic 8); the shapes are documented in src/main/queries/dependencyQueries.js
 * @property {{
 *   list: (options?: { limit?: number }) => Promise<object|null>,
 *   fileLines: (path: string) => Promise<object|null>,
 * }} secrets  Secret findings (epic 9), masked previews only; the shapes are documented in src/main/queries/secretQueries.js
 * @property {{
 *   stats: () => Promise<object|null>,
 *   findings: (options?: { severity?: string|string[], confidence?: string|string[], cwe?: string|string[],
 *                          language?: string|string[], rule?: string|string[], suppressed?: boolean|'all',
 *                          limit?: number }) => Promise<object|null>,
 *   finding: (id: number) => Promise<object|null>,
 *   fileLines: (path: string) => Promise<object|null>,
 * }} security  Security findings (epic 29); the shapes are documented in src/main/queries/securityQueries.js
 * @property {{
 *   stats: (options?: { includeAudit?: boolean }) => Promise<object|null>,
 *   findings: (options?: { includeAudit?: boolean, limit?: number }) => Promise<object|null>,
 *   groups: (options?: { includeAudit?: boolean }) => Promise<object|null>,
 *   dismiss: (fingerprint: string, reason: 'not_a_problem'|'intended') => Promise<object|null>,
 *   restore: (fingerprint: string) => Promise<{ fingerprint: string, restored: boolean }|null>,
 *   dismissals: () => Promise<object[]|null>,
 *   ruleHealth: () => Promise<object|null>,
 * }} antipatterns  Anti-pattern findings (epic 41); the shapes are documented in src/main/queries/antipatternQueries.js
 *   and, for dismissals, src/main/queries/antipatternDismissals.js, and for rule health,
 *   src/main/queries/antipatternRuleHealth.js
 * @property {{
 *   thresholds: () => Promise<'10/20'|'15/30'>,
 *   setThresholds: (preset: '10/20'|'15/30') => Promise<'10/20'|'15/30'>,
 *   exclusions: () => Promise<ExclusionsState|null>,
 *   setExclusions: (patterns: string[]) => Promise<SetExclusionsResult>,
 *   ownershipRisks: () => Promise<'auto'|boolean|null>,
 *   setOwnershipRisks: (value: 'auto'|boolean) => Promise<{ ok: true, setting: 'auto'|boolean } | { ok: false, message: string }>,
 *   authorAliases: () => Promise<{ aliases: object[] }|null>,
 *   setAuthorAliases: (aliases: object[]) => Promise<{ ok: true, aliases: object[], pending: true } | { ok: false, message: string }>,
 *   authorIdentities: () => Promise<{ aliases: object[], identities: object[], suggestions: object[] }|null>,
 *   toolScopes: () => Promise<{ metrics: true, raw: boolean, source: boolean, ai: boolean }>,
 *   setToolScopes: (patch: { raw?: boolean, source?: boolean, ai?: boolean }) => Promise<{ ok: true, scopes: object } | { ok: false, message: string }>,
 *   analysisStages: () => Promise<Record<string, boolean>|null>,
 *   setAnalysisStages: (patch: Record<string, boolean>) => Promise<{ ok: true, switches: Record<string, boolean> } | { ok: false, message: string }>,
 *   repoPreferences: (repoId: string) => Promise<object|null>,
 *   setRepoPreferences: (repoId: string, patch: object) => Promise<{ ok: true, preferences: object } | { ok: false, message: string }>,
 *   currentRepoPreferences: () => Promise<object|null>,
 *   helpPanel: () => Promise<{ open: boolean, width: number }>,
 *   setHelpPanel: (patch: { open?: boolean, width?: number }) => Promise<{ open: boolean, width: number }>,
 *   onlineLookups: () => Promise<boolean>,
 *   setOnlineLookups: (enabled: boolean) => Promise<boolean>,
 *   secretScan: () => Promise<boolean>,
 *   setSecretScan: (enabled: boolean) => Promise<boolean>,
 *   moduleSummaries: () => Promise<boolean>,
 *   setModuleSummaries: (enabled: boolean) => Promise<boolean | { ok: false, code: string, message: string }>,
 *   autoReanalyse: () => Promise<boolean>,
 *   setAutoReanalyse: (enabled: boolean) => Promise<boolean>,
 *   historyRange: () => Promise<'all'|'24'|'12'|'6'|'3'>,
 *   setHistoryRange: (range: 'all'|'24'|'12'|'6'|'3') => Promise<string>,
 *   semanticSearch: () => Promise<boolean>,
 *   setSemanticSearch: (enabled: boolean) => Promise<boolean | { ok: false, code: string, message: string }>,
 *   retrievalMode: () => Promise<RetrievalMode|null>,
 *   setRetrievalMode: (mode: RetrievalMode|null) => Promise<RetrievalMode|null | { ok: false, code: string, message: string }>,
 *   showAuditFindings: () => Promise<boolean>,
 *   setShowAuditFindings: (enabled: boolean) => Promise<boolean>,
 * }} settings
 * @property {{
 *   get: () => Promise<{ enabled: boolean, scopes: { metrics: true, raw: boolean, source: boolean, ai: boolean } }>,
 *   set: (patch: { enabled?: boolean, scopes?: { raw?: boolean, source?: boolean, ai?: boolean } }) => Promise<{ ok: true, enabled: boolean, scopes: object } | { ok: false, message: string }>,
 *   snippets: () => Promise<object|null>,
 *   recentCalls: () => Promise<{ entries: object[], limit: number }>,
 *   tools: () => Promise<{ tools: Array<{ name: string, description: string, scope: string, rowCap: number, inputSchema: object }> }>,
 * }} toolAccess  Settings > AI tool access (epic 36 TOOLS-005); shapes in src/shared/ipcChannels.js
 * @property {{
 *   list: () => Promise<ModelList>,
 *   download: (modelId: string) => Promise<{ ok: boolean, modelId: string|null, started?: boolean, code?: string, message?: string }>,
 *   cancel: (modelId: string) => Promise<boolean>,
 *   delete: (modelId: string) => Promise<{ ok: boolean, modelId: string|null, code?: string, message?: string }>,
 *   select: (modelId: string) => Promise<{ ok: boolean, activeModelId?: string, code?: string, message?: string }>,
 *   onDownloadEvent: (callback: (event: ModelDownloadEvent) => void) => () => void,
 * }} models  Local models (epic 10 FR-061): by registry id only, never a URL
 * @property {{
 *   settings: () => Promise<ProviderSettings>,
 *   setSettings: (patch: { activeProvider?: 'embedded'|'ollama'|'openrouter'|'direct', ollama?: { endpoint?: string, model?: string },
 *                          cpuOnly?: boolean, openRouter?: { model?: string, routing?: object, allowedProviders?: string[] },
 *                          direct?: { provider?: 'anthropic'|'openai', model?: string, askBeforeEachRequest?: boolean } })
 *     => Promise<{ ok: true, settings: ProviderSettings } | { ok: false, code: string, message: string }>,
 *   test: (candidate?: { endpoint?: string, model?: string }) => Promise<object>,
 *   runtimeStatus: () => Promise<object>,
 *   keyStatus: () => Promise<KeyStatus>,
 *   setKey: (provider: 'openrouter'|'anthropic'|'openai', key: string) => Promise<{ ok: true, keys: KeyStatus } | { ok: false, code: string, message: string }>,
 *   removeKey: (provider: 'openrouter'|'anthropic'|'openai') => Promise<{ ok: true, keys: KeyStatus } | { ok: false, code: string, message: string }>,
 *   openRouterModels: () => Promise<{ ok: true, models: OpenRouterModel[] } | { ok: false, code: string, message: string }>,
 *   privacyMode: () => Promise<PrivacyMode>,
 *   onPrivacyMode: (callback: (mode: PrivacyMode) => void) => () => void,
 * }} providers  AI providers (epic 10 FR-067, FR-098, FR-099; epic 11 FR-068..FR-070, FR-075). Keys go in, booleans come out (NFR-020)
 * @property {{
 *   context: (descriptor: { screen: string, selection?: string|null, tab?: string|null, filters?: Record<string, string|number|boolean|null> })
 *     => Promise<{ screen: string|null, text: string, facts: object, truncated: boolean }>,
 *   ask: (request: { screen: string, question: string, descriptor?: object })
 *     => Promise<{ ok: true, requestId: string, screen: string } | { ok: true, handoff: { target: 'ask', question: string, message: string } }
 *                | { ok: false, code: 'bad_request'|'no-provider'|'no_repo'|'busy', message: string }>,
 *   cancel: (requestId: string) => Promise<boolean>,
 *   onEvent: (callback: (event: object) => void) => () => void,
 * }} help  In-app help (epic 21 HELP-007, HELP-008): the bounded screen summary (sends nothing) and the help chatbot
 * @property {{
 *   list: () => Promise<Array<{ id: string, title: string, flow: string, usedBy: string[], description: string,
 *     viewOnly: boolean, customised: boolean, defaultChanged: boolean }>>,
 *   get: (id: string) => Promise<object|null>,
 *   save: (payload: { id: string, parts: Record<string, string> }) => Promise<{ ok: true, prompt: object } | { ok: false, code: string, message: string }>,
 *   reset: (id: string, part?: string) => Promise<{ ok: true, prompt: object } | { ok: false, code: string, message: string }>,
 * }} prompts  Prompts (epic 25 FR-159, FR-160): every AI prompt in full; the shapes are documented in src/main/ai/prompts/promptsIpc.js
 * @property {{ openExternal: (url: string) => Promise<{ ok: true, url: string } | { ok: false, code: string, message: string }> }} shell
 *           External links (epic 28 MDPRV-002, FR-172): http, https and mailto only; anything else is rejected
 * @property {{ onCommand: (callback: (dir: 'back'|'forward') => void) => () => void }} nav
 *           Back / Forward app-commands (mouse side buttons) forwarded by main (epic 23 NAV-002)
 * @property {{
 *   settings: () => Promise<GuardSettings>,
 *   setSettings: (patch: Partial<GuardSettings>) => Promise<{ ok: true, settings: GuardSettings } | { ok: false, code: string, message: string }>,
 *   onDecision: (callback: (event: GuardDecisionEvent) => void) => () => void,
 *   respond: (requestId: string, choice: 'send_redacted'|'send_anyway'|'cancel') => Promise<boolean>,
 *   log: (options?: { offset?: number, limit?: number }) => Promise<GuardLogPage|null>,
 *   logEntry: (id: number) => Promise<(GuardLogEntry & { findings: object[], sentText: string|null })|null>,
 *   logIdForAnswer: (answerId: number) => Promise<number|null>,
 *   llmSettings: () => Promise<LlmGuardSettings>,
 *   setLlmSettings: (patch: { llmTierEnabled?: boolean, llmTierAction?: 'off'|'warn'|'redact'|'block',
 *                             llmTierProvider?: 'embedded'|'ollama'|null, llmTierModel?: string|null })
 *     => Promise<{ ok: true, settings: LlmGuardSettings } | { ok: false, code: string, message: string }>,
 *   llmLatency: () => Promise<{ latencyMs: number|null }>,
 * }} guard  The outbound guard (epic 11 FR-071..FR-074): settings, decisions and "What was sent";
 *           the optional local-LLM tier (epic 13 FR-085, FR-086)
 * @property {{
 *   detect: (options?: { refresh?: boolean }) => Promise<{ ok: true, clis: DetectedCli[], detectedAt: number } | CliFailure>,
 *   settings: () => Promise<CliSettings>,
 *   select: (id: CliId) => Promise<{ ok: true, settings: CliSettings } | CliFailure>,
 *   setTemplate: (request: { id: CliId, args: string[], bypass?: boolean }) => Promise<{ ok: true, settings: CliSettings } | CliFailure>,
 *   resetTemplate: (request: { id: CliId, bypass?: boolean }) => Promise<{ ok: true, settings: CliSettings } | CliFailure>,
 *   bypass: () => Promise<{ bypass: boolean }>,
 *   setBypass: (enabled: boolean) => Promise<{ ok: true, bypass: boolean } | CliFailure>,
 *   test: (id?: CliId) => Promise<{ ok: true, provider: string, model: string, text: string, durationMs: number } | CliFailure>,
 * }} cli  Local CLI providers (epic 13 FR-082..FR-084). Activate one with providers.setSettings({ activeProvider: 'cli:<name>' })
 * @property {{
 *   get: (request: { kind: ExplanationKind, target?: string }) => Promise<{ ok: true, explanation: Explanation|null } | AiFailure>,
 *   generate: (request: { kind: ExplanationKind, target?: string, regenerate?: boolean })
 *     => Promise<{ ok: true, explanation: Explanation } | AiFailure>,
 * }} explanations  AI explanations (epic 12 FR-076..FR-078, FR-081)
 * @property {{
 *   get: (modulePath: string) => Promise<{ ok: true, summary: ModuleSummary|null } | AiFailure>,
 *   regenerate: (modulePath: string) => Promise<{ ok: true, summary: ModuleSummary } | AiFailure>,
 *   estimate: () => Promise<{ commitSha: string|null, modules: number, cached: number, toSummarise: number,
 *                             estimatedPromptTokens: number, estimatedOutputTokens: number }>,
 * }} moduleSummaries  Module summaries (epic 12 FR-079, FR-080)
 * @property {{
 *   start: (request: { question: string, scope?: { path: string, mode?: 'restrict'|'boost' }, retrievalMode?: RetrievalMode,
 *                      investigate?: boolean })
 *     => Promise<{ ok: true, requestId: string, retrievalMode: RetrievalMode } | { ok: false, code: string, message: string }>,
 *   cancel: (requestId: string) => Promise<boolean>,
 *   history: (options?: { limit?: number }) => Promise<object[]|null>,
 *   onEvent: (callback: (event: AskEvent) => void) => () => void,
 *   retrievalModes: () => Promise<RetrievalModes>,
 *   again: (request: { answerId: number, retrievalMode: RetrievalMode })
 *     => Promise<{ ok: true, requestId: string, retrievalMode: RetrievalMode, sourceAnswerId: number } | { ok: false, code: string, message: string }>,
 *   investigateSupport: () => Promise<{ supported: boolean, reason: string|null }>,
 * }} ask  Ask the Codebase (epic 10 FR-063, FR-064; retrieval modes epic 16 FR-104); events go to the window that started the Ask
 */
/**
 * @typedef {'lexical'|'semantic'|'hybrid'} RetrievalMode
 * @typedef {{ repoOpen: boolean, semanticSearchEnabled: boolean,
 *             embeddingModel: { id: string, name: string, state: string } | null,
 *             modelDownloaded: boolean, vectorsPresent: boolean, savedDefaultMode: RetrievalMode|null,
 *             defaultMode: RetrievalMode,
 *             modes: Record<RetrievalMode, { available: boolean, reason: string|null }> }} RetrievalModes
 */
/**
 * @typedef {{ modelsDir: string, totalMemBytes: number|null, activeModelId: string,
 *             models: Array<{ id: string, name: string, sizeBytes: number, licence: string, minRamMb: number,
 *             contextLength: number, default: boolean, state: 'not_downloaded'|'downloading'|'ready'|'corrupt',
 *             downloadedBytes: number, active: boolean, recommended: boolean }> }} ModelList
 * @typedef {{ type: 'progress'|'done'|'cancelled'|'error', modelId: string, receivedBytes?: number,
 *             totalBytes?: number, state?: string, code?: string, message?: string }} ModelDownloadEvent
 * @typedef {{ activeProvider: 'embedded'|'ollama'|'openrouter'|'direct', badge: string,
 *             ollama: { endpoint: string, model: string, remote: boolean }, cpuOnly: boolean,
 *             openRouter?: { model: string, routing: { sort: ''|'price'|'throughput'|'latency', allowFallbacks: boolean,
 *                            dataCollection: 'allow'|'deny' }, allowedProviders: string[] },
 *             direct?: { provider: 'anthropic'|'openai', model: string, models: { anthropic: string, openai: string },
 *                        askBeforeEachRequest: boolean },
 *             keys?: KeyStatus }} ProviderSettings
 * @typedef {{ openrouter: boolean, anthropic: boolean, openai: boolean }} KeyStatus
 * @typedef {{ id: string, name: string, description: string, contextLength: number|null,
 *             pricing: { promptPerMillion: number|null, completionPerMillion: number|null } }} OpenRouterModel
 * @typedef {{ mode: 'local_embedded'|'local_ollama'|'openrouter'|'direct'|'remote_ollama', label: string, remote: boolean,
 *             provider: string, model: string|null }} PrivacyMode
 * @typedef {{ actions: { secrets: string, pii: string, denyList: string }, denyTerms: string[], denyPaths: string[],
 *             keepFullSentText: boolean }} GuardSettings
 * @typedef {{ type: 'request', requestId: string, askRequestId: string|null, provider: string, model: string|null,
 *             requestKind: string, decision: string, reason: string, askBeforeEachRequest: boolean,
 *             findings: Array<{ tier: string, rule: string, action: string, message: number, span: { start: number, end: number },
 *                               excerpt: string, context: { before: string, match: string, after: string } }>,
 *             redactedPreview: Array<{ role: string, content: string }>, payload: Array<{ role: string, content: string }>|null,
 *             choices: string[], timeoutMs: number }
 *         | { type: 'closed', requestId: string, choice: string, reason: 'answered'|'timeout'|'cancelled'|'window_closed' }} GuardDecisionEvent
 * @typedef {{ id: number, createdAt: number, provider: string, model: string|null, requestKind: string, payloadSha256: string,
 *             payloadBytes: number, action: string, findingCount: number,
 *             findingsByTier: { secret: number, pii: number, denyList: number }, hasSentText: boolean, answerId: number|null }} GuardLogEntry
 * @typedef {{ total: number, offset: number, limit: number, hasMore: boolean, entries: GuardLogEntry[] }} GuardLogPage
 * @typedef {{ llmTierEnabled: boolean, llmTierAction: 'off'|'warn'|'redact'|'block', llmTierProvider: 'embedded'|'ollama'|null,
 *             llmTierModel: string|null, llmTierLastLatencyMs: number|null }} LlmGuardSettings
 * @typedef {'cli:claude'|'cli:codex'|'cli:gemini'|'claude'|'codex'|'gemini'} CliId
 * @typedef {{ id: 'cli:claude'|'cli:codex'|'cli:gemini', cliId: string, displayName: string, installed: boolean,
 *             path: string|null, version: string|null, signedIn: true|'unknown', installCommand: string }} DetectedCli
 * @typedef {{ args: string[], defaultArgs: string[], isDefault: boolean, bypassArgs: string[], defaultBypassArgs: string[],
 *             bypassIsDefault: boolean }} CliTemplates
 * @typedef {{ selected: string, active: boolean, activeProvider: string, bypass: boolean, timeoutMs: number,
 *             templates: Record<string, CliTemplates> }} CliSettings
 * @typedef {{ ok: false, code: string, message: string, provider?: string }} CliFailure
 * @typedef {'hotspot'|'commit'|'activity'} ExplanationKind
 * @typedef {{ kind: ExplanationKind, target: string, bodyMd: string, provider: string, model: string, commitSha: string,
 *             createdAt: number, guardLogId: number|null, cached: boolean, files?: string[] }} Explanation
 * @typedef {{ modulePath: string, summaryMd: string, provider: string, model: string, commitSha: string,
 *             createdAt: number, guardLogId: number|null }} ModuleSummary
 * @typedef {{ ok: false, code: string, message: string, guardLogId?: number|null, providerCode?: string }} AiFailure
 * @typedef {{ critical: number, warning: number, info: number, total: number }} RiskCounts
 * @typedef {{ commitSha: string, analysedAt: number, hasTrend: boolean, previous: object|null, healthScore: number,
 *             healthDelta: number|null, newRisks: RiskCounts, resolvedRisks: RiskCounts, label: string|null }} ChangeSummary
 * @typedef {{ changed: true, repoId: string, previousSha: string, headSha: string, branch: string|null,
 *             committedAt: number|null, hasSnapshot: boolean, autoReanalyse: boolean, started: boolean }} HeadChangedEvent
 * @typedef {{ requestId: string, type: 'node'|'token'|'done'|'cancelled'|'error', node?: string, step?: string,
 *             attempt?: number, token?: string, result?: object, error?: { code: string, message: string } }} AskEvent
 */

/** Subscribes `callback` to a main → renderer push channel (payload only); returns an unsubscribe. */
function subscribe(channel, callback) {
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

/** @type {InsightApi} */
const api = {
  egress: {
    stats: () => ipcRenderer.invoke(IPC.EGRESS_STATS),
    destinations: (filters) => filters === undefined ? ipcRenderer.invoke(IPC.EGRESS_DESTINATIONS) : ipcRenderer.invoke(IPC.EGRESS_DESTINATIONS, filters),
    destination: (key) => ipcRenderer.invoke(IPC.EGRESS_DESTINATION, key),
    packages: () => ipcRenderer.invoke(IPC.EGRESS_PACKAGES),
    declared: () => ipcRenderer.invoke(IPC.EGRESS_DECLARED),
    allowlist: () => ipcRenderer.invoke(IPC.EGRESS_ALLOWLIST_GET),
    addExpected: (entry) => ipcRenderer.invoke(IPC.EGRESS_ALLOWLIST_ADD, entry),
    removeExpected: (entry) => ipcRenderer.invoke(IPC.EGRESS_ALLOWLIST_REMOVE, entry),
    // Phone-home audit (EGRS-008): preflight for the confirmation dialog, one run per repo, its events.
    audit: {
      preflight: () => ipcRenderer.invoke(IPC.EGRESS_AUDIT_PREFLIGHT),
      start: (request) => ipcRenderer.invoke(IPC.EGRESS_AUDIT_START, request ?? null),
      cancel: () => ipcRenderer.invoke(IPC.EGRESS_AUDIT_CANCEL),
      status: () => ipcRenderer.invoke(IPC.EGRESS_AUDIT_STATUS),
      latest: () => ipcRenderer.invoke(IPC.EGRESS_AUDIT_LATEST),
      onEvent: (callback) => subscribe(IPC.EGRESS_AUDIT_EVENT, callback),
    },
  },
  getAppInfo: () => ipcRenderer.invoke(IPC.APP_INFO),
  window: {
    minimize: () => ipcRenderer.send(IPC.WINDOW_MINIMIZE),
    toggleMaximize: () => ipcRenderer.send(IPC.WINDOW_TOGGLE_MAXIMIZE),
    close: () => ipcRenderer.send(IPC.WINDOW_CLOSE),
  },
  git: {
    check: () => ipcRenderer.invoke(IPC.GIT_CHECK),
  },
  repo: {
    openDialog: () => ipcRenderer.invoke(IPC.REPO_OPEN_DIALOG),
    openPath: (folderPath) => ipcRenderer.invoke(IPC.REPO_OPEN_PATH, folderPath),
    // Dropped File objects carry no usable path in a sandboxed renderer;
    // webUtils.getPathForFile is the supported way to resolve one.
    pathForFile: (file) => webUtils.getPathForFile(file),
    openDropped: (file) => ipcRenderer.invoke(IPC.REPO_OPEN_PATH, webUtils.getPathForFile(file)),
    refresh: () => ipcRenderer.invoke(IPC.REPO_REFRESH),
    // Incremental re-analysis (epic 14 FR-090); progress arrives on run.onEvent.
    reanalyse: () => ipcRenderer.invoke(IPC.REPO_REANALYSE),
    changeSummary: (repoId) => (repoId === undefined ? ipcRenderer.invoke(IPC.CHANGE_SUMMARY) : ipcRenderer.invoke(IPC.CHANGE_SUMMARY, repoId)),
    // HEAD moved while the app was in the background (epic 14 FR-091).
    onHeadChanged: (callback) => subscribe(IPC.HEAD_CHANGED_EVENT, callback),
    // A repository path from the command line (NPX-002): main opens it through openRepo and
    // returns the OpenResult (null when none is waiting); onLaunchOpen fires when one is waiting.
    takeLaunchOpen: () => ipcRenderer.invoke(IPC.APP_LAUNCH_OPEN),
    onLaunchOpen: (callback) => subscribe(IPC.APP_LAUNCH_OPEN_EVENT, callback),
    info: () => ipcRenderer.invoke(IPC.REPO_INFO),
    score: (repoId) => (repoId === undefined ? ipcRenderer.invoke(IPC.HEALTH_SCORE) : ipcRenderer.invoke(IPC.HEALTH_SCORE, repoId)),
  },
  recents: {
    list: () => ipcRenderer.invoke(IPC.RECENTS_LIST),
    remove: (repoId) => ipcRenderer.invoke(IPC.RECENTS_REMOVE, repoId),
  },
  // Settings → Databases (epic 37): list() returns folders and sizes at once and
  // stats(repoId) fills one row's statistics (DBTAB-001, read-only). Delete data
  // keeps the repo in recents with its settings; Forget also removes those (FR-205).
  databases: {
    list: (options) => ipcRenderer.invoke(IPC.DATABASES_LIST, options && typeof options === 'object' ? { withStats: options.withStats === true } : {}),
    stats: (repoId) => ipcRenderer.invoke(IPC.DATABASES_STATS, repoId),
    deleteData: (repoId) => ipcRenderer.invoke(IPC.DATABASES_DELETE_DATA, repoId),
    forget: (repoId) => ipcRenderer.invoke(IPC.DATABASES_FORGET, repoId),
  },
  run: {
    status: () => ipcRenderer.invoke(IPC.RUN_STATUS),
    // Origin notes (epic 32 PIPE-006): the open commit's run stage_switches, origin dates, index coverage.
    origin: () => ipcRenderer.invoke(IPC.RUN_ORIGIN),
    // Rails detection record (epic 31 §6, RAILS-009): the Indexing "Rails app detected at <root>" note.
    railsApps: () => ipcRenderer.invoke(IPC.RUN_RAILS_APPS),
    // Parse summary (epic 53 D2, CCPP-002): the Pipeline "n C/C++ files parsed partially (macros)" note.
    parseSummary: () => ipcRenderer.invoke(IPC.RUN_PARSE_SUMMARY),
    /** Subscribe to worker events; returns an unsubscribe function. */
    onEvent: (callback) => {
      const listener = (_event, payload) => callback(payload);
      ipcRenderer.on(IPC.RUN_EVENT, listener);
      return () => ipcRenderer.removeListener(IPC.RUN_EVENT, listener);
    },
  },
  inventory: {
    summary: (options) => (options === undefined ? ipcRenderer.invoke(IPC.INVENTORY) : ipcRenderer.invoke(IPC.INVENTORY, options)),
    symbols: (options) => (options === undefined ? ipcRenderer.invoke(IPC.INVENTORY_SYMBOLS) : ipcRenderer.invoke(IPC.INVENTORY_SYMBOLS, options)),
  },
  files: {
    tree: () => ipcRenderer.invoke(IPC.FILE_TREE),
    content: (filePath) => ipcRenderer.invoke(IPC.FILE_CONTENT, filePath),
    search: (query, limit) => (limit === undefined ? ipcRenderer.invoke(IPC.FILE_SEARCH, query) : ipcRenderer.invoke(IPC.FILE_SEARCH, query, limit)),
    metrics: (filePath) => ipcRenderer.invoke(IPC.FILE_METRICS, filePath),
    history: (filePath) => ipcRenderer.invoke(IPC.FILE_HISTORY, filePath),
    blame: (filePath) => ipcRenderer.invoke(IPC.BLAME_STRIP, filePath),
    dependencies: (filePath) => ipcRenderer.invoke(IPC.FILE_DEPENDENCIES, filePath),
  },
  hotspots: {
    summary: (options) => (options === undefined ? ipcRenderer.invoke(IPC.HOTSPOTS) : ipcRenderer.invoke(IPC.HOTSPOTS, options)),
    fileTimeline: (filePath) => ipcRenderer.invoke(IPC.FILE_TIMELINE, filePath),
    fileOwnership: (filePath, options) =>
      options === undefined ? ipcRenderer.invoke(IPC.FILE_OWNERSHIP, filePath) : ipcRenderer.invoke(IPC.FILE_OWNERSHIP, filePath, options),
    cochange: (filePath, options) =>
      options === undefined ? ipcRenderer.invoke(IPC.COCHANGE, filePath) : ipcRenderer.invoke(IPC.COCHANGE, filePath, options),
  },
  architecture: {
    moduleGraph: (options) => (options === undefined ? ipcRenderer.invoke(IPC.MODULE_GRAPH) : ipcRenderer.invoke(IPC.MODULE_GRAPH, options)),
    module: (modulePath) => ipcRenderer.invoke(IPC.MODULE_DETAIL, modulePath),
  },
  history: {
    status: () => ipcRenderer.invoke(IPC.HISTORY_STATUS),
    stats: (options) => (options === undefined ? ipcRenderer.invoke(IPC.HISTORY_STATS) : ipcRenderer.invoke(IPC.HISTORY_STATS, options)),
    heatmap: (options) => (options === undefined ? ipcRenderer.invoke(IPC.HISTORY_HEATMAP) : ipcRenderer.invoke(IPC.HISTORY_HEATMAP, options)),
    insights: () => ipcRenderer.invoke(IPC.HISTORY_INSIGHTS),
    commits: (options) => (options === undefined ? ipcRenderer.invoke(IPC.COMMIT_LIST) : ipcRenderer.invoke(IPC.COMMIT_LIST, options)),
    commit: (sha) => ipcRenderer.invoke(IPC.COMMIT_DETAIL, sha),
  },
  overview: {
    summary: () => ipcRenderer.invoke(IPC.OVERVIEW),
    risks: (options) => (options === undefined ? ipcRenderer.invoke(IPC.RISKS) : ipcRenderer.invoke(IPC.RISKS, options)),
    topHotspots: (options) =>
      options === undefined ? ipcRenderer.invoke(IPC.TOP_HOTSPOTS) : ipcRenderer.invoke(IPC.TOP_HOTSPOTS, options),
  },
  // Code Quality (epic 7 FR-047): read-only; options are passed only when given.
  quality: {
    stats: () => ipcRenderer.invoke(IPC.QUALITY_STATS),
    duplication: (options) =>
      options === undefined ? ipcRenderer.invoke(IPC.QUALITY_DUPLICATION) : ipcRenderer.invoke(IPC.QUALITY_DUPLICATION, options),
    duplicationEvidence: (request) => ipcRenderer.invoke(IPC.QUALITY_DUPLICATION_EVIDENCE, request),
    deadCode: (options) =>
      options === undefined ? ipcRenderer.invoke(IPC.QUALITY_DEAD_CODE) : ipcRenderer.invoke(IPC.QUALITY_DEAD_CODE, options),
    smells: (options) => (options === undefined ? ipcRenderer.invoke(IPC.QUALITY_SMELLS) : ipcRenderer.invoke(IPC.QUALITY_SMELLS, options)),
    docsTodos: (options) =>
      options === undefined ? ipcRenderer.invoke(IPC.QUALITY_DOCS_TODOS) : ipcRenderer.invoke(IPC.QUALITY_DOCS_TODOS, options),
    untested: (options) =>
      options === undefined ? ipcRenderer.invoke(IPC.QUALITY_UNTESTED) : ipcRenderer.invoke(IPC.QUALITY_UNTESTED, options),
  },
  // Dependencies (epic 8 FR-053): read-only; options are passed only when given.
  dependencies: {
    summary: () => ipcRenderer.invoke(IPC.DEPENDENCY_SUMMARY),
    list: (options) => (options === undefined ? ipcRenderer.invoke(IPC.DEPENDENCY_LIST) : ipcRenderer.invoke(IPC.DEPENDENCY_LIST, options)),
    advisories: (target) => ipcRenderer.invoke(IPC.DEPENDENCY_ADVISORIES, target),
    usedIn: (target) => ipcRenderer.invoke(IPC.DEPENDENCY_USED_IN, target),
  },
  // Secret findings (epic 9 FR-058 / FR-059): read-only, masked previews only.
  secrets: {
    list: (options) => (options === undefined ? ipcRenderer.invoke(IPC.SECRET_LIST) : ipcRenderer.invoke(IPC.SECRET_LIST, options)),
    fileLines: (filePath) => ipcRenderer.invoke(IPC.SECRET_FILE_LINES, filePath),
    // Dismissals (QFP-007): write only the per-repo database's user_ layer.
    dismiss: (fingerprint, reason) => ipcRenderer.invoke(IPC.SECRET_DISMISS, { fingerprint, reason }),
    restore: (fingerprint) => ipcRenderer.invoke(IPC.SECRET_RESTORE, fingerprint),
  },
  // Security findings (epic 29): read-only; options are passed only when given.
  security: {
    stats: () => ipcRenderer.invoke(IPC.SECURITY_STATS),
    findings: (options) =>
      options === undefined ? ipcRenderer.invoke(IPC.SECURITY_FINDINGS) : ipcRenderer.invoke(IPC.SECURITY_FINDINGS, options),
    finding: (id) => ipcRenderer.invoke(IPC.SECURITY_FINDING, id),
    fileLines: (filePath) => ipcRenderer.invoke(IPC.SECURITY_FILE_LINES, filePath),
  },
  // Anti-pattern findings (epic 41): read-only; options are passed only when given.
  antipatterns: {
    stats: (options) =>
      options === undefined ? ipcRenderer.invoke(IPC.ANTIPATTERN_STATS) : ipcRenderer.invoke(IPC.ANTIPATTERN_STATS, options),
    findings: (options) =>
      options === undefined ? ipcRenderer.invoke(IPC.ANTIPATTERN_FINDINGS) : ipcRenderer.invoke(IPC.ANTIPATTERN_FINDINGS, options),
    groups: (options) =>
      options === undefined ? ipcRenderer.invoke(IPC.ANTIPATTERN_GROUPS) : ipcRenderer.invoke(IPC.ANTIPATTERN_GROUPS, options),
    // Dismissals (XLAP-022): write only the per-repo database's user_ layer.
    dismiss: (fingerprint, reason) => ipcRenderer.invoke(IPC.ANTIPATTERN_DISMISS, { fingerprint, reason }),
    restore: (fingerprint) => ipcRenderer.invoke(IPC.ANTIPATTERN_RESTORE, fingerprint),
    dismissals: () => ipcRenderer.invoke(IPC.ANTIPATTERN_DISMISSALS),
    // Rule health (XLAP-024, FR-213): read-only, across the analysed snapshots.
    ruleHealth: () => ipcRenderer.invoke(IPC.ANTIPATTERN_RULE_HEALTH),
  },
  // Flow reach (epic 27 FR-168 / FR-169): read-only; plain objects.
  flow: {
    reach: (filePath) => ipcRenderer.invoke(IPC.FLOW_REACH, filePath),
    list: () => ipcRenderer.invoke(IPC.FLOW_REACH_LIST),
    entryPoints: () => ipcRenderer.invoke(IPC.FLOW_ENTRY_POINTS),
  },
  complexity: {
    summary: (options) => (options === undefined ? ipcRenderer.invoke(IPC.COMPLEXITY) : ipcRenderer.invoke(IPC.COMPLEXITY, options)),
  },
  // Computed diagrams (epic 17 FR-112, FR-118): read-only models for the
  // analysed commit. get(type, scope?, options?) always sends all three.
  // export({ format, fileName, data }) shows the save dialog in main and
  // writes the file; copy(text) is Copy Mermaid (FR-117).
  diagrams: {
    list: () => ipcRenderer.invoke(IPC.DIAGRAMS_LIST),
    get: (type, scope, options) => ipcRenderer.invoke(IPC.DIAGRAMS_GET, type, scope ?? null, options ?? null),
    export: (request) => ipcRenderer.invoke(IPC.DIAGRAMS_EXPORT, request),
    copy: (text) => ipcRenderer.invoke(IPC.DIAGRAMS_COPY, text),
    // AI-assisted diagrams (epic 18), like Ask: generateAi(kind, scope?, options?)
    // resolves with a request id; node / token / done / cancelled / error /
    // unavailable events follow on onAiEvent. getAi reads the latest stored result; no AI request.
    generateAi: (kind, scope, options) => ipcRenderer.invoke(IPC.DIAGRAMS_GENERATE_AI, kind, scope ?? null, options ?? null),
    cancelAi: (requestId) => ipcRenderer.invoke(IPC.DIAGRAMS_CANCEL_AI, requestId),
    getAi: (kind, scope, options) => ipcRenderer.invoke(IPC.DIAGRAMS_GET_AI, kind, scope ?? null, options ?? null),
    onAiEvent: (callback) => subscribe(IPC.DIAGRAMS_AI_EVENT, callback),
  },
  // Trends versus the previous snapshot (epic 14 FR-089): read-only.
  trends: {
    health: () => ipcRenderer.invoke(IPC.TREND_HEALTH),
    risks: () => ipcRenderer.invoke(IPC.TREND_RISKS),
    complexity: (options) =>
      options === undefined ? ipcRenderer.invoke(IPC.TREND_COMPLEXITY) : ipcRenderer.invoke(IPC.TREND_COMPLEXITY, options),
  },
  settings: {
    thresholds: () => ipcRenderer.invoke(IPC.SETTINGS_THRESHOLDS_GET),
    setThresholds: (preset) => ipcRenderer.invoke(IPC.SETTINGS_THRESHOLDS_SET, preset),
    // Saving never starts a run; re-analysis is repo.refresh (epic 15 FR-095).
    exclusions: () => ipcRenderer.invoke(IPC.SETTINGS_EXCLUSIONS_GET),
    setExclusions: (patterns) => ipcRenderer.invoke(IPC.SETTINGS_EXCLUSIONS_SET, patterns),
    // Single-owner risks for the open repo (epic 5 FR-150): 'auto' | true | false; applies from the next run.
    ownershipRisks: () => ipcRenderer.invoke(IPC.SETTINGS_OWNERSHIP_RISKS_GET),
    setOwnershipRisks: (value) => ipcRenderer.invoke(IPC.SETTINGS_OWNERSHIP_RISKS_SET, value),
    // AI tool access scopes (epic 36 TOOLS-002), app-wide: { metrics: true, raw, source, ai }; SET is a partial patch.
    toolScopes: () => ipcRenderer.invoke(IPC.SETTINGS_TOOL_SCOPES_GET),
    setToolScopes: (patch) => ipcRenderer.invoke(IPC.SETTINGS_TOOL_SCOPES_SET, patch),
    // Pipeline stage switches for the open repo (epic 32 FR-189): { [switchId]: boolean }; applies from the next run.
    analysisStages: () => ipcRenderer.invoke(IPC.SETTINGS_ANALYSIS_STAGES_GET),
    setAnalysisStages: (patch) => ipcRenderer.invoke(IPC.SETTINGS_ANALYSIS_STAGES_SET, patch),
    // Per-repo preferences (epic 33): title bar colour and the Analysis options; SET is a partial patch.
    repoPreferences: (repoId) => ipcRenderer.invoke(IPC.SETTINGS_REPO_PREFERENCES_GET, repoId),
    setRepoPreferences: (repoId, patch) => ipcRenderer.invoke(IPC.SETTINGS_REPO_PREFERENCES_SET, repoId, patch),
    currentRepoPreferences: () => ipcRenderer.invoke(IPC.SETTINGS_REPO_PREFERENCES_CURRENT),
    // User entry points for the open repo (epic 27 FR-167): file paths or path#symbol; applies from the next run.
    entryPoints: () => ipcRenderer.invoke(IPC.SETTINGS_ENTRY_POINTS_GET),
    setEntryPoints: (entries) => ipcRenderer.invoke(IPC.SETTINGS_ENTRY_POINTS_SET, entries),
    // Security suppression rules for the open repo (epic 29 FR-177): { ruleId, path }; applies from the next run.
    securitySuppressions: () => ipcRenderer.invoke(IPC.SETTINGS_SECURITY_SUPPRESSIONS_LIST),
    addSecuritySuppression: (rule) => ipcRenderer.invoke(IPC.SETTINGS_SECURITY_SUPPRESSIONS_ADD, rule),
    removeSecuritySuppression: (rule) => ipcRenderer.invoke(IPC.SETTINGS_SECURITY_SUPPRESSIONS_REMOVE, rule),
    // Author aliases for the open repo (epic 46 FR-228): merges, splits and kind overrides; applies from the next run.
    authorAliases: () => ipcRenderer.invoke(IPC.SETTINGS_AUTHOR_ALIASES_GET),
    setAuthorAliases: (aliases) => ipcRenderer.invoke(IPC.SETTINGS_AUTHOR_ALIASES_SET, aliases),
    // The Contributors section data: identities, members, kinds, commit counts, merge rules and suggestions.
    authorIdentities: () => ipcRenderer.invoke(IPC.SETTINGS_AUTHOR_IDENTITIES),
    // The help panel's open state and width (epic 21 FR-144), app-wide.
    helpPanel: () => ipcRenderer.invoke(IPC.SETTINGS_HELP_PANEL_GET),
    setHelpPanel: (patch) => ipcRenderer.invoke(IPC.SETTINGS_HELP_PANEL_SET, patch),
    // Online dependency lookups (epic 8 FR-054); applies from the next run.
    onlineLookups: () => ipcRenderer.invoke(IPC.SETTINGS_ONLINE_LOOKUPS_GET),
    setOnlineLookups: (enabled) => ipcRenderer.invoke(IPC.SETTINGS_ONLINE_LOOKUPS_SET, enabled),
    // Secret scan (epic 9 FR-060); applies from the next run.
    secretScan: () => ipcRenderer.invoke(IPC.SETTINGS_SECRET_SCAN_GET),
    setSecretScan: (enabled) => ipcRenderer.invoke(IPC.SETTINGS_SECRET_SCAN_SET, enabled),
    // Module summaries (LLM) (epic 12 FR-079); applies from the next run.
    moduleSummaries: () => ipcRenderer.invoke(IPC.SETTINGS_MODULE_SUMMARIES_GET),
    setModuleSummaries: (enabled) => ipcRenderer.invoke(IPC.SETTINGS_MODULE_SUMMARIES_SET, enabled),
    // Auto re-analyse on branch switch (epic 14 FR-091); off by default.
    autoReanalyse: () => ipcRenderer.invoke(IPC.SETTINGS_AUTO_REANALYSE_GET),
    setAutoReanalyse: (enabled) => ipcRenderer.invoke(IPC.SETTINGS_AUTO_REANALYSE_SET, enabled),
    // Settings → Analysis git history range (epic 14 FR-092); applies from the next run.
    historyRange: () => ipcRenderer.invoke(IPC.SETTINGS_HISTORY_RANGE_GET),
    setHistoryRange: (range) => ipcRenderer.invoke(IPC.SETTINGS_HISTORY_RANGE_SET, range),
    // Settings → Analysis → Semantic search (epic 16 FR-100): the switch and the
    // default retrieval mode (null = automatic). The model is on `models`.
    semanticSearch: () => ipcRenderer.invoke(IPC.SETTINGS_SEMANTIC_SEARCH_GET),
    setSemanticSearch: (enabled) => ipcRenderer.invoke(IPC.SETTINGS_SEMANTIC_SEARCH_SET, enabled),
    retrievalMode: () => ipcRenderer.invoke(IPC.SETTINGS_RETRIEVAL_MODE_GET),
    setRetrievalMode: (mode) => ipcRenderer.invoke(IPC.SETTINGS_RETRIEVAL_MODE_SET, mode),
    // Developer setting (epic 41 FR-213, XLAP-024): show `audit` anti-pattern findings, marked unverified.
    showAuditFindings: () => ipcRenderer.invoke(IPC.SETTINGS_SHOW_AUDIT_FINDINGS_GET),
    setShowAuditFindings: (enabled) => ipcRenderer.invoke(IPC.SETTINGS_SHOW_AUDIT_FINDINGS_SET, enabled),
  },
  // Settings > AI tool access (epic 36 TOOLS-005), app-wide: the on/off switch
  // (off by default) and scopes, the external agent setup for the open repo,
  // and the last 50 calls of the local MCP call log.
  toolAccess: {
    get: () => ipcRenderer.invoke(IPC.TOOL_ACCESS_GET),
    set: (patch) => ipcRenderer.invoke(IPC.TOOL_ACCESS_SET, patch),
    snippets: () => ipcRenderer.invoke(IPC.TOOL_ACCESS_SNIPPETS),
    recentCalls: () => ipcRenderer.invoke(IPC.TOOL_ACCESS_RECENT_CALLS),
    tools: () => ipcRenderer.invoke(IPC.TOOL_ACCESS_TOOLS),
  },
  // Local models (epic 10 FR-061). Download by registry id; progress arrives
  // on onDownloadEvent, in the window that asked.
  models: {
    list: () => ipcRenderer.invoke(IPC.MODELS_LIST),
    download: (modelId) => ipcRenderer.invoke(IPC.MODEL_DOWNLOAD, modelId),
    cancel: (modelId) => ipcRenderer.invoke(IPC.MODEL_DOWNLOAD_CANCEL, modelId),
    delete: (modelId) => ipcRenderer.invoke(IPC.MODEL_DELETE, modelId),
    select: (modelId) => ipcRenderer.invoke(IPC.MODEL_SELECT, modelId),
    onDownloadEvent: (callback) => subscribe(IPC.MODEL_DOWNLOAD_EVENT, callback),
  },
  // The local AI runtime, node-llama-cpp (epic 44 NPX-005): its status, and
  // the on-demand install into <userData>/runtime with npm's output on
  // onInstallEvent, in the window that asked.
  localRuntime: {
    status: () => ipcRenderer.invoke(IPC.LOCAL_RUNTIME_STATUS),
    install: () => ipcRenderer.invoke(IPC.LOCAL_RUNTIME_INSTALL),
    cancel: () => ipcRenderer.invoke(IPC.LOCAL_RUNTIME_INSTALL_CANCEL),
    onInstallEvent: (callback) => subscribe(IPC.LOCAL_RUNTIME_INSTALL_EVENT, callback),
  },
  // AI providers (epic 10 FR-067, FR-098, FR-099).
  providers: {
    settings: () => ipcRenderer.invoke(IPC.PROVIDER_SETTINGS_GET),
    setSettings: (patch) => ipcRenderer.invoke(IPC.PROVIDER_SETTINGS_SET, patch),
    test: (candidate) => (candidate === undefined ? ipcRenderer.invoke(IPC.PROVIDER_TEST) : ipcRenderer.invoke(IPC.PROVIDER_TEST, candidate)),
    runtimeStatus: () => ipcRenderer.invoke(IPC.PROVIDER_RUNTIME_STATUS),
    // Remote providers (epic 11 FR-068..FR-070, FR-075). The key goes to main
    // and is never read back: every answer is "set / not set" (NFR-020).
    keyStatus: () => ipcRenderer.invoke(IPC.PROVIDER_KEY_STATUS),
    setKey: (provider, key) => ipcRenderer.invoke(IPC.PROVIDER_KEY_SET, provider, key),
    removeKey: (provider) => ipcRenderer.invoke(IPC.PROVIDER_KEY_REMOVE, provider),
    openRouterModels: () => ipcRenderer.invoke(IPC.PROVIDER_OPENROUTER_MODELS),
    privacyMode: () => ipcRenderer.invoke(IPC.PRIVACY_MODE_GET),
    onPrivacyMode: (callback) => subscribe(IPC.PRIVACY_MODE_EVENT, callback),
  },
  // The outbound guard (epic 11 FR-071..FR-074): settings, the warn / "ask
  // before each request" decisions, and the "What was sent" log.
  guard: {
    settings: () => ipcRenderer.invoke(IPC.GUARD_SETTINGS_GET),
    setSettings: (patch) => ipcRenderer.invoke(IPC.GUARD_SETTINGS_SET, patch),
    onDecision: (callback) => subscribe(IPC.GUARD_DECISION_EVENT, callback),
    respond: (requestId, choice) => ipcRenderer.invoke(IPC.GUARD_DECISION_RESPOND, requestId, choice),
    log: (options) => (options === undefined ? ipcRenderer.invoke(IPC.GUARD_LOG_LIST) : ipcRenderer.invoke(IPC.GUARD_LOG_LIST, options)),
    logEntry: (id) => ipcRenderer.invoke(IPC.GUARD_LOG_ENTRY, id),
    logIdForAnswer: (answerId) => ipcRenderer.invoke(IPC.GUARD_LOG_FOR_ANSWER, answerId),
    // The optional local-LLM guard tier (epic 13 FR-085, FR-086).
    llmSettings: () => ipcRenderer.invoke(IPC.LLM_GUARD_SETTINGS_GET),
    setLlmSettings: (patch) => ipcRenderer.invoke(IPC.LLM_GUARD_SETTINGS_SET, patch),
    llmLatency: () => ipcRenderer.invoke(IPC.LLM_GUARD_LATENCY_GET),
  },
  // Local CLI providers (epic 13 FR-082..FR-084): detection, the selected CLI,
  // the command templates (argument arrays), the bypass setting and a test run
  // with guardrails on. Activating one is providers.setSettings.
  cli: {
    detect: (options) => (options === undefined ? ipcRenderer.invoke(IPC.CLI_DETECT) : ipcRenderer.invoke(IPC.CLI_DETECT, options)),
    settings: () => ipcRenderer.invoke(IPC.CLI_SETTINGS_GET),
    select: (id) => ipcRenderer.invoke(IPC.CLI_SELECT, id),
    setTemplate: (request) => ipcRenderer.invoke(IPC.CLI_TEMPLATE_SET, request),
    resetTemplate: (request) => ipcRenderer.invoke(IPC.CLI_TEMPLATE_RESET, request),
    bypass: () => ipcRenderer.invoke(IPC.CLI_BYPASS_GET),
    setBypass: (enabled) => ipcRenderer.invoke(IPC.CLI_BYPASS_SET, enabled),
    test: (id) => (id === undefined ? ipcRenderer.invoke(IPC.CLI_TEST) : ipcRenderer.invoke(IPC.CLI_TEST, id)),
  },
  // AI explanations (epic 12 FR-076..FR-078, FR-081): get reads the cache only;
  // generate returns the cached one unless regenerate. Failures resolve to
  // { ok: false, code, message }, never a rejection.
  explanations: {
    get: (request) => ipcRenderer.invoke(IPC.EXPLANATION_GET, request),
    generate: (request) => ipcRenderer.invoke(IPC.EXPLANATION_GENERATE, request),
  },
  // Module summaries (epic 12 FR-079, FR-080), for the open repo's commit.
  moduleSummaries: {
    get: (modulePath) => ipcRenderer.invoke(IPC.MODULE_SUMMARY_GET, modulePath),
    regenerate: (modulePath) => ipcRenderer.invoke(IPC.MODULE_SUMMARY_REGENERATE, modulePath),
    estimate: () => ipcRenderer.invoke(IPC.MODULE_SUMMARY_ESTIMATE),
  },
  // Ask the Codebase (epic 10 FR-063, FR-064). start resolves with a request
  // id; node / token / done / cancelled / error events follow on onEvent.
  ask: {
    start: (request) => ipcRenderer.invoke(IPC.ASK_START, request),
    cancel: (requestId) => ipcRenderer.invoke(IPC.ASK_CANCEL, requestId),
    history: (options) => (options === undefined ? ipcRenderer.invoke(IPC.ASK_HISTORY) : ipcRenderer.invoke(IPC.ASK_HISTORY, options)),
    onEvent: (callback) => subscribe(IPC.ASK_EVENT, callback),
    // Retrieval modes (epic 16 FR-104): availability with reasons and the
    // effective default; "Ask again with…" re-runs a stored answer's question
    // in another mode as a new answer (events on onEvent).
    retrievalModes: () => ipcRenderer.invoke(IPC.ASK_RETRIEVAL_MODES),
    again: (request) => ipcRenderer.invoke(IPC.ASK_AGAIN, request),
    // Investigate with tools (epic 36 FR-203): whether the active provider takes
    // tool calls, with the reason when not. start takes investigate: true.
    investigateSupport: () => ipcRenderer.invoke(IPC.ASK_INVESTIGATE_SUPPORT),
  },
  // In-app help (epic 21 HELP-007): a plain screen descriptor in, the screen
  // summary main builds from the query modules out (NFR-042).
  // The help chatbot (HELP-008): ask resolves with a request id (or a handoff
  // to Ask the Codebase, or { ok: false, code: 'no-provider' }); node / token /
  // retry / done / cancelled / error events follow on onEvent.
  // Prompts (epic 25 PROMPT-001): every AI prompt in full; edits of the
  // editable parts are app-wide and apply to the next request.
  prompts: {
    list: () => ipcRenderer.invoke(IPC.PROMPTS_LIST),
    get: (id) => ipcRenderer.invoke(IPC.PROMPTS_GET, id),
    save: (payload) => ipcRenderer.invoke(IPC.PROMPTS_SAVE, payload),
    reset: (id, part) => (part === undefined ? ipcRenderer.invoke(IPC.PROMPTS_RESET, id) : ipcRenderer.invoke(IPC.PROMPTS_RESET, id, part)),
  },
  // Code Map (epic 26 CMAP-002): preflight (CLIs, repo size, commit and dirty
  // state, mode), start / cancel one run per repo, its status (kept in main,
  // so it survives a reload) and the started / progress / done / failed /
  // cancelled / timeout events.
  codemap: {
    preflight: () => ipcRenderer.invoke(IPC.CODEMAP_PREFLIGHT),
    start: (request) => ipcRenderer.invoke(IPC.CODEMAP_START, request ?? null),
    cancel: () => ipcRenderer.invoke(IPC.CODEMAP_CANCEL),
    status: () => ipcRenderer.invoke(IPC.CODEMAP_STATUS),
    onEvent: (callback) => subscribe(IPC.CODEMAP_EVENT, callback),
    // CMAP-003: the latest stored map (and a newer failed run) and its staleness.
    latest: () => ipcRenderer.invoke(IPC.CODEMAP_LATEST),
    stale: () => ipcRenderer.invoke(IPC.CODEMAP_STALE),
  },
  help: {
    context: (descriptor) => ipcRenderer.invoke(IPC.HELP_CONTEXT, descriptor),
    ask: (request) => ipcRenderer.invoke(IPC.HELP_ASK, request),
    cancel: (requestId) => ipcRenderer.invoke(IPC.HELP_CANCEL, requestId),
    onEvent: (callback) => subscribe(IPC.HELP_EVENT, callback),
  },
  // Share Report (epic 22 SHARE-001): the report model for the open repo's
  // HEAD and its per-repo section choice / names option. Plain arguments.
  report: {
    export: (request) => ipcRenderer.invoke(IPC.REPORT_EXPORT, request),
    model: (options) => ipcRenderer.invoke(IPC.REPORT_MODEL, options ?? null),
    settings: () => ipcRenderer.invoke(IPC.REPORT_SETTINGS_GET),
    setSettings: (patch) => ipcRenderer.invoke(IPC.REPORT_SETTINGS_SET, patch),
    // README badges (SHARE-005): the badges for the open snapshot, Copy SVG /
    // Copy Markdown, and "Save badges..." (main shows the folder dialog).
    badges: (options) => ipcRenderer.invoke(IPC.REPORT_BADGES, options ?? null),
    copy: (request) => ipcRenderer.invoke(IPC.REPORT_COPY, request),
    saveBadges: (request) => ipcRenderer.invoke(IPC.REPORT_SAVE_BADGES, request),
    // The AI narrative (SHARE-006): its state for a section choice, generate
    // (a stored one is reused unless regenerate), cancel, and the
    // node / token / retry / done / cancelled / error events.
    narrative: {
      get: (options) => ipcRenderer.invoke(IPC.REPORT_NARRATIVE_GET, options ?? null),
      generate: (options) => ipcRenderer.invoke(IPC.REPORT_NARRATIVE_GENERATE, options ?? null),
      cancel: (requestId) => ipcRenderer.invoke(IPC.REPORT_NARRATIVE_CANCEL, requestId),
      onEvent: (callback) => subscribe(IPC.REPORT_NARRATIVE_EVENT, callback),
    },
  },
  // Back / Forward (epic 23 NAV-002): main forwards the window's app-command
  // browser-backward / browser-forward as 'back' / 'forward'.
  nav: {
    onCommand: (callback) => subscribe(IPC.NAV_COMMAND_EVENT, callback),
  },
  // External links (epic 28 MDPRV-002, FR-172): main opens only http, https and
  // mailto URLs in the system browser / mail client; anything else resolves
  // with { ok: false, code, message } and nothing is opened.
  shell: {
    openExternal: (url) => ipcRenderer.invoke(IPC.SHELL_OPEN_EXTERNAL, url),
  },
};

contextBridge.exposeInMainWorld('insight', api);
