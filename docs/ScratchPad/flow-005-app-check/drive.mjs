// FLOW-005 running-app check (epic 27 §9 / FR-170): opens a repo in the real
// app, waits for the analysis, then:
//   1. Hotspots: reads Top Files, sorts by Flow reach, hovers a Flow reach cell
//      (real mouse move) and reads the tooltip, then filters "Chokepoints only";
//   2. Back / Forward keep the sort and the filter;
//   3. Files → Flows for a file reached by an HTTP route (else the top file):
//      groups, rows, chokepoint marks, Tests collapsed, approximate note;
//      opens a row's handler, then follows an HTTP route to its request flow;
//   4. Repository Settings → Entry points: adds an unknown path (flagged after
//      re-analysis is pending) and removes it again.
//   electron drive.mjs <worktree> <repo> <outDir>
import { app, dialog, BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [worktree, repo, outDir] = process.argv.slice(-3);
fs.mkdirSync(outDir, { recursive: true });
app.setPath('userData', path.join(outDir, 'userData'));
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [repo] });

await import(pathToFileURL(path.join(worktree, 'src/main/main.js')).href);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log('[drive]', ...a);
const results = { electronMainPid: process.pid };
log('electron main pid', process.pid);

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
  results.rendererPid = win.webContents.getOSProcessId();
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
  const click = (sel) => js(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (el) { el.click(); return true; } return false; })()`);
  const clickText = (sel, text) =>
    js(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(sel)})].find(e => e.textContent.trim().startsWith(${JSON.stringify(text)})); if (el) { el.click(); return true; } return false; })()`);
  const rankRows = () => js(`[...document.querySelectorAll('[data-test="hs-rank"]')].map(r => ({ path: r.dataset.path, flow: r.querySelector('[data-test="hs-flow"]')?.innerText.replace(/\\s+/g, ' ').trim() ?? null, chokepoint: !!r.querySelector('[data-test="hs-chokepoint"]'), untested: !!r.querySelector('[data-test="hs-untested"]') }))`);
  const hoverTip = async (sel) => {
    const box = await js(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return null; el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { x: Math.round(r.left + Math.min(20, r.width / 2)), y: Math.round(r.top + r.height / 2) }; })()`);
    if (!box) return null;
    win.webContents.sendInputEvent({ type: 'mouseMove', x: 5, y: 5 });
    await sleep(150);
    win.webContents.sendInputEvent({ type: 'mouseMove', x: box.x, y: box.y });
    // The tooltip of this anchor (OmTooltip: aria-describedby → role="tooltip").
    const q = JSON.stringify(sel);
    const id = await js(`(() => { const el = document.querySelector(${q}); const a = el?.closest('.om-tooltip-anchor') ?? el?.querySelector('.om-tooltip-anchor'); return a?.getAttribute('aria-describedby') ?? null; })()`);
    if (!id) return null;
    const qid = JSON.stringify(id);
    await waitFor(`(document.getElementById(${qid})?.innerText ?? '').trim().length > 0`, 3000);
    await sleep(300);
    return js(`document.getElementById(${qid})?.innerText.trim() ?? null`);
  };

  // Open the repo and wait for the analysis.
  await sleep(1500);
  await clickText('button', 'Open Folder');
  log('open clicked');
  for (let i = 0; i < 1500; i++) {
    const body = await js(`document.body.innerText`);
    const t = body.match(/Analysed [^\n]*/)?.[0] || '';
    if (i > 5 && !/Analysing/.test(body) && /Analysed /.test(body) && t && !t.includes('never')) { log('footer:', t); results.footer = t; break; }
    if (i % 30 === 0) log('waiting:', body.match(/Analysing[^\n]*/)?.[0] || t);
    await sleep(1000);
  }
  await sleep(1500);
  results.entryPoints = await js(`window.insight.flow.entryPoints().then(r => r && { counts: r.counts, publicApiCap: r.publicApiCap, httpRoutes: r.entryPoints.filter(e => e.kind === 'http_route').length })`);
  const list = await js(`window.insight.flow.list()`);
  results.flowList = list && { totalProd: list.totalProd, totalTest: list.totalTest, files: list.files.length, chokepointFiles: list.files.filter((f) => f.chokepointCount > 0).length, top: list.files.slice(0, 5) };

  // 1. Hotspots: Flow reach column, sort, tooltip, Chokepoints only.
  await clickText('.om-board-item', 'Hotspots');
  results.hotspots = {};
  results.hotspots.column = await waitFor(`!!document.querySelector('[data-test="hs-flow-head"]')`, 20000);
  results.hotspots.byMetric = await rankRows();
  await shot('1-hotspots-metric');
  await click('[data-test="hs-flow-head"]');
  await sleep(400);
  results.hotspots.ariaSort = await js(`document.querySelector('[data-test="hs-flow-head"]').getAttribute('aria-sort')`);
  results.hotspots.byFlow = await rankRows();
  results.hotspots.flowTooltip = await hoverTip('[data-test="hs-rank"] [data-test="hs-flow"] .om-tooltip-anchor');
  await shot('2-hotspots-flow-sorted-tooltip');
  win.webContents.sendInputEvent({ type: 'mouseMove', x: 5, y: 5 });
  await sleep(300);
  await click('[data-test="hs-choke-filter"]');
  await sleep(400);
  results.hotspots.chokepointsOnly = { note: await js(`document.querySelector('[data-test="hs-choke-note"]')?.innerText ?? null`), rows: await rankRows() };
  results.hotspots.chokepointTooltip = await hoverTip('[data-test="hs-chokepoint"]');
  results.hotspots.chokepointCellTooltip = await hoverTip('[data-test="hs-rank"] [data-test="hs-flow"] .om-tooltip-anchor');
  await shot('3-hotspots-chokepoints-only');

  // 2. Back / Forward keep the sort and the filter.
  await clickText('.om-board-item', 'Overview');
  await sleep(800);
  await click('[data-nav-back]');
  await waitFor(`!!document.querySelector('[data-test="hs-flow-head"]')`, 10000);
  await sleep(500);
  results.hotspots.afterBack = {
    ariaSort: await js(`document.querySelector('[data-test="hs-flow-head"]')?.getAttribute('aria-sort')`),
    filter: await js(`document.querySelector('[data-test="hs-choke-filter"]')?.getAttribute('aria-pressed')`),
    rows: (await rankRows()).length,
  };
  await click('[data-test="hs-choke-filter"]');
  await sleep(300);

  // 3. Files → Flows for a file reached by an HTTP route, else the top flow file.
  let target = null;
  for (const f of list?.files ?? []) {
    const r = await js(`window.insight.flow.reach(${JSON.stringify(f.path)})`);
    if (r?.groups?.some((g) => g.kind === 'http_route')) { target = f.path; break; }
  }
  target = target ?? list?.files?.[0]?.path ?? null;
  results.flows = { path: target };
  if (target) {
    await clickText('.om-board-item', 'Files');
    await waitFor(`!!document.querySelector('[data-tree-row]')`, 10000);
    // Select the file through the explorer filter.
    await js(`(() => { const i = document.querySelector('input[placeholder="Filter files"]'); i.value = ${JSON.stringify(target)}; i.dispatchEvent(new Event('input')); return true; })()`);
    await waitFor(`!!document.querySelector('[data-tree-row][data-path=${JSON.stringify(target)}]')`, 10000);
    await click(`[data-tree-row][data-path=${JSON.stringify(target)}]`);
    await sleep(500);
    await clickText('button', 'Flows');
    await waitFor(`!!document.querySelector('[data-test="fl-flows-headline"], [data-test="fl-flows-none"]')`, 10000);
    await sleep(500);
    results.flows.headline = await js(`document.querySelector('[data-test="fl-flows-headline"]')?.innerText ?? null`);
    results.flows.approximate = await js(`document.querySelector('[data-test="fl-flows-approximate"]')?.innerText ?? null`);
    results.flows.groups = await js(`[...document.querySelectorAll('[data-test="fl-flow-group"]')].map(g => ({ group: g.dataset.group, collapsed: g.dataset.collapsed, head: g.querySelector('[data-test="fl-flow-group-head"]').innerText.trim(), rows: [...g.querySelectorAll('[data-test="fl-flow-row"]')].slice(0, 5).map(r => ({ label: r.querySelector('[data-test="fl-flow-label"]').innerText, loc: r.querySelector('[data-test="fl-flow-loc"]').innerText, chokepoint: !!r.querySelector('[data-test="fl-flow-chokepoint"]'), requestFlow: !!r.querySelector('[data-test="fl-flow-request"]') })) }))`);
    await shot('4-file-flows');
    // Open a handler at its line.
    const handler = await js(`(() => { const r = document.querySelector('[data-test="fl-flow-row"]'); if (!r) return null; const loc = r.querySelector('[data-test="fl-flow-loc"]').innerText; r.click(); return loc; })()`);
    await sleep(800);
    results.flows.openedHandler = {
      loc: handler,
      selectedFile: await js(`document.querySelector('[data-tree-row][data-path] span[style*="--om-mint"]') ? true : null`),
      highlighted: await js(`document.querySelectorAll('.cm-line.om-hl, [data-hl], .cm-activeLine').length`),
    };
    await shot('5-handler-opened');
    // Back to the Flows tab and follow an HTTP route to its request flow.
    await click('[data-nav-back]');
    await waitFor(`!!document.querySelector('[data-test="fl-flows"]')`, 10000);
    await sleep(500);
    const route = await js(`(() => { const r = [...document.querySelectorAll('[data-test="fl-flow-row"]')].find(r => r.querySelector('[data-test="fl-flow-request"]')); if (!r) return null; const label = r.querySelector('[data-test="fl-flow-label"]').innerText; r.querySelector('[data-test="fl-flow-request"]').click(); return label; })()`);
    results.flows.route = route;
    if (route) {
      await waitFor(`document.body.innerText.includes('Request flow')`, 20000);
      await sleep(3000);
      results.flows.requestFlow = await js(`(() => { const t = document.body.innerText; const i = t.indexOf('Request flow'); return { onDiagrams: !!document.querySelector('svg'), excerpt: t.slice(Math.max(0, i - 80), i + 200) }; })()`);
      await shot('6-request-flow');
    }
  }

  // 4. Repository Settings → Entry points.
  await click('[data-titlebar-repo]');
  await waitFor(`!!document.querySelector('[data-entry-points]')`, 10000);
  await sleep(500);
  results.settings = { before: await js(`[...document.querySelectorAll('[data-entry-point]')].map(r => r.dataset.entryPoint)`) };
  await js(`(() => { const i = document.querySelector('[data-entry-point-input]'); i.value = 'src/not_there.py#main'; i.dispatchEvent(new Event('input')); return true; })()`);
  await sleep(200);
  await click('[data-entry-point-add]');
  await sleep(800);
  results.settings.afterAdd = await js(`[...document.querySelectorAll('[data-entry-point]')].map(r => ({ spec: r.dataset.entryPoint, unresolved: r.dataset.unresolved, flag: r.querySelector('[data-entry-point-flag]')?.innerText ?? null }))`);
  results.settings.pendingNotice = await js(`document.querySelector('[data-entry-points-pending]')?.innerText ?? null`);
  results.settings.toast = await js(`[...document.querySelectorAll('button')].some(b => b.innerText.trim() === 'Re-analyse now')`);
  await shot('7-repo-settings-entry-points');
  await click('[data-entry-point-remove]');
  await sleep(800);
  results.settings.afterRemove = await js(`[...document.querySelectorAll('[data-entry-point]')].map(r => r.dataset.entryPoint)`);

  results.rendererErrors = errors;
  fs.writeFileSync(path.join(outDir, 'results.json'), JSON.stringify(results, null, 2));
  log(JSON.stringify(results, null, 2));
  app.exit(0);
});
