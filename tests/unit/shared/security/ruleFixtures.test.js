// SECF-002 AC5, AC6 (NFR-059): every rule in every catalogue has a vulnerable
// and a safe fixture that give the right result, states its source and
// licence (also listed in rules/SOURCES.md), and every catalogue passes schema
// validation. The second block proves the audit fails for each kind of gap.
import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureGrammarsLoaded, defaultGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { readCatalogueFiles, RULES_DIR } from '../../../../src/shared/security/catalogue.js';
import { auditRules } from './ruleAudit.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const FIXTURES = path.join(root, 'tests/fixtures/security');
const SOURCES_MD = path.join(RULES_DIR, 'SOURCES.md');

beforeAll(async () => {
  await ensureGrammarsLoaded();
});

describe('NFR-059: every rule in every catalogue (AC6)', () => {
  it('discovers at least the javascript and python catalogues', () => {
    expect(readCatalogueFiles().map((e) => e.id)).toEqual(expect.arrayContaining(['javascript', 'python']));
  });

  it('SOURCES.md exists beside the rules (AC5)', () => {
    expect(fs.existsSync(SOURCES_MD)).toBe(true);
  });

  it('every rule passes the audit: fixtures, results, source, licence, schema', () => {
    const problems = auditRules({
      entries: readCatalogueFiles(),
      grammars: defaultGrammars(),
      fixturesDir: FIXTURES,
      sourcesDoc: fs.readFileSync(SOURCES_MD, 'utf8'),
    });
    expect(problems).toEqual([]);
  });
});

describe('SOURCES.md (AC5)', () => {
  it('lists every rule origin and its licence, and names each licence used', () => {
    const doc = fs.readFileSync(SOURCES_MD, 'utf8');
    for (const { catalogue } of readCatalogueFiles()) {
      for (const r of catalogue.rules) {
        const row = doc.split('\n').find((l) => l.includes(`\`${r.id}\``));
        expect(row, r.id).toBeDefined();
        expect(row, r.id).toContain(r.licence);
        expect(row, r.id).toContain(r.source);
      }
    }
    for (const lic of ['Apache-2.0', 'MPL-2.0']) expect(doc).toContain(lic);
    for (const origin of ['Bandit', 'eslint-plugin-security', 'eslint-plugin-no-unsanitized', 'gosec']) expect(doc).toContain(origin);
  });
});

describe('the audit fails when a rule has a gap (AC6)', () => {
  const tmp = [];
  afterEach(() => {
    while (tmp.length) fs.rmSync(tmp.pop(), { recursive: true, force: true });
  });

  const pythonEntry = () => readCatalogueFiles().find((e) => e.id === 'python');
  const SOURCES = '| Rule | Source | Licence |\n|---|---|---|\n| `py-eval` | Bandit B307 eval | Apache-2.0 |\n';

  /** A one-rule python catalogue (py-eval) with its fixtures copied into a temp dir. */
  function setup({ vulnerable, safe } = {}) {
    const entry = structuredClone(pythonEntry());
    entry.catalogue.rules = entry.catalogue.rules.filter((r) => r.id === 'py-eval');
    entry.catalogue.smellOverlap = [];
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'secf002-fixtures-'));
    tmp.push(dir);
    const ruleDir = path.join(dir, 'python', 'py-eval');
    fs.mkdirSync(ruleDir, { recursive: true });
    const src = path.join(FIXTURES, 'python', 'py-eval');
    if (vulnerable !== null) fs.writeFileSync(path.join(ruleDir, 'vulnerable.py'), vulnerable ?? fs.readFileSync(path.join(src, 'vulnerable.py'), 'utf8'));
    if (safe !== null) fs.writeFileSync(path.join(ruleDir, 'safe.py'), safe ?? fs.readFileSync(path.join(src, 'safe.py'), 'utf8'));
    return { entry, dir };
  }
  const audit = (entry, dir, sourcesDoc = SOURCES) => auditRules({ entries: [entry], grammars: defaultGrammars(), fixturesDir: dir, sourcesDoc });

  it('passes for the intact one-rule setup', () => {
    const { entry, dir } = setup();
    expect(audit(entry, dir)).toEqual([]);
  });

  it('a missing vulnerable fixture', () => {
    const { entry, dir } = setup({ vulnerable: null });
    expect(audit(entry, dir).join('\n')).toMatch(/py-eval: lacks a vulnerable fixture/);
  });

  it('a missing safe fixture', () => {
    const { entry, dir } = setup({ safe: null });
    expect(audit(entry, dir).join('\n')).toMatch(/py-eval: lacks a safe fixture/);
  });

  it('a missing source or licence', () => {
    const { entry, dir } = setup();
    entry.catalogue.rules[0].source = '';
    entry.catalogue.rules[0].licence = 'GPL-3.0';
    // Schema validation catches both first.
    expect(audit(entry, dir).join('\n')).toMatch(/fails schema validation.*(source|licence)/);
  });

  it('a rule not listed in SOURCES.md, or listed with another licence', () => {
    const { entry, dir } = setup();
    expect(audit(entry, dir, '| Rule | Source | Licence |\n').join('\n')).toMatch(/not listed in SOURCES\.md/);
    expect(audit(entry, dir, '| `py-eval` | Bandit | MIT |\n').join('\n')).toMatch(/SOURCES\.md licence differs/);
  });

  it('a vulnerable fixture the rule does not report as marked', () => {
    const { entry, dir } = setup({ vulnerable: 'def f(x):\n    return eval(x)\n    y = 1  # expect-match\n' });
    expect(audit(entry, dir).join('\n')).toMatch(/wrong vulnerable fixture result/);
  });

  it('a vulnerable fixture without expect-match markers', () => {
    const { entry, dir } = setup({ vulnerable: 'x = 1\n' });
    expect(audit(entry, dir).join('\n')).toMatch(/no expect-match markers/);
  });

  it('a safe fixture the rule reports', () => {
    const { entry, dir } = setup({ safe: 'def f(x):\n    return eval(x)\n' });
    expect(audit(entry, dir).join('\n')).toMatch(/wrong safe fixture result/);
  });

  it('a catalogue that fails schema validation', () => {
    const { entry, dir } = setup();
    entry.catalogue.rules[0].matcher = { kind: 'ast-grep', pattern: 'x' };
    expect(audit(entry, dir).join('\n')).toMatch(/fails schema validation/);
  });

  it('a fixture folder for a rule that does not exist', () => {
    const { entry, dir } = setup();
    fs.mkdirSync(path.join(dir, 'python', 'py-gone'));
    expect(audit(entry, dir).join('\n')).toMatch(/py-gone: fixture folder for an unknown rule/);
  });
});
