// Grammar loader (FNCPX-001, NFR-007): grammars load only from
// resources/grammars/, each .wasm is checked against the sha256 in
// grammars.json, and a missing or tampered grammar disables just that language
// instead of throwing.
import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  GRAMMARS_DIR,
  loadGrammars,
  defaultGrammars,
  ensureGrammarsLoaded,
  resetGrammarsForTests,
} from '../../../../src/worker/parse/grammarLoader.js';

const LANGS = ['javascript', 'typescript', 'tsx', 'python'];

/** Copies the manifest and the given grammar files into a temp dir. */
function makeGrammarDir(languages) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-grammars-'));
  const manifest = JSON.parse(fs.readFileSync(path.join(GRAMMARS_DIR, 'grammars.json'), 'utf8'));
  for (const lang of languages) {
    const file = manifest.grammars[lang].file;
    fs.copyFileSync(path.join(GRAMMARS_DIR, file), path.join(dir, file));
  }
  fs.writeFileSync(path.join(dir, 'grammars.json'), JSON.stringify(manifest));
  return { dir, manifest };
}

describe('grammarLoader · loadGrammars', () => {
  it('points at resources/grammars/ and loads TS, JS, TSX and Python with verified hashes', async () => {
    expect(GRAMMARS_DIR.replace(/\\/g, '/')).toMatch(/\/resources\/grammars$/);
    const registry = await loadGrammars({ languages: LANGS });
    expect(registry.languages).toEqual(LANGS);
    for (const lang of LANGS) {
      const entry = registry.get(lang);
      expect(entry.error, lang).toBeNull();
      expect(entry.language).toBeTruthy();
    }
    const tree = registry.parse('python', 'def f(a):\n    return a\n');
    expect(tree.rootNode.type).toBe('module');
    expect(tree.rootNode.hasError).toBe(false);
    tree.delete();
  });

  it('reports an unknown language as an error instead of throwing', async () => {
    const registry = await loadGrammars({ languages: ['python'] });
    expect(registry.get('cobol')).toMatchObject({ language: null });
    expect(registry.get('cobol').error).toMatch(/cobol/);
    expect(() => registry.parse('cobol', 'x')).toThrow(/cobol/);
  });

  it('a grammar whose sha256 does not match the manifest is refused, the others still load', async () => {
    const { dir, manifest } = makeGrammarDir(['javascript', 'python']);
    const tampered = path.join(dir, manifest.grammars.python.file);
    fs.appendFileSync(tampered, Buffer.from([0x00]));
    try {
      const registry = await loadGrammars({ languages: ['javascript', 'python'], grammarsDir: dir });
      expect(registry.get('javascript').error).toBeNull();
      expect(registry.get('python').language).toBeNull();
      expect(registry.get('python').error).toMatch(/sha256/i);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a missing grammar file is an error for that language only', async () => {
    const { dir } = makeGrammarDir(['javascript']);
    try {
      const registry = await loadGrammars({ languages: ['javascript', 'python'], grammarsDir: dir });
      expect(registry.get('javascript').error).toBeNull();
      expect(registry.get('python').error).toMatch(/python/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a missing or unreadable manifest marks every language as an error without throwing', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-grammars-'));
    try {
      const registry = await loadGrammars({ languages: ['javascript', 'python'], grammarsDir: dir });
      for (const lang of ['javascript', 'python']) {
        expect(registry.get(lang).language).toBeNull();
        expect(registry.get(lang).error).toMatch(/grammars\.json/);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('never loads a grammar from outside the grammars directory, even if the manifest says so', async () => {
    const { dir, manifest } = makeGrammarDir(['javascript']);
    try {
      const outside = path.join(os.tmpdir(), `insight-outside-${process.pid}.wasm`);
      fs.copyFileSync(path.join(dir, manifest.grammars.javascript.file), outside);
      manifest.grammars.javascript.file = path.relative(dir, outside);
      fs.writeFileSync(path.join(dir, 'grammars.json'), JSON.stringify(manifest));
      const registry = await loadGrammars({ languages: ['javascript'], grammarsDir: dir });
      expect(registry.get('javascript').language).toBeNull();
      expect(registry.get('javascript').error).toMatch(/outside/i);
      fs.rmSync(outside, { force: true });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('grammarLoader · default registry', () => {
  afterEach(() => resetGrammarsForTests());

  it('before loading, every language reads as a "not loaded" error (parse never throws out of the stage)', () => {
    resetGrammarsForTests();
    const registry = defaultGrammars();
    expect(registry.isLoaded).toBe(false);
    expect(registry.get('javascript').language).toBeNull();
    expect(registry.get('javascript').error).toMatch(/not loaded/i);
  });

  it('ensureGrammarsLoaded loads once and the default registry then serves parses', async () => {
    const first = await ensureGrammarsLoaded({ languages: ['javascript'] });
    const second = await ensureGrammarsLoaded({ languages: ['javascript'] });
    expect(second).toBe(first);
    expect(defaultGrammars()).toBe(first);
    expect(first.isLoaded).toBe(true);
    expect(first.get('javascript').error).toBeNull();
  });
});
