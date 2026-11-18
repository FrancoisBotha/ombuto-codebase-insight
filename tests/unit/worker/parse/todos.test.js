// TODO / FIXME / HACK / XXX extraction (CQUAL-001, FR-042): tags are found in
// comments only, never in string literals or docstrings, for every language
// with a vendored grammar, with the tag, the trimmed text and the 1-based line.
import { describe, it, expect, beforeAll } from 'vitest';
import { loadGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { parseSource } from '../../../../src/worker/parse/extractSymbols.js';
import { TODO_TAGS, todosFromComment } from '../../../../src/worker/parse/todos.js';

const LANGS = ['javascript', 'typescript', 'tsx', 'python', 'java', 'c_sharp', 'go', 'rust', 'sql'];

let grammars;
beforeAll(async () => {
  grammars = await loadGrammars({ languages: LANGS });
});

const todosOf = (language, text) => {
  const r = parseSource({ language, text, grammars });
  expect(r.status, r.error ?? '').toBe('parsed');
  return r.todos;
};

const SAMPLES = {
  javascript: `// TODO: tidy this up
const s = "TODO: not a comment";
/* FIXME handle errors
   HACK - temporary */
function f() { return 1; } // XXX magic number
`,
  typescript: `// TODO: tidy this up
const s: string = 'TODO: not a comment';
/* FIXME handle errors
   HACK - temporary */
export function f(): number { return 1; } // XXX magic number
`,
  tsx: `// TODO: tidy this up
const s = \`TODO: not a comment\`;
/* FIXME handle errors
   HACK - temporary */
export const f = () => <div title="FIXME not a comment">{1}</div>; // XXX magic number
`,
  python: `# TODO: tidy this up
s = "TODO: not a comment"
def g():
    """FIXME not a comment either (docstring)."""
    # FIXME handle errors
    # HACK - temporary
    return 1  # XXX magic number
`,
  java: `// TODO: tidy this up
class A {
    String s = "TODO: not a comment";
    /* FIXME handle errors
       HACK - temporary */
    int f() { return 1; } // XXX magic number
}
`,
  c_sharp: `// TODO: tidy this up
class A {
    string s = "TODO: not a comment";
    /* FIXME handle errors
       HACK - temporary */
    int F() { return 1; } // XXX magic number
}
`,
  go: `// TODO: tidy this up
package a

var s = "TODO: not a comment"
/* FIXME handle errors
   HACK - temporary */
func f() int { return 1 } // XXX magic number
`,
  rust: `// TODO: tidy this up
const S: &str = "TODO: not a comment";
/* FIXME handle errors
   HACK - temporary */
fn f() -> i32 { 1 } // XXX magic number
`,
  sql: `-- TODO: tidy this up
SELECT 'TODO: not a comment' FROM t;
/* FIXME handle errors
   HACK - temporary */
SELECT 1 FROM t; -- XXX magic number
`,
};

const EXPECTED = (lang) => {
  const fixme = lang === 'python' || lang === 'go' ? 5 : lang === 'java' || lang === 'c_sharp' ? 4 : 3;
  const xxx = lang === 'python' ? 7 : lang === 'java' || lang === 'c_sharp' ? 6 : lang === 'go' ? 7 : 5;
  return [
    { line: 1, tag: 'TODO', text: 'tidy this up' },
    { line: fixme, tag: 'FIXME', text: 'handle errors' },
    { line: fixme + 1, tag: 'HACK', text: 'temporary' },
    { line: xxx, tag: 'XXX', text: 'magic number' },
  ];
};

describe('todos · tags', () => {
  it('detects exactly TODO, FIXME, HACK and XXX', () => {
    expect([...TODO_TAGS]).toEqual(['TODO', 'FIXME', 'HACK', 'XXX']);
  });

  it('parses one comment into tag, trimmed text and line, ignoring lowercase and partial words', () => {
    expect(todosFromComment('// TODO:   fix me   ', 10)).toEqual([{ line: 10, tag: 'TODO', text: 'fix me' }]);
    expect(todosFromComment('/**\n * FIXME(alice): later\n */', 3)).toEqual([{ line: 4, tag: 'FIXME', text: '(alice): later' }]);
    expect(todosFromComment('/* HACK */', 1)).toEqual([{ line: 1, tag: 'HACK', text: '' }]);
    expect(todosFromComment('// todo lowercase, TODOS, XXXL', 1)).toEqual([]);
    expect(todosFromComment('# XXX - odd', 2)).toEqual([{ line: 2, tag: 'XXX', text: 'odd' }]);
  });
});

describe('todos · comments only, for every vendored grammar', () => {
  for (const lang of LANGS) {
    it(lang, () => {
      expect(todosOf(lang, SAMPLES[lang])).toEqual(EXPECTED(lang));
    });
  }
});
