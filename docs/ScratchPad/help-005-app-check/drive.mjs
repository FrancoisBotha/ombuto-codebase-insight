// HELP-005 running-app check: opens the fixture repo in the real app, visits
// each screen, focuses MetricTip anchors and captures screenshots.
//   electron drive.mjs <worktree> <fixture> <outDir> [explore]
import { app, dialog, BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [worktree, fixture, outDir, mode] = process.argv.slice(-4).length === 4 ? process.argv.slice(-4) : [...process.argv.slice(-3), ''];
fs.mkdirSync(outDir, { recursive: true });
app.setPath('userData', path.join(outDir, 'userData'));
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [fixture] });

await import(pathToFileURL(path.join(worktree, 'src/main/main.js')).href);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log('[drive]', ...a);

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
  win.setSize(1400, 900);
  const js = (code) => win.webContents.executeJavaScript(code, true);
  win.webContents.on('console-message', (_e, level, message) => { log('renderer:', level, message); });
  await sleep(1500);
  await js(`[...document.querySelectorAll('button')].find(b => b.textContent.includes('Open Folder'))?.click()`);
  log('open clicked');
  for (let i = 0; i < 600; i++) {
    const t = await js(`document.body.innerText.match(/Analysed [^\\n]*/)?.[0] || ''`);
    if (t && !t.includes('Analysing')) { log('footer:', t); break; }
    await sleep(1000);
  }
  await sleep(2000);

  const clickText = (sel, text) => js(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(sel)})].find(e => e.textContent.trim() === ${JSON.stringify(text)} || e.textContent.trim().startsWith(${JSON.stringify(text)})); if (el) { el.click(); return true; } return false; })()`);
  const go = (label) => clickText('.om-board-item', label);
  // Every MetricTip on the screen: its glossary name (tooltip heading) and anchor text.
  const tips = () => js(`[...document.querySelectorAll('.om-tooltip-root')].filter(r => r.querySelector('.om-metric-tip')).map(r => ({ name: r.querySelector('.om-metric-tip__name').textContent.trim(), anchor: r.querySelector('.om-tooltip-anchor').textContent.trim().slice(0, 40) }))`);
  async function focusTip(index) {
    win.focus();
    win.webContents.sendInputEvent({ type: 'mouseMove', x: 5, y: 5 });
    await sleep(300);
    const r = await js(`(() => { const roots = [...document.querySelectorAll('.om-tooltip-root')].filter(r => r.querySelector('.om-metric-tip')); const a = roots[${index}]?.querySelector('.om-tooltip-anchor'); if (!a) return null; a.scrollIntoView({ block: 'center' }); const b = a.getBoundingClientRect(); return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) }; })()`);
    if (!r) return;
    await sleep(300);
    win.webContents.sendInputEvent({ type: 'mouseMove', x: r.x, y: r.y });
    await sleep(700);
  }
  async function shot(name) {
    const img = await win.webContents.capturePage();
    fs.writeFileSync(path.join(outDir, name + '.png'), img.toPNG());
    log('shot', name);
  }
  const summary = {};
  const screens = JSON.parse(fs.readFileSync(path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), process.env.SCREENS || 'screens.json'), 'utf8'));
  for (const s of screens) {
    await go(s.nav);
    await sleep(2500);
    for (const p of s.prepare ?? []) {
      const r = await js(p);
      log(s.id, 'prepare ->', JSON.stringify(r));
      await sleep(2000);
    }
    if (mode === 'explore') {
      const dom = await js(`({ buttons: [...document.querySelectorAll('button,[role=tab],[role=button]')].map(b => b.textContent.trim().slice(0,30)).filter(Boolean).slice(0,80), text: document.querySelector('main, .om-main, #app').innerText.slice(0, 1500) })`);
      fs.writeFileSync(path.join(outDir, s.id + '.explore.json'), JSON.stringify(dom, null, 2));
    }
    const list = await tips();
    summary[s.id] = list;
    log(s.id, list.length, 'tips');
    const picks = s.focus ?? [0];
    for (const f of picks) {
      const idx = typeof f === 'number' ? f : list.findIndex((t) => t.name === f);
      if (idx < 0 || idx >= list.length) { log(s.id, 'no tip', f); continue; }
      await focusTip(idx);
      await shot(`${s.id}-${String(list[idx].name).replace(/[^a-z0-9]+/gi, '-').toLowerCase()}`);
    }
  }
  fs.writeFileSync(path.join(outDir, 'tips.json'), JSON.stringify(summary, null, 2));
  log('done');
  app.exit(0);
});
