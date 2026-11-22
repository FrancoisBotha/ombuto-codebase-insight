// SECF-002 AC1: the security catalogue loader reads every rules/<language>.json,
// validates each against catalogue.schema.json and exposes a catalogue version
// for the extractor version.
import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  RULES_DIR,
  readCatalogueFiles,
  validateCatalogue,
  loadCatalogues,
  CatalogueValidationError,
} from '../../../../src/shared/security/catalogue.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const realRulesDir = path.join(root, 'src/shared/security/rules');
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));

const tmpDirs = [];
function tempRulesDir(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'secf002-rules-'));
  tmpDirs.push(dir);
  for (const [name, value] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), typeof value === 'string' ? value : JSON.stringify(value, null, 2));
  }
  return dir;
}
afterEach(() => {
  while (tmpDirs.length) fs.rmSync(tmpDirs.pop(), { recursive: true, force: true });
});

const realCatalogue = (name) => readJson(path.join(realRulesDir, `${name}.json`));

describe('security catalogue loader (AC1)', () => {
  it('points at src/shared/security/rules by default', () => {
    expect(path.resolve(RULES_DIR)).toBe(path.resolve(realRulesDir));
  });

  it('discovers every rules/<language>.json file', () => {
    const want = fs.readdirSync(realRulesDir).filter((f) => f.endsWith('.json')).map((f) => f.replace(/\.json$/, '')).sort();
    const got = readCatalogueFiles().map((e) => e.id);
    expect(got).toEqual(want);
    expect(got).toEqual(expect.arrayContaining(['javascript', 'python']));
  });

  it('loads and validates the bundled catalogues', () => {
    const loaded = loadCatalogues();
    const ids = readCatalogueFiles().map((e) => e.id);
    expect([...loaded.byId.keys()].sort()).toEqual(ids);
    expect(ids).toEqual(expect.arrayContaining(['csharp', 'java', 'javascript', 'python']));
    expect(loaded.byId.get('python').rules.length).toBeGreaterThan(0);
    // Every language a catalogue claims maps back to it.
    expect(loaded.byLanguage.get('typescript')).toBe(loaded.byId.get('javascript'));
    expect(loaded.byLanguage.get('tsx')).toBe(loaded.byId.get('javascript'));
    expect(loaded.byLanguage.get('python')).toBe(loaded.byId.get('python'));
    expect(loaded.byLanguage.get('java')).toBe(loaded.byId.get('java'));
    expect(loaded.byLanguage.get('c_sharp')).toBe(loaded.byId.get('csharp'));
    expect(loaded.versions).toMatchObject({ javascript: 2, python: 2, java: 1, csharp: 1 });
    expect(Object.keys(loaded.versions).sort()).toEqual(ids);
  });

  it('exposes a stable catalogue version string', () => {
    const a = loadCatalogues();
    const b = loadCatalogues();
    expect(typeof a.version).toBe('string');
    expect(a.version).toMatch(/^[a-z0-9:+@.-]+$/);
    expect(a.version).toBe(b.version);
  });

  it('changes the catalogue version when any rule changes', () => {
    const js = realCatalogue('javascript');
    const py = realCatalogue('python');
    const base = loadCatalogues({ rulesDir: tempRulesDir({ 'javascript.json': js, 'python.json': py }) }).version;
    const edited = structuredClone(py);
    edited.rules[0].message = `${edited.rules[0].message} (edited)`;
    const changed = loadCatalogues({ rulesDir: tempRulesDir({ 'javascript.json': js, 'python.json': edited }) }).version;
    expect(changed).not.toBe(base);
    // Formatting alone does not change it.
    const reformatted = loadCatalogues({ rulesDir: tempRulesDir({ 'javascript.json': JSON.stringify(js), 'python.json': JSON.stringify(py) }) }).version;
    expect(reformatted).toBe(base);
  });

  it('throws a CatalogueValidationError naming the file when a catalogue fails the schema', () => {
    const bad = realCatalogue('python');
    delete bad.rules[0].licence;
    const dir = tempRulesDir({ 'python.json': bad });
    let err;
    try {
      loadCatalogues({ rulesDir: dir });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(CatalogueValidationError);
    expect(err.message).toContain('python.json');
    expect(err.errors.join('\n')).toMatch(/licence/);
  });

  it('throws on invalid JSON', () => {
    const dir = tempRulesDir({ 'python.json': '{ not json' });
    expect(() => loadCatalogues({ rulesDir: dir })).toThrow(CatalogueValidationError);
  });

  it('rejects a file whose name differs from its catalogue id', () => {
    expect(validateCatalogue(realCatalogue('python'), { file: 'snake.json' }).join('\n')).toMatch(/catalogue id/);
  });

  it('rejects a rule whose language is not the catalogue id, duplicate rule ids and a bad regex', () => {
    const c = realCatalogue('python');
    c.rules[1].language = 'javascript';
    c.rules[2].id = c.rules[0].id;
    const regexRule = c.rules.find((r) => r.matcher.kind === 'regex');
    regexRule.matcher.pattern = '(unclosed';
    const errors = validateCatalogue(c, { file: 'python.json' }).join('\n');
    expect(errors).toMatch(/language/);
    expect(errors).toMatch(/duplicate rule id/);
    expect(errors).toMatch(/regular expression/);
  });

  it('returns no errors for the bundled catalogues', () => {
    for (const e of readCatalogueFiles()) expect(validateCatalogue(e.catalogue, { file: e.file }), e.file).toEqual([]);
  });

  it('rejects a rule id or a language claimed by two catalogues', () => {
    const py = realCatalogue('python');
    const other = structuredClone(py);
    other.catalogue = 'other';
    other.rules = other.rules.map((r) => ({ ...r, language: 'other' }));
    const dir = tempRulesDir({ 'python.json': py, 'other.json': other });
    expect(() => loadCatalogues({ rulesDir: dir })).toThrow(/claimed by two catalogues|duplicate rule id/);
  });
});
