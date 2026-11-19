// LCLI-002 — CLI providers are remote and only reachable through the guarded
// send path (FR-083, NFR-019): the deterministic guard runs over the prompt,
// guard_log records provider cli:<name>, and the answer goes through the
// Ask graph's citation validation and ai_* storage unchanged. spawn is
// stubbed: no real CLI is run.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createGuardedSend, isGuardedProvider, GUARD_ERROR_CODES } from '../../../../../src/main/ai/guard/guardedSend.js';
import { runAsk } from '../../../../../src/main/ai/askGraph.js';
import { listAnswers } from '../../../../../src/main/ai/answerStore.js';
import { createCliProvider } from '../../../../../src/main/ai/providers/cli/cliProvider.js';
import { CLI_PROVIDER_IDS, DEFAULT_CLI_TEMPLATES } from '../../../../../src/main/ai/providers/cli/cliTemplates.js';
import { makeTempDb, seedCommit, COMMIT_A } from '../../queries/seedInsightDb.js';
import * as cases from '../../../../fixtures/secrets/secretCases.js';
import { remoteSetup, guardLogRows, drain } from './guardedSendHarness.js';
import { stubSpawn, installedAt } from '../providers/cli/cliStub.js';

const ROOT = path.resolve(import.meta.dirname, '../../../../..');
const SRC = path.join(ROOT, 'src');

const CONFIG_JS = ['export function loadConfig() {', '  const port = 8080;', '  return { port };', '}', ''].join('\n');
const FILES = [{ path: 'src/config.js', content: CONFIG_JS }];
const ANSWER = 'loadConfig returns the port [src/config.js:1-4].';
const QUESTION = 'What does loadConfig return?';

/** What each CLI prints for `text` with its default template. */
const printed = {
  'cli:claude': (text) => JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: text }),
  'cli:codex': (text) => `${text}\n`,
  'cli:gemini': (text) => JSON.stringify({ response: text }),
};

function cliSetup(id, { reply = ANSWER, guard } = {}) {
  const env = remoteSetup({ guard });
  env.providerSettings.setActiveProvider(id);
  const stub = stubSpawn((child) => child.finish(printed[id](reply)));
  const guarded = createGuardedSend({
    ...env,
    now: () => 1_800_000_000,
    cli: { spawn: stub.spawn, findCli: installedAt('/opt/bin/fake-cli'), platform: 'linux', processKill: () => {} },
  });
  return { ...env, ...stub, guarded };
}

describe('guardedSend with a local CLI provider', () => {
  let t;
  beforeEach(() => {
    t = makeTempDb();
    seedCommit(t.db, { commitSha: COMMIT_A, files: FILES });
  });
  afterEach(() => t.cleanup());

  it.each(CLI_PROVIDER_IDS)('%s is remote: isRemoteActive, a guarded provider, describe().remote', (id) => {
    const { guarded } = cliSetup(id);
    expect(guarded.isRemoteActive()).toBe(true);
    const d = guarded.describe();
    expect(d.provider).toBe(id);
    expect(d.remote).toBe(true);
    expect(d.guarded).toBe(true);
    const provider = guarded.providerFor({ db: t.db });
    expect(isGuardedProvider(provider)).toBe(true);
    expect(provider.describe().remote).toBe(true);
  });

  it.each(CLI_PROVIDER_IDS)('an Ask through %s runs the guard, logs guard_log with the cli provider and stores the validated answer', async (id) => {
    const { guarded, cliCalls, children } = cliSetup(id);
    const outcome = await runAsk({ db: t.db, provider: guarded.providerFor({ db: t.db }), question: QUESTION, commitSha: COMMIT_A, tokenBudget: 3000 });
    expect(outcome.status).toBe('done');
    expect(outcome.answer).toBe(ANSWER);
    expect(outcome.provider).toBe(id);
    expect(outcome.citations.map((c) => c.path ?? c.filePath)).toContain('src/config.js');

    const rows = guardLogRows(t.db);
    expect(rows.length).toBe(cliCalls().length);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.provider === id && r.request_kind === 'ask' && r.action === 'sent')).toBe(true);

    const [answer] = listAnswers(t.db);
    expect(answer.id).toBe(outcome.answerId);
    expect(answer.provider).toBe(id);
    expect(answer.guardLogId).toBe(rows[rows.length - 1].id);

    // Spawned without a shell, from the default template, with the question on stdin.
    const [call] = cliCalls();
    expect(call.options.shell).toBe(false);
    expect(call.args).toEqual([...DEFAULT_CLI_TEMPLATES[id]]);
    expect(children[0].stdinText).toContain(QUESTION);
  });

  it('a payload the guard blocks never reaches the CLI', async () => {
    const { guarded, cliCalls } = cliSetup('cli:claude', { guard: { denyTerms: ['Project Falcon'] } });
    const provider = guarded.providerFor({ db: t.db });
    const messages = [{ role: 'user', content: 'How does Project Falcon log in?' }];
    const err = await drain(provider.generate({ messages })).catch((e) => e);
    expect(err.code).toBe(GUARD_ERROR_CODES.BLOCKED);
    expect(cliCalls()).toHaveLength(0);
    const rows = guardLogRows(t.db);
    expect(rows).toHaveLength(1);
    expect(rows[0].provider).toBe('cli:claude');
    expect(rows[0].action).toBe('blocked');
  });

  it('the CLI gets the redacted prompt when the guard redacts', async () => {
    const { guarded, children } = cliSetup('cli:codex', { reply: 'ok' });
    const provider = guarded.providerFor({ db: t.db });
    await drain(provider.generate({ messages: [{ role: 'user', content: `key = "${cases.AWS_ACCESS_KEY}"` }] }));
    expect(children[0].stdinText).not.toContain(cases.AWS_ACCESS_KEY);
    expect(guardLogRows(t.db)[0].provider).toBe('cli:codex');
  });

  it('the Ask graph refuses an unguarded CLI provider', async () => {
    const stub = stubSpawn();
    const raw = createCliProvider({ id: 'cli:claude', getConfig: () => ({}), spawn: stub.spawn, findCli: installedAt('/x'), platform: 'linux' });
    await expect(runAsk({ db: t.db, provider: raw, question: QUESTION, commitSha: COMMIT_A, tokenBudget: 3000 })).rejects.toThrow(/guard/i);
    expect(stub.calls).toHaveLength(0);
  });

  it('no module other than guardedSend constructs a CLI provider', () => {
    const files = (dir) =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        const p = path.join(dir, e.name);
        return e.isDirectory() ? files(p) : /\.(m?js|vue)$/.test(e.name) ? [p] : [];
      });
    const code = (f) => fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const offenders = files(SRC)
      .filter((f) => /\bcreateCliProvider\s*\(/.test(code(f)))
      .map((f) => path.relative(ROOT, f).split(path.sep).join('/'))
      .filter((f) => f !== 'src/main/ai/guard/guardedSend.js' && f !== 'src/main/ai/providers/cli/cliProvider.js');
    expect(offenders).toEqual([]);
  });
});
