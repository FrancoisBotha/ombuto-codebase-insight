// Test harness (not a test), run by tests/integration/codemapFrame.sandbox.test.js
// under the real Electron binary: an app-like window (the renderer's CSP,
// contextIsolation, sandbox) hosting the Map frame as the Map tab does, through
// main's real codemap-frame scheme, session request block and window-open
// handler (src/main/shell/codemapFrame.js). It prints one HARNESS_RESULT JSON
// line (every request seen and whether it was cancelled, the windows, the
// window-open attempts, the host URL and the messages the host received) and quits.
import { app, BrowserWindow, ipcMain, protocol, session } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { registerCodemapFrameScheme, installCodemapFrame, denyWindowOpen } from '../../../../src/main/shell/codemapFrame.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const hostile = fs.readFileSync(path.join(here, 'hostile.html'), 'utf8');
const row = { id: 7, status: 'ok', html: hostile, map: { overview: { what_it_does: 'x', start_here: [] }, nodes: [], edges: [], flows: [], computed: { nodes: {}, edges: [], flows: {} } } };

registerCodemapFrameScheme(protocol);
const requests = [];
let openAttempts = 0;
let tmpDir = null;
const finish = (code) => {
  if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  app.exit(code);
};

app.whenReady().then(() => {
  const ses = session.defaultSession;
  // The real listener, observed: a session has one onBeforeRequest listener, so capture it and wrap it.
  let block = null;
  // HARNESS_STRIP_CSP=1 removes the frame CSP (meta and header) to check the
  // session-level block on its own, as if the CSP were bypassed.
  const strip = process.env.HARNESS_STRIP_CSP === '1';
  const served = {
    handle: (scheme, fn) =>
      protocol.handle(scheme, async (req) => {
        const res = await fn(req);
        if (!strip) return res;
        const body = (await res.text()).replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, '');
        return new Response(body, { status: res.status, headers: { 'content-type': 'text/html; charset=utf-8' } });
      }),
  };
  installCodemapFrame({ protocol: served, session: { webRequest: { onBeforeRequest: (fn) => { block = fn; } } }, readMap: (id) => (id === 7 ? row : null) });
  ses.webRequest.onBeforeRequest((details, callback) => {
    block(details, (res) => {
      requests.push({ url: details.url, resourceType: details.resourceType, cancel: res.cancel === true });
      callback(res);
    });
  });
  const win = new BrowserWindow({ show: false, webPreferences: { preload: path.join(here, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false } });
  let deny = null;
  denyWindowOpen({ setWindowOpenHandler: (fn) => { deny = fn; } });
  win.webContents.setWindowOpenHandler((d) => {
    openAttempts += 1;
    return deny(d);
  });
  ipcMain.on('host:done', (_e, messages) => {
    const out = { requests, windows: BrowserWindow.getAllWindows().length, openAttempts, topUrl: win.webContents.getURL(), messages };
    process.stdout.write(`HARNESS_RESULT ${JSON.stringify(out)}\n`);
    finish(0);
  });
  // The host page carries the app renderer's own CSP (src/renderer/index.html), as the Map tab does.
  const index = fs.readFileSync(path.join(here, '../../../../src/renderer/index.html'), 'utf8');
  const csp = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(index)[1];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codemap-frame-'));
  fs.copyFileSync(path.join(here, 'host.js'), path.join(dir, 'host.js'));
  fs.writeFileSync(path.join(dir, 'host.html'), `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${csp}"></head><body><script src="host.js"></script></body></html>`);
  tmpDir = dir;
  win.loadFile(path.join(dir, 'host.html'));
  setTimeout(() => {
    process.stdout.write('HARNESS_RESULT {"timeout":true}\n');
    finish(1);
  }, 20000);
});
