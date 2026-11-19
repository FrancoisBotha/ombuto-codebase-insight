// LCLI-003 — bypass mode through the guarded send path (FR-084). With
// cliBypassGuard on, every request writes exactly one guard_log row with
// provider cli:<name>, action 'bypassed' and the payload hash/bytes, and the
// deterministic guard does not alter the payload. describe() carries the
// bypass flag for the yellow "Guard bypassed" badge. spawn is stubbed.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import crypto from 'node:crypto';
import path from 'node:path';
import { createGuardedSend, GUARD_LOG_ACTIONS, serializePayload } from '../../../../../src/main/ai/guard/guardedSend.js';
import { CLI_PROVIDER_IDS, DEFAULT_CLI_TEMPLATES, DEFAULT_CLI_BYPASS_TEMPLATES } from '../../../../../src/main/ai/providers/cli/cliTemplates.js';
import { makeTempDb } from '../../queries/seedInsightDb.js';
import * as cases from '../../../../fixtures/secrets/secretCases.js';
import { remoteSetup, guardLogRows, drain } from './guardedSendHarness.js';
import { stubSpawn, installedAt } from '../providers/cli/cliStub.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '../../../../..');

const printed = {
  'cli:claude': (text) => JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: text }),
  'cli:codex': (text) => `${text}\n`,
  'cli:gemini': (text) => JSON.stringify({ response: text }),
};

function cliSetup(id, { bypass, guard, runGuard } = {}) {
  const env = remoteSetup({ guard });
  env.providerSettings.setActiveProvider(id);
  if (bypass !== undefined) env.providerSettings.setCliBypassGuard(bypass);
  const stub = stubSpawn((child) => child.finish(printed[id]('OK.')));
  const guarded = createGuardedSend({
    ...env,
    now: () => 1_800_000_000,
    ...(runGuard ? { runGuard } : {}),
    getRepoPath: () => REPO_ROOT,
    cli: { spawn: stub.spawn, findCli: installedAt('/opt/bin/fake-cli'), platform: 'linux', processKill: () => {} },
  });
  return { ...env, ...stub, guarded };
}

const sha256 = (t) => crypto.createHash('sha256').update(t, 'utf8').digest('hex');

describe('GUARD_LOG_ACTIONS', () => {
  it("includes BYPASSED = 'bypassed'", () => {
    expect(GUARD_LOG_ACTIONS.BYPASSED).toBe('bypassed');
  });
});

describe('guardedSend with cliBypassGuard', () => {
  let t;
  beforeEach(() => {
    t = makeTempDb();
  });
  afterEach(() => t.cleanup());

  it.each(CLI_PROVIDER_IDS)('%s: describe() exposes bypass false by default and true when on', (id) => {
    const off = cliSetup(id);
    expect(off.guarded.describe().bypass).toBe(false);
    expect(off.guarded.providerFor({ db: t.db }).describe().bypass).toBe(false);
    const on = cliSetup(id, { bypass: true });
    expect(on.guarded.describe().bypass).toBe(true);
    expect(on.guarded.providerFor({ db: t.db }).describe().bypass).toBe(true);
  });

  it.each(CLI_PROVIDER_IDS)('%s: each bypassed request writes one guard_log row with action bypassed and the payload hash/bytes', async (id) => {
    const { guarded, cliCalls } = cliSetup(id, { bypass: true });
    const provider = guarded.providerFor({ db: t.db });
    const messages = [{ role: 'user', content: 'What does loadConfig return?' }];
    const first = await drain(provider.generate({ messages }));
    await drain(provider.generate({ messages: [{ role: 'user', content: 'And the port?' }] }));

    const rows = guardLogRows(t.db);
    expect(rows).toHaveLength(2);
    expect(cliCalls()).toHaveLength(2);
    expect(rows.every((r) => r.provider === id && r.action === 'bypassed')).toBe(true);
    const payload = serializePayload(messages);
    expect(rows[0].payload_sha256).toBe(sha256(payload));
    expect(rows[0].payload_bytes).toBe(Buffer.byteLength(payload, 'utf8'));
    expect(JSON.parse(rows[0].findings)).toEqual([]);
    expect(first.result.guardAction).toBe('bypassed');
    expect(first.result.guardLogId).toBe(rows[0].id);

    // run with the read-only bypass template from the repo root
    expect(cliCalls()[0].args).toEqual([...DEFAULT_CLI_BYPASS_TEMPLATES[id]]);
    expect(path.resolve(cliCalls()[0].options.cwd)).toBe(REPO_ROOT);
  });

  it('the deterministic guard does not alter the bypassed payload', async () => {
    let guardCalls = 0;
    const { guarded, children } = cliSetup('cli:codex', {
      bypass: true,
      runGuard: () => {
        guardCalls += 1;
        throw new Error('the guard must not run in bypass mode');
      },
    });
    const content = `key = "${cases.AWS_ACCESS_KEY}"`;
    await drain(guarded.providerFor({ db: t.db }).generate({ messages: [{ role: 'user', content }] }));
    expect(guardCalls).toBe(0);
    expect(children[0].stdinText).toContain(cases.AWS_ACCESS_KEY);
    const rows = guardLogRows(t.db);
    expect(rows).toHaveLength(1);
    expect(rows[0].action).toBe('bypassed');
    expect(rows[0].payload_sha256).toBe(sha256(serializePayload([{ role: 'user', content }])));
  });

  it('with bypass off the request is guarded and logged as in LCLI-002', async () => {
    const { guarded, cliCalls, children } = cliSetup('cli:codex', { bypass: false });
    await drain(guarded.providerFor({ db: t.db }).generate({ messages: [{ role: 'user', content: `key = "${cases.AWS_ACCESS_KEY}"` }] }));
    expect(children[0].stdinText).not.toContain(cases.AWS_ACCESS_KEY);
    expect(cliCalls()[0].args).toEqual([...DEFAULT_CLI_TEMPLATES['cli:codex']]);
    const rows = guardLogRows(t.db);
    expect(rows).toHaveLength(1);
    expect(rows[0].action).toBe('redacted');
  });

  it('a repo path given to providerFor wins over getRepoPath', async () => {
    const { guarded, cliCalls } = cliSetup('cli:claude', { bypass: true });
    const other = path.join(REPO_ROOT, 'src');
    await drain(guarded.providerFor({ db: t.db, repoPath: other }).generate({ messages: [{ role: 'user', content: 'hi' }] }));
    expect(path.resolve(cliCalls()[0].options.cwd)).toBe(other);
  });
});
