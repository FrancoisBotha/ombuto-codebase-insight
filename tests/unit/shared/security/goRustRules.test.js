// SECF-006: the Go and Rust security rule sets (epic 29 §3, §13 step 4).
// AC1: rules/go.json, about 10–20 rules over the listed classes, with
//      r.URL.Query() / r.FormValue as request sources.
// AC2: rules/rust.json covers unsafe blocks, Command with a shell, SQL built
//      with format! and disabled TLS verification.
// AC3: every rule has a CWE, an OWASP category, a vulnerable and a safe
//      fixture, and its source and licence listed in SOURCES.md.
// AC4: the NFR-059 fixture audit passes for Go and Rust.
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
const catalogue = (id) => entry(id)?.catalogue;
const cwes = (id) => new Set((catalogue(id)?.rules ?? []).flatMap((r) => r.cwe));

let compiled;
beforeAll(async () => {
  await ensureGrammarsLoaded();
  const { byId } = loadCatalogues();
  compiled = {
    go: byId.has('go') ? compileCatalogue(byId.get('go'), defaultGrammars()) : null,
    rust: byId.has('rust') ? compileCatalogue(byId.get('rust'), defaultGrammars()) : null,
  };
});

const run = (id, language, text, file) => matchFile({ catalogue: compiled[id], language, path: file, text, grammars: defaultGrammars() });
const goRows = (text) => run('go', 'go', text, 'src/main.go');
const rsRows = (text) => run('rust', 'rust', text, 'src/main.rs');
const only = (rows, ruleId) => rows.filter((r) => r.rule_id === ruleId);

describe('rules/go.json (AC1)', () => {
  it('exists, runs on go files and holds about 10–20 rules', () => {
    const c = catalogue('go');
    expect(c).toBeDefined();
    expect(c.languages).toEqual(['go']);
    expect(c.rules.length).toBeGreaterThanOrEqual(10);
    expect(c.rules.length).toBeLessThanOrEqual(20);
  });

  it('covers SQL, command injection, path traversal, SSRF, weak crypto, randomness, TLS and open redirect', () => {
    const have = cwes('go');
    for (const cwe of ['CWE-89', 'CWE-78', 'CWE-22', 'CWE-918', 'CWE-327', 'CWE-330', 'CWE-295', 'CWE-601']) expect(have, cwe).toContain(cwe);
  });

  it('names r.URL.Query() and r.FormValue as request sources', () => {
    const patterns = catalogue('go').sources.flatMap((s) => s.patterns ?? []);
    expect(patterns).toEqual(expect.arrayContaining(['r.URL.Query', 'r.FormValue']));
  });

  it('flags exec.Command with sh -c and a variable, not a fixed argument list', () => {
    const vuln = 'package main\nimport "os/exec"\nfunc f(cmd string) {\n\texec.Command("sh", "-c", cmd).Run()\n}\n';
    const safe = 'package main\nimport "os/exec"\nfunc f(dir string) {\n\texec.Command("ls", "-la", dir).Run()\n\texec.Command("sh", "-c", "ls -la").Run()\n}\n';
    const ids = (rows) => rows.filter((r) => r.rule_id.startsWith('go-')).map((r) => r.rule_id);
    expect(ids(goRows(vuln))).toContain('go-exec-shell');
    expect(ids(goRows(safe))).not.toContain('go-exec-shell');
  });

  it('a value read with r.FormValue or r.URL.Query() is source evidence, also through a local variable', () => {
    const text = [
      'package main',
      'import "net/http"',
      'func h(w http.ResponseWriter, r *http.Request) {',
      '\thttp.Redirect(w, r, r.FormValue("next"), http.StatusFound)',
      '\tnext := r.URL.Query().Get("next")',
      '\thttp.Redirect(w, r, next, http.StatusFound)',
      '\thttp.Redirect(w, r, "/home", http.StatusFound)',
      '}',
      '',
    ].join('\n');
    const rows = only(goRows(text), 'go-open-redirect');
    expect(rows.map((r) => [r.start_line, r.arg_kind])).toEqual([[4, 'source'], [6, 'source']]);
  });

  it('flags InsecureSkipVerify: true in a tls.Config literal and as an assignment', () => {
    const text = 'package main\nimport "crypto/tls"\nvar a = &tls.Config{InsecureSkipVerify: true}\nvar b = &tls.Config{InsecureSkipVerify: false}\nfunc f(c *tls.Config) { c.InsecureSkipVerify = true }\n';
    expect(only(goRows(text), 'go-tls-insecure-skip-verify').map((r) => r.start_line)).toEqual([3, 5]);
  });

  it('flags math/rand for a token, not crypto/rand', () => {
    const vuln = 'package main\nimport "math/rand"\nfunc f() int {\n\ttoken := rand.Int63()\n\treturn int(token)\n}\n';
    const safe = 'package main\nimport "crypto/rand"\nfunc f(b []byte) {\n\ttoken, _ := rand.Read(b)\n\t_ = token\n}\n';
    expect(only(goRows(vuln), 'go-insecure-random')).toHaveLength(1);
    expect(only(goRows(safe), 'go-insecure-random')).toHaveLength(0);
  });
});

describe('rules/rust.json (AC2)', () => {
  it('exists and runs on rust files', () => {
    const c = catalogue('rust');
    expect(c).toBeDefined();
    expect(c.languages).toEqual(['rust']);
  });

  it('covers unsafe blocks, Command with a shell, SQL built with format! and disabled TLS verification', () => {
    const have = cwes('rust');
    for (const cwe of ['CWE-78', 'CWE-89', 'CWE-295']) expect(have, cwe).toContain(cwe);
    const ids = catalogue('rust').rules.map((r) => r.id);
    expect(ids).toEqual(expect.arrayContaining(['rs-unsafe-memory', 'rs-command-shell', 'rs-sql-format', 'rs-tls-disabled']));
  });

  it('reports a dangerous operation inside an unsafe block', () => {
    const text = 'fn f(p: *const u8, n: usize) -> &[u8] {\n    unsafe { std::slice::from_raw_parts(p, n) }\n}\n';
    expect(only(rsRows(text), 'rs-unsafe-memory').map((r) => r.start_line)).toEqual([2]);
  });

  it('reports Command::new("sh").arg("-c") with a variable, not a fixed command', () => {
    const vuln = 'use std::process::Command;\nfn f(x: &str) {\n    Command::new("sh").arg("-c").arg(x).output();\n}\n';
    const safe = 'use std::process::Command;\nfn f(x: &str) {\n    Command::new("ls").arg(x).output();\n    Command::new("sh").arg("-c").arg("ls -la").output();\n}\n';
    expect(only(rsRows(vuln), 'rs-command-shell')).toHaveLength(1);
    expect(only(rsRows(safe), 'rs-command-shell')).toHaveLength(0);
  });

  it('reports SQL built with format!, not bound parameters', () => {
    const vuln = 'fn f(conn: &Connection, id: &str) {\n    conn.execute(&format!("DELETE FROM users WHERE id = {}", id), []);\n}\n';
    const safe = 'fn f(conn: &Connection, id: &str) {\n    conn.execute("DELETE FROM users WHERE id = ?1", [id]);\n}\n';
    expect(only(rsRows(vuln), 'rs-sql-format').map((r) => r.arg_kind)).toEqual(['interpolated']);
    expect(only(rsRows(safe), 'rs-sql-format')).toHaveLength(0);
  });

  it('records the rust/unsafe smell decision so a bare unsafe block is not reported twice', () => {
    const d = (catalogue('rust').smellOverlap ?? []).find((x) => x.smell === 'rust/unsafe');
    expect(d?.decision).toBe('keep');
  });
});

describe('every Go and Rust rule is complete (AC3)', () => {
  it('has a CWE, an OWASP category, both fixtures and a SOURCES.md row with its source and licence', () => {
    const doc = fs.readFileSync(SOURCES_MD, 'utf8');
    for (const id of ['go', 'rust']) {
      const c = catalogue(id);
      expect(c, id).toBeDefined();
      for (const r of c.rules) {
        expect(r.cwe.length, r.id).toBeGreaterThan(0);
        expect(r.owasp, r.id).toMatch(/^A(0[1-9]|10)$/);
        expect(fixtureFile(FIXTURES, id, r.id, 'vulnerable'), `${r.id} vulnerable`).not.toBeNull();
        expect(fixtureFile(FIXTURES, id, r.id, 'safe'), `${r.id} safe`).not.toBeNull();
        const row = doc.split('\n').find((l) => l.trimStart().startsWith('|') && l.includes(`\`${r.id}\``));
        expect(row, r.id).toBeDefined();
        expect(row, r.id).toContain(r.source);
        expect(row, r.id).toContain(r.licence);
      }
    }
  });
});

describe('NFR-059 for Go and Rust (AC4)', () => {
  it('the fixture audit passes for the go and rust catalogues', () => {
    const entries = ['go', 'rust'].map(entry);
    expect(entries.every(Boolean)).toBe(true);
    const problems = auditRules({ entries, grammars: defaultGrammars(), fixturesDir: FIXTURES, sourcesDoc: fs.readFileSync(SOURCES_MD, 'utf8') });
    expect(problems).toEqual([]);
  });
});
