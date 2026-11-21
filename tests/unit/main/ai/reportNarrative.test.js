// SHARE-006 (FR-154): the AI narrative for the Share Report. A fixed graph
// (buildPrompt → guard → generate → validate → store) writes 3–5 sentences
// from the serialised report model only, stored per commit and section set in
// ai_report_narrative. Run with a fake provider: the local and the remote
// (guarded, request kind 'summary') paths, validation with one retry, reuse,
// regenerate, cancel and no provider.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { SCHEMA_VERSION } from '../../../../src/shared/db/insightDb.js';
import { buildReportModel } from '../../../../src/main/report/reportModel.js';
import { createReportHandlers } from '../../../../src/main/report/reportIpc.js';
import { createReportSettingsStore } from '../../../../src/main/report/reportSettingsStore.js';
import { REPORT_SECTION_KEYS } from '../../../../src/shared/report/reportSections.js';
import { IPC } from '../../../../src/shared/ipcChannels.js';
import {
  runNarrative,
  NARRATIVE_NODES,
  NARRATIVE_REQUEST_KIND,
  promptModel,
  checkNarrative,
} from '../../../../src/main/ai/reportNarrativeGraph.js';
import { narrativeSectionsKey, getNarrative, saveNarrative } from '../../../../src/main/ai/reportNarrativeStore.js';
import { createReportNarrativeHandlers, NARRATIVE_NO_PROVIDER } from '../../../../src/main/ai/reportNarrativeIpc.js';
import { createGuardedSend } from '../../../../src/main/ai/guard/guardedSend.js';
import { fakeProvider } from './helpFakeProvider.js';
import { remoteSetup, guardLogRows } from './guard/guardedSendHarness.js';
import { buildReportFixture, CURRENT, CANARY_SOURCE, CANARY_SECRET } from '../report/reportFixture.js';

const ROOT = path.resolve(import.meta.dirname, '../../../..');
const ALL = [...REPORT_SECTION_KEYS];
const promptOf = (call) => call.messages.map((m) => m.content).join('\n');

/** A narrative that names only facts from the model. */
function goodReply(model) {
  const h = model.sections.health;
  const top = model.sections.hotspots?.hotspots?.[0]?.path ?? 'the code';
  return `The repository has a health score of ${h.score}. The main hotspot is ${top}. Work on it first to reduce risk.`;
}

describe('Schema.ddl: ai_report_narrative (SHARE-006)', () => {
  let fx;
  afterEach(() => fx?.cleanup());

  it('has the table with its columns, primary key (commit_sha, sections_key) and guard_log reference', async () => {
    fx = await buildReportFixture();
    const cols = fx.db.prepare('PRAGMA table_info(ai_report_narrative)').all();
    expect(cols.map((c) => c.name)).toEqual(['commit_sha', 'sections_key', 'provider', 'model', 'text', 'guard_log_id', 'created_at']);
    const pk = cols.filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk).map((c) => c.name);
    expect(pk).toEqual(['commit_sha', 'sections_key']);
    expect(cols.find((c) => c.name === 'guard_log_id').notnull).toBe(0);
    const fks = fx.db.prepare('PRAGMA foreign_key_list(ai_report_narrative)').all().map((f) => f.table).sort();
    expect(fks).toEqual(['guard_log', 'raw_snapshot']);
  });

  it('bumps SCHEMA_VERSION for the table', () => {
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(25);
    const src = fs.readFileSync(path.join(ROOT, 'src/shared/db/insightDb.js'), 'utf8');
    expect(src).toMatch(/25: .*AI narrative.*SHARE-006/);
  });
});

describe('ai/reportNarrativeStore', () => {
  let fx;
  afterEach(() => fx?.cleanup());

  it('keys a section set by its sections (without the narrative itself) and the names option', () => {
    const a = narrativeSectionsKey(['summary', 'health', 'narrative'], false);
    expect(a).toBe(narrativeSectionsKey(['health', 'summary'], false));
    expect(a).not.toBe(narrativeSectionsKey(['summary', 'health'], true));
    expect(a).not.toBe(narrativeSectionsKey(['summary'], false));
    expect(a).toMatch(/^[0-9a-f]{64}$/);
  });

  it('saves one narrative per (commit, sections key), replacing on save', async () => {
    fx = await buildReportFixture();
    const key = narrativeSectionsKey(['summary'], false);
    saveNarrative(fx.db, { commitSha: CURRENT, sectionsKey: key, provider: 'embedded', model: 'm1', text: 'First.', createdAt: 10 });
    saveNarrative(fx.db, { commitSha: CURRENT, sectionsKey: key, provider: 'ollama', model: 'm2', text: 'Second.', createdAt: 20 });
    expect(getNarrative(fx.db, CURRENT, key)).toEqual({
      commitSha: CURRENT,
      sectionsKey: key,
      provider: 'ollama',
      model: 'm2',
      text: 'Second.',
      guardLogId: null,
      createdAt: 20,
    });
    expect(fx.db.prepare('SELECT COUNT(*) AS n FROM ai_report_narrative').get().n).toBe(1);
    expect(getNarrative(fx.db, CURRENT, narrativeSectionsKey(['health'], false))).toBeNull();
  });
});

describe('ai/reportNarrativeGraph', () => {
  let fx;
  let model;
  beforeEach(async () => {
    fx = await buildReportFixture();
    model = buildReportModel(fx.db, CURRENT, { sections: ALL, repoName: 'fixture-repo' });
  });
  afterEach(() => fx?.cleanup());

  const run = (extra = {}) =>
    runNarrative({ db: fx.db, model, now: () => 1_800_000_000, ...extra });

  it('declares the fixed nodes and request kind summary', () => {
    expect(NARRATIVE_NODES).toEqual(['buildPrompt', 'guard', 'generate', 'validate', 'store']);
    expect(NARRATIVE_REQUEST_KIND).toBe('summary');
  });

  it('runs the nodes in order with the local provider, streams tokens and stores the narrative', async () => {
    const provider = fakeProvider([goodReply(model)]);
    const requested = [];
    const events = [];
    const out = await run({ getProvider: (kind) => (requested.push(kind), provider), onEvent: (e) => events.push(e) });
    expect(out.status).toBe('done');
    expect(requested).toEqual(['summary']);
    expect(events.filter((e) => e.type === 'node').map((e) => e.node)).toEqual(NARRATIVE_NODES);
    expect(events.filter((e) => e.type === 'token').map((e) => e.token).join('')).toBe(goodReply(model));
    expect(out.narrative).toMatchObject({ text: goodReply(model), provider: 'embedded', model: 'qwen-3b', guardLogId: null, createdAt: 1_800_000_000 });
    const key = narrativeSectionsKey(model.options.sections, false);
    expect(out.narrative.sectionsKey).toBe(key);
    expect(getNarrative(fx.db, CURRENT, key).text).toBe(goodReply(model));
  });

  it('prompts with the serialised report model only: no code, no secret values, no deselected sections', async () => {
    const provider = fakeProvider([goodReply(model)]);
    await run({ getProvider: () => provider });
    const prompt = promptOf(provider.calls[0]);
    expect(prompt).toContain(JSON.stringify(promptModel(model)));
    expect(prompt).toContain('src/app.js');
    expect(prompt).not.toContain(CANARY_SOURCE);
    expect(prompt).not.toContain(CANARY_SECRET);
    const masked = fx.db.prepare('SELECT masked_preview FROM metric_secret_finding').pluck().get();
    expect(prompt).not.toContain(masked);
    expect(provider.calls[0].messages[0].role).toBe('system');
    expect(provider.calls[0].messages[0].content).toMatch(/3.5 sentences/);

    const narrow = buildReportModel(fx.db, CURRENT, { sections: ['summary', 'health'] });
    const p2 = fakeProvider([`The health score is ${narrow.sections.health.score}.`]);
    const out = await runNarrative({ db: fx.db, model: narrow, getProvider: () => p2 });
    expect(out.status).toBe('done');
    const prompt2 = promptOf(p2.calls[0]);
    expect(prompt2).not.toContain('lodash');
    expect(prompt2).not.toContain('config/app.env');
    expect(Object.keys(promptModel(narrow).sections)).toEqual(['summary', 'health']);
  });

  it('validate rejects a narrative naming a file not in the model and retries once', async () => {
    const provider = fakeProvider(['The worst file is src/invented/ghost.js. It needs work.', goodReply(model)]);
    const events = [];
    const out = await run({ getProvider: () => provider, onEvent: (e) => events.push(e) });
    expect(out.status).toBe('done');
    expect(provider.calls).toHaveLength(2);
    expect(out.attempts).toBe(2);
    expect(events.some((e) => e.type === 'retry' && e.attempt === 2)).toBe(true);
    expect(promptOf(provider.calls[1])).toContain('src/invented/ghost.js');
    expect(out.narrative.text).toBe(goodReply(model));
  });

  it('validate rejects a narrative with a number not in the model and retries once', async () => {
    const provider = fakeProvider(['There are 987654 open risks.', goodReply(model)]);
    const out = await run({ getProvider: () => provider });
    expect(out.status).toBe('done');
    expect(provider.calls).toHaveLength(2);
  });

  it('after the one retry, a still-invalid narrative fails and nothing is stored', async () => {
    const provider = fakeProvider(['See lib/nowhere.py.', 'Still 4242424 problems.', goodReply(model)]);
    const out = await run({ getProvider: () => provider });
    expect(provider.calls).toHaveLength(2);
    expect(out.status).toBe('error');
    expect(out.error.code).toBe('narrative_invalid');
    expect(fx.db.prepare('SELECT COUNT(*) AS n FROM ai_report_narrative').get().n).toBe(0);
  });

  it('checkNarrative accepts paths, package names and numbers from the model (and rounded shares)', () => {
    const data = promptModel(model);
    expect(checkNarrative(goodReply(model), data)).toEqual({ ok: true, unknownFiles: [], unknownNumbers: [] });
    const bad = checkNarrative('Fix src/zzz.ts and the 31337 smells.', data);
    expect(bad.ok).toBe(false);
    expect(bad.unknownFiles).toEqual(['src/zzz.ts']);
    expect(bad.unknownNumbers).toEqual(['31337']);
    expect(checkNarrative('The score is out of 100, and/or improving.', data).ok).toBe(true);
  });

  it('cancel stops generation and stores nothing', async () => {
    const controller = new AbortController();
    const provider = fakeProvider(['x'], { slow: true });
    let first;
    const seen = new Promise((r) => (first = r));
    const running = run({ getProvider: () => provider, signal: controller.signal, onEvent: (e) => e.type === 'token' && first() });
    await seen;
    controller.abort();
    const out = await running;
    expect(out.status).toBe('cancelled');
    expect(fx.db.prepare('SELECT COUNT(*) AS n FROM ai_report_narrative').get().n).toBe(0);
  });

  it('fails with no-provider when there is none', async () => {
    const out = await run({ getProvider: () => null });
    expect(out).toMatchObject({ status: 'error', error: { code: 'no-provider' } });
  });

  it('refuses a remote provider that does not go through the guard, before any request', async () => {
    const provider = fakeProvider([goodReply(model)], { provider: 'openrouter', remote: true });
    const out = await run({ getProvider: () => provider });
    expect(out.error.code).toBe('guard_required');
    expect(provider.calls).toHaveLength(0);
  });

  it('a remote provider goes through guardedSend with request kind summary, and the guard_log id is stored', async () => {
    const env = remoteSetup({ provider: 'openrouter', reply: goodReply(model) });
    const guarded = createGuardedSend({ providerSettings: env.providerSettings, keyStore: env.keyStore, guardSettings: env.guardSettings, fetch: env.fetch, now: () => 1_800_000_000 });
    const out = await run({ getProvider: (requestKind) => guarded.providerFor({ db: fx.db, requestKind }) });
    expect(out.status).toBe('done');
    const rows = guardLogRows(fx.db);
    expect(rows).toHaveLength(1);
    expect(rows[0].request_kind).toBe('summary');
    expect(out.narrative.guardLogId).toBe(rows[0].id);
    expect(getNarrative(fx.db, CURRENT, out.narrative.sectionsKey).guardLogId).toBe(rows[0].id);
    const sent = JSON.stringify(env.requests);
    expect(sent).toContain('src/app.js');
    expect(sent).not.toContain(CANARY_SOURCE);
    expect(sent).not.toContain(CANARY_SECRET);
  });
});

describe('ai/reportNarrativeIpc (report:narrative get / generate / cancel / events)', () => {
  let fx;
  afterEach(() => fx?.cleanup());

  const REPO = { repoId: 'repo-1', path: '/repos/fixture', headSha: CURRENT, name: 'fixture-repo' };

  function sender(id = 1) {
    const sent = [];
    return { id, sent, send: (channel, payload) => sent.push({ channel, payload }), isDestroyed: () => false, once: () => {} };
  }

  async function setup({ provider = fakeProvider(), status = { ok: true, remote: false } } = {}) {
    fx = await buildReportFixture();
    const db = fx.db;
    const noClose = new Proxy(db, { get: (t, p) => (p === 'close' ? () => {} : Reflect.get(t, p, t)) });
    const reportSettings = createReportSettingsStore({ store: { data: {}, get: (k, d) => d, set: () => {} } });
    let narrativeHandlers = null;
    const reportHandlers = createReportHandlers({
      query: (fn) => fn(db, REPO),
      currentRepo: () => REPO,
      reportSettings,
      narrative: (dbx, repo, settings) => narrativeHandlers.forModel(dbx, repo, settings),
    });
    const resolved = [];
    narrativeHandlers = createReportNarrativeHandlers({
      currentRepo: () => REPO,
      openDb: () => noClose,
      buildModel: (options) => reportHandlers.model(options),
      resolveProvider: (opts) => (resolved.push(opts.requestKind), status.ok ? { ok: true, provider } : { ok: false, code: 'model_not_downloaded', message: 'x' }),
      providerStatus: () => status,
      defer: (fn) => fn(),
      now: () => 1_800_000_000,
    });
    return { h: narrativeHandlers, reportHandlers, provider, resolved };
  }

  const done = (s) =>
    new Promise((resolve) => {
      const t = setInterval(() => {
        const end = s.sent.find((m) => ['done', 'error', 'cancelled'].includes(m.payload.type));
        if (end) {
          clearInterval(t);
          resolve(end.payload);
        }
      }, 5);
    });

  const OPTS = { sections: ['summary', 'health', 'hotspots', 'narrative'] };

  it('get() says not generated, generate() streams events and stores it, then get() and the model reuse it', async () => {
    const replies = [];
    const p = fakeProvider(replies);
    const t = await setup({ provider: p });
    const reply = goodReply(t.reportHandlers.model(OPTS));
    replies.push(reply);
    const before = await t.h.get(OPTS);
    expect(before).toMatchObject({ ok: true, state: 'not-generated', narrative: null });
    expect(t.reportHandlers.model(OPTS).sections.narrative).toMatchObject({ available: false, state: 'not-generated' });

    const s = sender();
    const started = t.h.generate(s, OPTS);
    expect(started).toMatchObject({ ok: true, requestId: expect.any(String) });
    const end = await done(s);
    expect(end.type).toBe('done');
    expect(s.sent.every((m) => m.channel === IPC.REPORT_NARRATIVE_EVENT && m.payload.requestId === started.requestId)).toBe(true);
    expect(s.sent.some((m) => m.payload.type === 'token')).toBe(true);
    expect(end.narrative.text).toBe(reply);
    expect(t.resolved).toEqual(['summary']);

    const after = await t.h.get(OPTS);
    expect(after).toMatchObject({ ok: true, state: 'ready', narrative: { text: reply, provider: 'embedded', model: 'qwen-3b' } });
    const n = t.reportHandlers.model(OPTS).sections.narrative;
    expect(n).toMatchObject({ available: true, aiWritten: true, text: reply, provider: 'embedded', model: 'qwen-3b', state: 'ready' });

    // Exporting again (generate without regenerate) reuses it: no new model call.
    const again = t.h.generate(sender(2), OPTS);
    expect(again).toMatchObject({ ok: true, reused: true, narrative: { text: reply } });
    expect(p.calls).toHaveLength(1);
  });

  it('a different section set or names option is a different narrative', async () => {
    const t = await setup();
    const key = narrativeSectionsKey(['summary', 'health', 'hotspots'], false);
    saveNarrative(fx.db, { commitSha: CURRENT, sectionsKey: key, provider: 'embedded', model: 'm', text: 'Stored.', createdAt: 1 });
    expect((await t.h.get(OPTS)).state).toBe('ready');
    expect((await t.h.get({ ...OPTS, includeNames: true })).state).toBe('not-generated');
    expect((await t.h.get({ sections: ['summary', 'narrative'] })).state).toBe('not-generated');
  });

  it('regenerate replaces the stored narrative', async () => {
    const replies = [];
    const t2 = await setup({ provider: fakeProvider(replies) });
    const model = t2.reportHandlers.model(OPTS);
    const key = narrativeSectionsKey(model.options.sections, false);
    const fresh = `Fresh: the health score is ${model.sections.health.score}.`;
    replies.push(fresh);
    saveNarrative(fx.db, { commitSha: CURRENT, sectionsKey: key, provider: 'embedded', model: 'old', text: 'Old text.', createdAt: 1 });
    const s = sender();
    const started = t2.h.generate(s, { ...OPTS, regenerate: true });
    expect(started.ok).toBe(true);
    expect(started.reused).toBeUndefined();
    const end = await done(s);
    expect(end.type).toBe('done');
    expect(getNarrative(fx.db, CURRENT, key).text).toBe(fresh);
    expect(fx.db.prepare('SELECT COUNT(*) AS n FROM ai_report_narrative').get().n).toBe(1);
    expect(t2.reportHandlers.model(OPTS).sections.narrative.text).toBe(fresh);
  });

  it('cancel(requestId) stops the run; only the starting window can cancel; nothing is stored', async () => {
    const t = await setup({ provider: fakeProvider(['x'], { slow: true }) });
    const s = sender(7);
    const started = t.h.generate(s, OPTS);
    await new Promise((r) => {
      const i = setInterval(() => s.sent.some((m) => m.payload.type === 'token') && (clearInterval(i), r()), 5);
    });
    expect(t.h.cancel(sender(8), started.requestId)).toBe(false);
    expect(t.h.cancel(s, started.requestId)).toBe(true);
    const end = await done(s);
    expect(end.type).toBe('cancelled');
    expect(fx.db.prepare('SELECT COUNT(*) AS n FROM ai_report_narrative').get().n).toBe(0);
    expect((await t.h.get(OPTS)).state).toBe('not-generated');
  });

  it('with no provider configured, generate resolves { ok: false, code: "no-provider" } and the model marks the section unavailable with the reason', async () => {
    const t = await setup({ status: { ok: false, code: 'no_model', message: 'none' } });
    const out = t.h.generate(sender(), OPTS);
    expect(out).toMatchObject({ ok: false, code: 'no-provider', message: NARRATIVE_NO_PROVIDER });
    expect(t.resolved).toEqual([]);
    const got = await t.h.get(OPTS);
    expect(got).toMatchObject({ ok: true, state: 'unavailable', code: 'no-provider', reason: NARRATIVE_NO_PROVIDER });
    const n = t.reportHandlers.model(OPTS).sections.narrative;
    expect(n).toMatchObject({ available: false, state: 'unavailable', code: 'no-provider', reason: NARRATIVE_NO_PROVIDER, text: null });
  });

  it('rejects malformed options', async () => {
    const t = await setup();
    expect(t.h.generate(sender(), { sections: 'summary' })).toMatchObject({ ok: false, code: 'bad_request' });
    expect(t.h.generate(sender(), { regenerate: 'yes' })).toMatchObject({ ok: false, code: 'bad_request' });
    expect(await t.h.get('x')).toMatchObject({ ok: false, code: 'bad_request' });
  });
});

describe('report model narrative section (SHARE-006)', () => {
  let fx;
  afterEach(() => fx?.cleanup());

  it('shows a stored narrative as an available, AI-written section', async () => {
    fx = await buildReportFixture();
    const m = buildReportModel(fx.db, CURRENT, {
      sections: ALL,
      narrative: { state: 'ready', narrative: { text: 'All good.', provider: 'ollama', model: 'qwen', createdAt: 5, guardLogId: null } },
    });
    expect(m.sections.narrative).toMatchObject({ available: true, reason: null, aiWritten: true, text: 'All good.', provider: 'ollama', model: 'qwen', createdAt: 5, guarded: false });
    expect(m.availability.find((a) => a.key === 'narrative').available).toBe(true);
  });

  it('shows the reason when the narrative is unavailable', async () => {
    fx = await buildReportFixture();
    const m = buildReportModel(fx.db, CURRENT, { sections: ALL, narrative: { state: 'unavailable', code: 'no-provider', reason: 'No provider.' } });
    expect(m.sections.narrative).toMatchObject({ available: false, reason: 'No provider.', code: 'no-provider', text: null });
  });
});

describe('report:narrative channels and bridge (SHARE-006)', () => {
  it('defines the channels and documents them in the ipcChannels header', () => {
    expect(IPC.REPORT_NARRATIVE_GET).toBe('report:narrative:get');
    expect(IPC.REPORT_NARRATIVE_GENERATE).toBe('report:narrative:generate');
    expect(IPC.REPORT_NARRATIVE_CANCEL).toBe('report:narrative:cancel');
    expect(IPC.REPORT_NARRATIVE_EVENT).toBe('report:narrative:event');
    const text = fs.readFileSync(path.join(ROOT, 'src/shared/ipcChannels.js'), 'utf8');
    const header = text.slice(0, text.indexOf('export const IPC'));
    for (const k of ['REPORT_NARRATIVE_GET', 'REPORT_NARRATIVE_GENERATE', 'REPORT_NARRATIVE_CANCEL', 'REPORT_NARRATIVE_EVENT']) {
      expect(header).toMatch(new RegExp(`^//\\s+${k}\\b`, 'm'));
    }
    const preload = fs.readFileSync(path.join(ROOT, 'src/preload/preload.cjs'), 'utf8');
    expect(preload).toContain("REPORT_NARRATIVE_GET: 'report:narrative:get'");
    expect(preload).toContain("REPORT_NARRATIVE_EVENT: 'report:narrative:event'");
    expect(preload).toMatch(/narrative:\s*\{[\s\S]*IPC\.REPORT_NARRATIVE_GENERATE[\s\S]*IPC\.REPORT_NARRATIVE_CANCEL[\s\S]*IPC\.REPORT_NARRATIVE_EVENT/);
  });
});
