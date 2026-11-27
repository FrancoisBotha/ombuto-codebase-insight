// XLAP-011 (epic 41 §3.4): the performance/query-in-loop rule (N+1).
//
// AC1  fires only for a resolved ORM query call inside a Loop over a
//      collection, in a function reached from a request entry point;
// AC2  silent for literal / range loops, jobs, migrations, seeds and loops
//      that already batch (includes, preload, select_related,
//      prefetch_related, $in, IN lists);
// AC3  positive, negative, ambiguous (no finding) and regression fixtures
//      for the JS family, Python and Ruby (tests/fixtures/antipatterns/
//      query-in-loop/; a line marked FIRES gives exactly one finding, every
//      other line none);
// AC4  the harness run is recorded and the rule stays in audit.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureGrammarsLoaded } from '../../../src/worker/parse/grammarLoader.js';
import { loadAntipatternCatalogue, MODELS_DIR, RULES_DIR } from '../../../src/shared/antipatterns/catalogue.js';
import { matchBlob } from '../../../src/shared/antipatterns/engine.js';
import { computeAntipatternFindings } from '../../../src/worker/transform/antipatternFindings.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const FIXTURES = path.join(ROOT, 'tests/fixtures/antipatterns/query-in-loop');
const RUN_RECORD = path.join(ROOT, 'scripts/antipatterns/labels/runs/performance-query-in-loop.json');
const RULE_ID = 'performance/query-in-loop';

const LANGUAGE_BY_EXT = { '.js': 'javascript', '.ts': 'typescript', '.py': 'python', '.rb': 'ruby' };

// The fixture app's ActiveRecord models (epic 31's answer, as Extract files would give it).
const RAILS_MODELS = { User: 'app/models/user.rb', Post: 'app/models/post.rb', Comment: 'app/models/comment.rb', Order: 'app/models/order.rb' };
const RUBY_OPTIONS = Object.freeze({ resolveModel: (specifier) => RAILS_MODELS[specifier.replace(/^::/, '')] ?? null });

let catalogue;
let grammars;
const trees = [];

beforeAll(async () => {
  catalogue = loadAntipatternCatalogue();
  grammars = await ensureGrammarsLoaded();
});

afterAll(() => {
  for (const t of trees.splice(0)) t.delete();
});

function findingsIn(language, text, options = undefined) {
  const tree = grammars.parse(language, text);
  trees.push(tree);
  return matchBlob({ tree, language, path: `app/sample.${language}`, text, catalogue, options }).filter((r) => r.rule_id === RULE_ID);
}

function runFixture(file) {
  const text = fs.readFileSync(path.join(FIXTURES, file), 'utf8').replace(/\r\n/g, '\n');
  const language = LANGUAGE_BY_EXT[path.extname(file)];
  const rows = findingsIn(language, text, language === 'ruby' ? RUBY_OPTIONS : undefined);
  const expected = text
    .split('\n')
    .map((line, i) => (/(?:\/\/|#)\s*FIRES\b/.test(line) ? i + 1 : null))
    .filter((n) => n !== null);
  return { rows, lines: rows.map((r) => r.start_line).sort((a, b) => a - b), expected };
}

const fixtureFiles = () => fs.readdirSync(FIXTURES).filter((f) => LANGUAGE_BY_EXT[path.extname(f)]).sort();

describe('the rule in the shipped catalogue', () => {
  it('is a resolved-only Call rule in the performance theme', () => {
    const rule = catalogue.byId.get(RULE_ID);
    expect(rule).toBeTruthy();
    expect(rule).toMatchObject({ theme: 'performance', category: 'performance', concept: 'Call', needs: 'resolved' });
    expect(rule.message).toMatch(/query/i);
    expect(rule.fix).toMatch(/one query|before the loop/i);
  });

  it('is scoped to request entry points and silent in job, migration and seed paths', () => {
    const rule = catalogue.byId.get(RULE_ID);
    expect(rule.reachFrom).toEqual(['http_route']);
    expect(Array.isArray(rule.silentPaths)).toBe(true);
  });

  it('the library models list the §3.4 ORM frameworks', () => {
    const frameworks = (family) => JSON.parse(fs.readFileSync(path.join(MODELS_DIR, `${family}.json`), 'utf8')).ormQueries.map((f) => f.framework);
    expect(frameworks('js')).toEqual(expect.arrayContaining(['Prisma', 'Sequelize', 'TypeORM', 'Mongoose']));
    expect(frameworks('python')).toEqual(expect.arrayContaining(['Django', 'SQLAlchemy']));
    expect(frameworks('ruby')).toEqual(expect.arrayContaining(['ActiveRecord']));
  });

  it('its text hint matches every modelled ORM query call', () => {
    const rule = JSON.parse(fs.readFileSync(path.join(RULES_DIR, 'performance.json'), 'utf8')).rules.find((r) => r.id === RULE_ID);
    const hint = new RegExp(rule.textHint, 'u');
    for (const family of ['js', 'python', 'ruby']) {
      const model = JSON.parse(fs.readFileSync(path.join(MODELS_DIR, `${family}.json`), 'utf8'));
      for (const call of model.ormQueries.flatMap((f) => f.calls)) expect(hint.test(call.replace(/\*/g, '')), `${family}: ${call}`).toBe(true);
    }
  });
});

describe('AC3: fixtures for the JS family, Python and Ruby', () => {
  it('has positive, negative, ambiguous and regression fixtures for every family', () => {
    const files = fixtureFiles();
    for (const kind of ['positive', 'negative', 'ambiguous', 'regression']) {
      for (const ext of ['.js', '.py', '.rb']) expect(files, `${kind}${ext}`).toContain(`${kind}${ext}`);
    }
  });

  it.each(fixtureFiles())('%s: findings exactly on the lines marked FIRES', (file) => {
    const { lines, expected } = runFixture(file);
    if (file.startsWith('positive')) expect(expected.length).toBeGreaterThan(0);
    else expect(expected).toEqual([]);
    expect(lines).toEqual(expected);
  });

  it('a finding has resolved basis and the Call and Loop as evidence (no source text)', () => {
    const { rows } = runFixture('positive.js');
    for (const r of rows) {
      expect(r.basis).toBe('resolved');
      expect(r.evidence.map((e) => e.kind)).toEqual(['Call', 'Loop']);
      expect(JSON.stringify(r.evidence)).not.toContain('conversationId');
    }
  });
});

describe('AC1: fires only for a resolved ORM query inside a loop over a collection', () => {
  it('the same query outside a loop is silent', () => {
    expect(findingsIn('javascript', "import { User } from './models';\nexport async function f(id) { return User.findById(id); }\n")).toEqual([]);
    expect(findingsIn('python', 'from app.models import Book\ndef f(i):\n    return Book.objects.get(pk=i)\n')).toEqual([]);
    expect(findingsIn('ruby', 'def f(i)\n  User.find(i)\nend\n', RUBY_OPTIONS)).toEqual([]);
  });

  it('an unresolved receiver is silent; the same call resolved from an import fires', () => {
    const loop = (head) => `${head}export async function f(items) {\n  for (const it of items) { await User.findOne({ id: it }); }\n}\n`;
    expect(findingsIn('javascript', loop(''))).toEqual([]);
    expect(findingsIn('javascript', loop("import { User } from './models';\n"))).toHaveLength(1);
  });

  it('a Ruby constant fires only when resolveModel says it is an ActiveRecord model', () => {
    const text = 'def f(items)\n  items.each { |i| User.find(i) }\nend\n';
    expect(findingsIn('ruby', text)).toEqual([]);
    expect(findingsIn('ruby', text, { resolveModel: () => null })).toEqual([]);
    expect(findingsIn('ruby', text, RUBY_OPTIONS)).toHaveLength(1);
  });

  it('a call that is not a modelled ORM query is silent', () => {
    expect(findingsIn('javascript', "import { User } from './models';\nexport function f(items) {\n  for (const it of items) { User.describe(it); }\n}\n")).toEqual([]);
  });

  it('a chain of query calls gives one finding', () => {
    const rows = findingsIn('python', 'from app.models import Book\ndef f(xs):\n    for x in xs:\n        Book.objects.filter(a=x).exclude(b=1).first()\n');
    expect(rows).toHaveLength(1);
  });
});

// --- Transform: request reach, jobs, migrations, seeds --------------------------------------------

const REQUEST = { entryId: 'http_route:src/routes.js#list GET /posts', kind: 'http_route', path: 'src/routes.js', symbolId: 1 };
const JOB = { entryId: 'job:app/workers/sync.js#run', kind: 'job', path: 'app/workers/sync.js', symbolId: 2 };
const CLI = { entryId: 'cli_command:bin/cli.js#main', kind: 'cli_command', path: 'bin/cli.js', symbolId: 3 };

function transform(matchOver, { entries = [REQUEST], reached = ['http_route'] } = {}) {
  const m = {
    id: 1,
    path: 'src/posts.js',
    language: 'javascript',
    ruleId: RULE_ID,
    startLine: 10,
    endLine: 10,
    symbolId: 7,
    qualifiedName: 'listPosts',
    evidence: '[{"kind":"Call","callee":"Post.findOne"},{"kind":"Loop","loopKind":"for-of"}]',
    basis: 'resolved',
    anchor: 'a1',
    suppressedInline: 0,
    ...matchOver,
  };
  const used = entries.filter((e) => reached.includes(e.kind));
  return computeAntipatternFindings({
    matches: [m],
    rules: catalogue.byId,
    maturityOf: catalogue.maturityOf,
    entries,
    entryFiles: used.map((e) => ({ entryId: e.entryId, path: m.path, level: 'call', strong: 1 })),
    callEdges: used.map((e) => ({ fromSymbolId: e.symbolId, toSymbolId: 7, resolution: 'import' })),
    symbols: [{ id: 7, parentId: null, kind: 'function' }],
  });
}

describe('AC1: only in a function reached from a request entry point', () => {
  it('a match reached from an HTTP route is a finding', () => {
    const { findings } = transform({});
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ ruleId: RULE_ID, entryPointsReached: 1, reach: 'call', maturity: 'audit', confidence: 'high' });
  });

  it('a match no entry point reaches gives no finding', () => {
    expect(transform({}, { entries: [], reached: [] }).findings).toEqual([]);
    expect(transform({}, { entries: [REQUEST], reached: [] }).findings).toEqual([]);
  });

  it('a match reached only from a job or a CLI command gives no finding (AC2: jobs)', () => {
    expect(transform({}, { entries: [JOB, CLI], reached: ['job', 'cli_command'] }).findings).toEqual([]);
  });

  it('a match reached from a request and a job is a finding, counting every production entry point', () => {
    const { findings } = transform({}, { entries: [REQUEST, JOB], reached: ['http_route', 'job'] });
    expect(findings).toHaveLength(1);
    expect(findings[0].entryPointsReached).toBe(2);
  });

  it('other rules are not limited to request reach', () => {
    const rules = new Map([['logic/toy', { id: 'logic/toy', theme: 'logic', category: 'correctness', severity: 'warning', concept: 'Compare' }]]);
    const { findings } = computeAntipatternFindings({
      matches: [{ id: 1, path: 'src/a.js', language: 'javascript', ruleId: 'logic/toy', startLine: 1, endLine: 1, symbolId: null, qualifiedName: null, evidence: '[]', basis: 'name', anchor: 'x', suppressedInline: 0 }],
      rules,
    });
    expect(findings).toHaveLength(1);
  });
});

describe('AC2: silent in jobs, migrations and seeds by path', () => {
  it.each([
    'app/jobs/sync_job.rb',
    'app/workers/digest_worker.rb',
    'src/jobs/cleanup.js',
    'db/migrate/20240101000000_add_owner.rb',
    'app/migrations/0002_backfill.py',
    'db/seeds.rb',
    'db/seeds/users.rb',
    'prisma/seed.ts',
    'src/seeders/users.js',
  ])('%s gives no finding even when reached from a request', (p) => {
    expect(transform({ path: p }).findings).toEqual([]);
  });

  it.each(['app/controllers/posts_controller.rb', 'src/routes/jobsList.js', 'app/views/seed_banks.py'])('%s is in scope', (p) => {
    expect(transform({ path: p }).findings).toHaveLength(1);
  });
});

// --- AC4: harness run recorded, maturity stays audit ----------------------------------------------

describe('AC4: harness run recorded; maturity stays audit', () => {
  it('maturity.json leaves the rule in audit for every language', () => {
    for (const language of catalogue.languages) expect(catalogue.maturityOf(RULE_ID, language), language).toBe('audit');
  });

  it('the harness run is recorded with counts only, and agrees with maturity.json', () => {
    expect(fs.existsSync(RUN_RECORD)).toBe(true);
    const record = JSON.parse(fs.readFileSync(RUN_RECORD, 'utf8'));
    expect(record).toMatchObject({ rule: RULE_ID, ticket: 'XLAP-011' });
    expect(record.corpus.length).toBeGreaterThan(0);
    for (const repo of record.corpus) {
      expect(typeof repo.repo).toBe('string');
      for (const n of Object.values(repo.findings)) expect(Number.isInteger(n)).toBe(true);
    }
    for (const [language, maturity] of Object.entries(record.maturity)) {
      expect(maturity).toBe('audit');
      expect(catalogue.maturityOf(RULE_ID, language)).toBe(maturity);
    }
    // Ids and counts only: no paths, lines or source text.
    expect(JSON.stringify(record)).not.toMatch(/"(?:path|line|startLine|text|source)"\s*:/);
  });
});
