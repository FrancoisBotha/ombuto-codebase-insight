// Main's side of the Code Map Map frame (epic 26 §3 "Map tab (sandboxed)",
// FR-165, NFR-049). Electron is injected, so unit tests drive it with stubs.
//
// - registerCodemapFrameScheme: the codemap-frame scheme, standard and secure
//   only (no fetch API, CORS, service workers or streaming). Call before ready.
// - codemapFrameResponse / installCodemapFrame: codemap-frame://map/<id>
//   answers the frame document of that stored map in the open repo
//   (src/shared/codemap/frameDocument.js: CSP meta + window.CODEMAP + the
//   model's HTML), with the frame CSP as a header too and no caching. A
//   missing map, a map without HTML or a bad URL answers a 404 message.
//   (A srcdoc frame would inherit the renderer's CSP, script-src 'self', and
//   the map's scripts could never run; see frameDocument.js.)
// - shouldBlockFrameRequest: the session-level block. Every request from a
//   sub-frame is cancelled, except the codemap-frame document load itself.
//   The app's only frames are the Map frame and the report preview (no
//   scripts, self-contained), so neither needs the network. A sub-frame load
//   whose frame can't be inspected is cancelled too.
// - denyWindowOpen: no window ever opens from the renderer or its frames
//   (links go through shell:openExternal).
import { CODEMAP_FRAME_CSP, CODEMAP_FRAME_SCHEME, buildCodemapFrameDocument, parseCodemapFrameUrl } from '../../shared/codemap/frameDocument.js';
import { codemapWindowData } from '../ai/codemap/codemapStore.js';

const NOT_FOUND = 'The code map could not be loaded. The Flows, Modules and Report tabs show the same validated map.';

/** @param {Electron.Protocol} protocol */
export function registerCodemapFrameScheme(protocol) {
  protocol.registerSchemesAsPrivileged([{ scheme: CODEMAP_FRAME_SCHEME, privileges: { standard: true, secure: true } }]);
}

const headers = (type) => ({
  'content-type': type,
  'content-security-policy': CODEMAP_FRAME_CSP,
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
});

/**
 * @param {string} url  the requested codemap-frame URL
 * @param {(id: number) => object|null} readMap  a stored code map row view of the open repo (codemapStore getCodeMapById)
 * @returns {{status: number, headers: Record<string, string>, body: string}}
 */
export function codemapFrameResponse(url, readMap) {
  const notFound = { status: 404, headers: headers('text/plain; charset=utf-8'), body: NOT_FOUND };
  const id = parseCodemapFrameUrl(url);
  if (id === null) return notFound;
  let row;
  try {
    row = readMap(id);
  } catch {
    return notFound;
  }
  if (!row || row.status !== 'ok' || typeof row.html !== 'string' || row.html === '') return notFound;
  return { status: 200, headers: headers('text/html; charset=utf-8'), body: buildCodemapFrameDocument(codemapWindowData(row), row.html) };
}

/** True when a session request must be cancelled: anything from a sub-frame but the Map frame's document load. */
export function shouldBlockFrameRequest(details) {
  const type = details?.resourceType;
  const url = typeof details?.url === 'string' ? details.url : '';
  let sub;
  try {
    const frame = details?.frame;
    sub = frame ? frame.parent !== null && frame.parent !== undefined : type === 'subFrame';
  } catch {
    // A disposed frame: cancel anything that would load into a frame.
    sub = type === 'subFrame';
  }
  if (!sub) return false;
  return !(type === 'subFrame' && parseCodemapFrameUrl(url) !== null);
}

/**
 * Serves the codemap-frame scheme and installs the session-level block.
 * @param {{protocol: Electron.Protocol, session: Electron.Session, readMap: (id: number) => object|null}} deps
 */
export function installCodemapFrame({ protocol, session, readMap }) {
  protocol.handle(CODEMAP_FRAME_SCHEME, (request) => {
    const res = codemapFrameResponse(request.url, readMap);
    return new Response(res.body, { status: res.status, headers: res.headers });
  });
  session.webRequest.onBeforeRequest((details, callback) => callback({ cancel: shouldBlockFrameRequest(details) }));
}

/** @param {Electron.WebContents} webContents */
export function denyWindowOpen(webContents) {
  webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
}
