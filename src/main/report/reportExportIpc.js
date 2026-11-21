// SHARE-004: main builds the report; the renderer sends only export options.
// Electron and filesystem operations are injected for unit tests.
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { renderReportHtml, architectureSvg } from '../../shared/report/reportHtml.js';
import { renderReportMarkdown } from '../../shared/report/reportMarkdown.js';
import { validateReportSettingsPatch } from './reportSettingsStore.js';

const FORMATS = Object.freeze({ html: 'HTML', md: 'Markdown', pdf: 'PDF' });

function safeRepoName(name) {
  return String(name ?? 'repository').replace(/[<>:"/\\|?*\x00-\x1f]/g, '-').replace(/[. ]+$/g, '').slice(0, 120) || 'repository';
}

/** Returns a printer using a fresh, nonpersistent session for each export. */
export function createReportPdfPrinter({ BrowserWindow, session }) {
  return async (html) => {
    const isolated = session.fromPartition(`report-pdf-${randomUUID()}`, { cache: false });
    const documentUrl = `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
    // Electron passes the data: document itself through onBeforeRequest, so
    // only that exact URL may load. Every other request (remote resources,
    // local files, other data: URLs, redirects) is cancelled.
    isolated.webRequest.onBeforeRequest((details, callback) => callback({ cancel: details.url !== documentUrl }));
    let win;
    try {
      win = new BrowserWindow({
        show: false,
        webPreferences: {
          javascript: false,
          sandbox: true,
          nodeIntegration: false,
          contextIsolation: true,
          session: isolated,
        },
      });
      await win.loadURL(documentUrl);
      return await win.webContents.printToPDF({ pageSize: 'A4', printBackground: true });
    } finally {
      win?.destroy();
    }
  };
}

/** exportFile always resolves {ok, path? / canceled? / error?}. */
export function createReportExportHandlers({ buildModel, showSaveDialog, writeFile, printPdf, defaultDir, now = () => new Date(), appVersion = () => null }) {
  return {
    async exportFile(request, win = null) {
      try {
        if (!request || typeof request !== 'object' || !Object.hasOwn(FORMATS, request.format)) {
          throw new TypeError('Report format must be html, md or pdf.');
        }
        const { format, sections, includeNames } = request;
        const choice = {};
        if (sections !== undefined) choice.sections = sections;
        if (includeNames !== undefined) choice.includeNames = includeNames;
        validateReportSettingsPatch(choice);
        const model = await buildModel(choice);
        if (model?.available !== true) throw new Error(model?.reason ?? 'Analyse a repository first.');
        const generatedAt = now();
        const options = { generatedAt, appVersion: appVersion() };
        const date = generatedAt.toISOString().slice(0, 10);
        const picked = await showSaveDialog({
          title: `Export report as ${FORMATS[format]}`,
          defaultPath: path.join(defaultDir(), `${safeRepoName(model.repo?.name)}-health-${date}.${format}`),
          filters: [{ name: FORMATS[format], extensions: [format] }],
          properties: ['createDirectory', 'showOverwriteConfirmation'],
        }, win);
        if (!picked || picked.canceled || !picked.filePath) return { ok: false, canceled: true };
        const filePath = path.extname(picked.filePath).toLowerCase() === `.${format}` ? picked.filePath : `${picked.filePath}.${format}`;
        let data;
        if (format === 'md') {
          const architecture = model.sections?.architecture;
          const selected = model.options?.sections ?? Object.keys(model.sections ?? {});
          const svg = selected.includes('architecture') && architecture?.available === true ? architectureSvg(architecture) : null;
          if (svg) {
            const svgPath = `${filePath.slice(0, -3)}.svg`;
            await writeFile(svgPath, svg);
            options.architectureSvgName = path.basename(svgPath);
          }
          data = renderReportMarkdown(model, options);
        } else {
          const html = renderReportHtml(model, options);
          data = format === 'pdf' ? await printPdf(html) : html;
        }
        await writeFile(filePath, data);
        return { ok: true, path: filePath };
      } catch (error) {
        return { ok: false, error: error?.message || String(error) };
      }
    },
  };
}
