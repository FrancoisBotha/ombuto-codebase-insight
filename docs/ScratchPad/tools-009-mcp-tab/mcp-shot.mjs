// TOOLS-009 check: open <repo> in the real app with a throwaway userData, wait
// for the analysis, turn tool access on, open Settings > MCP and take
// screenshots of the instructions, the section and the Available tools table.
//   npx electron mcp-shot.mjs <worktree> <repo> <outDir>
import { app, dialog, BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [worktree, repo, outDir] = process.argv.slice(-3);
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'electron.pid'), String(process.pid));
app.setPath('userData', path.join(outDir, 'userData'));
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [repo] });
await import(pathToFileURL(path.join(worktree, 'src/main/main.js')).href);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log('[shot]', new Date().toISOString().slice(11, 19), ...a);
const result = {};

app.whenReady().then(async () => {
  let win;
  while (!(win = BrowserWindow.getAllWindows()[0])) await sleep(200);
  await new Promise((r) => (win.webContents.isLoading() ? win.webContents.once('did-finish-load', r) : r()));
  win.setSize(1500, 1000);
  const js = (code) => win.webContents.executeJavaScript(code, true);
  const shot = async (name) => { fs.writeFileSync(path.join(outDir, name + '.png'), (await win.webContents.capturePage()).toPNG()); log('shot', name); };
  try {
    await sleep(1500);
    await js(`[...document.querySelectorAll('button')].find(b => b.textContent.trim().startsWith('Open Folder'))?.click()`);
    for (let i = 0; i < 900; i++) {
      const body = await js('document.body.innerText');
      const t = body.match(/Analysed [^\n]*/)?.[0] || '';
      if (i > 5 && !body.includes('Analysing') && t && !t.includes('never')) { log('analysed:', t); break; }
      await sleep(1000);
    }
    result.enable = await js(`window.insight.toolAccess.set({ enabled: true, scopes: { source: false } })`);
    await js(`[...document.querySelectorAll('.om-board-item')].find(e => e.textContent.trim().startsWith('Settings'))?.click()`);
    await sleep(1500);
    await js(`document.querySelector('#settings-tab-mcp')?.click()`);
    await sleep(2000);
    result.tabs = await js(`[...document.querySelectorAll('[role=tab][id^=settings-tab-]')].map(t => t.textContent.trim())`);
    result.steps = await js(`document.querySelectorAll('[data-mcp-step]').length`);
    result.tools = await js(`[...document.querySelectorAll('[data-available-tool]')].map(r => ({ name: r.dataset.toolName, off: r.dataset.toolOff === 'true' }))`);
    result.generalHasSection = await js(`!!document.querySelector('#settings-panel-general [data-tool-access]')`);
    await shot('mcp-top');
    await js(`document.querySelector('[data-agent-setup]')?.scrollIntoView({ block: 'start' })`);
    await sleep(500);
    await shot('mcp-section');
    await js(`document.querySelector('[data-available-tools]')?.scrollIntoView({ block: 'start' })`);
    await sleep(500);
    await shot('mcp-tools');
    await js(`window.scrollBy(0, 0); document.querySelector('[data-available-tool][data-tool-name="read_file"]')?.scrollIntoView({ block: 'center' })`);
    await sleep(500);
    await shot('mcp-tools-scope-off');
  } catch (e) {
    result.error = String(e?.stack || e);
  }
  fs.writeFileSync(path.join(outDir, 'result.json'), JSON.stringify(result, null, 2));
  log('done');
  app.exit(0);
});
