// GUARD-003: the remote clients live in an internal module. They are plain
// HTTP (fetch, no vendor SDKs), never log, and are not importable by the Ask
// graph or anything else except the guarded send path (GUARD-004, NFR-019).
// createRemoteClient picks the client for the active provider from settings.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createRemoteClient } from '../../../../../../src/main/ai/providers/remote/internal.js';
import { createProviderSettingsStore } from '../../../../../../src/main/settings/providerSettingsStore.js';
import { memoryKeyStore, stubFetch, SECRET_KEY } from './stubFetch.js';

const ROOT = path.resolve(import.meta.dirname, '../../../../../..');
const SRC = path.join(ROOT, 'src');
const REMOTE_DIR = path.join(SRC, 'main', 'ai', 'providers', 'remote') + path.sep;

/** The only modules allowed to construct remote clients: the guarded send path (GUARD-004). */
const GUARDED_SEND_MODULES = new Set(['src/main/ai/guard/guardedSend.js']);

function sourceFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return sourceFiles(p);
    return /\.(m?js|cjs|vue)$/.test(e.name) ? [p] : [];
  });
}

const rel = (f) => path.relative(ROOT, f).split(path.sep).join('/');

function memoryStore(initial = {}) {
  const data = { ...initial };
  return { get: (k, d) => (k in data ? data[k] : d), set: (k, v) => (data[k] = v) };
}

describe('remote provider clients are internal (GUARD-003, NFR-019)', () => {
  it('has the internal module and one module per client', () => {
    for (const f of ['internal.js', 'openrouterClient.js', 'anthropicClient.js', 'openaiClient.js']) {
      expect(fs.existsSync(path.join(REMOTE_DIR, f)), f).toBe(true);
    }
  });

  it('nothing outside providers/remote/ imports it, except the guarded send path', () => {
    const offenders = sourceFiles(SRC)
      .filter((f) => !f.startsWith(REMOTE_DIR))
      .filter((f) => /(?:from\s+|import\(\s*)['"][^'"]*providers\/remote\//.test(fs.readFileSync(f, 'utf8')) || /['"]\.\/remote\//.test(fs.readFileSync(f, 'utf8')))
      .map(rel)
      .filter((f) => !GUARDED_SEND_MODULES.has(f));
    expect(offenders).toEqual([]);
  });

  it('the Ask graph and its nodes never import the remote clients', () => {
    const askFiles = [path.join(SRC, 'main', 'ai', 'askGraph.js'), ...sourceFiles(path.join(SRC, 'main', 'ai', 'askNodes'))];
    for (const f of askFiles) {
      expect(fs.readFileSync(f, 'utf8'), rel(f)).not.toMatch(/remote\/|openrouterClient|anthropicClient|openaiClient/);
    }
  });

  it('uses plain fetch: no vendor SDK imports or dependencies, and no logging', () => {
    const vendor = /(?:from\s+|import\(\s*|require\(\s*)['"](openai|@anthropic-ai\/[^'"]+|@openrouter\/[^'"]+|openrouter[^'"]*)['"]/;
    for (const f of sourceFiles(SRC)) {
      expect(fs.readFileSync(f, 'utf8'), rel(f)).not.toMatch(vendor);
    }
    for (const f of sourceFiles(REMOTE_DIR)) {
      expect(fs.readFileSync(f, 'utf8'), rel(f)).not.toMatch(/\bconsole\.\w+\(/);
    }
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    const deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
    expect(deps.filter((d) => /^(openai|@anthropic-ai\/|@openrouter\/|openrouter)/.test(d))).toEqual([]);
  });
});

describe('createRemoteClient', () => {
  const setup = (initial) => {
    const settings = createProviderSettingsStore({ store: memoryStore(initial) });
    const keyStore = memoryKeyStore({ openrouter: SECRET_KEY, anthropic: SECRET_KEY, openai: SECRET_KEY });
    const { fetch } = stubFetch(() => ({}));
    return { settings, keyStore, fetch };
  };

  it('returns null for the local providers', () => {
    const deps = setup();
    expect(createRemoteClient(deps)).toBeNull();
    deps.settings.setActiveProvider('ollama');
    expect(createRemoteClient(deps)).toBeNull();
  });

  it('builds the OpenRouter client from the OpenRouter settings', () => {
    const deps = setup();
    deps.settings.setActiveProvider('openrouter');
    deps.settings.setOpenRouterModel('openai/gpt-test');
    expect(createRemoteClient(deps).describe()).toEqual({ provider: 'openrouter', model: 'openai/gpt-test', badge: 'OpenRouter', remote: true });
  });

  it('builds the Anthropic or OpenAI client from the Direct API settings', () => {
    const deps = setup();
    deps.settings.setActiveProvider('direct');
    deps.settings.setDirectProvider('anthropic');
    deps.settings.setDirectModel('claude-test');
    expect(createRemoteClient(deps).describe()).toEqual({ provider: 'anthropic', model: 'claude-test', badge: 'Direct API', remote: true });
    deps.settings.setDirectProvider('openai');
    deps.settings.setDirectModel('gpt-test');
    expect(createRemoteClient(deps).describe()).toEqual({ provider: 'openai', model: 'gpt-test', badge: 'Direct API', remote: true });
  });

  it('never puts the key in describe()', () => {
    const deps = setup();
    deps.settings.setActiveProvider('openrouter');
    expect(JSON.stringify(createRemoteClient(deps).describe())).not.toContain(SECRET_KEY);
  });
});
