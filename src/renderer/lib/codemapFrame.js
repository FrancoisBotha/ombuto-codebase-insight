// The host side of the Code Map Map frame (epic 26 §3 "Map tab (sandboxed)",
// FR-165, NFR-049). Pure.
//
// - treePathSets: the analysed tree's file and folder paths (files:tree).
// - acceptFrameMessage: the only message the host acts on is
//   {type: 'openFile', path, line?} with exactly those keys, a repo-relative
//   path that is a file in the analysed tree, and a positive integer line (or
//   none). Anything else is null and ignored. The caller also checks that the
//   message came from the Map frame's own window.
// - mapFrameState: the frame (on main's codemap-frame scheme) for a stored map
//   with HTML, else a message saying why there is none, pointing to the other tabs.
import { codemapFrameUrl } from '../../shared/codemap/frameDocument.js';

export { CODEMAP_FRAME_SANDBOX } from '../../shared/codemap/frameDocument.js';

/** Where to look when the Map tab can't show the map. */
export const MAP_OTHER_TABS = 'The Flows, Modules and Report tabs show the same validated map.';

/** Shown when the frame fails to load. */
export const MAP_LOAD_FAILED = `The map's HTML could not be loaded. ${MAP_OTHER_TABS}`;

const MAX_PATH = 1024;
const MAX_LINE = 10_000_000;
const ALLOWED_KEYS = new Set(['type', 'path', 'line']);

/**
 * @param {{children?: Array<object>}|null} tree  files:tree
 * @returns {{files: Set<string>, dirs: Set<string>}}
 */
export function treePathSets(tree) {
  const files = new Set();
  const dirs = new Set();
  const walk = (nodes) => {
    for (const n of Array.isArray(nodes) ? nodes : []) {
      if (!n || typeof n.path !== 'string') continue;
      if (n.type === 'dir') {
        if (n.path) dirs.add(n.path);
        walk(n.children);
      } else files.add(n.path);
    }
  };
  walk(tree?.children);
  return { files, dirs };
}

/** A clean repo-relative path ('./' dropped), or null for absolute, backslash, '..' or empty segments. */
export function cleanRepoPath(value) {
  if (typeof value !== 'string' || value === '' || value.length > MAX_PATH) return null;
  if (value.includes('\\') || value.includes('\0') || value.startsWith('/') || /^[A-Za-z]:/.test(value)) return null;
  const parts = value.split('/');
  while (parts[0] === '.' && parts.length > 1) parts.shift();
  if (parts.some((p) => p === '' || p === '.' || p === '..')) return null;
  return parts.join('/');
}

/**
 * @param {unknown} data  MessageEvent.data from the Map frame
 * @param {Set<string>|null} files  the analysed tree's file paths
 * @returns {{path: string, line: number|null}|null}
 */
export function acceptFrameMessage(data, files) {
  if (!(files instanceof Set) || files.size === 0) return null;
  if (data === null || typeof data !== 'object' || Array.isArray(data)) return null;
  const proto = Object.getPrototypeOf(data);
  if (proto !== Object.prototype && proto !== null) return null;
  const keys = Object.keys(data);
  if (keys.some((k) => !ALLOWED_KEYS.has(k))) return null;
  if (data.type !== 'openFile') return null;
  const path = cleanRepoPath(data.path);
  if (path === null || !files.has(path)) return null;
  const line = data.line;
  if (line === undefined || line === null) return { path, line: null };
  if (!Number.isInteger(line) || line < 1 || line > MAX_LINE) return null;
  return { path, line };
}

/**
 * @param {{id?: number, html?: string|null, validation?: object}|null} row  CODEMAP_LATEST map
 * @returns {{kind: 'frame', url: string} | {kind: 'missing'|'oversized', message: string}}
 */
export function mapFrameState(row) {
  if (!row || !Number.isInteger(row.id)) return { kind: 'missing', message: `There is no map HTML. ${MAP_OTHER_TABS}` };
  if (typeof row.html === 'string' && row.html !== '') return { kind: 'frame', url: codemapFrameUrl(row.id) };
  const note = row.validation?.html ?? null;
  const reason = typeof note?.reason === 'string' && note.reason ? note.reason : 'The model returned no map HTML.';
  const oversized = Number.isFinite(note?.bytes) && note.bytes > 0 && note.stored === false;
  return { kind: oversized ? 'oversized' : 'missing', message: `${reason} ${MAP_OTHER_TABS}` };
}
