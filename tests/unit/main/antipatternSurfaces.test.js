// XLAP-030 (epic 41 §3.7 / FR-214): anti-patterns in Help, the glossary, Ask
// and the shareable report.
//   1. quality.md explains the Anti-patterns panel, reach, dismissal and the
//      empty state; the glossary has anti-pattern, maturity, fingerprint,
//      noise budget and resolved call.
//   2. Ask has an anti-patterns context source and the report an Anti-patterns
//      section. Both show `warning` and `default` findings only and read
//      through the dismissal helper (via antipatternQueries), so a dismissal
//      hides a finding at once.
//   3. The panel (UI), the help screen context, Ask and the report agree on
//      the counts, before and after a dismissal.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getMetric, allMetrics, validateGlossary, parseSchemaTables } from '../../../src/shared/help/glossary.js';
import { validateHelp } from '../../../src/shared/help/helpContent.js';
import {
  ASK_CONTEXT_SOURCES,
  ANTIPATTERN_SOURCE_ID,
  isAntipatternQuestion,
  isEgressQuestion,
  antipatternContext,
  gatherAskContext,
} from '../../../src/main/ai/askContextSources.js';
import { getAntipatternStats, getAntipatternGroups } from '../../../src/main/queries/antipatternQueries.js';
import { dismissFinding, restoreFinding } from '../../../src/main/queries/antipatternDismissals.js';
import { antipatternGroupsView } from '../../../src/renderer/lib/antipatternModel.js';
import { buildScreenContext } from '../../../src/main/help/screenContext.js';
import { buildReportModel } from '../../../src/main/report/reportModel.js';
import { REPORT_SECTION_KEYS, REPORT_SECTION_LABELS, DEFAULT_REPORT_SETTINGS } from '../../../src/shared/report/reportSections.js';
import { renderReportMarkdown } from '../../../src/shared/report/reportMarkdown.js';
import { renderReportHtml, renderedSectionKeys } from '../../../src/shared/report/reportHtml.js';
import { antipatternCheckedText } from '../../../src/shared/report/antipatternText.js';
import { makeTempDb, seedCommit, seedMetrics, seedReport, COMMIT_A } from './queries/seedInsightDb.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

// --- fixture -------------------------------------------------------------------------------

const SELF = 'logic/self-assign-or-compare';
const DUP = 'logic/duplicate-condition';
const FLOAT = 'async/floating-promise';

function addFinding(db, f) {
  return Number(
    db
      .prepare(
        `INSERT INTO metric_antipattern_finding (commit_sha, path, start_line, end_line, rule_id, theme, category, language,
           severity, maturity, confidence, evidence, entry_points_reached, reach, symbol_id, fingerprint, suppressed, suppression)
         VALUES (@commitSha, @path, @line, @line, @rule, @theme, 'correctness', @language, @severity, @maturity, 'high',
           @evidence, @ep, @reach, NULL, @fp, @suppressed, @suppression)`,
      )
      .run({
        commitSha: COMMIT_A,
        language: f.path.endsWith('.py') ? 'python' : 'javascript',
        evidence: '[{"kind":"Assign","name":"x"}]',
        suppressed: 0,
        suppression: null,
        ...f,
      }).lastInsertRowid,
  );
}

/** Shown: 5 default (one a noise-budget summary row) + 1 warning. Hidden: audit, dismissed, inline and noise-budget suppressed. */
function seedFindings(db) {
  addFinding(db, { path: 'src/a.js', line: 3, rule: SELF, theme: 'logic', severity: 'warning', maturity: 'default', ep: 2, reach: 'call', fp: 'fp-a1' });
  addFinding(db, { path: 'src/a.js', line: 4, rule: DUP, theme: 'logic', severity: 'error', maturity: 'default', ep: 2, reach: 'call', fp: 'fp-a2' });
  addFinding(db, { path: 'src/b.js', line: 2, rule: SELF, theme: 'logic', severity: 'warning', maturity: 'default', ep: 1, reach: 'call', fp: 'fp-b3' });
  addFinding(db, { path: 'src/b.js', line: 5, rule: 'collections/mutate-while-iterating', theme: 'collections', severity: 'warning', maturity: 'warning', ep: 1, reach: 'import', fp: 'fp-w' });
  addFinding(db, { path: 'app/c.py', line: 1, rule: 'error-handling/swallowed-exception', theme: 'error-handling', severity: 'error', maturity: 'default', ep: 0, reach: 'none', fp: 'fp-c5' });
  addFinding(db, {
    path: 'src/a.js', line: 6, rule: FLOAT, theme: 'async', severity: 'warning', maturity: 'default', ep: 0, reach: 'none', fp: 'fp-nb',
    evidence: '[{"kind":"Call","name":"save"},{"kind":"noise_budget","findings":3,"budget":1}]',
  });
  for (const line of [7, 8]) {
    addFinding(db, { path: 'src/a.js', line, rule: FLOAT, theme: 'async', severity: 'warning', maturity: 'default', ep: 0, reach: 'none', fp: `fp-nb-${line}`, suppressed: 1, suppression: 'noise_budget' });
  }
  addFinding(db, { path: 'src/a.js', line: 1, rule: DUP, theme: 'logic', severity: 'warning', maturity: 'audit', ep: 5, reach: 'call', fp: 'fp-audit' });
  addFinding(db, { path: 'src/a.js', line: 2, rule: SELF, theme: 'logic', severity: 'error', maturity: 'default', ep: 9, reach: 'call', fp: 'fp-dis' });
  addFinding(db, { path: 'src/a.js', line: 5, rule: SELF, theme: 'logic', severity: 'error', maturity: 'default', ep: 9, reach: 'call', fp: 'fp-inline', suppressed: 1, suppression: 'inline' });
  dismissFinding(db, { commitSha: COMMIT_A, fingerprint: 'fp-dis', reason: 'not_a_problem', now: 1 });
}

const A_JS = ['let x = 1;', 'x = x;', 'x = x;', 'if (a) {} else if (a) {}', 'x = x;', 'save();', 'save();', 'save();', ''].join('\n');
const FILES = [
  { path: 'src/a.js', content: A_JS },
  { path: 'src/b.js', content: 'let y = 2;\ny = y;\n\n\nfor (const k of ks) ks.push(k);\n' },
  { path: 'app/c.py', content: 'try:\n    go()\nexcept Exception:\n    pass\n' },
];

async function seedRepo() {
  const t = makeTempDb();
  seedCommit(t.db, { commitSha: COMMIT_A, files: FILES });
  await seedMetrics(t.db, COMMIT_A);
  await seedReport(t.db, COMMIT_A);
  // Hand-written findings, so every count is known (Transform's own are replaced).
  t.db.prepare('DELETE FROM metric_antipattern_finding WHERE commit_sha = ?').run(COMMIT_A);
  seedFindings(t.db);
  return t;
}

// --- 1. help text and glossary -------------------------------------------------------------

describe('quality.md: the Anti-patterns panel (FR-214)', () => {
  const help = read('src/shared/help/screens/quality.md');

  it('is valid screen help', () => {
    expect(validateHelp('quality', help)).toEqual([]);
  });

  it('explains the panel, its order and what a row shows', () => {
    expect(help).toMatch(/\*\*Anti-patterns · ordered by consequence\*\*/);
    for (const part of ['consequence', 'evidence', 'fix']) expect(help.toLowerCase()).toContain(part);
    expect(help).toMatch(/only `warning` and `default`|`warning` or `default`/);
  });

  it('explains reach', () => {
    expect(help).toMatch(/\*\*Reached from\*\* N entry points/);
    expect(help).toMatch(/entry points/);
    expect(help).toMatch(/\*\*No production entry point reaches it\*\*/);
  });

  it('explains dismissal and restoring', () => {
    for (const label of ['**Not a problem**', '**Intended**', '**Undo**', '**Dismissed findings**']) expect(help).toContain(label);
    expect(help).toMatch(/fingerprint/i);
    expect(help).toMatch(/never (writes to|modif\w+|changes) the analysed repository/i);
  });

  it('explains the noise budget and the empty state', () => {
    expect(help).toMatch(/noise budget/i);
    expect(help).toContain('Nothing worth flagging.');
  });
});

describe('glossary: anti-pattern terms (FR-214)', () => {
  const IDS = {
    antipattern: /anti-pattern/i,
    antipattern_maturity: /maturity/i,
    antipattern_fingerprint: /fingerprint/i,
    noise_budget: /noise budget/i,
    resolved_call: /resolved call/i,
  };

  it.each(Object.keys(IDS))('has %s, on the Code Quality screen', (id) => {
    const e = getMetric(id);
    expect(e, id).not.toBeNull();
    expect(e.name).toMatch(IDS[id]);
    expect(e.screens).toContain('quality');
  });

  it('the maturity entry names audit, warning and default and what each means', () => {
    const t = `${getMetric('antipattern_maturity').short} ${getMetric('antipattern_maturity').long}`;
    for (const m of ['audit', 'warning', 'default']) expect(t).toContain(m);
    expect(t).toMatch(/scored/);
  });

  it('the entries pass glossary validation', () => {
    const schema = parseSchemaTables(read('docs/Data Model/Schema.ddl'));
    const ctx = { schema, pathExists: (p) => fs.existsSync(path.join(ROOT, p)) };
    expect(validateGlossary(allMetrics().filter((m) => m.id in IDS), ctx)).toEqual([]);
  });
});

// --- 2. Ask source and report section ------------------------------------------------------

describe('Ask: the anti-patterns context source', () => {
  let t;
  beforeEach(async () => {
    t = await seedRepo();
  });
  afterEach(() => t?.cleanup());

  it('is registered next to the destination inventory', () => {
    expect(ASK_CONTEXT_SOURCES.map((s) => s.id)).toContain(ANTIPATTERN_SOURCE_ID);
    expect(ANTIPATTERN_SOURCE_ID).toBe('antipatterns');
  });

  it.each([
    'What anti-patterns does this code have?',
    'Are there any antipatterns in the async code?',
    'Where are exceptions swallowed?',
    'Any floating promises?',
    'Which findings did I dismiss?',
  ])('matches %p', (q) => expect(isAntipatternQuestion(q)).toBe(true));

  it.each(['How does login work?', 'What external services does this call?'])('does not match %p', (q) => {
    expect(isAntipatternQuestion(q)).toBe(false);
  });

  it('lists only warning and default findings that are not suppressed or dismissed', () => {
    const c = antipatternContext(t.db, { commitSha: COMMIT_A });
    expect(c.id).toBe('antipatterns');
    expect(c.count).toBe(6);
    expect(c.text).toMatch(/6 anti-pattern findings/);
    expect(c.text).not.toMatch(/src\/a\.js:1\b/); // audit
    expect(c.text).not.toMatch(/src\/a\.js:2\b/); // dismissed
    expect(c.text).not.toMatch(/src\/a\.js:5\b/); // suppressed inline
    expect(c.text).toMatch(/src\/b\.js:5/); // warning maturity is shown
    expect(c.text).toMatch(/noise budget/);
    expect(c.text).not.toMatch(/audit/);
  });

  it('sees a dismissal at once, and a restore', () => {
    dismissFinding(t.db, { commitSha: COMMIT_A, fingerprint: 'fp-a1', reason: 'intended', now: 2 });
    expect(antipatternContext(t.db, { commitSha: COMMIT_A }).count).toBe(5);
    restoreFinding(t.db, 'fp-a1');
    expect(antipatternContext(t.db, { commitSha: COMMIT_A }).count).toBe(6);
  });

  it('gives the empty state when nothing is shown', () => {
    t.db.prepare("UPDATE metric_antipattern_finding SET maturity = 'audit'").run();
    const c = antipatternContext(t.db, { commitSha: COMMIT_A });
    expect(c.count).toBe(0);
    // QFP-004: the shared checked text; this fixture has no rule for its languages.
    const { checked } = getAntipatternStats(t.db, COMMIT_A);
    expect(c.text).toBe(`No anti-pattern findings. ${antipatternCheckedText({ ...checked, findings: 0 })}`);
  });

  it('adds the findings, with citable snippets, to an anti-pattern question only', () => {
    const r = gatherAskContext(t.db, { question: 'What anti-patterns are there?', commitSha: COMMIT_A, tokenBudget: 4000 });
    expect(r.sources.map((s) => s.id)).toEqual(['antipatterns']);
    expect(r.snippets.length).toBeGreaterThan(0);
    for (const s of r.snippets) expect(s.source).toBe('antipatterns');
    expect(gatherAskContext(t.db, { question: 'How does login work?', commitSha: COMMIT_A, tokenBudget: 4000 }).sources).toEqual([]);
    expect(isEgressQuestion('What anti-patterns are there?')).toBe(false);
  });

  it('reads findings through antipatternQueries (and so the dismissal helper), not the table', () => {
    const src = read('src/main/ai/askContextSources.js');
    expect(src).toMatch(/from '\.\.\/queries\/antipatternQueries\.js'/);
    expect(src).not.toMatch(/metric_antipattern_finding/);
  });
});

describe('Share report: the Anti-patterns section', () => {
  let t;
  beforeEach(async () => {
    t = await seedRepo();
  });
  afterEach(() => t?.cleanup());

  const section = () => buildReportModel(t.db, COMMIT_A, { sections: ['antipatterns'] }).sections.antipatterns;

  it('is a report section, after Code quality, on by default', () => {
    expect(REPORT_SECTION_KEYS).toContain('antipatterns');
    expect(REPORT_SECTION_KEYS.indexOf('antipatterns')).toBe(REPORT_SECTION_KEYS.indexOf('quality') + 1);
    expect(REPORT_SECTION_LABELS.antipatterns).toBe('Anti-patterns');
    expect(DEFAULT_REPORT_SETTINGS.sections).toContain('antipatterns');
  });

  it('counts only warning and default findings that are not suppressed or dismissed', () => {
    const s = section();
    expect(s.available).toBe(true);
    expect(s.total).toBe(6);
    expect(s.byMaturity).toEqual({ default: 5, warning: 1 });
    expect(s.noiseBudgetRules).toBe(1);
    expect(s.byRule.reduce((n, r) => n + r.count, 0)).toBe(6);
    expect(s.byRule.map((r) => r.maturity)).not.toContain('audit');
    expect(s.paths.reduce((n, p) => n + p.count, 0)).toBe(6);
  });

  it('has rule names and paths only: no evidence, names or source', () => {
    const json = JSON.stringify(section());
    expect(json).not.toMatch(/"evidence"|"fingerprint"|save|"name"/);
  });

  it('sees a dismissal at once', () => {
    dismissFinding(t.db, { commitSha: COMMIT_A, fingerprint: 'fp-w', reason: 'intended', now: 2 });
    expect(section().total).toBe(5);
    expect(section().byMaturity).toEqual({ default: 5, warning: 0 });
  });

  it('renders in Markdown and HTML, after Code quality', () => {
    const m = buildReportModel(t.db, COMMIT_A, { sections: ['quality', 'antipatterns'] });
    const md = renderReportMarkdown(m);
    expect(md).toContain('## Anti-patterns');
    expect(md).toMatch(/6 findings/);
    expect(md.indexOf('## Anti-patterns')).toBeGreaterThan(md.indexOf('## Code quality'));
    expect(renderedSectionKeys(m)).toEqual(['quality', 'antipatterns']);
    expect(renderReportHtml(m)).toMatch(/data-section="antipatterns"/);
  });

  it('renders the empty state when nothing is shown', () => {
    t.db.prepare("UPDATE metric_antipattern_finding SET maturity = 'audit'").run();
    const m = buildReportModel(t.db, COMMIT_A, { sections: ['antipatterns'] });
    expect(m.sections.antipatterns.total).toBe(0);
    // QFP-004: the shared checked text, never "Nothing worth flagging" with zero rules.
    expect(renderReportMarkdown(m)).toContain(antipatternCheckedText({ ...m.sections.antipatterns.checked, findings: 0 }));
  });

  it('reads findings through antipatternQueries (and so the dismissal helper), not the table', () => {
    const src = read('src/main/report/reportModel.js');
    expect(src).toMatch(/from '\.\.\/queries\/antipatternQueries\.js'/);
    expect(src).not.toMatch(/metric_antipattern_finding/);
  });
});

// --- 3. counts agree -----------------------------------------------------------------------

describe('UI, help, Ask and report agree on the anti-pattern counts', () => {
  let t;
  beforeEach(async () => {
    t = await seedRepo();
  });
  afterEach(() => t?.cleanup());

  function counts() {
    const stats = getAntipatternStats(t.db, COMMIT_A);
    const panelRows = antipatternGroupsView(getAntipatternGroups(t.db, COMMIT_A)).rows.length;
    const help = buildScreenContext(t.db, { screen: 'quality' }, { commitSha: COMMIT_A });
    const ask = antipatternContext(t.db, { commitSha: COMMIT_A });
    const report = buildReportModel(t.db, COMMIT_A, { sections: ['antipatterns'] }).sections.antipatterns;
    return {
      ui: stats.total,
      panelRows,
      help: help.facts.antipatternCount,
      helpText: help.text,
      ask: ask.count,
      report: report.total,
      byMaturity: { ui: stats.byMaturity, report: report.byMaturity },
    };
  }

  it('agrees on the shown count and its maturity split', () => {
    const c = counts();
    expect(c.ui).toBe(6);
    expect([c.panelRows, c.help, c.ask, c.report]).toEqual([6, 6, 6, 6]);
    expect(c.byMaturity.report).toEqual({ default: c.byMaturity.ui.default, warning: c.byMaturity.ui.warning });
    expect(c.helpText).toMatch(/Anti-patterns: 6 shown/);
  });

  it('still agrees after a dismissal and a restore', () => {
    dismissFinding(t.db, { commitSha: COMMIT_A, fingerprint: 'fp-c5', reason: 'not_a_problem', now: 3 });
    let c = counts();
    expect([c.ui, c.panelRows, c.help, c.ask, c.report]).toEqual([5, 5, 5, 5, 5]);
    restoreFinding(t.db, 'fp-c5');
    c = counts();
    expect([c.ui, c.panelRows, c.help, c.ask, c.report]).toEqual([6, 6, 6, 6, 6]);
  });

  it('agrees on zero, with the same empty-state numbers', () => {
    t.db.prepare("UPDATE metric_antipattern_finding SET maturity = 'audit'").run();
    const c = counts();
    expect([c.ui, c.panelRows, c.help, c.ask, c.report]).toEqual([0, 0, 0, 0, 0]);
    const stats = getAntipatternStats(t.db, COMMIT_A);
    const report = buildReportModel(t.db, COMMIT_A, { sections: ['antipatterns'] }).sections.antipatterns;
    expect(report.checked).toEqual(stats.checked);
  });
});
