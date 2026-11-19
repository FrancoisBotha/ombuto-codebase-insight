// Diagram exports (CDIAG-011, epic 17 FR-117, NFR-032): the Export menu, the
// default file name, the prototype keyboard shortcuts and the check main runs
// on a diagrams:export request. Shared by the Diagrams screen
// (src/renderer/views/DiagramsView.vue) and main
// (src/main/diagrams/diagramExportIpc.js). Pure module, no I/O.
//
// Formats: .mmd and .puml are the CDIAG-008 source text
// (./diagramSource.js), .svg is a standalone drawing and .png is that SVG
// rasterised at PNG_SCALE in the renderer (src/renderer/lib/diagramSvg.js).
// main only shows the native save dialog and writes the bytes.
//
// Default file name: <repo>-<diagram>-<short sha>.<ext>, each part slugged to
// [a-z0-9-] so a hostile repo or diagram name can't reach the file system.
import { DIAGRAM_LABELS } from './diagramModel.js';
import { formatSupport } from './diagramSource.js';

/** File formats, in Export menu order. */
export const EXPORT_FORMATS = Object.freeze(['mmd', 'puml', 'svg', 'png']);

/** PNG exports are rasterised at twice the drawing size. */
export const PNG_SCALE = 2;

/** Largest export main will write (a 2x PNG of a very large diagram fits well inside). */
export const MAX_EXPORT_BYTES = 64 * 1024 * 1024;

/**
 * Per format: menu label and icon, the shortcut key (with ⌘⇧ / Ctrl+Shift),
 * the save-dialog filter name, the diagramSource format for text formats,
 * and whether the data is bytes.
 */
export const EXPORT_FORMAT_INFO = Object.freeze({
  mmd: Object.freeze({ label: 'Mermaid', icon: 'language-markdown-outline', key: 'M', filter: 'Mermaid', source: 'mermaid', binary: false }),
  puml: Object.freeze({ label: 'PlantUML', icon: 'leaf', key: null, filter: 'PlantUML', source: 'plantuml', binary: false }),
  svg: Object.freeze({ label: 'SVG', icon: 'svg', key: 'S', filter: 'SVG image', source: null, binary: false }),
  png: Object.freeze({ label: 'PNG · 2×', icon: 'file-image-outline', key: 'P', filter: 'PNG image', source: null, binary: true }),
});

/** The Copy Mermaid item: ⌘C / Ctrl+C. */
export const COPY_ITEM = Object.freeze({ id: 'copy', label: 'Copy Mermaid', icon: 'content-copy', key: 'C' });

const SHORTCUT_KEYS = Object.freeze({ m: 'mmd', s: 'svg', p: 'png' });

/** Lower-case [a-z0-9] runs joined by '-', at most `max` characters; '' when nothing is left. */
export function slug(text, max = 60) {
  const s = String(text ?? '')
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return s.slice(0, max).replace(/-+$/, '');
}

/**
 * The default export file name: <repo>-<diagram>-<short sha>.<ext>. The
 * diagram part is the model's title (else the type label); the sha part is
 * left out when the commit is unknown.
 *
 * @param {{repoName?: string|null, title?: string|null, type?: string|null, commitSha?: string|null}} d
 * @param {string} ext  without the dot
 */
export function exportFileName({ repoName, title, type, commitSha } = {}, ext) {
  const repo = slug(repoName, 40) || 'repo';
  const diagram = slug(title) || slug(DIAGRAM_LABELS[type] ?? type) || 'diagram';
  const sha = slug(String(commitSha ?? '').slice(0, 7));
  return `${[repo, diagram, sha].filter(Boolean).join('-')}.${ext}`;
}

/** '⌘⇧M' on macOS, 'Ctrl+Shift+M' on Windows and Linux. */
export function shortcutLabel(key, { shift = false, mac = false } = {}) {
  if (!key) return '';
  if (mac) return `⌘${shift ? '⇧' : ''}${key}`;
  return `Ctrl+${shift ? 'Shift+' : ''}${key}`;
}

/**
 * The Export menu for a diagram type: Mermaid, PlantUML, SVG, PNG 2× and Copy
 * Mermaid. A format with no equivalent for the type (PlantUML and the git
 * graph) is disabled with the reason; SVG and PNG are disabled with
 * `pictureReason` while there is no drawing to export.
 *
 * @param {string} type
 * @param {{mac?: boolean, pictureReason?: string|null}} [opts]
 * @returns {Array<{id: string, label: string, ext: string, shortcut: string, icon: string, disabled: boolean, reason: string|null}>}
 */
export function exportMenu(type, { mac = false, pictureReason = null } = {}) {
  const items = EXPORT_FORMATS.map((id) => {
    const f = EXPORT_FORMAT_INFO[id];
    let reason = null;
    if (f.source) {
      const s = formatSupport(type, f.source);
      if (!s.supported) reason = s.reason;
    } else if (pictureReason) {
      reason = pictureReason;
    }
    return { id, label: f.label, ext: `.${id}`, shortcut: shortcutLabel(f.key, { shift: true, mac }), icon: f.icon, disabled: reason !== null, reason };
  });
  items.push({ id: COPY_ITEM.id, label: COPY_ITEM.label, ext: '', shortcut: shortcutLabel(COPY_ITEM.key, { mac }), icon: COPY_ITEM.icon, disabled: false, reason: null });
  return items;
}

/**
 * The export item a key press asks for: ⌘⇧M / ⌘⇧S / ⌘⇧P (Ctrl+Shift on
 * Windows and Linux) for .mmd / .svg / .png and ⌘C / Ctrl+C for Copy
 * Mermaid; null for anything else.
 */
export function exportShortcut(e) {
  if (!e || !(e.metaKey || e.ctrlKey) || e.altKey) return null;
  const k = String(e.key ?? '').toLowerCase();
  if (e.shiftKey) return SHORTCUT_KEYS[k] ?? null;
  return k === 'c' ? 'copy' : null;
}

// eslint-disable-next-line no-control-regex
const UNSAFE_NAME = /[\u0000-\u001f<>:"|?*\u007f]/g;

/** A bare file name ending in `.ext`: no folders, no characters Windows refuses. */
function safeFileName(name, ext) {
  let base = String(name ?? '').replace(/\\/g, '/').split('/').pop() ?? '';
  base = base.replace(UNSAFE_NAME, '-').replace(/^[\s.-]+|[\s.]+$/g, '');
  const dotExt = `.${ext}`;
  if (base.toLowerCase().endsWith(dotExt)) base = base.slice(0, -dotExt.length);
  base = base.replace(/\.+$/, '').slice(0, 180);
  return `${base || 'diagram'}${dotExt}`;
}

/**
 * Checks a diagrams:export request from the renderer and normalises it:
 * a known format, a bare file name with the format's extension, a string for
 * text formats and bytes (Uint8Array or ArrayBuffer) for PNG, under
 * MAX_EXPORT_BYTES. Throws a TypeError otherwise.
 *
 * @param {{format: string, fileName: string, data: string|Uint8Array|ArrayBuffer}} req
 * @returns {{format: string, fileName: string, data: string|Uint8Array}}
 */
export function validateExportRequest(req) {
  if (!req || typeof req !== 'object' || Array.isArray(req)) throw new TypeError('diagrams: an export request must be an object');
  const { format } = req;
  if (typeof format !== 'string' || !EXPORT_FORMATS.includes(format)) throw new TypeError(`diagrams: unknown export format ${JSON.stringify(format)}`);
  const fileName = safeFileName(req.fileName, format);
  let data = req.data;
  if (EXPORT_FORMAT_INFO[format].binary) {
    if (data instanceof ArrayBuffer) data = new Uint8Array(data);
    else if (ArrayBuffer.isView(data)) data = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    else throw new TypeError(`diagrams: ${format} export data must be bytes`);
    if (data.byteLength > MAX_EXPORT_BYTES) throw new TypeError('diagrams: export is too large');
  } else {
    if (typeof data !== 'string') throw new TypeError(`diagrams: ${format} export data must be text`);
    if (data.length > MAX_EXPORT_BYTES) throw new TypeError('diagrams: export is too large');
  }
  return { format, fileName, data };
}
