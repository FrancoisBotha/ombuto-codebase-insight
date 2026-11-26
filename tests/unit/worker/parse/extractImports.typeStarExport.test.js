// `export type * from '…'` (TypeScript 5.0) in TS / TSX (DEADC-014, epic 39
// §5.7). tree-sitter-typescript 0.23.2 has no rule for it, so a barrel such as
// LibreChat's packages/api/src/index.ts used to parse with a syntax error and
// record no imports at all. The file now parses, the re-export is recorded as
// a type_only import, and every symbol and line keeps its position.
import { describe, it, expect, beforeAll } from 'vitest';
import { loadGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { parseSource } from '../../../../src/worker/parse/extractSymbols.js';
import { EXTRACT_VERSION } from '../../../../src/worker/extractVersion.js';

let grammars;
beforeAll(async () => {
  grammars = await loadGrammars({ languages: ['javascript', 'typescript', 'tsx'] });
});

const BARREL = [
  "export * from './client';", // 1
  "export type * from './types';", // 2
  "export type * as Api from './api';", // 3
  '  export  type  *  from "./spaced";', // 4
  'export function local(): number {', // 5
  '  return 1;', // 6
  '}', // 7
  '',
].join('\n');

describe('export type * re-exports (TypeScript / TSX)', () => {
  for (const language of ['typescript', 'tsx']) {
    it(`${language}: the barrel parses and records every re-export, type-only ones as type_only`, () => {
      const result = parseSource({ language, text: BARREL, grammars });
      expect(result.status, result.error ?? '').toBe('parsed');
      expect(result.imports).toEqual([
        { specifier: './client', kind: 'static', importedNames: null, line: 1 },
        { specifier: './types', kind: 'type_only', importedNames: null, line: 2 },
        { specifier: './api', kind: 'type_only', importedNames: null, line: 3 },
        { specifier: './spaced', kind: 'type_only', importedNames: null, line: 4 },
      ]);
      const local = result.symbols.find((s) => s.name === 'local');
      expect(local).toMatchObject({ startLine: 5, endLine: 7 });
    });
  }

  it('leaves other uses of the word type alone (a type alias, export type { … }, a string)', () => {
    const text = [
      'export type Shape = { kind: string };', // 1
      "export type { Shape as S2 } from './shape';", // 2
      "const s = 'export type * from x';", // 3
      'export const t: Shape = { kind: s };', // 4
      '',
    ].join('\n');
    const result = parseSource({ language: 'typescript', text, grammars });
    expect(result.status, result.error ?? '').toBe('parsed');
    expect(result.imports).toEqual([{ specifier: './shape', kind: 'type_only', importedNames: ['Shape'], line: 2 }]);
  });

  it('JavaScript is not rewritten: export type * stays a syntax error there', () => {
    const result = parseSource({ language: 'javascript', text: "export type * from './types';\n", grammars });
    expect(result.status).toBe('error');
  });

  it('bumps the extractor version so stored TS blobs are re-parsed', () => {
    expect(EXTRACT_VERSION).toBeGreaterThanOrEqual(33);
  });
});
