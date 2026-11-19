// GUARD-008 (epic 11 FR-074): view-model for the "What was sent" Settings
// section and the Ask screen's "What was sent" link. Pure functions only.
import { describe, it, expect } from 'vitest';
import {
  providerLabel, kindLabel, formatBytes, formatLogTime, actionInfo, findingCounts,
  guardLogRows, guardLogEmpty, guardLogDetail, answerGuardLogId, NOT_KEPT_NOTE,
} from '../../../src/renderer/lib/guardLogModel.js';

const at = (y, mo, d, h, mi) => Math.floor(new Date(y, mo - 1, d, h, mi).getTime() / 1000);

const entry = (over = {}) => ({
  id: 1, createdAt: at(2026, 11, 19, 9, 5), provider: 'openrouter', model: 'anthropic/claude-sonnet-5.5',
  requestKind: 'ask', payloadSha256: 'ab'.repeat(32), payloadBytes: 2048, action: 'redacted',
  findingCount: 3, findingsByTier: { secret: 2, pii: 1, denyList: 0 }, hasSentText: false, answerId: 7, ...over,
});

describe('guardLogModel formatting', () => {
  it('labels providers, request kinds and sizes', () => {
    expect(providerLabel('openrouter')).toBe('OpenRouter');
    expect(providerLabel('anthropic')).toBe('Anthropic');
    expect(providerLabel('openai')).toBe('OpenAI');
    expect(providerLabel('ollama')).toBe('Ollama (remote)');
    expect(providerLabel('somethingelse')).toBe('somethingelse');
    expect(kindLabel('ask')).toBe('Ask');
    expect(kindLabel('explain')).toBe('Explain');
    expect(kindLabel('summary')).toBe('Summary');
    expect(formatBytes(812)).toBe('812 B');
    expect(formatBytes(2048)).toBe('2.0 KB');
    expect(formatBytes(3 * 1024 * 1024 + 400 * 1024)).toBe('3.4 MB');
    expect(formatBytes(null)).toBe('—');
  });

  it('formats unix-second timestamps as local date and time', () => {
    expect(formatLogTime(at(2026, 11, 19, 9, 5))).toBe('2026-11-19 09:05');
    expect(formatLogTime(undefined)).toBe('—');
  });

  it('gives every guard_log action a label and tone', () => {
    expect(actionInfo('sent')).toEqual({ label: 'Sent', tone: 'green' });
    expect(actionInfo('redacted')).toEqual({ label: 'Redacted', tone: 'blue' });
    expect(actionInfo('warned_sent')).toEqual({ label: 'Warned · sent', tone: 'yellow' });
    expect(actionInfo('blocked')).toEqual({ label: 'Blocked', tone: 'red' });
    expect(actionInfo('cancelled').tone).toBe('neutral');
    expect(actionInfo('failed').tone).toBe('red');
    expect(actionInfo('failed_closed').label).toBe('Failed closed');
    expect(actionInfo('bypassed').tone).toBe('orange');
    expect(actionInfo('weird')).toEqual({ label: 'weird', tone: 'neutral' });
  });

  it('summarises finding counts per tier, skipping empty tiers', () => {
    expect(findingCounts({ secret: 2, pii: 1, denyList: 0 })).toEqual({
      total: 3, text: '2 secret · 1 PII',
      items: [{ tier: 'secret', label: 'secret', n: 2 }, { tier: 'pii', label: 'PII', n: 1 }],
    });
    expect(findingCounts({ secret: 0, pii: 0, denyList: 4 }).text).toBe('4 deny-list');
    expect(findingCounts({ secret: 0, pii: 0, denyList: 0 })).toEqual({ total: 0, text: 'None', items: [] });
    expect(findingCounts(undefined).text).toBe('None');
  });
});

describe('guardLogRows (AC1: table newest first)', () => {
  it('builds one row per entry with time, provider, model, kind, bytes, action and finding counts', () => {
    const [row] = guardLogRows({ entries: [entry()] });
    expect(row).toMatchObject({
      id: 1, time: '2026-11-19 09:05', provider: 'OpenRouter', model: 'anthropic/claude-sonnet-5.5', kind: 'Ask',
      bytes: '2.0 KB', action: 'Redacted', actionTone: 'blue', findings: '2 secret · 1 PII', selected: false,
    });
  });

  it('orders entries newest first regardless of input order, ties by id', () => {
    const rows = guardLogRows({
      entries: [
        entry({ id: 1, createdAt: 100 }),
        entry({ id: 3, createdAt: 300 }),
        entry({ id: 2, createdAt: 300 }),
      ],
    });
    expect(rows.map((r) => r.id)).toEqual([3, 2, 1]);
  });

  it('marks the selected row and shows a dash for a missing model', () => {
    const rows = guardLogRows({ entries: [entry({ id: 4, model: null }), entry({ id: 5 })] }, 4);
    expect(rows.find((r) => r.id === 4)).toMatchObject({ selected: true, model: '—' });
    expect(rows.find((r) => r.id === 5).selected).toBe(false);
  });

  it('returns no rows for a missing page', () => {
    expect(guardLogRows(null)).toEqual([]);
  });
});

describe('guardLogEmpty (AC4)', () => {
  it('is true when no remote requests have been logged', () => {
    expect(guardLogEmpty({ total: 0, entries: [] })).toBe(true);
    expect(guardLogEmpty(null)).toBe(true);
    expect(guardLogEmpty({ total: 1, entries: [entry()] })).toBe(false);
  });
});

describe('guardLogDetail (AC2: the detail card)', () => {
  const findings = [
    { tier: 'secret', rule: 'aws-access-key', action: 'redact', span: { start: 10, end: 30 }, message: 'AWS access key' },
    { tier: 'pii', rule: 'email', action: 'warn', span: { start: 40, end: 52 }, message: 'Email address' },
  ];

  it('shows the payload hash and each finding with its rule and action', () => {
    const d = guardLogDetail(entry({ findings, sentText: null }));
    expect(d.hash).toBe('ab'.repeat(32));
    expect(d.findings).toEqual([
      expect.objectContaining({ tier: 'Secret', rule: 'aws-access-key', action: 'Redacted', span: 'chars 10–30', message: 'AWS access key' }),
      expect.objectContaining({ tier: 'PII', rule: 'email', action: 'Warned', span: 'chars 40–52', message: 'Email address' }),
    ]);
    expect(d.noFindings).toBe(false);
  });

  it('carries the exact sent text when it was kept', () => {
    const d = guardLogDetail(entry({ findings: [], sentText: 'exact payload\n[REDACTED:secret]', hasSentText: true }));
    expect(d.hasSentText).toBe(true);
    expect(d.sentText).toBe('exact payload\n[REDACTED:secret]');
    expect(d.note).toBe('');
    expect(d.noFindings).toBe(true);
  });

  it('says the full text was not kept when it was not', () => {
    const d = guardLogDetail(entry({ findings, sentText: null }));
    expect(d.hasSentText).toBe(false);
    expect(d.sentText).toBe('');
    expect(d.note).toBe(NOT_KEPT_NOTE);
    expect(NOT_KEPT_NOTE).toMatch(/full (sent )?text was not kept/i);
  });

  it('is null for a missing entry', () => {
    expect(guardLogDetail(null)).toBeNull();
  });
});

describe('answerGuardLogId (AC3: link remote answers only)', () => {
  it('returns the log id of a finished remote answer', () => {
    expect(answerGuardLogId({ kind: 'ai', status: 'done', guardLogId: 12 })).toBe(12);
  });

  it('returns null for local answers, unfinished answers and other messages', () => {
    expect(answerGuardLogId({ kind: 'ai', status: 'done', guardLogId: null })).toBeNull();
    expect(answerGuardLogId({ kind: 'ai', status: 'done' })).toBeNull();
    expect(answerGuardLogId({ kind: 'ai', status: 'streaming', guardLogId: 12 })).toBeNull();
    expect(answerGuardLogId({ kind: 'user', guardLogId: 12 })).toBeNull();
    expect(answerGuardLogId({ kind: 'ai', status: 'done', guardLogId: 0 })).toBeNull();
    expect(answerGuardLogId(null)).toBeNull();
  });
});
