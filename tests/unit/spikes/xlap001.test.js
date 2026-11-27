// XLAP-001 spike (docs/ScratchPad/xlang-antipatterns-plan.md, phase 0): the
// `Handler` concept adapters for JS/TS, Python and Java, and the one
// cross-language rule `error-handling/swallowed-exception` written over them.
//
// Fixtures live in tests/fixtures/antipatterns/swallowed-exception/spike/
// (moved there by XLAP-017, which ported them to the catalogue fixtures
// beside it). Each file's expected start lines of *shown* findings are in
// expected.json; the rule must show exactly those, and nothing in the
// `silent.*` files.
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureGrammarsLoaded } from '../../../src/worker/parse/grammarLoader.js';
import { languageForPath } from '../../../src/shared/files/languageByExtension.js';
import { handlers } from '../../../scripts/spikes/xlap-001/adapters.mjs';
import { swallowedException } from '../../../scripts/spikes/xlap-001/rule.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const DIR = path.join(root, 'tests/fixtures/antipatterns/swallowed-exception/spike');
const expected = JSON.parse(fs.readFileSync(path.join(DIR, 'expected.json'), 'utf8'));

let grammars;
beforeAll(async () => {
  grammars = await ensureGrammarsLoaded();
});

function judge(file) {
  const text = fs.readFileSync(path.join(DIR, file), 'utf8');
  const language = languageForPath(file);
  const tree = grammars.parse(language, text);
  try {
    return handlers(tree, language).map((h) => ({ h, v: swallowedException(h) }));
  } finally {
    tree.delete();
  }
}

describe('XLAP-001 swallowed-exception', () => {
  for (const [file, lines] of Object.entries(expected)) {
    it(`shows exactly the expected handlers in ${file}`, () => {
      const shown = judge(file).filter((x) => x.v?.shown).map((x) => x.h.startLine);
      expect(shown).toEqual(lines);
    });
  }

  it('records each silent candidate with the reason it was not shown', () => {
    const reasons = new Set();
    for (const file of ['silent.js', 'silent.py', 'Silent.java']) {
      for (const { v } of judge(file)) {
        if (!v || v.shown) continue;
        if (v.variant === 'fallback') reasons.add('fallback');
        for (const r of v.suppressedBy) reasons.add(r);
      }
    }
    expect([...reasons].sort()).toEqual(['best-effort-cleanup', 'commented', 'expected-type', 'fallback', 'in-finally', 'intent-name', 'no-side-effect', 'optional-binding', 'optional-import', 'value-error-only']);
  });

  it('gives the same verdict for the same construct in every language', () => {
    const shownCatchAll = ['shown.js', 'shown.py', 'Shown.java'].map((f) => judge(f).find((x) => x.v?.shown)?.v.catchAll);
    expect(shownCatchAll).toEqual([true, true, true]);
  });
});
