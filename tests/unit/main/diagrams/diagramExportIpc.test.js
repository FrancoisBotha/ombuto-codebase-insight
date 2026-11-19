// CDIAG-011 (epic 17 FR-117): diagrams:export shows a native save dialog in
// main and writes the file there; diagrams:copy puts text on the clipboard.
// Electron's dialog, fs and clipboard are injected so this runs without
// Electron.
import { describe, it, expect, vi } from 'vitest';
import path from 'node:path';
import { createDiagramExportHandlers } from '../../../../src/main/diagrams/diagramExportIpc.js';
import { diagramSource } from '../../../../src/shared/diagrams/diagramSource.js';
import { hostileErdModel } from '../../../fixtures/diagrams/models.js';

const DIR = path.join('home', 'me', 'Downloads');

function setup({ pick = (o) => ({ canceled: false, filePath: o.defaultPath }), fail = null } = {}) {
  const showSaveDialog = vi.fn(async (o) => pick(o));
  const writeFile = vi.fn(async () => { if (fail) throw new Error(fail); });
  const writeClipboard = vi.fn();
  const h = createDiagramExportHandlers({ showSaveDialog, writeFile, writeClipboard, defaultDir: () => DIR });
  return { h, showSaveDialog, writeFile, writeClipboard };
}

describe('diagrams:export (criterion 1)', () => {
  it('opens a save dialog at the default file name with the format filter, then writes the text', async () => {
    const { h, showSaveDialog, writeFile } = setup();
    const r = await h.exportFile({ format: 'mmd', fileName: 'harbor-database-schema-abcdef1.mmd', data: 'erDiagram\n' });
    const opts = showSaveDialog.mock.calls[0][0];
    expect(opts.defaultPath).toBe(path.join(DIR, 'harbor-database-schema-abcdef1.mmd'));
    expect(opts.filters).toEqual([{ name: 'Mermaid', extensions: ['mmd'] }]);
    expect(writeFile).toHaveBeenCalledWith(path.join(DIR, 'harbor-database-schema-abcdef1.mmd'), 'erDiagram\n');
    expect(r).toEqual({ ok: true, path: path.join(DIR, 'harbor-database-schema-abcdef1.mmd') });
  });

  it('writes .puml, .svg and .png (bytes as a Buffer)', async () => {
    const { h, writeFile, showSaveDialog } = setup();
    await h.exportFile({ format: 'puml', fileName: 'a.puml', data: '@startuml\n@enduml\n' });
    await h.exportFile({ format: 'svg', fileName: 'a.svg', data: '<svg xmlns="http://www.w3.org/2000/svg"/>' });
    await h.exportFile({ format: 'png', fileName: 'a.png', data: new Uint8Array([137, 80, 78, 71]) });
    expect(showSaveDialog.mock.calls.map((c) => c[0].filters[0].extensions[0])).toEqual(['puml', 'svg', 'png']);
    const png = writeFile.mock.calls[2][1];
    expect(Buffer.isBuffer(png)).toBe(true);
    expect([...png]).toEqual([137, 80, 78, 71]);
  });

  it('adds the extension when the user types a name without it', async () => {
    const { h, writeFile } = setup({ pick: () => ({ canceled: false, filePath: path.join(DIR, 'mine') }) });
    const r = await h.exportFile({ format: 'svg', fileName: 'a.svg', data: '<svg/>' });
    expect(r.path).toBe(path.join(DIR, 'mine.svg'));
    expect(writeFile.mock.calls[0][0]).toBe(path.join(DIR, 'mine.svg'));
  });

  it('writes nothing when the dialog is cancelled', async () => {
    const { h, writeFile } = setup({ pick: () => ({ canceled: true, filePath: undefined }) });
    expect(await h.exportFile({ format: 'mmd', fileName: 'a.mmd', data: 'x' })).toEqual({ ok: false, canceled: true });
    expect(writeFile).not.toHaveBeenCalled();
  });

  it('reports a write failure', async () => {
    const { h } = setup({ fail: 'EACCES: permission denied' });
    expect(await h.exportFile({ format: 'mmd', fileName: 'a.mmd', data: 'x' })).toEqual({ ok: false, canceled: false, error: 'EACCES: permission denied' });
  });

  it('rejects a bad request before any dialog', async () => {
    const { h, showSaveDialog } = setup();
    await expect(h.exportFile({ format: 'exe', fileName: 'a', data: 'x' })).rejects.toThrow(TypeError);
    await expect(h.exportFile({ format: 'png', fileName: 'a', data: 'x' })).rejects.toThrow(TypeError);
    expect(showSaveDialog).not.toHaveBeenCalled();
  });

  it('never lets the file name leave the default folder', async () => {
    const { h, showSaveDialog } = setup();
    await h.exportFile({ format: 'mmd', fileName: '../../../etc/passwd', data: 'x' });
    expect(showSaveDialog.mock.calls[0][0].defaultPath).toBe(path.join(DIR, 'passwd.mmd'));
  });

  it('writes hostile names exactly as the escaped generator produced them (criterion 7)', async () => {
    const { h, writeFile } = setup();
    const text = diagramSource(hostileErdModel(), 'mermaid').text;
    await h.exportFile({ format: 'mmd', fileName: 'h.mmd', data: text });
    expect(writeFile.mock.calls[0][1]).toBe(text);
  });
});

describe('diagrams:copy (criterion 3)', () => {
  it('puts the text on the clipboard', () => {
    const { h, writeClipboard } = setup();
    expect(h.copy('flowchart LR\n')).toEqual({ ok: true });
    expect(writeClipboard).toHaveBeenCalledWith('flowchart LR\n');
  });
  it('rejects anything but a string', () => {
    const { h } = setup();
    expect(() => h.copy(42)).toThrow(TypeError);
  });
});
