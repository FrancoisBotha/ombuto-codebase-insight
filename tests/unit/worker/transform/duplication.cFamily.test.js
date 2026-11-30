// C and C++ duplication (CCPP-007, epic 53 FR-261): c and cpp are
// duplication languages (contract.js LANGUAGES) with declarative token rules
// (declarativeTokens.js): #include lines are import tokens; initializer
// lists, enumerator lists, struct / class field lists, typedefs and #define
// constants are declarative unless inside a function body or lambda. A C
// function copied into another file is a verified cluster; C and C++ never
// match each other. Comments count for loc with C syntax (fileMetrics.js).
import { describe, it, expect, beforeAll } from 'vitest';
import { clusterFingerprints } from '../../../../src/worker/transform/duplication.js';
import { declarativeClassifier, DECLARATIVE_NODE_KINDS } from '../../../../src/worker/transform/declarativeTokens.js';
import { LANGUAGES, compatibleLanguages, eligibleFile } from '../../../../src/shared/duplication/contract.js';
import { verifyCandidate } from '../../../../src/worker/transform/verifyDuplication.js';
import { COMMENT_SYNTAX, countLoc } from '../../../../src/worker/transform/fileMetrics.js';
import { loadGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { parseSource } from '../../../../src/worker/parse/extractSymbols.js';

let grammars;
beforeAll(async () => {
  grammars = await loadGrammars({ languages: ['c', 'cpp'] });
});

const parse = (language, text) => {
  const r = parseSource({ language, text, grammars });
  expect(r.status, r.error ?? '').toBe('parsed');
  return r;
};

function rowsOf(files) {
  return files.flatMap(({ path: p, text, language }) => {
    const r = parse(language, text);
    return r.evidenceFingerprints.map((f) => ({ path: p, blobSha: p, language, hash: f.hash,
      algorithmVersion: f.algorithmVersion, startToken: f.startToken, endToken: f.endToken, startLine: f.startLine,
      endLine: f.endLine, tokens: r.duplicationTokens.slice(f.startToken, f.endToken) }));
  });
}

const classesOf = (language, source, text) => {
  const classify = declarativeClassifier(language);
  return parse(language, source).duplicationTokens.filter((t) => t.text === text).map((t) => classify(t.syntaxContext));
};

const cFunction = (name, limit, acc = 'total') => `int ${name}(const int *values, int count, int threshold) {
  int ${acc} = 0;
  int seen = 0;
  for (int i = 0; i < count; i++) {
    if (values[i] > threshold && values[i] < ${limit}) {
      ${acc} += values[i];
      seen++;
    } else if (values[i] == threshold) {
      ${acc} -= 1;
    }
  }
  if (seen == 0) {
    return -1;
  }
  return ${acc} / seen;
}
`;

const cppMethod = (cls) => `#include <vector>
class ${cls} {
 public:
  int score(const std::vector<int> &values, int threshold) const {
    int total = 0;
    for (const int v : values) {
      if (v > threshold) {
        total += v * weight_;
      } else if (v == threshold) {
        total -= weight_;
      }
    }
    auto clamp = [this](int t) { return t > limit_ ? limit_ : t; };
    return clamp(total);
  }

 private:
  int weight_ = 2;
  int limit_ = 100;
};
`;

describe('duplication contract', () => {
  it('lists c and cpp as duplication languages', () => {
    expect(LANGUAGES).toContain('c');
    expect(LANGUAGES).toContain('cpp');
  });

  it('a parsed C or C++ file is eligible; C and C++ are not compared with each other', () => {
    expect(eligibleFile({ path: 'src/a.c', language: 'c', parseStatus: 'parsed' })).toBe(true);
    expect(eligibleFile({ path: 'src/a.cpp', language: 'cpp', parseStatus: 'parsed' })).toBe(true);
    expect(eligibleFile({ path: 'third_party/x/a.c', language: 'c', parseStatus: 'parsed' })).toBe(false);
    expect(compatibleLanguages('c', 'c')).toBe(true);
    expect(compatibleLanguages('cpp', 'cpp')).toBe(true);
    expect(compatibleLanguages('c', 'cpp')).toBe(false);
  });

  it('has a declarative node-kind table for c and cpp', () => {
    expect(DECLARATIVE_NODE_KINDS.c).toBeTruthy();
    expect(DECLARATIVE_NODE_KINDS.cpp).toBeTruthy();
  });

  it('comment lines are not loc in C and C++', () => {
    expect(COMMENT_SYNTAX.c).toBeTruthy();
    expect(COMMENT_SYNTAX.cpp).toBeTruthy();
    expect(countLoc('// a\n/* b\n c */\nint x; // d\n', 'c')).toBe(1);
    expect(countLoc('/// doc\nint f();\n', 'cpp')).toBe(1);
  });
});

describe('declarative tokens', () => {
  it('C: #include is an import; initializers, enums, struct fields, typedefs and #defines are declarative; function bodies are code', () => {
    const source = `#include "a1.h"
#define LIMIT 81
typedef unsigned int u32_t;
enum Color { RED = 71, GREEN };
struct Point { int px; int py; };
static const int table[] = { 61, 62 };
int f(void) { int local = 72; return local + 73; }
`;
    const expected = { '"a1.h"': 'import', LIMIT: 'declarative', u32_t: 'declarative', RED: 'declarative', 71: 'declarative',
      px: 'declarative', 61: 'declarative', 62: 'declarative', 72: null, 73: null };
    for (const [text, cls] of Object.entries(expected)) expect(classesOf('c', source, text)[0], text).toBe(cls);
  });

  it('C++: using-declarations are imports; inline method bodies and lambdas are code', () => {
    const source = `#include <a1>
using std::b1;
enum class E { E1 = 71 };
struct S { int f1 = 72; int m() { return 73; } };
std::vector<int> v = { 74 };
auto l = [](int) { return 75; };
`;
    const expected = { '<a1>': 'import', b1: 'import', E1: 'declarative', 71: 'declarative', f1: 'declarative',
      74: 'declarative', 73: null, 75: null };
    for (const [text, cls] of Object.entries(expected)) expect(classesOf('cpp', source, text)[0], text).toBe(cls);
  });
});

describe('C and C++ duplication through the token pipeline', () => {
  it('a C function copied into another file with a renamed local is one structural cluster', () => {
    const clusters = clusterFingerprints(rowsOf([
      { path: 'src/a.c', language: 'c', text: `#include "a.h"\n\n${cFunction('mean_above', 1000)}` },
      { path: 'src/b.c', language: 'c', text: `#include <stdio.h>\n\n${cFunction('average_over', 1000, 'sum')}` },
    ]));
    expect(clusters).toHaveLength(1);
    expect(clusters[0].instances.map((i) => i.path).sort()).toEqual(['src/a.c', 'src/b.c']);
    expect(clusters[0].evidence.map((e) => e.matchKind)).toEqual(['structural']);
  });

  it('a changed literal is a changed_literal match', () => {
    const clusters = clusterFingerprints(rowsOf([
      { path: 'src/a.c', language: 'c', text: cFunction('mean_above', 1000) },
      { path: 'src/b.c', language: 'c', text: cFunction('mean_above', 2000) },
    ]));
    expect(clusters).toHaveLength(1);
    expect(clusters[0].evidence.map((e) => e.matchKind)).toEqual(['changed_literal']);
  });

  it('a C++ class copied verbatim into another file is one exact cluster', () => {
    const clusters = clusterFingerprints(rowsOf([
      { path: 'src/scorer.cpp', language: 'cpp', text: cppMethod('Scorer') },
      { path: 'src/ranker.cpp', language: 'cpp', text: cppMethod('Ranker') },
    ]));
    expect(clusters).toHaveLength(1);
    expect(clusters[0].evidence.map((e) => e.matchKind)).toEqual(['exact']);
  });

  it('the same table twice in one file is declarative and gives no cluster', () => {
    const table = (name) => `static const struct { const char *key; int code; int flags; } ${name}[] = {
${Array.from({ length: 14 }, (_, i) => `  { "key${i}", ${i * 7}, ${i % 3} },`).join('\n')}
};
`;
    const text = `${table('first')}\nint mid(int x) { return x + 1; }\n\n${table('second')}`;
    expect(clusterFingerprints(rowsOf([{ path: 'src/tables.c', language: 'c', text }]))).toEqual([]);
  });

  it('C and C++ copies of the same code are never verified against each other', () => {
    const c = parse('c', cFunction('f', 1));
    const cpp = parse('cpp', cFunction('f', 1));
    const window = (language, r) => ({ language, algorithmVersion: r.evidenceFingerprints[0].algorithmVersion, startToken: 0,
      endToken: r.duplicationTokens.length, tokens: r.duplicationTokens });
    expect(verifyCandidate(window('c', c), window('c', c)).matchKind).toBe('exact');
    expect(verifyCandidate(window('c', c), window('cpp', cpp)).matchKind).toBe('unavailable');
  });
});
