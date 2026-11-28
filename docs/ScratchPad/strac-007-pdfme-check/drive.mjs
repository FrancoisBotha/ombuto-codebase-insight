// STRAC-007 running-app check (epic 48 closeout, FR-237): opens pdfme in the
// real app with a throw-away userData folder (exclusions: playground/, online
// lookups off), waits for the analysis, then in Architecture → Module Graph:
//   1. default view: cycle-marked edges and modules, test-only edges drawn;
//   2. "Show test-only dependencies" on: the dashed edges, the legend, and the
//      edge inspector of packages/converter → packages/generator.
// Writes results.json and screenshots to <outDir>.
//   npx electron docs/ScratchPad/strac-007-pdfme-check/drive.mjs <repo> <worktree> <outDir>
import { app, dialog, BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// The repo comes first: the app opens the first path argument at launch (parseLaunchPath).
const [repo, worktree, outDir] = process.argv.slice(-3);
fs.mkdirSync(outDir, { recursive: true });
const userData = path.join(outDir, 'userData');
fs.mkdirSync(userData, { recursive: true });
const { repoId } = await import(pathToFileURL(path.join(worktree, 'src/shared/db/insightDb.js')).href);
const id = repoId(repo);
fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ onlineDependencyLookups: false }));
fs.writeFileSync(path.join(userData, 'exclusions.json'), JSON.stringify({ exclusions: { [id]: ['playground/'] }, securitySuppressions: {} }));
app.setPath('userData', userData);
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [repo] });

await import(pathToFileURL(path.join(worktree, 'src/main/main.js')).href);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log('[drive]', ...a);
const results = { repoId: id };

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
    win.show(); win.focus(); win.webContents.invalidate(); await sleep(900);
    fs.writeFileSync(path.join(outDir, name + '.png'), (await win.webContents.capturePage()).toPNG());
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
  const edges = () => js(`[...document.querySelectorAll('line[data-edge]')].map(l => ({ cycle: l.dataset.cycle, testOnly: l.dataset.testOnly, dash: l.style.strokeDasharray || null }))`);
  const hits = () => js(`[...document.querySelectorAll('line[data-edge-hit]')].map(l => l.dataset.edgeHit)`);
  const cycleModules = () => js(`[...document.querySelectorAll('[data-module][data-cycle="true"]')].map(n => n.dataset.module)`);

  try {
    await sleep(1500);
    await clickText('button', 'Open Folder');
    for (let i = 0; i < 1500; i++) {
      const body = await js('document.body.innerText');
      const t = body.match(/Analysed [^\n]*/)?.[0] || '';
      if (i > 5 && !/Analysing/.test(body) && t && !t.includes('never')) { results.footer = t; break; }
      if (i % 30 === 0) log('waiting:', body.match(/Analysing[^\n]*/)?.[0] || t);
      await sleep(1000);
    }
    await sleep(1500);

    await clickText('.om-board-item', 'Architecture');
    await waitFor(`document.querySelectorAll('[data-module]').length > 0`, 30000);
    await sleep(1200);
    results.subtitle = await js(`[...document.querySelectorAll('div')].find(d => d.textContent.trim() === 'Architecture')?.nextElementSibling?.innerText ?? null`);
    results.modules = await js(`[...document.querySelectorAll('[data-module]')].map(n => n.dataset.module)`);
    results.chips = await js(`[...document.querySelectorAll('[data-chip]')].map(c => ({ key: c.dataset.chip, pressed: c.getAttribute('aria-pressed') }))`);
    results.default = { edges: await edges(), cycleModules: await cycleModules(), testOnlyHits: await hits() };
    await shot('1-architecture-default');

    // Highlight cycles on, so a cycle would be drawn if there were one.
    const cyclesPressed = results.chips.find((c) => c.key === 'cycles')?.pressed === 'true';
    if (!cyclesPressed) await js(`document.querySelector('[data-chip="cycles"]').click()`);
    await js(`document.querySelector('[data-chip="testOnly"]').click()`);
    await waitFor(`document.querySelectorAll('line[data-edge-hit]').length > 0`, 15000);
    await sleep(800);
    results.testOnlyOn = {
      edges: await edges(),
      cycleModules: await cycleModules(),
      testOnlyHits: await hits(),
      legend: await js(`document.querySelector('[data-legend-test-only]')?.innerText ?? null`),
    };
    await shot('2-architecture-test-only-on');

    const key = results.testOnlyOn.testOnlyHits.find((k) => k.includes('packages/converter') && k.includes('packages/generator'));
    results.inspectedEdge = key ?? null;
    if (key) {
      await js(`(() => { const l = [...document.querySelectorAll('line[data-edge-hit]')].find(x => x.dataset.edgeHit === ${JSON.stringify(key)}); l.dispatchEvent(new MouseEvent('click', { bubbles: true })); })()`);
      await sleep(1500);
      results.edgeInspector = await js(`(() => { const s = [...document.querySelectorAll('span')].find(e => /each with a test file at one end/.test(e.textContent)); return s?.parentElement?.parentElement?.innerText ?? null; })()`);
      await shot('3-architecture-edge-inspector');
    }
  } catch (e) {
    results.error = String(e?.stack ?? e);
  }
  results.consoleErrors = errors;
  fs.writeFileSync(path.join(outDir, 'results.json'), JSON.stringify(results, null, 2));
  log('done');
  app.exit(0);
});
