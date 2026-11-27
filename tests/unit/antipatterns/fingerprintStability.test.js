// NFR-075 (XLAP-032, epic 41 §3.6): anti-pattern fingerprints are stable.
//
// A mutation corpus is applied to every rule fixture under
// tests/fixtures/antipatterns/<rule>/ for which the shipped catalogue has a
// rule, in every language the adapters support:
//
//   rename-locals             every parameter and local variable of every
//                             function gets a new name (`x` → `x_r`)
//   intermediate-assignments  an unrelated local assignment is added at the
//                             start of every function body
//   move-function             the functions of each file / class body are put
//                             in reverse order
//   insert-lines-above        unrelated lines (a comment, an assignment, blank
//                             lines) are added at the top of the file
//   all                       the four together
//
// The findings of the original and the mutated file go the way they go in the
// app: parseSource (with the engine) → raw symbol of the enclosing function
// (functionSymbolIndex, as Extract files) → computeAntipatternFindings
// (Transform's fingerprint). Over the whole corpus ≥ 95 % of the original
// findings must keep their fingerprint, and no file, original or mutated, may
// have two findings with the same fingerprint.
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureGrammarsLoaded } from '../../../src/worker/parse/grammarLoader.js';
import { parseSource } from '../../../src/worker/parse/extractSymbols.js';
import { functionSymbolIndex } from '../../../src/worker/stages/extractFiles.js';
import { computeAntipatternFindings } from '../../../src/worker/transform/antipatternFindings.js';
import { loadAntipatternCatalogue } from '../../../src/shared/antipatterns/catalogue.js';
import { matchBlob } from '../../../src/shared/antipatterns/engine.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const FIXTURES = path.join(ROOT, 'tests/fixtures/antipatterns');
const LANGUAGE_OF = { js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript', ts: 'typescript', tsx: 'tsx', py: 'python', rb: 'ruby' };
const KEEP_RATE = 0.95;

// --- per-language syntax tables -------------------------------------------------------------

const JS = {
  functions: new Set(['function_declaration', 'function_expression', 'function', 'arrow_function', 'method_definition', 'generator_function_declaration', 'generator_function']),
  wrappers: new Set(['export_statement', 'lexical_declaration', 'variable_declaration', 'variable_declarator', 'expression_statement']),
  /** Identifier nodes that name a binding (parameter or local) declared in the function. */
  isBinding(n) {
    const p = n.parent;
    if (!p) return false;
    if (p.type === 'variable_declarator' && p.childForFieldName('name')?.id === n.id) return true;
    if (['formal_parameters', 'required_parameter', 'optional_parameter', 'assignment_pattern', 'rest_pattern', 'array_pattern'].includes(p.type)) {
      return p.type !== 'assignment_pattern' || p.childForFieldName('left')?.id === n.id;
    }
    return p.type === 'arrow_function' && p.childForFieldName('parameter')?.id === n.id;
  },
  isRenamable: () => true, // property names are property_identifier, never identifier
  assignment: (name) => `const ${name} = 0;`,
  comment: '// unrelated line',
};

const PY = {
  functions: new Set(['function_definition', 'lambda']),
  wrappers: new Set(['decorated_definition']),
  isBinding(n) {
    const p = n.parent;
    if (!p) return false;
    if (p.type === 'parameters' || p.type === 'lambda_parameters') return true;
    if (['default_parameter', 'typed_default_parameter'].includes(p.type)) return p.childForFieldName('name')?.id === n.id;
    if (p.type === 'typed_parameter') return p.namedChild(0)?.id === n.id;
    if (p.type === 'list_splat_pattern' || p.type === 'dictionary_splat_pattern') return true;
    return p.type === 'assignment' && p.childForFieldName('left')?.id === n.id;
  },
  isRenamable(n) {
    const p = n.parent;
    if (p?.type === 'attribute' && p.childForFieldName('attribute')?.id === n.id) return false;
    if (p?.type === 'keyword_argument' && p.childForFieldName('name')?.id === n.id) return false;
    return true;
  },
  assignment: (name) => `${name} = 0`,
  comment: '# unrelated line',
};

const RB = {
  functions: new Set(['method', 'singleton_method']),
  wrappers: new Set([]),
  isBinding(n) {
    const p = n.parent;
    if (!p) return false;
    if (p.type === 'method_parameters' || p.type === 'block_parameters' || p.type === 'lambda_parameters') return true;
    if (p.type === 'optional_parameter' || p.type === 'splat_parameter' || p.type === 'block_parameter') return p.childForFieldName('name')?.id === n.id;
    return p.type === 'assignment' && p.childForFieldName('left')?.id === n.id;
  },
  isRenamable(n) {
    const p = n.parent;
    if (p?.type === 'call' && p.childForFieldName('method')?.id === n.id) return false;
    if ((p?.type === 'method' || p?.type === 'singleton_method') && p.childForFieldName('name')?.id === n.id) return false;
    return true;
  },
  assignment: (name) => `${name} = 0`,
  comment: '# unrelated line',
};

const SYNTAX = { javascript: JS, typescript: JS, tsx: JS, python: PY, ruby: RB };

// --- tree helpers ---------------------------------------------------------------------------

function* walk(node) {
  yield node;
  for (let i = 0; i < node.namedChildCount; i++) yield* walk(node.namedChild(i));
}

/** Applies [start, end, text] edits (non-overlapping) to `text`. */
function applyEdits(text, edits) {
  let out = text;
  for (const [start, end, insert] of [...edits].sort((a, b) => b[0] - a[0] || b[1] - a[1])) out = out.slice(0, start) + insert + out.slice(end);
  return out;
}

function withTree(grammars, language, text, fn) {
  const tree = grammars.parse(language, text);
  try {
    return fn(tree.rootNode);
  } finally {
    tree.delete();
  }
}

function lineIndent(text, offset) {
  const lineStart = text.lastIndexOf('\n', offset - 1) + 1;
  return text.slice(lineStart, offset).match(/^[ \t]*/)[0];
}

// --- mutations ------------------------------------------------------------------------------

/** Every parameter and local of every function, renamed `x` → `x_r` throughout that function. */
function renameLocals(grammars, language, text) {
  const syn = SYNTAX[language];
  return withTree(grammars, language, text, (root) => {
    const edits = new Map(); // start offset → edit (a nested function's occurrence may be seen twice)
    for (const fn of walk(root)) {
      if (!syn.functions.has(fn.type)) continue;
      const ids = [...walk(fn)].filter((n) => n.type === 'identifier');
      const names = new Set(ids.filter((n) => syn.isBinding(n)).map((n) => n.text));
      for (const n of ids) {
        if (names.has(n.text) && syn.isRenamable(n)) edits.set(n.startIndex, [n.startIndex, n.endIndex, `${n.text}_r`]);
      }
    }
    return applyEdits(text, [...edits.values()]);
  });
}

/** The statement list of a function body, or null (an expression-bodied arrow, an empty body). */
function bodyStatements(fn, language) {
  const body = fn.childForFieldName('body');
  if (language === 'ruby') {
    const b = body ?? [...Array(fn.namedChildCount).keys()].map((i) => fn.namedChild(i)).find((c) => c.type === 'body_statement');
    return b && b.namedChildCount ? b : null;
  }
  if (!body) return null;
  if (language === 'python') return body.type === 'block' && body.namedChildCount ? body : null;
  return body.type === 'statement_block' ? body : null;
}

/** An unrelated local assignment as the first statement of every function body. */
function intermediateAssignments(grammars, language, text) {
  const syn = SYNTAX[language];
  return withTree(grammars, language, text, (root) => {
    const edits = [];
    let k = 0;
    for (const fn of walk(root)) {
      if (!syn.functions.has(fn.type)) continue;
      const body = bodyStatements(fn, language);
      if (!body) continue;
      const name = `tmp_${k++}`;
      if (language === 'python' || language === 'ruby') {
        const first = body.namedChild(0);
        if (first.startPosition.row === fn.startPosition.row) continue; // a one-line body
        edits.push([first.startIndex, first.startIndex, `${syn.assignment(name)}\n${lineIndent(text, first.startIndex)}`]);
      } else {
        const open = body.startIndex + 1; // after `{`
        const first = body.namedChild(0);
        const indent = first && first.startPosition.row !== body.startPosition.row ? lineIndent(text, first.startIndex) : ' ';
        edits.push([open, open, `\n${indent}${syn.assignment(name)}`]);
      }
    }
    return applyEdits(text, edits);
  });
}

/** True when the node is a function, or wraps one (export, decorator, `const f = () => …`). */
function isFunctionItem(node, syn) {
  if (syn.functions.has(node.type)) return true;
  if (!syn.wrappers.has(node.type)) return false;
  for (let i = 0; i < node.namedChildCount; i++) if (isFunctionItem(node.namedChild(i), syn)) return true;
  return false;
}

/** The functions of each file / class body in reverse order. */
function moveFunctions(grammars, language, text) {
  const syn = SYNTAX[language];
  return withTree(grammars, language, text, (root) => {
    const edits = [];
    const visit = (node) => {
      const kids = [...Array(node.namedChildCount).keys()].map((i) => node.namedChild(i));
      const items = kids.filter((c) => isFunctionItem(c, syn));
      if (items.length >= 2) {
        items.forEach((slot, i) => edits.push([slot.startIndex, slot.endIndex, items[items.length - 1 - i].text]));
      }
      for (const c of kids) if (!items.includes(c)) visit(c);
    };
    visit(root);
    return applyEdits(text, edits);
  });
}

/** Unrelated lines at the top of the file. */
function insertLinesAbove(_grammars, language, text) {
  const syn = SYNTAX[language];
  return `${syn.comment}\n${syn.assignment('unrelated_0')}\n\n${syn.comment}\n\n${text}`;
}

const MUTATIONS = {
  'rename-locals': renameLocals,
  'intermediate-assignments': intermediateAssignments,
  'move-function': moveFunctions,
  'insert-lines-above': insertLinesAbove,
  all: (g, l, t) => insertLinesAbove(g, l, moveFunctions(g, l, intermediateAssignments(g, l, renameLocals(g, l, t)))),
};

// --- findings as the app computes them -------------------------------------------------------

function fingerprints({ grammars, catalogue, language, text, file }) {
  const filePath = `src/${file}`;
  const parsed = parseSource({
    language,
    text,
    paths: [filePath],
    grammars,
    quality: false,
    matchAntipatterns: (args) => matchBlob({ ...args, catalogue }),
  });
  if (parsed.status !== 'parsed') throw new Error(`${file}: ${parsed.status} ${parsed.error ?? ''}`);
  const matches = parsed.antipatternMatches.map((m, id) => {
    const idx = functionSymbolIndex(parsed.symbols, m.symbol);
    const sym = idx === null ? null : parsed.symbols[idx];
    return {
      id,
      path: filePath,
      language,
      ruleId: m.rule_id,
      startLine: m.start_line,
      endLine: m.end_line,
      symbolId: sym ? idx + 1 : null,
      qualifiedName: sym ? sym.qualifiedName ?? sym.name : null,
      evidence: JSON.stringify(m.evidence),
      basis: m.basis,
      anchor: m.anchor,
      suppressedInline: m.suppressed_inline,
    };
  });
  const { findings } = computeAntipatternFindings({ matches, rules: catalogue.byId, maturityOf: catalogue.maturityOf, noiseBudget: Infinity });
  return findings.map((f) => f.fingerprint);
}

// --- the corpus -----------------------------------------------------------------------------

let grammars;
let catalogue;
let corpus; // [{file, language, text}]

beforeAll(async () => {
  grammars = await ensureGrammarsLoaded();
  catalogue = loadAntipatternCatalogue();
  const ruleDirs = new Set(catalogue.rules.map((r) => r.id.split('/').pop()));
  corpus = [];
  for (const dir of fs.readdirSync(FIXTURES).filter((d) => ruleDirs.has(d)).sort()) {
    for (const f of fs.readdirSync(path.join(FIXTURES, dir)).sort()) {
      const language = LANGUAGE_OF[path.extname(f).slice(1)];
      if (!language || !SYNTAX[language]) continue;
      corpus.push({ file: `${dir}/${f}`, language, text: fs.readFileSync(path.join(FIXTURES, dir, f), 'utf8') });
    }
  }
});

const hasError = (language, text) => withTree(grammars, language, text, (root) => root.hasError);

describe('NFR-075: the mutation corpus', () => {
  it('covers rule fixtures that have findings in every supported language family', () => {
    const withFindings = corpus.filter((c) => fingerprints({ grammars, catalogue, ...c }).length > 0);
    expect(withFindings.length).toBeGreaterThan(0);
    const families = new Set(withFindings.map((c) => ({ javascript: 'js', typescript: 'js', tsx: 'js' })[c.language] ?? c.language));
    expect([...families].sort()).toEqual(['js', 'python', 'ruby']);
  });

  it.each(Object.keys(MUTATIONS))('%s changes the fixtures and keeps them parseable', (name) => {
    let changed = 0;
    for (const c of corpus) {
      const mutated = MUTATIONS[name](grammars, c.language, c.text);
      expect(hasError(c.language, mutated), `${name} broke ${c.file}`).toBe(false);
      if (mutated !== c.text) changed++;
    }
    expect(changed).toBeGreaterThan(0);
  });

  it('renames the locals a finding reads', () => {
    const c = corpus.find((x) => x.file === 'duplicate-condition/positive.js');
    expect(c).toBeDefined();
    const mutated = renameLocals(grammars, c.language, c.text);
    expect(mutated).toMatch(/if \(a_r\)/);
    expect(mutated).toMatch(/status_r === 'open'/);
    expect(mutated).toMatch(/user_r\.role/);
  });
});

describe('the anchor ignores local names, and nothing else', () => {
  const anchors = (language, text) => {
    const tree = grammars.parse(language, text);
    try {
      return matchBlob({ tree, language, path: 'src/x', text, catalogue }).map((r) => r.anchor);
    } finally {
      tree.delete();
    }
  };
  const js = (cond) => `function f(a, b, x, y) {\n  if (${cond}) return 1;\n  else if (${cond}) return 2;\n}\n`;

  it('is the same when the locals are renamed', () => {
    expect(anchors('javascript', js('a && b.size > 1'))).toEqual(anchors('javascript', js('x && y.size > 1')));
    const py = (v) => `def f(${v}):\n    if ${v}.ready:\n        return 1\n    elif ${v}.ready:\n        return 2\n`;
    expect(anchors('python', py('item'))).toEqual(anchors('python', py('other')));
  });

  it('differs for other members, literals, operators, constants, and two locals versus one', () => {
    const base = anchors('javascript', js('a.ready && b === "open"'));
    expect(base).toHaveLength(1);
    for (const other of ['a.done && b === "open"', 'a.ready && b === "closed"', 'a.ready || b === "open"', 'a.ready && a === "open"', 'Status.ready && b === "open"']) {
      expect(anchors('javascript', js(other)), other).not.toEqual(base);
    }
    const rb = (v) => `def f(a)\n  if a == ${v}\n    1\n  elsif a == ${v}\n    2\n  end\nend\n`;
    expect(anchors('ruby', rb(':open'))).not.toEqual(anchors('ruby', rb(':closed')));
  });
});

describe('NFR-075: fingerprints survive the mutations', () => {
  const results = {};

  beforeAll(() => {
    for (const name of Object.keys(MUTATIONS)) {
      const r = { total: 0, kept: 0, lost: [], duplicates: [] };
      for (const c of corpus) {
        const before = fingerprints({ grammars, catalogue, ...c });
        const after = fingerprints({ grammars, catalogue, ...c, text: MUTATIONS[name](grammars, c.language, c.text) });
        if (new Set(after).size !== after.length) r.duplicates.push(c.file);
        const now = new Set(after);
        r.total += before.length;
        for (const fp of before) {
          if (now.has(fp)) r.kept++;
          else r.lost.push(c.file);
        }
      }
      results[name] = r;
    }
  });

  it('the original fixtures have no duplicate fingerprints', () => {
    for (const c of corpus) {
      const fps = fingerprints({ grammars, catalogue, ...c });
      expect(new Set(fps).size, c.file).toBe(fps.length);
    }
  });

  it.each(Object.keys(MUTATIONS))('%s: no duplicate fingerprints', (name) => {
    expect(results[name].duplicates).toEqual([]);
  });

  it.each(Object.keys(MUTATIONS))('%s: ≥ 95 % of findings keep their fingerprint', (name) => {
    const r = results[name];
    expect(r.total).toBeGreaterThan(0);
    expect(r.kept / r.total, `lost in ${r.lost.join(', ')}`).toBeGreaterThanOrEqual(KEEP_RATE);
  });

  it('over the whole corpus ≥ 95 % of findings keep their fingerprint', () => {
    const total = Object.values(results).reduce((s, r) => s + r.total, 0);
    const kept = Object.values(results).reduce((s, r) => s + r.kept, 0);
    expect(kept / total).toBeGreaterThanOrEqual(KEEP_RATE);
  });
});
