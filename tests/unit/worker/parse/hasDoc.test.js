// raw_symbol.has_doc per language convention (CQUAL-001, FR-042): JSDoc
// `/** */`, Python docstrings, Rust `///` / `/** */`, Go leading comments
// (directly above, no blank line), Java/C# `/** */` or `///`, SQL leading
// comments. Plain comments, or none, give has_doc = false.
import { describe, it, expect, beforeAll } from 'vitest';
import { loadGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { extractSource } from '../../../../src/worker/parse/extractSymbols.js';

const LANGS = ['javascript', 'typescript', 'tsx', 'python', 'java', 'c_sharp', 'go', 'rust', 'sql'];

let grammars;
beforeAll(async () => {
  grammars = await loadGrammars({ languages: LANGS });
});

/** name → hasDoc for every symbol in `text`. */
const docs = (language, text) => {
  const r = extractSource({ language, text, grammars });
  expect(r.status, r.error ?? '').toBe('parsed');
  return Object.fromEntries(r.symbols.map((s) => [s.name, s.hasDoc]));
};

const JS_LIKE = `/** Documented. */
function documented() { return 1; }

// Plain comment.
function plain() { return 1; }

/* Block, not JSDoc. */
function block() { return 1; }

function bare() { return 1; }
`;

describe('has_doc · per language convention', () => {
  for (const lang of ['javascript', 'typescript', 'tsx']) {
    it(`${lang}: JSDoc /** */ only`, () => {
      expect(docs(lang, JS_LIKE)).toEqual({ documented: true, plain: false, block: false, bare: false });
    });
  }

  it('python: a docstring as the first body statement', () => {
    const text = `def documented():
    """Documented."""
    return 1

# Plain comment.
def plain():
    return 1

def string_later():
    x = 1
    "not a docstring"
    return x
`;
    expect(docs('python', text)).toEqual({ documented: true, plain: false, string_later: false });
  });

  it('java: /** */ or /// (Markdown doc comment), not // or /* */', () => {
    const text = `class A {
    /** Documented. */
    void documented() {}

    /// Markdown documented.
    /// Second line.
    void markdown() {}

    // Plain comment.
    void plain() {}

    /* Block, not Javadoc. */
    void block() {}

    void bare() {}
}
`;
    expect(docs('java', text)).toEqual({ A: false, documented: true, markdown: true, plain: false, block: false, bare: false });
  });

  it('c_sharp: /// or /** */, not // or /* */', () => {
    const text = `class A {
    /// <summary>Documented.</summary>
    void Documented() {}

    /** Documented. */
    void Javadoc() {}

    // Plain comment.
    void Plain() {}

    /* Block. */
    void Block() {}

    void Bare() {}
}
`;
    expect(docs('c_sharp', text)).toEqual({ A: false, Documented: true, Javadoc: true, Plain: false, Block: false, Bare: false });
  });

  it('go: a leading comment directly above the declaration, not one separated by a blank line', () => {
    const text = `package a

// Documented does a thing.
func Documented() {}

// Detached comment.

func Detached() {}

func Bare() {}

// Point is documented.
type Point struct{}
`;
    expect(docs('go', text)).toEqual({ Documented: true, Detached: false, Bare: false, Point: true });
  });

  it('rust: outer /// or /** */, not // or inner //!', () => {
    const text = `//! Crate docs (inner).
fn inner_only() {}

/// Documented.
fn documented() {}

/** Block documented. */
fn block_doc() {}

// Plain comment.
fn plain() {}

fn bare() {}
`;
    expect(docs('rust', text)).toEqual({ inner_only: false, documented: true, block_doc: true, plain: false, bare: false });
  });

  it('sql: a leading comment on the statement', () => {
    const text = `-- Users table.
CREATE TABLE users (id INT);

CREATE TABLE orders (id INT);
`;
    expect(docs('sql', text)).toEqual({ users: true, orders: false });
  });
});
