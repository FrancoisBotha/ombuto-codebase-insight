// XLAP-031: the security matcher's per-family helpers (call target,
// arguments, literal kinds, scope) live behind the concept adapters for the
// JS family, Python and Ruby, with no change in behaviour.
//
// AC1: matcher.js imports those helpers from the adapters, and each adapter
//      exposes them.
// AC2: raw_security_match rows on every security fixture (and the concept
//      samples) are identical to the rows the matcher produced before the move
//      (tests/fixtures/security-golden/raw_security_match.json, captured from
//      the pre-XLAP-031 matcher).
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureGrammarsLoaded, defaultGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { loadCatalogues } from '../../../../src/shared/security/catalogue.js';
import { compileCatalogue, matchFile } from '../../../../src/shared/security/matcher.js';
import { languageForPath } from '../../../../src/shared/files/languageByExtension.js';
import { jsFamily } from '../../../../src/shared/antipatterns/concepts/jsFamily.js';
import { python } from '../../../../src/shared/antipatterns/concepts/python.js';
import { ruby } from '../../../../src/shared/antipatterns/concepts/ruby.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const GOLDEN = path.join(root, 'tests/fixtures/security-golden/raw_security_match.json');
const MATCHER = path.join(root, 'src/shared/security/matcher.js');

/** Every security fixture file plus the concept samples, repo-relative with `/`. */
export function goldenFiles() {
  const out = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else out.push(path.relative(root, p).split(path.sep).join('/'));
    }
  };
  walk(path.join(root, 'tests/fixtures/security'));
  walk(path.join(root, 'tests/fixtures/antipatterns/concepts'));
  return out.sort();
}

/** file → raw_security_match rows, running the catalogue that owns its language. */
export function matchAll(grammars) {
  const { byLanguage } = loadCatalogues();
  const compiled = new Map();
  const out = {};
  for (const file of goldenFiles()) {
    const language = languageForPath(file);
    const catalogue = byLanguage.get(language);
    if (!catalogue) continue;
    if (!compiled.has(catalogue)) compiled.set(catalogue, compileCatalogue(catalogue, grammars));
    const text = fs.readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n');
    out[file] = matchFile({ catalogue: compiled.get(catalogue), language, path: file, text, grammars });
  }
  return out;
}

beforeAll(async () => {
  await ensureGrammarsLoaded();
});

describe('XLAP-031 AC1: matcher helpers behind the adapters', () => {
  const HELPERS = [
    'callTarget', 'calleeParts', 'calleeText', 'callArguments', 'callOptions', 'positionalArguments', 'literalKind', 'isStringy',
    'enclosingFunction', 'scopeParameters', 'sourceParameters', 'scopeAssignments', 'boundNames',
  ];

  it.each([['jsFamily', jsFamily], ['python', python], ['ruby', ruby]])('%s exposes the security helpers', (_, adapter) => {
    expect(adapter.security).toBeDefined();
    for (const h of HELPERS) expect(typeof adapter.security[h], h).toBe('function');
    for (const k of ['calls', 'functions', 'statementStop']) expect(adapter.security.nodes[k], k).toBeInstanceOf(Set);
  });

  it('Python route parameters are sources; Ruby positional arguments drop hash pairs', () => {
    const g = defaultGrammars();
    const py = g.parse('python', "@app.get('/x')\ndef h(item_id, db=Depends(get_db), q=Query(None)):\n    pass\n");
    const rb = g.parse('ruby', 'render inline: x, layout: false\n');
    try {
      const fn = py.rootNode.descendantsOfType('function_definition')[0];
      const catalogue = { routeSources: [{ decoratorRe: /^app\.get$/, except: new Set() }], defaultCallRe: /(?<![\w$])(?:Query)\s*\(/ };
      expect([...python.security.sourceParameters(fn, catalogue)].sort()).toEqual(['item_id', 'q']);
      const call = rb.rootNode.descendantsOfType('call')[0];
      const args = ruby.security.callArguments(ruby.security.callTarget(call).args);
      expect(ruby.security.positionalArguments(args)).toEqual([]);
      expect([...ruby.security.callOptions(args).keys()]).toEqual(['inline', 'layout']);
    } finally {
      py.delete();
      rb.delete();
    }
  });

  it('matcher.js imports the JS-family, Python and Ruby adapters', () => {
    const src = fs.readFileSync(MATCHER, 'utf8');
    for (const mod of ['jsFamily', 'python', 'ruby']) {
      expect(src).toMatch(new RegExp(`import\\s*\\{[^}]*\\b${mod}\\b[^}]*\\}\\s*from\\s*'\\.\\./antipatterns/concepts/${mod}\\.js'`));
    }
  });

  it('matcher.js no longer holds JS, Python or Ruby node types for literal kinds or scopes', () => {
    const src = fs.readFileSync(MATCHER, 'utf8');
    for (const gone of ['function rbLiteralKind', 'function pyStringInterpolated', 'function routeParameterNames', "'concatenated_string'", "'template_string'", "'chained_string'", "'arrow_function', 'method_definition'"]) {
      expect(src, gone).not.toContain(gone);
    }
  });

  it('the adapter helpers answer like the matcher did (JS call target and literal kind)', () => {
    const tree = defaultGrammars().parse('javascript', "const a = 'x';\nchild.exec(`ls ${a}`, opts);\n");
    try {
      const call = tree.rootNode.descendantsOfType('call_expression')[0];
      const target = jsFamily.security.callTarget(call);
      expect(target.name).toBe('exec');
      expect(target.receiver.text).toBe('child');
      expect(target.calleeText).toBe('child.exec');
      const args = jsFamily.security.callArguments(target.args);
      expect(args.map((a) => a.type)).toEqual(['template_string', 'identifier']);
      expect(jsFamily.security.literalKind(args[0], { literalNames: new Set(['a']) })).toBe('literal');
      expect(jsFamily.security.literalKind(args[0], { literalNames: new Set() })).toBe('interpolated');
    } finally {
      tree.delete();
    }
  });
});

describe('XLAP-031 AC2: raw_security_match rows unchanged on the security fixtures', () => {
  it('matches the rows captured before the move, file by file', () => {
    const golden = JSON.parse(fs.readFileSync(GOLDEN, 'utf8'));
    const now = matchAll(defaultGrammars());
    expect(Object.keys(now).sort()).toEqual(Object.keys(golden).sort());
    for (const file of Object.keys(golden)) expect(now[file], file).toEqual(golden[file]);
    // The snapshot is not vacuous: every family produced rows.
    for (const dir of ['javascript', 'python', 'ruby', 'go', 'rust', 'java', 'csharp']) {
      expect(Object.entries(golden).some(([f, rows]) => f.includes(`/security/${dir}/`) && rows.length > 0), dir).toBe(true);
    }
  });
});
