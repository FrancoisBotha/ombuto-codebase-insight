// NFR-074 (epic 41 §3.5): no rule × language is shown to users unless its
// committed labels meet the graduation gates. This test fails when
// src/shared/antipatterns/maturity.json promotes a pair (warning / default)
// beyond what the label files in scripts/antipatterns/labels/ support, and
// when a committed label file holds anything but ids and labels (NFR-076).
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MATURITY_PATH } from '../../../src/shared/antipatterns/catalogue.js';
import {
  GATES,
  LABELS,
  validateLabelFile,
  readLabelDir,
  pairStats,
  gateVerdict,
  checkMaturity,
} from '../../../src/shared/antipatterns/gates.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const LABELS_DIR = path.join(root, 'scripts/antipatterns/labels');
const RULE = 'logic/duplicate-condition';
const LANG = 'javascript';

const fp = (n) => n.toString(16).padStart(32, '0');

/**
 * A label file for RULE × LANG: `findings` findings spread over `repos`
 * repos, each labelled by every reviewer; `bad` of them FALSE_POSITIVE (with
 * distinct idioms), `noFix` of the positives would not be fixed.
 */
function labelFile({ findings = 50, repos = 3, reviewers = ['ana', 'ben'], bad = 0, noFix = 0, idiom = null, reviews = true, rule = RULE, language = LANG } = {}) {
  const labels = [];
  for (let i = 0; i < findings; i++) {
    for (const reviewer of reviewers) {
      const isBad = i < bad;
      labels.push({
        repo: `repo-${i % repos}`,
        rule,
        language,
        fingerprint: fp(i + 1),
        reviewer,
        label: isBad ? 'FALSE_POSITIVE' : i % 2 ? 'VALID_RISK' : 'TRUE_DEFECT',
        wouldFix: !isBad && i >= bad + noFix,
        ...(isBad ? { idiom: idiom ?? `idiom-${i}` } : {}),
      });
    }
  }
  return {
    version: 1,
    labels,
    reviews: reviews ? reviewers.map((reviewer) => ({ rule, language, reviewer, messageUnderstood: true, worstThreeEmbarrassing: false })) : [],
  };
}

const maturity = (level, rule = RULE, language = LANG) => ({ version: 1, entries: [{ rule, language, maturity: level }] });
const files = (...values) => values.map((value, i) => ({ file: `round-${i}.json`, value }));

describe('NFR-074: maturity.json against the committed labels', () => {
  it('the shipped maturity.json promotes nothing its committed labels do not support', () => {
    const maturityJson = JSON.parse(fs.readFileSync(MATURITY_PATH, 'utf8'));
    const labelFiles = readLabelDir(LABELS_DIR);
    expect(checkMaturity(maturityJson, labelFiles)).toEqual([]);
  });

  it('every committed label file holds ids and labels only', () => {
    expect(fs.existsSync(LABELS_DIR)).toBe(true);
    for (const f of readLabelDir(LABELS_DIR)) expect(validateLabelFile(f.value), f.file).toEqual([]);
  });

  it('fails a pair promoted to warning with no labels', () => {
    const problems = checkMaturity(maturity('warning'), []);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(`${RULE} × ${LANG}`);
    expect(problems[0]).toContain('warning');
  });

  it('accepts audit with no labels, and a pair with no entry', () => {
    expect(checkMaturity(maturity('audit'), [])).toEqual([]);
    expect(checkMaturity({ version: 1, entries: [] }, [])).toEqual([]);
  });

  it('passes warning when the audit → warning gate is met', () => {
    expect(checkMaturity(maturity('warning'), files(labelFile({ bad: 5, noFix: 7 })))).toEqual([]);
  });

  it('fails warning with fewer than 50 labelled findings', () => {
    expect(checkMaturity(maturity('warning'), files(labelFile({ findings: 49 })))).not.toEqual([]);
  });

  it('fails warning with fewer than 3 repos or 2 reviewers', () => {
    expect(checkMaturity(maturity('warning'), files(labelFile({ repos: 2 })))).not.toEqual([]);
    expect(checkMaturity(maturity('warning'), files(labelFile({ reviewers: ['ana'] })))).not.toEqual([]);
  });

  it('fails warning when precision is below 90 % (INTENTIONAL counts against, UNSURE is left out)', () => {
    expect(checkMaturity(maturity('warning'), files(labelFile({ bad: 6 })))).not.toEqual([]);
    const intentional = labelFile();
    for (const l of intentional.labels.filter((x) => Number.parseInt(x.fingerprint, 16) <= 6)) {
      l.label = 'INTENTIONAL';
      l.wouldFix = false;
    }
    expect(checkMaturity(maturity('warning'), files(intentional))).not.toEqual([]);
    // UNSURE labels on 10 extra findings do not lower precision and do not count as labelled.
    const unsure = labelFile({ findings: 60 });
    for (const l of unsure.labels.filter((x) => Number.parseInt(x.fingerprint, 16) > 50)) {
      l.label = 'UNSURE';
      l.wouldFix = false;
    }
    const stats = pairStats(unsure.labels, unsure.reviews);
    expect(stats.get(`${RULE}\u0000${LANG}`)).toMatchObject({ labelledFindings: 50, precision: 1, wouldFix: 1 });
  });

  it('fails warning when would-fix is below 75 %', () => {
    expect(checkMaturity(maturity('warning'), files(labelFile({ noFix: 13 })))).not.toEqual([]);
  });

  it('fails warning when one false-positive idiom is seen more than twice', () => {
    expect(checkMaturity(maturity('warning'), files(labelFile({ bad: 2, idiom: 'guard-clause' })))).toEqual([]);
    expect(checkMaturity(maturity('warning'), files(labelFile({ bad: 3, idiom: 'guard-clause' })))).not.toEqual([]);
  });

  it('fails warning without each reviewer\'s message / worst-3 review', () => {
    expect(checkMaturity(maturity('warning'), files(labelFile({ reviews: false })))).not.toEqual([]);
    const embarrassing = labelFile();
    embarrassing.reviews[1].worstThreeEmbarrassing = true;
    expect(checkMaturity(maturity('warning'), files(embarrassing))).not.toEqual([]);
    const notUnderstood = labelFile();
    notUnderstood.reviews[0].messageUnderstood = false;
    expect(checkMaturity(maturity('warning'), files(notUnderstood))).not.toEqual([]);
  });

  it('fails default unless precision ≥ 95 % and would-fix ≥ 85 % on top of the warning gate', () => {
    expect(checkMaturity(maturity('default'), files(labelFile({ bad: 3 })))).not.toEqual([]); // precision 94 %
    expect(checkMaturity(maturity('default'), files(labelFile({ noFix: 8 })))).not.toEqual([]); // would-fix 84 %
    expect(checkMaturity(maturity('default'), files(labelFile({ bad: 2, noFix: 5 })))).toEqual([]);
  });

  it('labels of another rule or language do not support the pair', () => {
    expect(checkMaturity(maturity('warning'), files(labelFile({ language: 'python' })))).not.toEqual([]);
    expect(checkMaturity(maturity('warning'), files(labelFile({ rule: 'logic/self-assign-or-compare' })))).not.toEqual([]);
  });

  it('labels spread over several files are combined', () => {
    const a = labelFile({ reviewers: ['ana'] });
    const b = labelFile({ reviewers: ['ben'] });
    expect(checkMaturity(maturity('warning'), files(a, b))).toEqual([]);
  });

  it('fails when a label file is invalid, even if the pair would pass', () => {
    const f = labelFile();
    f.labels[0].context = 'if (a) { b(); }';
    const problems = checkMaturity(maturity('warning'), files(f));
    expect(problems.some((p) => p.includes('round-0.json'))).toBe(true);
  });
});

describe('label files: ids and labels only (NFR-076)', () => {
  const one = () => labelFile({ findings: 1, reviewers: ['ana'] });

  it('accepts a well-formed file', () => {
    expect(validateLabelFile(one())).toEqual([]);
    expect(LABELS).toEqual(['TRUE_DEFECT', 'VALID_RISK', 'INTENTIONAL', 'FALSE_POSITIVE', 'UNSURE']);
  });

  it('rejects extra fields that could carry source text', () => {
    const f = one();
    f.labels[0].snippet = 'await foo()';
    expect(validateLabelFile(f)).not.toEqual([]);
    const g = one();
    g.extra = 'x';
    expect(validateLabelFile(g)).not.toEqual([]);
  });

  it('rejects free text in id fields', () => {
    for (const [k, v] of [['repo', 'my repo'], ['fingerprint', 'abc'], ['reviewer', 'a b'], ['rule', 'x = y'], ['language', 'Java Script']]) {
      const f = one();
      f.labels[0][k] = v;
      expect(validateLabelFile(f), k).not.toEqual([]);
    }
    const f = one();
    f.labels[0].label = 'FALSE_POSITIVE';
    f.labels[0].idiom = 'if (x) return';
    expect(validateLabelFile(f)).not.toEqual([]);
  });

  it('rejects unknown labels, a non-boolean would-fix and a false positive without an idiom', () => {
    const a = one();
    a.labels[0].label = 'MAYBE';
    expect(validateLabelFile(a)).not.toEqual([]);
    const b = one();
    b.labels[0].wouldFix = 'yes';
    expect(validateLabelFile(b)).not.toEqual([]);
    const c = one();
    c.labels[0].label = 'FALSE_POSITIVE';
    expect(validateLabelFile(c)).not.toEqual([]);
  });

  it('rejects the same reviewer labelling one finding twice', () => {
    const f = one();
    f.labels.push({ ...f.labels[0] });
    expect(validateLabelFile(f)).not.toEqual([]);
  });
});

describe('gate verdict and statistics', () => {
  it('reports precision, would-fix, agreement and the verdict per rule × language', () => {
    const f = labelFile({ bad: 2, noFix: 5 });
    // ben disagrees on one finding (TRUE_DEFECT → VALID_RISK): precision is unchanged.
    f.labels.find((l) => l.reviewer === 'ben' && l.fingerprint === fp(11)).label = 'VALID_RISK';
    const stats = pairStats(f.labels, f.reviews).get(`${RULE}\u0000${LANG}`);
    expect(stats).toMatchObject({
      rule: RULE,
      language: LANG,
      labelledFindings: 50,
      repos: 3,
      reviewers: 2,
      labels: 100,
      precision: 0.96,
      wouldFix: 0.86,
      doubleLabelled: 50,
      agreement: 0.98,
    });
    const v = gateVerdict(stats);
    expect(v.maturity).toBe('default');
    expect(v.failures).toEqual({ warning: [], default: [] });
  });

  it('names the failed requirements', () => {
    const stats = pairStats([], [], { pairs: [{ rule: RULE, language: LANG }] }).get(`${RULE}\u0000${LANG}`);
    expect(stats).toMatchObject({ labelledFindings: 0, precision: null, wouldFix: null, agreement: null });
    const v = gateVerdict(stats);
    expect(v.maturity).toBe('audit');
    expect(v.failures.warning.length).toBeGreaterThan(0);
    expect(v.failures.warning.join(' ')).toMatch(/50/);
  });

  it('exposes the §3.5 thresholds', () => {
    expect(GATES.warning).toMatchObject({ minFindings: 50, minRepos: 3, minReviewers: 2, minPrecision: 0.9, minWouldFix: 0.75, maxIdiomRepeats: 2 });
    expect(GATES.default).toMatchObject({ minPrecision: 0.95, minWouldFix: 0.85 });
  });
});
