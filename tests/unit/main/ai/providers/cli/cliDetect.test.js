// LCLI-001 — detection of the Claude Code, Codex and Gemini CLIs. Every
// child_process call is stubbed: no real binary is ever run.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('node:child_process', () => ({ execFile: vi.fn() }));

const { execFile } = await import('node:child_process');
const {
  CLI_DEFINITIONS,
  detectClis,
  detectCli,
  buildProbeEnv,
  parseVersion,
  resolveWindowsShim,
} = await import('../../../../../../src/main/ai/providers/cli/cliDetect.js');

/** Every execFile call, for asserting the shell is never used. */
function allCalls() {
  return execFile.mock.calls.map(([file, args, options]) => ({ file, args, options }));
}

function expectNoShell() {
  expect(execFile).toHaveBeenCalled();
  for (const { args, options } of allCalls()) {
    expect(Array.isArray(args)).toBe(true);
    expect(options).toBeTruthy();
    expect(options.shell).toBe(false);
    expect(options.shell).not.toBe(true);
  }
}

/**
 * Scripts the execFile stub. `handlers(file, args)` returns
 * { stdout } | { error } | 'hang'.
 */
function scriptExec(handler) {
  execFile.mockImplementation((file, args, options, callback) => {
    const result = handler(file, args, options);
    if (result === 'hang') return { kill() {} };
    queueMicrotask(() => {
      if (result?.error) callback(result.error, '', '');
      else callback(null, result?.stdout ?? '', '');
    });
    return { kill() {} };
  });
}

/** A fake fs with no files unless listed. */
function makeFs(files = {}) {
  return {
    existsSync: (p) => Object.prototype.hasOwnProperty.call(files, normalise(p)),
    readFileSync: (p) => {
      const key = normalise(p);
      if (!Object.prototype.hasOwnProperty.call(files, key)) {
        const err = new Error(`ENOENT: ${p}`);
        err.code = 'ENOENT';
        throw err;
      }
      return files[key];
    },
  };
}
function normalise(p) {
  return String(p).replace(/\\/g, '/');
}

const POSIX_HOME = '/home/dev';
const POSIX_PATHS = {
  claude: '/usr/local/bin/claude',
  codex: '/usr/local/bin/codex',
  gemini: '/usr/local/bin/gemini',
};
const VERSIONS = {
  claude: '2.0.14 (Claude Code)\n',
  codex: 'codex-cli 0.46.0\n',
  gemini: '0.9.0\n',
};

function posixAllInstalled(file, args) {
  if (file === 'which') {
    const p = POSIX_PATHS[args[0]];
    return p ? { stdout: `${p}\n` } : { error: Object.assign(new Error('not found'), { code: 1 }) };
  }
  const id = Object.keys(POSIX_PATHS).find((k) => POSIX_PATHS[k] === file);
  if (id && args[0] === '--version') return { stdout: VERSIONS[id] };
  return { error: new Error(`unexpected ${file}`) };
}

const baseOptions = (extra = {}) => ({
  platform: 'linux',
  env: { PATH: '/usr/local/bin:/usr/bin', HOME: POSIX_HOME },
  homedir: POSIX_HOME,
  fs: makeFs(),
  timeoutMs: 200,
  ...extra,
});

beforeEach(() => {
  execFile.mockReset();
});

describe('CLI definitions', () => {
  it('covers claude, codex and gemini with their install commands', () => {
    const byId = Object.fromEntries(CLI_DEFINITIONS.map((d) => [d.id, d]));
    expect(Object.keys(byId).sort()).toEqual(['claude', 'codex', 'gemini']);
    expect(byId.claude.installCommand).toBe('npm i -g @anthropic-ai/claude-code');
    expect(byId.codex.installCommand).toBe('npm i -g @openai/codex');
    expect(byId.gemini.installCommand).toBe('npm i -g @google/gemini-cli');
    expect(byId.claude.displayName).toBe('Claude Code');
    expect(byId.codex.displayName).toBe('Codex');
    expect(byId.gemini.displayName).toBe('Gemini CLI');
  });
});

describe('detectClis — installed', () => {
  it('reports id, display name, installed, absolute path, version, signedIn and install command', async () => {
    scriptExec(posixAllInstalled);
    const results = await detectClis(baseOptions());
    expect(results.map((r) => r.id)).toEqual(['claude', 'codex', 'gemini']);
    for (const r of results) {
      expect(Object.keys(r).sort()).toEqual(
        ['displayName', 'id', 'installCommand', 'installed', 'path', 'signedIn', 'version'].sort(),
      );
      expect(r.installed).toBe(true);
      expect(r.path).toBe(POSIX_PATHS[r.id]);
      expect(typeof r.installCommand).toBe('string');
      expect([true, false, 'unknown']).toContain(r.signedIn);
    }
    const byId = Object.fromEntries(results.map((r) => [r.id, r]));
    expect(byId.claude.version).toBe('2.0.14');
    expect(byId.codex.version).toBe('0.46.0');
    expect(byId.gemini.version).toBe('0.9.0');
    expectNoShell();
  });

  it('probes with an argument array and shell: false', async () => {
    scriptExec(posixAllInstalled);
    await detectClis(baseOptions());
    const versionCalls = allCalls().filter((c) => c.args.includes('--version'));
    expect(versionCalls).toHaveLength(3);
    for (const c of versionCalls) {
      expect(c.args).toEqual(['--version']);
      expect(c.options.shell).toBe(false);
      expect(c.options.timeout).toBeGreaterThan(0);
    }
    expectNoShell();
  });

  it('reports signedIn true when the CLI credential file is present', async () => {
    scriptExec(posixAllInstalled);
    const fs = makeFs({
      [`${POSIX_HOME}/.claude/.credentials.json`]: JSON.stringify({ claudeAiOauth: { accessToken: 'x' } }),
      [`${POSIX_HOME}/.codex/auth.json`]: JSON.stringify({ tokens: { access_token: 'y' } }),
      [`${POSIX_HOME}/.gemini/oauth_creds.json`]: JSON.stringify({ access_token: 'z', refresh_token: 'r' }),
    });
    const results = await detectClis(baseOptions({ fs }));
    for (const r of results) expect(r.signedIn).toBe(true);
    expectNoShell();
  });
});

describe('detectClis — missing', () => {
  it('reports installed=false, path=null, version=null and the install command', async () => {
    scriptExec((file) => {
      if (file === 'which') return { error: Object.assign(new Error('not found'), { code: 1 }) };
      return { error: new Error('should not run') };
    });
    const results = await detectClis(baseOptions());
    const byId = Object.fromEntries(results.map((r) => [r.id, r]));
    for (const r of results) {
      expect(r.installed).toBe(false);
      expect(r.path).toBeNull();
      expect(r.version).toBeNull();
      expect(r.signedIn).toBe('unknown');
    }
    expect(byId.claude.installCommand).toBe('npm i -g @anthropic-ai/claude-code');
    expect(byId.codex.installCommand).toBe('npm i -g @openai/codex');
    expect(byId.gemini.installCommand).toBe('npm i -g @google/gemini-cli');
    expect(allCalls().some((c) => c.args.includes('--version'))).toBe(false);
    expectNoShell();
  });

  it('treats a spawn error (no `which`) as missing instead of throwing', async () => {
    execFile.mockImplementation(() => {
      throw Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' });
    });
    const results = await detectClis(baseOptions());
    for (const r of results) expect(r.installed).toBe(false);
  });
});

describe('detectClis — timed out', () => {
  it('a hung path lookup yields installed=false without throwing', async () => {
    scriptExec(() => 'hang');
    const started = Date.now();
    const results = await detectClis(baseOptions({ timeoutMs: 30 }));
    expect(Date.now() - started).toBeLessThan(2000);
    for (const r of results) {
      expect(r.installed).toBe(false);
      expect(r.version).toBeNull();
    }
    expectNoShell();
  });

  it('a hung version probe yields version=null without throwing', async () => {
    scriptExec((file, args) => (args[0] === '--version' ? 'hang' : posixAllInstalled(file, args)));
    const results = await detectClis(baseOptions({ timeoutMs: 30 }));
    for (const r of results) {
      expect(r.installed).toBe(true);
      expect(r.version).toBeNull();
    }
    expectNoShell();
  });

  it('a failing version probe yields version=null', async () => {
    scriptExec((file, args) =>
      args[0] === '--version' ? { error: new Error('boom') } : posixAllInstalled(file, args),
    );
    const r = await detectCli('codex', baseOptions());
    expect(r.installed).toBe(true);
    expect(r.version).toBeNull();
  });

  it('every probe is given a short timeout', async () => {
    scriptExec(posixAllInstalled);
    await detectClis(baseOptions({ timeoutMs: undefined }));
    for (const { options } of allCalls()) {
      expect(options.timeout).toBeGreaterThan(0);
      expect(options.timeout).toBeLessThanOrEqual(10000);
    }
  });
});

describe('detectClis — unknown sign-in', () => {
  it("reports 'unknown' when no credential file can be found", async () => {
    scriptExec(posixAllInstalled);
    const results = await detectClis(baseOptions());
    for (const r of results) expect(r.signedIn).toBe('unknown');
  });

  it("reports 'unknown' when the credential file is unreadable or malformed", async () => {
    scriptExec(posixAllInstalled);
    const fs = makeFs({
      [`${POSIX_HOME}/.claude/.credentials.json`]: '{not json',
      [`${POSIX_HOME}/.codex/auth.json`]: JSON.stringify({}),
      [`${POSIX_HOME}/.gemini/oauth_creds.json`]: '',
    });
    const results = await detectClis(baseOptions({ fs }));
    for (const r of results) expect(r.signedIn).toBe('unknown');
  });

  it("reports 'unknown' for Claude Code on macOS without a credential file (keychain)", async () => {
    scriptExec(posixAllInstalled);
    const r = await detectCli('claude', baseOptions({ platform: 'darwin' }));
    expect(r.signedIn).toBe('unknown');
  });

  it('never runs a login or auth command to guess the sign-in state', async () => {
    scriptExec(posixAllInstalled);
    await detectClis(baseOptions());
    for (const { args } of allCalls()) {
      expect(args.join(' ')).not.toMatch(/login|auth|whoami/i);
    }
  });
});

describe('Windows shims', () => {
  const WIN_HOME = 'C:\\Users\\dev';
  const NPM_DIR = 'C:\\Users\\dev\\AppData\\Roaming\\npm';
  const cmdShim = (rel) =>
    [
      '@ECHO off',
      'GOTO start',
      ':find_dp0',
      'SET dp0=%~dp0',
      'EXIT /b',
      ':start',
      'SETLOCAL',
      'CALL :find_dp0',
      '',
      'IF EXIST "%dp0%\\node.exe" (',
      '  SET "_prog=%dp0%\\node.exe"',
      ') ELSE (',
      '  SET "_prog=node"',
      '  SET PATHEXT=%PATHEXT:;.JS;=;%',
      ')',
      '',
      `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${rel}" %*`,
      '',
    ].join('\r\n');

  const claudeScript = `${NPM_DIR}\\node_modules\\@anthropic-ai\\claude-code\\cli.js`;
  const files = {
    [normalise(`${NPM_DIR}\\claude.cmd`)]: cmdShim('node_modules\\@anthropic-ai\\claude-code\\cli.js'),
    [normalise(claudeScript)]: '// cli',
  };

  function winHandler(file, args) {
    if (file === 'where.exe') {
      if (args[0] === 'claude') {
        // npm writes a sh script, a .cmd and a .ps1; only the .cmd is runnable.
        return { stdout: `${NPM_DIR}\\claude\r\n${NPM_DIR}\\claude.cmd\r\n` };
      }
      if (args[0] === 'codex') return { stdout: 'C:\\Tools\\codex.exe\r\n' };
      if (args[0] === 'node') return { stdout: 'C:\\Program Files\\nodejs\\node.exe\r\n' };
      return { error: Object.assign(new Error('INFO: Could not find files'), { code: 1 }) };
    }
    if (file === 'C:\\Program Files\\nodejs\\node.exe' && normalise(args[0]) === normalise(claudeScript)) {
      return { stdout: '2.0.14 (Claude Code)\r\n' };
    }
    if (file === 'C:\\Tools\\codex.exe') return { stdout: 'codex-cli 0.46.0\r\n' };
    return { error: new Error(`unexpected ${file} ${args.join(' ')}`) };
  }

  const winOptions = (extra = {}) => ({
    platform: 'win32',
    env: { Path: `${NPM_DIR};C:\\Tools`, PATHEXT: '.COM;.EXE;.BAT;.CMD', USERPROFILE: WIN_HOME },
    homedir: WIN_HOME,
    fs: makeFs(files),
    timeoutMs: 200,
    ...extra,
  });

  it('resolves a .cmd shim to node + script and an .exe directly, never with a shell', async () => {
    scriptExec(winHandler);
    const results = await detectClis(winOptions());
    const byId = Object.fromEntries(results.map((r) => [r.id, r]));
    expect(byId.claude).toMatchObject({ installed: true, path: `${NPM_DIR}\\claude.cmd`, version: '2.0.14' });
    expect(byId.codex).toMatchObject({ installed: true, path: 'C:\\Tools\\codex.exe', version: '0.46.0' });
    expect(byId.gemini).toMatchObject({ installed: false, path: null, version: null });
    // The .cmd file itself is never executed (that would need cmd.exe).
    for (const { file } of allCalls()) expect(file).not.toMatch(/\.(cmd|bat)$/i);
    expectNoShell();
  });

  it('resolveWindowsShim extracts the target script from an npm .cmd shim', () => {
    const target = resolveWindowsShim(`${NPM_DIR}\\claude.cmd`, { fs: makeFs(files) });
    expect(normalise(target.script)).toBe(normalise(claudeScript));
  });

  it('resolveWindowsShim returns null for an unrecognised .cmd', () => {
    const fs = makeFs({ [normalise('C:\\x\\odd.cmd')]: '@echo off\r\necho hi\r\n' });
    expect(resolveWindowsShim('C:\\x\\odd.cmd', { fs })).toBeNull();
  });

  it('a .cmd shim that cannot be resolved still reports installed with version=null', async () => {
    scriptExec(winHandler);
    const fs = makeFs({ [normalise(`${NPM_DIR}\\claude.cmd`)]: '@echo off\r\nsomething else\r\n' });
    const r = await detectCli('claude', winOptions({ fs }));
    expect(r.installed).toBe(true);
    expect(r.version).toBeNull();
    for (const { file } of allCalls()) expect(file).not.toMatch(/\.(cmd|bat)$/i);
  });
});

describe('probe environment — no key-store secrets', () => {
  it('passes an explicit env to every probe, without key-store values', async () => {
    scriptExec(posixAllInstalled);
    const keyStore = {
      getKey: (p) => ({ anthropic: 'sk-ant-secret', openai: 'sk-openai-secret', openrouter: null })[p],
    };
    const env = {
      PATH: '/usr/local/bin:/usr/bin',
      HOME: POSIX_HOME,
      SOME_VAR: 'sk-ant-secret', // a key-store value under any name is dropped
      ANTHROPIC_API_KEY: 'whatever',
      OPENAI_API_KEY: 'whatever',
      OPENROUTER_API_KEY: 'whatever',
      KEEP_ME: 'yes',
    };
    await detectClis(baseOptions({ env, keyStore }));
    for (const { options } of allCalls()) {
      expect(options.env).toBeTruthy();
      expect(options.env).not.toBe(process.env);
      const values = Object.values(options.env);
      expect(values).not.toContain('sk-ant-secret');
      expect(values).not.toContain('sk-openai-secret');
      expect(options.env.ANTHROPIC_API_KEY).toBeUndefined();
      expect(options.env.OPENAI_API_KEY).toBeUndefined();
      expect(options.env.OPENROUTER_API_KEY).toBeUndefined();
      expect(options.env.PATH).toBe('/usr/local/bin:/usr/bin');
      expect(options.env.KEEP_ME).toBe('yes');
    }
  });

  it('buildProbeEnv drops key-store values and API-key variables but keeps the rest', () => {
    const out = buildProbeEnv({
      env: { PATH: '/bin', A: 'secret-1', OPENAI_API_KEY: 'x', GEMINI_API_KEY: 'y', OK: '1' },
      excludeValues: ['secret-1'],
    });
    expect(out).toEqual({ PATH: '/bin', OK: '1' });
  });

  it('a throwing key store does not break detection', async () => {
    scriptExec(posixAllInstalled);
    const keyStore = {
      getKey: () => {
        throw new Error('locked');
      },
    };
    const results = await detectClis(baseOptions({ keyStore }));
    expect(results.every((r) => r.installed)).toBe(true);
  });
});

describe('parseVersion', () => {
  it('extracts the version number from typical outputs', () => {
    expect(parseVersion('2.0.14 (Claude Code)\n')).toBe('2.0.14');
    expect(parseVersion('codex-cli 0.46.0')).toBe('0.46.0');
    expect(parseVersion('0.9.0-preview.1\n')).toBe('0.9.0-preview.1');
    expect(parseVersion('')).toBeNull();
    expect(parseVersion(null)).toBeNull();
  });
});
