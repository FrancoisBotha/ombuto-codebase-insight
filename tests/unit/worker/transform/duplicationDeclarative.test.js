// DUPHL-002 (epic 49 FR-240): same-file declarative matches and import/export
// lists are not duplication. A verified same-file pair whose matched tokens
// are at least DECLARATIVE_SHARE declarative (object/array literals, enum,
// type alias, interface and type-literal bodies, import/export lists, outside
// any nested function body) is discarded. A pair that is entirely import or
// export statements is discarded in one file or across files. Cross-file
// declarative content is kept with its match kind. The declarative class is
// read from the per-token grammar ancestry the verifier already stores
// (raw_duplication_syntax), so no schema change is needed.
import { describe, it, expect, beforeAll } from 'vitest';
import { clusterFingerprints } from '../../../../src/worker/transform/duplication.js';
import { groupVerifiedCandidates, DECLARATIVE_SHARE } from '../../../../src/worker/transform/groupDuplication.js';
import { declarativeClassifier, DECLARATIVE_NODE_KINDS } from '../../../../src/worker/transform/declarativeTokens.js';
import { DUPLICATION_VERSION, LANGUAGES } from '../../../../src/shared/duplication/contract.js';
import { loadGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { parseSource } from '../../../../src/worker/parse/extractSymbols.js';

let grammars;
beforeAll(async () => {
  grammars = await loadGrammars({ languages: ['javascript', 'typescript', 'tsx', 'python', 'java', 'c_sharp', 'go', 'rust', 'ruby'] });
});

const parse = (language, text) => {
  const r = parseSource({ language, text, grammars });
  expect(r.status, r.error ?? '').toBe('parsed');
  return r;
};

/** Candidate rows carrying their own token evidence, as the evidence store would supply. */
function rowsOf(files, language = 'typescript') {
  return files.flatMap(({ path: p, text }) => {
    const r = parse(language, text);
    return r.evidenceFingerprints.map(f => ({ path: p, blobSha: p, language, hash: f.hash,
      algorithmVersion: f.algorithmVersion, startToken: f.startToken, endToken: f.endToken, startLine: f.startLine,
      endLine: f.endLine, tokens: r.duplicationTokens.slice(f.startToken, f.endToken) }));
  });
}

// ---------------------------------------------------------------------------
// Synthetic token streams pin the rule itself.
// ---------------------------------------------------------------------------
const DECL = JSON.stringify(['program', 'lexical_declaration', 'variable_declarator', 'object', 'pair']);
const CODE = JSON.stringify(['program', 'function_declaration', 'statement_block', 'expression_statement']);
const IMPORT = JSON.stringify(['program', 'import_statement', 'import_clause', 'named_imports', 'import_specifier']);

/**
 * A file holding one 60-token block twice with 40 unrelated tokens between
 * (one displacement: never periodic). `contextOf(j)` gives block token j's ancestry.
 */
function twice(path, contextOf) {
  const texts = [...Array.from({ length: 60 }, (_, j) => `t${j}`), ...Array.from({ length: 40 }, (_, k) => `f${k}`),
    ...Array.from({ length: 60 }, (_, j) => `t${j}`)];
  const tokens = texts.map((text, i) => ({ tokenIndex: i, kind: 'syntax', text,
    syntaxContext: i < 60 ? contextOf(i) : i >= 100 ? contextOf(i - 100) : CODE,
    startOffset: i * 10, endOffset: i * 10 + 3, startLine: 1 + Math.floor(i / 5), endLine: 1 + Math.floor(i / 5) }));
  return { path, blobSha: path, language: 'javascript', algorithmVersion: DUPLICATION_VERSION, tokens };
}
const win = (f, s, e) => ({ ...f, startToken: s, endToken: e, startLine: f.tokens[s].startLine,
  endLine: f.tokens[e - 1].endLine, tokens: f.tokens.slice(s, e) });
/** The two block copies of `f` as verified 30-token window pairs. */
const selfPairs = f => [0, 30].map(s => ({ anchor: win(f, s, s + 30), member: win(f, s + 100, s + 130) }));
/** The first block of `f` against the first block of `g`. */
const crossPairs = (f, g) => [0, 30].map(s => ({ anchor: win(f, s, s + 30), member: win(g, s, s + 30) }));
/** Block contexts with the first `n` of 60 tokens declarative. */
const firstDeclarative = (n, ctx = DECL) => j => (j < n ? ctx : CODE);

describe('AC1: DECLARATIVE_SHARE and the same-file declarative rule', () => {
  it('exports DECLARATIVE_SHARE = 0.9', () => {
    expect(DECLARATIVE_SHARE).toBe(0.9);
  });

  it('discards a same-file pair whose matched tokens are at least 90% declarative', () => {
    const result = groupVerifiedCandidates(selfPairs(twice('a.js', firstDeclarative(54))));
    expect(result.clusters).toEqual([]);
    expect(result.grouping.declarativePairCount).toBeGreaterThan(0);
  });

  it('keeps a same-file pair just under 90% declarative', () => {
    const result = groupVerifiedCandidates(selfPairs(twice('a.js', firstDeclarative(53))));
    expect(result.clusters).toHaveLength(1);
    expect(result.grouping.declarativePairCount).toBe(0);
  });

  it('keeps a same-file pair of ordinary code', () => {
    expect(groupVerifiedCandidates(selfPairs(twice('a.js', () => CODE))).clusters).toHaveLength(1);
  });

  it('is independent of candidate order', () => {
    const candidates = [...selfPairs(twice('a.js', firstDeclarative(60))), ...selfPairs(twice('b.js', () => CODE)),
      ...crossPairs(twice('c.js', firstDeclarative(60)), twice('d.js', firstDeclarative(60)))];
    expect(groupVerifiedCandidates(candidates.slice().reverse())).toEqual(groupVerifiedCandidates(candidates));
  });
});

describe('AC3: import / export lists never count', () => {
  it('discards a cross-file pair made entirely of import or export statements', () => {
    const result = groupVerifiedCandidates(crossPairs(twice('a.js', () => IMPORT), twice('b.js', () => IMPORT)));
    expect(result.clusters).toEqual([]);
    expect(result.grouping.importExportPairCount).toBeGreaterThan(0);
  });

  it('discards a same-file pair made entirely of import or export statements', () => {
    const result = groupVerifiedCandidates(selfPairs(twice('a.js', () => IMPORT)));
    expect(result.clusters).toEqual([]);
  });

  it('keeps a cross-file pair that is mostly, but not entirely, imports', () => {
    const result = groupVerifiedCandidates(crossPairs(twice('a.js', firstDeclarative(59, IMPORT)), twice('b.js', firstDeclarative(59, IMPORT))));
    expect(result.clusters).toHaveLength(1);
  });
});

describe('AC4: cross-file declarative content is kept', () => {
  it('keeps a wholly declarative cross-file pair and its match kind', () => {
    const result = groupVerifiedCandidates(crossPairs(twice('a.js', firstDeclarative(60)), twice('b.js', firstDeclarative(60))));
    expect(result.clusters).toHaveLength(1);
    expect(result.clusters[0].evidence.map(e => e.matchKind)).toEqual(['exact']);
  });
});

// ---------------------------------------------------------------------------
// AC2 / AC6: which tokens are declarative, per language.
// ---------------------------------------------------------------------------
/** The class of every token whose text is `text` in `source`, in order. */
function classesOf(language, source, text) {
  const classify = declarativeClassifier(language);
  return parse(language, source).duplicationTokens.filter(t => t.text === text).map(t => classify(t.syntaxContext));
}

describe('AC2: declarative tokens (TypeScript)', () => {
  const source = `import a, { b as c } from './x';
export { d, e as f } from './z';
export * from './w';
export const o = { k1: 1, k2: [11, 12], m() { return 13; }, g: () => 14 };
enum E { E1 = 21, E2 }
type T = { t1: string; t2: 31 };
interface I { i1: string; i2(): 41 }
export function k() { return 51; }
const arr = [61, 62];
`;
  it('import and export specifier lists are import tokens', () => {
    for (const text of ['b', 'c', 'd', 'f', "'./x'", "'./z'", "'./w'"]) expect(classesOf('typescript', source, text)).toEqual(['import']);
    expect(classesOf('typescript', source, 'export')).toEqual(['import', 'import', 'import', 'import']);
  });
  it('object, array, enum, type alias, interface and type-literal bodies are declarative', () => {
    for (const text of ['k1', '1', 'k2', '11', '12', 'E1', '21', 'E2', 't1', '31', 'T', 'i1', 'i2', '41', '61', '62']) {
      expect(classesOf('typescript', source, text), text).toEqual(['declarative']);
    }
  });
  it('a function body nested in an object literal is not declarative', () => {
    for (const text of ['13', '14', 'return']) expect(classesOf('typescript', source, text)[0], text).toBeNull();
  });
  it('an exported function is not declarative', () => {
    expect(classesOf('typescript', source, '51')).toEqual([null]);
    expect(classesOf('typescript', source, 'k')).toEqual([null]);
  });
});

describe('AC6: per-language node-kind table', () => {
  it('has an entry for JavaScript, TypeScript, TSX and every other duplication language', () => {
    for (const language of LANGUAGES) expect(DECLARATIVE_NODE_KINDS[language], language).toBeTruthy();
  });

  it('a language without an entry has no declarative tokens', () => {
    const classify = declarativeClassifier('cobol');
    expect(classify(DECL)).toBeNull();
    expect(classify(IMPORT)).toBeNull();
  });

  const cases = [
    ['javascript', `import { a1 } from 'm';\nconst o = { k: [71], f() { return 72; } };\n`, { a1: 'import', 71: 'declarative', 72: null }],
    ['tsx', `import { a1 } from 'm';\ntype P = { p1: string };\nconst el = <div x={{ k: 71 }} />;\nfunction f() { return 72; }\n`,
      { a1: 'import', p1: 'declarative', 71: 'declarative', 72: null }],
    ['python', `from m import a1\nX = {'k': [71]}\ndef f():\n    return 72\nY = {'q': lambda: 73}\n`,
      { a1: 'import', 71: 'declarative', 72: null, 73: null }],
    ['java', `import a1.b;\nenum E { E1 }\ninterface I { int i1(); }\nclass C { int[] a = {71}; void m() { int x = 72; } }\n`,
      { a1: 'import', E1: 'declarative', i1: 'declarative', 71: 'declarative', 72: null }],
    ['c_sharp', `using a1;\nenum E { E1 }\ninterface I { void I1(); }\nclass C { int[] a = new[] { 71 }; void M() { var x = 72; } }\n`,
      { a1: 'import', E1: 'declarative', I1: 'declarative', 71: 'declarative', 72: null }],
    ['go', `package p\nimport a1 "m"\ntype T struct { F1 int }\nconst (\n  C1 = 71\n)\nfunc f() int { return 72 }\n`,
      { a1: 'import', F1: 'declarative', C1: 'declarative', 72: null }],
    ['rust', `use a1::b;\nenum E { E1 }\nstruct S { f1: u8 }\nconst A: [u8; 1] = [71];\nfn f() -> u8 { 72 }\n`,
      { a1: 'import', E1: 'declarative', f1: 'declarative', 71: 'declarative', 72: null }],
    ['ruby', `H = { k1: [71] }\ndef f\n  72\nend\nL = { q: -> { 73 } }\n`,
      { k1: 'declarative', 71: 'declarative', 72: null, 73: null }],
  ];
  it.each(cases)('%s', (language, source, expected) => {
    for (const [text, cls] of Object.entries(expected)) expect(classesOf(language, source, text)[0], `${language} ${text}`).toBe(cls);
  });
});

// ---------------------------------------------------------------------------
// AC5: parsed fixtures through the real token pipeline.
// ---------------------------------------------------------------------------
const KEYS = ['title', 'subtitle', 'save', 'cancel', 'delete', 'confirm', 'search', 'settings', 'logout', 'profile',
  'help', 'about', 'next', 'previous', 'close'];
const LANGS = ['en', 'fr', 'de', 'es', 'it', 'ja', 'ko', 'zh', 'pt', 'nl', 'pl', 'ru'];
const i18n = `export const translations = {\n${LANGS.map(l => `  ${l}: {\n${KEYS.map((k, i) =>
  `    ${k}: '${l}-${k}-${i}',`).join('\n')}\n  },`).join('\n')}\n};\n`;
const operators = `export enum PDFOperatorNames {\n${Array.from({ length: 100 }, (_, i) =>
  `  Operator${i} = 'op${i}',`).join('\n')}\n}\n`;
const barrel = (prefix) => `${Array.from({ length: 20 }, (_, i) => i % 3 === 0
  ? `export * from './${prefix}/module${i}';`
  : `export { ${prefix}Thing${i}, ${prefix}Other${i} as ${prefix}Alias${i} } from './${prefix}/module${i}';`).join('\n')}\n`;
/** A varied (non-repeating) configuration object. */
const config = (name) => `export const ${name} = {
  server: { host: 'localhost', port: 8080, tls: { enabled: true, cert: './cert.pem' } },
  database: { url: 'postgres://db', pool: [2, 10], retry: { attempts: 3, backoff: 'exponential' } },
  features: ['search', 'export', 'audit'],
  logging: { level: 'info', sinks: [{ type: 'console' }, { type: 'file', path: '/var/log/app.log' }] },
  cache: { ttl: 300, strategy: 'lru', size: 1024 },
};
`;
const fn = (name) => `function ${name}(input, options) {
  const items = input.filter((item) => item.enabled && item.size > options.min);
  const total = items.reduce((sum, item) => sum + item.size, 0);
  if (total === 0) {
    throw new Error('nothing to process');
  }
  const average = total / items.length;
  const report = { count: items.length, total, average };
  for (const key of Object.keys(report)) {
    console.log(\`\${key}: \${report[key]}\`);
  }
  return report;
}
`;
const FILLER = `class Queue {\n  constructor() { this.head = null; }\n  peek() { return this.head?.value; }\n}\n`;

describe('AC5: parsed fixtures', () => {
  it('an i18n file with 12 language tables of the same keys gives no cluster', () => {
    expect(clusterFingerprints(rowsOf([{ path: 'src/i18n.ts', text: i18n }]))).toEqual([]);
  });

  it('an enum with 100 members gives no cluster', () => {
    expect(clusterFingerprints(rowsOf([{ path: 'src/PDFOperatorNames.ts', text: operators }]))).toEqual([]);
  });

  it('an export barrel compared with another barrel gives no cluster', () => {
    expect(clusterFingerprints(rowsOf([
      { path: 'src/core/index.ts', text: barrel('core') },
      { path: 'src/api/index.ts', text: barrel('api') },
    ]))).toEqual([]);
  });

  it('the same configuration object twice in one file gives no cluster', () => {
    const text = `${config('DEV')}\n${FILLER}\n${config('PROD')}`;
    expect(clusterFingerprints(rowsOf([{ path: 'src/config.ts', text }]))).toEqual([]);
  });

  it('two functions with identical bodies in one file still give a cluster', () => {
    const clusters = clusterFingerprints(rowsOf([{ path: 'src/twice.ts', text: fn('first') + '\n' + fn('second') }]));
    expect(clusters).toHaveLength(1);
    expect(clusters[0].instances.map(i => i.path)).toEqual(['src/twice.ts', 'src/twice.ts']);
  });

  it('AC4: the same configuration object in two files is kept with its match kind', () => {
    const clusters = clusterFingerprints(rowsOf([
      { path: 'src/a.ts', text: config('DEV') },
      { path: 'src/b.ts', text: `import { x } from './x';\n\n${config('DEV')}` },
    ]));
    expect(clusters).toHaveLength(1);
    expect(new Set(clusters[0].instances.map(i => i.path)).size).toBe(2);
    expect(clusters[0].evidence.map(e => e.matchKind)).toEqual(['exact']);
  });
});
