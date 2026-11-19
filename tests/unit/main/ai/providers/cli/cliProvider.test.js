// LCLI-002 — the local CLI provider runner (FR-083, NFR-022). spawn is
// stubbed throughout (./cliStub.js): no real CLI is ever run. The tests prove
// the CLI is started without a shell, with the no-tools flags, from a temp
// directory outside the repo, with no key-store value in its env, that a
// timeout or cancel kills it (the process tree on Windows), and that its
// output is parsed defensively.
import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ProviderError, PROVIDER_IDS, PROVIDER_BADGES } from '../../../../../../src/main/ai/providers/provider.js';
import {
  createCliProvider,
  buildCliEnv,
  parseCliOutput,
  messagesToPrompt,
  CLI_ERROR_CODES,
} from '../../../../../../src/main/ai/providers/cli/cliProvider.js';
import {
  CLI_PROVIDER_IDS,
  DEFAULT_CLI_TEMPLATES,
  NO_TOOLS_ARGS,
  PROMPT_PLACEHOLDER,
  DEFAULT_CLI_TIMEOUT_MS,
  renderTemplate,
  templateWantsJson,
  validateCliTemplate,
} from '../../../../../../src/main/ai/providers/cli/cliTemplates.js';
import { stubSpawn, installedAt } from './cliStub.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '../../../../../..');
const CLI_PATH = '/usr/local/bin/fake-cli';
const SECRET = 'sk-or-v1-THIS-IS-A-KEY-STORE-SECRET-0123456789';
const keyStore = { getKey: (p) => (p === 'openrouter' ? SECRET : p === 'anthropic' ? 'sk-ant-SECOND-SECRET-abcdef' : null) };
const MESSAGES = [
  { role: 'system', content: 'You answer questions about a codebase. Cite [path:start-end].' },
  { role: 'user', content: 'Question: what does loadConfig return?\n--- src/config.js:1-3\nexport const x = 1;' },
];

const claudeJson = (text) => JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: text });
const geminiJson = (text) => JSON.stringify({ response: text, stats: {} });
const REPLY = { 'cli:claude': claudeJson('OK.'), 'cli:codex': 'OK.\n', 'cli:gemini': geminiJson('OK.') };

const tempDirs = [];
afterEach(() => {
  for (const d of tempDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function build(id, { behave, args, timeoutMs, platform = 'linux', ...rest } = {}) {
  const stub = stubSpawn(behave ?? ((child) => child.finish(REPLY[id])));
  const provider = createCliProvider({
    id,
    getConfig: () => ({ args: args ?? DEFAULT_CLI_TEMPLATES[id], timeoutMs: timeoutMs ?? DEFAULT_CLI_TIMEOUT_MS }),
    keyStore,
    spawn: stub.spawn,
    findCli: installedAt(CLI_PATH),
    platform,
    processKill: () => {}, // never signal a real process group from a test
    env: { PATH: '/usr/bin', HOME: '/home/u', LEAK_A: SECRET, LEAK_B: `prefix-${SECRET}`, OPENROUTER_API_KEY: SECRET, KEEP: 'yes' },
    ...rest,
  });
  return { provider, ...stub };
}

async function run(provider, opts = {}) {
  const stream = provider.generate({ messages: MESSAGES, ...opts });
  const tokens = [];
  for await (const t of stream) tokens.push(t);
  return { tokens, result: await stream.result };
}

describe('provider registry', () => {
  it('gains cli:claude, cli:codex and cli:gemini with the "Local CLI · <name>" badge', () => {
    expect(PROVIDER_IDS.CLI_CLAUDE).toBe('cli:claude');
    expect(PROVIDER_IDS.CLI_CODEX).toBe('cli:codex');
    expect(PROVIDER_IDS.CLI_GEMINI).toBe('cli:gemini');
    expect(PROVIDER_BADGES['cli:claude']).toBe('Local CLI · Claude Code');
    expect(PROVIDER_BADGES['cli:codex']).toBe('Local CLI · Codex');
    expect(PROVIDER_BADGES['cli:gemini']).toBe('Local CLI · Gemini CLI');
    expect(CLI_PROVIDER_IDS).toEqual(['cli:claude', 'cli:codex', 'cli:gemini']);
  });

  it.each(CLI_PROVIDER_IDS)('%s describes itself as remote with its badge', (id) => {
    const { provider } = build(id);
    const d = provider.describe();
    expect(d.provider).toBe(id);
    expect(d.remote).toBe(true);
    expect(d.badge).toBe(PROVIDER_BADGES[id]);
  });
});

describe('default templates (guardrails on)', () => {
  it.each(CLI_PROVIDER_IDS)('%s is an argument array of strings, not a shell string', (id) => {
    const t = DEFAULT_CLI_TEMPLATES[id];
    expect(Array.isArray(t)).toBe(true);
    expect(t.every((a) => typeof a === 'string')).toBe(true);
    expect(Object.isFrozen(t)).toBe(true);
    expect(validateCliTemplate(t)).toEqual([...t]);
  });

  it.each(CLI_PROVIDER_IDS)('%s contains the no-tools flags', (id) => {
    const t = DEFAULT_CLI_TEMPLATES[id];
    const flags = NO_TOOLS_ARGS[id];
    expect(flags.length).toBeGreaterThan(0);
    // Each no-tools flag group appears in order, as consecutive arguments.
    for (const group of flags) {
      const at = t.findIndex((_, i) => group.every((g, j) => t[i + j] === g));
      expect(at, `${id} misses ${JSON.stringify(group)}`).toBeGreaterThanOrEqual(0);
    }
  });

  it('claude disables every built-in tool and every MCP server', () => {
    const t = DEFAULT_CLI_TEMPLATES['cli:claude'];
    expect(t[t.indexOf('--tools') + 1]).toBe('');
    expect(t).toContain('--strict-mcp-config');
    expect(t).not.toContain('--mcp-config');
    expect(t).not.toContain('--allowedTools');
  });

  it.each(CLI_PROVIDER_IDS)('%s passes no repo path and no prompt text in its arguments', (id) => {
    const t = DEFAULT_CLI_TEMPLATES[id];
    for (const a of t) {
      expect(a).not.toContain(REPO_ROOT);
      expect(path.isAbsolute(a)).toBe(false);
    }
    expect(t).not.toContain('--add-dir');
    expect(t).not.toContain('--include-directories');
    expect(t).not.toContain('--cd');
  });

  it('renders the prompt via stdin, or as the single {prompt} argument', () => {
    expect(renderTemplate(['-p'], 'hello')).toEqual({ args: ['-p'], stdin: 'hello' });
    expect(renderTemplate(['-p', PROMPT_PLACEHOLDER], 'hello world')).toEqual({ args: ['-p', 'hello world'], stdin: null });
  });

  it('rejects shell strings, non-string arguments, repeated or partial placeholders', () => {
    expect(() => validateCliTemplate('claude -p')).toThrow(TypeError);
    expect(() => validateCliTemplate(['-p', 3])).toThrow(TypeError);
    expect(() => validateCliTemplate([PROMPT_PLACEHOLDER, PROMPT_PLACEHOLDER])).toThrow(TypeError);
    expect(() => validateCliTemplate([`--prompt=${PROMPT_PLACEHOLDER}`])).toThrow(TypeError);
    expect(() => validateCliTemplate(['a\0b'])).toThrow(TypeError);
  });

  it('asks for JSON output only when the template says so', () => {
    expect(templateWantsJson(DEFAULT_CLI_TEMPLATES['cli:claude'])).toBe(true);
    expect(templateWantsJson(DEFAULT_CLI_TEMPLATES['cli:gemini'])).toBe(true);
    expect(templateWantsJson(DEFAULT_CLI_TEMPLATES['cli:codex'])).toBe(false);
    expect(templateWantsJson(['--output-format=json'])).toBe(true);
    expect(templateWantsJson(['--output-format', 'text'])).toBe(false);
  });
});

describe('spawn', () => {
  it.each(CLI_PROVIDER_IDS)('%s runs with shell: false, the template args and the prompt on stdin', async (id) => {
    const { provider, cliCalls, children } = build(id);
    const { tokens, result } = await run(provider);
    const [call] = cliCalls();
    expect(call.file).toBe(CLI_PATH);
    expect(call.args).toEqual([...DEFAULT_CLI_TEMPLATES[id]]);
    expect(call.options.shell).toBe(false);
    expect(children[0].stdinText).toBe(messagesToPrompt(MESSAGES));
    expect(children[0].stdinEnded).toBe(true);
    expect(result.text).toBe('OK.');
    expect(result.cancelled).toBe(false);
    expect(result.provider).toBe(id);
    expect(tokens.join('')).toBe('OK.');
  });

  it('passes the prompt as one argument when the template has the placeholder', async () => {
    const { provider, cliCalls, children } = build('cli:codex', { args: ['exec', PROMPT_PLACEHOLDER] });
    await run(provider);
    const [call] = cliCalls();
    expect(call.args).toEqual(['exec', messagesToPrompt(MESSAGES)]);
    expect(children[0].stdinText).toBe('');
    expect(children[0].stdinEnded).toBe(true);
  });

  it('the prompt holds only the guarded messages', () => {
    const prompt = messagesToPrompt(MESSAGES);
    expect(prompt).toContain(MESSAGES[0].content);
    expect(prompt).toContain(MESSAGES[1].content);
    expect(prompt).not.toContain(REPO_ROOT);
  });

  it.each(CLI_PROVIDER_IDS)('%s runs in a fresh temp directory outside the repo, removed afterwards', async (id) => {
    const { provider, cliCalls } = build(id);
    await run(provider);
    const { cwd } = cliCalls()[0].options;
    expect(path.isAbsolute(cwd)).toBe(true);
    const inRepo = path.relative(REPO_ROOT, cwd);
    expect(inRepo.startsWith('..') || path.isAbsolute(inRepo)).toBe(true);
    expect(path.relative(os.tmpdir(), cwd).startsWith('..')).toBe(false);
    expect(fs.existsSync(cwd)).toBe(false);
  });

  it('refuses to run when the temp directory would be inside the repo', async () => {
    const { provider, cliCalls } = build('cli:claude', { tmpRoot: REPO_ROOT, repoPath: REPO_ROOT });
    await expect(run(provider)).rejects.toMatchObject({ code: CLI_ERROR_CODES.CWD_IN_REPO });
    expect(cliCalls()).toHaveLength(0);
  });

  it.each(CLI_PROVIDER_IDS)('%s env excludes every key-store value', async (id) => {
    const { provider, cliCalls } = build(id);
    await run(provider);
    const { env } = cliCalls()[0].options;
    const values = Object.values(env);
    expect(values.some((v) => v.includes(SECRET))).toBe(false);
    expect(values.some((v) => v.includes('sk-ant-SECOND-SECRET-abcdef'))).toBe(false);
    expect(env.LEAK_A).toBeUndefined();
    expect(env.LEAK_B).toBeUndefined();
    expect(env.OPENROUTER_API_KEY).toBeUndefined();
    expect(env.KEEP).toBe('yes');
    expect(env.PATH).toBe('/usr/bin');
  });

  it('buildCliEnv drops variables holding a key-store value, keeps the rest', () => {
    const env = buildCliEnv({ env: { A: 'x', B: SECRET, C: `Bearer ${SECRET}`, D: undefined }, keyStore });
    expect(env).toEqual({ A: 'x' });
    expect(buildCliEnv({ env: { A: 'x' }, keyStore: { getKey: () => { throw new Error('locked'); } } })).toEqual({ A: 'x' });
  });

  it('runs a Windows npm shim through its resolved invocation, still without a shell', async () => {
    const resolveInvocation = async () => ({ file: 'C:\\node\\node.exe', prefixArgs: ['C:\\npm\\cli.js'], env: {} });
    const { provider, cliCalls } = build('cli:claude', { platform: 'win32', resolveInvocation });
    await run(provider);
    const [call] = cliCalls();
    expect(call.file).toBe('C:\\node\\node.exe');
    expect(call.args).toEqual(['C:\\npm\\cli.js', ...DEFAULT_CLI_TEMPLATES['cli:claude']]);
    expect(call.options.shell).toBe(false);
  });

  it('fails with cli_not_installed when the CLI is missing, and never spawns', async () => {
    const { provider, cliCalls } = build('cli:gemini', { findCli: async (id) => ({ id, installed: false, path: null }) });
    const err = await run(provider).catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.code).toBe(CLI_ERROR_CODES.NOT_INSTALLED);
    expect(err.provider).toBe('cli:gemini');
    expect(cliCalls()).toHaveLength(0);
  });

  it('fails with cli_bad_template for an invalid stored template', async () => {
    const { provider, cliCalls } = build('cli:claude', { args: 'claude -p "x"' });
    await expect(run(provider)).rejects.toMatchObject({ code: CLI_ERROR_CODES.BAD_TEMPLATE });
    expect(cliCalls()).toHaveLength(0);
  });

  it('a spawn error is a ProviderError, not a crash', async () => {
    const { provider } = build('cli:claude', { behave: (child) => child.emit('error', Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' })) });
    await expect(run(provider)).rejects.toMatchObject({ name: 'ProviderError', code: CLI_ERROR_CODES.SPAWN_FAILED });
  });

  it('a non-zero exit is a ProviderError with the exit code', async () => {
    const { provider } = build('cli:codex', { behave: (child) => child.finish('', 2, 'not signed in') });
    const err = await run(provider).catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.code).toBe(CLI_ERROR_CODES.EXIT_CODE);
    expect(err.exitCode).toBe(2);
  });
});

describe('timeout and cancel', () => {
  it('kills the process on timeout and surfaces cli_timeout', async () => {
    const { provider, children } = build('cli:claude', { timeoutMs: 30, behave: () => {} });
    const err = await run(provider).catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.code).toBe(CLI_ERROR_CODES.TIMEOUT);
    expect(children[0].killed).toBe(true);
  });

  it('kills the process group on POSIX', async () => {
    const killed = [];
    const processKill = (pid, signal) => killed.push([pid, signal]);
    const { provider, cliCalls, children } = build('cli:claude', { timeoutMs: 30, behave: () => {}, processKill });
    await run(provider).catch(() => {});
    expect(cliCalls()[0].options.detached).toBe(true);
    expect(killed).toContainEqual([-children[0].pid, 'SIGKILL']);
  });

  it('kills the process on cancel and surfaces cli_cancelled', async () => {
    const controller = new AbortController();
    const { provider, children } = build('cli:gemini', {
      behave: () => setTimeout(() => controller.abort(), 5),
    });
    const err = await run(provider, { signal: controller.signal }).catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.code).toBe(CLI_ERROR_CODES.CANCELLED);
    expect(children[0].killed).toBe(true);
  });

  it('does not spawn at all when already cancelled', async () => {
    const controller = new AbortController();
    controller.abort();
    const { provider, cliCalls } = build('cli:claude');
    await expect(run(provider, { signal: controller.signal })).rejects.toMatchObject({ code: CLI_ERROR_CODES.CANCELLED });
    expect(cliCalls()).toHaveLength(0);
  });

  it.each([
    ['timeout', { timeoutMs: 30 }],
    ['cancel', {}],
  ])('on Windows a %s kills the whole process tree with taskkill /T /F, without a shell', async (_, extra) => {
    const controller = new AbortController();
    const resolveInvocation = async (p) => ({ file: p, prefixArgs: [], env: {} });
    const { provider, calls, children } = build('cli:codex', {
      platform: 'win32',
      resolveInvocation,
      env: { SystemRoot: 'C:\\Windows', PATH: 'C:\\bin' },
      behave: extra.timeoutMs ? () => {} : () => setTimeout(() => controller.abort(), 5),
      ...extra,
    });
    const err = await run(provider, { signal: controller.signal }).catch((e) => e);
    expect(err.code).toBe(extra.timeoutMs ? CLI_ERROR_CODES.TIMEOUT : CLI_ERROR_CODES.CANCELLED);
    const kill = calls.find((c) => /taskkill/i.test(c.file));
    expect(kill).toBeTruthy();
    expect(kill.file).toBe(path.win32.join('C:\\Windows', 'System32', 'taskkill.exe'));
    expect(kill.args).toEqual(['/pid', String(children[0].pid), '/T', '/F']);
    expect(kill.options.shell).toBe(false);
    expect(calls[0].options.detached).not.toBe(true);
  });

  it('uses the configured timeout', async () => {
    const { provider } = build('cli:claude', { timeoutMs: 40, behave: (child) => setTimeout(() => child.finish(claudeJson('late')), 10) });
    const { result } = await run(provider);
    expect(result.text).toBe('late');
  });
});

describe('output parsing', () => {
  it('reads the answer from Claude Code and Gemini JSON', () => {
    expect(parseCliOutput(claudeJson('Hi [a.js:1-2].'), { json: true })).toBe('Hi [a.js:1-2].');
    expect(parseCliOutput(geminiJson('Hello'), { json: true })).toBe('Hello');
  });

  it('reads the last result object from JSON lines', () => {
    const lines = [JSON.stringify({ type: 'system' }), JSON.stringify({ type: 'result', result: 'final' }), ''].join('\n');
    expect(parseCliOutput(lines, { json: true })).toBe('final');
  });

  it('returns trimmed plain text, without terminal colour codes, when JSON is not asked for', () => {
    expect(parseCliOutput('\u001b[32mHello\u001b[0m world\n', { json: false })).toBe('Hello world');
  });

  it.each([
    ['not json at all', CLI_ERROR_CODES.BAD_OUTPUT],
    ['{"result": 42}', CLI_ERROR_CODES.BAD_OUTPUT],
    ['{"truncated": ', CLI_ERROR_CODES.BAD_OUTPUT],
    ['', CLI_ERROR_CODES.EMPTY_OUTPUT],
    [JSON.stringify({ type: 'result', is_error: true, result: 'Credit balance too low' }), CLI_ERROR_CODES.CLI_ERROR],
    [JSON.stringify({ error: { message: 'quota' } }), CLI_ERROR_CODES.CLI_ERROR],
  ])('unparseable or error JSON %j is a ProviderError (%s)', (out, code) => {
    let err;
    try {
      parseCliOutput(out, { json: true });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.code).toBe(code);
  });

  it('empty plain-text output is a ProviderError', () => {
    expect(() => parseCliOutput('  \n', { json: false })).toThrow(ProviderError);
  });

  it('bad output from a run rejects with a ProviderError instead of crashing', async () => {
    const { provider } = build('cli:claude', { behave: (child) => child.finish('<html>oops</html>') });
    await expect(run(provider)).rejects.toMatchObject({ name: 'ProviderError', code: CLI_ERROR_CODES.BAD_OUTPUT });
  });

  it('output beyond the size cap kills the process and is a ProviderError', async () => {
    const { provider, children } = build('cli:codex', {
      maxOutputBytes: 16,
      behave: (child) => child.stdout.emit('data', Buffer.from('x'.repeat(64))),
    });
    await expect(run(provider)).rejects.toMatchObject({ code: CLI_ERROR_CODES.OUTPUT_TOO_LARGE });
    expect(children[0].killed).toBe(true);
  });
});
