// TOOLS-005 (epic 36 §6): Settings help explains AI tool access (the scopes,
// what each exposes, the MCP setup) and the glossary has "Tool call" and
// "Scope".
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getMetric, metricsForScreen } from '../../../../src/shared/help/glossary.js';
import { validateHelp } from '../../../../src/shared/help/helpContent.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const md = fs.readFileSync(path.join(ROOT, 'src/shared/help/screens/settings.md'), 'utf8');

describe('Settings help: AI tool access', () => {
  it('has an AI tool access part naming the four scopes, what each exposes and the MCP setup', () => {
    const start = md.indexOf('### AI tool access');
    expect(start).toBeGreaterThan(-1);
    const part = md.slice(start, md.indexOf('\n## ', start));
    for (const s of ['**metrics**', '**raw**', '**source**', '**ai**']) expect(part).toContain(s);
    expect(part).toMatch(/metric_\*|report_\*/);
    expect(part).toMatch(/file contents/i);
    expect(part).toMatch(/guard/i);
    expect(part).toContain('Connect an external agent');
    expect(part).toContain('Recent tool calls');
    expect(part).toMatch(/Claude Code[\s\S]*Codex[\s\S]*Cursor/);
    expect(part).toMatch(/MCP/);
    expect(part).toContain('tool-calls.jsonl');
    expect(md).toContain('**AI tool access**');
  });

  it('still parses as a valid help file', () => {
    expect(validateHelp('settings', md)).toEqual([]);
  });

  it('glossary has "Tool call" and "Scope" on Settings', () => {
    const call = getMetric('tool_call');
    const scope = getMetric('tool_scope');
    expect(call?.name).toBe('Tool call');
    expect(scope?.name).toBe('Scope');
    const onSettings = metricsForScreen('settings').map((m) => m.id);
    expect(onSettings).toEqual(expect.arrayContaining(['tool_call', 'tool_scope']));
    expect(scope.long).toMatch(/metrics[\s\S]*raw[\s\S]*source[\s\S]*ai/);
  });
});
