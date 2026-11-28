// AIEXP-001 (epic 12, FR-076/077/078 back end, FR-081, NFR-021): the
// explanation service. Hotspot, commit and recent-activity explanations are
// built from computed facts and snippets of the analysed version, sent through
// a stubbed provider (or the real guarded send path over a stubbed fetch), and
// cached in ai_explanation per commit and target.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  createExplanationService,
  ACTIVITY_WINDOW_DEFAULT,
  EXPLANATION_REQUEST_KINDS,
  SUGGESTION_PREFIX,
} from '../../../../src/main/ai/explanations.js';
import { createGenerationStream } from '../../../../src/main/ai/providers/provider.js';
import { createGuardedSend } from '../../../../src/main/ai/guard/guardedSend.js';
import { makeTempDb, seedCommit, seedHistory, seedSymbol, fakeBlobSha, COMMIT_A } from '../queries/seedInsightDb.js';
import { remoteSetup, guardLogRows } from './guard/guardedSendHarness.js';

const DAY = 86_400;
const ANALYSED_AT = 1_700_000_000; // raw_snapshot.committed_at of COMMIT_A
const NOW = 1_800_000_000;

const INVOICE_JS = [
  '// invoice totals',
  'export function computeTotal(lines, rules) {',
  '  let total = 0;',
  '  for (const l of lines) {',
  '    if (l.taxable && rules.vat) total += l.amount * 1.2;',
  '    else total += l.amount;',
  '  }',
  '  return total;',
  '}',
  '',
  'export function formatInvoice(inv) {',
  '  return `#${inv.id}`;',
  '}',
  '',
].join('\n');

const FILES = [
  { path: 'src/billing/invoice.js', content: INVOICE_JS },
  { path: 'src/util/log.js', content: 'export const log = console.log;\n' },
  { path: 'README.md', content: '# Demo\n' },
];

const C_RECENT = '1'.repeat(40);
const C_RECENT2 = '2'.repeat(40);
const C_OLD = '3'.repeat(40);

/** A stubbed local provider: each generate() call takes the next reply and records its messages. */
function stubProvider(replies, { provider = 'embedded', model = 'qwen-test', remote } = {}) {
  const calls = [];
  const list = Array.isArray(replies) ? replies : [replies];
  return {
    calls,
    describe: () => ({ provider, model, badge: 'Local · Embedded', ...(remote ? { remote: true } : {}) }),
    generate({ messages }) {
      calls.push({ messages: structuredClone(messages) });
      const reply = list[Math.min(calls.length - 1, list.length - 1)];
      return createGenerationStream(async (push) => {
        if (reply instanceof Error) throw reply;
        push(reply);
        return { provider, model, text: reply, cancelled: false };
      });
    },
  };
}

const promptOf = (call) => call.messages.map((m) => m.content).join('\n');

function seedAll(db) {
  seedCommit(db, { commitSha: COMMIT_A, committedAt: ANALYSED_AT, files: FILES });
  const blob = fakeBlobSha(`${COMMIT_A}:src/billing/invoice.js`);
  const computeId = seedSymbol(db, {
    blobSha: blob,
    kind: 'function',
    name: 'computeTotal',
    isExported: true,
    startLine: 2,
    endLine: 9,
    fn: { params: 2, decisionPoints: 3, cognitive: 4 },
  });
  const formatId = seedSymbol(db, { blobSha: blob, kind: 'function', name: 'formatInvoice', startLine: 11, endLine: 13, fn: { params: 1 } });
  const insFn = db.prepare('INSERT INTO metric_function (symbol_id, cyclomatic, cognitive, band) VALUES (?, ?, ?, ?)');
  insFn.run(computeId, 4, 4, 'low');
  insFn.run(formatId, 1, 0, 'low');

  db.prepare(
    `INSERT INTO metric_file (commit_sha, path, module_path, language, loc, function_count, complexity_sum, complexity_max,
       churn_commits, churn_lines, author_count, bus_factor, top_owner_share, todo_count, is_test, has_test)
     VALUES (?, ?, 'src/billing', 'javascript', 12, 2, 5, 4, 17, 342, 3, 1, 0.81, 2, 0, 0)`,
  ).run(COMMIT_A, 'src/billing/invoice.js');

  db.prepare(
    `INSERT INTO report_snapshot (commit_sha, generated_at, health_score, weights_version, file_count, loc, commit_count,
       author_count, active_author_count, languages, test_file_count, source_file_count, untested_file_count)
     VALUES (?, ?, 72.5, 'v1', 3, 14, 3, 3, 2, '{"javascript":13}', 0, 2, 2)`,
  ).run(COMMIT_A, ANALYSED_AT);
  db.prepare(
    `INSERT INTO report_hotspot (commit_sha, rank, path, score, churn_commits, complexity_sum, bus_factor, top_owner_id, reason)
     VALUES (?, 1, 'src/billing/invoice.js', 0.93, 17, 5, 1, NULL, 'Changed in 17 commits with complexity 5; one owner holds 81%.')`,
  ).run(COMMIT_A);

  seedHistory(db, [
    {
      sha: C_RECENT,
      committedAt: ANALYSED_AT - 2 * DAY,
      subject: 'Fix VAT rounding in invoice totals',
      body: 'Totals were off by a cent when VAT applied.\n\nCloses #42.',
      files: [
        { path: 'src/billing/invoice.js', changeType: 'M', added: 12, deleted: 4 },
        { path: 'src/util/log.js', changeType: 'A', added: 1, deleted: 0 },
      ],
    },
    {
      sha: C_RECENT2,
      committedAt: ANALYSED_AT - 5 * DAY,
      subject: 'Document the billing module',
      files: [{ path: 'README.md', changeType: 'M', added: 3, deleted: 1 }],
    },
    {
      sha: C_OLD,
      committedAt: ANALYSED_AT - 40 * DAY,
      subject: 'Ancient refactor of payroll',
      files: [{ path: 'src/payroll/old.js', changeType: 'D', added: 0, deleted: 90 }],
    },
  ]);
  db.prepare('INSERT INTO raw_blame_range (blob_sha, path, start_line, line_count, commit_sha) VALUES (?, ?, ?, ?, ?)').run(
    blob,
    'src/billing/invoice.js',
    4,
    3,
    C_RECENT,
  );
}

const explanationRows = (db) => db.prepare('SELECT * FROM ai_explanation ORDER BY id').all();
const reportSnapshot = (db) => ({
  hotspots: db.prepare('SELECT * FROM report_hotspot ORDER BY rank').all(),
  snapshot: db.prepare('SELECT * FROM report_snapshot').all(),
  files: db.prepare('SELECT * FROM metric_file').all(),
  functions: db.prepare('SELECT * FROM metric_function').all(),
});

const HOTSPOT_REPLY = 'Invoice totals change often because VAT rules keep moving.\n\n💡 Suggestion: Extract the VAT rule into its own function and test it.';

describe('ai/explanations', () => {
  let t;
  let db;
  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
    seedAll(db);
  });
  afterEach(() => t.cleanup());

  const service = (provider, extra = {}) =>
    createExplanationService({ db, commitSha: COMMIT_A, getProvider: () => provider, now: () => NOW, ...extra });

  it('exposes explainHotspot, explainCommit and summariseActivity with the 14d default window', () => {
    const s = service(stubProvider('x'));
    expect(typeof s.explainHotspot).toBe('function');
    expect(typeof s.explainCommit).toBe('function');
    expect(typeof s.summariseActivity).toBe('function');
    expect(ACTIVITY_WINDOW_DEFAULT).toBe('14d');
    expect(EXPLANATION_REQUEST_KINDS).toEqual({ hotspot: 'explain', commit: 'explain', activity: 'summary', egress: 'explain' });
  });

  describe('hotspot', () => {
    it('prompts with the computed metrics, report_hotspot.reason and snippets of the analysed version', async () => {
      const p = stubProvider(HOTSPOT_REPLY);
      const r = await service(p).explainHotspot('src/billing/invoice.js');
      expect(p.calls).toHaveLength(1);
      const prompt = promptOf(p.calls[0]);
      expect(prompt).toContain('src/billing/invoice.js');
      expect(prompt).toContain('Changed in 17 commits with complexity 5; one owner holds 81%.');
      expect(prompt).toMatch(/rank\D*1/i);
      expect(prompt).toMatch(/churn[^\n]*17/i);
      expect(prompt).toMatch(/churn lines[^\n]*342/i);
      expect(prompt).toMatch(/bus factor[^\n]*1/i);
      expect(prompt).toMatch(/complexity sum[^\n]*5/i);
      expect(prompt).toContain('computeTotal');
      expect(prompt).toContain('if (l.taxable && rules.vat) total += l.amount * 1.2;');
      expect(prompt).toContain(SUGGESTION_PREFIX);
      expect(r).toMatchObject({ targetKind: 'hotspot', targetRef: 'src/billing/invoice.js', cached: false, commitSha: COMMIT_A });
      expect(r.bodyMd).toContain('💡');
    });

    it('counts every function symbol of the file, nested ones included, not metric_file.function_count (SCORE-001)', async () => {
      const blob = fakeBlobSha(`${COMMIT_A}:src/billing/invoice.js`);
      const parentId = db.prepare("SELECT id FROM raw_symbol WHERE name = 'computeTotal'").pluck().get();
      const inner = seedSymbol(db, { blobSha: blob, kind: 'function', name: 'roundVat', parentId, startLine: 5, endLine: 5, fn: {} });
      db.prepare('INSERT INTO metric_function (symbol_id, cyclomatic, cognitive, band) VALUES (?, 1, 0, ?)').run(inner, 'low');
      const p = stubProvider(HOTSPOT_REPLY);
      await service(p).explainHotspot('src/billing/invoice.js');
      expect(promptOf(p.calls[0])).toContain('- Functions: 3');
    });

    it('stores the answer with a 💡 suggestion line even when the model leaves the emoji out', async () => {
      const p = stubProvider('It is complex.\n\nSuggestion: split computeTotal.');
      const r = await service(p).explainHotspot('src/billing/invoice.js');
      expect(r.bodyMd).toMatch(/^💡 Suggestion: split computeTotal\.$/m);
      const [row] = explanationRows(db);
      expect(row.body_md).toMatch(/^💡 /m);
    });

    it('adds a 💡 suggestion line when the model gives none', async () => {
      const r = await service(stubProvider('It is complex.')).explainHotspot('src/billing/invoice.js');
      expect(r.bodyMd).toMatch(/^💡 /m);
    });

    it('refuses a path that is not a hotspot of the analysed commit, without an AI request', async () => {
      const p = stubProvider('x');
      await expect(service(p).explainHotspot('src/util/log.js')).rejects.toMatchObject({ code: 'not_found' });
      expect(p.calls).toHaveLength(0);
      expect(explanationRows(db)).toHaveLength(0);
    });
  });

  describe('commit', () => {
    it('prompts with the subject, body and diff stats plus snippets from the analysed version', async () => {
      const p = stubProvider('VAT rounding was fixed.');
      const r = await service(p).explainCommit(C_RECENT);
      const prompt = promptOf(p.calls[0]);
      expect(prompt).toContain('Fix VAT rounding in invoice totals');
      expect(prompt).toContain('Totals were off by a cent when VAT applied.');
      expect(prompt).toMatch(/src\/billing\/invoice\.js[^\n]*\+12[^\n]*-4/);
      expect(prompt).toMatch(/src\/util\/log\.js[^\n]*\+1[^\n]*-0/);
      expect(prompt).toMatch(/2 files?[^\n]*\+13[^\n]*-4/);
      // lines 4-6 are blamed to this commit in the analysed version
      expect(prompt).toContain('if (l.taxable && rules.vat) total += l.amount * 1.2;');
      expect(r).toMatchObject({ targetKind: 'commit', targetRef: C_RECENT, cached: false });
    });

    it('refuses an unknown commit without an AI request', async () => {
      const p = stubProvider('x');
      await expect(service(p).explainCommit('f'.repeat(40))).rejects.toMatchObject({ code: 'not_found' });
      expect(p.calls).toHaveLength(0);
    });
  });

  describe('activity', () => {
    it('covers only the last 14 days of commits and returns the referenced file paths', async () => {
      const p = stubProvider('Billing work dominated: `src/billing/invoice.js` got a VAT fix and README.md was updated.');
      const r = await service(p).summariseActivity();
      const prompt = promptOf(p.calls[0]);
      expect(prompt).toContain('Fix VAT rounding in invoice totals');
      expect(prompt).toContain('Document the billing module');
      expect(prompt).not.toContain('Ancient refactor of payroll');
      expect(prompt).toMatch(/14 days/);
      expect(r).toMatchObject({ targetKind: 'activity', targetRef: '14d', cached: false });
      expect(r.files).toEqual(['src/billing/invoice.js', 'README.md']);
    });

    it('returns the file chips again from a cached summary', async () => {
      const p = stubProvider('Mostly `src/billing/invoice.js`.');
      const s = service(p);
      await s.summariseActivity('14d');
      const again = await s.summariseActivity('14d');
      expect(again.cached).toBe(true);
      expect(again.files).toEqual(['src/billing/invoice.js']);
      expect(p.calls).toHaveLength(1);
    });

    it('accepts another window and refuses a malformed one', async () => {
      const p = stubProvider('Older work too.');
      const r = await service(p).summariseActivity('60d');
      expect(r.targetRef).toBe('60d');
      expect(promptOf(p.calls[0])).toContain('Ancient refactor of payroll');
      await expect(service(p).summariseActivity('two weeks')).rejects.toMatchObject({ code: 'bad_request' });
    });
  });

  describe('storage and caching', () => {
    it('writes ai_explanation with kind, ref, provider, model, created_at and a NULL guard_log_id for local providers', async () => {
      const s = service(stubProvider(HOTSPOT_REPLY, { provider: 'ollama', model: 'qwen2.5-coder:7b' }));
      await s.explainHotspot('src/billing/invoice.js');
      await s.explainCommit(C_RECENT);
      await s.summariseActivity();
      const rows = explanationRows(db);
      expect(rows.map((r) => [r.target_kind, r.target_ref])).toEqual([
        ['hotspot', 'src/billing/invoice.js'],
        ['commit', C_RECENT],
        ['activity', '14d'],
      ]);
      for (const row of rows) {
        expect(row).toMatchObject({ commit_sha: COMMIT_A, provider: 'ollama', model: 'qwen2.5-coder:7b', created_at: NOW, guard_log_id: null });
        expect(row.body_md.length).toBeGreaterThan(0);
      }
    });

    it('returns the cached row for the same commit, kind and ref without a new AI request', async () => {
      const p = stubProvider([HOTSPOT_REPLY, 'second answer\n💡 Suggestion: other']);
      const s = service(p);
      const first = await s.explainHotspot('src/billing/invoice.js');
      const second = await s.explainHotspot('src/billing/invoice.js');
      expect(p.calls).toHaveLength(1);
      expect(second).toMatchObject({ cached: true, id: first.id, bodyMd: first.bodyMd, provider: 'embedded', model: 'qwen-test', createdAt: NOW });
      expect(explanationRows(db)).toHaveLength(1);
    });

    it('regenerate makes a new request and replaces the cached row', async () => {
      const p = stubProvider([HOTSPOT_REPLY, 'Second take.\n💡 Suggestion: add tests.']);
      let clock = NOW;
      const s = service(p, { now: () => clock });
      const first = await s.explainHotspot('src/billing/invoice.js');
      clock = NOW + 60;
      const again = await s.explainHotspot('src/billing/invoice.js', { regenerate: true });
      expect(p.calls).toHaveLength(2);
      expect(again).toMatchObject({ cached: false, createdAt: NOW + 60 });
      expect(again.bodyMd).toContain('Second take.');
      const rows = explanationRows(db);
      expect(rows).toHaveLength(1);
      expect(first.bodyMd).not.toContain('Second take.');
      expect(rows[0]).toMatchObject({ created_at: NOW + 60 });
      expect(rows[0].body_md).toContain('Second take.');
      expect((await s.explainHotspot('src/billing/invoice.js')).bodyMd).toContain('Second take.');
    });

    it('keeps the cached row when a regenerate fails', async () => {
      const p = stubProvider([HOTSPOT_REPLY, new Error('model crashed')]);
      const s = service(p);
      await s.explainHotspot('src/billing/invoice.js');
      await expect(s.explainHotspot('src/billing/invoice.js', { regenerate: true })).rejects.toThrow('model crashed');
      const rows = explanationRows(db);
      expect(rows).toHaveLength(1);
      expect(rows[0].body_md).toContain('VAT rules keep moving');
    });

    it('caches per analysed commit', async () => {
      const other = 'c'.repeat(40);
      seedCommit(db, { commitSha: other, files: FILES });
      const p = stubProvider('Summary.');
      await service(p).summariseActivity();
      await createExplanationService({ db, commitSha: other, getProvider: () => p, now: () => NOW }).summariseActivity();
      expect(p.calls).toHaveLength(2);
    });

    it('asks for the provider with request kind explain (hotspot, commit) or summary (activity)', async () => {
      const kinds = [];
      const p = stubProvider(HOTSPOT_REPLY);
      const s = createExplanationService({
        db,
        commitSha: COMMIT_A,
        now: () => NOW,
        getProvider: (requestKind) => {
          kinds.push(requestKind);
          return p;
        },
      });
      await s.explainHotspot('src/billing/invoice.js');
      await s.explainCommit(C_RECENT);
      await s.summariseActivity();
      expect(kinds).toEqual(['explain', 'explain', 'summary']);
    });

    it('refuses a remote provider that is not the guarded wrapper', async () => {
      const p = stubProvider('x', { provider: 'openrouter', model: 'm', remote: true });
      await expect(service(p).explainHotspot('src/billing/invoice.js')).rejects.toThrow(/guard/i);
      expect(p.calls).toHaveLength(0);
    });

    it('does not modify any computed value (report_hotspot.reason, scores, ranks, metrics)', async () => {
      const before = reportSnapshot(db);
      const s = service(stubProvider('The reason is wrong; score should be 0.\n💡 Suggestion: none'));
      await s.explainHotspot('src/billing/invoice.js');
      await s.explainHotspot('src/billing/invoice.js', { regenerate: true });
      await s.explainCommit(C_RECENT);
      await s.summariseActivity();
      expect(reportSnapshot(db)).toEqual(before);
    });
  });

  describe('remote providers through the guarded send path', () => {
    const guardedEnv = (reply) => {
      const env = remoteSetup({ reply });
      const guarded = createGuardedSend({
        providerSettings: env.providerSettings,
        keyStore: env.keyStore,
        guardSettings: env.guardSettings,
        fetch: env.fetch,
        now: () => NOW,
      });
      const s = createExplanationService({
        db,
        commitSha: COMMIT_A,
        now: () => NOW,
        getProvider: (requestKind) => guarded.providerFor({ db, requestKind }),
      });
      return { ...env, s };
    };

    it('logs explain requests in guard_log and links the stored row to its entry', async () => {
      const env = guardedEnv(HOTSPOT_REPLY);
      const h = await env.s.explainHotspot('src/billing/invoice.js');
      const c = await env.s.explainCommit(C_RECENT);
      const logs = guardLogRows(db);
      expect(logs.map((l) => l.request_kind)).toEqual(['explain', 'explain']);
      expect(h.guardLogId).toBe(logs[0].id);
      expect(c.guardLogId).toBe(logs[1].id);
      const rows = explanationRows(db);
      expect(rows.map((r) => r.guard_log_id)).toEqual([logs[0].id, logs[1].id]);
      expect(rows[0]).toMatchObject({ provider: 'openrouter', model: 'vendor/model-test' });
      expect(env.requests).toHaveLength(2);
    });

    it('logs the activity summary with request kind summary', async () => {
      const env = guardedEnv('Billing fixes in `src/billing/invoice.js`.');
      const r = await env.s.summariseActivity();
      const [log] = guardLogRows(db);
      expect(log.request_kind).toBe('summary');
      expect(r.guardLogId).toBe(log.id);
      expect(explanationRows(db)[0].guard_log_id).toBe(log.id);
    });

    it('a cached explanation makes no new remote request and writes no new guard_log row', async () => {
      const env = guardedEnv(HOTSPOT_REPLY);
      await env.s.explainHotspot('src/billing/invoice.js');
      const again = await env.s.explainHotspot('src/billing/invoice.js');
      expect(again.cached).toBe(true);
      expect(env.requests).toHaveLength(1);
      expect(guardLogRows(db)).toHaveLength(1);
    });

    it('a cancelled guarded request stores nothing', async () => {
      // Direct API with "ask before each request" and no confirm callback → cancelled, nothing sent
      const env = remoteSetup({ provider: 'anthropic', reply: 'x' });
      env.providerSettings.setAskBeforeEachRequest(true);
      const guarded = createGuardedSend({
        providerSettings: env.providerSettings,
        keyStore: env.keyStore,
        guardSettings: env.guardSettings,
        fetch: env.fetch,
        now: () => NOW,
      });
      const s = createExplanationService({ db, commitSha: COMMIT_A, now: () => NOW, getProvider: (k) => guarded.providerFor({ db, requestKind: k }) });
      const r = await s.explainCommit(C_RECENT);
      expect(r.cancelled).toBe(true);
      expect(explanationRows(db)).toHaveLength(0);
      expect(guardLogRows(db)[0]).toMatchObject({ request_kind: 'explain', action: 'cancelled' });
    });
  });
});
