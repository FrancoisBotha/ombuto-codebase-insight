// SECF-004: the first full TS/JS/TSX and Python rule sets (epic 29 §3).
// AC1 the weakness classes both files cover between them (Python also XXE);
// AC2 request sources and sanitisers; AC3 the Django DEBUG config rule;
// AC4 every rule's CWE, OWASP, fixtures and SOURCES.md entry. AC5 (the
// NFR-059 fixture audit) runs in ruleFixtures.test.js; it is re-run here per
// language so a failure names the catalogue.
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureGrammarsLoaded, defaultGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { readCatalogueFiles, RULES_DIR } from '../../../../src/shared/security/catalogue.js';
import { compileCatalogue, matchFile } from '../../../../src/shared/security/matcher.js';
import { auditRules, fixtureFile } from './ruleAudit.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const FIXTURES = path.join(root, 'tests/fixtures/security');
const SOURCES_MD = path.join(RULES_DIR, 'SOURCES.md');

const entry = (id) => readCatalogueFiles().find((e) => e.id === id);
const js = () => entry('javascript').catalogue;
const py = () => entry('python').catalogue;
const cwes = (c) => new Set(c.rules.flatMap((r) => r.cwe));
const OWASP_2021 = /^A(0[1-9]|10)$/;

beforeAll(async () => {
  await ensureGrammarsLoaded();
});

describe('AC1: weakness classes covered by javascript.json and python.json', () => {
  const CLASSES = {
    'SQL injection': ['CWE-89'],
    'command injection': ['CWE-78'],
    'code injection / eval': ['CWE-94', 'CWE-95'],
    'unsafe deserialisation': ['CWE-502'],
    'path traversal': ['CWE-22'],
    XSS: ['CWE-79'],
    SSRF: ['CWE-918'],
    'weak hash / cipher': ['CWE-327', 'CWE-328'],
    'insecure randomness': ['CWE-330'],
    'disabled TLS verification': ['CWE-295'],
    'open redirect': ['CWE-601'],
  };

  for (const [name, list] of Object.entries(CLASSES)) {
    it(`covers ${name} (${list.join('/')}) together`, () => {
      const all = new Set([...cwes(js()), ...cwes(py())]);
      for (const c of list) expect(all.has(c), c).toBe(true);
    });
  }

  it('each language on its own covers every class except where noted', () => {
    for (const c of [js(), py()]) {
      const have = cwes(c);
      for (const [name, list] of Object.entries(CLASSES)) {
        expect(list.some((x) => have.has(x)), `${c.catalogue}: ${name}`).toBe(true);
      }
    }
  });

  it('JS covers both code injection (CWE-94) and eval (CWE-95)', () => {
    expect(cwes(js()).has('CWE-94')).toBe(true);
    expect(cwes(js()).has('CWE-95')).toBe(true);
  });

  it('Python covers weak ciphers as well as weak hashes', () => {
    const cipher = py().rules.filter((r) => r.cwe.includes('CWE-327') && !r.cwe.includes('CWE-328'));
    expect(cipher.length).toBeGreaterThan(0);
  });

  it('Python covers XXE (CWE-611)', () => {
    expect(cwes(py()).has('CWE-611')).toBe(true);
  });

  it('each file holds the first full rule set (about 10–20 rules)', () => {
    for (const c of [js(), py()]) {
      expect(c.rules.length, c.catalogue).toBeGreaterThanOrEqual(15);
      expect(c.rules.length, c.catalogue).toBeLessThanOrEqual(20);
    }
  });
});

describe('AC2: request sources and sanitisers', () => {
  const memberPatterns = (c, framework) => c.sources.filter((s) => s.kind === 'member' && s.framework === framework).flatMap((s) => s.patterns);

  it('JS sources cover Express req.*', () => {
    const p = memberPatterns(js(), 'express');
    for (const x of ['req.query', 'req.params', 'req.body', 'req.headers', 'req.cookies']) expect(p).toContain(x);
  });

  it('Python sources cover Flask and Django request.* and FastAPI parameters', () => {
    const flask = memberPatterns(py(), 'flask');
    for (const x of ['request.args', 'request.form', 'request.json', 'request.cookies']) expect(flask).toContain(x);
    const django = memberPatterns(py(), 'django');
    for (const x of ['request.GET', 'request.POST', 'request.COOKIES', 'request.body']) expect(django).toContain(x);
    const fastapi = py().sources.filter((s) => s.framework.includes('fastapi'));
    expect(fastapi.some((s) => s.kind === 'parameterDefault' && s.calls.includes('Query'))).toBe(true);
    expect(fastapi.some((s) => s.kind === 'routeParameter')).toBe(true);
  });

  it('sanitisers include escape, shlex.quote and parameterised query APIs', () => {
    const names = (c, cwe) => c.sanitisers.filter((s) => !s.cwe || s.cwe.includes(cwe)).map((s) => s.name);
    expect(names(js(), 'CWE-79')).toContain('escape');
    expect(names(py(), 'CWE-79')).toContain('escape');
    expect(names(py(), 'CWE-78')).toContain('shlex.quote');
    // Parameterised query APIs: the SQL tag (Prisma.sql, slonik, postgres.js) and
    // pg's literal escaping in JS; psycopg's sql composition and SQLAlchemy bindparam in Python.
    expect(names(js(), 'CWE-89')).toEqual(expect.arrayContaining(['sql', 'escapeLiteral']));
    expect(names(py(), 'CWE-89')).toEqual(expect.arrayContaining(['sql.Literal', 'sql.Identifier', 'bindparam']));
  });

  it('a parameterised query API on the SQL path marks the match sanitised', () => {
    const grammars = defaultGrammars();
    const compiled = compileCatalogue(js(), grammars);
    const text = "import { Prisma } from '@prisma/client';\nexport function f(db, req) {\n  return db.$queryRawUnsafe(Prisma.sql`SELECT * FROM t WHERE id = ${req.query.id}`);\n}\n";
    const rows = matchFile({ catalogue: compiled, language: 'typescript', path: 'src/a.ts', text, grammars }).filter((r) => r.rule_id === 'js-sql-string');
    expect(rows).toEqual([expect.objectContaining({ arg_kind: 'source', sanitised: 1 })]);

    const pyCompiled = compileCatalogue(py(), grammars);
    const pyText = 'from flask import request\nfrom psycopg2 import sql\n\ndef f(cur):\n    cur.execute("SELECT * FROM t WHERE id = " + sql.Literal(request.args["id"]))\n';
    const pyRows = matchFile({ catalogue: pyCompiled, language: 'python', path: 'src/a.py', text: pyText, grammars }).filter((r) => r.rule_id === 'py-sql-string');
    expect(pyRows).toEqual([expect.objectContaining({ arg_kind: 'source', sanitised: 1 })]);
  });
});

describe('AC3: config regex rules', () => {
  it('a regex rule reports Django DEBUG = True in settings files only', () => {
    const rule = py().rules.find((r) => r.matcher.kind === 'regex' && /DEBUG/.test(r.matcher.pattern));
    expect(rule).toBeDefined();
    const grammars = defaultGrammars();
    const compiled = compileCatalogue(py(), grammars);
    const text = 'DEBUG = True\n';
    const at = (p) => matchFile({ catalogue: compiled, language: 'python', path: p, text, grammars }).filter((r) => r.rule_id === rule.id);
    expect(at('mysite/settings.py')).toHaveLength(1);
    expect(at('mysite/settings/dev.py')).toHaveLength(1);
    expect(at('mysite/views.py')).toHaveLength(0);
  });
});

describe('AC4: every rule maps to CWE and OWASP and has fixtures and a SOURCES.md entry', () => {
  const doc = () => fs.readFileSync(SOURCES_MD, 'utf8');
  for (const id of ['javascript', 'python']) {
    it(`${id}: CWE, OWASP Top 10 2021, vulnerable and safe fixtures, source and licence`, () => {
      for (const r of entry(id).catalogue.rules) {
        expect(r.cwe.length, r.id).toBeGreaterThan(0);
        for (const c of r.cwe) expect(c, r.id).toMatch(/^CWE-\d+$/);
        expect(r.owasp, r.id).toMatch(OWASP_2021);
        expect(fixtureFile(FIXTURES, id, r.id, 'vulnerable'), `${r.id} vulnerable`).not.toBeNull();
        expect(fixtureFile(FIXTURES, id, r.id, 'safe'), `${r.id} safe`).not.toBeNull();
        const row = doc().split('\n').find((l) => l.includes(`\`${r.id}\``));
        expect(row, r.id).toBeDefined();
        expect(row, r.id).toContain(r.source);
        expect(row, r.id).toContain(r.licence);
      }
    });
  }
});

describe('AC5: NFR-059 fixture audit per language', () => {
  for (const id of ['javascript', 'python']) {
    it(`${id} passes`, () => {
      const problems = auditRules({
        entries: [entry(id)],
        grammars: defaultGrammars(),
        fixturesDir: FIXTURES,
        sourcesDoc: fs.readFileSync(SOURCES_MD, 'utf8'),
      });
      expect(problems).toEqual([]);
    });
  }
});
