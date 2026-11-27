// XLAP-006 (epic 41 §3.3, §3.6): the anti-pattern rule engine. matchBlob runs
// the compiled catalogue over one parsed blob: whole-file text hints first,
// then where / unless predicates over concept records, resolution-aware
// silence (`needs`), and `insight-ignore: <rule-id>` inline suppression. The
// toy rules here live in a temp catalogue; the shipped catalogue has no rules
// yet (XLAP-011…017 add them).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureGrammarsLoaded } from '../../../../src/worker/parse/grammarLoader.js';
import { loadAntipatternCatalogue, validateRuleFile } from '../../../../src/shared/antipatterns/catalogue.js';
import { matchBlob, findInlineSuppressions } from '../../../../src/shared/antipatterns/engine.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');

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

const rule = (over = {}) => ({
  id: 'performance/toy-query-in-loop',
  theme: 'performance',
  category: 'performance',
  severity: 'warning',
  concept: 'Call',
  textHint: 'toy_query',
  where: [
    { field: 'calleeName', op: 'eq', value: 'toy_query' },
    { within: 'Loop' },
  ],
  unless: [{ field: 'awaited', op: 'eq', value: true }],
  needs: 'name',
  message: 'Runs a toy query once for every item of the loop.',
  fix: 'Fetch everything before the loop in one query.',
  replacesSmells: [],
  source: 'original',
  licence: 'original',
  ...over,
});

const RULES = [
  rule(),
  // Same as the toy rule, but its hint never matches: must never run.
  rule({ id: 'performance/toy-hint-miss', textHint: 'zz_never_in_any_file_zz' }),
  // Needs a resolved callee.
  rule({ id: 'performance/toy-resolved', textHint: 'toy_query', needs: 'resolved', where: [{ field: 'calleeName', op: 'eq', value: 'toy_query' }] }),
];

let tmp;
let catalogue;
let grammars;
const trees = [];

beforeAll(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xlap006-'));
  const rulesDir = path.join(tmp, 'rules');
  const modelsDir = path.join(tmp, 'models');
  fs.mkdirSync(rulesDir);
  fs.mkdirSync(modelsDir);
  fs.writeFileSync(path.join(rulesDir, 'performance.json'), JSON.stringify({ theme: 'performance', version: 1, rules: RULES }));
  fs.writeFileSync(path.join(modelsDir, 'js.json'), JSON.stringify(emptyModel('js', ['javascript', 'typescript', 'tsx'])));
  fs.writeFileSync(path.join(modelsDir, 'python.json'), JSON.stringify(emptyModel('python', ['python'])));
  fs.writeFileSync(path.join(modelsDir, 'ruby.json'), JSON.stringify(emptyModel('ruby', ['ruby'])));
  const maturityPath = path.join(tmp, 'maturity.json');
  fs.writeFileSync(maturityPath, JSON.stringify({ version: 1, entries: [] }));
  catalogue = loadAntipatternCatalogue({ rulesDir, modelsDir, maturityPath });
  grammars = await ensureGrammarsLoaded();
});

afterAll(() => {
  for (const t of trees.splice(0)) t.delete();
  fs.rmSync(tmp, { recursive: true, force: true });
});

function run(language, text, extra = {}) {
  const tree = grammars.parse(language, text);
  trees.push(tree);
  return matchBlob({ tree, language, path: `src/sample.${language}`, text, catalogue, ...extra });
}

const ids = (rows) => rows.map((r) => r.rule_id).sort();
const of = (rows, id) => rows.filter((r) => r.rule_id === id);

// The same constructs in each family. Line numbers line up across files:
// line 2 is the call inside the loop, line 4 the call outside any loop.
const SAME_CONSTRUCT = {
  javascript: ['function work(items) {', '  for (const it of items) { toy_query(it); }', '}', 'toy_query(1);', ''].join('\n'),
  typescript: ['function work(items: number[]) {', '  for (const it of items) { toy_query(it); }', '}', 'toy_query(1);', ''].join('\n'),
  python: ['def work(items):', '    for it in items: toy_query(it)', '', 'toy_query(1)', ''].join('\n'),
  ruby: ['def work(items)', '  items.each { |it| toy_query(it) }', 'end', 'toy_query(1)', ''].join('\n'),
};

describe('matchBlob: rows', () => {
  it('returns raw-match rows with rule id, lines, enclosing symbol, evidence kinds, basis and anchor', () => {
    const rows = of(run('javascript', SAME_CONSTRUCT.javascript), 'performance/toy-query-in-loop');
    expect(rows).toHaveLength(1);
    const [row] = rows;
    expect(row).toMatchObject({
      rule_id: 'performance/toy-query-in-loop',
      start_line: 2,
      end_line: 2,
      basis: 'name',
      suppressed_inline: 0,
    });
    expect(row.symbol).toMatchObject({ name: 'work', qualifiedName: 'work', startLine: 1, endLine: 3 });
    expect(row.evidence.map((e) => e.kind)).toEqual(['Call', 'Loop']);
    expect(row.evidence[0]).toMatchObject({ kind: 'Call', calleeName: 'toy_query' });
    expect(typeof row.anchor).toBe('string');
    expect(row.anchor.length).toBeGreaterThan(0);
  });

  it('stores no source text: evidence holds kinds and names only, the anchor is a hash', () => {
    const text = 'function work(items) {\n  for (const it of items) { toy_query(it + "SECRET_LITERAL"); }\n}\n';
    const rows = run('javascript', text);
    const json = JSON.stringify(rows);
    expect(json).not.toContain('SECRET_LITERAL');
    for (const r of rows) expect(r.anchor).toMatch(/^[0-9a-z]+$/);
  });

  it('keeps the anchor stable when lines are inserted above', () => {
    const a = of(run('javascript', SAME_CONSTRUCT.javascript), 'performance/toy-query-in-loop')[0];
    const b = of(run('javascript', `// header\n\n${SAME_CONSTRUCT.javascript}`), 'performance/toy-query-in-loop')[0];
    expect(b.start_line).toBe(a.start_line + 2);
    expect(b.anchor).toBe(a.anchor);
  });

  it('runs only rules whose whole-file text hint matches', () => {
    const rows = run('javascript', SAME_CONSTRUCT.javascript);
    expect(ids(rows)).not.toContain('performance/toy-hint-miss');
    // No rule's hint matches: nothing at all, even though a loop with a call exists.
    expect(run('javascript', 'for (const x of xs) { other(x); }\n')).toEqual([]);
  });

  it('evaluates unless excuses over the record', () => {
    const text = 'async function work(items) {\n  for (const it of items) { await toy_query(it); }\n}\n';
    expect(of(run('javascript', text), 'performance/toy-query-in-loop')).toEqual([]);
  });

  it('returns no rows for a language with no concept adapter', () => {
    const tree = grammars.parse('javascript', SAME_CONSTRUCT.javascript);
    trees.push(tree);
    expect(matchBlob({ tree, language: 'cobol', path: 'x.cbl', text: SAME_CONSTRUCT.javascript, catalogue })).toEqual([]);
  });

  it('uses the shipped catalogue when none is passed (no rules yet → no rows)', () => {
    const tree = grammars.parse('javascript', SAME_CONSTRUCT.javascript);
    trees.push(tree);
    expect(matchBlob({ tree, language: 'javascript', path: 'a.js', text: SAME_CONSTRUCT.javascript })).toEqual([]);
  });
});

describe('matchBlob: identical verdicts across the three language families', () => {
  const verdict = (language) => {
    const rows = of(run(language, SAME_CONSTRUCT[language]), 'performance/toy-query-in-loop');
    return rows.map((r) => ({ line: r.start_line, basis: r.basis, kinds: r.evidence.map((e) => e.kind), symbol: r.symbol?.name ?? null }));
  };

  it.each(['javascript', 'typescript', 'python', 'ruby'])('%s: one finding, on the call inside the loop', (language) => {
    expect(verdict(language)).toEqual([{ line: 2, basis: 'name', kinds: ['Call', 'Loop'], symbol: 'work' }]);
  });

  it('JS family, Python and Ruby agree', () => {
    const v = ['javascript', 'python', 'ruby'].map(verdict);
    expect(v[1]).toEqual(v[0]);
    expect(v[2]).toEqual(v[0]);
  });
});

describe('matchBlob: needs=resolved', () => {
  it('never matches a name-only call (JS family)', () => {
    const rows = of(run('javascript', 'toy_query(1);\n'), 'performance/toy-resolved');
    expect(rows).toEqual([]);
  });

  it('never matches a name-only call (Python)', () => {
    expect(of(run('python', 'toy_query(1)\n'), 'performance/toy-resolved')).toEqual([]);
  });

  it('never matches a name-only call (Ruby)', () => {
    expect(of(run('ruby', 'toy_query(1)\n'), 'performance/toy-resolved')).toEqual([]);
  });

  it('matches the same call once it is resolved from an import, with basis resolved', () => {
    const js = of(run('javascript', "import { toy_query } from './db.js';\ntoy_query(1);\n"), 'performance/toy-resolved');
    expect(js).toHaveLength(1);
    expect(js[0]).toMatchObject({ start_line: 2, basis: 'resolved' });
    const py = of(run('python', 'from db import toy_query\ntoy_query(1)\n'), 'performance/toy-resolved');
    expect(py).toHaveLength(1);
    expect(py[0]).toMatchObject({ start_line: 2, basis: 'resolved' });
  });

  it('matches a Ruby call on a model constant only when resolveModel resolves it', () => {
    const text = 'Order.toy_query(1)\n';
    expect(of(run('ruby', text), 'performance/toy-resolved')).toEqual([]);
    const options = { resolveModel: (spec) => (spec === 'Order' ? 'app/models/order.rb' : null) };
    const rows = of(run('ruby', text, { options }), 'performance/toy-resolved');
    expect(rows).toHaveLength(1);
    expect(rows[0].basis).toBe('resolved');
  });
});

describe('matchBlob: insight-ignore inline suppression', () => {
  const ID = 'performance/toy-query-in-loop';

  it('sets suppressed_inline for a comment on the match line', () => {
    const text = 'function work(items) {\n  for (const it of items) { toy_query(it); } // insight-ignore: performance/toy-query-in-loop\n}\n';
    const [row] = of(run('javascript', text), ID);
    expect(row.suppressed_inline).toBe(1);
  });

  it('sets suppressed_inline for a comment on the line above (Python and Ruby # comments)', () => {
    const py = 'def work(items):\n    # insight-ignore: performance/toy-query-in-loop\n    for it in items: toy_query(it)\n';
    expect(of(run('python', py), ID)[0].suppressed_inline).toBe(1);
    const rb = 'def work(items)\n  # insight-ignore: performance/toy-query-in-loop\n  items.each { |it| toy_query(it) }\nend\n';
    expect(of(run('ruby', rb), ID)[0].suppressed_inline).toBe(1);
  });

  it('accepts a list of rule ids', () => {
    const text = 'function work(items) {\n  // insight-ignore: logic/other, performance/toy-query-in-loop\n  for (const it of items) { toy_query(it); }\n}\n';
    expect(of(run('javascript', text), ID)[0].suppressed_inline).toBe(1);
  });

  it('does not suppress another rule, a comment two lines above, or text without a comment marker', () => {
    const other = 'function work(items) {\n  // insight-ignore: performance/other-rule\n  for (const it of items) { toy_query(it); }\n}\n';
    expect(of(run('javascript', other), ID)[0].suppressed_inline).toBe(0);
    const far = 'function work(items) {\n  // insight-ignore: performance/toy-query-in-loop\n\n  for (const it of items) { toy_query(it); }\n}\n';
    expect(of(run('javascript', far), ID)[0].suppressed_inline).toBe(0);
    const noMarker = 'function work(items) {\n  const s = "insight-ignore: performance/toy-query-in-loop";\n  for (const it of items) { toy_query(it); }\n}\n';
    expect(of(run('javascript', noMarker), ID)[0].suppressed_inline).toBe(0);
  });

  it('findInlineSuppressions reads rule ids with a theme prefix', () => {
    const m = findInlineSuppressions('x();\n# insight-ignore: async/floating-promise, logic/duplicate-condition\n');
    expect([...m.get(2)].sort()).toEqual(['async/floating-promise', 'logic/duplicate-condition']);
  });

  it('never writes to the source file', () => {
    const file = path.join(tmp, 'sample.js');
    const text = 'function work(items) {\n  for (const it of items) { toy_query(it); }\n}\n';
    fs.writeFileSync(file, text);
    const before = fs.statSync(file).mtimeMs;
    const rows = run('javascript', fs.readFileSync(file, 'utf8'), { path: file });
    expect(rows.length).toBeGreaterThan(0);
    expect(fs.readFileSync(file, 'utf8')).toBe(text);
    expect(fs.statSync(file).mtimeMs).toBe(before);
    // The engine has no file-system access of its own.
    const src = fs.readFileSync(path.join(root, 'src/shared/antipatterns/engine.js'), 'utf8');
    expect(src).not.toMatch(/from ['"](?:node:)?fs(?:\/promises)?['"]/);
  });
});

describe('catalogue: textHint', () => {
  it('is accepted by the rule schema and rejected when not a valid regular expression', () => {
    expect(validateRuleFile({ theme: 'performance', version: 1, rules: [rule()] })).toEqual([]);
    const bad = validateRuleFile({ theme: 'performance', version: 1, rules: [rule({ textHint: '(' })] });
    expect(bad.join('\n')).toMatch(/textHint/);
  });
});
