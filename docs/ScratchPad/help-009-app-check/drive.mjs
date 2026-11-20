// HELP-009 running-app check: opens jefffinance in the real app, goes to
// Hotspots, and uses the help panel's "Ask about this screen" tab:
//   1. with no provider set up (fresh userData: embedded, no model downloaded)
//   2. with Ollama on this machine: a starter list, a streamed answer to
//      "why is the top file first?" with its source chips and eyebrow, a
//      Cancel mid-stream, and a code question handed off to Ask.
//   electron drive.mjs <worktree> <repo> <outDir> <ollamaModel>
import { app, dialog, BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [worktree, repo, outDir, ollamaModel] = process.argv.slice(-4);
fs.mkdirSync(outDir, { recursive: true });
app.setPath('userData', path.join(outDir, 'userData'));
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
  const js = (code) => win.webContents.executeJavaScript(code, true);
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
  const askChat = (q) =>
    js(`(() => { const t = document.querySelector('[data-help-chat-input]'); t.value = ${JSON.stringify(q)}; t.dispatchEvent(new Event('input')); document.querySelector('[data-help-chat-form]').requestSubmit(); return true; })()`);

  await sleep(1500);
  await clickText('button', 'Open Folder');
  log('open clicked');
  // Wait until the analysis has finished (no "Analysing…" anywhere, and not "Analysed never").
  for (let i = 0; i < 1500; i++) {
    const body = await js(`document.body.innerText`);
    const t = body.match(/Analysed [^\n]*/)?.[0] || '';
    if (i > 5 && !body.includes('Analysing') && t && !t.includes('never')) { log('footer:', t); break; }
    if (i % 30 === 0) log('waiting:', body.match(/Analysing[^\n]*/)?.[0] || t);
    await sleep(1000);
  }
  await sleep(1500);
  await js(`document.querySelector('[data-help-toggle]').click()`);
  await sleep(300);
  // Go to Hotspots and make sure the help panel follows it (retry the sidebar click).
  for (let i = 0; i < 20; i++) {
    await clickText('.om-board-item', 'Hotspots');
    await sleep(1000);
    if (await js(`document.querySelector('[data-help-panel]')?.dataset.screen === 'hotspots'`)) break;
  }
  results.screen = await js(`document.querySelector('[data-help-panel]')?.dataset.screen`);
  await sleep(2000);
  await js(`document.querySelector('[data-help-tab="ask"]').click()`);
  await sleep(500);

  // 1. No provider (embedded, no model downloaded).
  results.privacyBefore = await js(`window.insight.providers.privacyMode()`);
  results.startersNoProvider = await js(`[...document.querySelectorAll('[data-help-chat-starter]')].map(b => b.textContent.trim())`);
  if (!(await js(`!!document.querySelector('[data-help-chat-no-provider]')`))) {
    await askChat('why is the top file first?');
    await waitFor(`!!document.querySelector('[data-help-chat-no-provider]')`, 10000);
  }
  results.noProvider = await js(`document.querySelector('[data-help-chat-no-provider]')?.innerText ?? null`);
  await shot('1-no-provider');
  await js(`document.querySelector('[data-help-tab="about"]').click()`);
  await sleep(300);
  results.aboutTitle = await js(`document.querySelector('[data-help-title]')?.textContent`);
  await shot('2-about-unaffected');

  // 2. Ollama on this machine.
  results.setProvider = await js(`window.insight.providers.setSettings({ activeProvider: 'ollama', ollama: { endpoint: 'http://127.0.0.1:11434', model: ${JSON.stringify(ollamaModel)} } })`);
  await sleep(2500);
  results.privacyAfter = await js(`window.insight.providers.privacyMode()`);
  await js(`document.querySelector('[data-help-tab="ask"]').click()`);
  await waitFor(`!!document.querySelector('[data-help-chat-input]')`, 10000);
  results.starters = await js(`[...document.querySelectorAll('[data-help-chat-starter]')].map(b => b.textContent.trim())`);
  results.titleBadge = await js(`document.querySelector('[data-privacy-badge]')?.innerText ?? null`);
  await shot('3-starters');

  await askChat('why is the top file first?');
  await waitFor(`!!document.querySelector('[data-help-chat-answer] .ask-md')`, 120000);
  results.streamingSample = await js(`({ status: document.querySelector('[data-help-chat-answer]')?.dataset.status, text: document.querySelector('[data-help-chat-answer] .ask-md')?.innerText.slice(0, 200), cancel: !!document.querySelector('[data-help-chat-cancel]') })`);
  await shot('4-streaming');
  await waitFor(`document.querySelector('[data-help-chat-answer]')?.dataset.status !== 'streaming'`, 240000);
  results.answer = await js(`(() => { const a = document.querySelector('[data-help-chat-answer]'); return { status: a?.dataset.status, eyebrow: a?.querySelector('[data-help-chat-eyebrow]')?.innerText, text: a?.querySelector('.ask-md')?.innerText, sources: [...(a?.querySelectorAll('[data-help-chat-source]') ?? [])].map(c => c.innerText), sent: !!a?.querySelector('[data-help-chat-sent]') }; })()`);
  await shot('5-answer');

  // Cancel mid-stream.
  await askChat('what does the churn number mean here?');
  await waitFor(`!!document.querySelector('[data-help-chat-cancel]')`, 10000);
  await sleep(1500);
  await js(`document.querySelector('[data-help-chat-cancel]').click()`);
  await waitFor(`!document.querySelector('[data-help-chat-cancel]')`, 5000);
  results.cancelled = await js(`[...document.querySelectorAll('[data-help-chat-answer]')].at(-1)?.dataset.status`);
  await shot('6-cancelled');

  // Code question → handoff.
  await askChat('where is the import function defined in the code?');
  await waitFor(`!!document.querySelector('[data-help-chat-handoff]')`, 10000);
  results.handoff = await js(`document.querySelector('[data-help-chat-handoff]')?.innerText ?? null`);
  await shot('7-handoff');
  await js(`document.querySelector('[data-help-chat-handoff-ask]').click()`);
  await sleep(1500);
  results.askPrefilled = await js(`[...document.querySelectorAll('textarea, input')].find(t => !t.closest('[data-help-panel]') && t.value)?.value ?? null`);
  await shot('8-ask-prefilled');

  // Per-screen history: back on Hotspots the turns are still there.
  await clickText('.om-board-item', 'Hotspots');
  await sleep(1000);
  results.turnsOnReturn = await js(`document.querySelectorAll('[data-help-chat-turn]').length`);

  fs.writeFileSync(path.join(outDir, 'results.json'), JSON.stringify(results, null, 2));
  log(JSON.stringify(results, null, 2));
  app.exit(0);
});
