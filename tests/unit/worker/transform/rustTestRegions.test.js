// Rust inline-test regions (TSAFE-002): the line ranges of inline modules
// marked #[cfg(test)] / #[cfg(all(…, test, …))], found on the masked code view.
import { describe, it, expect } from 'vitest';
import { rustTestRegions } from '../../../../src/worker/transform/rustTestRegions.js';

const src = (...lines) => lines.join('\n');

describe('rustTestRegions', () => {
  it('returns no regions for a file without tests', () => {
    expect(rustTestRegions(src('pub fn add(a: u32, b: u32) -> u32 {', '    a + b', '}', 'mod util {', '    fn x() {}', '}', ''))).toEqual([]);
    expect(rustTestRegions('')).toEqual([]);
  });

  it('finds a #[cfg(test)] module with the attribute on the line above', () => {
    const text = src(
      'fn dead() {}', // 1
      '', // 2
      '#[cfg(test)]', // 3
      'mod tests {', // 4
      '    #[test]', // 5
      '    fn it_works() {}', // 6
      '}', // 7
      '',
    );
    expect(rustTestRegions(text)).toEqual([{ startLine: 3, endLine: 7 }]);
  });

  it('finds a module with the attribute on the same line', () => {
    expect(rustTestRegions(src('fn a() {}', '#[cfg(test)] mod tests { fn t() {} }', 'fn b() {}'))).toEqual([{ startLine: 2, endLine: 2 }]);
  });

  it('allows other attributes, blank lines, comments and visibility between the cfg attribute and mod', () => {
    const text = src(
      '#[cfg(test)]', // 1
      '// helpers for the tests', // 2
      '#[allow(dead_code)]', // 3
      '', // 4
      'pub(crate) mod tests {', // 5
      '    fn t() {}', // 6
      '}', // 7
    );
    expect(rustTestRegions(text)).toEqual([{ startLine: 1, endLine: 7 }]);
    const after = src('#[allow(unused)]', '#[cfg(test)]', 'mod tests {', '}');
    expect(rustTestRegions(after)).toEqual([{ startLine: 1, endLine: 4 }]);
  });

  it('accepts #[cfg(all(..., test, ...))], including across lines', () => {
    expect(rustTestRegions(src('#[cfg(all(unix, test))]', 'mod tests {', '}'))).toEqual([{ startLine: 1, endLine: 3 }]);
    expect(rustTestRegions(src('#[cfg(all(test, feature = "slow"))]', 'mod tests {', '}'))).toEqual([{ startLine: 1, endLine: 3 }]);
    expect(rustTestRegions(src('#[cfg(all(', '    target_os = "linux",', '    test,', '))]', 'mod tests {', '}'))).toEqual([
      { startLine: 1, endLine: 6 },
    ]);
  });

  it('does not treat #[cfg(not(test))] or other cfgs as test regions', () => {
    expect(rustTestRegions(src('#[cfg(not(test))]', 'mod real {', '    fn f() {}', '}'))).toEqual([]);
    expect(rustTestRegions(src('#[cfg(all(unix, not(test)))]', 'mod real {', '}'))).toEqual([]);
    expect(rustTestRegions(src('#[cfg(feature = "test")]', 'mod real {', '}'))).toEqual([]);
    expect(rustTestRegions(src('#[cfg(unix)]', 'mod real {', '}'))).toEqual([]);
  });

  it('does not attach a cfg(test) attribute that belongs to an earlier item', () => {
    expect(rustTestRegions(src('#[cfg(test)]', 'fn helper() {}', 'mod real {', '}'))).toEqual([]);
    expect(rustTestRegions(src('#[cfg(test)]', 'mod tests;', 'mod real {', '}'))).toEqual([]);
  });

  it('ignores braces in strings, chars and comments when matching', () => {
    const text = src(
      '#[cfg(test)]', // 1
      'mod tests {', // 2
      '    const S: &str = "}}}";', // 3
      "    const C: char = '}';", // 4
      '    // } not the end', // 5
      '    /* } nor this { */', // 6
      '    const R: &str = r#"}"#;', // 7
      "    fn f<'a>(x: &'a str) -> &'a str { x }", // 8
      '}', // 9
      'fn prod() {}', // 10
    );
    expect(rustTestRegions(text)).toEqual([{ startLine: 1, endLine: 9 }]);
  });

  it('ignores a cfg(test) that only appears in a comment or string', () => {
    expect(rustTestRegions(src('// #[cfg(test)]', 'mod real {', '}'))).toEqual([]);
    expect(rustTestRegions(src('const X: &str = "#[cfg(test)]";', 'mod real {', '}'))).toEqual([]);
  });

  it('handles a test module mid-file with production code after it', () => {
    const text = src(
      'fn a() {}', // 1
      '#[cfg(test)]', // 2
      'mod tests {', // 3
      '    fn t() { if true { } }', // 4
      '}', // 5
      'fn b() {', // 6
      '}', // 7
      '#[cfg(test)]', // 8
      'mod more_tests {', // 9
      '}', // 10
    );
    expect(rustTestRegions(text)).toEqual([
      { startLine: 2, endLine: 5 },
      { startLine: 8, endLine: 10 },
    ]);
  });

  it('handles nested modules: the outer test region covers them, and a test module nested in production code is found', () => {
    const outer = src(
      '#[cfg(test)]', // 1
      'mod tests {', // 2
      '    mod nested {', // 3
      '        fn deep() {}', // 4
      '    }', // 5
      '    #[cfg(test)]', // 6
      '    mod inner {', // 7
      '    }', // 8
      '}', // 9
    );
    expect(rustTestRegions(outer)).toEqual([{ startLine: 1, endLine: 9 }]);
    const inProd = src(
      'mod engine {', // 1
      '    fn run() {}', // 2
      '    #[cfg(test)]', // 3
      '    mod tests {', // 4
      '        fn t() {}', // 5
      '    }', // 6
      '}', // 7
    );
    expect(rustTestRegions(inProd)).toEqual([{ startLine: 3, endLine: 6 }]);
  });

  it('runs to the end of the file when the module is unterminated', () => {
    expect(rustTestRegions(src('#[cfg(test)]', 'mod tests {', '    fn t() {}'))).toEqual([{ startLine: 1, endLine: 3 }]);
  });
});
