// CMAP-002 (epic 26 §3, NFR-050): the code map template. It is derived from
// each supported CLI's bypass template and must pass validateBypassTemplate,
// so a code map run never enables write, edit, shell or MCP tools. Codex and
// the non-CLI providers are refused as unsupported.
import { describe, it, expect } from 'vitest';
import {
  CODEMAP_PROVIDERS,
  buildCodemapTemplate,
  isCodemapProvider,
} from '../../../../../src/main/ai/codemap/codemapTemplate.js';
import {
  DEFAULT_CLI_BYPASS_TEMPLATES,
  GEMINI_BUILTIN_TOOLS,
  READ_ONLY_TOOLS,
  validateBypassTemplate,
} from '../../../../../src/main/ai/providers/cli/cliTemplates.js';

const WRITE_TOOLS = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Bash', 'WebFetch', 'Task', 'write_file', 'replace', 'run_shell_command'];

/** Every tool a template lists through a tool-list flag. */
function listedTools(args) {
  const out = [];
  args.forEach((a, i) => {
    if (['--tools', '--allowedTools', '--allowed-tools'].includes(a)) out.push(...String(args[i + 1] ?? '').split(/[\s,]+/).filter(Boolean));
    const m = /^--(?:tools|allowedTools|allowed-tools)=(.*)$/.exec(a);
    if (m) out.push(...m[1].split(/[\s,]+/).filter(Boolean));
  });
  return out;
}

describe('code map template (AC2)', () => {
  it('supports Claude Code and Gemini CLI only', () => {
    expect(CODEMAP_PROVIDERS).toEqual(['cli:claude', 'cli:gemini']);
    expect(isCodemapProvider('cli:claude')).toBe(true);
    expect(isCodemapProvider('cli:gemini')).toBe(true);
    for (const id of ['cli:codex', 'embedded', 'ollama', 'openrouter', 'direct', 'anthropic', '', null]) expect(isCodemapProvider(id), String(id)).toBe(false);
  });

  it('refuses cli:codex and non-CLI providers as unsupported', () => {
    for (const id of ['cli:codex', 'embedded', 'ollama', 'openrouter', 'direct']) {
      expect(() => buildCodemapTemplate(id), id).toThrow(expect.objectContaining({ code: 'unsupported_provider' }));
    }
  });

  it('Claude Code: Read, Grep, Glob with --output-format stream-json --verbose', () => {
    const t = buildCodemapTemplate('cli:claude');
    expect(t.provider).toBe('cli:claude');
    expect(t.streamJson).toBe(true);
    const at = t.args.indexOf('--output-format');
    expect(t.args[at + 1]).toBe('stream-json');
    expect(t.args.filter((a) => a === '--output-format')).toHaveLength(1);
    expect(t.args).toContain('--verbose');
    expect(t.args[t.args.indexOf('--tools') + 1]).toBe('Read,Grep,Glob');
    expect(t.args).toContain('--strict-mcp-config');
    expect(t.geminiSettings).toBeNull();
  });

  it('Gemini CLI: read-only built-in tools only, through the settings file', () => {
    const t = buildCodemapTemplate('cli:gemini');
    expect(t.streamJson).toBe(false);
    expect(t.geminiSettings.tools.core).toEqual([...READ_ONLY_TOOLS['cli:gemini']]);
    expect(t.geminiSettings.tools.exclude).toEqual(GEMINI_BUILTIN_TOOLS.filter((x) => !READ_ONLY_TOOLS['cli:gemini'].includes(x)));
    for (const tool of listedTools(t.args)) expect(READ_ONLY_TOOLS['cli:gemini']).toContain(tool);
    expect(t.args).toContain('--extensions');
  });

  it('derives from the stored bypass template and keeps its read-only check', () => {
    const custom = [...DEFAULT_CLI_BYPASS_TEMPLATES['cli:claude'], '--model', 'opus'];
    const t = buildCodemapTemplate('cli:claude', custom);
    expect(t.args).toContain('opus');
    expect(t.args[t.args.indexOf('--output-format') + 1]).toBe('stream-json');
    const inline = ['-p', '--output-format=json', '--tools', 'Read', '--permission-mode', 'default'];
    const t2 = buildCodemapTemplate('cli:claude', inline);
    expect(t2.args).not.toContain('--output-format=json');
    expect(t2.args[t2.args.indexOf('--output-format') + 1]).toBe('stream-json');
  });

  it('refuses a bypass template that would enable more than the read-only tools', () => {
    const bad = ['-p', '--tools', 'Read,Write', '--output-format', 'json'];
    expect(() => buildCodemapTemplate('cli:claude', bad)).toThrow(expect.objectContaining({ code: 'invalid_template' }));
    expect(() => buildCodemapTemplate('cli:claude', ['-p', '--dangerously-skip-permissions', '--tools', 'Read'])).toThrow(
      expect.objectContaining({ code: 'invalid_template' }),
    );
    expect(() => buildCodemapTemplate('cli:gemini', ['--yolo'])).toThrow(expect.objectContaining({ code: 'invalid_template' }));
  });
});

describe('NFR-050: a code map run never enables write, edit, shell or MCP tools', () => {
  for (const id of CODEMAP_PROVIDERS) {
    it(`${id}: the template passes validateBypassTemplate and allows only read-only tools`, () => {
      const t = buildCodemapTemplate(id);
      expect(() => validateBypassTemplate(id, t.args)).not.toThrow();
      const tools = listedTools(t.args);
      for (const tool of tools) expect(READ_ONLY_TOOLS[id], `${id} ${tool}`).toContain(tool);
      for (const tool of WRITE_TOOLS) expect(tools).not.toContain(tool);
      expect(t.args).not.toContain('--mcp-config');
      expect(t.args.some((a) => /dangerously|yolo|full-auto/.test(a))).toBe(false);
      if (t.geminiSettings) {
        for (const tool of t.geminiSettings.tools.core) expect(READ_ONLY_TOOLS[id]).toContain(tool);
        for (const tool of ['write_file', 'replace', 'run_shell_command', 'web_fetch', 'google_web_search', 'save_memory']) {
          expect(t.geminiSettings.tools.exclude).toContain(tool);
        }
        expect(t.geminiSettings.mcp.allowed).toHaveLength(1);
      }
    });
  }

  it('fails when a supported CLI template would allow more than the read-only tools', () => {
    for (const id of CODEMAP_PROVIDERS) {
      const base = [...DEFAULT_CLI_BYPASS_TEMPLATES[id]];
      const widened = id === 'cli:claude' ? base.map((a) => (a === 'Read,Grep,Glob' ? 'Read,Grep,Glob,Bash' : a)) : [...base, '--allowed-tools', 'run_shell_command'];
      expect(() => buildCodemapTemplate(id, widened), id).toThrow(expect.objectContaining({ code: 'invalid_template' }));
    }
  });
});
