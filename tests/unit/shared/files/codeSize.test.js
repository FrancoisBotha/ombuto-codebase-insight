// codeSizeOf (epic 50 FR-247, SCORE-005; test data left out in SCORE-008):
// "Lines of code" are the lines of source files and of test files written in
// a programming language. Test data (JSON templates, YAML fixtures under a
// test folder) has fileRole 'test' but is not code, so it adds nothing to
// the total or to the language list (pdfme listed json from its
// __tests__/assets/templates/*.json).
import { describe, it, expect } from 'vitest';
import { codeSizeOf } from '../../../../src/shared/files/codeSize.js';

const FILES = [
  { path: 'src/app.ts', language: 'typescript', loc: 100 },
  { path: 'src/app.test.ts', language: 'typescript', loc: 40 },
  { path: 'packages/generator/__tests__/assets/templates/pet.json', language: 'json', loc: 438 },
  { path: 'test/fixtures/data.yaml', language: 'yaml', loc: 20 },
  { path: 'test/fixtures/font.ts', language: 'typescript', loc: 7 },
  { path: 'package-lock.json', language: 'json', loc: 5000 },
  { path: 'README.md', language: 'markdown', loc: 30 },
];

describe('codeSizeOf', () => {
  it('counts source files and test files in a programming language', () => {
    expect(codeSizeOf(FILES)).toEqual({ loc: 147, sourceLoc: 100, testLoc: 47, languages: { typescript: 147 } });
  });

  it('leaves test data in a data language out of the total and the language list', () => {
    const { languages, testLoc } = codeSizeOf(FILES.filter((f) => f.path.includes('__tests__') || f.path.endsWith('.yaml')));
    expect(testLoc).toBe(0);
    expect(languages).toEqual({});
  });

  it('takes the language from the path when the file has none', () => {
    expect(codeSizeOf([{ path: 'tests/a.test.js', loc: 3 }, { path: 'tests/fixtures/b.json', loc: 9 }]).testLoc).toBe(3);
  });
});
