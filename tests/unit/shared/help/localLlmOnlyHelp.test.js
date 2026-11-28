// LOCLLM-003 (epic 43 §2, §4): the Settings help and the help chatbot's
// Settings screen context describe the "Local LLM only" switch, what counts
// as an external LLM service, and what the switch does not cover (online
// dependency lookups, model downloads, the MCP server).
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateHelp } from '../../../../src/shared/help/helpContent.js';
import { buildScreenContext, CONTEXT_SCREENS, SCREEN_CONTEXT_MAX_TOKENS } from '../../../../src/main/help/screenContext.js';
import { estimateTokens } from '../../../../src/main/ai/retrieval.js';
import { createHelpHandlers } from '../../../../src/main/help/helpIpc.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const md = fs.readFileSync(path.join(ROOT, 'src/shared/help/screens/settings.md'), 'utf8');

/** Checks shared by the help file and the screen context: epic 43 §2 and §4. */
function expectDescribesLocalLlmOnly(text) {
  expect(text).toContain('Local LLM only');
  // The switch: where it is and what it does.
  expect(text).toMatch(/LLM Provider/);
  expect(text).toMatch(/Local · Embedded/);
  expect(text).toMatch(/Local only/); // the title-bar badge
  // What counts as external.
  for (const p of ['OpenRouter', 'Direct API', 'Local CLI', 'Claude Code', 'Codex', 'Gemini CLI']) expect(text, p).toContain(p);
  expect(text).toMatch(/Ollama/);
  for (const host of ['localhost', '127.0.0.1', '::1']) expect(text, host).toContain(host);
  // Out of scope.
  expect(text).toMatch(/Online dependency lookups/i);
  expect(text).toMatch(/model downloads?/i);
  expect(text).toMatch(/MCP/);
}

describe('Settings help: Local LLM only (LOCLLM-003)', () => {
  const start = md.indexOf('### Local LLM only');
  // The part runs to the next heading of any level.
  const next = start > -1 ? md.slice(start + 1).search(/\n#{2,3} /) : -1;
  const part = start > -1 ? md.slice(start, next > -1 ? start + 1 + next : undefined) : '';

  it('has a Local LLM only part describing the switch, what is external and what is out of scope', () => {
    expect(start).toBeGreaterThan(-1);
    expectDescribesLocalLlmOnly(part);
    expect(part).toMatch(/turn(ing)? it off/i);
  });

  it('names the switch in What this screen shows and answers it in Common questions', () => {
    const shows = md.slice(md.indexOf('## What this screen shows'), md.indexOf('## How to read it'));
    expect(shows).toContain('Local LLM only');
    const qa = md.slice(md.indexOf('## Common questions'));
    expect(qa).toContain('Local LLM only');
  });

  it('still parses as a valid help file', () => {
    expect(validateHelp('settings', md)).toEqual([]);
  });
});

describe('Settings screen context: Local LLM only (LOCLLM-003)', () => {
  it('Settings has a context builder that needs no repository database', () => {
    expect(CONTEXT_SCREENS).toContain('settings');
    const c = buildScreenContext(null, { screen: 'settings' });
    expect(c.screen).toBe('settings');
    expect(c.truncated).toBe(false);
    expect(estimateTokens(c.text)).toBeLessThanOrEqual(SCREEN_CONTEXT_MAX_TOKENS);
    expectDescribesLocalLlmOnly(c.text);
  });

  it('reports the switch state when it is given, and leaves it out otherwise', () => {
    expect(buildScreenContext(null, { screen: 'settings' }, { localLlmOnly: true }).facts.localLlmOnly).toBe(true);
    expect(buildScreenContext(null, { screen: 'settings' }, { localLlmOnly: true }).text).toMatch(/Local LLM only: on/);
    expect(buildScreenContext(null, { screen: 'settings' }, { localLlmOnly: false }).text).toMatch(/Local LLM only: off/);
    expect(buildScreenContext(null, { screen: 'settings' }).facts).not.toHaveProperty('localLlmOnly');
  });

  it('the help:context handler answers the Settings context with no repository open', () => {
    const h = createHelpHandlers({ query: () => null, localLlmOnly: () => true });
    const c = h.context({ screen: 'settings' });
    expectDescribesLocalLlmOnly(c.text);
    expect(c.facts.localLlmOnly).toBe(true);
  });

  it('the help:context handler still answers when reading the switch fails', () => {
    const h = createHelpHandlers({
      query: () => null,
      localLlmOnly: () => {
        throw new Error('unreadable');
      },
    });
    const c = h.context({ screen: 'settings' });
    expect(c.text).toContain('Local LLM only');
    expect(c.facts).not.toHaveProperty('localLlmOnly');
  });
});
