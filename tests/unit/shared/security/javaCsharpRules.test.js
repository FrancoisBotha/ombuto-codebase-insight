// SECF-005: the Java and C# security rule sets (epic 29 §3, §13 step 4).
// AC1: rules/java.json and rules/csharp.json hold 10–20 rules each, covering
//      the required classes (Runtime.exec, Process.Start among them).
// AC2: Spring @RequestParam / @PathVariable / @RequestBody and ASP.NET model
//      binding / Request.* are sources; sanitisers include parameterised query APIs.
// AC3: every rule has a CWE, OWASP category, both fixtures and a SOURCES.md row.
// AC4: the NFR-059 fixture audit passes for Java and C#.
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureGrammarsLoaded, defaultGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { readCatalogueFiles, loadCatalogues, RULES_DIR } from '../../../../src/shared/security/catalogue.js';
import { compileCatalogue, matchFile } from '../../../../src/shared/security/matcher.js';
import { auditRules, fixtureFile } from './ruleAudit.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const FIXTURES = path.join(root, 'tests/fixtures/security');
const SOURCES_MD = path.join(RULES_DIR, 'SOURCES.md');

const entry = (id) => readCatalogueFiles().find((e) => e.id === id);

let compiled;
beforeAll(async () => {
  await ensureGrammarsLoaded();
  const { byId } = loadCatalogues();
  compiled = {
    java: compileCatalogue(byId.get('java'), defaultGrammars()),
    csharp: compileCatalogue(byId.get('csharp'), defaultGrammars()),
  };
});

const java = (text) => matchFile({ catalogue: compiled.java, language: 'java', path: 'src/A.java', text, grammars: defaultGrammars() });
const cs = (text) => matchFile({ catalogue: compiled.csharp, language: 'c_sharp', path: 'src/A.cs', text, grammars: defaultGrammars() });
const only = (rows, ruleId) => rows.filter((r) => r.rule_id === ruleId);

const REQUIRED_CLASSES = [
  ['SQL injection', ['CWE-89']],
  ['command injection', ['CWE-78']],
  ['code injection', ['CWE-94', 'CWE-95']],
  ['unsafe deserialisation', ['CWE-502']],
  ['path traversal', ['CWE-22']],
  ['SSRF', ['CWE-918']],
  ['weak hash/cipher', ['CWE-327', 'CWE-328']],
  ['insecure randomness', ['CWE-330']],
  ['disabled TLS verification', ['CWE-295']],
  ['XXE', ['CWE-611']],
  ['open redirect', ['CWE-601']],
];

describe.each([
  ['java', 'java', 'java.json'],
  ['csharp', 'c_sharp', 'csharp.json'],
])('the %s catalogue (AC1, AC3)', (id, language, file) => {
  it(`exists as rules/${file} and runs on ${language}`, () => {
    expect(fs.existsSync(path.join(RULES_DIR, file))).toBe(true);
    expect(entry(id).catalogue.languages).toEqual([language]);
  });

  it('holds about 10–20 rules', () => {
    const n = entry(id).catalogue.rules.length;
    expect(n).toBeGreaterThanOrEqual(10);
    expect(n).toBeLessThanOrEqual(20);
  });

  it.each(REQUIRED_CLASSES)('covers %s', (_name, cwes) => {
    expect(entry(id).catalogue.rules.some((r) => r.cwe.some((c) => cwes.includes(c)))).toBe(true);
  });

  it('every rule has a CWE, an OWASP category, both fixtures and a SOURCES.md row with its source and licence', () => {
    const doc = fs.readFileSync(SOURCES_MD, 'utf8');
    for (const r of entry(id).catalogue.rules) {
      expect(r.cwe.length, r.id).toBeGreaterThan(0);
      expect(r.owasp, r.id).toMatch(/^A(0[1-9]|10)$/);
      expect(fixtureFile(FIXTURES, id, r.id, 'vulnerable'), `${r.id} vulnerable`).not.toBeNull();
      expect(fixtureFile(FIXTURES, id, r.id, 'safe'), `${r.id} safe`).not.toBeNull();
      const row = doc.split('\n').find((l) => l.trimStart().startsWith('|') && l.includes(`\`${r.id}\``));
      expect(row, r.id).toBeDefined();
      expect(row.split('|').map((c) => c.trim()), r.id).toEqual(expect.arrayContaining([r.source, r.licence]));
    }
  });
});

describe('NFR-059 fixture audit for Java and C# (AC4)', () => {
  it.each(['java', 'csharp'])('%s: every rule passes', (id) => {
    const problems = auditRules({
      entries: [entry(id)],
      grammars: defaultGrammars(),
      fixturesDir: FIXTURES,
      sourcesDoc: fs.readFileSync(SOURCES_MD, 'utf8'),
    });
    expect(problems).toEqual([]);
  });
});

describe('command injection sinks (AC1)', () => {
  it('Runtime.getRuntime().exec with a variable command is reported', () => {
    const rows = java('class A {\n  void f(String cmd) throws Exception {\n    Runtime.getRuntime().exec(cmd);\n  }\n}\n');
    expect(rows.filter((r) => r.start_line === 3).map((r) => r.rule_id)).toContain('java-runtime-exec');
  });

  it('Runtime.getRuntime().exec with a constant command is not', () => {
    expect(only(java('class A {\n  void f() throws Exception {\n    Runtime.getRuntime().exec("ls");\n  }\n}\n'), 'java-runtime-exec')).toEqual([]);
  });

  it('Process.Start with a variable command is reported', () => {
    const rows = cs('class A {\n  void F(string cmd) {\n    Process.Start(cmd);\n  }\n}\n');
    expect(only(rows, 'cs-process-start')).toMatchObject([{ start_line: 3, arg_kind: 'nonliteral' }]);
  });

  it('Process.Start with a constant program is not', () => {
    expect(only(cs('class A {\n  void F() {\n    Process.Start("notepad.exe");\n  }\n}\n'), 'cs-process-start')).toEqual([]);
  });
});

describe('Java sources (AC2)', () => {
  const sources = () => entry('java').catalogue.sources;

  it('declares Spring @RequestParam, @PathVariable and @RequestBody as sources', () => {
    const names = sources().flatMap((s) => s.annotations ?? []);
    expect(names).toEqual(expect.arrayContaining(['RequestParam', 'PathVariable', 'RequestBody']));
  });

  it.each(['RequestParam', 'PathVariable', 'RequestBody'])('a @%s parameter reaching a sink is source evidence', (ann) => {
    const text = `class A {\n  @GetMapping("/x")\n  void f(@${ann} String cmd) throws Exception {\n    Runtime.getRuntime().exec(cmd);\n  }\n}\n`;
    expect(only(java(text), 'java-runtime-exec')).toMatchObject([{ start_line: 4, arg_kind: 'source' }]);
  });

  it('an unannotated parameter is not a source', () => {
    const text = 'class A {\n  void f(String cmd) throws Exception {\n    Runtime.getRuntime().exec(cmd);\n  }\n}\n';
    expect(only(java(text), 'java-runtime-exec')).toMatchObject([{ arg_kind: 'nonliteral' }]);
  });

  it('servlet request.getParameter is a source, through a local variable', () => {
    const text = 'class A {\n  void f(HttpServletRequest request) throws Exception {\n    String c = request.getParameter("c");\n    Runtime.getRuntime().exec(c);\n  }\n}\n';
    expect(only(java(text), 'java-runtime-exec')).toMatchObject([{ start_line: 4, arg_kind: 'source' }]);
  });
});

describe('C# sources (AC2)', () => {
  it('declares ASP.NET model binding attributes and Request.* members as sources', () => {
    const s = entry('csharp').catalogue.sources;
    expect(s.flatMap((x) => x.annotations ?? [])).toEqual(expect.arrayContaining(['FromQuery', 'FromBody', 'FromRoute', 'FromForm']));
    expect(s.flatMap((x) => x.patterns ?? [])).toEqual(expect.arrayContaining(['Request.Query', 'Request.Form']));
  });

  it('a [FromQuery] parameter is source evidence', () => {
    const text = 'class A {\n  public void F([FromQuery] string cmd) {\n    Process.Start(cmd);\n  }\n}\n';
    expect(only(cs(text), 'cs-process-start')).toMatchObject([{ start_line: 3, arg_kind: 'source' }]);
  });

  it('a model-bound parameter of an [HttpGet] action is source evidence, and so are its members', () => {
    const text = 'class A : Controller {\n  [HttpGet("{id}")]\n  public IActionResult F(Job job) {\n    Process.Start(job.Command);\n    return Ok();\n  }\n}\n';
    expect(only(cs(text), 'cs-process-start')).toMatchObject([{ start_line: 4, arg_kind: 'source' }]);
  });

  it('Request.Query[...] is source evidence', () => {
    const text = 'class A : Controller {\n  public IActionResult F() {\n    var cmd = Request.Query["cmd"];\n    Process.Start(cmd);\n    return Ok();\n  }\n}\n';
    expect(only(cs(text), 'cs-process-start')).toMatchObject([{ start_line: 4, arg_kind: 'source' }]);
  });
});

describe('sanitisers include parameterised query APIs (AC2)', () => {
  it('Java lists JDBC / jOOQ bind-value helpers for CWE-89', () => {
    const s = entry('java').catalogue.sanitisers.filter((x) => !x.cwe || x.cwe.includes('CWE-89'));
    expect(s.map((x) => x.name)).toEqual(expect.arrayContaining(['DSL.val', 'DSL.param']));
  });

  it('C# lists ADO.NET parameter types for CWE-89', () => {
    const s = entry('csharp').catalogue.sanitisers.filter((x) => !x.cwe || x.cwe.includes('CWE-89'));
    expect(s.map((x) => x.name)).toEqual(expect.arrayContaining(['SqlParameter', 'NpgsqlParameter']));
  });

  it('a bind value on the SQL argument path marks the Java finding sanitised', () => {
    const text = 'class A {\n  void f(Statement st, String id) throws Exception {\n    st.executeQuery("SELECT * FROM t WHERE id = " + DSL.val(id));\n  }\n}\n';
    expect(only(java(text), 'java-sql-string')).toMatchObject([{ start_line: 3, sanitised: 1 }]);
  });

  it('EF Core FromSqlInterpolated (parameterised) is not reported; FromSqlRaw with interpolation is', () => {
    const text = 'class A {\n  void F(Db db, string id) {\n    db.Users.FromSqlInterpolated($"SELECT * FROM users WHERE id = {id}");\n    db.Users.FromSqlRaw($"SELECT * FROM users WHERE id = {id}");\n  }\n}\n';
    expect(only(cs(text), 'cs-sql-string')).toMatchObject([{ start_line: 4, arg_kind: 'interpolated' }]);
  });
});
