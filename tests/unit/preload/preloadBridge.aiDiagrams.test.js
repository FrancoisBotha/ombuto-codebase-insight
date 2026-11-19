// AIDIAG-005: the AI diagram channels (diagrams:generateAi, diagrams:cancelAi,
// diagrams:getAi and the diagrams:aiEvent stream), exposed through preload,
// wired in main and wrapped in renderer data-seam functions, following the Ask
// IPC pattern.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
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
const on = vi.fn();
const removeListener = vi.fn();
const electronMock = {
  contextBridge: { exposeInMainWorld: (name, api) => (exposed[name] = api) },
  ipcRenderer: { invoke, send: vi.fn(), on, removeListener },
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

describe('AI diagram channels (AIDIAG-005)', () => {
  it('defines the channels and documents them in the header', () => {
    expect(IPC.DIAGRAMS_GENERATE_AI).toBe('diagrams:generateAi');
    expect(IPC.DIAGRAMS_CANCEL_AI).toBe('diagrams:cancelAi');
    expect(IPC.DIAGRAMS_GET_AI).toBe('diagrams:getAi');
    expect(IPC.DIAGRAMS_AI_EVENT).toBe('diagrams:aiEvent');
    const text = fs.readFileSync(path.join(ROOT, 'src/shared/ipcChannels.js'), 'utf8');
    const header = text.slice(0, text.indexOf('export const IPC'));
    for (const key of ['DIAGRAMS_GENERATE_AI', 'DIAGRAMS_CANCEL_AI', 'DIAGRAMS_GET_AI', 'DIAGRAMS_AI_EVENT']) {
      expect(header, key).toMatch(new RegExp(`^//\\s+${key}\\b`, 'm'));
    }
  });
});

describe('AI diagram bridge (AIDIAG-005)', () => {
  let api;
  beforeEach(() => {
    invoke.mockClear();
    on.mockClear();
    removeListener.mockClear();
    api = loadPreload();
  });

  it('routes generateAi, cancelAi and getAi to their channels, always sending kind, scope and options', async () => {
    await api.diagrams.generateAi('domain');
    await api.diagrams.generateAi('question', '', { question: 'How is an order invoiced?' });
    await api.diagrams.cancelAi('diagram-1');
    await api.diagrams.getAi('c4');
    await api.diagrams.getAi('domain', 'src/auth', null);
    expect(invoke.mock.calls).toEqual([
      [IPC.DIAGRAMS_GENERATE_AI, 'domain', null, null],
      [IPC.DIAGRAMS_GENERATE_AI, 'question', '', { question: 'How is an order invoiced?' }],
      [IPC.DIAGRAMS_CANCEL_AI, 'diagram-1'],
      [IPC.DIAGRAMS_GET_AI, 'c4', null, null],
      [IPC.DIAGRAMS_GET_AI, 'domain', 'src/auth', null],
    ]);
  });

  it('onAiEvent subscribes to the progress stream and returns an unsubscribe', () => {
    const cb = vi.fn();
    const off = api.diagrams.onAiEvent(cb);
    expect(on).toHaveBeenCalledWith(IPC.DIAGRAMS_AI_EVENT, expect.any(Function));
    const listener = on.mock.calls[0][1];
    listener({}, { requestId: 'diagram-1', type: 'node', step: 'generating' });
    expect(cb).toHaveBeenCalledWith({ requestId: 'diagram-1', type: 'node', step: 'generating' });
    off();
    expect(removeListener).toHaveBeenCalledWith(IPC.DIAGRAMS_AI_EVENT, listener);
  });

  it('main wires each channel to the AI diagram handlers, passing the requesting window like Ask', () => {
    const text = fs.readFileSync(MAIN, 'utf8');
    const handler = (key) => {
      const start = text.search(new RegExp(`ipcMain\\.handle\\(\\s*IPC\\.${key}\\b`));
      expect(start, key).toBeGreaterThan(-1);
      return text.slice(start, text.indexOf('\n', start));
    };
    expect(handler('DIAGRAMS_GENERATE_AI')).toMatch(/aiDiagramHandlers\??\.generate\(e\.sender,\s*kind,\s*scope,\s*options\)/);
    expect(handler('DIAGRAMS_CANCEL_AI')).toMatch(/aiDiagramHandlers\??\.cancel\(e\.sender,\s*requestId\)/);
    expect(handler('DIAGRAMS_GET_AI')).toMatch(/aiDiagramHandlers\??\.get\(kind,\s*scope,\s*options\)/);
  });
});

describe('renderer data seam for AI diagrams (AIDIAG-005)', () => {
  let seam;
  let bridge;
  beforeEach(async () => {
    bridge = {
      generateAi: vi.fn(async () => ({ ok: true, requestId: 'diagram-1', kind: 'domain', scopeRef: '' })),
      cancelAi: vi.fn(async () => true),
      getAi: vi.fn(async () => ({ ok: true, kind: 'domain', scopeRef: '', result: null })),
      onAiEvent: vi.fn(() => () => {}),
    };
    globalThis.window = { insight: { diagrams: bridge } };
    seam = await import('../../../src/renderer/data/insightData.js');
  });
  afterEach(() => {
    delete globalThis.window;
  });

  it('wraps generate, cancel, get and the event subscription', async () => {
    expect(await seam.generateAiDiagram('domain')).toMatchObject({ ok: true, requestId: 'diagram-1' });
    expect(bridge.generateAi).toHaveBeenCalledWith('domain', null, null);
    expect(await seam.cancelAiDiagram('diagram-1')).toBe(true);
    expect(bridge.cancelAi).toHaveBeenCalledWith('diagram-1');
    expect(await seam.fetchAiDiagram('domain', '', null)).toMatchObject({ ok: true, result: null });
    expect(bridge.getAi).toHaveBeenCalledWith('domain', '', null);
    const off = seam.onAiDiagramEvent(() => {});
    expect(typeof off).toBe('function');
    expect(bridge.onAiEvent).toHaveBeenCalled();
  });

  it('resolves to failures instead of throwing without the bridge or on error', async () => {
    bridge.generateAi.mockRejectedValueOnce(new Error('boom'));
    expect(await seam.generateAiDiagram('domain')).toMatchObject({ ok: false });
    delete globalThis.window.insight;
    expect(await seam.generateAiDiagram('domain')).toMatchObject({ ok: false });
    expect(await seam.cancelAiDiagram('x')).toBe(false);
    expect(await seam.fetchAiDiagram('domain')).toMatchObject({ ok: false });
    expect(typeof seam.onAiDiagramEvent(() => {})).toBe('function');
  });
});
