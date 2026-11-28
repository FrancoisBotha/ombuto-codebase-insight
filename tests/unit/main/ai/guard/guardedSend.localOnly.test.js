// LOCLLM-001 (epic 43 §3): while "Local LLM only" is on, the guarded send path
// builds no remote client. providerFor, describe, supportsTools,
// listOpenRouterModels and testCli refuse with ProviderError code local_only,
// even when a remote provider has been forced into the settings store behind
// the setters' back. fetch and the CLI runner are injected and never called,
// and no guard_log row is written.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createGuardedSend, LOCAL_ONLY_ERROR_CODE } from '../../../../../src/main/ai/guard/guardedSend.js';
import { ProviderError } from '../../../../../src/main/ai/providers/provider.js';
import { makeTempDb } from '../../queries/seedInsightDb.js';
import { remoteSetup, guardLogRows } from './guardedSendHarness.js';
import { stubSpawn, installedAt } from '../providers/cli/cliStub.js';

const FORCED = [
  ['openrouter', { activeProvider: 'openrouter' }],
  ['direct', { activeProvider: 'direct' }],
  ['cli:claude', { activeProvider: 'cli:claude' }],
  ['cli:gemini', { activeProvider: 'cli:gemini' }],
  ['remote ollama', { activeProvider: 'ollama', ollamaEndpoint: 'http://10.1.2.3:11434', ollamaModel: 'qwen' }],
];

function setup(forced) {
  const env = remoteSetup();
  env.providerSettings.setLocalLlmOnly(true);
  // Force a remote provider into the store, bypassing the setters' checks.
  Object.assign(env.settingsStore.data, forced);
  const fetch = vi.fn(env.fetch);
  const stub = stubSpawn((child) => child.finish('OK.'));
  const spawn = vi.fn(stub.spawn);
  const guarded = createGuardedSend({
    ...env,
    fetch,
    now: () => 1_800_000_000,
    cli: { spawn, findCli: installedAt('/opt/bin/fake-cli'), platform: 'linux', processKill: () => {} },
  });
  return { env, guarded, fetch, spawn };
}

async function refusal(fn) {
  try {
    await fn();
  } catch (err) {
    return err;
  }
  return null;
}

function expectLocalOnly(err) {
  expect(err).toBeInstanceOf(ProviderError);
  expect(err.code).toBe('local_only');
  expect(err.message).toMatch(/Local LLM only/);
}

describe('guardedSend with Local LLM only on (AC3)', () => {
  let t;
  beforeEach(() => {
    t = makeTempDb();
  });
  afterEach(() => t.cleanup());

  it('exports the local_only code', () => {
    expect(LOCAL_ONLY_ERROR_CODE).toBe('local_only');
  });

  it.each(FORCED)('%s forced into the store: providerFor, describe and supportsTools refuse, nothing is sent or logged', async (_name, forced) => {
    const { guarded, fetch, spawn, env } = setup(forced);
    expect(env.providerSettings.getLocalLlmOnly()).toBe(true);

    expectLocalOnly(await refusal(() => guarded.providerFor({ db: t.db, requestKind: 'ask' })));
    expectLocalOnly(await refusal(() => guarded.providerFor({ db: t.db, requestKind: 'summary' })));
    expectLocalOnly(await refusal(() => guarded.describe()));
    expectLocalOnly(await refusal(() => guarded.supportsTools()));

    expect(fetch).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
    expect(guardLogRows(t.db)).toEqual([]);
  });

  it('listOpenRouterModels refuses without a fetch', async () => {
    const { guarded, fetch } = setup({ activeProvider: 'openrouter' });
    expectLocalOnly(await refusal(() => guarded.listOpenRouterModels()));
    expect(fetch).not.toHaveBeenCalled();
  });

  it('listOpenRouterModels refuses with a local provider active too', async () => {
    const { guarded, fetch } = setup({});
    expectLocalOnly(await refusal(() => guarded.listOpenRouterModels()));
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([['cli:claude'], ['cli:codex'], ['cli:gemini']])('testCli(%s) refuses without spawning the CLI', async (id) => {
    const { guarded, spawn, fetch } = setup({});
    expectLocalOnly(await refusal(() => guarded.testCli({ id })));
    expect(spawn).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(guardLogRows(t.db)).toEqual([]);
  });

  it('with a local provider active, providerFor and describe still answer null (the local path)', () => {
    const { guarded, fetch, spawn } = setup({});
    expect(guarded.providerFor({ db: t.db })).toBeNull();
    expect(guarded.describe()).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
  });

  it('turning the setting off again lets the forced remote provider through', async () => {
    const { guarded, env } = setup({ activeProvider: 'openrouter' });
    env.providerSettings.setLocalLlmOnly(false);
    env.settingsStore.data.activeProvider = 'openrouter';
    expect(guarded.describe()).toMatchObject({ provider: 'openrouter', guarded: true });
  });
});
