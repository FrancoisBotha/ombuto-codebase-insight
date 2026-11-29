// Test helper (not a test): hand-built report models (SHARE-001 shape) for the
// Markdown renderer (SHARE-003). The full model fills every section and
// carries hostile strings (Markdown, HTML and table syntax) in every path,
// name and free-text field; the minimal model has a summary and a health
// breakdown only.
import { REPORT_SECTION_KEYS, REPORT_SECTION_LABELS } from '../../../../src/shared/report/reportSections.js';

/** Markdown / HTML / table syntax in one string. */
export const HOSTILE = '<script>alert(1)</script> | *bold* _em_ [link](https://evil.example) ![img](x.png) `code` \\| # ~~s~~ &amp; $x$';
export const HOSTILE_PATH = `src/${HOSTILE}/a_b.js`;
export const HOSTILE_REPO = `# repo [x](https://evil.example) <b>`;
export const HOSTILE_MULTILINE = 'first line\n# Injected heading\n| a | b |\n- list item';

const SHA = 'a'.repeat(40);
const PREV = 'b'.repeat(40);
const AT = 1_724_560_100; // 2024-08-25

function availability(selected, sections) {
  return REPORT_SECTION_KEYS.map((key) => ({
    key,
    label: REPORT_SECTION_LABELS[key],
    available: sections[key]?.available ?? false,
    reason: sections[key]?.reason ?? 'Not built.',
    selected: selected.includes(key),
  }));
}

function model({ sections, includeNames = false, repoName = 'fixture-repo' }) {
  const selected = REPORT_SECTION_KEYS.filter((k) => k in sections);
  return {
    version: 1,
    commitSha: SHA,
    shortSha: SHA.slice(0, 7),
    available: true,
    reason: null,
    repo: { name: repoName, branch: 'main' },
    analysedAt: AT,
    generatedAt: AT,
    options: { sections: selected, includeNames },
    contributors: { hidden: !includeNames, count: 2 },
    availability: availability(selected, sections),
    sections,
  };
}

const summary = (repoName) => ({
  key: 'summary',
  label: 'Summary',
  available: true,
  reason: null,
  repoName,
  branch: 'feature/<x>|y',
  commitSha: SHA,
  shortSha: SHA.slice(0, 7),
  analysedAt: AT,
  committedAt: AT - 100,
  generatedAt: AT,
  files: 1234,
  loc: 56789,
  sourceLoc: 50000,
  testLoc: 6789,
  languages: [
    { language: 'JavaScript', loc: 45000, share: 0.792 },
    { language: `Lang|${HOSTILE}`, loc: 11789, share: 0.208 },
  ],
  contributors: 2,
  activeContributors: 1,
  commits: 40,
  ageDays: 400,
  testedFiles: { sourceFiles: 4, tested: 3, untested: 1, share: 0.75, testFiles: 2 },
  cycles: 1,
});

const health = (extra = {}) => ({
  key: 'health',
  label: 'Health breakdown',
  available: true,
  reason: null,
  score: 72,
  tone: 'fair',
  toneLabel: 'Fair',
  weightsVersion: 'v1',
  provisional: false,
  subscores: [
    { key: 'complexity', label: 'Complexity', status: 'analysed', score: 68, weight: 0.3, tone: 'yellow', reason: null },
    {
      key: 'dependencies',
      label: 'Dependencies',
      status: 'analysed',
      score: 90,
      weight: 0.1,
      tone: 'green',
      reason: null,
      note: '5 packages not checked against the registry (2 direct)',
    },
    { key: 'secrets', label: 'Secrets', status: 'off', score: null, weight: null, tone: 'neutral', reason: 'The secret scan was off for this analysis.' },
    { key: 'ownership', label: 'Ownership', status: 'off', score: null, weight: null, tone: 'neutral', reason: `Single-owner risks are off | ${HOSTILE}` },
  ],
  ownershipRisks: { counted: false, reason: 'Off' },
  ...extra,
});

const risk = (rank, level, title, targetRef) => ({
  rank,
  category: 'quality',
  severity: level === 'critical' ? 'high' : 'medium',
  level,
  targetKind: 'file',
  title,
  detail: 'Detail text.',
  targetRef,
});

export function fullModel() {
  const sections = {
    summary: summary(HOSTILE_REPO),
    health: health({ provisional: true }),
    trend: {
      key: 'trend',
      label: 'Trend',
      available: true,
      reason: null,
      previous: { commitSha: PREV, shortSha: PREV.slice(0, 7), branch: 'main', committedAt: AT - 30 * 86400, analysedAt: AT - 30 * 86400, healthScore: 60 },
      health: { current: 72, previous: 60, delta: 12, direction: 'up' },
      subscores: [
        { key: 'complexity', label: 'Complexity', current: 68, previous: 70.5, delta: -2.5, direction: 'down' },
        { key: 'tests', label: 'Tests', current: 50, previous: null, delta: null, direction: null },
      ],
      ownershipRisks: null,
      newRisks: [risk(1, 'critical', `New risk in ${HOSTILE_PATH}`, HOSTILE_PATH)],
      resolvedRisks: [risk(2, 'warning', 'Old resolved risk in src/gone.js', 'src/gone.js')],
      counts: { new: { critical: 1, warning: 0, info: 0, total: 1 }, resolved: { critical: 0, warning: 1, info: 0, total: 1 } },
    },
    hotspots: {
      key: 'hotspots',
      label: 'Top hotspots',
      available: true,
      reason: null,
      total: 12,
      hotspots: [
        {
          rank: 1,
          path: HOSTILE_PATH,
          modulePath: 'src',
          language: 'JavaScript',
          loc: 200,
          score: 0.91,
          churnCommits: 14,
          complexitySum: 33,
          busFactor: 1,
          topOwner: 'Contributor A',
          reason: HOSTILE_MULTILINE,
        },
        {
          rank: 2,
          path: 'src/util.js',
          modulePath: 'src',
          language: 'JavaScript',
          loc: 20,
          score: 0.4,
          churnCommits: 3,
          complexitySum: 3,
          busFactor: 2,
          topOwner: 'Contributor B',
          reason: null,
        },
      ],
    },
    risks: {
      key: 'risks',
      label: 'Key risks',
      available: true,
      reason: null,
      total: 30,
      counts: { critical: 2, warning: 20, info: 8, total: 30 },
      risks: [
        { ...risk(1, 'critical', `Committed AWS Access Key in ${HOSTILE_PATH}`, HOSTILE_PATH), category: 'secret', targetKind: 'secret' },
        risk(2, 'warning', HOSTILE_MULTILINE, null),
        { ...risk(3, 'info', 'Cycle between modules', 'src/a ↔ src/b'), category: 'structure', targetKind: 'cycle' },
      ],
    },
    quality: {
      key: 'quality',
      label: 'Code quality',
      available: true,
      reason: null,
      smells: { count: 6, bySeverity: { info: 1, warning: 3, error: 2 } },
      duplication: { clusters: 2, instances: 5, duplicatedLines: 120, totalLines: 4000, share: 0.03 },
      deadCode: { count: 4, unreferencedExports: 2, unimportedFiles: 1, unusedPrivates: 1, possibleDynamicUse: 1, testOnlyUse: 2, total: 7 },
      todos: { count: 7, oldestDays: 400, unknownAge: 1, byAge: { under30: 1, from30to180: 2, from180to365: 1, over365: 2 } },
      tests: { untestedFiles: 1, sourceFiles: 4, testFiles: 2 },
    },
    deps: {
      key: 'deps',
      label: 'Dependency health',
      available: true,
      reason: null,
      packages: { total: 1500, direct: 40, transitive: 1460, dev: 300 },
      vulnerabilities: { packages: 2, critical: 1, high: 1, moderate: 0, low: 0 },
      notChecked: 3,
      registryNotChecked: 5,
      vulnerable: [
        { ecosystem: 'npm', package: `@evil/pkg|${HOSTILE}`, version: '1.0.0', isDirect: true, maxSeverity: 'critical', advisoryCount: 3 },
        { ecosystem: 'npm', package: 'lodash', version: '4.17.20', isDirect: false, maxSeverity: 'high', advisoryCount: 1 },
      ],
      outdated: {
        count: 2,
        majorBehind: 1,
        deprecated: 0,
        packages: [
          { ecosystem: 'npm', package: 'left-pad', version: '1.0.0', latestVersion: '2.0.0', majorBehind: 1 },
          { ecosystem: 'pypi', package: 'requests_[x]', version: '2.0', latestVersion: null, majorBehind: null },
        ],
      },
      licenseFlags: [{ ecosystem: 'npm', package: 'gpl-lib', version: '3.1.0', license: `GPL-3.0 <${HOSTILE}>`, flag: 'copyleft' }],
    },
    secrets: {
      key: 'secrets',
      label: 'Secrets',
      available: true,
      reason: null,
      total: 3,
      bySeverity: { critical: 2, warning: 1 },
      byRule: [
        { ruleId: 'aws-access-key', ruleLabel: `AWS **Access** Key | ${HOSTILE}`, severity: 'critical', count: 2 },
        { ruleId: 'high-entropy', ruleLabel: 'High-entropy string', severity: 'warning', count: 1 },
      ],
      pathCount: 2,
      paths: [
        { path: HOSTILE_PATH, count: 2 },
        { path: 'config/app.env', count: 1 },
      ],
    },
    architecture: {
      key: 'architecture',
      label: 'Architecture',
      available: true,
      reason: null,
      diagram: { kind: 'graph', nodes: [{ id: 'src', label: 'src', loc: 200 }], edges: [] },
      shownModules: 20,
      totalModules: 31,
      limit: 20,
      truncated: true,
      note: 'Showing the 20 largest of 31 modules.',
    },
    narrative: {
      key: 'narrative',
      label: 'AI narrative',
      available: true,
      reason: null,
      aiWritten: true,
      text: `The codebase is in fair health.\n\n${HOSTILE_MULTILINE}`,
      provider: 'ollama',
      model: 'llama3 [x](y)',
    },
  };
  return model({ sections, repoName: HOSTILE_REPO });
}

/** Summary and health only, names included, no narrative. */
export function minimalModel() {
  const s = summary('tiny');
  const sections = {
    summary: { ...s, branch: null, languages: [], contributors: 1, activeContributors: 1, testedFiles: { sourceFiles: 0, tested: 0, untested: 0, share: null, testFiles: 0 }, cycles: 0 },
    health: health({ subscores: [{ key: 'complexity', label: 'Complexity', status: 'analysed', score: 90, weight: 1, tone: 'green', reason: null }] }),
  };
  const m = model({ sections, includeNames: true, repoName: 'tiny' });
  return { ...m, repo: { name: 'tiny', branch: null } };
}

/** A model whose selected sections include unavailable ones (they must be omitted). */
export function modelWithUnavailable() {
  const m = minimalModel();
  const off = (key, reason) => ({ key, label: REPORT_SECTION_LABELS[key], available: false, reason });
  const sections = {
    ...m.sections,
    trend: off('trend', 'No previous analysis to compare with.'),
    secrets: off('secrets', 'The secret scan is off.'),
    architecture: off('architecture', 'No modules were found in this commit.'),
    narrative: { ...off('narrative', 'The AI narrative is not generated yet.'), aiWritten: true, text: null, provider: null, model: null },
  };
  return { ...m, options: { ...m.options, sections: REPORT_SECTION_KEYS.filter((k) => k in sections) }, sections };
}

/** A model for a repository with no analysis (every section unavailable). */
export function unavailableModel() {
  return {
    version: 1,
    commitSha: null,
    shortSha: null,
    available: false,
    reason: 'Analyse a repository first.',
    repo: { name: null, branch: null },
    analysedAt: null,
    generatedAt: null,
    options: { sections: [...REPORT_SECTION_KEYS], includeNames: false },
    contributors: { hidden: true, count: 0 },
    availability: [],
    sections: {},
  };
}

export const RENDER_OPTIONS = Object.freeze({ appVersion: '0.1.0', generatedAt: '2024-08-25T04:28:20Z' });
