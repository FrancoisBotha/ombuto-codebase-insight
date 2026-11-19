// GUARD-005: IPC handlers for the guard settings (actions, deny-list of terms
// and paths, "Keep full sent text"), the guard_log list and detail ("What was
// sent", FR-074), an answer's guard_log id, and the renderer's answer to a
// guard decision. Pure of Electron; guard_log is read from a real temp
// insight.db.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createGuardHandlers } from '../../../../../src/main/ai/guard/guardIpc.js';
import { createGuardSettingsStore } from '../../../../../src/main/settings/guardSettingsStore.js';
import { insertGuardLog } from '../../../../../src/main/ai/guard/guardLog.js';
import { insertAnswer } from '../../../../../src/main/ai/answerStore.js';
import { makeTempDb, seedCommit, COMMIT_A } from '../../queries/seedInsightDb.js';
import { memoryStore } from './guardedSendHarness.js';

function logRow(overrides = {}) {
  return {
    createdAt: 1_700_000_000,
    provider: 'openrouter',
    model: 'vendor/model-test',
    requestKind: 'ask',
    payloadSha256: 'a'.repeat(64),
    payloadBytes: 1234,
    findings: [],
    action: 'sent',
    sentText: null,
    ...overrides,
  };
}

function setup({ db = null, decisions } = {}) {
  const store = memoryStore();
  const guardSettings = createGuardSettingsStore({ store });
  const readDb = (fn) => (db ? fn(db) : null);
  const handlers = createGuardHandlers({ guardSettings, readDb, ...(decisions ? { decisions } : {}) });
  return { handlers, guardSettings, store };
}

describe('guard settings IPC (GUARD-005)', () => {
  it('returns the actions, deny-list and "Keep full sent text" with their defaults', () => {
    const { handlers } = setup();
    expect(handlers.getGuardSettings()).toEqual({
      actions: { secrets: 'redact', pii: 'warn', denyList: 'block' },
      denyTerms: [],
      denyPaths: [],
      keepFullSentText: false,
    });
  });

  it('saves actions, terms, paths and "Keep full sent text" together', () => {
    const { handlers, guardSettings } = setup();
    const r = handlers.setGuardSettings({
      actions: { pii: 'redact' },
      denyTerms: [' Project Falcon ', 'falcon'],
      denyPaths: ['secrets\\', 'config/prod.yml'],
      keepFullSentText: true,
    });
    expect(r.ok).toBe(true);
    expect(r.settings).toEqual({
      actions: { secrets: 'redact', pii: 'redact', denyList: 'block' },
      denyTerms: ['Project Falcon', 'falcon'],
      denyPaths: guardSettings.getDenyPaths(),
      keepFullSentText: true,
    });
    expect(guardSettings.getActions().pii).toBe('redact');
    expect(guardSettings.getDenyTerms()).toContain('Project Falcon');
    expect(guardSettings.getDenyPaths().length).toBe(2);
    expect(guardSettings.getKeepFullSentText()).toBe(true);
  });

  it('validates everything first and saves nothing when any part is invalid', () => {
    const { handlers, guardSettings } = setup();
    for (const bad of [
      null,
      'x',
      { actions: { pii: 'shout' } },
      { actions: { nope: 'warn' } },
      { actions: { pii: 'redact' }, denyTerms: 'falcon' },
      { actions: { pii: 'redact' }, denyPaths: [1] },
      { actions: { pii: 'redact' }, keepFullSentText: 'yes' },
      { denyTerms: ['x'.repeat(5000)] },
    ]) {
      expect(handlers.setGuardSettings(bad), JSON.stringify(bad)?.slice(0, 60)).toMatchObject({ ok: false, code: 'bad_request', message: expect.any(String) });
    }
    expect(guardSettings.getGuardSettings()).toEqual({
      actions: { secrets: 'redact', pii: 'warn', denyList: 'block' },
      denyTerms: [],
      denyPaths: [],
      keepFullSentText: false,
    });
  });
});

describe('guard_log IPC (GUARD-005, FR-074)', () => {
  let t;
  beforeEach(() => {
    t = makeTempDb();
    seedCommit(t.db, { commitSha: COMMIT_A, files: [{ path: 'src/a.js', content: 'x\n' }] });
  });
  afterEach(() => t.cleanup());

  it('lists entries newest first, paged, without sent_text', () => {
    const ids = [];
    for (let i = 0; i < 5; i += 1) {
      ids.push(
        insertGuardLog(
          t.db,
          logRow({
            createdAt: 1_700_000_000 + i,
            action: i === 4 ? 'redacted' : 'sent',
            findings: i === 4 ? [{ tier: 'secret', rule: 'aws-access-key-id', action: 'redact', span: { start: 1, end: 5 }, message: 1 }] : [],
            sentText: i === 4 ? '[{"role":"user","content":"kept"}]' : null,
          }),
        ),
      );
    }
    const { handlers } = setup({ db: t.db });
    const page1 = handlers.listGuardLog({ limit: 2 });
    expect(page1).toMatchObject({ total: 5, offset: 0, limit: 2, hasMore: true });
    expect(page1.entries.map((e) => e.id)).toEqual([ids[4], ids[3]]);
    expect(page1.entries[0]).toMatchObject({
      id: ids[4],
      createdAt: 1_700_000_004,
      provider: 'openrouter',
      model: 'vendor/model-test',
      requestKind: 'ask',
      payloadSha256: 'a'.repeat(64),
      payloadBytes: 1234,
      action: 'redacted',
      findingCount: 1,
      findingsByTier: { secret: 1, pii: 0, denyList: 0 },
      hasSentText: true,
      answerId: null,
    });
    expect(page1.entries[0]).not.toHaveProperty('sentText');
    const page3 = handlers.listGuardLog({ offset: 4, limit: 2 });
    expect(page3.entries.map((e) => e.id)).toEqual([ids[0]]);
    expect(page3.hasMore).toBe(false);
    // Defaults and clamping.
    expect(handlers.listGuardLog().limit).toBeGreaterThan(0);
    expect(handlers.listGuardLog({ limit: 1e9 }).limit).toBeLessThanOrEqual(200);
    expect(handlers.listGuardLog({ offset: -3, limit: 'x' }).offset).toBe(0);
  });

  it('fetches one entry with its findings and sent_text when kept', () => {
    const findings = [{ tier: 'pii', rule: 'email', action: 'warn', span: { start: 3, end: 9 }, message: 1 }];
    const kept = insertGuardLog(t.db, logRow({ action: 'warned_sent', findings, sentText: 'the exact text' }));
    const notKept = insertGuardLog(t.db, logRow({ action: 'sent' }));
    const { handlers } = setup({ db: t.db });
    expect(handlers.getGuardLogEntry(kept)).toMatchObject({ id: kept, action: 'warned_sent', findings, sentText: 'the exact text', hasSentText: true });
    expect(handlers.getGuardLogEntry(notKept)).toMatchObject({ id: notKept, findings: [], sentText: null, hasSentText: false });
    expect(handlers.getGuardLogEntry(999_999)).toBeNull();
    expect(handlers.getGuardLogEntry('1; DROP TABLE x')).toBeNull();
  });

  it('links answers and log entries both ways', () => {
    const logId = insertGuardLog(t.db, logRow());
    const answerId = insertAnswer(t.db, {
      commitSha: COMMIT_A,
      question: 'q',
      answerMd: 'a',
      provider: 'openrouter',
      model: 'vendor/model-test',
      createdAt: 1_700_000_010,
      guardLogId: logId,
      citations: [],
    });
    const local = insertAnswer(t.db, { commitSha: COMMIT_A, question: 'q', answerMd: 'a', provider: 'embedded', model: 'm', createdAt: 1, citations: [] });
    const { handlers } = setup({ db: t.db });
    expect(handlers.guardLogIdForAnswer(answerId)).toBe(logId);
    expect(handlers.guardLogIdForAnswer(local)).toBeNull();
    expect(handlers.guardLogIdForAnswer(123_456)).toBeNull();
    expect(handlers.guardLogIdForAnswer('nope')).toBeNull();
    expect(handlers.getGuardLogEntry(logId).answerId).toBe(answerId);
    expect(handlers.listGuardLog().entries[0].answerId).toBe(answerId);
  });

  it('returns null without an open repo or database', () => {
    const { handlers } = setup({ db: null });
    expect(handlers.listGuardLog()).toBeNull();
    expect(handlers.getGuardLogEntry(1)).toBeNull();
    expect(handlers.guardLogIdForAnswer(1)).toBeNull();
  });
});

describe('guard decision answers (GUARD-005)', () => {
  it('forwards the window, request id and choice to the decision broker', () => {
    const decisions = { respond: vi.fn(() => true) };
    const { handlers } = setup({ decisions });
    const sender = { id: 7 };
    expect(handlers.respondGuardDecision(sender, 'guard-1', 'send_redacted')).toBe(true);
    expect(decisions.respond).toHaveBeenCalledWith(sender, 'guard-1', 'send_redacted');
  });

  it('is false without a broker', () => {
    const { handlers } = setup();
    expect(handlers.respondGuardDecision({ id: 1 }, 'guard-1', 'cancel')).toBe(false);
  });
});
