// XLAP-029 (epic 41 §3.7a, FR-219): the Assumptions & scoring help section.
//   AC1  the help screen model renders the register grouped by area, and every
//        health sub-score and every Code Quality part with its weight, limit,
//        formula, what counts and what does not, input assumptions, plus the
//        scoring-method history;
//   AC3  metrics.json's health_score and subscore_quality text is produced by
//        the generator (scripts/generate-assumptions.mjs), and the drift check
//        fails when the committed entries differ from it;
//   AC4  the register entries Ask about this screen (the help chatbot) is given
//        for a "why was this flagged / scored" question.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import * as healthScore from '../../../../src/shared/report/healthScore.js';
import {
  ASSUMPTIONS_TITLE,
  AREA_TITLES,
  assumptionsHelp,
  registerEntries,
  getAssumption,
  assumptionsForQuestion,
  isAssumptionQuestion,
  ASSUMPTIONS_FOR_QUESTION_MAX,
} from '../../../../src/shared/help/assumptionsHelp.js';
import {
  AREAS,
  METRICS_PATH,
  GENERATED_METRIC_IDS,
  collectSources,
  loadManual,
  loadMetrics,
  loadRegister,
  generateScoreMetrics,
  applyGeneratedMetrics,
  checkAssumptions,
} from '../../../../src/shared/help/assumptionsGenerator.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const SUBSCORES = Object.keys(healthScore.WEIGHTS);
const PARTS = Object.keys(healthScore.QUALITY_PARTS);
const CARD_FIELDS = ['weight', 'limit', 'formula', 'counts', 'notCounted', 'inputs'];

describe('Assumptions & scoring help screen model (AC1)', () => {
  const help = assumptionsHelp();

  it('is titled Assumptions & scoring', () => {
    expect(ASSUMPTIONS_TITLE).toBe('Assumptions & scoring');
    expect(help.title).toBe(ASSUMPTIONS_TITLE);
  });

  it('has a card for every health sub-score with every field filled in', () => {
    expect(help.subscores.map((s) => s.key)).toEqual(SUBSCORES);
    for (const s of help.subscores) {
      for (const f of CARD_FIELDS) {
        const v = s[f];
        const text = Array.isArray(v) ? v.join(' ') : v;
        expect(typeof text, `${s.key}.${f}`).toBe('string');
        expect(text.trim().length, `${s.key}.${f}`).toBeGreaterThan(0);
      }
      expect(s.anchor).toBe(`health.${s.key}`);
      expect(s.weight).toContain(String(healthScore.WEIGHTS[s.key]));
    }
  });

  it('gives each sub-score its glossary formula and its healthScore.js constants as limits', () => {
    const by = new Map(help.subscores.map((s) => [s.key, s]));
    expect(by.get('ownership').formula).toContain(`min(bus_factor, ${healthScore.BUS_FACTOR_TARGET})`);
    expect(by.get('secrets').limit.join(' ')).toContain(String(healthScore.SECRET_PROVIDER_CREDIT));
    expect(by.get('complexity').limit.join(' ')).toContain('very_high');
    expect(by.get('dependencies').limit.join(' ')).toContain(String(healthScore.DEPENDENCY_DIRECT_WEIGHT));
    // Every generated health constant is shown on some sub-score card.
    const shown = new Set(help.subscores.flatMap((s) => s.entryIds));
    for (const e of registerEntries().filter((x) => x.id.startsWith('health.constant.'))) expect(shown.has(e.id), e.id).toBe(true);
  });

  it('has a card for every Code Quality part with weight, limit, formula, what counts and what does not, and input assumptions', () => {
    expect(help.parts.map((p) => p.key)).toEqual(PARTS);
    for (const p of help.parts) {
      for (const f of CARD_FIELDS) {
        const v = p[f];
        const text = Array.isArray(v) ? v.join(' ') : v;
        expect(typeof text, `${p.key}.${f}`).toBe('string');
        expect(text.trim().length, `${p.key}.${f}`).toBeGreaterThan(0);
      }
      expect(p.anchor).toBe(`quality.${p.key}`);
      expect(p.weight).toContain(`${Math.round(healthScore.QUALITY_PARTS[p.key] * 1000) / 10} %`);
      const limit = healthScore.QUALITY_LIMITS[p.key];
      if (limit !== undefined) expect(p.limit).toContain(p.key === 'duplication' ? `${limit * 100} %` : String(limit));
    }
    const by = new Map(help.parts.map((p) => [p.key, p]));
    expect(by.get('dead_code').notCounted).toMatch(/not analysed/i);
    expect(by.get('antipatterns').counts).toMatch(/default/);
    expect(by.get('antipatterns').formula).toContain(String(healthScore.SMELL_POINTS.error));
  });

  it('shows the scoring-method history with the weights_version in use first', () => {
    expect(help.history.current).toBe(healthScore.WEIGHTS_VERSION);
    expect(help.history.versions[0].version).toBe(healthScore.WEIGHTS_VERSION);
    expect(help.history.versions[0].current).toBe(true);
    const versions = help.history.versions.map((v) => v.version);
    for (const id of registerEntries().filter((e) => e.id.startsWith('health.history.')).map((e) => e.id.slice('health.history.'.length))) {
      expect(versions).toContain(id);
    }
    for (const v of help.history.versions) expect(v.statement.length).toBeGreaterThan(0);
  });

  it('renders every register entry once, grouped by area in register area order', () => {
    expect(help.areas.map((a) => a.area)).toEqual([...AREAS].filter((a) => registerEntries().some((e) => e.area === a)));
    for (const a of help.areas) expect(a.title).toBe(AREA_TITLES[a.area]);
    const shown = help.areas.flatMap((a) => a.groups.flatMap((g) => g.entries.map((e) => e.id)));
    expect(shown.sort()).toEqual(registerEntries().map((e) => e.id).sort());
    for (const a of help.areas) for (const g of a.groups) for (const e of g.entries) expect(e.area).toBe(a.area);
  });

  it('looks entries up by id', () => {
    expect(getAssumption('quality.tests')?.area).toBe('quality score');
    expect(getAssumption('nope')).toBeNull();
  });
});

describe('metrics.json score entries are generated (AC3)', () => {
  it('generates health_score and subscore_quality from healthScore.js and the register', () => {
    expect(GENERATED_METRIC_IDS).toEqual(['health_score', 'subscore_quality']);
    const { metrics, problems } = generateScoreMetrics(collectSources(), loadManual(), loadMetrics());
    expect(problems).toEqual([]);
    expect(Object.keys(metrics).sort()).toEqual(['health_score', 'subscore_quality']);
    expect(metrics.subscore_quality.formula).toBe(
      Object.entries(healthScore.QUALITY_PARTS).map(([k, w]) => `${w} × ${k}`).join(' + '),
    );
    expect(metrics.health_score.long).toContain(`weights_version ${healthScore.WEIGHTS_VERSION}`);
    for (const id of GENERATED_METRIC_IDS) expect(metrics[id].generatedBy).toBe('scripts/generate-assumptions.mjs');
  });

  it('the committed metrics.json entries equal the generator output', () => {
    const { metrics } = generateScoreMetrics(collectSources(), loadManual(), loadMetrics());
    const committed = new Map(loadMetrics().map((m) => [m.id, m]));
    for (const id of GENERATED_METRIC_IDS) {
      for (const [field, value] of Object.entries(metrics[id])) expect(committed.get(id)[field], `${id}.${field}`).toBe(value);
    }
  });

  it('follows a healthScore.js change into the generated text', () => {
    const sources = collectSources();
    sources.score.QUALITY_PARTS = { ...sources.score.QUALITY_PARTS, tests: 0.35, duplication: 0.2 };
    sources.score.WEIGHTS_VERSION = 'provisional-11';
    const manual = loadManual();
    manual.entries.push({ id: 'health.history.provisional-11', area: 'health score', summary: 'reweighted tests', statement: 's', why: 'w', effect: 'e', source: 'src/shared/report/healthScore.js' });
    const { metrics } = generateScoreMetrics(sources, manual, loadMetrics());
    expect(metrics.subscore_quality.formula).toContain('0.35 × tests');
    expect(metrics.subscore_quality.long).toContain('tests 35%');
    expect(metrics.health_score.long).toContain('weights_version provisional-11');
    expect(metrics.health_score.long).toContain('provisional-11 reweighted tests');
  });

  it('fails the drift check when a generated metrics.json entry is edited by hand', () => {
    const metrics = loadMetrics();
    metrics.find((m) => m.id === 'subscore_quality').long += ' Edited.';
    const problems = checkAssumptions({ sources: collectSources(), manual: loadManual(), metrics, register: loadRegister(), root });
    expect(problems.join('\n')).toMatch(/metrics\.json subscore_quality differs from the generator output/);
    const m2 = loadMetrics();
    m2.find((m) => m.id === 'health_score').short = 'Hand-written.';
    const p2 = checkAssumptions({ sources: collectSources(), manual: loadManual(), metrics: m2, register: loadRegister(), root });
    expect(p2.join('\n')).toMatch(/metrics\.json health_score differs from the generator output/);
  });

  it('rewrites only the generated fields of metrics.json, keeping the rest of the file and its line endings', () => {
    const text = fs.readFileSync(METRICS_PATH, 'utf8');
    const eol = text.includes('\r\n') ? '\r\n' : '\n';
    const generated = { health_score: { short: 'New short.', long: 'New long.', formula: 'f', generatedBy: 'scripts/generate-assumptions.mjs' } };
    const out = applyGeneratedMetrics(text, generated);
    const parsed = JSON.parse(out);
    const hs = parsed.find((m) => m.id === 'health_score');
    expect(hs).toMatchObject(generated.health_score);
    expect(parsed.length).toBe(JSON.parse(text).length);
    expect(parsed.filter((m) => m.id !== 'health_score')).toEqual(JSON.parse(text).filter((m) => m.id !== 'health_score'));
    expect(out.split(eol).length).toBe(text.split(eol).length + (JSON.parse(text).find((m) => m.id === 'health_score').generatedBy ? 0 : 1));
    // Applying the real generator output to the committed file changes nothing.
    const { metrics } = generateScoreMetrics(collectSources(), loadManual(), loadMetrics());
    expect(applyGeneratedMetrics(text, metrics)).toBe(text);
  });

  it('the script writes metrics.json (checked on a copy)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'metrics-'));
    try {
      const copy = path.join(dir, 'metrics.json');
      const text = fs.readFileSync(METRICS_PATH, 'utf8');
      fs.writeFileSync(copy, text.replace(/"short": "Overall code health[^"]*"/, '"short": "stale"'));
      const { metrics } = generateScoreMetrics(collectSources(), loadManual(), loadMetrics());
      const fixed = applyGeneratedMetrics(fs.readFileSync(copy, 'utf8'), metrics);
      expect(fixed).toBe(text);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('register entries for a help question (AC4)', () => {
  it('recognises why / why-not questions about findings and scores', () => {
    for (const q of [
      'Why was this empty catch not flagged?',
      'Why is the quality score so low?',
      "Why wasn't this file counted as dead code?",
      'How is the tests part scored?',
      'What does the anti-patterns part not count?',
    ]) {
      expect(isAssumptionQuestion(q), q).toBe(true);
    }
    for (const q of ['Which sub-score is the lowest?', 'Which is lowest?', 'Quality?', 'Where is the settings button?']) {
      expect(isAssumptionQuestion(q), q).toBe(false);
    }
  });

  it('picks the most relevant register entries, at most the cap', () => {
    const dead = assumptionsForQuestion("Why wasn't this file counted as dead code?");
    expect(dead.length).toBeGreaterThan(0);
    expect(dead.length).toBeLessThanOrEqual(ASSUMPTIONS_FOR_QUESTION_MAX);
    expect(dead.map((e) => e.id)).toContain('quality.dead_code');
    const swallowed = assumptionsForQuestion('Why was this empty catch block without a variable not flagged as a swallowed exception?');
    expect(swallowed.some((e) => e.id.startsWith('antipatterns.excuse.error-handling/swallowed-exception'))).toBe(true);
    const tests = assumptionsForQuestion('How is the tests part of the quality score scored?');
    expect(tests.map((e) => e.id)).toContain('quality.tests');
    for (const e of tests) expect(Object.keys(e)).toEqual(['id', 'area', 'statement', 'why', 'effect', 'source']);
  });

  it('gives nothing for questions that are not about why something was flagged or scored', () => {
    expect(assumptionsForQuestion('Which sub-score is the lowest?')).toEqual([]);
    expect(assumptionsForQuestion('')).toEqual([]);
  });
});
