// LCLI-003 — "Let the CLI read the repo directly (bypasses guardrails)"
// (FR-084). spawn is stubbed (./cliStub.js): no real CLI is run. The tests
// prove that with bypass off the runner is exactly LCLI-002 (no-tools
// template, temp cwd), that with bypass on it runs the separate bypass
// template, which enables read-only tools only, from the repo root, and that
// the validator rejects any template that would enable a write, edit or
// shell/exec tool.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCliProvider, CLI_ERROR_CODES } from '../../../../../../src/main/ai/providers/cli/cliProvider.js';
import {
  CLI_PROVIDER_IDS,
  DEFAULT_CLI_TEMPLATES,
  DEFAULT_CLI_BYPASS_TEMPLATES,
  DEFAULT_CLI_TIMEOUT_MS,
  READ_ONLY_TOOLS,
  GEMINI_NO_TOOLS_SETTINGS,
  GEMINI_READ_ONLY_SETTINGS,
  GEMINI_BUILTIN_TOOLS,
  validateBypassTemplate,
} from '../../../../../../src/main/ai/providers/cli/cliTemplates.js';
import { stubSpawn, installedAt } from './cliStub.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '../../../../../..');
/** True when `child` is `parent` or under it. On Windows a path on another drive has an absolute relative path. */
const isInside = (parent, child) => {
  const rel = path.relative(parent, child);
  return !rel.startsWith('..') && !path.isAbsolute(rel);
};
const MESSAGES = [{ role: 'user', content: 'What does loadConfig return?' }];
const REPLY = {
  'cli:claude': JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'OK.' }),
  'cli:codex': 'OK.\n',
  'cli:gemini': JSON.stringify({ response: 'OK.' }),
};
const WRITE_TOOLS = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Bash', 'BashOutput', 'KillShell', 'WebFetch', 'Task'];

function build(id, { bypass = false, bypassArgs, repoPath = REPO_ROOT, onSpawn } = {}) {
  let settingsSeen = null;
  const stub = stubSpawn((child, call) => {
    const p = call.options.env?.GEMINI_CLI_SYSTEM_SETTINGS_PATH;
    if (p) settingsSeen = JSON.parse(fs.readFileSync(p, 'utf8'));
    onSpawn?.(call);
    child.finish(REPLY[id]);
  });
  const provider = createCliProvider({
    id,
    getConfig: () => ({
      args: DEFAULT_CLI_TEMPLATES[id],
      timeoutMs: DEFAULT_CLI_TIMEOUT_MS,
      bypass,
      bypassArgs: bypassArgs ?? DEFAULT_CLI_BYPASS_TEMPLATES[id],
    }),
    spawn: stub.spawn,
    findCli: installedAt('/usr/local/bin/fake-cli'),
    platform: 'linux',
    processKill: () => {},
    env: { PATH: '/usr/bin' },
    repoPath,
  });
  return { provider, ...stub, settings: () => settingsSeen };
}

async function run(provider, opts = {}) {
  const stream = provider.generate({ messages: MESSAGES, ...opts });
  for await (const _ of stream); // eslint-disable-line no-unused-vars
  return stream.result;
}

/** The values following `flag` in `args` (up to the next flag). */
function flagValues(args, flag) {
  const at = args.indexOf(flag);
  if (at < 0) return null;
  const out = [];
  for (let i = at + 1; i < args.length && !args[i].startsWith('-'); i += 1) out.push(...args[i].split(/[\s,]+/).filter(Boolean));
  return out;
}

describe('bypass templates (read-only tools only)', () => {
  it.each(CLI_PROVIDER_IDS)('%s has a separate bypass template, an argument array that passes the validator', (id) => {
    const t = DEFAULT_CLI_BYPASS_TEMPLATES[id];
    expect(Array.isArray(t)).toBe(true);
    expect(t.every((a) => typeof a === 'string')).toBe(true);
    expect(validateBypassTemplate(id, t)).toEqual([...t]);
  });

  it('Claude Code enables Read, Grep and Glob and nothing else', () => {
    expect(READ_ONLY_TOOLS['cli:claude']).toEqual(['Read', 'Grep', 'Glob']);
    const t = DEFAULT_CLI_BYPASS_TEMPLATES['cli:claude'];
    expect(flagValues(t, '--tools')).toEqual(['Read', 'Grep', 'Glob']);
    for (const tool of WRITE_TOOLS) expect(t.join(' ')).not.toContain(tool);
    expect(t).toContain('--strict-mcp-config');
    expect(t).not.toEqual([...DEFAULT_CLI_TEMPLATES['cli:claude']]);
  });

  it('Codex keeps the read-only sandbox and the shell tool off', () => {
    const t = DEFAULT_CLI_BYPASS_TEMPLATES['cli:codex'];
    expect(t[t.indexOf('--sandbox') + 1]).toBe('read-only');
    expect(t).toContain('features.shell_tool=false');
    expect(t).toContain('mcp_servers={}');
  });

  it('Gemini CLI settings allow only the read-only built-in tools', () => {
    const core = GEMINI_READ_ONLY_SETTINGS.tools.core;
    expect(core.length).toBeGreaterThan(0);
    expect(core.every((t) => READ_ONLY_TOOLS['cli:gemini'].includes(t))).toBe(true);
    for (const t of ['write_file', 'replace', 'run_shell_command']) {
      expect(core).not.toContain(t);
      expect(GEMINI_READ_ONLY_SETTINGS.tools.exclude).toContain(t);
    }
    expect(GEMINI_BUILTIN_TOOLS.filter((t) => !core.includes(t)).every((t) => GEMINI_READ_ONLY_SETTINGS.tools.exclude.includes(t))).toBe(true);
  });
});

describe('validateBypassTemplate rejects write-capable templates', () => {
  const claude = DEFAULT_CLI_BYPASS_TEMPLATES['cli:claude'];
  const withTools = (value) => {
    const t = [...claude];
    t[t.indexOf('--tools') + 1] = value;
    return t;
  };

  it.each(['Read,Write', 'Read Edit', 'Bash', 'Bash(git log:*)', 'default', 'MultiEdit', 'NotebookEdit', 'WebFetch'])(
    'Claude Code --tools %s is rejected',
    (value) => {
      expect(() => validateBypassTemplate('cli:claude', withTools(value))).toThrow(TypeError);
    },
  );

  it('Claude Code without --tools (every tool) is rejected', () => {
    const t = [...claude];
    t.splice(t.indexOf('--tools'), 2);
    expect(() => validateBypassTemplate('cli:claude', t)).toThrow(/--tools/);
  });

  it.each([
    ['--allowedTools', 'Write'],
    ['--allowed-tools', 'Bash'],
    ['--dangerously-skip-permissions'],
    ['--permission-mode', 'bypassPermissions'],
    ['--permission-mode', 'acceptEdits'],
    ['--permission-mode=acceptEdits'],
    ['--add-dir', '/'],
    ['--mcp-config', 'servers.json'],
    ['--settings', 'perm.json'],
  ])('Claude Code %s is rejected', (...extra) => {
    expect(() => validateBypassTemplate('cli:claude', [...claude, ...extra])).toThrow(TypeError);
  });

  it('Claude Code --allowedTools with read-only tools is accepted', () => {
    expect(() => validateBypassTemplate('cli:claude', [...claude, '--allowedTools', 'Read,Grep'])).not.toThrow();
  });

  const codex = DEFAULT_CLI_BYPASS_TEMPLATES['cli:codex'];
  it.each([
    ['--sandbox', 'workspace-write'],
    ['--sandbox', 'danger-full-access'],
    ['--full-auto'],
    ['--dangerously-bypass-approvals-and-sandbox'],
    ['-c', 'features.shell_tool=true'],
    ['-c', 'sandbox_mode="workspace-write"'],
    ['--config', 'features.apply_patch_freeform=true'],
    ['-c', 'features.unified_exec=true'],
  ])('Codex %s is rejected', (...extra) => {
    const t = [...codex];
    t.splice(t.length - 1, 0, ...extra);
    expect(() => validateBypassTemplate('cli:codex', t)).toThrow(TypeError);
  });

  it('Codex without the read-only sandbox or with the shell tool left on is rejected', () => {
    const noSandbox = [...codex];
    noSandbox.splice(noSandbox.indexOf('--sandbox'), 2);
    expect(() => validateBypassTemplate('cli:codex', noSandbox)).toThrow(TypeError);
    const shellOn = codex.filter((a, i) => a !== 'features.shell_tool=false' && !(a === '-c' && codex[i + 1] === 'features.shell_tool=false'));
    expect(() => validateBypassTemplate('cli:codex', shellOn)).toThrow(TypeError);
  });

  const gemini = DEFAULT_CLI_BYPASS_TEMPLATES['cli:gemini'];
  it.each([['--yolo'], ['-y'], ['--approval-mode', 'yolo'], ['--approval-mode', 'auto_edit'], ['--allowed-tools', 'run_shell_command'], ['--allowed-tools', 'write_file'], ['--include-directories', '/']])(
    'Gemini CLI %s is rejected',
    (...extra) => {
      expect(() => validateBypassTemplate('cli:gemini', [...gemini, ...extra])).toThrow(TypeError);
    },
  );

  it('still rejects a shell string and unknown providers', () => {
    expect(() => validateBypassTemplate('cli:claude', 'claude -p --tools Read')).toThrow(TypeError);
    expect(() => validateBypassTemplate('cli:nope', ['-p'])).toThrow(TypeError);
  });
});

describe('the runner with bypass off is exactly LCLI-002', () => {
  it.each(CLI_PROVIDER_IDS)('%s runs the no-tools template from a temp directory outside the repo', async (id) => {
    const { provider, cliCalls, settings } = build(id, { bypass: false });
    await run(provider);
    const [call] = cliCalls();
    expect(call.args).toEqual([...DEFAULT_CLI_TEMPLATES[id]]);
    expect(call.options.shell).toBe(false);
    expect(isInside(REPO_ROOT, call.options.cwd)).toBe(false);
    expect(isInside(os.tmpdir(), call.options.cwd)).toBe(true);
    if (id === 'cli:gemini') expect(settings()).toEqual(JSON.parse(JSON.stringify(GEMINI_NO_TOOLS_SETTINGS)));
    expect(provider.describe().bypass).toBe(false);
  });
});

describe('the runner with bypass on', () => {
  it.each(CLI_PROVIDER_IDS)('%s runs the read-only bypass template with the repo root as cwd, no shell', async (id) => {
    const { provider, cliCalls, settings } = build(id, { bypass: true });
    await run(provider);
    const [call] = cliCalls();
    expect(call.args).toEqual([...DEFAULT_CLI_BYPASS_TEMPLATES[id]]);
    expect(call.options.shell).toBe(false);
    expect(path.resolve(call.options.cwd)).toBe(path.resolve(REPO_ROOT));
    if (id === 'cli:gemini') {
      expect(settings()).toEqual(JSON.parse(JSON.stringify(GEMINI_READ_ONLY_SETTINGS)));
      // the settings file is not written into the repo
      expect(isInside(REPO_ROOT, call.options.env.GEMINI_CLI_SYSTEM_SETTINGS_PATH)).toBe(false);
    }
    expect(provider.describe().bypass).toBe(true);
  });

  it('Claude Code args enable only Read/Grep/Glob', async () => {
    const { provider, cliCalls } = build('cli:claude', { bypass: true });
    await run(provider);
    const { args } = cliCalls()[0];
    expect(flagValues(args, '--tools')).toEqual(['Read', 'Grep', 'Glob']);
    for (const tool of WRITE_TOOLS) expect(args.join(' ')).not.toMatch(new RegExp(`\\b${tool}\\b`));
  });

  it('a stored bypass template that enables a write tool is refused and nothing is spawned', async () => {
    const bad = [...DEFAULT_CLI_BYPASS_TEMPLATES['cli:claude']];
    bad[bad.indexOf('--tools') + 1] = 'Read,Write,Bash';
    const { provider, cliCalls } = build('cli:claude', { bypass: true, bypassArgs: bad });
    const err = await run(provider).catch((e) => e);
    expect(err.code).toBe(CLI_ERROR_CODES.BAD_TEMPLATE);
    expect(cliCalls()).toHaveLength(0);
  });

  it('without a repo root the run is refused', async () => {
    const { provider, cliCalls } = build('cli:claude', { bypass: true, repoPath: null });
    const err = await run(provider).catch((e) => e);
    expect(err.code).toBe(CLI_ERROR_CODES.BYPASS_NO_REPO);
    expect(cliCalls()).toHaveLength(0);
  });

  it('a run whose expected bypass state differs from the setting is refused', async () => {
    const on = build('cli:claude', { bypass: true });
    expect((await run(on.provider, { expectBypass: false }).catch((e) => e)).code).toBe(CLI_ERROR_CODES.BYPASS_CHANGED);
    const off = build('cli:claude', { bypass: false });
    expect((await run(off.provider, { expectBypass: true }).catch((e) => e)).code).toBe(CLI_ERROR_CODES.BYPASS_CHANGED);
    expect(on.cliCalls()).toHaveLength(0);
    expect(off.cliCalls()).toHaveLength(0);
  });
});
