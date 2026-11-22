// SECF-001 spike (epic 29, ticket 1): the security rule catalogue schema, the
// first TS/JS and Python rule sets with their fixtures, the minimal matcher,
// the smell-overlap decisions and the recorded precision and timing.
//
// Fixtures live in tests/fixtures/security/<catalogue>/<rule-id>/ as one
// `vulnerable.*` and one `safe.*` file. Every line of a vulnerable fixture that
// the rule must report ends with an `expect-match` comment; the rule must
// report exactly those lines, and nothing at all in the safe fixture.
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureGrammarsLoaded, defaultGrammars } from '../../../src/worker/parse/grammarLoader.js';
import { languageForPath } from '../../../src/shared/files/languageByExtension.js';
import { detectSmells, SMELL_RULES } from '../../../src/worker/transform/smells.js';
import { validateAgainstSchema } from '../../../src/shared/security/schemaCheck.js';
import { matchSource, classifyArgument, compileCatalogue } from '../../../src/shared/security/matcher.js';
import { confidenceFor } from '../../../scripts/spikes/secf-001/ladder.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const SECURITY_DIR = path.join(root, 'src/shared/security');
const SCHEMA_PATH = path.join(SECURITY_DIR, 'catalogue.schema.json');
const RULE_FILES = { javascript: 'rules/javascript.json', python: 'rules/python.json' };
const FIXTURES = path.join(root, 'tests/fixtures/security');
const SPIKE_DOC = path.join(root, 'docs/ScratchPad/secf-001-spike.md');
const RESULTS_PATH = path.join(root, 'scripts/spikes/secf-001/results.json');

const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const schema = () => readJson(SCHEMA_PATH);
const catalogue = (name) => readJson(path.join(SECURITY_DIR, RULE_FILES[name]));

const REQUIRED_RULE_FIELDS = ['id', 'language', 'title', 'cwe', 'owasp', 'severity', 'baseConfidence', 'matcher', 'message', 'fix', 'source', 'licence'];
const PERMITTED_LICENCES = ['Apache-2.0', 'MIT', 'MPL-2.0', 'original'];

/** The ten classes the spike must cover, as alternative CWE ids. */
const CLASSES = {
  'SQL injection': ['CWE-89'],
  'command injection': ['CWE-78'],
  eval: ['CWE-94', 'CWE-95'],
  deserialisation: ['CWE-502'],
  'path traversal': ['CWE-22'],
  XSS: ['CWE-79'],
  SSRF: ['CWE-918'],
  'weak hash': ['CWE-327', 'CWE-328'],
  'insecure randomness': ['CWE-330'],
  'disabled TLS': ['CWE-295'],
};

/** Smell rules (epic 7) that touch security and need an explicit keep/move decision. */
const SECURITY_ADJACENT_SMELLS = ['ts/any', 'ts/ts-ignore', 'js/eslint-disable', 'py/bare-except', 'rust/unsafe', 'ruby/string-eval'];

function fixtureDirs(name) {
  const dir = path.join(FIXTURES, name);
  return fs.existsSync(dir) ? fs.readdirSync(dir).filter((d) => fs.statSync(path.join(dir, d)).isDirectory()) : [];
}

function fixtureFile(name, ruleId, kind) {
  const dir = path.join(FIXTURES, name, ruleId);
  const file = fs.existsSync(dir) ? fs.readdirSync(dir).find((f) => f.startsWith(`${kind}.`)) : undefined;
  return file ? path.join(dir, file) : null;
}

function expectedLines(text) {
  const out = [];
  text.split('\n').forEach((line, i) => {
    if (/(?:\/\/|#)\s*expect-match\b/.test(line)) out.push(i + 1);
  });
  return out;
}

/** Regex rules read config files only, so their fixtures are matched under a path the rule names. */
function repoPathFor(rule, file) {
  return rule.matcher.kind === 'regex' ? `proj/${rule.matcher.files[0].replace(/^\*\*\//, '').replace(/\*/g, 'x')}` : `src/${path.basename(file)}`;
}

function runFixture(compiled, file, repoPath) {
  const text = fs.readFileSync(file, 'utf8');
  const language = languageForPath(file);
  return { text, language, matches: matchSource({ catalogue: compiled, language, path: repoPath ?? path.basename(file), text, grammars: defaultGrammars() }) };
}

// --- AC1 / AC2: the schema ---------------------------------------------------------

describe('catalogue schema (AC1, AC2)', () => {
  it('exists under src/shared/security/ and is a JSON Schema document', () => {
    const s = schema();
    expect(s.$schema).toMatch(/json-schema\.org/);
    expect(s.type).toBe('object');
    expect(s.required).toEqual(expect.arrayContaining(['catalogue', 'version', 'languages', 'sources', 'sanitisers', 'rules']));
  });

  it('defines every rule field', () => {
    const rule = schema().$defs.rule;
    expect(rule.required).toEqual(expect.arrayContaining(REQUIRED_RULE_FIELDS));
    for (const f of REQUIRED_RULE_FIELDS) expect(rule.properties[f], f).toBeDefined();
    expect(rule.properties.cwe.type).toBe('array');
    expect(rule.properties.severity.enum).toEqual(['low', 'medium', 'high', 'critical']);
    expect(rule.properties.baseConfidence.enum).toEqual(['low', 'medium']);
  });

  it('defines per-language sources and sanitisers', () => {
    const d = schema().$defs;
    expect(d.source.required).toEqual(expect.arrayContaining(['id', 'framework', 'kind']));
    expect(d.sanitiser.required).toEqual(expect.arrayContaining(['id', 'name']));
  });

  it('defines the call, query and regex matcher kinds', () => {
    const d = schema().$defs;
    expect(d.matcher.oneOf.map((m) => m.$ref)).toEqual(['#/$defs/callMatcher', '#/$defs/queryMatcher', '#/$defs/regexMatcher']);
    expect(d.callMatcher.properties.kind.const).toBe('call');
    expect(d.callMatcher.properties.callee).toBeDefined();
    expect(d.callMatcher.properties.receiver).toBeDefined();
    expect(d.callMatcher.properties.module).toBeDefined();
    expect(d.argumentPredicate.items.enum).toEqual(['literal', 'nonliteral', 'interpolated', 'source']);
    expect(d.queryMatcher.properties.kind.const).toBe('query');
    expect(d.queryMatcher.required).toContain('query');
    expect(d.regexMatcher.properties.kind.const).toBe('regex');
    // Regex is for config files only, so it must name the files it applies to.
    expect(d.regexMatcher.required).toEqual(expect.arrayContaining(['pattern', 'files']));
  });

  it('the schema check rejects a broken rule file', () => {
    const bad = { catalogue: 'javascript', version: 1, languages: ['javascript'], sources: [], sanitisers: [], rules: [{ id: 'x' }] };
    expect(validateAgainstSchema(bad, schema()).length).toBeGreaterThan(0);
    const badKind = structuredClone(catalogue('javascript'));
    badKind.rules[0].matcher = { kind: 'ast-grep', pattern: 'x' };
    expect(validateAgainstSchema(badKind, schema()).length).toBeGreaterThan(0);
  });
});

// --- AC3 / AC8: the rule files ------------------------------------------------------

describe.each(Object.keys(RULE_FILES))('%s rule file (AC3, AC8)', (name) => {
  it('validates against the schema', () => {
    expect(validateAgainstSchema(catalogue(name), schema())).toEqual([]);
  });

  it('holds about 10 rules with unique, language-prefixed ids', () => {
    const c = catalogue(name);
    expect(c.rules.length).toBeGreaterThanOrEqual(9);
    expect(c.rules.length).toBeLessThanOrEqual(14);
    const ids = c.rules.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    const prefix = name === 'javascript' ? 'js-' : 'py-';
    for (const id of ids) expect(id.startsWith(prefix), id).toBe(true);
    for (const r of c.rules) expect(r.language).toBe(c.catalogue);
  });

  it('records a source and a permitted licence for every rule', () => {
    for (const r of catalogue(name).rules) {
      expect(r.source.trim().length, r.id).toBeGreaterThan(3);
      expect(PERMITTED_LICENCES, r.id).toContain(r.licence);
    }
  });

  it('has request sources and sanitisers', () => {
    const c = catalogue(name);
    expect(c.sources.length).toBeGreaterThan(0);
    expect(c.sanitisers.length).toBeGreaterThan(0);
  });

  it('compiles: every tree-sitter query and regex is valid', async () => {
    await ensureGrammarsLoaded();
    const c = catalogue(name);
    expect(() => compileCatalogue(c, defaultGrammars())).not.toThrow();
  });
});

it('javascript.json covers TS, JS and TSX', () => {
  expect(catalogue('javascript').languages).toEqual(['javascript', 'typescript', 'tsx']);
  expect(catalogue('python').languages).toEqual(['python']);
});

it('the two rule files together cover the ten classes (AC3)', () => {
  const cwes = new Set([...catalogue('javascript').rules, ...catalogue('python').rules].flatMap((r) => r.cwe));
  for (const [cls, ids] of Object.entries(CLASSES)) expect(ids.some((id) => cwes.has(id)), cls).toBe(true);
});

// --- AC4: fixtures -------------------------------------------------------------------

describe.each(Object.keys(RULE_FILES))('%s fixtures (AC4)', (name) => {
  let compiled;
  beforeAll(async () => {
    await ensureGrammarsLoaded();
    compiled = compileCatalogue(catalogue(name), defaultGrammars());
  });

  it('every rule has a vulnerable and a safe fixture, and no fixture is orphaned', () => {
    const ids = catalogue(name).rules.map((r) => r.id);
    for (const id of ids) {
      expect(fixtureFile(name, id, 'vulnerable'), `${id} vulnerable`).not.toBeNull();
      expect(fixtureFile(name, id, 'safe'), `${id} safe`).not.toBeNull();
    }
    for (const dir of fixtureDirs(name)) expect(ids, dir).toContain(dir);
  });

  it('each rule reports exactly the marked lines of its vulnerable fixture', () => {
    for (const r of catalogue(name).rules) {
      const file = fixtureFile(name, r.id, 'vulnerable');
      const { text, matches } = runFixture(compiled, file, repoPathFor(r, file));
      const want = expectedLines(text);
      expect(want.length, `${r.id}: no expect-match markers`).toBeGreaterThan(0);
      const got = [...new Set(matches.filter((m) => m.ruleId === r.id).map((m) => m.startLine))].sort((a, b) => a - b);
      expect(got, r.id).toEqual(want);
    }
  });

  it('each rule reports nothing in its safe fixture', () => {
    for (const r of catalogue(name).rules) {
      const file = fixtureFile(name, r.id, 'safe');
      const { matches } = runFixture(compiled, file, repoPathFor(r, file));
      expect(matches.filter((m) => m.ruleId === r.id), r.id).toEqual([]);
    }
  });

  it('no line in any fixture is reported by two security rules', () => {
    for (const r of catalogue(name).rules) {
      for (const kind of ['vulnerable', 'safe']) {
        const file = fixtureFile(name, r.id, kind);
        const { matches } = runFixture(compiled, file, repoPathFor(r, file));
        const byLine = new Map();
        for (const m of matches) byLine.set(m.startLine, new Set([...(byLine.get(m.startLine) ?? []), m.ruleId]));
        for (const [line, rules] of byLine) expect(rules.size, `${r.id}/${kind}:${line} ${[...rules]}`).toBe(1);
      }
    }
  });
});

// --- the matcher's evidence ------------------------------------------------------------

describe('argument evidence (epic 29 §3 evidence ladder inputs)', () => {
  let compiled;
  beforeAll(async () => {
    await ensureGrammarsLoaded();
    compiled = { javascript: compileCatalogue(catalogue('javascript'), defaultGrammars()), python: compileCatalogue(catalogue('python'), defaultGrammars()) };
  });

  const argOf = (language, src) => {
    const tree = defaultGrammars().parse(language, src);
    try {
      let n = tree.rootNode;
      while (n && !['call_expression', 'call'].includes(n.type)) n = n.namedChild(0);
      const args = n.childForFieldName('arguments').namedChildren;
      return classifyArgument(args[0], { catalogue: compiled[language === 'python' ? 'python' : 'javascript'], language });
    } finally {
      tree.delete();
    }
  };

  it('classifies literal, nonliteral, interpolated and source arguments in JS', () => {
    expect(argOf('javascript', "f('select 1')").kind).toBe('literal');
    expect(argOf('javascript', "f('a' + 'b')").kind).toBe('literal');
    expect(argOf('javascript', 'f(sql)').kind).toBe('nonliteral');
    expect(argOf('javascript', 'f(`select ${id}`)').kind).toBe('interpolated');
    expect(argOf('javascript', "f('select ' + id)").kind).toBe('interpolated');
    expect(argOf('javascript', 'f(req.query.id)').kind).toBe('source');
    expect(argOf('javascript', 'f(`x ${req.params.id}`)').kind).toBe('source');
  });

  it('classifies literal, nonliteral, interpolated and source arguments in Python', () => {
    expect(argOf('python', "f('select 1')").kind).toBe('literal');
    expect(argOf('python', 'f(sql)').kind).toBe('nonliteral');
    expect(argOf('python', "f(f'select {x}')").kind).toBe('interpolated');
    expect(argOf('python', "f('select %s' % x)").kind).toBe('interpolated');
    expect(argOf('python', "f('select {}'.format(x))").kind).toBe('interpolated');
    expect(argOf('python', "f(request.args.get('id'))").kind).toBe('source');
  });

  it('sees a source one assignment away in the same function, and a sanitiser on the path', () => {
    const js = "function h(req, res) { const id = req.query.id; db.query(`select * from t where id = ${id}`); }";
    const [m] = matchSource({ catalogue: compiled.javascript, language: 'javascript', path: 'a.js', text: js, grammars: defaultGrammars() }).filter((x) => x.ruleId === 'js-sql-string');
    expect(m.argKind).toBe('source');
    const py = 'import subprocess, shlex\ndef h(request):\n    name = request.GET["n"]\n    subprocess.run("ls " + shlex.quote(name), shell=True)\n';
    const [p] = matchSource({ catalogue: compiled.python, language: 'python', path: 'a.py', text: py, grammars: defaultGrammars() }).filter((x) => x.ruleId === 'py-subprocess-shell');
    expect(p.argKind).toBe('source');
    expect(p.sanitised).toBe(true);
  });

  it('does not treat string literal text as a source, or a non-pass-through call result as one', () => {
    const js = "function h(req) { eval('see location.hash and req.query'); }";
    expect(matchSource({ catalogue: compiled.javascript, language: 'javascript', path: 'a.js', text: js, grammars: defaultGrammars() })).toEqual([]);
    const py = 'from flask import send_file\n@app.route("/x")\ndef x():\n    t = request.args.get("t")\n    out = dump_csv(name=t)\n    return send_file(out)\n';
    expect(matchSource({ catalogue: compiled.python, language: 'python', path: 'a.py', text: py, grammars: defaultGrammars() }).filter((m) => m.ruleId === 'py-path-traversal')).toEqual([]);
  });

  it('counts constant-only names and constant conditionals as literal', () => {
    const js = "const { execSync } = require('child_process');\nconst SUDO = x ? '' : 'sudo ';\nfunction f(bun) { const c = `${SUDO}docker ps`; execSync(c); execSync(bun ? 'a' : 'b'); }";
    expect(matchSource({ catalogue: compiled.javascript, language: 'javascript', path: 'a.js', text: js, grammars: defaultGrammars() })).toEqual([]);
    const reassigned = "const { execSync } = require('child_process');\nfunction f(arg) { let c = 'ls'; c = arg; execSync(c); }";
    expect(matchSource({ catalogue: compiled.javascript, language: 'javascript', path: 'a.js', text: reassigned, grammars: defaultGrammars() })).toHaveLength(1);
  });

  it('skips a bare builtin shadowed by a module-level definition', () => {
    const py = 'def eval(expr, env):\n    return expr\n\ndef run(x, env):\n    return eval(x, env)\n';
    expect(matchSource({ catalogue: compiled.python, language: 'python', path: 'a.py', text: py, grammars: defaultGrammars() })).toEqual([]);
  });

  it('treats FastAPI route parameters as sources', () => {
    const py = 'import requests\n@router.get("/fetch")\ndef fetch(url: str):\n    return requests.get(url)\n';
    const [m] = matchSource({ catalogue: compiled.python, language: 'python', path: 'a.py', text: py, grammars: defaultGrammars() }).filter((x) => x.ruleId === 'py-ssrf');
    expect(m.argKind).toBe('source');
  });

  it('maps evidence to the spike ladder: source high, nonliteral medium, literal base, sanitiser one step down', () => {
    const rule = { baseConfidence: 'low' };
    expect(confidenceFor({ argKind: 'source', sanitised: false }, rule)).toBe('high');
    expect(confidenceFor({ argKind: 'source', sanitised: true }, rule)).toBe('medium');
    expect(confidenceFor({ argKind: 'interpolated', sanitised: false }, rule)).toBe('medium');
    expect(confidenceFor({ argKind: 'nonliteral', sanitised: true }, rule)).toBe('low');
    expect(confidenceFor({ argKind: 'literal', sanitised: false }, rule)).toBe('low');
    expect(confidenceFor({ argKind: null, sanitised: false }, { baseConfidence: 'medium' })).toBe('medium');
  });
});

// --- AC6: smell overlap ------------------------------------------------------------------

describe('overlap with epic 7 smell rules (AC6)', () => {
  const decisions = () => [...catalogue('javascript').smellOverlap, ...catalogue('python').smellOverlap];

  it('decides keep or move for every security-adjacent smell rule', () => {
    const smellIds = SMELL_RULES.map((r) => r.id);
    const byId = new Map(decisions().map((d) => [d.smell, d]));
    for (const id of SECURITY_ADJACENT_SMELLS) {
      expect(smellIds, id).toContain(id);
      expect(byId.get(id), id).toBeDefined();
      expect(['keep', 'move']).toContain(byId.get(id).decision);
      expect(byId.get(id).reason.length).toBeGreaterThan(10);
    }
  });

  it('a smell kept as a smell has no security rule claiming it, and a moved one names its security rule', () => {
    const ruleIds = new Set([...catalogue('javascript').rules, ...catalogue('python').rules].map((r) => r.id));
    for (const d of decisions()) {
      if (d.decision === 'keep') expect(d.securityRule ?? null, d.smell).toBeNull();
      else expect(typeof d.securityRule, d.smell).toBe('string');
      // A move that lands in this spike's catalogues must point at a real rule.
      if (d.decision === 'move' && /^(js|py)-/.test(d.securityRule)) expect(ruleIds.has(d.securityRule), d.smell).toBe(true);
    }
  });

  it('no smell rule reports a line a security rule reports in the vulnerable fixtures', () => {
    for (const name of Object.keys(RULE_FILES)) {
      for (const r of catalogue(name).rules) {
        const file = fixtureFile(name, r.id, 'vulnerable');
        const text = fs.readFileSync(file, 'utf8');
        const smellLines = new Set(detectSmells({ path: `src/${path.basename(file)}`, language: languageForPath(file), content: text }).map((s) => s.line));
        for (const line of expectedLines(text)) expect(smellLines.has(line), `${r.id}:${line}`).toBe(false);
      }
    }
  });
});

// --- AC5 / AC7: recorded results ------------------------------------------------------------

describe('recorded spike results (AC5, AC7)', () => {
  it('results.json records precision of high-confidence findings on two real repos and the timing', () => {
    const r = readJson(RESULTS_PATH);
    expect(r.precision.length).toBeGreaterThanOrEqual(2);
    const repos = new Set(r.precision.map((p) => p.repo));
    expect(repos.size).toBeGreaterThanOrEqual(2);
    for (const p of r.precision) {
      expect(p.highFindings).toBeGreaterThanOrEqual(p.truePositives);
      if (p.highFindings === 0) expect(p.precision).toBeNull();
      else expect(p.precision).toBeCloseTo(p.truePositives / p.highFindings, 3);
    }
    expect(r.timing.referenceRepo).toBeTruthy();
    expect(r.timing.extraPercent).toBeTypeOf('number');
    expect(r.timing.targetPercent).toBe(15);
    expect(r.precisionOverall.target).toBe(0.8);
    expect(r.precision.some((p) => p.highFindings > 0)).toBe(true);
  });

  it('the spike note records results, smell decisions and dropped or downgraded rules', () => {
    const doc = fs.readFileSync(SPIKE_DOC, 'utf8');
    for (const heading of ['## Precision', '## Timing', '## Smell overlap', '## Dropped or downgraded', '## Decisions']) {
      expect(doc, heading).toContain(heading);
    }
  });
});
