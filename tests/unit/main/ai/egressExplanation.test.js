// EGRS-007 (epic 35 §3 "Explain a destination", FR-198): the egress
// explanation kind on the existing explanation flow. The prompt carries each
// call site's code (±15 lines), the destination evidence and when it runs, and
// asks for the service, why the code calls it, the data sent and the trigger.
// It lives in the prompt registry (editable, epic 25), goes through the
// outbound guard for a remote provider, and is cached per commit and
// destination in ai_explanation (target_kind 'egress').
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import { createExplanationService, EXPLANATION_REQUEST_KINDS, TARGET_KINDS } from '../../../../src/main/ai/explanations.js';
import { createExplanationHandlers, EXPLANATION_KINDS } from '../../../../src/main/ai/explanationIpc.js';
import { getPrompt, composePrompt, PART_KINDS } from '../../../../src/main/ai/prompts/promptRegistry.js';
import { parseEgressExplanation, EGRESS_EXPLAIN_SECTIONS } from '../../../../src/shared/egress/explainSections.js';
import { createGenerationStream } from '../../../../src/main/ai/providers/provider.js';
import { createGuardedSend } from '../../../../src/main/ai/guard/guardedSend.js';
import { makeTempDb, seedCommit, fakeBlobSha, COMMIT_A } from '../queries/seedInsightDb.js';
import { remoteSetup, guardLogRows } from './guard/guardedSendHarness.js';

const NOW = 1_800_000_000;
const KEY = 'o1.ingest.sentry.io';

// src/sentry.js: 60 lines; Sentry.init on line 30, os.hostname() on line 26.
const SENTRY_JS = Array.from({ length: 60 }, (_, i) => {
  const n = i + 1;
  if (n === 26) return 'const machine = os.hostname();';
  if (n === 30) return "Sentry.init({ dsn: 'https://o1.ingest.sentry.io/1', release: appVersion, serverName: machine });";
  return `// line ${n}`;
}).join('\n');

// A fixture provider reply with the four sections.
const FIXTURE_REPLY = [
  '### Service',
  'Sentry error tracking, at o1.ingest.sentry.io.',
  '',
  '### Why the code calls it',
  'To report crashes and errors from the app.',
  '',
  '### Data sent',
  'The `release` (appVersion) and `serverName` (machine, from os.hostname()).',
  '',
  '### What triggers it',
  'App start-up: Sentry.init runs at the top level of src/sentry.js, reached from the Electron main entry point.',
].join('\n');

function stubProvider(replies, { provider = 'embedded', model = 'qwen-test' } = {}) {
  const calls = [];
  const list = Array.isArray(replies) ? replies : [replies];
  return {
    calls,
    describe: () => ({ provider, model, badge: 'Local · Embedded' }),
    generate({ messages }) {
      calls.push({ messages: structuredClone(messages) });
      const reply = list[Math.min(calls.length - 1, list.length - 1)];
      return createGenerationStream(async (push) => {
        push(reply);
        return { provider, model, text: reply, cancelled: false };
      });
    },
  };
}

const promptOf = (call) => call.messages.map((m) => m.content).join('\n');
const explanationRows = (db) => db.prepare('SELECT * FROM ai_explanation ORDER BY id').all();

function seedEgress(db, commitSha = COMMIT_A) {
  seedCommit(db, { commitSha, files: [{ path: 'src/sentry.js', content: SENTRY_JS }, { path: 'src/main.js', content: "import './sentry.js';\n" }] });
  const blob = fakeBlobSha(`${commitSha}:src/sentry.js`);
  db.prepare(
    `INSERT INTO metric_egress_destination (commit_sha, destination_key, host, service_label, capabilities, site_count, runs_when,
       has_identity_reads, is_local, installed_unseen, package, confidence) VALUES (?, ?, ?, 'Sentry', '["telemetry"]', 1, '["startup"]', 1, 0, 0, '@sentry/node', 'confirmed')`,
  ).run(commitSha, KEY, KEY);
  db.prepare(
    `INSERT INTO metric_egress_site (commit_sha, path, line, symbol_id, capability, package, api, destination_key, destination_source,
       env_name, confidence, runs_when, entry_ids, identity_reads)
     VALUES (?, 'src/sentry.js', 30, NULL, 'telemetry', '@sentry/node', 'Sentry.init', ?, 'literal', NULL, 'confirmed', 'startup', '["main:src/main.js"]', '["os.hostname"]')`,
  ).run(commitSha, KEY);
  db.prepare("INSERT INTO raw_egress_literal (blob_sha, line, kind, value, host, is_local) VALUES (?, 30, 'url', 'https://o1.ingest.sentry.io/1', ?, 0)").run(blob, KEY);
  db.prepare(
    `INSERT INTO metric_entry_point (commit_sha, entry_id, kind, rule, label, path, line, symbol_id, source, reach_files)
     VALUES (?, 'main:src/main.js', 'main', 'electron_main', 'Electron main', 'src/main.js', 1, NULL, 'raw_entry_point', 2)`,
  ).run(commitSha);
}

describe('egress explanation: kind and schema', () => {
  it('adds the egress kind to the explanation flow with request kind explain', () => {
    expect(TARGET_KINDS.EGRESS).toBe('egress');
    expect(EXPLANATION_REQUEST_KINDS.egress).toBe('explain');
    expect(EXPLANATION_KINDS).toContain('egress');
  });

  it('documents egress in the ai_explanation target_kind comment in Schema.ddl', () => {
    const ddl = fs.readFileSync(new URL('../../../../docs/Data Model/Schema.ddl', import.meta.url), 'utf8');
    const block = ddl.slice(ddl.indexOf('CREATE TABLE ai_explanation'), ddl.indexOf(');', ddl.indexOf('CREATE TABLE ai_explanation')));
    expect(block).toMatch(/target_kind[^\n]*--[^\n]*\begress\b/);
  });
});

describe('egress explanation: prompt registry', () => {
  it('registers explain.egress in the explain flow with editable wording and a locked four-section format', () => {
    const p = getPrompt('explain.egress');
    expect(p).not.toBeNull();
    expect(p.flow).toBe('explain');
    expect(p.viewOnly).toBe(false);
    expect(p.usedBy).toContain('External Service Calls');
    const ask = p.parts.find((x) => x.key === 'ask');
    expect(ask.kind).toBe(PART_KINDS.EDITABLE);
    const format = p.parts.find((x) => x.key === 'format');
    expect(format.kind).toBe(PART_KINDS.LOCKED);
    for (const s of EGRESS_EXPLAIN_SECTIONS) expect(format.text).toContain(s.heading);
  });

  it('uses an override of the editable ask part', () => {
    const msgs = composePrompt('explain.egress', { facts: 'f', snippets: [] }, { overrides: { 'explain.egress': { ask: { text: 'CUSTOM ASK' } } } });
    expect(msgs.map((m) => m.content).join('\n')).toContain('CUSTOM ASK');
  });
});

describe('egress explanation: service', () => {
  let t;
  let db;
  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
    seedEgress(db);
  });
  afterEach(() => t.cleanup());

  const service = (provider, extra = {}) => createExplanationService({ db, commitSha: COMMIT_A, getProvider: () => provider, now: () => NOW, ...extra });

  it('prompts with each call site ±15 lines, the destination evidence and when it runs, and asks for the four answers', async () => {
    const p = stubProvider(FIXTURE_REPLY);
    await service(p).explainEgress(KEY);
    expect(p.calls).toHaveLength(1);
    const prompt = promptOf(p.calls[0]);
    // ±15 lines around line 30: 15..45
    expect(prompt).toContain('src/sentry.js lines 15-45');
    expect(prompt).toContain('// line 15');
    expect(prompt).toContain('// line 45');
    expect(prompt).not.toContain('// line 14\n');
    expect(prompt).not.toContain('// line 46');
    expect(prompt).toContain('Sentry.init({');
    expect(prompt).toContain('const machine = os.hostname();');
    // destination evidence
    expect(prompt).toContain(KEY);
    expect(prompt).toContain('Sentry');
    expect(prompt).toMatch(/literal[^\n]*src\/sentry\.js:30/);
    expect(prompt).toContain('https://o1.ingest.sentry.io/1');
    expect(prompt).toContain('os.hostname');
    // when it runs
    expect(prompt).toMatch(/start-?up/i);
    expect(prompt).toContain('Electron main');
    // the four asks
    expect(prompt).toMatch(/service/i);
    expect(prompt).toMatch(/why the code calls it/i);
    expect(prompt).toMatch(/data[^\n]*sent/i);
    expect(prompt).toMatch(/fields or variables/i);
    expect(prompt).toMatch(/trigger/i);
  });

  it('returns the four fields from a fixture provider reply and stores the answer with kind egress', async () => {
    const r = await service(stubProvider(FIXTURE_REPLY)).explainEgress(KEY);
    expect(r).toMatchObject({ targetKind: 'egress', targetRef: KEY, cached: false, commitSha: COMMIT_A });
    expect(r.sections).toEqual({
      service: 'Sentry error tracking, at o1.ingest.sentry.io.',
      purpose: 'To report crashes and errors from the app.',
      data: 'The `release` (appVersion) and `serverName` (machine, from os.hostname()).',
      trigger: 'App start-up: Sentry.init runs at the top level of src/sentry.js, reached from the Electron main entry point.',
    });
    const [row] = explanationRows(db);
    expect(row).toMatchObject({ commit_sha: COMMIT_A, target_kind: 'egress', target_ref: KEY });
    expect(parseEgressExplanation(row.body_md)).toEqual(r.sections);
  });

  it('returns the cached answer on a second Explain on the same commit without a provider call', async () => {
    const p = stubProvider([FIXTURE_REPLY, 'a different answer']);
    const s = service(p);
    const first = await s.explainEgress(KEY);
    const second = await s.explainEgress(KEY);
    expect(p.calls).toHaveLength(1);
    expect(second).toMatchObject({ cached: true, id: first.id, bodyMd: first.bodyMd });
    expect(second.sections).toEqual(first.sections);
    expect(explanationRows(db)).toHaveLength(1);
  });

  it('caches per commit and per destination', async () => {
    const other = 'c'.repeat(40);
    seedEgress(db, other);
    const p = stubProvider(FIXTURE_REPLY);
    await service(p).explainEgress(KEY);
    await createExplanationService({ db, commitSha: other, getProvider: () => p, now: () => NOW }).explainEgress(KEY);
    expect(p.calls).toHaveLength(2);
  });

  it('refuses an unknown destination without an AI request', async () => {
    const p = stubProvider(FIXTURE_REPLY);
    await expect(service(p).explainEgress('nowhere.example')).rejects.toMatchObject({ code: 'not_found' });
    await expect(service(p).explainEgress('  ')).rejects.toMatchObject({ code: 'bad_request' });
    expect(p.calls).toHaveLength(0);
  });

  it('asks for the provider with request kind explain', async () => {
    const kinds = [];
    const p = stubProvider(FIXTURE_REPLY);
    await createExplanationService({ db, commitSha: COMMIT_A, now: () => NOW, getProvider: (k) => { kinds.push(k); return p; } }).explainEgress(KEY);
    expect(kinds).toEqual(['explain']);
  });

  it('sends a remote request through the outbound guard, logs it and links the stored row', async () => {
    const env = remoteSetup({ reply: FIXTURE_REPLY });
    const guarded = createGuardedSend({ providerSettings: env.providerSettings, keyStore: env.keyStore, guardSettings: env.guardSettings, fetch: env.fetch, now: () => NOW });
    const s = createExplanationService({ db, commitSha: COMMIT_A, now: () => NOW, getProvider: (k) => guarded.providerFor({ db, requestKind: k }) });
    const r = await s.explainEgress(KEY);
    const logs = guardLogRows(db);
    expect(logs.map((l) => l.request_kind)).toEqual(['explain']);
    expect(r.guardLogId).toBe(logs[0].id);
    expect(explanationRows(db)[0].guard_log_id).toBe(logs[0].id);
    expect(r.sections.service).toContain('Sentry');
    const again = await s.explainEgress(KEY);
    expect(again.cached).toBe(true);
    expect(env.requests).toHaveLength(1);
    expect(guardLogRows(db)).toHaveLength(1);
  });

  it('refuses a remote provider that is not the guarded wrapper', async () => {
    const p = { ...stubProvider('x'), describe: () => ({ provider: 'openrouter', model: 'm', remote: true }) };
    await expect(service(p).explainEgress(KEY)).rejects.toThrow(/guard/i);
  });
});

describe('egress explanation: IPC', () => {
  let t;
  beforeEach(() => {
    t = makeTempDb();
    seedEgress(t.db);
  });
  afterEach(() => t.cleanup());

  const handlers = (provider) =>
    createExplanationHandlers({
      currentRepo: () => ({ repoId: 'r', path: t.repoPath, headSha: COMMIT_A }),
      openDb: () => ({ prepare: (...a) => t.db.prepare(...a), transaction: (fn) => t.db.transaction(fn), close: () => {}, open: true }),
      resolveProvider: () => ({ ok: true, provider }),
      settings: { getModuleSummaries: () => false, setModuleSummaries: () => false },
      moduleSummaries: { regenerateModuleSummary: vi.fn(), countModulesToSummarise: vi.fn() },
    });

  it('generates an egress explanation with its four sections, then reads it back from the cache', async () => {
    const p = stubProvider(FIXTURE_REPLY);
    const h = handlers(p);
    const r = await h.generateExplanation({}, { kind: 'egress', target: KEY });
    expect(r.ok).toBe(true);
    expect(r.explanation).toMatchObject({ kind: 'egress', target: KEY, cached: false });
    expect(Object.keys(r.explanation.sections)).toEqual(['service', 'purpose', 'data', 'trigger']);
    const again = await h.generateExplanation({}, { kind: 'egress', target: KEY });
    expect(again.explanation.cached).toBe(true);
    expect(p.calls).toHaveLength(1);
    const got = await h.getExplanation({ kind: 'egress', target: KEY });
    expect(got.explanation.sections).toEqual(r.explanation.sections);
  });

  it('refuses an empty destination key', async () => {
    const r = await handlers(stubProvider('x')).generateExplanation({}, { kind: 'egress', target: '' });
    expect(r).toMatchObject({ ok: false, code: 'bad_request' });
  });
});
