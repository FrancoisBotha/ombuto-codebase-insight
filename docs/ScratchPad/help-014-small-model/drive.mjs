// HELP-012 running-app check (epic 21 closeout). Starts the real app with a
// throwaway userData folder, opens <repo> and, on every one of the 15 screens:
//   - opens the help panel and reads which screen's help it shows,
//   - hovers the first metric tooltip anchor (where the screen has one) and
//     reads the visible tooltip,
// then asks the help chatbot on Hotspots and on Overview with Ollama, and reads
// the title-bar provider indicator for embedded, Ollama, OpenRouter (stub key,
// nothing is sent) and the Direct API (no key).
//   npx electron drive.mjs <worktree> <repo> <outDir> <ollamaModel>
// Env: PART=rest skips the per-screen pass to rerun only the chat and provider checks;
// CHAT_PROVIDER=embedded, CHAT_SCREENS and OVERVIEW_Q pick the chat run; RESULTS names the results file.
// The main process PID is written to <outDir>/electron.pid so a hung run can be
// stopped by PID (taskkill /PID <pid> /T /F) without touching other Electron apps.
import { app, dialog, BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [worktree, repo, outDir, ollamaModel] = process.argv.slice(-4);
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'electron.pid'), String(process.pid));
app.setPath('userData', path.join(outDir, 'userData'));
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [repo] });

await import(pathToFileURL(path.join(worktree, 'src/main/main.js')).href);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log('[drive]', new Date().toISOString().slice(11, 19), ...a);
const results = { screens: {}, chat: {}, provider: {} };
const rest = process.env.PART === 'rest';
const resultsFile = path.join(outDir, process.env.RESULTS || 'results.json');
const save = () => fs.writeFileSync(resultsFile, JSON.stringify(results, null, 2));

// The 15 screens: id (help file / store screen id) and the sidebar label.
const NAV = [
  ['overview', 'Overview'], ['inventory', 'Size & Inventory'], ['architecture', 'Architecture'],
  ['complexity', 'Complexity'], ['quality', 'Code Quality'], ['deps', 'Dependencies'],
  ['hotspots', 'Hotspots'], ['history', 'Commit History'], ['ask', 'Ask the Codebase'],
  ['diagrams', 'Diagrams'], ['file', 'Files'], ['report', 'Share Report'], ['settings', 'Settings'],
];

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
  win.webContents.on('render-process-gone', (_e, d) => log('render-process-gone', JSON.stringify(d)));
  win.on('closed', () => log('window closed'));
  const js = (code, ms = 60000) => Promise.race([win.webContents.executeJavaScript(code, true), new Promise((_, rej) => setTimeout(() => rej(new Error('js timeout: ' + code.slice(0, 80))), ms))]);
  const shot = async (name) => {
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
  const visibleTooltips = () =>
    js(`[...document.querySelectorAll('[role=tooltip]')].filter(t => { const s = getComputedStyle(t); const b = t.getBoundingClientRect(); return s.display !== 'none' && s.visibility !== 'hidden' && b.width > 0 && b.height > 0; }).map(t => { const b = t.getBoundingClientRect(); return { text: t.innerText.trim().replace(/\\s+/g, ' ').slice(0, 400), inWindow: b.left >= 0 && b.top >= 0 && b.right <= innerWidth && b.bottom <= innerHeight }; })`);
  async function hover(selector, index = 0) {
    win.focus();
    win.webContents.sendInputEvent({ type: 'mouseMove', x: 5, y: 400 });
    await sleep(300);
    const r = await js(`(() => { const a = document.querySelectorAll(${JSON.stringify(selector)})[${index}]; if (!a) return null; a.scrollIntoView({ block: 'center' }); const b = a.getBoundingClientRect(); return { x: Math.round(b.left + Math.min(b.width / 2, 20)), y: Math.round(b.top + b.height / 2) }; })()`);
    if (!r) return null;
    await sleep(300);
    win.webContents.sendInputEvent({ type: 'mouseMove', x: r.x, y: r.y });
    await sleep(800);
    return visibleTooltips();
  }
  const panel = () =>
    js(`(() => { const p = document.querySelector('[data-help-panel]'); return p ? { screen: p.dataset.screen, title: p.querySelector('[data-help-title]')?.textContent.trim() ?? null, sections: [...p.querySelectorAll('[data-help-section]')].map(s => s.dataset.helpSection), metrics: p.querySelectorAll('[data-help-metric]').length } : null; })()`);
  const metricTipCount = () =>
    js(`[...document.querySelectorAll('.om-tooltip-root')].filter(r => r.querySelector('.om-metric-tip') && !r.closest('[data-help-panel]')).length`);
  const badge = async () => {
    const state = await js(`(() => { const i = document.querySelector('[data-provider-indicator]'); return i ? { text: i.querySelector('[data-provider-label]')?.innerText.trim(), mode: i.dataset.privacyMode, remote: i.dataset.remote, readiness: i.dataset.readiness, guard: i.dataset.guardState, aria: i.getAttribute('aria-label') } : null; })()`);
    const tip = await hover('[data-provider-indicator]');
    return { ...state, hover: tip?.map((t) => t.text) ?? null };
  };
  const askChat = (q) =>
    js(`(() => { const t = document.querySelector('[data-help-chat-input]'); t.value = ${JSON.stringify(q)}; t.dispatchEvent(new Event('input')); document.querySelector('[data-help-chat-form]').requestSubmit(); return true; })()`);
  async function goTo(id, label) {
    for (let i = 0; i < 20; i++) {
      if (id === 'settings') await js(`(() => { const el = [...document.querySelectorAll('.om-board-item, .om-collapsed-item')].find(e => e.textContent.trim().startsWith('Settings') || e.getAttribute('title')?.startsWith('Settings')); el?.click(); return !!el; })()`);
      else await clickText('.om-board-item', label);
      await sleep(800);
      if ((await panel())?.screen === id) return true;
    }
    return false;
  }
  async function checkScreen(id, label) {
    const p = await panel();
    const tips = await metricTipCount();
    let tooltip = null;
    if (tips > 0) {
      const anchors = `.om-tooltip-root:not([data-help-panel] .om-tooltip-root) .om-tooltip-anchor`;
      const idx = await js(`[...document.querySelectorAll(${JSON.stringify(anchors)})].findIndex(a => a.parentElement.querySelector('.om-metric-tip') || a.closest('.om-tooltip-root').querySelector('.om-metric-tip'))`);
      tooltip = await hover(anchors, Math.max(0, idx));
    }
    results.screens[id] = { label, panel: p, metricTips: tips, tooltip };
    log(id, JSON.stringify(results.screens[id]));
    await shot(`screen-${id}`);
  }

  await sleep(1500);
  results.provider.embeddedFresh = await badge();

  // Welcome
  // The panel's open state persists in app settings: open it only when it is closed.
  await js(`document.querySelector('[data-help-panel]') || document.querySelector('[data-help-toggle]').click()`);
  await waitFor(`!!document.querySelector('[data-help-panel]')`, 5000);
  if (!rest) await checkScreen('welcome', 'Welcome');

  // Indexing: open the repo and read the panel while the analysis runs.
  await clickText('button', 'Open Folder');
  log('open clicked');
  if (!rest) {
    await waitFor(`document.querySelector('[data-help-panel]')?.dataset.screen === 'indexing'`, 30000);
    await sleep(1000);
    await checkScreen('indexing', 'Indexing');
  }

  for (let i = 0; i < 1500; i++) {
    const body = await js(`document.body.innerText`);
    const t = body.match(/Analysed [^\n]*/)?.[0] || '';
    if (i > 5 && !body.includes('Analysing') && t && !t.includes('never')) { log('footer:', t); break; }
    if (i % 30 === 0) log('waiting:', body.match(/Analysing[^\n]*/)?.[0] || t);
    await sleep(1000);
  }
  await sleep(1500);

  for (const [id, label] of rest ? [] : NAV) {
    results.screens[id] = { navigated: await goTo(id, label) };
    await sleep(2000);
    if (id === 'file') {
      // Open a source file so the file view's metrics are on screen.
      await js(`(() => { const el = [...document.querySelectorAll('*')].find(e => e.children.length === 0 && /\\.(js|ts|py)$/.test(e.textContent.trim())); el?.click(); return !!el; })()`);
      await sleep(2000);
    }
    await checkScreen(id, label);
    save();
  }

  // "More in help ›": with the panel closed, hover a metric on Hotspots and Complexity, click
  // the tooltip's link, and read which metric the panel opened at (and whether it is in view).
  results.moreInHelp = {};
  for (const [id, label] of [['hotspots', 'Hotspots'], ['complexity', 'Complexity']]) {
    log('goTo', id, await goTo(id, label));
    await sleep(1500);
    await js(`document.querySelector('[data-help-panel]') && document.querySelector('[data-help-toggle]').click()`);
    await sleep(500);
    const anchors = '.om-tooltip-root .om-tooltip-anchor';
    const idx = await js(`[...document.querySelectorAll(${JSON.stringify(anchors)})].findIndex(a => a.closest('.om-tooltip-root').querySelector('.om-metric-tip'))`);
    const tip = await hover(anchors, Math.max(0, idx));
    const metricName = await js(`[...document.querySelectorAll('.om-metric-tip')].find(t => t.offsetParent)?.querySelector('.om-metric-tip__name')?.textContent.trim() ?? null`);
    const clicked = await js(`(() => { const b = [...document.querySelectorAll('.om-metric-tip__more')].find(b => b.offsetParent); if (!b) return false; b.click(); return true; })()`);
    await sleep(1500);
    results.moreInHelp[id] = {
      tooltip: tip?.[0]?.text ?? null,
      metricName,
      clicked,
      panel: await js(`(() => { const p = document.querySelector('[data-help-panel]'); if (!p) return null; const f = p.querySelector('[data-help-metric][data-focused="true"]'); const b = f?.getBoundingClientRect(); const pb = p.getBoundingClientRect(); return { screen: p.dataset.screen, tab: p.querySelector('[data-help-tab][aria-selected="true"]')?.dataset.helpTab, focusedMetric: f?.dataset.helpMetric ?? null, focusedName: f?.querySelector('strong')?.textContent.trim() ?? null, inView: !!b && b.top >= pb.top && b.top < pb.bottom }; })()`),
    };
    log('moreInHelp', id, JSON.stringify(results.moreInHelp[id]));
    await shot(`more-in-help-${id}`);
    save();
  }

  // Provider indicator: Ollama.
  results.provider.setOllama = await js(`window.insight.providers.setSettings({ activeProvider: 'ollama', ollama: { endpoint: 'http://127.0.0.1:11434', model: ${JSON.stringify(ollamaModel)} } })`).then((r) => r.ok);
  await js(`window.insight.providers.refreshReadiness?.()`).catch(() => null);
  await sleep(3000);
  results.provider.ollama = await badge();
  await shot('provider-ollama');

  // CHAT_PROVIDER=embedded asks with the embedded model instead (its file must already be
  // in <outDir>/userData/models and verified in models.json; nothing is downloaded).
  if (process.env.CHAT_PROVIDER === 'embedded') {
    results.provider.setEmbeddedForChat = await js(`window.insight.providers.setSettings({ activeProvider: 'embedded' })`).then((r) => r.ok);
    await sleep(3000);
    results.provider.embeddedReady = await badge();
    await shot('provider-embedded-ready');
  }

  // Help chatbot on Hotspots and on Overview (CHAT_SCREENS=hotspots,overview picks them).
  const chatScreens = (process.env.CHAT_SCREENS || (rest ? 'overview' : 'hotspots,overview')).split(',');
  for (const [id, label, question] of [
    ['hotspots', 'Hotspots', 'why is the top file first?'],
    ['overview', 'Overview', process.env.OVERVIEW_Q || 'what is pulling the health score down?'],
  ].filter(([id]) => chatScreens.includes(id))) {
    // The More-in-help step can leave the panel closed (its tooltip hover can miss); open it first.
    await js(`document.querySelector('[data-help-panel]') || document.querySelector('[data-help-toggle]').click()`);
    await waitFor(`!!document.querySelector('[data-help-panel]')`, 5000);
    log("chat goTo", id, await goTo(id, label).catch((e) => String(e)));
    await sleep(1500);
    // The bounded screen summary main builds for this screen (help:context; nothing is sent).
    results.chat[`${id}Context`] = await js(`window.insight.help.context({ screen: ${JSON.stringify(id)} })`).catch((e) => String(e));
    log('context', id, JSON.stringify(results.chat[`${id}Context`]).slice(0, 3000));
    await js(`document.querySelector('[data-help-tab="ask"]').click()`);
    await waitFor(`!!document.querySelector('[data-help-chat-input]')`, 10000);
    log('ask', id, await askChat(question).catch((e) => String(e)));
    log('answer shown', id, await waitFor(`!!document.querySelector('[data-help-chat-answer]')`, 240000).catch((e) => String(e)));
    await waitFor(`[...document.querySelectorAll('[data-help-chat-answer]')].at(-1)?.dataset.status !== 'streaming'`, 300000);
    results.chat[id] = await js(`(() => { const a = [...document.querySelectorAll('[data-help-chat-answer]')].at(-1); return { question: ${JSON.stringify(question)}, status: a?.dataset.status, eyebrow: a?.querySelector('[data-help-chat-eyebrow]')?.innerText, text: a?.querySelector('.ask-md')?.innerText ?? a?.innerText, sources: [...(a?.querySelectorAll('[data-help-chat-source]') ?? [])].map(c => c.innerText) }; })()`);
    log('chat', id, JSON.stringify(results.chat[id]));
    save();
    await shot(`chat-${id}${process.env.CHAT_PROVIDER ? '-' + process.env.CHAT_PROVIDER : ''}`);
    await js(`document.querySelector('[data-help-tab="about"]').click()`);
  }

  // Provider indicator: OpenRouter without a key, then with a stub key (no request is made).
  results.provider.setOpenRouter = await js(`window.insight.providers.setSettings({ activeProvider: 'openrouter', openRouter: { model: 'anthropic/claude-sonnet-4' } })`).then((r) => r.ok);
  await sleep(1500);
  results.provider.openRouterNoKey = await badge();
  await shot('provider-openrouter-no-key');
  results.provider.setStubKey = await js(`window.insight.providers.setKey('openrouter', 'sk-or-v1-help012stub0000000000000000000000000000000000000000000000')`).then((r) => r.ok);
  await sleep(1500);
  results.provider.openRouterStubKey = await badge();
  await shot('provider-openrouter-stub-key');

  // Direct API (Anthropic) without a key.
  results.provider.setDirect = await js(`window.insight.providers.setSettings({ activeProvider: 'direct', direct: { provider: 'anthropic', model: 'claude-sonnet-4-5' } })`).then((r) => r.ok);
  await sleep(1500);
  results.provider.directNoKey = await badge();
  await shot('provider-direct-no-key');

  // Back to the embedded provider (no model downloaded in this userData).
  await js(`window.insight.providers.setSettings({ activeProvider: 'embedded' })`);
  await sleep(1500);
  results.provider.embedded = await badge();

  // Remove the stub key from the throwaway profile.
  await js(`window.insight.providers.removeKey('openrouter')`).catch(() => null);

  save();
  log('done');
  app.exit(0);
});
