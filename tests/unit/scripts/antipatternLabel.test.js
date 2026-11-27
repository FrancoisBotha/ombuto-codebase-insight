// scripts/antipatterns/label.mjs (XLAP-010, epic 41 §3.5): the headless
// labelling harness. It runs Extract files + Transform into a throw-away
// database, samples up to 60 findings per rule × language, writes a labelling
// sheet with context to the OS temp dir, turns a filled sheet into a label
// file of ids and labels only, and reports precision, would-fix rate,
// agreement and the gate verdict per rule × language.
//
// The shipped catalogue has no rules yet, so a toy catalogue is injected.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { simpleGit } from 'simple-git';
import { loadGrammars } from '../../../src/worker/parse/grammarLoader.js';
import { loadAntipatternCatalogue } from '../../../src/shared/antipatterns/catalogue.js';
import { validateLabelFile } from '../../../src/shared/antipatterns/gates.js';
import { runHarness, importSheet, graduationReport, formatReport, LABELS_DIR } from '../../../scripts/antipatterns/label.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const SCRIPT = path.join(ROOT, 'scripts/antipatterns/label.mjs');

const emptyModel = (family, languages) => ({
  family,
  version: 1,
  languages,
  ormQueries: [],
  asyncApis: [],
  blockingCalls: [],
  collectionMutators: [],
  copyIdioms: [],
  intentSignals: { comments: [], intentNames: [], valueErrorTypes: [], cleanupCalls: [], noSideEffects: [], fireAndForget: [] },
});

const TOY_RULE = {
  id: 'performance/toy-query-in-loop',
  theme: 'performance',
  category: 'performance',
  severity: 'warning',
  concept: 'Call',
  textHint: 'toy_query',
  where: [{ field: 'calleeName', op: 'eq', value: 'toy_query' }, { within: 'Loop' }],
  unless: [],
  needs: 'name',
  message: 'Runs a toy query once for every item of the loop.',
  fix: 'Fetch everything before the loop in one query.',
  replacesSmells: [],
  source: 'original',
  licence: 'original',
};

// 70 matches in one JS function (more than the 60 cap), 1 in Python, and one
// in a test path that Transform drops.
const JS_MANY = ['function work(items) {', ...Array.from({ length: 70 }, (_, i) => `  for (const it of items) { toy_query(it, ${i}); }`), '}', ''].join('\n');
const FILES = {
  'src/many.js': JS_MANY,
  'src/one.py': ['def work(items):', '    for it in items:', '        toy_query(it)', ''].join('\n'),
  'src/many.test.js': `${JS_MANY}// test\n`,
};

async function makeRepo(prefix, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const git = simpleGit(dir);
  await git.init();
  await git.addConfig('user.email', 'fx@example.com');
  await git.addConfig('user.name', 'fx');
  await git.addConfig('core.autocrlf', 'false');
  for (const [p, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
    fs.writeFileSync(path.join(dir, p), text);
  }
  await git.raw(['add', '-f', '--', '.']);
  await git.commit('fixture');
  return dir;
}

const realTmp = () => fs.realpathSync(os.tmpdir());
const under = (p, dir) => fs.realpathSync(p).toLowerCase().startsWith(dir.toLowerCase());

describe('scripts/antipatterns/label.mjs (XLAP-010)', () => {
  const h = {};

  beforeAll(async () => {
    h.tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xlap010-'));
    const rulesDir = path.join(h.tmp, 'rules');
    const modelsDir = path.join(h.tmp, 'models');
    fs.mkdirSync(rulesDir);
    fs.mkdirSync(modelsDir);
    fs.writeFileSync(path.join(rulesDir, 'performance.json'), JSON.stringify({ theme: 'performance', version: 1, rules: [TOY_RULE] }));
    fs.writeFileSync(path.join(modelsDir, 'js.json'), JSON.stringify(emptyModel('js', ['javascript', 'typescript', 'tsx'])));
    fs.writeFileSync(path.join(modelsDir, 'python.json'), JSON.stringify(emptyModel('python', ['python'])));
    const maturityPath = path.join(h.tmp, 'maturity.json');
    fs.writeFileSync(maturityPath, JSON.stringify({ version: 1, entries: [] }));
    h.catalogue = loadAntipatternCatalogue({ rulesDir, modelsDir, maturityPath });
    h.grammars = await loadGrammars({ languages: ['javascript', 'typescript', 'tsx', 'python', 'ruby'] });
    h.repo = await makeRepo('insight-xlap010-', FILES);
    h.result = await runHarness({ repos: [{ path: h.repo, name: 'fixture-repo' }], catalogue: h.catalogue, grammars: h.grammars, seed: 'test' });
    h.sheet = JSON.parse(fs.readFileSync(h.result.sheetJson, 'utf8'));
  }, 120_000);

  afterAll(() => {
    for (const d of [h.repo, h.tmp, h.result?.sheetDir]) if (d) fs.rmSync(d, { recursive: true, force: true });
  });

  it('runs Extract files + Transform into a throw-away database and deletes it', () => {
    expect(h.result.repos).toEqual([expect.objectContaining({ name: 'fixture-repo', status: 'done', findings: 71 })]);
    expect(fs.existsSync(h.result.repos[0].dbDir)).toBe(false);
    // Nothing is written into the repository itself.
    expect(fs.readdirSync(h.repo).sort()).toEqual(['.git', 'src']);
  });

  it('samples up to 60 findings per rule × language', () => {
    const per = {};
    for (const f of h.sheet.findings) per[`${f.rule} ${f.language}`] = (per[`${f.rule} ${f.language}`] ?? 0) + 1;
    expect(per).toEqual({ [`${TOY_RULE.id} javascript`]: 60, [`${TOY_RULE.id} python`]: 1 });
    expect(new Set(h.sheet.findings.map((f) => f.fingerprint)).size).toBe(61);
    expect(h.result.sampled).toBe(61);
  });

  it('samples deterministically for one seed', async () => {
    const again = await runHarness({ repos: [{ path: h.repo, name: 'fixture-repo' }], catalogue: h.catalogue, grammars: h.grammars, seed: 'test' });
    try {
      const sheet = JSON.parse(fs.readFileSync(again.sheetJson, 'utf8'));
      expect(sheet.findings.map((f) => f.fingerprint)).toEqual(h.sheet.findings.map((f) => f.fingerprint));
    } finally {
      fs.rmSync(again.sheetDir, { recursive: true, force: true });
    }
  }, 120_000);

  it('writes the labelling sheet with context to the OS temp dir', () => {
    const tmp = realTmp();
    for (const p of [h.result.sheetDir, h.result.sheetJson, h.result.sheetMd]) expect(under(p, tmp), p).toBe(true);
    const f = h.sheet.findings.find((x) => x.language === 'python');
    expect(f).toMatchObject({
      repo: 'fixture-repo',
      rule: TOY_RULE.id,
      language: 'python',
      path: 'src/one.py',
      line: 3,
      message: TOY_RULE.message,
      fix: TOY_RULE.fix,
      label: null,
      wouldFix: null,
      idiom: null,
    });
    expect(f.fingerprint).toMatch(/^[0-9a-f]{32}$/);
    expect(f.context.join('\n')).toContain('toy_query(it)');
    expect(f.context.join('\n')).toContain('for it in items');
    expect(h.sheet.reviews).toEqual(
      expect.arrayContaining([{ rule: TOY_RULE.id, language: 'python', messageUnderstood: null, worstThreeEmbarrassing: null }]),
    );
    const md = fs.readFileSync(h.result.sheetMd, 'utf8');
    expect(md).toContain('TRUE_DEFECT');
    expect(md).toContain('src/one.py:3');
    expect(md).toContain('toy_query(it)');
  });

  it('turns a filled sheet into a label file of ids and labels only', () => {
    const filled = structuredClone(h.sheet);
    filled.reviewer = 'ana';
    filled.findings.forEach((f, i) => {
      if (i === 0) return; // left unlabelled: dropped
      f.label = i === 1 ? 'FALSE_POSITIVE' : 'TRUE_DEFECT';
      f.idiom = i === 1 ? 'bounded-loop' : null;
      f.wouldFix = i !== 1;
    });
    filled.reviews.forEach((r) => Object.assign(r, { messageUnderstood: true, worstThreeEmbarrassing: false }));
    const out = importSheet(filled);
    expect(validateLabelFile(out)).toEqual([]);
    expect(out.labels).toHaveLength(60);
    expect(out.reviews).toHaveLength(2);
    for (const l of out.labels) expect(Object.keys(l).sort()).toEqual(expect.arrayContaining(['fingerprint', 'label', 'language', 'repo', 'reviewer', 'rule', 'wouldFix']));
    const text = JSON.stringify(out);
    expect(text).not.toContain('toy_query');
    expect(text).not.toContain('src/');
    expect(text).not.toContain(TOY_RULE.message);
    expect(out.labels[0]).toMatchObject({ reviewer: 'ana', label: 'FALSE_POSITIVE', idiom: 'bounded-loop', wouldFix: false });
  });

  it('refuses a sheet without a reviewer or with an unknown label', () => {
    const filled = structuredClone(h.sheet);
    filled.findings[0].label = 'TRUE_DEFECT';
    filled.findings[0].wouldFix = true;
    expect(() => importSheet(filled)).toThrow(/reviewer/);
    filled.findings[0].label = 'NOPE';
    expect(() => importSheet(filled, { reviewer: 'ana' })).toThrow(/NOPE|label/);
  });

  it('reports precision, would-fix rate, agreement and a gate verdict per rule × language', () => {
    const ana = { version: 1, labels: [], reviews: [] };
    const ben = { version: 1, labels: [], reviews: [] };
    for (let i = 0; i < 4; i++) {
      const base = { repo: 'fixture-repo', rule: TOY_RULE.id, language: 'javascript', fingerprint: i.toString(16).padStart(32, '0') };
      ana.labels.push({ ...base, reviewer: 'ana', label: 'TRUE_DEFECT', wouldFix: true });
      ben.labels.push({ ...base, reviewer: 'ben', label: i === 3 ? 'INTENTIONAL' : 'TRUE_DEFECT', wouldFix: i !== 3 });
    }
    const report = graduationReport({
      labelFiles: [{ file: 'ana.json', value: ana }, { file: 'ben.json', value: ben }],
      maturity: { version: 1, entries: [{ rule: TOY_RULE.id, language: 'javascript', maturity: 'warning' }] },
    });
    const pair = report.pairs.find((p) => p.rule === TOY_RULE.id && p.language === 'javascript');
    expect(pair).toMatchObject({ labelledFindings: 4, precision: 0.875, wouldFix: 0.875, agreement: 0.75, current: 'warning' });
    expect(pair.verdict.maturity).toBe('audit');
    expect(report.problems).toHaveLength(1);
    const text = formatReport(report);
    for (const s of [TOY_RULE.id, 'javascript', 'precision', 'would-fix', 'agreement', 'audit', '87.5']) expect(text).toContain(s);
  });

  it('commits labels to scripts/antipatterns/labels/', () => {
    expect(LABELS_DIR).toBe(path.join(ROOT, 'scripts', 'antipatterns', 'labels'));
    expect(fs.existsSync(LABELS_DIR)).toBe(true);
  });

  it('runs from the command line: --report over a labels folder', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xlap010-labels-'));
    try {
      const out = execFileSync(process.execPath, [SCRIPT, '--report', '--labels-dir', dir], { encoding: 'utf8' });
      expect(out).toMatch(/graduation report/i);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('runs from the command line: --import writes the label file', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xlap010-import-'));
    try {
      const filled = structuredClone(h.sheet);
      filled.findings[0].label = 'VALID_RISK';
      filled.findings[0].wouldFix = true;
      const sheetPath = path.join(dir, 'sheet.json');
      fs.writeFileSync(sheetPath, JSON.stringify(filled));
      execFileSync(process.execPath, [SCRIPT, '--import', sheetPath, '--reviewer', 'cli', '--labels-dir', dir, '--out', 'round-1-cli.json'], { encoding: 'utf8' });
      const written = JSON.parse(fs.readFileSync(path.join(dir, 'round-1-cli.json'), 'utf8'));
      expect(validateLabelFile(written)).toEqual([]);
      expect(written.labels).toEqual([expect.objectContaining({ reviewer: 'cli', label: 'VALID_RISK', wouldFix: true })]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
