import { describe, it, expect, vi } from 'vitest';
import path from 'node:path';
import { createReportExportHandlers, createReportPdfPrinter } from '../../../../src/main/report/reportExportIpc.js';
import { fullModel } from '../../../fixtures/report/reportModels.js';

function setup(overrides = {}) {
  const deps = {
    buildModel: vi.fn(() => fullModel()),
    showSaveDialog: vi.fn(async () => ({ filePath: path.resolve('chosen report') })),
    writeFile: vi.fn(async () => {}),
    printPdf: vi.fn(async () => Buffer.from('pdf')),
    defaultDir: () => path.resolve('Downloads'),
    now: () => new Date('2026-11-21T12:00:00Z'),
    appVersion: () => '0.1.0',
    ...overrides,
  };
  return { ...deps, handler: createReportExportHandlers(deps) };
}

describe('report export', () => {
  it.each(['html', 'md', 'pdf'])('saves %s with the Downloads default and selected model options', async (format) => {
    const s = setup();
    const request = { format, sections: ['summary'], includeNames: true };
    await expect(s.handler.exportFile(request)).resolves.toEqual({ ok: true, path: path.resolve(`chosen report.${format}`) });
    expect(s.buildModel).toHaveBeenCalledWith({ sections: ['summary'], includeNames: true });
    expect(s.showSaveDialog.mock.calls[0][0].defaultPath).toBe(path.resolve(`Downloads/fixture-repo-health-2026-11-21.${format}`));
    if (format === 'pdf') {
      expect(s.printPdf.mock.calls[0][0]).toContain('<!DOCTYPE html>');
      expect(s.writeFile).toHaveBeenCalledWith(path.resolve('chosen report.pdf'), Buffer.from('pdf'));
    } else {
      expect(s.writeFile.mock.calls.at(-1)[1]).toContain(format === 'html' ? '<!DOCTYPE html>' : '# fixture-repo health report');
    }
  });

  it('cancels without writing or printing', async () => {
    const s = setup({ showSaveDialog: async () => ({ canceled: true }) });
    await expect(s.handler.exportFile({ format: 'pdf' })).resolves.toEqual({ ok: false, canceled: true });
    expect(s.writeFile).not.toHaveBeenCalled();
    expect(s.printPdf).not.toHaveBeenCalled();
  });

  it('writes the architecture beside Markdown using the chosen base name and relative link', async () => {
    const s = setup();
    await s.handler.exportFile({ format: 'md' });
    expect(s.writeFile).toHaveBeenCalledWith(path.resolve('chosen report.svg'), expect.stringContaining('<svg'));
    expect(s.writeFile).toHaveBeenCalledWith(path.resolve('chosen report.md'), expect.stringContaining('chosen%20report.svg'));
  });

  it('omits the SVG if architecture is not selected or unavailable', async () => {
    for (const available of [true, false]) {
      const model = fullModel();
      model.sections.architecture.available = available;
      if (available) model.options.sections = ['summary'];
      const s = setup({ buildModel: () => model });
      await s.handler.exportFile({ format: 'md' });
      expect(s.writeFile).toHaveBeenCalledTimes(1);
      expect(s.writeFile.mock.calls[0][1]).not.toContain('## Architecture');
    }
  });

  it.each(['buildModel', 'showSaveDialog', 'writeFile', 'printPdf', 'defaultDir', 'appVersion'])('resolves errors from %s', async (dependency) => {
    const s = setup({ [dependency]: () => { throw new Error('failed'); } });
    await expect(s.handler.exportFile({ format: 'pdf' })).resolves.toEqual({ ok: false, error: 'failed' });
  });

  it.each([null, {}, { format: 'exe' }])('resolves invalid requests as errors', async (request) => {
    const s = setup();
    await expect(s.handler.exportFile(request)).resolves.toEqual({ ok: false, error: expect.any(String) });
    expect(s.showSaveDialog).not.toHaveBeenCalled();
  });

  it('does not export without an analysed model', async () => {
    const s = setup({ buildModel: () => ({ available: false, reason: 'Analyse a repository first.' }) });
    await expect(s.handler.exportFile({ format: 'html' })).resolves.toEqual({ ok: false, error: 'Analyse a repository first.' });
    expect(s.showSaveDialog).not.toHaveBeenCalled();
  });

  it('reports asynchronous sidecar write failures without writing a broken Markdown link', async () => {
    const s = setup({ writeFile: vi.fn(async () => { throw new Error('disk full'); }) });
    await expect(s.handler.exportFile({ format: 'md' })).resolves.toEqual({ ok: false, error: 'disk full' });
    expect(s.writeFile).toHaveBeenCalledTimes(1);
  });

  it('keeps repository path characters out of the default filename', async () => {
    const model = fullModel();
    model.repo.name = '../outside:repo';
    const s = setup({ buildModel: () => model });
    await s.handler.exportFile({ format: 'html' });
    expect(path.dirname(s.showSaveDialog.mock.calls[0][0].defaultPath)).toBe(path.resolve('Downloads'));
  });
});

describe('offline PDF printer', () => {
  it.each(['success', 'load', 'print'])('isolates requests and destroys its hidden window after %s', async (outcome) => {
    const onBeforeRequest = vi.fn();
    const isolated = { webRequest: { onBeforeRequest } };
    const session = { fromPartition: vi.fn(() => isolated) };
    const bytes = Buffer.from('pdf');
    const win = {
      loadURL: vi.fn(async () => { if (outcome === 'load') throw new Error('load'); }),
      webContents: { printToPDF: vi.fn(async () => { if (outcome === 'print') throw new Error('print'); return bytes; }) },
      destroy: vi.fn(),
    };
    const BrowserWindow = vi.fn(function () { return win; });
    const print = createReportPdfPrinter({ BrowserWindow, session });
    const result = print('<html>offline</html>');
    if (outcome === 'success') await expect(result).resolves.toBe(bytes);
    else await expect(result).rejects.toThrow(outcome);
    expect(BrowserWindow).toHaveBeenCalledWith(expect.objectContaining({ show: false, webPreferences: expect.objectContaining({ javascript: false, sandbox: true, nodeIntegration: false, session: isolated }) }));
    expect(session.fromPartition.mock.calls[0][0]).not.toMatch(/^persist:/);
    const block = onBeforeRequest.mock.calls[0].at(-1);
    for (const url of ['https://example.com', 'http://example.com', 'wss://example.com', 'file:///private']) {
      const callback = vi.fn();
      block({ url }, callback);
      expect(callback).toHaveBeenCalledWith({ cancel: true });
    }
    expect(win.loadURL).toHaveBeenCalledWith('data:text/html;charset=utf-8,' + encodeURIComponent('<html>offline</html>'));
    if (outcome !== 'load') expect(win.webContents.printToPDF).toHaveBeenCalledWith({ pageSize: 'A4', printBackground: true });
    expect(win.destroy).toHaveBeenCalledTimes(1);
  });

  // Found in the manual check: Electron passes the data: document itself
  // through onBeforeRequest, so a blanket cancel failed every PDF with
  // ERR_BLOCKED_BY_CLIENT. Only that exact URL may load; nothing else.
  it('lets the report document itself load and cancels every other request', async () => {
    const onBeforeRequest = vi.fn();
    const session = { fromPartition: vi.fn(() => ({ webRequest: { onBeforeRequest } })) };
    const docUrl = 'data:text/html;charset=utf-8,' + encodeURIComponent('<html>offline</html>');
    const decisions = {};
    const win = {
      loadURL: vi.fn(async () => {
        const filter = onBeforeRequest.mock.calls[0].at(-1);
        for (const url of [docUrl, `${docUrl}x`, 'data:image/png;base64,AAAA', 'https://example.com/a.css', 'file:///private']) {
          filter({ url }, (decision) => { decisions[url] = decision; });
        }
      }),
      webContents: { printToPDF: vi.fn(async () => Buffer.from('pdf')) },
      destroy: vi.fn(),
    };
    await createReportPdfPrinter({ BrowserWindow: vi.fn(function () { return win; }), session })('<html>offline</html>');
    expect(decisions[docUrl]).toEqual({ cancel: false });
    for (const url of [`${docUrl}x`, 'data:image/png;base64,AAAA', 'https://example.com/a.css', 'file:///private']) {
      expect(decisions[url]).toEqual({ cancel: true });
    }
  });
});

describe('main process wiring', () => {
  // Found in the manual check: importing Electron's `session` into main.js
  // clashed with main's own `let session` (the repo db session), so the app
  // could not start. main.js must still parse with the export wiring in it.
  it('main.js parses with the report export wiring', async () => {
    const { spawnSync } = await import('node:child_process');
    const run = spawnSync(process.execPath, ['--check', path.resolve('src/main/main.js')], { encoding: 'utf8' });
    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
  });
});
