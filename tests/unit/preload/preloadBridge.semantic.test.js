// SEMRET-006 (FR-100, FR-104): the semantic search settings, the retrieval mode
// availability, the Ask retrievalMode override and "Ask again with…" reach the
// renderer through narrow preload functions over their own channels,
// documented in the ipcChannels header, mirrored in the preload's copy and
// wired in main to aiHandlers.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { IPC } from '../../../src/shared/ipcChannels.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const PRELOAD = path.join(ROOT, 'src/preload/preload.cjs');
const MAIN = path.join(ROOT, 'src/main/main.js');

const exposed = {};
const invoke = vi.fn(async () => 'result');
const electronMock = {
  contextBridge: { exposeInMainWorld: (name, api) => (exposed[name] = api) },
  ipcRenderer: { invoke, send: vi.fn(), on: vi.fn(), removeListener: vi.fn() },
  webUtils: { getPathForFile: vi.fn() },
};

function loadPreload() {
  const require = createRequire(import.meta.url);
  const Module = require('node:module');
  const original = Module._load;
  Module._load = function patched(request, ...rest) {
    if (request === 'electron') return electronMock;
    return original.call(this, request, ...rest);
  };
  try {
    delete require.cache[require.resolve(PRELOAD)];
    require(PRELOAD);
  } finally {
    Module._load = original;
  }
  return exposed.insight;
}

const NEW_CHANNELS = {
  SETTINGS_SEMANTIC_SEARCH_GET: 'settings:semantic-search:get',
  SETTINGS_SEMANTIC_SEARCH_SET: 'settings:semantic-search:set',
  SETTINGS_RETRIEVAL_MODE_GET: 'settings:retrieval-mode:get',
  SETTINGS_RETRIEVAL_MODE_SET: 'settings:retrieval-mode:set',
  ASK_RETRIEVAL_MODES: 'ask:retrieval-modes',
  ASK_AGAIN: 'ask:again',
};

describe('semantic search bridge (SEMRET-006)', () => {
  beforeEach(() => invoke.mockClear());

  it('defines the channels, documents them in the ipcChannels header and mirrors them in the preload copy', () => {
    for (const [key, value] of Object.entries(NEW_CHANNELS)) expect(IPC[key], key).toBe(value);
    const text = fs.readFileSync(path.join(ROOT, 'src/shared/ipcChannels.js'), 'utf8');
    const header = text.slice(0, text.indexOf('export const IPC'));
    for (const key of Object.keys(NEW_CHANNELS)) expect(header, key).toMatch(new RegExp(`^//\\s+${key}\\b`, 'm'));
    const preload = fs.readFileSync(PRELOAD, 'utf8');
    for (const [key, value] of Object.entries(NEW_CHANNELS)) expect(preload, key).toContain(`${key}: '${value}'`);
  });

  it('routes semanticSearch / setSemanticSearch / retrievalMode / setRetrievalMode to their channels', async () => {
    const api = loadPreload();
    await api.settings.semanticSearch();
    await api.settings.setSemanticSearch(true);
    await api.settings.retrievalMode();
    await api.settings.setRetrievalMode('hybrid');
    await api.settings.setRetrievalMode(null);
    expect(invoke.mock.calls).toEqual([
      [IPC.SETTINGS_SEMANTIC_SEARCH_GET],
      [IPC.SETTINGS_SEMANTIC_SEARCH_SET, true],
      [IPC.SETTINGS_RETRIEVAL_MODE_GET],
      [IPC.SETTINGS_RETRIEVAL_MODE_SET, 'hybrid'],
      [IPC.SETTINGS_RETRIEVAL_MODE_SET, null],
    ]);
  });

  it('routes ask.retrievalModes and ask.again, and passes the retrievalMode override through ask.start', async () => {
    const api = loadPreload();
    await api.ask.retrievalModes();
    await api.ask.again({ answerId: 7, retrievalMode: 'semantic' });
    await api.ask.start({ question: 'q?', retrievalMode: 'lexical' });
    expect(invoke.mock.calls).toEqual([
      [IPC.ASK_RETRIEVAL_MODES],
      [IPC.ASK_AGAIN, { answerId: 7, retrievalMode: 'semantic' }],
      [IPC.ASK_START, { question: 'q?', retrievalMode: 'lexical' }],
    ]);
  });

  it('keeps the embedding model on the existing models bridge (list / download)', async () => {
    const api = loadPreload();
    await api.models.list();
    await api.models.download('jina-embeddings-v2-base-code-q8_0');
    expect(invoke.mock.calls).toEqual([[IPC.MODELS_LIST], [IPC.MODEL_DOWNLOAD, 'jina-embeddings-v2-base-code-q8_0']]);
  });

  it('main wires each channel to aiHandlers, passing the requesting window for ask again', () => {
    const text = fs.readFileSync(MAIN, 'utf8');
    const handler = (key) => {
      const start = text.search(new RegExp(`ipcMain\\.handle\\(\\s*IPC\\.${key}\\b`));
      expect(start, key).toBeGreaterThan(-1);
      return text.slice(start, text.indexOf('\n', start));
    };
    expect(handler('SETTINGS_SEMANTIC_SEARCH_GET')).toMatch(/aiHandlers\.semanticSearch\(\)/);
    expect(handler('SETTINGS_SEMANTIC_SEARCH_SET')).toMatch(/aiHandlers\.setSemanticSearch\(enabled\)/);
    expect(handler('SETTINGS_RETRIEVAL_MODE_GET')).toMatch(/aiHandlers\.defaultRetrievalMode\(\)/);
    expect(handler('SETTINGS_RETRIEVAL_MODE_SET')).toMatch(/aiHandlers\.setDefaultRetrievalMode\(mode\)/);
    expect(handler('ASK_RETRIEVAL_MODES')).toMatch(/aiHandlers\.retrievalModes\(\)/);
    expect(handler('ASK_AGAIN')).toMatch(/aiHandlers\.askAgain\(e\.sender,/);
  });
});
