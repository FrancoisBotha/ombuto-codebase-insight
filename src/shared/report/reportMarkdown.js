// The Markdown Share Report renderer (epic 22 FR-153, SHARE-003). Pure: no
// I/O. Turns the report model (SHARE-001) into one Markdown document:
// a title, then a heading and tables per selected section in report order
// (REPORT_DISPLAY_ORDER, shared with the HTML renderer), then the shared
// footer line (reportFooter.js).
//
//   - Unavailable sections are omitted, never rendered empty.
//   - Architecture: Markdown cannot hold the inline SVG, so the section links
//     to an SVG file exported next to the .md (`architectureSvgName`). With
//     no such file the section is omitted.
//   - Every path, name and free-text value goes through escapeMarkdown, so a
//     hostile file name cannot add links, images, HTML, code spans, headings,
//     list items or table cells.
//   - Metrics, file paths and package / rule names only (FR-152): the model
//     already holds nothing else, and this renderer adds nothing from
//     anywhere but the model.
import { REPORT_SECTION_KEYS, REPORT_SECTION_LABELS, normaliseReportSections } from './reportSections.js';
import { formatReportDate } from './reportFooter.js';
import { footerFor, AI_WRITTEN_MARK, REPORT_DISPLAY_ORDER } from './reportHtml.js';
import {
  NOT_COMPARABLE,
  boundaryReasons,
  duplicationIncompleteText,
  duplicationQualifiers,
  duplicationShareText,
  duplicationUnavailableText,
  excludedRisksText,
  isDuplicationLowerBound,
} from './duplicationText.js';
import { antipatternsPartText, partRowsText, smellsUnscoredText } from './qualityParts.js';
import { antipatternCheckedText } from './antipatternText.js';
import { INFORMATION_ONLY_LABEL, isInformationOnly } from './scoreTone.js';
import { scoringMethodChange } from './scoringMethod.js';
import { dependencyCheckText, testLockfilesText } from './dependencyCheckText.js';
import { MAPPED_TEST_LABEL, MAPPED_TEST_NOTE, UNMAPPED_TEST_LABEL } from './testMappingText.js';

const DASH = '—';

// --- escaping -----------------------------------------------------------------------------

// Inline Markdown, HTML and GFM syntax (tables, strikethrough, autolinks, math).
const SPECIAL = /[\\`*_{}[\]()<>#|~!&$@^]/g;

/**
 * Plain text as one line of Markdown that renders exactly as the text:
 * line breaks become spaces, Markdown / HTML / table characters are
 * backslash-escaped, and a leading list or quote marker is escaped too.
 * Safe inside a table cell (pipes are escaped, and so is every backslash).
 *
 * @param {unknown} value  null / undefined read as ''
 * @returns {string}
 */
export function escapeMarkdown(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/\r\n|\r|\n|\t/g, ' ')
    .replace(SPECIAL, '\\$&')
    .replace(/^(\s*)([-+=])/, '$1\\$2')
    .replace(/^(\s*\d+)([.)])(?=\s|$)/, '$1\\$2');
}

const esc = escapeMarkdown;

/** A file name as a relative link destination (percent-encoded, no parentheses or spaces). */
function linkTarget(name) {
  return encodeURIComponent(name).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

// --- formatting ---------------------------------------------------------------------------

const isNum = (n) => typeof n === 'number' && Number.isFinite(n);

/** 1234567 → "1,234,567"; decimals kept as given (up to one place). */
function num(n) {
  if (!isNum(n)) return DASH;
  const rounded = Math.round(n * 10) / 10;
  const [int, frac] = String(Math.abs(rounded)).split('.');
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${rounded < 0 ? '-' : ''}${grouped}${frac ? `.${frac}` : ''}`;
}

const pct = (share) => (isNum(share) ? `${Math.round(share * 100)}%` : DASH);
const signed = (d) => (isNum(d) ? (d > 0 ? `+${num(d)}` : num(d)) : DASH);
const date = (t) => formatReportDate(t) ?? DASH;
const plural = (n, one, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;
const level = (l) => ({ critical: 'Critical', warning: 'Warning', info: 'Info' })[l] ?? esc(l ?? DASH);
const text = (s) => (s === null || s === undefined || String(s).trim() === '' ? DASH : esc(s));

/**
 * A GFM table. `headers` are this file's own fixed labels (written as is, no
 * pipes or line breaks); `rows` hold cells that are already
 * Markdown (escaped text or formatted numbers). `align` marks right-aligned
 * columns with 'r'.
 */
function table(headers, rows, align = []) {
  const line = (cells) => `| ${cells.map((c) => (c === '' || c === null || c === undefined ? DASH : c)).join(' | ')} |`;
  return [
    line(headers),
    `| ${headers.map((_, i) => (align[i] === 'r' ? '---:' : '---')).join(' | ')} |`,
    ...rows.map(line),
  ].join('\n');
}

const countsLine = (c) => `${num(c.critical ?? 0)} critical, ${num(c.warning ?? 0)} warning, ${num(c.info ?? 0)} info`;

function riskTable(risks, ranked = true) {
  const headers = ranked ? ['#', 'Severity', 'Category', 'Risk', 'Target'] : ['Severity', 'Category', 'Risk', 'Target'];
  const rows = risks.map((r) => {
    const cells = [level(r.level), text(r.category), text(r.title), text(r.targetRef)];
    return ranked ? [num(r.rank), ...cells] : cells;
  });
  return table(headers, rows, ranked ? ['r'] : []);
}

// --- sections -----------------------------------------------------------------------------

/** "N (source S, tests T)" (SCORE-005); the total alone when the split is missing. */
function linesOfCode(s) {
  return isNum(s.sourceLoc) && isNum(s.testLoc) ? `${num(s.loc)} (source ${num(s.sourceLoc)}, tests ${num(s.testLoc)})` : num(s.loc);
}

function summary(s) {
  const langs = Array.isArray(s.languages) && s.languages.length > 0 ? s.languages.map((l) => `${esc(l.language)} ${pct(l.share)}`).join(', ') : DASH;
  const t = s.testedFiles ?? {};
  const tested = isNum(t.sourceFiles) && t.sourceFiles > 0 ? `${num(t.tested)} of ${plural(t.sourceFiles, 'source file')} (${pct(t.share)})` : 'No source files';
  const contributors = isNum(s.activeContributors) ? `${num(s.contributors)} (${num(s.activeContributors)} active)` : num(s.contributors);
  return [
    table(
      ['Metric', 'Value'],
      [
        ['Repository', text(s.repoName)],
        ['Branch', text(s.branch)],
        ['Commit', text(s.shortSha)],
        ['Analysed', date(s.analysedAt)],
        ['Files', num(s.files)],
        ['Lines of code', linesOfCode(s)],
        ['Languages', langs],
        ['Contributors', contributors],
        ['Commits', num(s.commits)],
        [MAPPED_TEST_LABEL, tested],
        ['Dependency cycles', num(s.cycles)],
      ],
    ),
    // QFP-003: the test figure is a convention, not coverage.
    `${MAPPED_TEST_LABEL}. ${MAPPED_TEST_NOTE}.`,
  ];
}

function health(s) {
  const head = [`**Health score: ${num(s.score)} / 100**`];
  if (s.toneLabel) head.push(esc(s.toneLabel));
  if (s.weightsVersion) head.push(`weights ${esc(s.weightsVersion)}`);
  if (s.provisional) head.push('provisional');
  const out = [head.join(' · ')];
  if (s.provisional) out.push('The score is provisional: some signals have no data in this analysis.');
  const rows = (s.subscores ?? []).map((x) => {
    if (x.status === 'off') return [text(x.label), 'Off', DASH, text(x.reason)];
    if (x.status !== 'analysed') return [text(x.label), DASH, DASH, text(x.reason)];
    // XLAP-027: the quality sub-score's parts, Anti-patterns in place of smells.
    const parts = Array.isArray(x.parts) && x.parts.length ? partRowsText(x.parts) : '';
    // DEPCK-004: the Dependencies sub-score names the packages not checked against the registry.
    const note = [parts ? `Parts: ${parts}` : '', x.note ?? ''].filter((t) => String(t).trim() !== '').join(' · ');
    // SCORE-003: a weight-0 sub-score is shown, not scored: no weight.
    // SCORE-004: weights print as whole percentages, like the HTML report.
    const weight = isInformationOnly(x) ? INFORMATION_ONLY_LABEL : pct(x.weight);
    return [text(x.label), `${num(x.score)} / 100`, weight, note ? text(note) : DASH];
  });
  if (rows.length > 0) out.push(table(['Signal', 'Score', 'Weight', 'Note'], rows, ['', 'r', 'r']));
  return out;
}

function trend(s) {
  const p = s.previous ?? {};
  const out = [`Compared with commit ${text(p.shortSha)}, analysed ${date(p.analysedAt)}.`];
  // DUPACC-006: across a methodology boundary a score shows "Not comparable", and the boundary is stated.
  const row = (label, d) => [text(label), num(d?.previous), num(d?.current), d?.comparable === false ? NOT_COMPARABLE : signed(d?.delta)];
  // XLAP-027: the snapshot where weights_version changed is marked "Scoring method changed".
  const scoring = scoringMethodChange(s.comparability);
  if (scoring) out.push(`**${text(scoring.label)}** ${text(scoring.text.slice(scoring.label.length).trim())}`);
  for (const t of [...boundaryReasons(s.comparability), excludedRisksText(s.comparability)]) if (t) out.push(text(t));
  out.push(
    table(['Score', 'Previous', 'Current', 'Change'], [row('Health score', s.health), ...(s.subscores ?? []).map((x) => row(x.label, x))], ['', 'r', 'r', 'r']),
  );
  const c = s.counts ?? {};
  const n = c.new ?? { total: s.newRisks?.length ?? 0 };
  const r = c.resolved ?? { total: s.resolvedRisks?.length ?? 0 };
  out.push(`New risks: ${num(n.total ?? 0)} (${countsLine(n)}). Resolved risks: ${num(r.total ?? 0)} (${countsLine(r)}).`);
  if (s.newRisks?.length) out.push('### New risks', riskTable(s.newRisks, false));
  if (s.resolvedRisks?.length) out.push('### Resolved risks', riskTable(s.resolvedRisks, false));
  return out;
}

function hotspots(s) {
  const list = s.hotspots ?? [];
  const out = [`Top ${num(list.length)} of ${plural(s.total ?? list.length, 'ranked file')}.`];
  out.push(
    table(
      ['#', 'Path', 'Churn (commits)', 'Complexity', 'Reason'],
      list.map((h) => [num(h.rank), text(h.path), num(h.churnCommits), num(h.complexitySum), text(h.reason)]),
      ['r', '', 'r', 'r'],
    ),
  );
  return out;
}

function risks(s) {
  const list = s.risks ?? [];
  const total = s.total ?? list.length;
  const head = `${plural(total, 'risk')}: ${countsLine(s.counts ?? {})}.`;
  const out = [list.length < total ? `${head} Showing the top ${num(list.length)}.` : head];
  if (list.length > 0) out.push(riskTable(list));
  return out;
}

function quality(s) {
  const sm = s.smells ?? {};
  const sev = sm.bySeverity ?? {};
  const d = s.duplication ?? {};
  const dc = s.deadCode ?? {};
  const td = s.todos ?? {};
  const tests = s.tests ?? {};
  const rows = [
    // XLAP-027: the score part is anti-patterns; smells are listed but not scored.
    ['Anti-patterns', text(antipatternsPartText(s.antipatterns))],
    ['Smells', `${num(sm.count ?? 0)} (${num(sev.error ?? 0)} error, ${num(sev.warning ?? 0)} warning, ${num(sev.info ?? 0)} info); ${text(smellsUnscoredText())}`],
    [
      'Duplication',
      d.available === false
        ? text(duplicationUnavailableText(d))
        : `${plural(d.clusters ?? 0, 'cluster')}, ${plural(d.instances ?? 0, 'instance')}, ${num(d.duplicatedLines ?? 0)} of ${plural(d.totalLines ?? 0, 'line')} (${duplicationShareText(d, pct(d.share ?? 0))})` +
          duplicationQualifiers(d).map((q) => `; ${text(q)}`).join(''),
    ],
    [
      'Dead code',
      // Confident findings only (DEADC-012); the uncertain ones are named, not counted.
      `${plural(dc.count ?? 0, 'finding')} (${num(dc.unreferencedExports ?? 0)} unreferenced exports, ${num(dc.unimportedFiles ?? 0)} unimported files, ${num(dc.unusedPrivates ?? 0)} unused privates); not counted: ${num(dc.possibleDynamicUse ?? 0)} possible dynamic use, ${num(dc.testOnlyUse ?? 0)} used only by tests`,
    ],
    ['TODOs', isNum(td.oldestDays) ? `${num(td.count ?? 0)} (oldest ${plural(td.oldestDays, 'day')})` : num(td.count ?? 0)],
    [UNMAPPED_TEST_LABEL, isNum(tests.sourceFiles) ? `${num(tests.untestedFiles ?? 0)} of ${num(tests.sourceFiles)}` : DASH],
  ];
  const out = [table(['Metric', 'Value'], rows)];
  // DUPHL-004: an incomplete duplication analysis is a lower bound; the plain-language reason goes under the table.
  if (isDuplicationLowerBound(d)) out.push(`Duplication is a lower bound. ${text(duplicationIncompleteText(d))}`);
  if ((td.count ?? 0) > 0) {
    const a = td.byAge ?? {};
    const ages = [
      ['Under 30 days', num(a.under30 ?? 0)],
      ['30 to 180 days', num(a.from30to180 ?? 0)],
      ['180 to 365 days', num(a.from180to365 ?? 0)],
      ['Over 365 days', num(a.over365 ?? 0)],
    ];
    if ((td.unknownAge ?? 0) > 0) ages.push(['Unknown age', num(td.unknownAge)]);
    out.push('### TODO age', table(['Age', 'TODOs'], ages, ['', 'r']));
  }
  return out;
}

function deps(s) {
  const p = s.packages ?? {};
  const v = s.vulnerabilities ?? {};
  const o = s.outdated ?? {};
  const out = [
    table(['Packages', 'Direct', 'Transitive', 'Dev'], [[num(p.total), num(p.direct), num(p.transitive), num(p.dev)]], ['r', 'r', 'r', 'r']),
    table(
      ['Vulnerable packages', 'Critical', 'High', 'Moderate', 'Low'],
      [[num(v.packages ?? 0), num(v.critical ?? 0), num(v.high ?? 0), num(v.moderate ?? 0), num(v.low ?? 0)]],
      ['r', 'r', 'r', 'r', 'r'],
    ),
  ];
  // DEPFX-001: only when some lockfiles under test folders were left out.
  const skipped = testLockfilesText(s.testLockfilesSkipped, num);
  if (skipped) out.push(`${skipped}.`);
  if (s.vulnerable?.length) {
    out.push(
      '### Vulnerable packages',
      table(
        ['Package', 'Version', 'Ecosystem', 'Direct', 'Severity', 'Advisories'],
        s.vulnerable.map((x) => [text(x.package), text(x.version), text(x.ecosystem), x.isDirect ? 'Yes' : 'No', text(x.maxSeverity), num(x.advisoryCount)]),
        ['', '', '', '', '', 'r'],
      ),
    );
  }
  out.push('### Outdated packages');
  out.push(`${plural(o.count ?? 0, 'outdated package')}, ${num(o.majorBehind ?? 0)} a major version behind, ${num(o.deprecated ?? 0)} deprecated, ${dependencyCheckText(s, num)}`);
  if (o.packages?.length) {
    out.push(
      table(
        ['Package', 'Version', 'Latest', 'Ecosystem', 'Majors behind'],
        o.packages.map((x) => [text(x.package), text(x.version), text(x.latestVersion), text(x.ecosystem), num(x.majorBehind)]),
        ['', '', '', '', 'r'],
      ),
    );
  }
  if (s.licenseFlags?.length) {
    out.push(
      '### Licence flags',
      table(['Package', 'Version', 'Licence', 'Flag'], s.licenseFlags.map((x) => [text(x.package), text(x.version), text(x.license), text(x.flag)])),
    );
  }
  return out;
}

function secrets(s) {
  const b = s.bySeverity ?? {};
  const total = s.total ?? 0;
  // QFP-007 (FR-255): counts cover active findings; dismissed ones are named apart.
  const dismissed = isNum(s.dismissed) && s.dismissed > 0 ?` ${num(s.dismissed)} dismissed.` : '';
  if (total === 0) {
    return [
      dismissed
        ? `No active secret findings.${dismissed} Secret values are never included in this report.`
        : 'No secrets found. Secret values are never included in this report.',
    ];
  }
  const out = [
    `${plural(total, 'finding')} in ${plural(s.pathCount ?? 0, 'file')}: ${num(b.critical ?? 0)} critical, ${num(b.warning ?? 0)} warning.${dismissed} Secret values are never included in this report.`,
  ];
  if (s.byRule?.length) {
    out.push(table(['Rule', 'Severity', 'Findings'], s.byRule.map((r) => [text(r.ruleLabel), level(r.severity), num(r.count)]), ['', '', 'r']));
  }
  const paths = s.paths ?? [];
  if (paths.length) {
    out.push('### Files');
    if ((s.pathCount ?? 0) > paths.length) out.push(`Showing ${num(paths.length)} of ${plural(s.pathCount, 'file')}.`);
    out.push(table(['Path', 'Findings'], paths.map((p) => [text(p.path), num(p.count)]), ['', 'r']));
  }
  return out;
}

/** XLAP-030 (FR-214): the findings the Code Quality panel shows (warning and default maturity, not dismissed). */
function antipatterns(s) {
  const total = s.total ?? 0;
  const m = s.byMaturity ?? {};
  if (total === 0) {
    const c = s.checked ?? {};
    return [antipatternCheckedText({ functions: c.functions, rules: c.rules, findings: 0 })];
  }
  const b = s.bySeverity ?? {};
  const line = [
    `${plural(total, 'finding')} in ${plural(s.pathCount ?? 0, 'file')}: ${num(b.error ?? 0)} error, ${num(b.warning ?? 0)} warning.`,
    `${num(m.default ?? 0)} at default maturity (scored), ${num(m.warning ?? 0)} at warning maturity (shown, not scored).`,
    `${num(s.reached ?? 0)} reached from production entry points.`,
  ];
  if ((s.noiseBudgetRules ?? 0) > 0) line.push(`${plural(s.noiseBudgetRules, 'rule')} over the noise budget, each counted as one finding.`);
  if ((s.dismissed ?? 0) > 0) line.push(`${plural(s.dismissed, 'dismissed finding')} left out.`);
  const out = [line.join(' ')];
  if (s.byRule?.length) {
    out.push(
      table(
        ['Rule', 'Consequence', 'Severity', 'Maturity', 'Findings'],
        s.byRule.map((r) => [text(r.ruleId), text(r.message), text(r.severity), text(r.maturity), num(r.count)]),
        ['', '', '', '', 'r'],
      ),
    );
  }
  const paths = s.paths ?? [];
  if (paths.length) {
    out.push('### Files');
    if ((s.pathCount ?? 0) > paths.length) out.push(`Showing ${num(paths.length)} of ${plural(s.pathCount, 'file')}.`);
    out.push(table(['Path', 'Findings'], paths.map((p) => [text(p.path), num(p.count)]), ['', 'r']));
  }
  return out;
}

function architecture(s, { architectureSvgName }) {
  const out = [`![Module graph](${linkTarget(architectureSvgName)})`];
  const line = [`Module graph of ${plural(s.shownModules ?? 0, 'module')}.`];
  if (s.truncated && s.note) line.push(esc(s.note));
  out.push(line.join(' '));
  return out;
}

function narrative(s) {
  const by = [s.provider && `provider ${esc(s.provider)}`, s.model && `model ${esc(s.model)}`].filter(Boolean);
  const out = [`**${AI_WRITTEN_MARK}**${by.length ? ` · ${by.join(', ')}` : ''}`];
  for (const para of String(s.text).split(/\n\s*\n/)) {
    const t = para.replace(/\s+/g, ' ').trim();
    if (t) out.push(esc(t));
  }
  return out;
}

const RENDERERS = Object.freeze({ summary, health, trend, hotspots, risks, quality, antipatterns, deps, secrets, architecture, narrative });

/** Whether a section is rendered: selected, available, and (architecture) an SVG exported alongside. */
function renderable(key, s, opts) {
  if (!s || s.available !== true) return false;
  if (key === 'architecture') return typeof opts.architectureSvgName === 'string' && opts.architectureSvgName.trim() !== '';
  if (key === 'narrative') return typeof s.text === 'string' && s.text.trim() !== '';
  return true;
}

// --- document -----------------------------------------------------------------------------

/**
 * The report as Markdown.
 *
 * @param {object} model  the report model (SHARE-001)
 * @param {object} [options]
 * @param {string|null} [options.appVersion]   shown in the footer
 * @param {number|string|Date|null} [options.generatedAt]  footer date in milliseconds, ISO text or Date (default: now)
 * @param {string|null} [options.architectureSvgName]  file name of the architecture SVG
 *   saved next to the .md; without one the Architecture section is omitted
 * @returns {string}  ends with a newline
 */
export function renderReportMarkdown(model, options = {}) {
  const opts = { appVersion: options.appVersion ?? null, generatedAt: options.generatedAt ?? null, architectureSvgName: options.architectureSvgName ?? null };
  const m = model ?? {};
  const renderedKeys = [];
  const repoName = m.repo?.name ?? m.sections?.summary?.repoName ?? null;
  const blocks = [repoName ? `# ${esc(repoName)} health report` : '# Health report'];

  if (m.available !== true) {
    blocks.push(text(m.reason ?? 'No analysis is available.'));
  } else {
    const meta = [];
    if (m.shortSha) meta.push(`Commit ${esc(m.shortSha)}`);
    if (m.repo?.branch) meta.push(`branch ${esc(m.repo.branch)}`);
    if (m.analysedAt) meta.push(`analysed ${date(m.analysedAt)}`);
    if (meta.length) blocks.push(meta.join(' · '));

    const sections = m.sections ?? {};
    const keys = normaliseReportSections(m.options?.sections ?? Object.keys(sections), REPORT_SECTION_KEYS);
    for (const key of REPORT_DISPLAY_ORDER.filter((key) => keys.includes(key))) {
      const s = sections[key];
      if (!renderable(key, s, opts)) continue;
      renderedKeys.push(key);
      blocks.push(`## ${REPORT_SECTION_LABELS[key]}`, ...RENDERERS[key](s, opts));
    }
  }

  blocks.push('---', esc(footerFor(m, renderedKeys, opts)));
  return `${blocks.join('\n\n')}\n`;
}
