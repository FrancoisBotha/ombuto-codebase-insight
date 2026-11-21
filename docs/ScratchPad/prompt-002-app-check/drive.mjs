// PROMPT-002 running-app check (epic 25 §9): opens jefffinance in the real app,
// then in Settings → Prompts:
//   1. checks the General | Prompts tab bar, the prompt list and the guard's view-only state;
//   2. edits the Ask the Codebase "instructions" part and saves it;
//   3. asks a question on Ask the Codebase and checks the answer follows the edit
//      and its citations validate (and that the edit reached the provider request);
//   4. resets the prompt to default and asks again, checking the default wording
//      is what is sent.
//   electron drive.mjs <worktree> <repo> <outDir> <ollamaModel>
import { app, dialog, BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [worktree, repo, outDir, ollamaModel] = process.argv.slice(-4);
fs.mkdirSync(outDir, { recursive: true });
app.setPath('userData', path.join(outDir, 'userData'));
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [repo] });

// Record every Ollama chat request so the check can see what was sent.
const chatRequests = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  if (String(url).includes('/api/chat') && init?.body) {
    try { chatRequests.push(JSON.parse(init.body)); } catch { /* not JSON */ }
  }
  return realFetch(url, init);
};

await import(pathToFileURL(path.join(worktree, 'src/main/main.js')).href);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log('[drive]', ...a);
const results = { electronMainPid: process.pid };
log('electron main pid', process.pid);

const EDIT = 'Answer in exactly three Markdown bullet points and nothing else. Start the first bullet with the word EDITED.';
const QUESTION = 'How does the app import bank transactions?';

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
  const click = (sel) => js(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (el) { el.click(); return true; } return false; })()`);
  const buttonState = (label) => js(`(() => { const b = [...document.querySelectorAll('.prompt-actions button')].find(b => b.textContent.trim() === ${JSON.stringify(label)}); return b ? { disabled: b.disabled } : null; })()`);
  const editorText = (part) => js(`document.querySelector('[data-part="${part}"] .cm-content')?.innerText ?? null`);
  const openPrompts = async () => {
    await clickText('.om-board-item', 'Settings');
    await waitFor(`!!document.querySelector('#settings-tab-prompts')`, 10000);
    await click('#settings-tab-prompts');
    await waitFor(`!!document.querySelector('[data-prompt-id="ask.system"]') && !document.querySelector('.prompts-tab[aria-busy="true"]')`, 10000);
    await click('[data-prompt-id="ask.system"]');
    await waitFor(`document.querySelector('[data-prompt-id="ask.system"]')?.getAttribute('aria-current') === 'true' && !!document.querySelector('[data-part="instructions"] .cm-content')`, 10000);
  };
  const ask = async (label) => {
    await clickText('.om-board-item', 'Ask');
    await waitFor(`!!document.querySelector('[data-test="ask-input"]')`, 10000);
    const before = await js(`document.querySelectorAll('[data-test="ask-answer"]').length`);
    const sentBefore = chatRequests.length;
    await js(`(() => { const t = document.querySelector('[data-test="ask-input"]'); t.value = ${JSON.stringify(QUESTION)}; t.dispatchEvent(new Event('input')); return true; })()`);
    await click('[data-test="ask-send"]');
    await waitFor(`document.querySelectorAll('[data-test="ask-answer"]').length > ${before} || document.querySelectorAll('[data-test="ask-error"]').length > 0`, 30000);
    await waitFor(`(() => { const a = [...document.querySelectorAll('[data-test="ask-answer"]')].at(-1); return !a || a.dataset.status !== 'streaming'; })()`, 600000);
    await sleep(500);
    const answer = await js(`(() => { const a = [...document.querySelectorAll('[data-test="ask-answer"]')].at(-1); const e = document.querySelector('[data-test="ask-error"]'); return { status: a?.dataset.status ?? null, mode: a?.dataset.mode ?? null, eyebrow: a?.querySelector('[data-test="ask-eyebrow"]')?.innerText ?? null, text: a?.querySelector('.ask-md')?.innerText ?? null, citations: [...(a?.querySelectorAll('[data-test="ask-cite"]') ?? [])].map(c => ({ label: c.innerText.trim(), valid: c.dataset.valid === 'true' })), error: e?.innerText ?? null }; })()`);
    const sent = chatRequests.slice(sentBefore).map((r) => ({ model: r.model, system: (r.messages ?? []).filter((m) => m.role === 'system').map((m) => m.content).join('\n') }));
    answer.requestsSent = sent.length;
    answer.firstSystemMessage = sent[0]?.system ?? null;
    await shot(label);
    return answer;
  };

  await sleep(1500);
  await clickText('button', 'Open Folder');
  log('open clicked');
  for (let i = 0; i < 1500; i++) {
    const body = await js(`document.body.innerText`);
    const t = body.match(/Analysed [^\n]*/)?.[0] || '';
    if (i > 5 && !body.includes('Analysing') && t && !t.includes('never')) { log('footer:', t); results.footer = t; break; }
    if (i % 30 === 0) log('waiting:', body.match(/Analysing[^\n]*/)?.[0] || t);
    await sleep(1000);
  }
  await sleep(1500);

  results.setProvider = await js(`window.insight.providers.setSettings({ activeProvider: 'ollama', ollama: { endpoint: 'http://127.0.0.1:11434', model: ${JSON.stringify(ollamaModel)} } })`);
  await sleep(2500);

  // 1. Settings: tab bar, General unchanged, Prompts list, guard view only.
  await clickText('.om-board-item', 'Settings');
  await waitFor(`!!document.querySelector('#settings-tab-general')`, 10000);
  results.tabs = await js(`[...document.querySelectorAll('[role=tab][id^="settings-tab-"]')].map(t => ({ label: t.innerText.trim(), selected: t.getAttribute('aria-selected') }))`);
  await shot('1-settings-general');
  await openPrompts();
  results.promptList = await js(`[...document.querySelectorAll('[data-flow]')].map(s => ({ flow: s.dataset.flow, prompts: [...s.querySelectorAll('[data-prompt-id]')].map(b => b.dataset.promptId) }))`);
  results.nextRequestNote = await js(`document.querySelector('.prompts-tab > p')?.innerText`);
  const guardId = await js(`document.querySelector('[data-flow="guard"] [data-prompt-id]')?.dataset.promptId ?? null`);
  if (guardId) {
    await click(`[data-prompt-id="${guardId}"]`);
    await waitFor(`document.querySelector('[data-prompt-id="${guardId}"]')?.getAttribute('aria-current') === 'true'`, 10000);
    results.guard = await js(`({ id: ${JSON.stringify(guardId)}, editors: document.querySelectorAll('.prompts-tab .cm-editor').length, viewOnly: [...document.querySelectorAll('.prompts-tab article p')].some(p => p.innerText.startsWith('View only')), actions: !!document.querySelector('.prompt-actions') })`);
    await shot('2-guard-view-only');
  }
  await click('[data-prompt-id="ask.system"]');
  await waitFor(`document.querySelector('[data-prompt-id="ask.system"]')?.getAttribute('aria-current') === 'true' && !!document.querySelector('[data-part="instructions"] .cm-content')`, 10000);
  results.defaultInstructions = await editorText('instructions');
  results.askParts = await js(`[...document.querySelectorAll('[data-part]')].map(p => ({ key: p.dataset.part, locked: p.classList.contains('locked'), editor: !!p.querySelector('.cm-editor') }))`);
  results.saveBeforeEdit = await buttonState('Save');

  // 2. Edit the Ask instructions in the CodeMirror editor (real input) and save.
  await js(`document.querySelector('[data-part="instructions"] .cm-content').focus()`);
  await sleep(200);
  win.webContents.selectAll();
  await sleep(200);
  win.webContents.insertText(EDIT);
  await sleep(500);
  results.editorAfterTyping = await editorText('instructions');
  results.saveAfterEdit = await buttonState('Save');
  await shot('3-ask-edited');
  await clickText('.prompt-actions button', 'Save');
  await waitFor(`!!document.querySelector('[data-prompt-id="ask.system"] .customised')`, 10000);
  results.afterSave = await js(`({ customised: !!document.querySelector('[data-prompt-id="ask.system"] .customised'), error: document.querySelector('.prompts-tab [role=alert]')?.innerText ?? null })`);
  results.savedViaIpc = await js(`window.insight.prompts.get('ask.system').then(p => ({ customised: p.customised, instructions: p.parts.find(x => x.key === 'instructions')?.text }))`);
  await shot('4-ask-saved');

  // 3. Ask a question: the answer follows the edit, citations validate.
  results.editedAnswer = await ask('5-answer-edited');

  // 4. Reset to default, then ask again.
  await openPrompts();
  await clickText('.prompt-actions button', 'Reset to default');
  await waitFor(`!document.querySelector('[data-prompt-id="ask.system"] .customised')`, 10000);
  results.afterReset = await js(`({ customised: !!document.querySelector('[data-prompt-id="ask.system"] .customised'), instructions: document.querySelector('[data-part="instructions"] .cm-content')?.innerText ?? null, error: document.querySelector('.prompts-tab [role=alert]')?.innerText ?? null })`);
  results.resetMatchesDefault = results.afterReset.instructions === results.defaultInstructions;
  await shot('6-ask-reset');
  results.defaultAnswer = await ask('7-answer-default');

  const e = results.editedAnswer, d = results.defaultAnswer;
  results.checks = {
    editReachedRequest: Boolean(e.firstSystemMessage?.includes(EDIT)),
    editedAnswerFollowsEdit: /^\s*EDITED\b/.test(e.text ?? ''),
    editedCitationsValid: e.citations.length > 0 && e.citations.every((c) => c.valid),
    resetRestoresDefault: results.resetMatchesDefault && !results.afterReset.customised,
    defaultReachedRequest: Boolean(d.firstSystemMessage?.includes(results.defaultInstructions?.trim() ?? '\u0000')) && !d.firstSystemMessage?.includes(EDIT),
    defaultCitationsValid: d.citations.length > 0 && d.citations.every((c) => c.valid),
  };

  fs.writeFileSync(path.join(outDir, 'results.json'), JSON.stringify(results, null, 2));
  log(JSON.stringify(results, null, 2));
  app.exit(0);
});
