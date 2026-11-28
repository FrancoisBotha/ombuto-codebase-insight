// XLAP-033 (epic 41 closeout): labels, gate decisions, timing, fingerprint
// stability, before / after scores, verification and the code map.
//
// scripts/antipatterns/labels/runs/closeout.json records the closeout run
// (ids, labels and counts only, NFR-076); the epic's §13 holds the closeout
// report. These tests check the record against the committed label files,
// the catalogue, maturity.json and the scoring constants, and check that the
// epic and the code map were closed out.
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadAntipatternCatalogue, SCRIPT_HOST_LANGUAGES } from '../../../src/shared/antipatterns/catalogue.js';
import { GATES, readLabelDir, collectLabels, pairStats } from '../../../src/shared/antipatterns/gates.js';
import { WEIGHTS_VERSION } from '../../../src/shared/report/healthScore.js';
import { NFR_073_LIMIT } from '../../../scripts/antipatterns/benchmark.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const LABELS_DIR = path.join(root, 'scripts/antipatterns/labels');
const CLOSEOUT_PATH = path.join(LABELS_DIR, 'runs/closeout.json');
const ROUND2_PATH = path.join(LABELS_DIR, 'runs/round-2.json');
const EPIC = path.join(root, 'docs/Epics/epic_41_CROSS_LANGUAGE_ANTI_PATTERNS.md');
const MAP_DIR = path.join(root, 'docs/Code Map');
const HEX40 = /^[0-9a-f]{40}$/;
const SHOWN = new Set(['warning', 'default']);

const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const exists = (p) => fs.existsSync(p);
const closeout = () => readJson(CLOSEOUT_PATH);
const pk = (rule, language) => `${rule}\u0000${language}`;

function closeoutSection() {
  const text = fs.readFileSync(EPIC, 'utf8');
  const s13 = text.slice(text.indexOf('## 13. Implementation Notes'));
  const at = s13.indexOf('### Closeout (XLAP-033');
  expect(at, 'epic §13 has a closeout section').toBeGreaterThan(-1);
  return s13.slice(at);
}

/** The table row of the closeout section that names the rule × language. */
function pairRow(section, rule, language) {
  return section.split('\n').find((l) => l.startsWith('|') && l.includes(`\`${rule}\``) && l.split('|')[2]?.trim() === language);
}

/** Stats over the named reviewers' labels only. */
function statsOf(reviewers) {
  const { labels, reviews } = collectLabels(readLabelDir(LABELS_DIR));
  const mine = new Set(reviewers);
  return pairStats(
    labels.filter((l) => mine.has(l.reviewer)),
    reviews.filter((r) => mine.has(r.reviewer)),
  );
}

let catalogue;
let languages;
beforeAll(() => {
  catalogue = loadAntipatternCatalogue({ includeRemoved: true });
  languages = [...new Set([...catalogue.languages, ...SCRIPT_HOST_LANGUAGES])];
});

describe('AC1: §13 records per rule × language labels, gate decisions, timing, fingerprint stability and before / after scores', () => {
  it('the closeout record exists and is for XLAP-033', () => {
    expect(exists(CLOSEOUT_PATH)).toBe(true);
    expect(closeout()).toMatchObject({ kind: 'insight-antipattern-closeout', version: 1, ticket: 'XLAP-033' });
  });

  it('re-ran the harness over every round-2 repo and records each head', () => {
    const names = closeout().corpus.map((c) => c.repo);
    for (const c of readJson(ROUND2_PATH).corpus) expect(names, c.repo).toContain(c.repo);
    for (const c of closeout().corpus) {
      expect(c.head, c.repo).toMatch(HEX40);
      expect(Number.isInteger(c.findings), c.repo).toBe(true);
      expect(closeoutSection(), c.repo).toContain(c.repo);
    }
  });

  it('has one pair entry per rule × language, with the labels both rounds committed', () => {
    const r1 = statsOf(['claude-a', 'claude-b']);
    const r2 = statsOf(['claude-c', 'claude-d']);
    const pairs = closeout().pairs;
    expect(pairs.length).toBe(catalogue.rules.length * languages.length);
    for (const rule of catalogue.byId.keys()) {
      for (const language of languages) {
        const p = pairs.find((x) => x.rule === rule && x.language === language);
        expect(p, `${rule} × ${language}`).toBeDefined();
        expect(p.labels.round1, `${rule} × ${language} round 1`).toBe(r1.get(pk(rule, language))?.labels ?? 0);
        expect(p.labels.round2, `${rule} × ${language} round 2`).toBe(r2.get(pk(rule, language))?.labels ?? 0);
        expect(Number.isInteger(p.closeoutFindings)).toBe(true);
      }
    }
  });

  it('each gate decision matches the catalogue and maturity.json', () => {
    for (const p of closeout().pairs) {
      const rule = catalogue.byId.get(p.rule);
      const removed = (rule.removedLanguages ?? []).some((r) => r.language === p.language);
      const expected = removed ? 'removed' : catalogue.maturityOf(p.rule, p.language);
      expect(p.decision, `${p.rule} × ${p.language}`).toBe(expected);
      expect(p.reason, `${p.rule} × ${p.language}`).toMatch(/^\S.{9,}/);
    }
  });

  it('a removed pair has no closeout findings, and the counts add up per repo', () => {
    const r = closeout();
    for (const p of r.pairs) if (p.decision === 'removed') expect(p.closeoutFindings, `${p.rule} × ${p.language}`).toBe(0);
    const total = r.pairs.reduce((n, p) => n + p.closeoutFindings, 0);
    expect(r.corpus.reduce((n, c) => n + c.findings, 0)).toBe(total);
    expect(r.sample.length).toBe(Math.min(total, r.sample.length));
  });

  it('the epic §13 closeout table has a row per rule × language with its decision', () => {
    const section = closeoutSection();
    for (const p of closeout().pairs) {
      const row = pairRow(section, p.rule, p.language);
      expect(row, `${p.rule} × ${p.language}`).toBeDefined();
      expect(row, `${p.rule} × ${p.language}`).toContain(p.decision);
    }
  });

  it('records NFR-073 timing at closeout with every rule, in the record and the epic; a miss is stated with its follow-up', () => {
    const t = closeout().timing;
    expect(t.repo).toBe('librechat');
    expect(t.head).toMatch(HEX40);
    expect(t.rules).toBe(catalogue.rules.length);
    expect(t.runs).toBeGreaterThanOrEqual(3);
    expect(t.share).toBeGreaterThan(0);
    expect(t.limit).toBe(NFR_073_LIMIT);
    expect(t.pass).toBe(t.added <= NFR_073_LIMIT);
    const section = closeoutSection();
    expect(section).toContain('NFR-073');
    expect(section).toContain(`${(t.added * 100).toFixed(1)} %`);
    if (!t.pass) {
      expect(t.followUp).toMatch(/^\S.{19,}/);
      expect(section).toMatch(/NFR-073[^\n]*\*\*fail/i);
    }
  });

  it('records NFR-075 fingerprint stability (≥ 95 %, no duplicates) in the record and the epic', () => {
    const f = closeout().fingerprintStability;
    expect(f.findings).toBeGreaterThan(0);
    expect(f.kept / f.findings).toBeGreaterThanOrEqual(0.95);
    expect(f.duplicates).toBe(0);
    expect(exists(path.join(root, f.test))).toBe(true);
    const section = closeoutSection();
    expect(section).toContain('NFR-075');
    expect(section).toContain(`${f.kept} of ${f.findings}`);
  });

  it('records before / after quality and health scores for every corpus repo', () => {
    const r = closeout();
    const section = closeoutSection();
    expect(r.scores.map((s) => s.repo).sort()).toEqual(r.corpus.map((c) => c.repo).sort());
    for (const s of r.scores) {
      expect(s.head, s.repo).toBe(r.corpus.find((c) => c.repo === s.repo).head);
      expect(s.before.weightsVersion, s.repo).toBe('provisional-7');
      // The closeout run scored with XLAP-026's provisional-8; later bumps
      // (DEPCK-002: provisional-9) do not rewrite the recorded run.
      expect(s.after.weightsVersion, s.repo).toBe('provisional-8');
      expect(WEIGHTS_VERSION).not.toBe('provisional-7');
      for (const k of ['quality', 'health']) {
        for (const side of ['before', 'after']) expect(typeof s[side][k], `${s.repo} ${side} ${k}`).toBe('number');
      }
      expect(s.before.parts).toHaveProperty('smells');
      expect(s.after.parts).toHaveProperty('antipatterns');
      const row = section.split('\n').find((l) => l.startsWith('|') && l.includes(s.repo) && l.includes('→'));
      expect(row, s.repo).toBeDefined();
      expect(row, s.repo).toContain(`${s.before.quality} → ${s.after.quality}`);
      expect(row, s.repo).toContain(`${s.before.health} → ${s.after.health}`);
    }
  });

  it('nothing is at default, so the antipatterns part is left out on every corpus repo', () => {
    const anyDefault = closeout().pairs.some((p) => p.decision === 'default');
    for (const s of closeout().scores) if (!anyDefault) expect(s.after.parts.antipatterns, s.repo).toBeNull();
  });
});

describe('AC2: every shown finding in the closeout sample is labelled would-fix by both reviewers, or the rule was demoted', () => {
  it('the sample holds ids only (NFR-076)', () => {
    for (const f of closeout().sample) {
      expect(Object.keys(f).sort()).toEqual(['fingerprint', 'language', 'maturity', 'repo', 'rule']);
      expect(f.fingerprint).toMatch(/^[0-9a-f]{32}$/);
    }
  });

  it('each sampled finding carries its pair maturity from maturity.json', () => {
    for (const f of closeout().sample) expect(f.maturity, `${f.rule} × ${f.language}`).toBe(catalogue.maturityOf(f.rule, f.language));
  });

  it('the shown list is exactly the sampled findings at warning or default', () => {
    const r = closeout();
    const shown = r.sample.filter((f) => SHOWN.has(f.maturity)).map((f) => f.fingerprint).sort();
    expect([...r.shown].sort()).toEqual(shown);
  });

  it('every shown finding has would-fix from at least two reviewers', () => {
    const { labels } = collectLabels(readLabelDir(LABELS_DIR));
    for (const f of closeout().sample.filter((x) => SHOWN.has(x.maturity))) {
      const yes = new Set(
        labels
          .filter((l) => l.fingerprint === f.fingerprint && l.rule === f.rule && l.language === f.language && l.repo === f.repo && l.wouldFix === true)
          .map((l) => l.reviewer),
      );
      expect(yes.size, `${f.rule} × ${f.language} ${f.fingerprint}`).toBeGreaterThanOrEqual(GATES.warning.minReviewers ?? 2);
    }
  });

  it('the epic §13 states how many sampled findings are shown', () => {
    expect(closeoutSection()).toMatch(new RegExp(`${closeout().shown.length} (?:of \\d+ )?(?:sampled )?findings? (?:are|is) shown`));
  });
});

describe('AC3: npx vitest run and npm run build pass; failures that predate the epic are listed', () => {
  it('records the build and the full suite, with every failure listed as pre-existing', () => {
    const v = closeout().verification;
    expect(v.build).toBe('pass');
    expect(Number.isInteger(v.vitest.testFiles)).toBe(true);
    expect(Array.isArray(v.vitest.failures)).toBe(true);
    expect(v.preEpicCommit).toMatch(HEX40);
    for (const f of v.vitest.failures) {
      expect(f.preexisting, f.file).toBe(true);
      expect(exists(path.join(root, f.file)), f.file).toBe(true);
    }
  });

  it('the epic §13 lists every pre-existing failing file', () => {
    const section = closeoutSection();
    for (const f of closeout().verification.vitest.failures) expect(section, f.file).toContain(f.file);
  });
});

describe('AC4: the code map is regenerated and the epic is DONE', () => {
  it('the epic status is DONE', () => {
    expect(fs.readFileSync(EPIC, 'utf8')).toMatch(/^Status: DONE$/m);
  });

  it('codemap.html, codemap.json and codemap.lock were written together', () => {
    const json = readJson(path.join(MAP_DIR, 'codemap.json'));
    const lock = readJson(path.join(MAP_DIR, 'codemap.lock'));
    const html = fs.readFileSync(path.join(MAP_DIR, 'codemap.html'), 'utf8');
    expect(json.generated_from_commit).toMatch(HEX40);
    expect(lock.commit).toBe(json.generated_from_commit);
    expect(lock.generated_at).toBe(json.generated_at);
    expect(lock.working_tree_dirty).toBe(json.working_tree_dirty);
    const data = html.match(/<script id="codemap-data" type="application\/json">([\s\S]*?)<\/script>/);
    expect(data).not.toBeNull();
    expect(JSON.parse(data[1])).toEqual(json);
    expect(html).toContain(json.generated_from_commit);
    expect(html).toContain(json.generated_at);
  });

  it('was regenerated at closeout, after the epic 41 modules landed', () => {
    const json = readJson(path.join(MAP_DIR, 'codemap.json'));
    expect(json.generated_at >= closeout().date).toBe(true);
    const text = JSON.stringify(json);
    expect(text).toContain('src/shared/antipatterns/engine.js');
    expect(text).toContain('src/worker/transform/antipatternFindings.js');
    expect(text).toContain('tests/unit/antipatterns/closeout.test.js');
    const lock = readJson(path.join(MAP_DIR, 'codemap.lock'));
    for (const m of Object.keys(lock.fingerprint_algorithm.module_rules)) expect(lock.modules[m]?.fingerprint, m).toMatch(/^[0-9a-f]{64}$/);
  });

  it('the code map never references .ombutocode/', () => {
    const json = readJson(path.join(MAP_DIR, 'codemap.json'));
    expect(JSON.stringify({ nodes: json.nodes, edges: json.edges, flows: json.flows })).not.toMatch(/\.ombutocode\//);
  });
});
