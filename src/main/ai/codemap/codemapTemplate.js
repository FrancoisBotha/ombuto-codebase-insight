// The code map template (epic 26 §3, NFR-050): the CLI arguments of one code
// map run, derived from that CLI's bypass template (the stored one, or the
// default) and checked with validateBypassTemplate before and after, so a
// code map run never enables write, edit, shell or MCP tools.
//
// - Claude Code: the bypass template's read-only tools (Read, Grep, Glob)
//   with --output-format stream-json --verbose, so progress can report the
//   tool calls.
// - Gemini CLI: the bypass template plus --allowed-tools for the read-only
//   built-in tools; the runner writes GEMINI_READ_ONLY_SETTINGS as the system
//   settings file, which excludes every other built-in tool.
// - Codex is unsupported (in bypass mode its shell is off, so it cannot read
//   files), and so is every provider that is not a local CLI.
//
// The template applies to the run it is built for; nothing here changes the
// cliBypassGuard setting or the stored templates.
import {
  DEFAULT_CLI_BYPASS_TEMPLATES,
  GEMINI_READ_ONLY_SETTINGS,
  READ_ONLY_TOOLS,
  validateBypassTemplate,
} from '../providers/cli/cliTemplates.js';

/** The providers a code map can run with, in display order. */
export const CODEMAP_PROVIDERS = Object.freeze(['cli:claude', 'cli:gemini']);

/** True for a provider id a code map can run with. */
export const isCodemapProvider = (id) => CODEMAP_PROVIDERS.includes(id);

/** An error with a code: 'unsupported_provider' or 'invalid_template'. */
export class CodemapTemplateError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'CodemapTemplateError';
    this.code = code;
  }
}

/** The arguments without any --output-format / --verbose, then the stream-json pair. */
function withStreamJson(args) {
  const out = [];
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === '--output-format') {
      i += 1; // and its value
      continue;
    }
    if (a.startsWith('--output-format=') || a === '--verbose') continue;
    out.push(a);
  }
  return [...out, '--output-format', 'stream-json', '--verbose'];
}

/** The arguments with --allowed-tools for Gemini's read-only built-ins, when none is listed yet. */
function withGeminiReadOnly(args) {
  if (args.some((a) => a === '--allowed-tools' || a.startsWith('--allowed-tools='))) return [...args];
  return [...args, '--allowed-tools', READ_ONLY_TOOLS['cli:gemini'].join(',')];
}

/**
 * The template of one code map run.
 *
 * @param {string} id  the provider id
 * @param {string[]} [bypassArgs]  the CLI's stored bypass template (default: the shipped one)
 * @returns {{provider: string, args: string[], streamJson: boolean, geminiSettings: object|null}}
 * @throws {CodemapTemplateError}
 */
export function buildCodemapTemplate(id, bypassArgs) {
  if (!isCodemapProvider(id)) {
    throw new CodemapTemplateError(
      `A code map needs Claude Code or Gemini CLI; ${id || 'this provider'} cannot read the repository with read-only tools.`,
      'unsupported_provider',
    );
  }
  const check = (args) => {
    try {
      return validateBypassTemplate(id, args);
    } catch (err) {
      throw new CodemapTemplateError(`The code map template is not read-only: ${err.message}`, 'invalid_template');
    }
  };
  const base = check(bypassArgs ?? DEFAULT_CLI_BYPASS_TEMPLATES[id]);
  if (id === 'cli:claude') {
    return { provider: id, args: check(withStreamJson(base)), streamJson: true, geminiSettings: null };
  }
  return {
    provider: id,
    args: check(withGeminiReadOnly(base)),
    streamJson: false,
    geminiSettings: JSON.parse(JSON.stringify(GEMINI_READ_ONLY_SETTINGS)),
  };
}
