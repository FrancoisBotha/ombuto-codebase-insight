// CMAP-005 (epic 26 §3 "Map tab (sandboxed)", FR-165, NFR-049): main's side of
// the Map frame.
// - The frame document is served on the codemap-frame scheme from the stored
//   map (a srcdoc frame would inherit the app's own CSP, script-src 'self', and
//   the map's inline scripts could never run). The response carries the frame
//   CSP as a header as well as the meta tag.
// - Every request from a sub-frame is cancelled at the session level, except
//   the Map frame's own document load.
// - Windows never open from the renderer.
import { describe, it, expect, vi } from 'vitest';
import {
  registerCodemapFrameScheme,
  codemapFrameResponse,
  shouldBlockFrameRequest,
  installCodemapFrame,
  denyWindowOpen,
} from '../../../src/main/shell/codemapFrame.js';
import { CODEMAP_FRAME_CSP } from '../../../src/shared/codemap/frameDocument.js';

const ROW = {
  id: 7,
  status: 'ok',
  html: '<div id="app"></div><script>draw(window.CODEMAP)</script>',
  map: { overview: { what_it_does: 'x', start_here: [] }, nodes: [{ id: 'api', path: 'src/api' }], edges: [], flows: [], computed: { nodes: { api: { reach: 2 } }, edges: [], flows: {} } },
};
const readMap = (id) => (id === 7 ? ROW : null);

const frame = (parent, url = '') => ({ url, parent });
const TOP = frame(null, 'file:///app/index.html');

describe('the codemap-frame scheme', () => {
  it('is registered standard and secure, without fetch, CORS or service workers', () => {
    const protocol = { registerSchemesAsPrivileged: vi.fn() };
    registerCodemapFrameScheme(protocol);
    const [[schemes]] = protocol.registerSchemesAsPrivileged.mock.calls;
    expect(schemes).toEqual([{ scheme: 'codemap-frame', privileges: { standard: true, secure: true } }]);
  });

  it('serves the frame document of a stored map with the CSP header and no caching (AC1)', () => {
    const res = codemapFrameResponse('codemap-frame://map/7', readMap);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(res.headers['content-security-policy']).toBe(CODEMAP_FRAME_CSP);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.indexOf('Content-Security-Policy')).toBeLessThan(res.body.indexOf('window.CODEMAP'));
    expect(res.body).toContain('"reach":2');
    expect(res.body.endsWith(ROW.html)).toBe(true);
  });

  it('answers 404 with a plain message for an unknown id, a map without HTML or a bad URL', () => {
    for (const url of ['codemap-frame://map/8', 'codemap-frame://map/x', 'https://example.com/']) {
      const res = codemapFrameResponse(url, readMap);
      expect(res.status, url).toBe(404);
      expect(res.headers['content-security-policy']).toBe(CODEMAP_FRAME_CSP);
      expect(res.body).not.toMatch(/<script/i);
    }
    expect(codemapFrameResponse('codemap-frame://map/7', () => ({ ...ROW, html: null })).status).toBe(404);
    expect(codemapFrameResponse('codemap-frame://map/7', () => { throw new Error('db closed'); }).status).toBe(404);
  });
});

describe('the session-level request block (AC2)', () => {
  it('cancels every request from a sub-frame', () => {
    const sub = frame(TOP, 'codemap-frame://map/7');
    for (const [url, resourceType] of [
      ['https://evil.example/x.png', 'image'],
      ['https://evil.example/x.js', 'script'],
      ['https://evil.example/api', 'xhr'],
      ['file:///C:/Users/me/.ssh/id_rsa', 'other'],
      ['data:text/html,hi', 'subFrame'],
      ['https://evil.example/', 'subFrame'],
      ['codemap-frame://map/7', 'image'],
    ]) {
      expect(shouldBlockFrameRequest({ url, resourceType, frame: sub }), url).toBe(true);
    }
  });

  it('lets the Map frame document itself load, and leaves the app frame alone', () => {
    expect(shouldBlockFrameRequest({ url: 'codemap-frame://map/7', resourceType: 'subFrame', frame: frame(TOP) })).toBe(false);
    expect(shouldBlockFrameRequest({ url: 'file:///app/main.js', resourceType: 'script', frame: TOP })).toBe(false);
    expect(shouldBlockFrameRequest({ url: 'http://127.0.0.1:5175/src/main.js', resourceType: 'script', frame: TOP })).toBe(false);
    expect(shouldBlockFrameRequest({ url: 'file:///app/index.html', resourceType: 'mainFrame', frame: null })).toBe(false);
  });

  it('cancels a sub-frame load when the frame cannot be inspected', () => {
    const disposed = { get parent() { throw new Error('Render frame was disposed'); } };
    expect(shouldBlockFrameRequest({ url: 'https://evil.example/', resourceType: 'subFrame', frame: disposed })).toBe(true);
    expect(shouldBlockFrameRequest({ url: 'https://evil.example/', resourceType: 'subFrame', frame: null })).toBe(true);
    expect(shouldBlockFrameRequest({ url: 'file:///app/x.js', resourceType: 'script', frame: disposed })).toBe(false);
  });

  it('installCodemapFrame handles the scheme and hooks onBeforeRequest on the session', async () => {
    let handler;
    let listener;
    const protocol = { handle: vi.fn((scheme, fn) => { handler = fn; }) };
    const session = { webRequest: { onBeforeRequest: vi.fn((fn) => { listener = fn; }) } };
    installCodemapFrame({ protocol, session, readMap });
    expect(protocol.handle).toHaveBeenCalledWith('codemap-frame', expect.any(Function));
    const res = await handler(new Request('codemap-frame://map/7'));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-security-policy')).toBe(CODEMAP_FRAME_CSP);
    expect(await res.text()).toContain('window.CODEMAP');
    const cb = vi.fn();
    listener({ url: 'https://evil.example/', resourceType: 'image', frame: frame(TOP) }, cb);
    expect(cb).toHaveBeenCalledWith({ cancel: true });
    listener({ url: 'file:///app/main.js', resourceType: 'script', frame: TOP }, cb);
    expect(cb).toHaveBeenLastCalledWith({ cancel: false });
  });
});

describe('no windows open (NFR-049)', () => {
  it('denies every window.open from the renderer and its frames', () => {
    let openHandler;
    const webContents = { setWindowOpenHandler: vi.fn((fn) => { openHandler = fn; }) };
    denyWindowOpen(webContents);
    expect(openHandler({ url: 'https://evil.example/' })).toEqual({ action: 'deny' });
  });
});
