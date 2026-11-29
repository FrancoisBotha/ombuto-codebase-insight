// The curated metrics tools (TOOLS-001, epic 36 §3.2, FR-199, NFR-072).
//
// Each tool answers exactly what its screen shows: the handler calls the
// src/main/queries/ function that screen's IPC handler calls (see main.js)
// and returns its rows as they are, after filtering and the row cap. Every
// result is { rows, total, truncated }: `total` counts the rows that matched
// before the cap, `truncated` is true when some were left out. The registry
// adds `commit`.
//
// Row caps (each tool's `limit` default and maximum; `rowCap` is the maximum):
//   get_overview           1 row (its top risks: 10, top hotspots: 6, as the Overview)
//   list_hotspots          25 by default, at most 200
//   get_file_insights      1 row (owners: the first 20)
//   list_entry_points      100 by default, at most 500
//   list_chokepoints       50 by default, at most 200
//   list_risks             50 by default, at most 200
//   list_dependencies      100 by default, at most 500 (packages or secret findings)
//   list_quality_findings  100 by default, at most 500
//
// Anti-patterns (XLAP-026): get_overview's description states the quality
// score's counting rule (each anti-pattern rule once per file, at its highest
// severity; smells are no longer scored).
//
// Identities (AUTHID-008, epic 46 FR-229): get_overview and get_file_insights
// return what the queries return (identity-named owners, author kinds,
// machine share); their descriptions say so.
//
// Secret findings are only ever the masked previews the Dependencies >
// Secrets screen shows (secretQueries reads metric_secret_finding, never
// file contents).
//
// Handlers get a connection from openToolsDb only (the registry checks it),
// and the registry's argument check has run before any handler does. Only
// src/main/ai/tools/ imports this module.
import { getReportOverview, getReportRisks, getTopHotspots } from '../../queries/reportQueries.js';
import { getHotspots, getFileTimeline } from '../../queries/historyQueries.js';
import { getFileMetrics } from '../../queries/complexityQueries.js';
import { getFileOwnership } from '../../queries/ownershipQueries.js';
import { getFlowReach, listFlowReach, getEntryPoints, FLOW_KIND_ORDER } from '../../queries/flowQueries.js';
import { entryPointTotals } from '../../../shared/report/entryPointTotals.js';
import { getDependencies, getDependencySummary, DEPENDENCY_FILTERS } from '../../queries/dependencyQueries.js';
import { getSecretFindings, getFileSecretLines } from '../../queries/secretQueries.js';
import { getDuplication, getDeadCode, getDeadCodeCounts, getDocsTodos, getUntestedFiles } from '../../queries/qualityQueries.js';
import { HOTSPOT_METRICS, DEFAULT_HOTSPOT_METRIC } from '../../../shared/history/hotspotMetrics.js';

/** A bad argument found by a handler (e.g. a path that is not in the commit). */
export class ToolArgumentError extends Error {
  constructor(field, message) {
    super(`${field}: ${message}`);
    this.name = 'ToolArgumentError';
    this.field = field;
  }
}

/** Top risks and hotspots the get_overview row carries (the Overview's Top Hotspots card shows 6). */
export const OVERVIEW_RISKS = 10;
export const OVERVIEW_HOTSPOTS = 6;
/** Owners get_file_insights returns for the file. */
export const FILE_OWNERS = 20;

const RISK_LEVELS = Object.freeze(['critical', 'warning', 'info']);
const QUALITY_KINDS = Object.freeze(['duplication', 'dead_code', 'todos', 'untested']);

const COMMIT = Object.freeze({
  type: 'string',
  pattern: '^[0-9a-f]{7,64}$',
  description: 'Analysed commit sha; default: the latest analysed snapshot',
});

const limitArg = (fallback, max) => ({ type: 'integer', minimum: 1, maximum: max, description: `Rows to return (default ${fallback}, at most ${max})` });
const pathPrefixArg = { type: 'string', maxLength: 1000, description: 'Only files whose path starts with this text' };

function schema(properties, required = []) {
  return { type: 'object', properties: { commit: COMMIT, ...properties }, required, additionalProperties: false };
}

/** The first `limit` of `list` as a tool result. */
function capped(list, limit, total = list.length) {
  const rows = list.slice(0, limit);
  return { rows, total, truncated: total > rows.length };
}

const startsWith = (prefix) => (p) => typeof prefix !== 'string' || prefix === '' || p.startsWith(prefix);

/** Every chokepoint mark of a file: the production and test entry points it dominates. */
function chokepointEntries(reach) {
  return [...reach.groups.flatMap((g) => g.entryPoints), ...reach.tests].filter((e) => e.chokepoint);
}

const def = (d) => Object.freeze({ scope: 'metrics', ...d });

export const METRICS_TOOLS = Object.freeze([
  def({
    name: 'get_overview',
    description:
      'Health score, sub-scores, summary counts, top risks and top hotspots, as the Overview screen shows them. ' +
      'Authors are identities (author records merged by mailmap, email, GitHub noreply or user alias): summary.contributors ' +
      'counts human identities only, summary.automation counts bot and agent identities (summary.bots, summary.agents), and ' +
      'summary.machineShare is the share of blamed source-file lines last written by a bot or agent (null without blame). ' +
      "Each top hotspot names its top owner identity (always human) and has its machineShare. " +
      "The quality sub-score's antipatterns part counts each anti-pattern rule once per file and rule, at its highest severity, " +
      'over default, high-confidence findings that are not suppressed or dismissed (detail.antipatterns: file-rule pairs by severity; ' +
      'null when no rule is at default for the repo\'s languages, and the part is left out). Smells are not scored: ' +
      'detail.smells (file-rule pairs) and detail.smell_occurrences are for display only.',
    rowCap: 1,
    inputSchema: schema({}),
    handler(_args, { db, commit, ownershipRisksSetting }) {
      const overview = getReportOverview(db, commit, { ownershipRisksSetting: ownershipRisksSetting ?? 'auto' });
      const row = {
        ...overview,
        risks: getReportRisks(db, commit, { limit: OVERVIEW_RISKS }).risks,
        topHotspots: getTopHotspots(db, commit, { limit: OVERVIEW_HOTSPOTS, treemapLimit: 1 }).hotspots,
      };
      return { rows: [row], total: 1, truncated: false };
    },
  }),

  def({
    name: 'list_hotspots',
    description: 'Files ranked by a hotspot metric (churn x complexity by default), as the Hotspots screen ranks them.',
    rowCap: 200,
    inputSchema: schema({
      metric: { type: 'string', enum: [...HOTSPOT_METRICS], description: `Ranking metric (default ${DEFAULT_HOTSPOT_METRIC})` },
      path_prefix: pathPrefixArg,
      limit: limitArg(25, 200),
    }),
    handler(args, { db, commit }) {
      const files = getHotspots(db, commit, { metric: args.metric }).files.filter((f) => startsWith(args.path_prefix)(f.path));
      return capped(files, args.limit ?? 25);
    },
  }),

  def({
    name: 'get_file_insights',
    description:
      "One file's metrics and functions, hotspot row, churn, owners, tests, flow reach with chokepoint marks and masked secret lines. " +
      'Owners (ownership.owners) are identities, each with its kind (human, bot or agent), lines owned, share and member ' +
      'author records (name, email); bots and agents are listed but are never the top owner, and authorCount and busFactor ' +
      'count human identities. ownership.machineLines / assistedLines / blamedLines / machineShare and hotspot.machineShare give ' +
      'the lines last written by a bot or agent (assisted: a human commit with an agent Co-authored-by trailer). ' +
      'churn.lastCommit names the last change with its author kind and identity name.',
    rowCap: 1,
    inputSchema: schema({ path: { type: 'string', minLength: 1, maxLength: 1000, description: 'Repo-relative file path' } }, ['path']),
    handler(args, { db, commit }) {
      const metrics = getFileMetrics(db, commit, args.path);
      if (metrics === null) throw new ToolArgumentError('path', `${JSON.stringify(args.path)} is not a file in the analysed commit`);
      const hotspot = getHotspots(db, commit).files.find((f) => f.path === args.path) ?? null;
      const row = {
        path: args.path,
        metrics,
        hotspot,
        churn: getFileTimeline(db, commit, args.path),
        ownership: getFileOwnership(db, commit, args.path, { limit: FILE_OWNERS }),
        tests: { isTest: hotspot?.isTest ?? metrics.file?.isTest ?? null, hasTest: hotspot?.hasTest ?? null },
        flowReach: getFlowReach(db, commit, args.path),
        secrets: getFileSecretLines(db, commit, args.path).lines,
      };
      return { rows: [row], total: 1, truncated: false };
    },
  }),

  def({
    name: 'list_entry_points',
    description:
      'Entry points (routes, CLI commands, mains, jobs, public API, tests) with the files each reaches. ' +
      "total counts the rows the kind filter keeps, tests included; entryPointTotals gives the repository's " +
      'production entry points (prod) and test entries (test) separately, e.g. "153 entry points, 228 test entries".',
    rowCap: 500,
    inputSchema: schema({
      kind: { type: 'string', enum: [...FLOW_KIND_ORDER], description: 'Only entry points of this kind' },
      limit: limitArg(100, 500),
    }),
    handler(args, { db, commit }) {
      const { counts, entryPoints } = getEntryPoints(db, commit);
      const all = entryPoints.filter((e) => args.kind === undefined || e.kind === args.kind);
      return { ...capped(all, args.limit ?? 100), extra: { entryPointTotals: entryPointTotals(counts.prod, counts.test) } };
    },
  }),

  def({
    name: 'list_chokepoints',
    description:
      'Chokepoint files (files that dominate what an entry point reaches) with the entry points they dominate. ' +
      "Each row's totalProd counts production entry points only; entryPointTotals gives production and test entries separately.",
    rowCap: 200,
    inputSchema: schema({ path_prefix: pathPrefixArg, limit: limitArg(50, 200) }),
    handler(args, { db, commit }) {
      const reach = listFlowReach(db, commit);
      const files = reach.files.filter((f) => f.chokepointCount > 0 && startsWith(args.path_prefix)(f.path));
      const result = capped(files, args.limit ?? 50);
      result.rows = result.rows.map((f) => ({ ...f, entryPoints: chokepointEntries(getFlowReach(db, commit, f.path)) }));
      return { ...result, extra: { entryPointTotals: entryPointTotals(reach.totalProd, reach.totalTest) } };
    },
  }),

  def({
    name: 'list_risks',
    description: 'The report risks in rank order, with level (critical, warning, info), category and target.',
    rowCap: 200,
    inputSchema: schema({
      level: { type: 'string', enum: [...RISK_LEVELS], description: 'Only risks of this level' },
      category: { type: 'string', maxLength: 100, description: 'Only risks of this category' },
      limit: limitArg(50, 200),
    }),
    handler(args, { db, commit }) {
      const risks = getReportRisks(db, commit).risks.filter(
        (r) => (args.level === undefined || r.level === args.level) && (args.category === undefined || r.category === args.category),
      );
      return capped(risks, args.limit ?? 50);
    },
  }),

  def({
    name: 'list_dependencies',
    description:
      'Packages with versions, vulnerabilities and licences, or (view secrets) the masked secret findings. ' +
      'packages adds notChecked (not checked for advisories), registryNotChecked and registryNotCheckedDirect ' +
      '(not checked against the registry: latest version, licence and deprecation are unknown for them).',
    rowCap: 500,
    inputSchema: schema({
      view: { type: 'string', enum: ['packages', 'secrets'], description: 'packages (default) or secrets' },
      filter: { type: 'string', enum: [...DEPENDENCY_FILTERS], description: 'A Dependencies screen filter (packages only)' },
      search: { type: 'string', maxLength: 200, description: 'Package name contains this text (packages only)' },
      limit: limitArg(100, 500),
    }),
    handler(args, { db, commit }) {
      const limit = args.limit ?? 100;
      if (args.view === 'secrets') {
        const s = getSecretFindings(db, commit, { limit });
        return { rows: s.findings, total: s.total, truncated: s.total > s.findings.length };
      }
      const d = getDependencies(db, commit, { filter: args.filter, search: args.search, limit });
      // DEPCK-004: both check counts, for the whole commit (not the filter).
      const { counts } = getDependencySummary(db, commit);
      return {
        rows: d.rows,
        total: d.shown,
        truncated: d.shown > d.rows.length,
        extra: {
          notChecked: counts.notChecked,
          registryNotChecked: counts.registryNotChecked,
          registryNotCheckedDirect: counts.registryNotCheckedDirect,
        },
      };
    },
  }),

  def({
    name: 'list_quality_findings',
    description:
      'Code Quality findings of one kind: duplication, dead_code, todos or source files without a mapped test (by naming or import convention, not line coverage). ' +
      'dead_code lists every finding with its reason and possibleDynamicUse flag, and adds confidentCount ' +
      '(the scored count: no possible dynamic use, not test_only_use), possibleDynamicUse and testOnlyUse.',
    rowCap: 500,
    inputSchema: schema(
      {
        kind: { type: 'string', enum: [...QUALITY_KINDS], description: 'duplication, dead_code, todos or untested' },
        limit: limitArg(100, 500),
      },
      ['kind'],
    ),
    handler(args, { db, commit }) {
      const limit = args.limit ?? 100;
      let rows;
      let total;
      let extra;
      switch (args.kind) {
        case 'duplication': {
          const r = getDuplication(db, commit, { limit });
          [rows, total] = [r.clusters, r.total];
          // DUPACC-006: an empty list from a legacy or incomplete analysis is not "no duplication".
          extra = {
            duplication: {
              available: r.available,
              algorithmVersion: r.algorithmVersion,
              status: r.status,
              incomplete: r.incomplete,
              reason: r.reason,
              capped: r.capped,
              definitions: r.definitions,
            },
          };
          break;
        }
        case 'dead_code': {
          // Every finding is listed with its reason and dynamic flag; the
          // confident count (the one scored, DEADC-012) and the uncertain
          // counts come with them.
          const r = getDeadCode(db, commit, { limit });
          const c = getDeadCodeCounts(db, commit);
          return {
            rows: r.findings,
            total: r.total,
            truncated: r.total > r.findings.length,
            extra: { confidentCount: c.count, possibleDynamicUse: c.possibleDynamicUse, testOnlyUse: c.testOnlyUse },
          };
        }
        case 'todos': {
          const r = getDocsTodos(db, commit, { limit });
          [rows, total] = [r.todos, r.tags.reduce((n, t) => n + t.count, 0)];
          break;
        }
        default: {
          const r = getUntestedFiles(db, commit, { limit });
          [rows, total] = [r.files, r.untestedFiles];
          break;
        }
      }
      return { rows, total, truncated: total > rows.length, ...(extra ? { extra } : {}) };
    },
  }),
]);
