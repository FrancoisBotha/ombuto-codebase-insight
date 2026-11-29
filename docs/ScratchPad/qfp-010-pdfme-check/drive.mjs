// QFP-010 running-app check (epic 51 FR-250): opens pdfme in the real app
// (this checkout's built renderer, `npm run build`) with a throw-away
// userData folder that already holds the after analysis (analyse.mjs), waits
// until the footer says "Analysed", opens Code Quality → Dead Code and reads
// the group rows (data-test="q-dead-group") and the plain rows, opens the
// lineBreak.ts group and screenshots both states.
//   electron drive.mjs <repo> <worktree> <userDataDir> <outDir>
// The repo comes first: the app opens the first plain argument (launchOpen.js).
import { app, dialog, BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [repo, worktree, userData, outDir] = process.argv.slice(-4);
fs.mkdirSync(outDir, { recursive: true });
app.setPath('userData', userData);
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [repo] });

await import(pathToFileURL(path.join(worktree, 'src/main/main.js')).href);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log('[drive]', ...a);
const results = {};

async function getWin() {
  for (;;) {
    const w = BrowserWindow.getAllWindows()[0];
    if (w) return w;
    await sleep(200);
  }
}

app.whenReady().then(async () => {
  const win = await getWin();
  await new Promise((r) => (win.webContents.isLoading() ? win.webContents.once('did-finish-load', r) : r()));
  win.setSize(1500, 950);
  const errors = [];
  win.webContents.on('console-message', (_e, level, message) => { if (level >= 3) errors.push(message); });
  const js = (code) => win.webContents.executeJavaScript(code, true);
  const shot = async (name) => {
    win.show(); win.focus(); win.webContents.invalidate(); await sleep(700);
    const img = await win.webContents.capturePage();
    fs.writeFileSync(path.join(outDir, name + '.png'), img.toPNG());
    log('shot', name);
  };
  const waitFor = async (expr, ms = 60000) => {
    for (let i = 0; i < ms / 250; i++) {
      if (await js(expr)) return true;
      await sleep(250);
    }
    return false;
  };
  const clickText = (sel, text) =>
    js(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(sel)})].find(e => e.textContent.trim().startsWith(${JSON.stringify(text)})); if (el) { el.click(); return true; } return false; })()`);

  await sleep(1500);
  await clickText('button', 'Open Folder');
  log('open clicked');
  for (let i = 0; i < 1500; i++) {
    const body = await js(`document.body.innerText`);
    const t = body.match(/Analysed [^\n]*/)?.[0] || '';
    if (i > 5 && !/Analysing/.test(body) && t && !t.includes('never')) { log('footer:', t); results.footer = t; break; }
    if (i % 30 === 0) log('waiting:', body.match(/Analysing[^\n]*/)?.[0] || t);
    await sleep(1000);
  }
  await sleep(1500);

  await clickText('.om-board-item', 'Code Quality');
  await waitFor(`!!document.querySelector('[data-test="q-tab"][data-tab="dead"]')`, 20000);
  await js(`document.querySelector('[data-test="q-tab"][data-tab="dead"]').click()`);
  await waitFor(`!!document.querySelector('[data-test="q-dead-group"]')`, 20000);
  await sleep(800);
  results.deadTabPill = await js(`document.querySelector('[data-test="q-tab"][data-tab="dead"] [data-test="q-pill"]')?.innerText ?? null`);
  results.groups = await js(`[...document.querySelectorAll('[data-test="q-dead-group"]')].map(b => ({ path: b.dataset.path, reason: b.dataset.reason, expanded: b.getAttribute('aria-expanded'), text: b.innerText.replace(/\\s+/g, ' ').trim() }))`);
  results.lineBreakPlainRows = await js(`[...document.querySelectorAll('[data-path="packages/schemas/src/text/lineBreak.ts"]')].filter(e => e.dataset.test !== 'q-dead-group' && e.dataset.test !== 'q-dead-group-item').length`);
  results.mocksRows = await js(`[...document.querySelectorAll('[data-path^="packages/ui/__mocks__/"]')].length`);
  await shot('1-dead-code-grouped');

  const opened = await js(`(() => { const b = document.querySelector('[data-test="q-dead-group"][data-path="packages/schemas/src/text/lineBreak.ts"]'); if (!b) return false; b.click(); return true; })()`);
  await sleep(600);
  results.lineBreakOpened = opened && {
    expanded: await js(`document.querySelector('[data-test="q-dead-group"][data-path="packages/schemas/src/text/lineBreak.ts"]').getAttribute('aria-expanded')`),
    items: await js(`document.querySelectorAll('[data-test="q-dead-group-item"][data-path="packages/schemas/src/text/lineBreak.ts"]').length`),
    firstItems: await js(`[...document.querySelectorAll('[data-test="q-dead-group-item"][data-path="packages/schemas/src/text/lineBreak.ts"]')].slice(0, 3).map(e => e.innerText.replace(/\\s+/g, ' ').trim())`),
  };
  await shot('2-dead-code-group-open');

  results.rendererErrors = errors;
  fs.writeFileSync(path.join(outDir, 'app-check.json'), JSON.stringify(results, null, 2));
  log(JSON.stringify(results, null, 2));
  app.exit(0);
});
