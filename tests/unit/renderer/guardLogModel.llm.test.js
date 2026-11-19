// LCLI-007 (epic 13 data-model note): the "What was sent" view shows the
// 'bypassed' and 'failed_closed' actions and tier = llm findings with
// readable labels.
import { describe, it, expect } from 'vitest';
import { actionInfo, findingCounts, guardLogRows, guardLogDetail, providerLabel } from '../../../src/renderer/lib/guardLogModel.js';

const entry = (over = {}) => ({
  id: 3, createdAt: 1_700_000_000, provider: 'cli:codex', model: 'Codex', requestKind: 'ask',
  payloadSha256: 'a'.repeat(64), payloadBytes: 900, action: 'sent', findingCount: 0,
  findingsByTier: { secret: 0, pii: 0, denyList: 0, llm: 0 }, hasSentText: false, answerId: null, ...over,
});

describe('guardLogModel: bypassed, failed_closed and LLM findings (LCLI-007)', () => {
  it('labels the bypassed and failed_closed actions', () => {
    expect(actionInfo('bypassed')).toMatchObject({ label: 'Bypassed', tone: 'orange' });
    expect(actionInfo('bypassed').title).toMatch(/read the repo directly/i);
    expect(actionInfo('failed_closed')).toMatchObject({ label: 'Failed closed', tone: 'red' });
    expect(actionInfo('failed_closed').title).toMatch(/local-LLM check could not run/i);
    const rows = guardLogRows({ entries: [entry({ id: 1, action: 'bypassed' }), entry({ id: 2, action: 'failed_closed', createdAt: 1_700_000_100 })] });
    expect(rows.map((r) => r.action)).toEqual(['Failed closed', 'Bypassed']);
    expect(rows[0].actionTitle).toMatch(/nothing was sent/i);
    expect(guardLogDetail(entry({ action: 'bypassed' })).actionTitle).toMatch(/read the repo directly/i);
    expect(rows[0].provider).toBe(providerLabel('cli:codex'));
  });

  it('counts LLM findings in the table', () => {
    expect(findingCounts({ secret: 1, pii: 0, denyList: 0, llm: 2 }).text).toBe('1 secret · 2 local-LLM');
    expect(findingCounts({ secret: 1, pii: 0, denyList: 0, llm: 2 }).total).toBe(3);
  });

  it('shows tier = llm findings with readable tier and rule labels', () => {
    const d = guardLogDetail(entry({
      action: 'redacted',
      findings: [
        { tier: 'llm', rule: 'personal_data', action: 'redact', span: { start: 4, end: 12 }, message: 1 },
        { tier: 'llm', rule: 'internal_infrastructure', action: 'warn', span: { start: 20, end: 31 }, message: 1 },
        { tier: 'llm', rule: 'credential', action: 'block', span: { start: 0, end: 3 }, message: 0 },
        { tier: 'secret', rule: 'aws-access-key', action: 'redact', span: { start: 0, end: 20 }, message: 1 },
      ],
    }));
    expect(d.findings.map((f) => f.tier)).toEqual(['Local LLM', 'Local LLM', 'Local LLM', 'Secret']);
    expect(d.findings.map((f) => f.rule)).toEqual(['Personal data', 'Internal infrastructure', 'Credential', 'aws-access-key']);
    expect(d.findings.map((f) => f.action)).toEqual(['Redacted', 'Warned', 'Blocked', 'Redacted']);
  });

  it('labels the other LLM rules too', () => {
    const d = guardLogDetail(entry({ findings: [{ tier: 'llm', rule: 'confidential' }, { tier: 'llm', rule: 'other' }] }));
    expect(d.findings.map((f) => f.rule)).toEqual(['Confidential', 'Other']);
  });
});
