// Metric glossary (HELP-001, epic 21 NFR-041): src/shared/help/metrics.json is
// the one source for metric tooltips, the help panel and the help chatbot.
// This test fails when an entry is missing a required field, names a module or
// table that does not exist, has unordered thresholds or an unknown screen, and
// when the glossary's numbers drift from the code that computes the metric.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import metrics from '../../../../src/shared/help/metrics.json' with { type: 'json' };
import {
  SCREEN_IDS,
  DIRECTIONS,
  REQUIRED_FIELDS,
  SHORT_MAX,
  getMetric,
  metricsForScreen,
  bandFor,
  parseSchemaTables,
  validateGlossary,
} from '../../../../src/shared/help/glossary.js';
import { NAV } from '../../../../src/renderer/lib/constants.js';
import { HOTSPOT_METRICS } from '../../../../src/shared/history/hotspotMetrics.js';
import { SUBSCORE_PROVIDERS } from '../../../../src/worker/report/providers.js';
import {
  WEIGHTS_VERSION,
  WEIGHTS,
  BUS_FACTOR_TARGET,
  CHURN_TOP_SHARE,
  QUALITY_PARTS,
  BAND_CREDIT,
} from '../../../../src/shared/report/healthScore.js';
import { HEALTH_TONE_CUTOFFS, SUBSCORE_TONE_CUTOFFS, healthTone, subscoreTone } from '../../../../src/shared/report/scoreTone.js';
import { BAND_CUTOFFS } from '../../../../src/worker/transform/complexityBands.js';
import { DEFAULT_THRESHOLDS } from '../../../../src/main/queries/complexityQueries.js';
import { MIN_CO_COMMITS, MIN_CONFIDENCE, MAX_FILES_PER_COMMIT } from '../../../../src/worker/transform/cochange.js';
import { MIN_DUPLICATE_LINES } from '../../../../src/worker/transform/duplication.js';
import { MIN_MATCHED_TOKENS } from '../../../../src/shared/duplication/contract.js';
import { BLAME_AGE_BUCKETS } from '../../../../src/renderer/lib/ownershipModel.js';
import { OFF_HOURS_START_HOUR, OFF_HOURS_END_HOUR } from '../../../../src/shared/history/commitNotes.js';
import { STATS_WINDOW_DAYS } from '../../../../src/main/queries/commitHistoryQueries.js';
import { MODULE_DEPTH } from '../../../../src/worker/transform/modules.js';
import { CHOKEPOINT_SHARE } from '../../../../src/worker/transform/flowReach.js';
import { PUBLIC_API_CAP } from '../../../../src/worker/transform/entryPoints.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const schema = parseSchemaTables(fs.readFileSync(path.join(ROOT, 'docs/Data Model/Schema.ddl'), 'utf8'));
const pathExists = (p) => fs.existsSync(path.join(ROOT, p));
const ctx = { pathExists, schema };

/** A valid entry to mutate in the negative cases. */
const good = () => ({
  id: 'x_metric',
  name: 'X metric',
  short: 'A short sentence.',
  long: 'A longer explanation.',
  computedFrom: ['src/shared/report/healthScore.js', 'metric_file.loc'],
  formula: 'a × b',
  direction: 'neutral',
  thresholds: [
    { min: 0, label: 'low', tone: 'green' },
    { min: 10, label: 'high', tone: 'red' },
  ],
  screens: ['overview'],
});

const entry = (id) => {
  const e = getMetric(id);
  expect(e, `glossary entry ${id}`).not.toBeNull();
  return e;
};
const text = (e) => [e.short, e.long, e.formula ?? ''].join('\n');

describe('metrics.json (NFR-041 coverage)', () => {
  it('is a non-empty array that passes validation against the repo and Schema.ddl', () => {
    expect(Array.isArray(metrics)).toBe(true);
    expect(metrics.length).toBeGreaterThan(40);
    expect(validateGlossary(metrics, ctx)).toEqual([]);
  });

  it('knows the 19 screens (epic 21 plus Code Map, Repository Settings, Security and External Service Calls), including every sidebar screen', () => {
    expect(SCREEN_IDS).toHaveLength(19);
    for (const n of NAV) expect(SCREEN_IDS).toContain(n.id);
    for (const s of ['welcome', 'indexing', 'settings', 'repo-settings']) expect(SCREEN_IDS).toContain(s);
  });

  it('has an entry on Hotspots for every Hotspots metric in the picker', () => {
    for (const id of HOTSPOT_METRICS) expect(entry(id).screens).toContain('hotspots');
  });

  it('has an Overview entry for every health sub-score the report writes', () => {
    for (const p of SUBSCORE_PROVIDERS) {
      const e = entry(`subscore_${p.key}`);
      expect(e.screens).toContain('overview');
      expect(e.name).toBe(p.label);
    }
  });

  it('has the Security screen entries confidence, evidence and cwe (SECF-011)', () => {
    for (const id of ['confidence', 'evidence', 'cwe']) expect(entry(id).screens).toContain('security');
  });

  it('lists every metric-bearing screen at least once', () => {
    for (const s of ['overview', 'inventory', 'architecture', 'complexity', 'quality', 'deps', 'hotspots', 'history', 'diagrams', 'file', 'report', 'welcome', 'security']) {
      expect(metricsForScreen(s).length, s).toBeGreaterThan(0);
    }
  });
});

describe('validateGlossary (the NFR-041 failure modes)', () => {
  it('accepts a well-formed entry', () => {
    expect(validateGlossary([good()], ctx)).toEqual([]);
  });

  it.each(REQUIRED_FIELDS)('fails when an entry is missing %s', (field) => {
    const e = good();
    delete e[field];
    const errors = validateGlossary([e], ctx);
    expect(errors.join('\n')).toMatch(field);
  });

  it('fails when a computedFrom module path does not exist', () => {
    const e = { ...good(), computedFrom: ['src/shared/report/noSuchModule.js'] };
    expect(validateGlossary([e], ctx).join('\n')).toMatch(/noSuchModule\.js/);
  });

  it('fails when a computedFrom table or column is not in Schema.ddl', () => {
    expect(validateGlossary([{ ...good(), computedFrom: ['metric_nothing'] }], ctx).join('\n')).toMatch(/metric_nothing/);
    expect(validateGlossary([{ ...good(), computedFrom: ['metric_file.no_column'] }], ctx).join('\n')).toMatch(/no_column/);
  });

  it('fails when computedFrom is empty', () => {
    expect(validateGlossary([{ ...good(), computedFrom: [] }], ctx)).not.toEqual([]);
  });

  it('fails when a threshold set is unordered or has equal minimums', () => {
    const unordered = { ...good(), thresholds: [{ min: 10, label: 'a', tone: 'red' }, { min: 0, label: 'b', tone: 'green' }] };
    expect(validateGlossary([unordered], ctx).join('\n')).toMatch(/order/i);
    const equal = { ...good(), thresholds: [{ min: 5, label: 'a', tone: 'red' }, { min: 5, label: 'b', tone: 'green' }] };
    expect(validateGlossary([equal], ctx).join('\n')).toMatch(/order/i);
  });

  it('fails when a threshold band has no label or tone', () => {
    expect(validateGlossary([{ ...good(), thresholds: [{ min: 0, tone: 'red' }] }], ctx)).not.toEqual([]);
    expect(validateGlossary([{ ...good(), thresholds: [{ min: 0, label: 'a' }] }], ctx)).not.toEqual([]);
  });

  it('fails when a screen id is unknown, or there are no screens', () => {
    expect(validateGlossary([{ ...good(), screens: ['nowhere'] }], ctx).join('\n')).toMatch(/nowhere/);
    expect(validateGlossary([{ ...good(), screens: [] }], ctx)).not.toEqual([]);
  });

  it('fails when short is over the tooltip limit', () => {
    expect(validateGlossary([{ ...good(), short: 'x'.repeat(SHORT_MAX + 1) }], ctx).join('\n')).toMatch(/short/);
  });

  it('fails on an unknown direction', () => {
    expect(DIRECTIONS).toEqual(['higher_better', 'higher_worse', 'neutral']);
    expect(validateGlossary([{ ...good(), direction: 'up' }], ctx).join('\n')).toMatch(/direction/);
  });

  it('fails on a duplicate id', () => {
    expect(validateGlossary([good(), good()], ctx).join('\n')).toMatch(/duplicate/i);
  });
});

describe('getMetric / metricsForScreen / bandFor', () => {
  it('getMetric returns the entry by id, null when unknown', () => {
    expect(getMetric('health_score').name).toBe('Health score');
    expect(getMetric('no_such_metric')).toBeNull();
    expect(getMetric(undefined)).toBeNull();
  });

  it('metricsForScreen returns the screen\'s entries, [] for an unknown screen', () => {
    const ids = metricsForScreen('hotspots').map((m) => m.id);
    expect(ids).toContain('churn_x_complexity');
    expect(ids).toContain('bus_factor');
    expect(metricsForScreen('overview').map((m) => m.id)).toContain('health_score');
    expect(metricsForScreen('nowhere')).toEqual([]);
  });

  it('bandFor picks the band holding the value', () => {
    expect(bandFor('health_score', 85)).toMatchObject({ label: 'GOOD', tone: 'green' });
    expect(bandFor('health_score', 80)).toMatchObject({ label: 'GOOD' });
    expect(bandFor('health_score', 79.9)).toMatchObject({ label: 'FAIR', tone: 'yellow' });
    expect(bandFor('health_score', 0)).toMatchObject({ label: 'POOR', tone: 'red' });
  });

  it('bandFor honours exclusive minimums (the UI colours above a threshold)', () => {
    expect(bandFor('cyclomatic_complexity', 10)).toMatchObject({ tone: 'blue' });
    expect(bandFor('cyclomatic_complexity', 11)).toMatchObject({ tone: 'yellow' });
    expect(bandFor('cyclomatic_complexity', 20)).toMatchObject({ tone: 'yellow' });
    expect(bandFor('cyclomatic_complexity', 21)).toMatchObject({ tone: 'red' });
  });

  it('bandFor is null for unknown ids, non-numbers, values below every band and metrics without bands', () => {
    expect(bandFor('no_such_metric', 1)).toBeNull();
    expect(bandFor('health_score', null)).toBeNull();
    expect(bandFor('health_score', 'high')).toBeNull();
    expect(bandFor('health_score', -1)).toBeNull();
    expect(bandFor('churn', 10)).toBeNull();
  });
});

describe('the glossary matches the code that computes each metric', () => {
  it('health score: weights_version, equal weights, renormalisation and the badge bands', () => {
    const e = entry('health_score');
    expect(text(e)).toContain(WEIGHTS_VERSION);
    // the text says "equal weights" for the scored sub-scores; weight 0 is information only (SCORE-003)
    expect(new Set(Object.values(WEIGHTS).filter((w) => w !== 0)).size).toBe(1);
    expect(text(e)).toMatch(/equal/i);
    expect(text(e)).toMatch(/renormalis/i);
    expect(e.thresholds.map((b) => b.min)).toEqual([0, HEALTH_TONE_CUTOFFS.fair, HEALTH_TONE_CUTOFFS.good]);
    for (const b of e.thresholds) expect(healthTone(b.min)).toEqual({ tone: b.tone, label: b.label });
  });

  it('sub-scores: bar colours match subscoreTone', () => {
    for (const p of SUBSCORE_PROVIDERS) {
      const e = entry(`subscore_${p.key}`);
      expect(e.thresholds.map((b) => b.min)).toEqual([0, SUBSCORE_TONE_CUTOFFS.yellow, SUBSCORE_TONE_CUTOFFS.green]);
      // SCORE-003: a weight-0 sub-score is information only, its bar always neutral.
      const tone = (min) => (WEIGHTS[p.key] === 0 ? 'neutral' : subscoreTone(min));
      for (const b of e.thresholds) expect(tone(b.min)).toBe(b.tone);
      expect(e.direction).toBe('higher_better');
    }
  });

  it('sub-score constants appear in their text', () => {
    expect(text(entry('subscore_ownership'))).toContain(`target of ${BUS_FACTOR_TARGET}`);
    expect(text(entry('subscore_churn_concentration'))).toContain(`${CHURN_TOP_SHARE * 100}%`);
    const q = text(entry('subscore_quality'));
    for (const [part, w] of Object.entries(QUALITY_PARTS)) expect(q, part).toContain(`${Math.round(w * 100)}%`);
    const c = text(entry('subscore_complexity'));
    expect(BAND_CREDIT).toEqual({ low: 1, moderate: 1, high: 0.5, very_high: 0 });
    expect(c).toMatch(/high.*half/i);
  });

  it('hotspot score: churn × complexity', () => {
    const e = entry('churn_x_complexity');
    expect(e.formula).toBe('churn_commits × complexity_sum');
    expect(e.computedFrom).toContain('src/shared/history/hotspotMetrics.js');
    expect(e.direction).toBe('higher_worse');
  });

  it('bus factor: fewest authors owning at least half the lines', () => {
    const e = entry('bus_factor');
    expect(text(e)).toMatch(/fewest authors/i);
    expect(text(e)).toMatch(/50%/);
    expect(e.computedFrom).toContain('src/worker/transform/ownership.js');
    expect(e.direction).toBe('higher_better');
  });

  it('ownership: top owner share / bus factor', () => {
    expect(entry('ownership').formula).toBe('top_owner_share / bus_factor');
  });

  it('cyclomatic complexity: stored bands and the screen thresholds', () => {
    const e = entry('cyclomatic_complexity');
    const t = text(e);
    for (const v of Object.values(BAND_CUTOFFS)) expect(t).toContain(String(v));
    expect(e.formula).toBe('decision_points + 1');
    expect(e.thresholds.map((b) => b.min)).toEqual([1, DEFAULT_THRESHOLDS.warn, DEFAULT_THRESHOLDS.critical]);
  });

  it('co-change: support, confidence and the storage limits', () => {
    expect(entry('cochange_confidence').formula).toBe('co_commits / min(commits touching a, commits touching b)');
    expect(entry('cochange_support').formula).toBe('co_commits / commits in window');
    const t = text(entry('cochange_confidence'));
    expect(t).toContain(String(MIN_CO_COMMITS));
    expect(t).toContain(String(MIN_CONFIDENCE));
    expect(t).toContain(String(MAX_FILES_PER_COMMIT));
  });

  it('duplication: the minimum clone size (DUPACC-007: shared tokens, never physical lines)', () => {
    expect(text(entry('duplicated_lines'))).toContain(`${MIN_MATCHED_TOKENS} shared tokens`);
    expect(text(entry('clone_shared_tokens'))).toContain(`${MIN_MATCHED_TOKENS} shared tokens`);
    expect(text(entry('duplicated_lines'))).not.toContain(`${MIN_DUPLICATE_LINES} lines`);
  });

  it('blame age: bands match the Files gutter buckets', () => {
    const e = entry('blame_age');
    const mins = [0, ...BLAME_AGE_BUCKETS.slice(0, -1).map((b) => b.maxDays)];
    expect(e.thresholds.map((b) => b.min)).toEqual(mins);
    expect(e.thresholds.map((b) => b.color)).toEqual(BLAME_AGE_BUCKETS.map((b) => b.color));
    expect(e.thresholds.map((b) => b.label)).toEqual(BLAME_AGE_BUCKETS.map((b) => b.label));
  });

  it('commit history: the window and off-hours rule', () => {
    expect(text(entry('commits_window'))).toContain(`${STATS_WINDOW_DAYS} days`);
    const off = text(entry('off_hours_share'));
    expect(off).toContain(`${String(OFF_HOURS_START_HOUR).padStart(2, '0')}:00`);
    expect(off).toContain(`${String(OFF_HOURS_END_HOUR).padStart(2, '0')}:00`);
  });

  it('flow reach (epic 27, NFR-041 / NFR-055): flow reach, chokepoint, entry point and approximate reach', () => {
    const reach = entry('flow_reach');
    expect(reach.computedFrom).toContain('metric_flow_file.reach_prod');
    expect(reach.screens).toEqual(expect.arrayContaining(['hotspots', 'file']));
    // NFR-055: reach is a lower bound, weak reach is separate, hidden paths named.
    expect(text(reach)).toMatch(/lower bound/i);
    expect(text(reach)).toMatch(/name-only/i);
    expect(text(reach)).toMatch(/dependency injection/i);
    expect(text(reach)).toMatch(/test/i);

    const choke = entry('chokepoint');
    expect(text(choke)).toContain(`${CHOKEPOINT_SHARE * 100}%`);
    expect(text(choke)).toMatch(/dominat/i);
    expect(choke.computedFrom).toContain('src/worker/transform/flowReach.js');

    const ep = entry('entry_point');
    for (const k of ['HTTP route', 'main', 'CLI', 'public API', 'test']) expect(text(ep), k).toMatch(new RegExp(k, 'i'));
    expect(text(ep)).toContain(String(PUBLIC_API_CAP));
    expect(ep.computedFrom).toContain('metric_entry_point');

    const approx = entry('approximate_reach');
    expect(text(approx)).toMatch(/import/i);
    expect(text(approx)).toMatch(/lower bound/i);
    expect(approx.computedFrom).toContain('metric_flow_file.approximate');

    for (const id of ['flow_reach', 'chokepoint', 'entry_point', 'approximate_reach']) {
      expect(entry(id).computedFrom).toContain('src/main/queries/flowQueries.js');
    }
  });

  it('modules: instability formula and module depth', () => {
    expect(entry('instability').formula).toBe('fan_out / (fan_in + fan_out)');
    expect(text(entry('fan_in'))).toContain(`first ${MODULE_DEPTH} folders`);
  });
});
