// EGRS-008 (epic 35 §3 and §6): the phone-home audit's renderer model. The
// confirmation dialog (provider, local vs remote, rough size, the remote
// warning), the Audit tab's claim marks (verified, Unverified, rejected) as in
// the Code Map validation list, the stat strip's last audit result and the
// "AI-resolved" mark on a destination.
import { describe, it, expect } from 'vitest';
import {
  CLAIM_MARKS, claimGroups, auditDialog, sizeText, auditResultText,
} from '../../../src/renderer/lib/egressAuditModel.js';
import { destinationRow, statStrip } from '../../../src/renderer/lib/egressModel.js';

const PREFLIGHT = {
  ok: true,
  providers: [
    { id: 'llm', label: 'Local · Ollama', remote: false },
    { id: 'cli:claude', label: 'Claude Code', remote: true },
  ],
  defaultProvider: 'llm',
  size: { bytes: 8000, tokens: 2000, destinations: 3, sites: 5 },
};

describe('the confirmation dialog', () => {
  it('shows the provider, local and the rough size, without a remote warning for a local provider', () => {
    const d = auditDialog(PREFLIGHT, 'llm');
    expect(d.provider).toMatchObject({ id: 'llm', label: 'Local · Ollama', remote: false });
    expect(d.where).toBe('Local');
    expect(d.size).toBe(sizeText(PREFLIGHT.size));
    expect(d.size).toContain('2.0k tokens');
    expect(d.size).toContain('3 destinations');
    expect(d.remoteWarning).toBeNull();
    expect(d.canRun).toBe(true);
  });
  it('warns that code excerpts leave the machine with a remote provider', () => {
    const d = auditDialog(PREFLIGHT, 'cli:claude');
    expect(d.where).toBe('Remote');
    expect(d.remoteWarning).toMatch(/code excerpts leave this machine/i);
  });
  it('defaults to the local provider and cannot run without one picked', () => {
    expect(auditDialog(PREFLIGHT).provider.id).toBe('llm');
    const none = auditDialog({ ...PREFLIGHT, defaultProvider: null });
    expect(none.provider).toBeNull();
    expect(none.canRun).toBe(false);
  });
});

describe('the Audit tab claims', () => {
  const audit = {
    status: 'ok',
    summaryMd: 'Sentry sends at start-up.',
    claims: [
      { type: 'resolve', destination: 'from UPDATE_URL', host: 'updates.example.com', cite: 'config/default.json:3', path: 'config/default.json', line: 3, statement: 'UPDATE_URL is set here.', verdict: 'verified', reason: 'the literal is at the cited line' },
      { type: 'missed', api: 'fetch', cite: 'src/a.js:2', path: 'src/a.js', line: 2, statement: 'A fetch.', verdict: 'unverified', reason: 'no static evidence' },
      { type: 'judge', destination: 'dynamic', cite: 'src/nope.js:1', statement: 'Invented.', verdict: 'rejected', reason: 'no such file' },
    ],
  };
  it('marks verified with mdi-check-decagram in mint, Unverified with mdi-help-circle-outline muted, rejected struck through', () => {
    expect(CLAIM_MARKS.verified).toMatchObject({ icon: 'mdi-check-decagram', color: 'var(--om-mint)', strike: false });
    expect(CLAIM_MARKS.unverified).toMatchObject({ icon: 'mdi-help-circle-outline', color: 'var(--om-text-muted)', label: 'Unverified', strike: false });
    expect(CLAIM_MARKS.rejected.strike).toBe(true);
  });
  it('lists verified claims, then unverified ones separately, then rejected ones', () => {
    const g = claimGroups(audit);
    expect(g.map((x) => x.k)).toEqual(['verified', 'unverified', 'rejected']);
    expect(g[0].rows[0]).toMatchObject({ cite: 'config/default.json:3', mark: CLAIM_MARKS.verified, openable: true });
    expect(g[1].rows[0]).toMatchObject({ cite: 'src/a.js:2', mark: CLAIM_MARKS.unverified });
    expect(g[2].rows[0]).toMatchObject({ cite: 'src/nope.js:1', mark: CLAIM_MARKS.rejected, openable: false });
    expect(claimGroups(null)).toEqual([]);
  });
  it('summarises the result for the stat strip', () => {
    expect(auditResultText({ status: 'ok', verified: 1, unverified: 1, rejected: 1 })).toBe('1 verified · 1 unverified · 1 rejected');
    expect(auditResultText({ status: 'failed' })).toBe('failed');
    expect(auditResultText(null)).toBe('');
  });
});

describe('the stat strip and destinations', () => {
  it('shows the last audit date and result', () => {
    const s = statStrip({ destinations: 1, callSites: 1, phoneHomeFlags: 0, telemetrySdks: 0, dynamicCount: 0, lastAudit: { createdAt: Date.UTC(2026, 10, 20) / 1000, status: 'ok', verified: 2, unverified: 1, rejected: 0 } });
    const a = s.find((c) => c.k === 'lastAudit');
    expect(a.v).toBe('2026-11-20');
    expect(a.result).toBe('2 verified · 1 unverified · 0 rejected');
    expect(a.tip).toContain('2 verified');
  });
  it('shows an AI-resolved host only from a verified claim', () => {
    const base = { destinationKey: 'from UPDATE_URL', host: null, envNames: ['UPDATE_URL'], capabilities: ['update'], runsWhen: ['startup'], confidence: 'likely' };
    expect(destinationRow(base).resolved).toBeNull();
    const r = destinationRow({ ...base, aiResolved: { host: 'updates.example.com', cite: 'config/default.json:3', auditId: 1 } });
    expect(r.resolved).toEqual({ host: 'updates.example.com', cite: 'config/default.json:3', label: 'AI-resolved' });
    expect(r.name).toEqual(destinationRow(base).name);
  });
});
