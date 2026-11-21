// IPC and event handler entry points (FLOW-007, epic 27 FR-171). For TS / JS /
// TSX, parseSource returns `entryPoints` of kind `ipc` for Electron
// ipcMain.handle / ipcMain.on (and handlers registered through a same-file
// wrapper), and of kind `event` for worker message handlers (worker_threads
// parentPort, utilityProcess process.parentPort, Web Worker self.onmessage /
// addEventListener('message')).
import { describe, it, expect, beforeAll } from 'vitest';
import { loadGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { parseSource } from '../../../../src/worker/parse/extractSymbols.js';
import { ENTRY_POINT_RULES } from '../../../../src/worker/parse/entryPoints/index.js';
import { EXTRACT_VERSION } from '../../../../src/worker/extractVersion.js';

let grammars;
beforeAll(async () => {
  grammars = await loadGrammars({ languages: ['javascript', 'typescript', 'tsx'] });
});

const parse = (text, language = 'javascript', paths = ['src/a.js']) => {
  const r = parseSource({ language, text, paths, grammars, quality: false });
  expect(r.status, r.error).toBe('parsed');
  return r;
};

/** Entry points as [kind, rule, label, handler qualified name | null, handlerText, line]. */
const rows = ({ entryPoints, symbols }) =>
  entryPoints.map((e) => [
    e.kind,
    e.rule,
    e.label,
    e.handlerSymbolIndex === null ? null : symbols[e.handlerSymbolIndex].qualifiedName,
    e.handlerText,
    e.line,
  ]);

describe('rules registry', () => {
  it('has IPC / event rules for javascript, typescript and tsx', () => {
    for (const lang of ['javascript', 'typescript', 'tsx']) expect(typeof ENTRY_POINT_RULES[lang], lang).toBe('function');
  });
});

describe('Electron ipcMain.handle / ipcMain.on (kind ipc)', () => {
  it("detects this repository's src/main style: top-level ipcMain calls with IPC.* channels and inline arrows", () => {
    const text = [
      "import { app, BrowserWindow, ipcMain } from 'electron';", // 1
      "import { IPC } from '../shared/ipcChannels.js';", // 2
      '', // 3
      'ipcMain.on(IPC.WINDOW_MINIMIZE, (e) => BrowserWindow.fromWebContents(e.sender)?.minimize());', // 4
      'ipcMain.on(IPC.WINDOW_TOGGLE_MAXIMIZE, (e) => {', // 5
      '  const win = BrowserWindow.fromWebContents(e.sender);', // 6
      '  if (win) win.isMaximized() ? win.unmaximize() : win.maximize();', // 7
      '});', // 8
      'ipcMain.handle(IPC.APP_INFO, () => ({', // 9
      '  version: app.getVersion(),', // 10
      '}));', // 11
      "ipcMain.handle(IPC.REPO_OPEN_PATH, (_e, folderPath) => openRepo(requireString(folderPath, 'path')));", // 12
    ].join('\n');
    const r = rows(parse(text));
    expect(r.map(([kind, rule, label, handler, , line]) => [kind, rule, label, handler, line])).toEqual([
      ['ipc', 'electron_ipc_on', 'IPC.WINDOW_MINIMIZE', null, 4],
      ['ipc', 'electron_ipc_on', 'IPC.WINDOW_TOGGLE_MAXIMIZE', null, 5],
      ['ipc', 'electron_ipc_handle', 'IPC.APP_INFO', null, 9],
      ['ipc', 'electron_ipc_handle', 'IPC.REPO_OPEN_PATH', null, 12],
    ]);
    // Inline top-level handlers keep their source as handler text (import-level fallback).
    expect(r[3][4]).toBe("(_e, folderPath) => openRepo(requireString(folderPath, 'path'))");
  });

  it('labels a string-literal channel with its value and resolves named handlers', () => {
    const text = [
      "const { ipcMain } = require('electron');",
      'function getUser(event, id) { return db.find(id); }',
      'class Api { save(e, doc) { return store.put(doc); } }',
      'const api = new Api();',
      "ipcMain.handle('user:get', getUser);",
      'ipcMain.on(`doc:save`, Api.save);',
      "ipcMain.handle('named', function onNamed(e) { return 1; });",
    ].join('\n');
    expect(rows(parse(text))).toEqual([
      ['ipc', 'electron_ipc_handle', 'user:get', 'getUser', 'getUser', 5],
      ['ipc', 'electron_ipc_on', 'doc:save', 'Api.save', 'Api.save', 6],
      ['ipc', 'electron_ipc_handle', 'named', null, 'function onNamed(e) { return 1; }', 7],
    ]);
  });

  it('uses the expression text for a non-literal channel, and the enclosing function for an inline handler inside one', () => {
    const text = [
      "import { ipcMain } from 'electron';",
      'export function registerIpc(prefix) {',
      '  ipcMain.handle(`${prefix}:ping`, () => pong());',
      '  ipcMain.handle(CHANNELS[0], () => other());',
      '}',
    ].join('\n');
    expect(rows(parse(text)).map(([k, rule, label, handler, , line]) => [k, rule, label, handler, line])).toEqual([
      ['ipc', 'electron_ipc_handle', '`${prefix}:ping`', 'registerIpc', 3],
      ['ipc', 'electron_ipc_handle', 'CHANNELS[0]', 'registerIpc', 4],
    ]);
  });

  it('accepts electron.ipcMain and ignores other receivers and other methods', () => {
    const text = [
      "const electron = require('electron');",
      "electron.ipcMain.handle('a', h);",
      "emitter.on('a', h);",
      "ipcRenderer.on('a', h);",
      "ipcMain.removeHandler('a');",
      'ipcMain.handle();',
    ].join('\n');
    expect(rows(parse(text)).map(([k, rule, label, , , line]) => [k, rule, label, line])).toEqual([['ipc', 'electron_ipc_handle', 'a', 2]]);
  });

  it('works in TypeScript and TSX', () => {
    const ts = "import { ipcMain, IpcMainInvokeEvent } from 'electron';\nipcMain.handle('t', async (_e: IpcMainInvokeEvent, n: number): Promise<number> => n * 2);\n";
    expect(parse(ts, 'typescript', ['src/main.ts']).entryPoints.map((e) => [e.kind, e.label])).toEqual([['ipc', 't']]);
    const tsx = "import { ipcMain } from 'electron';\nipcMain.on('x', (e: any) => <div />);\n";
    expect(parse(tsx, 'tsx', ['src/main.tsx']).entryPoints.map((e) => [e.kind, e.label])).toEqual([['ipc', 'x']]);
  });
});

describe('same-file registration wrappers', () => {
  it('detects register(channel, fn) wrappers around ipcMain.handle (declaration and arrow forms)', () => {
    const text = [
      "import { ipcMain } from 'electron';", // 1
      'function register(channel, fn) {', // 2
      '  ipcMain.handle(channel, async (_e, ...args) => {', // 3
      '    try { return { ok: true, value: await fn(...args) }; } catch (err) { return { ok: false }; }', // 4
      '  });', // 5
      '}', // 6
      'const listen = (name, handler) => ipcMain.on(name, handler);', // 7
      'function listRepos() { return []; }', // 8
      "register('repos:list', listRepos);", // 9
      'register(IPC.RUN_STATUS, () => status());', // 10
      "listen('window:close', (e) => e.sender.close());", // 11
    ].join('\n');
    expect(rows(parse(text)).map(([k, rule, label, handler, , line]) => [k, rule, label, handler, line])).toEqual([
      ['ipc', 'electron_ipc_wrapper', 'repos:list', 'listRepos', 9],
      ['ipc', 'electron_ipc_wrapper', 'IPC.RUN_STATUS', null, 10],
      ['ipc', 'electron_ipc_wrapper', 'window:close', null, 11],
    ]);
  });

  it('keeps an ipcMain call in a function whose channel is not a parameter', () => {
    const text = "import { ipcMain } from 'electron';\nfunction setup(fn) {\n  ipcMain.handle('fixed', fn);\n}\n";
    expect(rows(parse(text)).map(([k, rule, label, handler]) => [k, rule, label, handler])).toEqual([['ipc', 'electron_ipc_handle', 'fixed', null]]);
  });

  it('does not follow a wrapper imported from another file', () => {
    const text = "import { register } from './ipc.js';\nregister('a', () => 1);\n";
    expect(parse(text).entryPoints).toEqual([]);
  });
});

describe('worker message handlers (kind event)', () => {
  it('detects worker_threads parentPort.on("message", fn)', () => {
    const text = [
      "import { parentPort } from 'node:worker_threads';",
      'function onMessage(msg) { handle(msg); }',
      "parentPort.on('message', onMessage);",
      "parentPort.once('message', (m) => start(m));",
      "parentPort.on('close', () => {});",
    ].join('\n');
    expect(rows(parse(text)).map(([k, rule, label, handler, , line]) => [k, rule, label, handler, line])).toEqual([
      ['event', 'worker_parent_port_message', 'parentPort message', 'onMessage', 3],
      ['event', 'worker_parent_port_message', 'parentPort message', null, 4],
    ]);
  });

  it('detects utilityProcess process.parentPort.on("message", fn)', () => {
    const text = "process.parentPort.on('message', (e) => dispatch(e.data));\n";
    expect(rows(parse(text)).map(([k, rule, label, handler, , line]) => [k, rule, label, handler, line])).toEqual([
      ['event', 'utility_process_message', 'process.parentPort message', null, 1],
    ]);
  });

  it('detects self.onmessage, bare onmessage and addEventListener("message", fn)', () => {
    const text = [
      'self.onmessage = (e) => work(e.data);', // 1
      'onmessage = function (e) { work(e.data); };', // 2
      "self.addEventListener('message', (e) => work(e.data));", // 3
      'function onMsg(e) {}', // 4
      "addEventListener('message', onMsg);", // 5
      "self.addEventListener('error', () => {});", // 6
      "button.addEventListener('message', () => {});", // 7
      'obj.onmessage = null;', // 8
    ].join('\n');
    expect(rows(parse(text)).map(([k, rule, label, handler, , line]) => [k, rule, label, handler, line])).toEqual([
      ['event', 'web_worker_onmessage', 'self.onmessage', null, 1],
      ['event', 'web_worker_onmessage', 'onmessage', null, 2],
      ['event', 'web_worker_message_listener', 'self message', null, 3],
      ['event', 'web_worker_message_listener', 'message', 'onMsg', 5],
    ]);
  });
});

describe('extractor version', () => {
  it('is bumped for IPC and event entry points', () => {
    expect(EXTRACT_VERSION).toBeGreaterThanOrEqual(13);
  });
});

describe("this repository's own src/main/main.js", () => {
  it('yields one ipc entry point per ipcMain registration, labelled with its IPC.* channel', async () => {
    const { readFileSync } = await import('node:fs');
    const text = readFileSync(new URL('../../../../src/main/main.js', import.meta.url), 'utf8');
    const registrations = text.match(/^ipcMain\.(?:handle|on)\(/gm) ?? [];
    const { entryPoints } = parse(text, 'javascript', ['src/main/main.js']);
    const ipc = entryPoints.filter((e) => e.kind === 'ipc');
    expect(registrations.length).toBeGreaterThan(10);
    expect(ipc).toHaveLength(registrations.length);
    for (const e of ipc) expect(e.label).toMatch(/^IPC\.[A-Z_]+$/);
    expect(ipc.map((e) => e.label)).toContain('IPC.APP_INFO');
  });
});
