// The Map frame's document (epic 26 §3 "Map tab (sandboxed)", FR-165, NFR-049).
// Pure: shared by main (which serves it) and the tests.
//
// The document is Insight's CSP meta tag, then a script setting
// window.CODEMAP (the validated JSON plus its computed object), then the
// model's HTML, in that order. The frame is sandboxed with allow-scripts only
// (no allow-same-origin, top navigation, popups or forms), so its origin is
// opaque and it can't reach the app.
//
// Why a scheme and not srcdoc: an about:srcdoc document inherits its parent's
// CSP, and the app renderer's CSP is script-src 'self', so the map's inline
// scripts could never run in a srcdoc frame. Main serves this document on the
// codemap-frame scheme instead (src/main/shell/codemapFrame.js), with the frame
// CSP as a response header as well as the meta tag, and cancels every other
// request from the frame at the session level.

/** The frame's CSP: no network, inline script and style, data: images and fonts. */
export const CODEMAP_FRAME_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:";

/** The iframe sandbox attribute: scripts only. */
export const CODEMAP_FRAME_SANDBOX = 'allow-scripts';

/** The scheme main serves the frame document on. */
export const CODEMAP_FRAME_SCHEME = 'codemap-frame';

const ESCAPES = { '<': '\\u003c', '>': '\\u003e', '&': '\\u0026', '\u2028': '\\u2028', '\u2029': '\\u2029' };

/**
 * JSON that is safe inside an inline <script>: no value can close the script,
 * open a comment or tag, or break the line (U+2028, U+2029).
 * @param {unknown} value
 * @returns {string}
 */
export function serializeForScript(value) {
  const json = JSON.stringify(value === undefined ? null : value) ?? 'null';
  return json.replace(/[<>&\u2028\u2029]/g, (c) => ESCAPES[c]);
}

/**
 * The frame document: CSP meta, window.CODEMAP, then the model's HTML.
 * @param {object|null} data  the window.CODEMAP object (codemapWindowData)
 * @param {string|null} html  the model's HTML
 * @returns {string}
 */
export function buildCodemapFrameDocument(data, html) {
  return (
    '<!doctype html><meta charset="utf-8">' +
    `<meta http-equiv="Content-Security-Policy" content="${CODEMAP_FRAME_CSP}">` +
    `<script>window.CODEMAP = ${serializeForScript(data ?? null)};</script>` +
    (typeof html === 'string' ? html : '')
  );
}

/** codemap-frame://map/<id> for a stored code map (its id). */
export function codemapFrameUrl(mapId) {
  if (!Number.isInteger(mapId) || mapId < 0) throw new TypeError('mapId must be a non-negative integer');
  return `${CODEMAP_FRAME_SCHEME}://map/${mapId}`;
}

/** The map id of a codemap-frame URL, or null. A query string is ignored. */
export function parseCodemapFrameUrl(url) {
  if (typeof url !== 'string') return null;
  const m = /^codemap-frame:\/\/map\/(\d{1,15})\/?(?:\?[^#]*)?$/.exec(url);
  return m ? Number(m[1]) : null;
}
