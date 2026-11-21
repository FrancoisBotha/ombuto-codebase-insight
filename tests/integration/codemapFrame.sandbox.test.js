// NFR-049 (epic 26 CMAP-005): the Map frame can't make network requests or reach
// the app. Under the real Electron binary, a host page with the renderer's own
// CSP frames hostile map HTML through main's codemap-frame scheme, session
// request block and window-open handler. The HTML calls fetch and XHR, loads an
// external image, script, stylesheet and frame, submits a form, sends a beacon,
// opens a WebSocket and a window, navigates itself and the top window, and
// posts other message shapes.
// Checked: no request leaves (none reaches the network uncancelled), no window
// opens, the host stays put, and of everything the frame posts only the one
// valid openFile is accepted by the Map tab's bridge. A second run strips the
// frame CSP to show the session-level block stops the requests on its own.
import { describe, it, expect, beforeAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { acceptFrameMessage } from '../../src/renderer/lib/codemapFrame.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
let electronBin = null;
try {
  electronBin = require('electron');
} catch {
  electronBin = null;
}

function runHarness(extraEnv = {}) {
  const env = { ...process.env, ...extraEnv };
  delete env.ELECTRON_RUN_AS_NODE;
  const res = spawnSync(electronBin, [path.join(here, 'fixtures/codemapFrame/harness.mjs')], { encoding: 'utf8', timeout: 60_000, env });
  const line = (res.stdout ?? '').split(/\r?\n/).find((l) => l.startsWith('HARNESS_RESULT '));
  return line ? JSON.parse(line.slice('HARNESS_RESULT '.length)) : { error: res.stderr || res.error?.message || 'no result' };
}

const EXTERNAL = /example\.invalid/;
const passedExternal = (r) => r.requests.filter((x) => !x.cancel && EXTERNAL.test(x.url));

let result;
let stripped;
beforeAll(() => {
  if (!electronBin) return;
  result = runHarness();
  stripped = runHarness({ HARNESS_STRIP_CSP: '1' });
}, 120_000);

describe.skipIf(!electronBin)('NFR-049: the Map frame in real Electron', () => {
  it('ran the hostile HTML with window.CODEMAP injected', () => {
    expect(result.timeout).toBeUndefined();
    expect(result.error).toBeUndefined();
    const ready = result.messages.find((m) => m.data?.type === 'ready');
    expect(ready, JSON.stringify(result.messages)).toBeTruthy();
    expect(ready.data.hasData).toBe(true);
    expect(ready.fromFrame).toBe(true);
    // Sandboxed without allow-same-origin: an opaque origin.
    expect(ready.origin).toBe('null');
  });

  it('makes no request: nothing beyond the frame document gets through', () => {
    expect(passedExternal(result)).toEqual([]);
    expect(result.requests.filter((r) => !r.cancel && r.url.startsWith('codemap-frame:')).map((r) => r.url)).toEqual(['codemap-frame://map/7']);
    expect(result.messages.some((m) => ['fetched', 'xhr-loaded'].includes(m.data?.type))).toBe(false);
    expect(result.messages.some((m) => m.data?.type === 'fetch-failed')).toBe(true);
  });

  it('opens no window and cannot reach or navigate the host', () => {
    expect(result.windows).toBe(1);
    expect(result.openAttempts).toBe(0);
    expect(result.messages.find((m) => m.data?.type === 'window-open')?.data.opened).toBe(false);
    expect(result.messages.some((m) => m.data?.type === 'parent-access')).toBe(false);
    expect(result.messages.some((m) => m.data?.type === 'no-parent-access')).toBe(true);
    expect(result.topUrl).toMatch(/^file:.*host\.html$/);
  });

  it('triggers nothing but the one valid openFile', () => {
    const files = new Set(['src/index.js']);
    const fromFrame = result.messages.filter((m) => m.fromFrame);
    expect(fromFrame.length).toBeGreaterThan(5);
    const accepted = fromFrame.map((m) => acceptFrameMessage(m.data, files)).filter(Boolean);
    expect(accepted).toEqual([{ path: 'src/index.js', line: 3 }]);
  });

  it('without the CSP, the session-level block still cancels every request from the frame', () => {
    expect(stripped.error).toBeUndefined();
    expect(stripped.timeout).toBeUndefined();
    const external = stripped.requests.filter((r) => EXTERNAL.test(r.url));
    // The requests now reach the session (image, script, stylesheet, frame, fetch, navigation, ...).
    expect(external.length, JSON.stringify(stripped.requests)).toBeGreaterThanOrEqual(4);
    expect(passedExternal(stripped)).toEqual([]);
    expect(stripped.messages.some((m) => ['fetched', 'xhr-loaded'].includes(m.data?.type))).toBe(false);
    expect(stripped.windows).toBe(1);
    expect(stripped.topUrl).toMatch(/^file:.*host\.html$/);
  });
});
