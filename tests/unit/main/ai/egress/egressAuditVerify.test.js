// EGRS-008 (epic 35 §3 "Verification", FR-198): every audit claim is checked
// against the code and the static inventory; only verified claims change a
// destination.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { parseAuditOutput, verifyClaims, auditResolutions, AUDIT_VERDICTS } from '../../../../../src/main/ai/egress/egressAuditVerify.js';
import { storeEgressAudit, getLatestEgressAudit, applyAuditToDestinations, egressAuditSummary } from '../../../../../src/main/ai/egress/egressAuditStore.js';
import { getEgressDestinations, getEgressStats } from '../../../../../src/main/queries/egressQueries.js';
import { openFixtureDb, COMMIT, FIXTURE_REPLY } from './egressAudit.fixture.js';

let db;
beforeEach(() => {
  db = openFixtureDb();
});
afterEach(() => db.close());

const verdicts = (claims) => claims.map((c) => [c.cite, c.verdict]);

describe('parseAuditOutput', () => {
  it('reads plain JSON, fenced JSON and JSON with prose around it', () => {
    expect(parseAuditOutput(FIXTURE_REPLY)).toMatchObject({ ok: true, json: { claims: expect.any(Array) } });
    expect(parseAuditOutput('```json\n{"summary":"s","claims":[]}\n```')).toEqual({ ok: true, json: { summary: 's', claims: [] } });
    expect(parseAuditOutput('Here it is:\n{"summary":"s","claims":[]}\nDone.')).toEqual({ ok: true, json: { summary: 's', claims: [] } });
  });
  it('fails on no JSON or no claims array', () => {
    expect(parseAuditOutput('no json here').ok).toBe(false);
    expect(parseAuditOutput('{"summary":"s"}').ok).toBe(false);
  });
});

describe('verifyClaims with a fixture reply', () => {
  it('gives each claim verified, unverified or rejected', () => {
    const { json } = parseAuditOutput(FIXTURE_REPLY);
    const claims = verifyClaims(db, COMMIT, json.claims);
    expect(AUDIT_VERDICTS).toEqual(['verified', 'unverified', 'rejected']);
    expect(verdicts(claims)).toEqual([
      ['config/default.json:3', 'verified'],
      ['src/sentry.js:3', 'verified'],
      ['src/api.js:4', 'verified'],
      ['src/api.js:1', 'unverified'],
      ['src/api.js:99', 'rejected'],
      ['src/nope.js:1', 'rejected'],
      ['somewhere in src', 'rejected'],
    ]);
    for (const c of claims) expect(typeof c.reason).toBe('string');
    expect(claims[0]).toMatchObject({ path: 'config/default.json', line: 3, type: 'resolve', host: 'updates.example.com' });
  });

  it('verifies a claim whose line matches an inventory site, and one whose line holds the claimed API', () => {
    const [site, api, unbacked] = verifyClaims(db, COMMIT, [
      { type: 'judge', destination: 'dynamic', cite: 'src/api.js:2', statement: 'user-driven' },
      { type: 'missed', api: 'os.hostname', cite: 'src/sentry.js:4', statement: 'reads the hostname' },
      { type: 'missed', api: 'net.connect', cite: 'src/sentry.js:4', statement: 'a socket' },
    ]);
    expect(site.verdict).toBe('verified');
    expect(api.verdict).toBe('verified');
    expect(unbacked.verdict).toBe('unverified');
  });

  it('rejects a resolve claim that cites a line which does not exist, even with a real literal', () => {
    const [c] = verifyClaims(db, COMMIT, [{ type: 'resolve', destination: 'from UPDATE_URL', host: 'updates.example.com', cite: 'config/default.json:0' }]);
    expect(c.verdict).toBe('rejected');
  });

  it('rejects claims that are not objects or have no citation', () => {
    const claims = verifyClaims(db, COMMIT, ['text', null, { type: 'judge' }]);
    expect(claims.map((c) => c.verdict)).toEqual(['rejected', 'rejected', 'rejected']);
  });
});

describe('only verified claims change a destination', () => {
  it('a verified claim resolves a dynamic destination; an unverified one changes nothing', () => {
    const { json } = parseAuditOutput(FIXTURE_REPLY);
    const claims = verifyClaims(db, COMMIT, json.claims);
    const resolutions = auditResolutions(claims);
    expect([...resolutions.keys()]).toEqual(['from UPDATE_URL']);

    const before = getEgressDestinations(db, COMMIT, []);
    const after = applyAuditToDestinations(before, { id: 7, claims });
    const upd = after.find((r) => r.destinationKey === 'from UPDATE_URL');
    expect(upd.aiResolved).toEqual({ host: 'updates.example.com', cite: 'config/default.json:3', auditId: 7 });
    // The unverified claim about "dynamic" leaves it exactly as the inventory has it.
    const dyn = after.find((r) => r.destinationKey === 'dynamic');
    expect(dyn).toEqual(before.find((r) => r.destinationKey === 'dynamic'));
    expect(dyn.aiResolved).toBeUndefined();
    // The inventory itself is not rewritten.
    expect(getEgressDestinations(db, COMMIT, [])).toEqual(before);
  });

  it('ignores a verified resolve claim for a destination that is not dynamic or from an env var', () => {
    const claims = verifyClaims(db, COMMIT, [{ type: 'resolve', destination: 'o1.ingest.sentry.io', host: 'o1.ingest.sentry.io', cite: 'src/sentry.js:3' }]);
    expect(auditResolutions(claims).size).toBe(0);
  });
});

describe('ai_egress_audit storage', () => {
  it('stores a verified run with claims_json, no raw_output, and reads it back as the latest', () => {
    const res = storeEgressAudit(db, { commitSha: COMMIT, provider: 'llm:ollama', model: 'qwen', rawOutput: FIXTURE_REPLY, guardLogId: null }, { now: () => 5_000 });
    expect(res).toMatchObject({ ok: true, status: 'ok', counts: { verified: 3, unverified: 1, rejected: 3 } });
    const row = db.prepare('SELECT * FROM ai_egress_audit WHERE id = ?').get(res.id);
    expect(row).toMatchObject({ commit_sha: COMMIT, provider: 'llm:ollama', model: 'qwen', created_at: 5, status: 'ok', raw_output: null, guard_log_id: null });
    expect(row.summary_md).toContain('Sentry');
    expect(JSON.parse(row.claims_json).map((c) => c.verdict)).toEqual(['verified', 'verified', 'verified', 'unverified', 'rejected', 'rejected', 'rejected']);
    const latest = getLatestEgressAudit(db, COMMIT);
    expect(latest).toMatchObject({ id: res.id, status: 'ok', counts: { verified: 3, unverified: 1, rejected: 3 } });
    expect(getLatestEgressAudit(db, 'other')).toBeNull();
  });

  it('keeps the raw output only for a failed run', () => {
    const res = storeEgressAudit(db, { commitSha: COMMIT, provider: 'cli:claude', model: 'Claude Code', rawOutput: 'I could not do it.', guardLogId: null }, { now: () => 9_000 });
    expect(res).toMatchObject({ ok: false, status: 'failed', code: 'parse_failed' });
    const row = db.prepare('SELECT * FROM ai_egress_audit WHERE id = ?').get(res.id);
    expect(row).toMatchObject({ status: 'failed', raw_output: 'I could not do it.', claims_json: '[]' });
  });

  it('the stat strip reads the last audit date and result', () => {
    expect(egressAuditSummary(db, COMMIT)).toBeNull();
    storeEgressAudit(db, { commitSha: COMMIT, provider: 'llm:ollama', model: 'qwen', rawOutput: FIXTURE_REPLY }, { now: () => 20_000 });
    const lastAudit = egressAuditSummary(db, COMMIT);
    expect(lastAudit).toMatchObject({ createdAt: 20, status: 'ok', verified: 3, unverified: 1, rejected: 3 });
    expect(getEgressStats(db, COMMIT, [], { lastAudit }).lastAudit).toEqual(lastAudit);
    storeEgressAudit(db, { commitSha: COMMIT, provider: 'cli:claude', model: 'Claude Code', rawOutput: 'nope' }, { now: () => 30_000 });
    expect(egressAuditSummary(db, COMMIT)).toMatchObject({ createdAt: 30, status: 'failed' });
  });
});
