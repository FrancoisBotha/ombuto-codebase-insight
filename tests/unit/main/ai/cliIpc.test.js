// LCLI-005: the IPC handlers behind Settings → Local CLI (epic 13 FR-082 to
// FR-084): CLI detection (cached, with refresh), the selected CLI, the command
// templates (get / set / reset, guarded and bypass), the "Let the CLI read the
// repo directly" setting, and the test run of the selected CLI with a trivial
// prompt and guardrails on. Real provider settings over memory, a real guarded
// send path, and child_process.spawn stubbed: no real CLI is ever run.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCliHandlers, CLI_TEST_PROMPT } from '../../../../src/main/ai/cliIpc.js';
import { createGuardedSend } from '../../../../src/main/ai/guard/guardedSend.js';
import {
  CLI_PROVIDER_IDS,
  DEFAULT_CLI_TEMPLATES,
  DEFAULT_CLI_BYPASS_TEMPLATES,
  NO_TOOLS_ARGS,
} from '../../../../src/main/ai/providers/cli/cliTemplates.js';
import { remoteSetup } from './guard/guardedSendHarness.js';
import { stubSpawn, installedAt } from './providers/cli/cliStub.js';

const DETECTED = [
  { id: 'claude', displayName: 'Claude Code', installed: true, path: '/opt/bin/claude', version: '2.0.14', signedIn: true, installCommand: 'npm i -g @anthropic-ai/claude-code' },
  { id: 'codex', displayName: 'Codex', installed: true, path: '/opt/bin/codex', version: '0.46.0', signedIn: 'unknown', installCommand: 'npm i -g @openai/codex' },
  { id: 'gemini', displayName: 'Gemini CLI', installed: false, path: null, version: null, signedIn: 'unknown', installCommand: 'npm i -g @google/gemini-cli' },
];

const claudeJson = (text) => JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: text });

let tmpRoot;
let repoDir;
beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-cli-ipc-'));
  repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-cli-repo-'));
});
afterEach(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
  fs.rmSync(repoDir, { recursive: true, force: true });
});

function setup({ behave = (child) => child.finish(claudeJson('OK')), detect, activeProvider, setProviderSettings, notifyPrivacyMode } = {}) {
  const env = remoteSetup();
  if (activeProvider) env.providerSettings.setActiveProvider(activeProvider);
  const stub = stubSpawn(behave);
  const guardedSend = createGuardedSend({
    ...env,
    getRepoPath: () => repoDir,
    cli: { spawn: stub.spawn, findCli: installedAt('/opt/bin/fake-cli'), platform: 'linux', processKill: () => {}, tmpRoot },
  });
  const detectClis = detect ?? vi.fn(async () => DETECTED.map((d) => ({ ...d })));
  const activate =
    setProviderSettings ??
    vi.fn((patch) => {
      env.providerSettings.setActiveProvider(patch.activeProvider);
      return { ok: true, settings: { activeProvider: patch.activeProvider } };
    });
  const handlers = createCliHandlers({
    providerSettings: env.providerSettings,
    guardedSend,
    detectClis,
    setProviderSettings: activate,
    ...(notifyPrivacyMode ? { notifyPrivacyMode, privacyMode: () => ({ bypass: env.providerSettings.getCliBypassGuard() }) } : {}),
  });
  return { env, handlers, detectClis, activate, ...stub };
}

describe('CLI detection IPC (FR-082)', () => {
  it('returns every supported CLI with provider id, path, version, signed-in status and install command', async () => {
    const { handlers } = setup();
    const r = await handlers.detect();
    expect(r.ok).toBe(true);
    expect(r.clis.map((c) => c.id)).toEqual(CLI_PROVIDER_IDS);
    expect(r.clis[0]).toMatchObject({ id: 'cli:claude', cliId: 'claude', displayName: 'Claude Code', installed: true, path: '/opt/bin/claude', version: '2.0.14', signedIn: true });
    expect(r.clis[2]).toMatchObject({ id: 'cli:gemini', installed: false, path: null, installCommand: 'npm i -g @google/gemini-cli' });
    expect(Number.isFinite(r.detectedAt)).toBe(true);
  });

  it('caches the detection and re-runs it only on refresh', async () => {
    const { handlers, detectClis } = setup();
    await handlers.detect();
    await handlers.detect();
    await handlers.detect({ refresh: false });
    expect(detectClis).toHaveBeenCalledTimes(1);
    await handlers.detect({ refresh: true });
    expect(detectClis).toHaveBeenCalledTimes(2);
  });

  it('never throws: a failing detection is a structured error', async () => {
    const { handlers } = setup({ detect: vi.fn(async () => { throw new Error('where.exe exploded'); }) });
    await expect(handlers.detect()).resolves.toMatchObject({ ok: false, code: 'detect_failed' });
  });

  it('refuses a malformed options argument', async () => {
    const { handlers } = setup();
    await expect(handlers.detect('refresh')).resolves.toMatchObject({ ok: false, code: 'bad_request' });
    await expect(handlers.detect({ refresh: 'yes' })).resolves.toMatchObject({ ok: false, code: 'bad_request' });
  });
});

describe('CLI settings IPC: selection, templates, bypass (FR-083, FR-084)', () => {
  it('returns the selected CLI, the bypass state, the timeout and every template with its default', () => {
    const { handlers } = setup();
    const s = handlers.getSettings();
    expect(s).toMatchObject({ selected: 'cli:claude', active: false, bypass: false });
    expect(Number.isInteger(s.timeoutMs)).toBe(true);
    for (const id of CLI_PROVIDER_IDS) {
      expect(s.templates[id]).toEqual({
        args: [...DEFAULT_CLI_TEMPLATES[id]],
        defaultArgs: [...DEFAULT_CLI_TEMPLATES[id]],
        isDefault: true,
        bypassArgs: [...DEFAULT_CLI_BYPASS_TEMPLATES[id]],
        defaultBypassArgs: [...DEFAULT_CLI_BYPASS_TEMPLATES[id]],
        bypassIsDefault: true,
      });
    }
  });

  it('selects a known CLI (provider id or bare id) and refuses anything else', () => {
    const { handlers, env } = setup();
    expect(handlers.selectCli('cli:codex')).toMatchObject({ ok: true, settings: { selected: 'cli:codex' } });
    expect(handlers.selectCli('gemini')).toMatchObject({ ok: true, settings: { selected: 'cli:gemini' } });
    for (const bad of ['cli:cursor', 'openrouter', '', null, 42, { id: 'cli:claude' }]) {
      expect(handlers.selectCli(bad)).toMatchObject({ ok: false, code: 'unknown_cli' });
    }
    expect(handlers.getSettings().selected).toBe('cli:gemini');
    expect(env.providerSettings.getActiveProvider()).toBe('openrouter'); // selecting is not activating
  });

  it('while a CLI is the active provider, selecting another one switches the active provider through the provider flow', () => {
    const { handlers, activate } = setup({ activeProvider: 'cli:claude' });
    expect(handlers.getSettings()).toMatchObject({ selected: 'cli:claude', active: true });
    handlers.selectCli('cli:codex');
    expect(activate).toHaveBeenCalledWith({ activeProvider: 'cli:codex' });
    expect(handlers.getSettings()).toMatchObject({ selected: 'cli:codex', active: true });
  });

  it('sets and resets a template, validating it is an array of strings', () => {
    const { handlers, env } = setup();
    const args = ['-p', '--output-format', 'json', '--tools', '', '--model', 'sonnet'];
    const r = handlers.setTemplate({ id: 'cli:claude', args });
    expect(r).toMatchObject({ ok: true, settings: { templates: { 'cli:claude': { args, isDefault: false } } } });
    expect(env.providerSettings.getCliTemplate('cli:claude')).toEqual(args);

    for (const bad of [
      { id: 'cli:claude', args: '-p --tools ""' },
      { id: 'cli:claude', args: ['-p', 3] },
      { id: 'cli:claude', args: ['-p', '--x={prompt}'] },
      { id: 'cli:claude' },
    ]) {
      expect(handlers.setTemplate(bad)).toMatchObject({ ok: false, code: 'invalid_template' });
    }
    expect(handlers.setTemplate({ id: 'cli:nope', args: ['-p'] })).toMatchObject({ ok: false, code: 'unknown_cli' });
    expect(handlers.setTemplate('cli:claude')).toMatchObject({ ok: false, code: 'bad_request' });
    expect(env.providerSettings.getCliTemplate('cli:claude')).toEqual(args); // nothing changed

    expect(handlers.resetTemplate({ id: 'cli:claude' })).toMatchObject({ ok: true, settings: { templates: { 'cli:claude': { isDefault: true } } } });
    expect(env.providerSettings.getCliTemplate('cli:claude')).toEqual([...DEFAULT_CLI_TEMPLATES['cli:claude']]);
    expect(handlers.resetTemplate({ id: 'cli:nope' })).toMatchObject({ ok: false, code: 'unknown_cli' });
  });

  it('sets a bypass template only when it passes the read-only validator, and resets it', () => {
    const { handlers, env } = setup();
    const readOnly = ['-p', '--output-format', 'json', '--tools', 'Read,Grep', '--strict-mcp-config'];
    expect(handlers.setTemplate({ id: 'cli:claude', args: readOnly, bypass: true })).toMatchObject({
      ok: true,
      settings: { templates: { 'cli:claude': { bypassArgs: readOnly, bypassIsDefault: false } } },
    });
    for (const writeCapable of [
      ['-p', '--tools', 'Read,Edit'],
      ['-p', '--tools', 'Read', '--dangerously-skip-permissions'],
      ['-p', '--tools', 'Bash'],
      ['-p'], // no --tools: every tool
    ]) {
      const r = handlers.setTemplate({ id: 'cli:claude', args: writeCapable, bypass: true });
      expect(r).toMatchObject({ ok: false, code: 'invalid_template' });
      expect(r.message).toMatch(/read-only|--tools|cannot/i);
    }
    expect(handlers.setTemplate({ id: 'cli:codex', args: ['exec', '--sandbox', 'workspace-write'], bypass: true })).toMatchObject({ ok: false, code: 'invalid_template' });
    expect(handlers.setTemplate({ id: 'cli:claude', args: readOnly, bypass: 'yes' })).toMatchObject({ ok: false, code: 'bad_request' });
    expect(env.providerSettings.getCliBypassTemplate('cli:claude')).toEqual(readOnly);

    expect(handlers.resetTemplate({ id: 'cli:claude', bypass: true })).toMatchObject({ ok: true });
    expect(env.providerSettings.getCliBypassTemplate('cli:claude')).toEqual([...DEFAULT_CLI_BYPASS_TEMPLATES['cli:claude']]);
  });

  it('gets and sets the bypass setting, refusing non-booleans', () => {
    const { handlers, env } = setup();
    expect(handlers.getBypass()).toEqual({ bypass: false });
    expect(handlers.setBypass(true)).toMatchObject({ ok: true, bypass: true });
    expect(env.providerSettings.getCliBypassGuard()).toBe(true);
    for (const bad of ['true', 1, null, undefined]) expect(handlers.setBypass(bad)).toMatchObject({ ok: false, code: 'bad_request' });
    expect(handlers.getBypass()).toEqual({ bypass: true });
  });

  it('reports a bypass change as a privacy mode change (the "Guard bypassed" badge)', () => {
    const notifyPrivacyMode = vi.fn();
    const { handlers } = setup({ activeProvider: 'cli:claude', notifyPrivacyMode });
    handlers.setBypass(true);
    expect(notifyPrivacyMode).toHaveBeenCalledTimes(1);
    handlers.setBypass(true); // unchanged
    expect(notifyPrivacyMode).toHaveBeenCalledTimes(1);
  });
});

describe('CLI test run (guardrails on, spawn stubbed)', () => {
  it('runs the selected CLI once with the trivial prompt, no shell, the no-tools template and a temp cwd outside the repo', async () => {
    const { handlers, cliCalls, children } = setup();
    const r = await handlers.testCli();
    expect(r).toMatchObject({ ok: true, provider: 'cli:claude', text: 'OK' });
    expect(Number.isFinite(r.durationMs)).toBe(true);
    const calls = cliCalls();
    expect(calls).toHaveLength(1);
    const [{ args, options }] = calls;
    expect(options.shell).toBe(false);
    expect(args).toEqual([...DEFAULT_CLI_TEMPLATES['cli:claude']]);
    for (const group of NO_TOOLS_ARGS['cli:claude']) expect(args.join('\u0000')).toContain(group.join('\u0000'));
    expect(path.resolve(options.cwd).startsWith(path.resolve(tmpRoot))).toBe(true);
    expect(path.resolve(options.cwd).startsWith(path.resolve(repoDir))).toBe(false);
    expect(children[0].stdinText).toBe(CLI_TEST_PROMPT);
    expect(CLI_TEST_PROMPT.length).toBeLessThan(200);
  });

  it('keeps guardrails on even when "Let the CLI read the repo directly" is on', async () => {
    const { handlers, env, cliCalls } = setup();
    env.providerSettings.setCliBypassGuard(true);
    const r = await handlers.testCli('cli:claude');
    expect(r.ok).toBe(true);
    const [{ args, options }] = cliCalls();
    expect(args).toEqual([...DEFAULT_CLI_TEMPLATES['cli:claude']]);
    expect(args).not.toContain('--allowedTools');
    expect(path.resolve(options.cwd).startsWith(path.resolve(repoDir))).toBe(false);
  });

  it('tests the given CLI, or refuses an unknown one without spawning', async () => {
    const { handlers, cliCalls } = setup({ behave: (child) => child.finish('pong\n') });
    await expect(handlers.testCli('cli:codex')).resolves.toMatchObject({ ok: true, provider: 'cli:codex', text: 'pong' });
    await expect(handlers.testCli('cli:cursor')).resolves.toMatchObject({ ok: false, code: 'unknown_cli' });
    await expect(handlers.testCli(7)).resolves.toMatchObject({ ok: false, code: 'unknown_cli' });
    expect(cliCalls()).toHaveLength(1);
  });

  it('reports a failing CLI as a structured error with the runner code', async () => {
    const { handlers } = setup({ behave: (child) => child.finish('', 3, 'not logged in') });
    const r = await handlers.testCli();
    expect(r).toMatchObject({ ok: false, code: 'cli_exit_code', provider: 'cli:claude' });
    expect(typeof r.message).toBe('string');
  });

  it('runs one test at a time', async () => {
    let release;
    const { handlers } = setup({ behave: (child) => (release = () => child.finish(claudeJson('OK'))) });
    const first = handlers.testCli();
    await expect(handlers.testCli()).resolves.toMatchObject({ ok: false, code: 'busy' });
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    release();
    await expect(first).resolves.toMatchObject({ ok: true });
  });

  it('is refused without the guarded send path', async () => {
    const env = remoteSetup();
    const handlers = createCliHandlers({ providerSettings: env.providerSettings, guardedSend: null, detectClis: async () => [] });
    await expect(handlers.testCli()).resolves.toMatchObject({ ok: false, code: 'cli_unavailable' });
  });
});
