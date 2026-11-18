// Normalised token-window fingerprints (CQUAL-001, FR-042, NFR-012): every
// language with a vendored grammar yields rolling hashes over normalised token
// windows; formatting-only changes, renamed identifiers, changed literals and
// added comments give the same hashes; real code changes do not.
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { parseSource } from '../../../../src/worker/parse/extractSymbols.js';
import {
  FINGERPRINT_WINDOW_TOKENS,
  WINNOW_WINDOW,
  IDENTIFIER_TOKEN,
  LITERAL_TOKEN,
  DROPPED_TOKENS,
  extractFingerprints,
  scanTokens,
} from '../../../../src/worker/parse/fingerprints.js';

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../fixtures/parse');
const read = (name) => fs.readFileSync(path.join(FIXTURES, name), 'utf8');
const LANGS = ['javascript', 'typescript', 'tsx', 'python', 'java', 'c_sharp', 'go', 'rust', 'sql'];

let grammars;
beforeAll(async () => {
  grammars = await loadGrammars({ languages: LANGS });
});

const fingerprintsOf = (language, text) => {
  const r = parseSource({ language, text, grammars });
  expect(r.status, r.error ?? '').toBe('parsed');
  return r.fingerprints;
};
const hashes = (fps) => fps.map((f) => f.hash).sort((a, b) => a - b);

// Each pair is the same code, reformatted only (indentation, line breaks,
// spacing, optional semicolons / trailing commas).
const FORMAT_PAIRS = {
  javascript: [
    `function total(items, rate) {
  let sum = 0;
  for (const item of items) {
    if (item.price > 10 && item.qty > 0) {
      sum += item.price * item.qty * rate;
    } else {
      sum += item.price;
    }
  }
  return { sum, count: items.length, label: "total" };
}
`,
    `function total(items,rate){let sum=0
for(const item of items){if(item.price>10&&item.qty>0){sum+=item.price*item.qty*rate}
else{sum+=item.price}}
return {sum,count:items.length,label:"total",}}
`,
  ],
  typescript: [
    `export function total(items: Item[], rate: number): number {
  let sum: number = 0;
  for (const item of items) {
    if (item.price > 10 && item.qty > 0) {
      sum += item.price * item.qty * rate;
    } else {
      sum += item.price;
    }
  }
  return sum;
}
`,
    `export function total(
    items: Item[],
    rate: number,
): number {
    let sum: number = 0
    for (const item of items) { if (item.price > 10 && item.qty > 0) { sum += item.price * item.qty * rate } else { sum += item.price } }
    return sum
}
`,
  ],
  tsx: [
    `export function List({ items }: { items: string[] }) {
  const visible = items.filter((x) => x.length > 0 && x !== "skip");
  return (
    <ul className="list">
      {visible.map((x) => (
        <li key={x}>{x}</li>
      ))}
    </ul>
  );
}
`,
    `export function List({items}:{items:string[]}){
const visible=items.filter((x)=>x.length>0&&x!=="skip")
return (<ul className="list">{visible.map((x)=>(<li key={x}>{x}</li>))}</ul>)
}
`,
  ],
  python: [
    `def total(items, rate):
    total = 0
    for item in items:
        if item.price > 10 and item.qty > 0:
            total += item.price * item.qty * rate
        else:
            total += item.price
    return {"sum": total, "count": len(items), "label": "total"}
`,
    `def total( items,
           rate ):
  total=0
  for item in items:
    if item.price>10 and item.qty>0:
      total+=item.price*item.qty*rate
    else:
      total+=item.price
  return { "sum" : total ,
           "count" : len( items ) ,
           "label" : "total" }
`,
  ],
  java: [
    `class Calc {
    int total(int[] items, int rate) {
        int sum = 0;
        for (int i = 0; i < items.length; i++) {
            if (items[i] > 10 && rate > 0) {
                sum += items[i] * rate;
            } else {
                sum += items[i];
            }
        }
        return sum;
    }
}
`,
    `class Calc { int total(int[] items, int rate)
{ int sum = 0; for (int i = 0; i < items.length; i++)
  { if (items[i] > 10 && rate > 0) { sum += items[i] * rate; } else { sum += items[i]; } }
  return sum; } }
`,
  ],
  c_sharp: [
    `class Calc
{
    int Total(int[] items, int rate)
    {
        var sum = 0;
        foreach (var item in items)
        {
            if (item > 10 && rate > 0) { sum += item * rate; }
            else { sum += item; }
        }
        return sum;
    }
}
`,
    `class Calc {
  int Total(int[] items, int rate) {
    var sum = 0;
    foreach (var item in items) {
      if (item > 10 && rate > 0) {
        sum += item * rate;
      } else {
        sum += item;
      }
    }
    return sum;
  }
}
`,
  ],
  go: [
    `package calc

func Total(items []int, rate int) int {
	sum := 0
	for _, item := range items {
		if item > 10 && rate > 0 {
			sum += item * rate
		} else {
			sum += item
		}
	}
	return sum
}
`,
    `package calc

func Total(items []int,
	rate int) int {
		sum := 0
		for _, item := range items { if item > 10 && rate > 0 { sum += item * rate } else { sum += item } }
		return sum
}
`,
  ],
  rust: [
    `fn total(items: &[i32], rate: i32) -> i32 {
    let mut sum = 0;
    for item in items {
        if *item > 10 && rate > 0 {
            sum += item * rate;
        } else {
            sum += item;
        }
    }
    sum
}
`,
    `fn total(items:&[i32],rate:i32)->i32{let mut sum=0;for item in items{if *item>10&&rate>0{sum+=item*rate;}else{sum+=item;}}
sum}
`,
  ],
  sql: [
    `CREATE TABLE users (
    id INT PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL,
    age INT
);

SELECT id, name, email FROM users WHERE age > 18 AND name IS NOT NULL;
`,
    `CREATE TABLE users ( id INT PRIMARY KEY, name TEXT NOT NULL,
  email TEXT NOT NULL, age INT );
SELECT id,
       name,
       email
  FROM users
 WHERE age > 18
   AND name IS NOT NULL;
`,
  ],
};

describe('fingerprints · named constants and normalisation rules (one module)', () => {
  it('exports the window sizes and normalised token names as constants', () => {
    expect(Number.isInteger(FINGERPRINT_WINDOW_TOKENS)).toBe(true);
    expect(FINGERPRINT_WINDOW_TOKENS).toBeGreaterThan(5);
    expect(Number.isInteger(WINNOW_WINDOW)).toBe(true);
    expect(WINNOW_WINDOW).toBeGreaterThan(0);
    expect(typeof IDENTIFIER_TOKEN).toBe('string');
    expect(typeof LITERAL_TOKEN).toBe('string');
    expect(IDENTIFIER_TOKEN).not.toBe(LITERAL_TOKEN);
    expect(DROPPED_TOKENS.has(';')).toBe(true);
  });

  it('normalises identifiers and literals, and drops comments and whitespace', () => {
    const tree = grammars.parse('javascript', 'const a = "x"; // note\nlet b = 42 /* c */ + a;\n');
    try {
      const tokens = scanTokens(tree.rootNode).tokens.map((t) => t.token);
      expect(tokens).toEqual(['const', IDENTIFIER_TOKEN, '=', LITERAL_TOKEN, 'let', IDENTIFIER_TOKEN, '=', LITERAL_TOKEN, '+', IDENTIFIER_TOKEN]);
    } finally {
      tree.delete();
    }
  });
});

describe('fingerprints · formatting-only changes give equal hashes, for every vendored grammar', () => {
  for (const lang of LANGS) {
    it(lang, () => {
      const [a, b] = FORMAT_PAIRS[lang];
      const fa = fingerprintsOf(lang, a);
      const fb = fingerprintsOf(lang, b);
      expect(fa.length, `${lang} produced no fingerprints`).toBeGreaterThan(0);
      expect(hashes(fb)).toEqual(hashes(fa));
      for (const f of [...fa, ...fb]) {
        expect(Number.isInteger(f.hash)).toBe(true);
        expect(f.startLine).toBeGreaterThanOrEqual(1);
        expect(f.endLine).toBeGreaterThanOrEqual(f.startLine);
      }
    });
  }
});

describe('fingerprints · normalisation and sensitivity', () => {
  const [base] = FORMAT_PAIRS.javascript;

  it('renamed identifiers, changed literals and added comments keep the hashes', () => {
    const renamed = base
      .replace(/\bitems\b/g, 'rows')
      .replace(/\bsum\b/g, 'acc')
      .replace(/"total"/, "'grand'")
      .replace(/10/, '99')
      .replace('let acc = 0;', '// running total\n  let acc = 0; /* start */');
    expect(hashes(fingerprintsOf('javascript', renamed))).toEqual(hashes(fingerprintsOf('javascript', base)));
  });

  it('a structural change gives different hashes', () => {
    const changed = base.replace('sum += item.price * item.qty * rate;', 'while (sum < 0) { sum -= item.price / rate; }');
    expect(hashes(fingerprintsOf('javascript', changed))).not.toEqual(hashes(fingerprintsOf('javascript', base)));
  });

  it('start_line / end_line cover the window that was hashed', () => {
    const fps = fingerprintsOf('javascript', base);
    const lines = base.split('\n').length;
    for (const f of fps) expect(f.endLine).toBeLessThanOrEqual(lines);
    // a window of FINGERPRINT_WINDOW_TOKENS tokens over this code spans several lines
    expect(fps.some((f) => f.endLine > f.startLine)).toBe(true);
  });

  it('code shorter than one window has no fingerprints', () => {
    expect(fingerprintsOf('javascript', 'const a = 1;\n')).toEqual([]);
  });

  it('the same code in two files gives the same hashes (duplication input)', () => {
    const tree = grammars.parse('javascript', `${base}\n${base.replace('function total', 'function other')}`);
    try {
      const fps = extractFingerprints(tree.rootNode);
      const firstHalf = fps.filter((f) => f.endLine <= base.split('\n').length).map((f) => f.hash);
      const secondHalf = new Set(fps.filter((f) => f.startLine > base.split('\n').length).map((f) => f.hash));
      expect(firstHalf.some((h) => secondHalf.has(h))).toBe(true);
    } finally {
      tree.delete();
    }
  });

  it('fingerprints the real fixtures for every vendored grammar', () => {
    const files = { javascript: 'sample.js', typescript: 'sample.ts', tsx: 'sample.tsx', python: 'sample.py', java: 'sample.java', c_sharp: 'sample.cs', go: 'sample.go', rust: 'sample.rs', sql: 'sample.sql' };
    for (const [lang, file] of Object.entries(files)) {
      expect(fingerprintsOf(lang, read(file)).length, lang).toBeGreaterThan(0);
    }
  });
});
