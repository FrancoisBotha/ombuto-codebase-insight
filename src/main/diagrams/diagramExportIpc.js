// IPC handlers for diagrams:export and diagrams:copy (CDIAG-011, epic 17
// FR-117). The renderer builds the file contents (Mermaid / PlantUML text, a
// standalone SVG, a PNG rasterised from it at 2x); main shows the native save
// dialog, starting in `defaultDir` with the default
// <repo>-<diagram>-<short sha>.<ext> name, and writes the file. Nothing here
// touches the network. Electron-free so it can be unit tested: main passes
// dialog.showSaveDialog, fs.promises.writeFile and clipboard.writeText.
import path from 'node:path';
import { validateExportRequest, EXPORT_FORMAT_INFO } from '../../shared/diagrams/diagramExport.js';

/**
 * @param {{showSaveDialog: (options: object, win?: any) => Promise<{canceled: boolean, filePath?: string}>,
 *          writeFile: (filePath: string, data: string|Buffer) => Promise<void>,
 *          writeClipboard: (text: string) => void,
 *          defaultDir: () => string}} deps
 */
export function createDiagramExportHandlers({ showSaveDialog, writeFile, writeClipboard, defaultDir }) {
  return {
    /**
     * @param {{format: string, fileName: string, data: string|Uint8Array}} request
     * @param {any} [win]  the window the dialog belongs to (passed through to showSaveDialog)
     * @returns {Promise<{ok: true, path: string} | {ok: false, canceled: boolean, error?: string}>}
     */
    async exportFile(request, win = null) {
      const { format, fileName, data } = validateExportRequest(request);
      const info = EXPORT_FORMAT_INFO[format];
      const picked = await showSaveDialog({
        title: `Export diagram as ${info.label}`,
        defaultPath: path.join(defaultDir(), fileName),
        filters: [{ name: info.filter, extensions: [format] }],
        properties: ['createDirectory', 'showOverwriteConfirmation'],
      }, win);
      if (!picked || picked.canceled || !picked.filePath) return { ok: false, canceled: true };
      let filePath = picked.filePath;
      if (path.extname(filePath).toLowerCase() !== `.${format}`) filePath = `${filePath}.${format}`;
      try {
        await writeFile(filePath, typeof data === 'string' ? data : Buffer.from(data.buffer, data.byteOffset, data.byteLength));
      } catch (err) {
        return { ok: false, canceled: false, error: err?.message || String(err) };
      }
      return { ok: true, path: filePath };
    },

    /** Copy Mermaid: the text on the system clipboard. */
    copy(text) {
      if (typeof text !== 'string') throw new TypeError('diagrams: copy needs text');
      writeClipboard(text);
      return { ok: true };
    },
  };
}
