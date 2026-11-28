// XLAP-019 (epic 41 §3.5): labelling round 2 and the maturity decisions.
//
// scripts/antipatterns/labels/runs/round-2.json records the round: the
// corpus (round 1's plus the owner-approved Python ORM app
// fastapi/full-stack-fastapi-template, cloned read-only), the two round-2
// reviewers, per rule × language statistics of round 1 and round 2, each
// reviewer's worst 3 findings per labelled pair, the maturity decision per
// pair and the pairs removed after failing two rounds. The label files hold
// ids and labels only (NFR-076); the epic's §13 holds the round-2 report.
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureGrammarsLoaded } from '../../../src/worker/parse/grammarLoader.js';
import { loadAntipatternCatalogue, MATURITY_PATH } from '../../../src/shared/antipatterns/catalogue.js';
import { matchBlob } from '../../../src/shared/antipatterns/engine.js';
import { computeAntipatternFindings } from '../../../src/worker/transform/antipatternFindings.js';
import {
  GATES,
  validateLabelFile,
  readLabelDir,
  collectLabels,
  pairStats,
  gateVerdict,
  checkMaturity,
} from '../../../src/shared/antipatterns/gates.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const LABELS_DIR = path.join(root, 'scripts/antipatterns/labels');
const ROUND1_PATH = path.join(LABELS_DIR, 'runs/round-1.json');
const ROUND2_PATH = path.join(LABELS_DIR, 'runs/round-2.json');
const EPIC = path.join(root, 'docs/Epics/epic_41_CROSS_LANGUAGE_ANTI_PATTERNS.md');
const FASTAPI = 'full-stack-fastapi-template';
const HEX40 = /^[0-9a-f]{40}$/;
const RANK = { audit: 0, warning: 1, default: 2 };

const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const round1 = () => readJson(ROUND1_PATH);
const round2 = () => readJson(ROUND2_PATH);
const pk = (rule, language) => `${rule}\u0000${language}`;

function round2Section() {
  const text = fs.readFileSync(EPIC, 'utf8');
  const s13 = text.slice(text.indexOf('## 13. Implementation Notes'));
  const at = s13.indexOf('### Labelling round 2 (XLAP-019');
  expect(at, 'epic §13 has a round-2 section').toBeGreaterThan(-1);
  return s13.slice(at).split(/\n### /)[0];
}

/** Labels given by the named reviewers only (one round's labels). */
function roundStats(reviewers) {
  const { labels, reviews } = collectLabels(readLabelDir(LABELS_DIR));
  const mine = new Set(reviewers);
  return pairStats(
    labels.filter((l) => mine.has(l.reviewer)),
    reviews.filter((r) => mine.has(r.reviewer)),
  );
}

/** A round failed for a pair: it was labelled, and precision or would-fix missed the warning gate. */
const failedRound = (s) => !!s && s.decided > 0 && (s.precision < GATES.warning.minPrecision || s.wouldFix < GATES.warning.minWouldFix);

let catalogue;
let grammars;
beforeAll(async () => {
  catalogue = loadAntipatternCatalogue();
  grammars = await ensureGrammarsLoaded();
});

describe('AC4: round 2 adds the owner-approved Python ORM app, cloned read-only', () => {
  it('is recorded for XLAP-019 round 2', () => {
    expect(round2()).toMatchObject({ kind: 'insight-antipattern-labelling-round', version: 1, ticket: 'XLAP-019', round: 2 });
  });

  it('keeps every round-1 repo and adds fastapi/full-stack-fastapi-template as a Python ORM app', () => {
    const names = round2().corpus.map((c) => c.repo);
    for (const c of round1().corpus) expect(names, c.repo).toContain(c.repo);
    const f = round2().corpus.find((c) => c.repo === FASTAPI);
    expect(f).toBeDefined();
    expect(f.role).toBe('python-orm');
    expect(f.status).toBe('run');
    expect(f.note).toMatch(/SQLModel|SQLAlchemy/);
  });

  it('was cloned read-only with git clone --depth 1 into the OS temp dir, with the owner\'s approval', () => {
    const f = round2().corpus.find((c) => c.repo === FASTAPI);
    expect(f.source).toBe('cloned');
    expect(f.origin).toBe('https://github.com/fastapi/full-stack-fastapi-template');
    expect(f.clone).toMatch(/^git clone --depth 1 https:\/\/github\.com\/fastapi\/full-stack-fastapi-template(?:\.git)? /);
    expect(f.location).toBe('os-temp-dir');
    expect(f.approval).toMatch(/owner/i);
  });

  it('records its commit SHA in runs/round-2.json and in the epic §13', () => {
    const f = round2().corpus.find((c) => c.repo === FASTAPI);
    expect(f.head).toMatch(HEX40);
    expect(round2Section()).toContain(f.head);
  });

  it('every repo that was run records its head and findings', () => {
    for (const c of round2().corpus) {
      expect(c.status, c.repo).toBe('run');
      expect(c.head, c.repo).toMatch(HEX40);
      expect(Number.isInteger(c.findings), c.repo).toBe(true);
    }
  });

  it('labels the Python rules on it, or the epic §13 says it produced no findings and why', () => {
    const f = round2().corpus.find((c) => c.repo === FASTAPI);
    const { labels } = collectLabels(readLabelDir(LABELS_DIR));
    const labelled = labels.filter((l) => l.repo === FASTAPI && l.language === 'python');
    if (f.findings > 0) {
      expect(labelled.length).toBeGreaterThan(0);
      return;
    }
    expect(labelled).toEqual([]);
    expect(f.noFindings).toBeDefined();
    // query-in-loop and every other rule that runs on Python is explained.
    for (const rule of catalogue.byId.keys()) expect(f.noFindings[rule], rule).toMatch(/^\S.{19,}/);
    const section = round2Section();
    expect(section).toMatch(/full-stack-fastapi-template[^\n]*no findings?/i);
    expect(section).toContain('performance/query-in-loop');
  });
});

describe('AC1: round-2 labels are committed and maturity.json promotes only pairs meeting the gates', () => {
  it('names two round-2 reviewers, different from each other, each with a committed label file', () => {
    const { reviewers } = round2();
    expect(new Set(reviewers).size).toBe(2);
    for (const r of reviewers) expect(fs.existsSync(path.join(LABELS_DIR, `${r}.json`)), r).toBe(true);
  });

  it('every committed label file is valid and holds ids and labels only', () => {
    for (const f of readLabelDir(LABELS_DIR)) expect(validateLabelFile(f.value), f.file).toEqual([]);
  });

  it('both round-2 reviewers labelled every sampled finding, and gave each pair its review', () => {
    const r = round2();
    const { labels, reviews } = collectLabels(readLabelDir(LABELS_DIR));
    const key = (l) => `${l.rule}\u0000${l.repo}\u0000${l.fingerprint}`;
    expect(r.sampled).toBeGreaterThan(0);
    const sets = r.reviewers.map((who) => new Set(labels.filter((l) => l.reviewer === who).map(key)));
    for (const s of sets) expect(s.size).toBe(r.sampled);
    expect([...sets[0]].sort()).toEqual([...sets[1]].sort());
    for (const who of r.reviewers) {
      const pairs = new Set(labels.filter((l) => l.reviewer === who).map((l) => `${l.rule} ${l.language}`));
      const answered = new Set(reviews.filter((x) => x.reviewer === who).map((x) => `${x.rule} ${x.language}`));
      for (const p of pairs) expect(answered.has(p), `${who}: ${p}`).toBe(true);
    }
  });

  it('the round-2 statistics in the record match the committed round-2 labels', () => {
    const r = round2();
    const stats = roundStats(r.reviewers);
    for (const p of r.pairs) {
      const s = stats.get(pk(p.rule, p.language));
      expect(s, `${p.rule} × ${p.language}`).toBeDefined();
      expect(p.round2.sampled).toBe(s.labelledFindings);
      expect(p.round2.precision).toBeCloseTo(s.precision, 3);
      expect(p.round2.wouldFix).toBeCloseTo(s.wouldFix, 3);
    }
    expect(r.pairs.map((p) => pk(p.rule, p.language)).sort()).toEqual([...stats.keys()].sort());
  });

  it('maturity.json passes the NFR-074 check against every committed label', () => {
    expect(checkMaturity(readJson(MATURITY_PATH), readLabelDir(LABELS_DIR))).toEqual([]);
  });

  it('records a maturity decision per pair that agrees with maturity.json and the gate verdict', () => {
    const r = round2();
    const maturity = readJson(MATURITY_PATH);
    const current = new Map(maturity.entries.map((e) => [pk(e.rule, e.language), e.maturity]));
    const { labels, reviews } = collectLabels(readLabelDir(LABELS_DIR));
    const all = pairStats(labels, reviews);
    for (const d of r.decisions) {
      const shipped = current.get(pk(d.rule, d.language)) ?? 'audit';
      expect(shipped, `${d.rule} × ${d.language}`).toBe(d.maturity);
      const verdict = gateVerdict(all.get(pk(d.rule, d.language)) ?? pairStats([], [], { pairs: [d] }).get(pk(d.rule, d.language)));
      expect(RANK[d.maturity], `${d.rule} × ${d.language}`).toBeLessThanOrEqual(RANK[verdict.maturity]);
      expect(d.reason, `${d.rule} × ${d.language}`).toMatch(/^\S.{9,}/);
    }
    // Every promoted pair has a decision.
    for (const e of maturity.entries.filter((x) => x.maturity !== 'audit')) {
      expect(r.decisions.some((d) => d.rule === e.rule && d.language === e.language), `${e.rule} × ${e.language}`).toBe(true);
    }
  });
});

describe('AC2: pairs that failed two rounds are removed from the catalogue, with the reason in the epic §13', () => {
  it('every pair whose round-1 and round-2 labels both missed the gate is recorded as removed', () => {
    const r = round2();
    const s1 = roundStats(round1().reviewers);
    const s2 = roundStats(r.reviewers);
    const failedBoth = [...s2.keys()].filter((k) => failedRound(s1.get(k)) && failedRound(s2.get(k))).sort();
    const removed = r.removed.map((x) => pk(x.rule, x.language)).sort();
    expect(removed).toEqual(failedBoth);
    for (const x of r.removed) expect(x.reason, `${x.rule} × ${x.language}`).toMatch(/^\S.{19,}/);
  });

  it('a removed pair no longer runs: the catalogue drops its language, and maturity.json has no entry for it', () => {
    const maturity = readJson(MATURITY_PATH);
    for (const x of round2().removed) {
      expect(catalogue.runsOn(x.rule, x.language), `${x.rule} × ${x.language}`).toBe(false);
      expect(maturity.entries.some((e) => e.rule === x.rule && e.language === x.language)).toBe(false);
    }
  });

  it('the engine skips a removed language and still runs the rule on the others', () => {
    const text = 'async function save() { await fetch("/x"); }\nfunction go() { save(); }\n';
    const fires = (language, cat) => {
      const tree = grammars.parse(language, text);
      try {
        return matchBlob({ tree, language, path: `src/a.${language}`, text, catalogue: cat }).filter((r) => r.rule_id === 'async/floating-promise').length;
      } finally {
        tree.delete();
      }
    };
    expect(catalogue.runsOn('async/floating-promise', 'javascript')).toBe(false);
    expect(fires('javascript', catalogue)).toBe(0);
    expect(fires('tsx', catalogue)).toBe(1);
    // The fixtures of a removed language stay runnable as the record of what it matched.
    expect(fires('javascript', loadAntipatternCatalogue({ includeRemoved: true }))).toBe(1);
  });

  it('Transform drops a removed pair by blob language (a .vue script is matched as javascript)', () => {
    const match = { path: 'src/A.vue', language: 'vue', ruleId: 'async/floating-promise', startLine: 3, endLine: 3, symbolId: null, qualifiedName: null, evidence: '[]', basis: 'resolved', anchor: 'a', suppressedInline: 0 };
    const out = computeAntipatternFindings({ matches: [match, { ...match, path: 'src/a.tsx', language: 'tsx' }], rules: catalogue.byId, runsOn: catalogue.runsOn });
    expect(out.findings.map((f) => f.language)).toEqual(['tsx']);
    expect(out.stats.removed).toBe(1);
  });

  it('maturity.json cannot name a removed pair', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xlap019-maturity-'));
    try {
      const p = path.join(dir, 'maturity.json');
      fs.writeFileSync(p, JSON.stringify({ version: 1, entries: [{ rule: 'async/floating-promise', language: 'javascript', maturity: 'audit' }] }));
      expect(() => loadAntipatternCatalogue({ maturityPath: p })).toThrow(/removed from the catalogue/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('the epic §13 names each removed pair and its reason', () => {
    const section = round2Section();
    for (const x of round2().removed) {
      expect(section).toMatch(new RegExp(`\`${x.rule.replace('/', '\\/')}\`[^\\n]*${x.language}[^\\n]*removed`, 'i'));
    }
  });
});

describe('AC3: each reviewer names their worst 3 findings per promoted rule, and none is embarrassing', () => {
  it('every labelled pair has each round-2 reviewer\'s worst 3 (or all, if fewer), drawn from their own labels', () => {
    const r = round2();
    const { labels } = collectLabels(readLabelDir(LABELS_DIR));
    for (const p of r.pairs) {
      for (const who of r.reviewers) {
        const w = r.worstThree.find((x) => x.rule === p.rule && x.language === p.language && x.reviewer === who);
        expect(w, `${who}: ${p.rule} × ${p.language}`).toBeDefined();
        const mine = labels.filter((l) => l.reviewer === who && l.rule === p.rule && l.language === p.language);
        expect(w.findings.length).toBe(Math.min(3, mine.length));
        for (const f of w.findings) {
          expect(f.fingerprint).toMatch(/^[0-9a-f]{32}$/);
          expect(mine.some((l) => l.repo === f.repo && l.fingerprint === f.fingerprint), f.fingerprint).toBe(true);
        }
        expect(typeof w.embarrassing).toBe('boolean');
      }
    }
  });

  it('a promoted pair has no embarrassing worst-3 finding from any reviewer', () => {
    const r = round2();
    const { reviews } = collectLabels(readLabelDir(LABELS_DIR));
    const promoted = readJson(MATURITY_PATH).entries.filter((e) => e.maturity !== 'audit');
    for (const e of promoted) {
      for (const who of r.reviewers) {
        const w = r.worstThree.find((x) => x.rule === e.rule && x.language === e.language && x.reviewer === who);
        expect(w?.embarrassing, `${who}: ${e.rule} × ${e.language}`).toBe(false);
        const review = reviews.find((x) => x.rule === e.rule && x.language === e.language && x.reviewer === who);
        expect(review?.worstThreeEmbarrassing).toBe(false);
      }
    }
  });

  it('the worst-3 record agrees with each reviewer\'s committed review', () => {
    const r = round2();
    const { reviews } = collectLabels(readLabelDir(LABELS_DIR));
    for (const w of r.worstThree) {
      const review = reviews.find((x) => x.rule === w.rule && x.language === w.language && x.reviewer === w.reviewer);
      expect(review?.worstThreeEmbarrassing, `${w.reviewer}: ${w.rule} × ${w.language}`).toBe(w.embarrassing);
    }
  });
});
