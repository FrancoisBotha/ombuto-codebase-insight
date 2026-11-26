// The code view for JavaScript/TypeScript template interpolations, JS regex
// literals and Python f-strings (DEADC-005, epic 39 §4.4). maskSource must
// keep `${…}` and f-string `{…}` expression text as code (so a helper called
// there is visible) and blank only the literal parts; a regex literal is
// blanked as a unit, so a quote or backtick inside it never opens a string.
import { describe, it, expect } from 'vitest';
import { maskSource } from '../../../../src/worker/transform/smellLexer.js';

const mask = (text, language) => {
  const r = maskSource(text, language);
  expect(r).not.toBeNull();
  expect(r.code.length).toBe(text.length);
  expect(r.code.split('\n').length).toBe(text.split('\n').length);
  return r;
};
const code = (text, language) => mask(text, language).code;
/** Identifiers left in the code view. */
const idents = (text, language) => code(text, language).match(/[A-Za-z_]\w*/g) ?? [];

describe.each(['javascript', 'typescript', 'tsx'])('maskSource · %s template literals', (language) => {
  it('keeps ${…} expression text as code and blanks the literal parts', () => {
    const text = 'const s = `hello ${name(x)} and bye`;';
    expect(code(text, language)).toBe('const s = `      ${name(x)}        `;');
  });

  it('keeps braces inside an interpolation (object literals, arrow bodies)', () => {
    const text = 'const s = `a ${fmt({ k: v }, () => { return w; })} b`;\nafter();';
    const out = code(text, language);
    expect(out).toContain('${fmt({ k: v }, () => { return w; })}');
    expect(out).not.toMatch(/\ba\b|\bb\b/);
    expect(out).toContain('after();');
  });

  it('handles nested templates inside an interpolation', () => {
    const text = 'const s = `outer ${list.map((i) => `inner ${render(i)} tail`).join("sep")} end`;\nhelper();';
    const ids = idents(text, language);
    expect(ids).toEqual(expect.arrayContaining(['list', 'map', 'i', 'render', 'join', 'helper']));
    for (const word of ['outer', 'inner', 'tail', 'sep', 'end']) expect(ids).not.toContain(word);
  });

  it('keeps an escaped \\${ as literal text', () => {
    expect(idents('const s = `cost \\${notCode}`; x();', language)).toEqual(['const', 's', 'x']);
  });

  it('keeps a multi-line template with an interpolation on a later line', () => {
    const text = 'const s = `line one\n  ${call(a)}\nline three`;\nnext();';
    const out = code(text, language);
    expect(out).toContain('${call(a)}');
    expect(idents(text, language)).toEqual(['const', 's', 'call', 'a', 'next']);
  });

  it('masks strings and comments inside an interpolation', () => {
    const text = 'const s = `${f("not code" /* note */)}`;';
    const r = mask(text, language);
    expect(r.code).not.toContain('not code');
    expect(r.comments.map((c) => c.text)).toEqual(['/* note */']);
    expect(r.code).toContain('f(');
  });
});

describe('maskSource · JavaScript regex literals', () => {
  it('blanks a regex literal holding a backtick; following code stays code', () => {
    const text = "const TICKS = /`+/g;\n\nfunction strip(s) {\n  return s.trim();\n}\n";
    const out = code(text, 'javascript');
    expect(out).toContain('function strip(s)');
    expect(out).toContain('s.trim()');
    expect(out).not.toContain('`');
  });

  it('does not let quotes inside a regex literal open a string', () => {
    const text = "const re = /['\"]/;\nkeep(1);\nconst t = s.replace(/\"/g, '');\nalso(2);";
    const out = code(text, 'javascript');
    expect(out).toContain('keep(1);');
    expect(out).toContain('also(2);');
  });

  it('recognises regex literals where an expression may start', () => {
    for (const text of [
      'x = /a"b/;',
      'f(/a"b/);',
      'if (!/a"b/.test(s)) go();',
      'return /a"b/;',
      'const t = s => /a"b/.test(s);',
      '[/a"b/, 1]',
      'a ? /a"b/ : 0',
    ]) {
      expect(code(text, 'javascript')).not.toContain('a"b');
    }
  });

  it('treats / after a value as division', () => {
    const text = 'const r = total / count / 2;';
    expect(code(text, 'javascript')).toBe(text);
    expect(code('const r = f(a) / g(b) / 2;', 'javascript')).toBe('const r = f(a) / g(b) / 2;');
    expect(code('const r = arr[0] / arr[1] / 3;', 'javascript')).toBe('const r = arr[0] / arr[1] / 3;');
  });

  it('keeps / inside a character class from closing the literal', () => {
    const text = 'const re = /[/"]+/; after();';
    const out = code(text, 'javascript');
    expect(out).not.toContain('"');
    expect(out).toContain('after();');
  });

  it('recognises a regex inside a template interpolation', () => {
    const text = 'const s = `${v.replace(/`/g, "")}`; done();';
    const out = code(text, 'javascript');
    expect(out).toContain('v.replace(');
    expect(out).toContain('done();');
  });

  it('leaves JSX closing tags alone in tsx', () => {
    const text = 'const el = <div>{helper(a)}</div>;\nconst other = <A x={b} />;\nuse(c);';
    const ids = idents(text, 'tsx');
    expect(ids).toEqual(expect.arrayContaining(['helper', 'a', 'b', 'use', 'c']));
  });
});

describe('maskSource · Python f-strings', () => {
  for (const prefix of ['f', 'F', 'rf', 'fr', 'Rf', 'fR']) {
    it(`keeps {…} expression text as code in ${prefix}"…" and ${prefix}'…'`, () => {
      expect(idents(`x = ${prefix}"lit {helper(a)} more"`, 'python')).toEqual(['x', prefix, 'helper', 'a']);
      expect(idents(`x = ${prefix}'lit {helper(a)} more'`, 'python')).toEqual(['x', prefix, 'helper', 'a']);
    });
  }

  it('keeps {…} as code in triple-quoted f-strings, across lines', () => {
    const text = 'x = f"""top\n  {render(item)}\nbottom"""\ny = rf\'\'\'a {g(b)} c\'\'\'\nafter()';
    expect(idents(text, 'python')).toEqual(['x', 'f', 'render', 'item', 'y', 'rf', 'g', 'b', 'after']);
  });

  it('keeps {{ and }} literal', () => {
    expect(idents('x = f"{{notcode}} {real}"', 'python')).toEqual(['x', 'f', 'real']);
  });

  it('handles nested strings, brackets, conversions and format specs', () => {
    const text = "x = f\"{d['key']!r:>{width}} {fmt(a, {'k': b})}\"\nnext()";
    const ids = idents(text, 'python');
    expect(ids).toEqual(expect.arrayContaining(['d', 'width', 'fmt', 'a', 'b', 'next']));
    expect(ids).not.toContain('key');
    expect(ids).not.toContain('k');
  });

  it('still blanks plain, raw and byte strings whole', () => {
    expect(idents('x = "a {b}"\ny = r"c {d}"\nz = b"e {f}"', 'python')).toEqual(['x', 'y', 'r', 'z', 'b']);
  });

  it('ends an unclosed single-quoted f-string at the newline', () => {
    expect(idents('x = f"oops {a\ny = keep()', 'python')).toEqual(expect.arrayContaining(['y', 'keep']));
  });
});
