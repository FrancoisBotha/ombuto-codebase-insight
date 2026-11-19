// Command templates for the local CLI providers (epic 13 LCLI-002, FR-083).
//
// A template is the CLI's argument list, stored as an array of strings (never
// a shell string): it is handed to child_process.spawn as-is, with no shell,
// so nothing in it is ever interpreted by cmd.exe or sh. The prompt goes in
// one of two ways:
//   - by default on stdin (nothing in the arguments carries it);
//   - or, when the template holds the PROMPT_PLACEHOLDER as one whole
//     argument, as that single argument.
//
// The bypass templates (LCLI-003, below) are the exception: used only while
// the cliBypassGuard setting is on, they enable read-only tools and nothing
// else, and are checked by validateBypassTemplate.
//
// The defaults are the guardrails-on templates: every tool is turned off, no
// MCP server is loaded, and no repository path is passed. The runner starts
// the CLI in an empty temp directory outside the repo (./cliProvider.js), so
// the CLI only ever sees the guarded prompt. CLI flags change between
// versions, so templates are editable in settings (providerSettingsStore.js)
// and can be reset to these defaults.
//
// This module has no imports from settings, so the settings store can import
// it.

/** The CLI provider ids, in display order. */
export const CLI_PROVIDER_IDS = Object.freeze(['cli:claude', 'cli:codex', 'cli:gemini']);

/** True for a CLI provider id ('cli:claude' | 'cli:codex' | 'cli:gemini'). */
export const isCliProviderId = (id) => CLI_PROVIDER_IDS.includes(id);

/** 'cli:claude' -> 'claude' (the cliDetect.js id). */
export const cliIdOf = (providerId) => String(providerId).replace(/^cli:/, '');

/** A whole argument equal to this is replaced by the prompt; otherwise the prompt goes on stdin. */
export const PROMPT_PLACEHOLDER = '{prompt}';

/** Run timeout bounds and default, in milliseconds (NFR-022). */
export const DEFAULT_CLI_TIMEOUT_MS = 120_000;
export const MIN_CLI_TIMEOUT_MS = 5_000;
export const MAX_CLI_TIMEOUT_MS = 30 * 60_000;

/** A template longer than this is refused. */
export const MAX_TEMPLATE_ARGS = 64;
const MAX_ARG_LENGTH = 4096;

/** An MCP server name that never exists: allowing only it allows none (Gemini CLI). */
export const NO_MCP_SERVER = 'codebase-insight-no-mcp';

/**
 * The flag groups each default template uses to turn tools off. Each group is
 * a run of consecutive arguments. Exported so tests can prove they are there.
 */
export const NO_TOOLS_ARGS = Object.freeze({
  // Claude Code: `--tools ""` disables every built-in tool; --strict-mcp-config
  // with no --mcp-config loads no MCP server; no skills or slash commands.
  'cli:claude': Object.freeze([
    Object.freeze(['--tools', '']),
    Object.freeze(['--strict-mcp-config']),
    Object.freeze(['--disable-slash-commands']),
  ]),
  // Codex: read-only sandbox, and the shell, web search, image and MCP tools off.
  'cli:codex': Object.freeze([
    Object.freeze(['--sandbox', 'read-only']),
    Object.freeze(['-c', 'features.shell_tool=false']),
    Object.freeze(['-c', 'tools.web_search=false']),
    Object.freeze(['-c', 'features.view_image_tool=false']),
    Object.freeze(['-c', 'mcp_servers={}']),
  ]),
  // Gemini CLI: no extensions, no MCP server, no auto-approval. The built-in
  // tools are also excluded through the settings file the runner writes
  // (GEMINI_NO_TOOLS_SETTINGS), since Gemini CLI has no flag for that.
  'cli:gemini': Object.freeze([
    Object.freeze(['--approval-mode', 'default']),
    Object.freeze(['--extensions', 'none']),
    Object.freeze(['--allowed-mcp-server-names', NO_MCP_SERVER]),
  ]),
});

/** Gemini CLI's built-in tools, all excluded with guardrails on. */
export const GEMINI_BUILTIN_TOOLS = Object.freeze([
  'list_directory',
  'read_file',
  'read_many_files',
  'write_file',
  'replace',
  'glob',
  'search_file_content',
  'run_shell_command',
  'web_fetch',
  'google_web_search',
  'save_memory',
  'write_todos',
]);

/** Gemini CLI system settings the runner points GEMINI_CLI_SYSTEM_SETTINGS_PATH at. */
export const GEMINI_NO_TOOLS_SETTINGS = Object.freeze({
  tools: { core: [], exclude: [...GEMINI_BUILTIN_TOOLS] },
  mcp: { allowed: [NO_MCP_SERVER] },
});

const freezeTemplate = (args) => Object.freeze(args);

/** The guardrails-on default template per CLI provider. The prompt goes on stdin. */
export const DEFAULT_CLI_TEMPLATES = Object.freeze({
  'cli:claude': freezeTemplate(['-p', '--output-format', 'json', ...NO_TOOLS_ARGS['cli:claude'].flat()]),
  'cli:codex': freezeTemplate([
    'exec',
    '--skip-git-repo-check',
    '--color',
    'never',
    ...NO_TOOLS_ARGS['cli:codex'].flat(),
    '-', // read the prompt from stdin
  ]),
  'cli:gemini': freezeTemplate(['--output-format', 'json', ...NO_TOOLS_ARGS['cli:gemini'].flat()]),
});

// --- Bypass mode: "Let the CLI read the repo directly" (LCLI-003, FR-084) -----
//
// With the cliBypassGuard setting on, the runner uses a separate bypass
// template per CLI, run from the repo root, that enables read-only tools only.
// Write, edit and shell/exec tools are never enabled: validateBypassTemplate
// refuses any template that would enable them, and the settings store and the
// runner both call it.

/** The read-only tools bypass mode may enable, per CLI. */
export const READ_ONLY_TOOLS = Object.freeze({
  'cli:claude': Object.freeze(['Read', 'Grep', 'Glob']),
  // Codex has no read-only tool list: it reads through its sandboxed shell,
  // which stays off. Bypass mode only gives it the repo root as cwd.
  'cli:codex': Object.freeze([]),
  'cli:gemini': Object.freeze(['read_file', 'read_many_files', 'list_directory', 'glob', 'search_file_content']),
});

/** Gemini CLI system settings for bypass mode: the read-only built-in tools, everything else excluded. */
export const GEMINI_READ_ONLY_SETTINGS = Object.freeze({
  tools: {
    core: [...READ_ONLY_TOOLS['cli:gemini']],
    exclude: GEMINI_BUILTIN_TOOLS.filter((t) => !READ_ONLY_TOOLS['cli:gemini'].includes(t)),
  },
  mcp: { allowed: [NO_MCP_SERVER] },
});

/** The bypass template per CLI provider. The prompt goes on stdin. */
export const DEFAULT_CLI_BYPASS_TEMPLATES = Object.freeze({
  'cli:claude': freezeTemplate([
    '-p',
    '--output-format',
    'json',
    '--tools',
    READ_ONLY_TOOLS['cli:claude'].join(','),
    '--allowedTools',
    READ_ONLY_TOOLS['cli:claude'].join(','),
    '--permission-mode',
    'default',
    '--strict-mcp-config',
    '--disable-slash-commands',
  ]),
  'cli:codex': DEFAULT_CLI_TEMPLATES['cli:codex'],
  'cli:gemini': DEFAULT_CLI_TEMPLATES['cli:gemini'],
});

/** Flags no bypass template may hold: they grant write, shell or extra access. */
const FORBIDDEN_BYPASS_FLAGS = Object.freeze([
  '--dangerously-skip-permissions',
  '--allow-dangerously-skip-permissions',
  '--dangerously-bypass-approvals-and-sandbox',
  '--full-auto',
  '--yolo',
  '-y',
  '--add-dir',
  '--include-directories',
  '--mcp-config',
  '--settings',
  '--plugin-dir',
  '--agents',
  '--enable',
  '--search',
]);

/** The only --permission-mode / --approval-mode values allowed: neither auto-approves edits. */
const SAFE_MODES = Object.freeze(['default', 'plan']);

/** Claude Code / Gemini CLI flags that list tools; every listed tool must be read-only. */
const TOOL_LIST_FLAGS = Object.freeze({
  'cli:claude': Object.freeze(['--tools', '--allowedTools', '--allowed-tools']),
  'cli:codex': Object.freeze([]),
  'cli:gemini': Object.freeze(['--allowed-tools']),
});

/** Codex -c keys that touch tools, the sandbox or approvals. */
const RISKY_CODEX_KEY = /shell|exec|patch|sandbox|approval|web_search|mcp|tool|network|writable/i;

/** `--flag value` or `--flag=value`: [{index, flag, value}] for every occurrence. */
function occurrences(args, flag) {
  const out = [];
  args.forEach((arg, i) => {
    if (arg === flag) out.push({ index: i, value: args[i + 1] });
    else if (arg.startsWith(`${flag}=`)) out.push({ index: i, value: arg.slice(flag.length + 1), inline: true });
  });
  return out;
}

/** The values a tool-list flag takes: its inline value, or the following arguments up to the next flag. */
function toolListValues(args, { index, value, inline }) {
  const raw = [];
  if (inline) raw.push(value);
  else for (let i = index + 1; i < args.length && !args[i].startsWith('-') && args[i] !== PROMPT_PLACEHOLDER; i += 1) raw.push(args[i]);
  return raw.flatMap((v) => v.split(/[\s,]+/)).filter((v) => v !== '');
}

const unquote = (v) => String(v ?? '').trim().replace(/^(['"])(.*)\1$/, '$2');

/** Throws unless every Codex config override is safe. */
function checkCodexConfig(args) {
  const overrides = [...occurrences(args, '-c'), ...occurrences(args, '--config')];
  for (const { value } of overrides) {
    const text = String(value ?? '');
    const eq = text.indexOf('=');
    const key = (eq < 0 ? text : text.slice(0, eq)).trim();
    const val = eq < 0 ? '' : unquote(text.slice(eq + 1));
    if (!RISKY_CODEX_KEY.test(key)) continue;
    if (val === 'false') continue;
    if (key === 'mcp_servers' && val === '{}') continue;
    if (key === 'sandbox_mode' && val === 'read-only') continue;
    throw new TypeError(`The bypass template cannot set ${key}=${val}: only read-only tools are allowed`);
  }
  const sandbox = [...occurrences(args, '--sandbox'), ...occurrences(args, '-s')];
  if (sandbox.length === 0) throw new TypeError('The Codex bypass template must keep --sandbox read-only');
  for (const { value } of sandbox) {
    if (value !== 'read-only') throw new TypeError('The Codex bypass template must use --sandbox read-only');
  }
  const shellOff = overrides.some(({ value }) => /^features\.shell_tool\s*=\s*false$/.test(String(value ?? '').trim()));
  if (!shellOff) throw new TypeError('The Codex bypass template must keep the shell tool off (-c features.shell_tool=false)');
}

/**
 * Checks a bypass template: everything validateCliTemplate checks, and that it
 * enables read-only tools only. Throws a TypeError naming the problem for a
 * write, edit or shell/exec tool, an auto-approving mode, a flag that grants
 * extra access, or (Claude Code) a missing --tools list. Returns a plain copy.
 *
 * @param {string} id  the CLI provider id
 * @param {unknown} args
 * @returns {string[]}
 */
export function validateBypassTemplate(id, args) {
  if (!isCliProviderId(id)) throw new TypeError(`Unknown CLI provider: ${id}`);
  const checked = validateCliTemplate(args);

  for (const flag of FORBIDDEN_BYPASS_FLAGS) {
    if (occurrences(checked, flag).length > 0) throw new TypeError(`The bypass template cannot use ${flag}: only read-only tools are allowed`);
  }
  for (const flag of ['--permission-mode', '--approval-mode']) {
    for (const { value } of occurrences(checked, flag)) {
      if (!SAFE_MODES.includes(value)) throw new TypeError(`The bypass template cannot use ${flag} ${value ?? ''}`.trim());
    }
  }

  const allowed = READ_ONLY_TOOLS[id];
  for (const flag of TOOL_LIST_FLAGS[id]) {
    for (const at of occurrences(checked, flag)) {
      const tools = toolListValues(checked, at);
      const bad = tools.find((t) => !allowed.includes(t));
      if (bad !== undefined) throw new TypeError(`The bypass template cannot enable ${bad}: only ${allowed.join(', ')} are allowed`);
    }
  }

  if (id === 'cli:claude') {
    // Without --tools Claude Code enables every built-in tool.
    if (occurrences(checked, '--tools').length === 0) {
      throw new TypeError(`The Claude Code bypass template must list its tools with --tools (only ${allowed.join(', ')})`);
    }
  }
  if (id === 'cli:codex') checkCodexConfig(checked);
  return checked;
}

/**
 * Checks a template and returns a plain copy. Throws a TypeError for a shell
 * string, a non-string or over-long argument, a NUL character, or a
 * placeholder that is repeated or embedded in a larger argument.
 *
 * @param {unknown} args
 * @returns {string[]}
 */
export function validateCliTemplate(args) {
  if (!Array.isArray(args)) {
    throw new TypeError('A CLI command template must be an array of arguments, not a shell string');
  }
  if (args.length > MAX_TEMPLATE_ARGS) throw new TypeError(`A CLI command template can have at most ${MAX_TEMPLATE_ARGS} arguments`);
  let placeholders = 0;
  for (const arg of args) {
    if (typeof arg !== 'string') throw new TypeError('Every CLI template argument must be a string');
    if (arg.length > MAX_ARG_LENGTH) throw new TypeError(`A CLI template argument can be at most ${MAX_ARG_LENGTH} characters`);
    if (arg.includes('\0')) throw new TypeError('A CLI template argument cannot contain a NUL character');
    if (arg === PROMPT_PLACEHOLDER) placeholders += 1;
    else if (arg.includes(PROMPT_PLACEHOLDER)) {
      throw new TypeError(`${PROMPT_PLACEHOLDER} must be a whole argument on its own`);
    }
  }
  if (placeholders > 1) throw new TypeError(`${PROMPT_PLACEHOLDER} can appear only once`);
  return [...args];
}

/**
 * The arguments to run and the stdin text: the placeholder argument replaced
 * by the prompt (stdin then null), or the arguments unchanged and the prompt
 * on stdin.
 *
 * @param {string[]} args  a validated template
 * @param {string} prompt
 * @returns {{args: string[], stdin: string|null}}
 */
export function renderTemplate(args, prompt) {
  const at = args.indexOf(PROMPT_PLACEHOLDER);
  if (at < 0) return { args: [...args], stdin: prompt };
  const out = [...args];
  out[at] = prompt;
  return { args: out, stdin: null };
}

const JSON_FORMATS = new Set(['json', 'stream-json']);

/** True when the template asks the CLI for JSON output (--output-format json, --json). */
export function templateWantsJson(args) {
  if (!Array.isArray(args)) return false;
  return args.some((arg, i) => {
    if (arg === '--json') return true;
    if (arg === '--output-format') return JSON_FORMATS.has(args[i + 1]);
    const m = /^--output-format=(.+)$/.exec(arg);
    return m ? JSON_FORMATS.has(m[1]) : false;
  });
}
