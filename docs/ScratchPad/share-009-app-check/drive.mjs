// SHARE-009 running-app check (epic 22 §9 closeout). Opens a repo in the real
// app and, on Share Report:
//   1. reads the section checklist and the live preview (no prototype banner);
//   2. times the preview (toggle a section → new srcdoc) and report:model (NFR-046);
//   3. checks contributor names: hidden by default, shown only when ticked;
//   4. exports HTML, PDF and Markdown with the header buttons (save dialog
//      answered with a scratch folder), times each export, and compares the
//      exported HTML / Markdown sections with the preview;
//   5. reopens the exported HTML in a window with network emulation offline and
//      every request other than the file itself blocked (NFR-045);
//   6. reads the badges, copies one as SVG and Markdown, and saves them to a
//      folder outside the repo;
//   7. optionally (ollamaModel not "-") generates the AI narrative with Ollama,
//      then checks it is reused (no new model request) on the next export;
//   8. compares `git status --porcelain` of the repo before and after.
//   electron drive.mjs <worktree> <repo> <outDir> <scratchDir> <ollamaModel|->
import { app, dialog, BrowserWindow, clipboard, session } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const [worktree, repo, outDir, scratchDir, ollamaModel] = process.argv.slice(-5);
const exportDir = path.join(scratchDir, 'exports');
const badgeDir = path.join(scratchDir, 'badges');
for (const d of [outDir, exportDir, badgeDir]) fs.mkdirSync(d, { recursive: true });
app.setPath('userData', path.join(scratchDir, 'userData'));
// Started as `electron drive.mjs`, app.getVersion() would be Electron's own
// version; `electron .` reads package.json, so give the app that version.
const appVersion = JSON.parse(fs.readFileSync(path.join(worktree, 'package.json'), 'utf8')).version;
app.getVersion = () => appVersion;

const gitStatus = () => execFileSync('git', ['-C', repo, 'status', '--porcelain', '--untracked-files=all'], { encoding: 'utf8' });
const results = { repo, electronMainPid: process.pid, gitStatusBefore: gitStatus() };

// Dialogs: the folder picker answers with `nextOpenDir` (the repo, then the
// badge folder); the save dialog keeps the default file name in exportDir.
let nextOpenDir = repo;
const saveDialogs = [];
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [nextOpenDir] });
dialog.showSaveDialog = async (...args) => {
  const options = args.find((a) => a && typeof a === 'object' && 'defaultPath' in a) ?? {};
  saveDialogs.push({ title: options.title, defaultPath: options.defaultPath });
  return { canceled: false, filePath: path.join(exportDir, path.basename(options.defaultPath)) };
};

// Count every Ollama chat request (the narrative must not call it again on reuse).
// Each exchange (last user message, reply text) is kept for the results.
let chatRequests = 0;
const chatLog = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  if (!String(url).includes('/api/chat')) return realFetch(url, init);
  chatRequests += 1;
  const entry = { at: new Date().toISOString(), requestChars: String(init?.body ?? '').length, numCtx: null, promptEvalCount: null, lastUserMessage: null, reply: null };
  try { entry.numCtx = JSON.parse(init.body).options?.num_ctx ?? null; } catch { /* not JSON */ }
  try { entry.lastUserMessage = JSON.parse(init.body).messages.filter((m) => m.role === 'user').at(-1)?.content?.slice(-1500) ?? null; } catch { /* not JSON */ }
  chatLog.push(entry);
  const res = await realFetch(url, init);
  res.clone().text().then((t) => {
    for (const l of t.split('\n').filter(Boolean)) { try { const j = JSON.parse(l); if (j.prompt_eval_count != null) entry.promptEvalCount = j.prompt_eval_count; } catch { /* partial */ } }
    entry.reply = t.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l).message?.content ?? ''; } catch { return ''; } }).join('');
  }).catch(() => {});
  return res;
};

await import(pathToFileURL(path.join(worktree, 'src/main/main.js')).href);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log('[drive]', ...a);
log('electron main pid', process.pid);

async function getWin() {
  for (;;) {
    const w = BrowserWindow.getAllWindows()[0];
    if (w) return w;
    await sleep(200);
  }
}

const stripFooter = (html) => String(html ?? '').replace(/<footer>[\s\S]*?<\/footer>/, '<footer/>');
const sectionsOfHtml = (html) => [...String(html ?? '').matchAll(/<section data-section="([^"]+)"/g)].map((m) => m[1]);
const headingsOfMd = (md) => String(md ?? '').split('\n').filter((l) => l.startsWith('## ')).map((l) => l.slice(3).trim());
const countOf = (text, needle) => (needle ? String(text ?? '').split(needle).length - 1 : 0);
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null; };

/** Static NFR-045 checks on an exported HTML file. */
function staticHtmlChecks(html) {
  const urlAttrs = [...html.matchAll(/\s(?:src|href|xlink:href)\s*=\s*"([^"]*)"/gi)].map((m) => m[1]);
  const cssUrls = [...html.matchAll(/url\(\s*['"]?([^'")]+)/gi)].map((m) => m[1]);
  const external = [...urlAttrs, ...cssUrls].filter((u) => /^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(u) && !u.startsWith('#'));
  return {
    bytes: Buffer.byteLength(html),
    hasScript: /<script\b/i.test(html),
    hasEventHandler: /\son[a-z]+\s*=/i.test(html),
    externalUrls: external,
    fontFamilies: [...new Set([...html.matchAll(/font-family:\s*([^;}"]+)/gi)].map((m) => m[1].trim()))],
    hasFontFace: /@font-face/i.test(html),
  };
}

/** Opens a file in a hidden window with the network off; returns blocked requests and a screenshot. */
async function openOffline(filePath, shotName) {
  const ses = session.fromPartition(`offline-${Date.now()}-${Math.random()}`, { cache: false });
  ses.enableNetworkEmulation({ offline: true });
  const fileUrl = pathToFileURL(filePath).href;
  const blocked = [];
  ses.webRequest.onBeforeRequest((details, cb) => {
    if (details.url === fileUrl) return cb({ cancel: false });
    blocked.push(details.url.slice(0, 200));
    return cb({ cancel: true });
  });
  const w = new BrowserWindow({ show: false, width: 900, height: 1200, webPreferences: { session: ses, javascript: false, sandbox: true } });
  try {
    await w.loadURL(fileUrl);
    await sleep(500);
    const img = await w.webContents.capturePage();
    fs.writeFileSync(path.join(outDir, shotName + '.png'), img.toPNG());
    return { loaded: true, blockedRequests: blocked, title: w.webContents.getTitle() };
  } catch (err) {
    return { loaded: false, error: String(err?.message ?? err), blockedRequests: blocked };
  } finally {
    w.destroy();
  }
}

app.whenReady().then(async () => {
  try {
    await run();
  } catch (err) {
    results.fatal = String(err?.stack ?? err);
    log('FATAL', results.fatal);
  }
  results.gitStatusAfter = gitStatus();
  results.repoUnchanged = results.gitStatusAfter === results.gitStatusBefore;
  results.appPids = app.getAppMetrics().map((m) => ({ pid: m.pid, type: m.type }));
  fs.writeFileSync(path.join(outDir, 'results.json'), JSON.stringify(results, null, 2));
  log(JSON.stringify(results.checks ?? {}, null, 2));
  app.exit(0);
});

async function run() {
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
    for (let i = 0; i < ms / 100; i++) {
      if (await js(expr)) return true;
      await sleep(100);
    }
    return false;
  };
  const clickText = (sel, text) =>
    js(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(sel)})].find(e => e.textContent.trim().startsWith(${JSON.stringify(text)})); if (el) { el.click(); return true; } return false; })()`);
  const click = (sel) => js(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (el) { el.click(); return true; } return false; })()`);
  const srcdoc = () => js(`document.querySelector('[data-test="rp-preview"]')?.getAttribute('srcdoc') ?? ''`);
  const toast = () => js(`(() => { const t = [...document.querySelectorAll('div')].find(d => d.style.zIndex === '1300'); return t ? t.innerText : null; })()`);
  const openReport = async () => {
    await clickText('.om-board-item', 'Overview');
    await sleep(300);
    await clickText('.om-board-item', 'Share Report');
    await waitFor(`(document.querySelector('[data-test="rp-preview"]')?.getAttribute('srcdoc') ?? '').length > 0`, 30000);
    await sleep(300);
  };

  // --- open and analyse -------------------------------------------------------------------
  await sleep(1500);
  const t0 = Date.now();
  await clickText('button', 'Open Folder');
  for (let i = 0; i < 3600; i++) {
    const body = await js(`document.body.innerText`);
    const t = body.match(/Analysed [^\n]*/)?.[0] || '';
    if (i > 5 && !body.includes('Analysing') && t && !t.includes('never')) { results.footer = t; break; }
    if (i % 30 === 0) log('waiting:', body.match(/Analysing[^\n]*/)?.[0] || t);
    await sleep(1000);
  }
  results.analysisSeconds = Math.round((Date.now() - t0) / 1000);
  await sleep(1500);

  // --- 1. Share Report on real data --------------------------------------------------------
  await openReport();
  results.screen = await js(`({
    prototypeBanner: /prototype/i.test(document.body.innerText),
    exportButtons: [...document.querySelectorAll('[data-test="rp-export"]')].map(b => b.dataset.format),
    sections: [...document.querySelectorAll('[data-test="rp-section"]')].map(l => ({ key: l.dataset.key, checked: l.querySelector('input').checked, disabled: l.querySelector('input').disabled, reason: l.title || null })),
    narrativeState: document.querySelector('[data-test="rp-narrative"]')?.dataset.state ?? null,
    narrativeText: document.querySelector('[data-test="rp-narrative"]')?.innerText ?? null,
    namesChecked: document.querySelector('[data-test="rp-names"]')?.checked ?? null,
  })`);
  results.settingsAtOpen = await js(`window.insight.report.settings()`);
  const model = await js(`window.insight.report.model(null)`);
  results.modelSummary = model?.sections?.summary ?? null;
  results.modelAvailability = model?.availability ?? null;
  await shot('1-share-report');

  // --- 2. NFR-046 preview timing -----------------------------------------------------------
  const choice = await js(`window.insight.report.settings()`);
  const modelMs = [];
  for (let i = 0; i < 5; i++) {
    modelMs.push(await js(`(async () => { const t = performance.now(); await window.insight.report.model(${JSON.stringify(choice)}); return performance.now() - t; })()`));
  }
  const toggleKey = choice.sections.find((k) => k !== 'summary') ?? 'summary';
  const previewMs = [];
  for (let i = 0; i < 4; i++) {
    const before = await srcdoc();
    const ms = await js(`(async () => {
      const box = document.querySelector('[data-test="rp-section"][data-key="${toggleKey}"] input');
      const before = document.querySelector('[data-test="rp-preview"]').getAttribute('srcdoc');
      const t = performance.now();
      box.click();
      for (;;) {
        await new Promise(r => requestAnimationFrame(r));
        if (document.querySelector('[data-test="rp-preview"]').getAttribute('srcdoc') !== before) return performance.now() - t;
        if (performance.now() - t > 10000) return -1;
      }
    })()`);
    previewMs.push(ms);
    await sleep(400);
    void before;
  }
  results.timings = { reportModelMs: modelMs.map(Math.round), previewToggleMs: previewMs.map(Math.round), toggledSection: toggleKey };

  // --- 3. Contributor names -----------------------------------------------------------------
  const authors = execFileSync('git', ['-C', repo, 'log', '--format=%an', 'HEAD'], { encoding: 'utf8' })
    .split('\n').map((s) => s.trim()).filter(Boolean);
  const topAuthors = [...authors.reduce((m, a) => m.set(a, (m.get(a) ?? 0) + 1), new Map())].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([a]) => a);
  const nameHits = (html) => topAuthors.filter((a) => a.length > 2 && new RegExp(`(?<![\\p{L}\\p{N}_])${a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}_])`, 'u').test(html));
  const hiddenPreview = await srcdoc();
  results.names = {
    defaultUnticked: !(await js(`document.querySelector('[data-test="rp-names"]').checked`)),
    hidden: { realNamesInPreview: nameHits(hiddenPreview), contributorAliases: countOf(hiddenPreview, 'Contributor '), footerSaysHidden: /Contributor names hidden/.test(hiddenPreview) },
  };
  await js(`document.querySelector('[data-test="rp-names"]').click()`);
  await waitFor(`document.querySelector('[data-test="rp-preview"]').getAttribute('srcdoc') !== ${JSON.stringify(hiddenPreview)}`, 10000);
  await sleep(300);
  const shownPreview = await srcdoc();
  results.names.shown = { realNamesInPreview: nameHits(shownPreview), contributorAliases: countOf(shownPreview, 'Contributor '), footerSaysHidden: /Contributor names hidden/.test(shownPreview) };
  await shot('2-names-ticked');
  // The names-on HTML export, so it is checked in a file too.
  const namedExport = await js(`window.insight.report.export({ format: 'html', sections: ${JSON.stringify(choice.sections)}, includeNames: true })`);
  if (namedExport?.ok) {
    const named = path.join(exportDir, 'names-shown.html');
    fs.renameSync(namedExport.path, named);
    results.names.shownExport = { path: named, realNames: nameHits(fs.readFileSync(named, 'utf8')) };
  }
  await js(`document.querySelector('[data-test="rp-names"]').click()`);
  await waitFor(`!document.querySelector('[data-test="rp-names"]').checked`, 5000);
  await sleep(500);

  // --- 4. Export HTML / PDF / Markdown with the header buttons ------------------------------
  const preview = await srcdoc();
  results.previewSections = sectionsOfHtml(preview);
  fs.writeFileSync(path.join(scratchDir, 'preview.html'), preview);
  const exportMs = {};
  results.exports = {};
  for (const format of ['html', 'pdf', 'md']) {
    const dialogsBefore = saveDialogs.length;
    const t = Date.now();
    await click(`[data-test="rp-export"][data-format="${format}"]`);
    await waitFor(`(() => { const t = [...document.querySelectorAll('div')].find(d => d.style.zIndex === '1300'); return !!t && /Saved |Export failed/.test(t.innerText) && t.innerText.includes(${JSON.stringify('.' + format)}) || (!!t && /Export failed/.test(t.innerText)); })()`, 60000);
    exportMs[format] = Date.now() - t;
    const msg = await toast();
    const filePath = path.join(exportDir, path.basename(saveDialogs[dialogsBefore]?.defaultPath ?? `missing.${format}`));
    results.exports[format] = { toast: msg, defaultPath: saveDialogs[dialogsBefore]?.defaultPath ?? null, path: filePath, exists: fs.existsSync(filePath), bytes: fs.existsSync(filePath) ? fs.statSync(filePath).size : 0 };
    await sleep(2500); // let the toast clear
  }
  // Repeat timings through the same IPC the buttons use (save dialog answered at once).
  const exportIpcMs = { html: [], pdf: [], md: [] };
  for (let i = 0; i < 3; i++) {
    for (const format of ['html', 'pdf', 'md']) {
      exportIpcMs[format].push(Math.round(await js(`(async () => { const t = performance.now(); const r = await window.insight.report.export({ format: '${format}', ...(await window.insight.report.settings()) }); if (!r.ok) throw new Error(r.error); return performance.now() - t; })()`)));
    }
  }
  results.timings.exportButtonMs = exportMs;
  results.timings.exportIpcMs = exportIpcMs;

  const htmlFile = results.exports.html.path;
  const html = fs.readFileSync(htmlFile, 'utf8');
  const md = fs.readFileSync(results.exports.md.path, 'utf8');
  const mdSvg = results.exports.md.path.replace(/\.md$/, '.svg');
  results.html = {
    ...staticHtmlChecks(html),
    sections: sectionsOfHtml(html),
    matchesPreviewExceptFooter: stripFooter(html) === stripFooter(preview),
    footer: html.match(/<footer>([\s\S]*?)<\/footer>/)?.[1] ?? null,
  };
  results.markdown = {
    headings: headingsOfMd(md),
    links: [...md.matchAll(/!?\[[^\]]*\]\(([^)]+)\)/g)].map((m) => m[1]),
    architectureSvg: fs.existsSync(mdSvg) ? { name: path.basename(mdSvg), bytes: fs.statSync(mdSvg).size, hasScript: /<script/i.test(fs.readFileSync(mdSvg, 'utf8')) } : null,
    hasExternalUrl: /\]\((?:https?:)?\/\//.test(md),
  };

  // --- 5. Reopen with the network off ------------------------------------------------------
  results.offline = { html: await openOffline(htmlFile, '3-export-html-offline') };
  if (results.markdown.architectureSvg) results.offline.mdSvg = await openOffline(mdSvg, '4-export-md-svg-offline');

  // --- 6. README badges --------------------------------------------------------------------
  results.badges = await js(`[...document.querySelectorAll('[data-test="rp-badge"]')].map(b => ({ id: b.dataset.id, value: b.dataset.value, style: b.dataset.style, markdown: b.querySelector('[data-test="rp-badge-md"]').innerText }))`);
  results.badgeStyles = [];
  for (const style of ['square', 'large', 'flat']) {
    await click(`[data-test="rp-badge-style"][data-style="${style}"]`);
    await waitFor(`[...document.querySelectorAll('[data-test="rp-badge"]')].every(b => b.dataset.style === '${style}')`, 5000);
    results.badgeStyles.push({ style, count: await js(`document.querySelectorAll('[data-test="rp-badge"]').length`) });
    if (style === 'large') await shot('5-badges-large');
  }
  clipboard.writeText('');
  await js(`document.querySelector('[data-test="rp-badge"] [data-test="rp-badge-copy"][data-format="svg"]').click()`);
  await sleep(500);
  // main.js may wrap the clipboard; await covers a sync or async readText.
  const copiedSvg = String((await clipboard.readText()) ?? '');
  await js(`document.querySelector('[data-test="rp-badge"] [data-test="rp-badge-copy"][data-format="markdown"]').click()`);
  await sleep(500);
  const copiedMd = String((await clipboard.readText()) ?? '');
  results.badgeCopy = { svgStartsWithSvg: copiedSvg.trimStart().startsWith('<svg'), svgHasExternalUrl: /(?:href|src)="(?:https?:)?\/\//.test(copiedSvg), markdown: copiedMd };
  nextOpenDir = badgeDir;
  await click('[data-test="rp-badges-save"]');
  await waitFor(`(() => { const t = [...document.querySelectorAll('div')].find(d => d.style.zIndex === '1300'); return !!t && /badge/.test(t.innerText); })()`, 15000);
  results.badgeSave = { toast: await toast(), folder: badgeDir, files: fs.readdirSync(badgeDir) };
  await sleep(500);
  results.badgeSave.markdownAfterSave = await js(`[...document.querySelectorAll('[data-test="rp-badge-md"]')].map(c => c.innerText)`);
  await shot('6-badges-saved');

  // --- 7. AI narrative with Ollama ---------------------------------------------------------
  if (ollamaModel && ollamaModel !== '-') {
    results.setProvider = await js(`window.insight.providers.setSettings({ activeProvider: 'ollama', ollama: { endpoint: 'http://127.0.0.1:11434', model: ${JSON.stringify(ollamaModel)} } })`);
    await sleep(1500);
    // SHARE009_NARRATIVE_SECTIONS=summary,health,... narrows the report (and so
    // the narrative prompt) before Generate.
    if (process.env.SHARE009_NARRATIVE_SECTIONS) {
      results.narrativeSections = process.env.SHARE009_NARRATIVE_SECTIONS.split(',');
      await js(`window.insight.report.setSettings({ sections: ${JSON.stringify(results.narrativeSections)} })`);
    }
    await openReport();
    if (!(await js(`document.querySelector('[data-test="rp-section"][data-key="narrative"] input').checked`))) {
      await js(`document.querySelector('[data-test="rp-section"][data-key="narrative"] input').click()`);
      await sleep(800);
    }
    results.narrative = { stateBefore: await js(`document.querySelector('[data-test="rp-narrative"]').dataset.state`), attempts: [] };
    const chatBefore = chatRequests;
    // Up to 3 presses of Generate: a run whose text fails validation (twice,
    // with the graph's own retry) stores nothing and shows a toast.
    for (let attempt = 1; attempt <= 3; attempt++) {
      const chatAt = chatLog.length;
      const tGen = Date.now();
      await click('[data-test="rp-narrative-generate"]');
      await waitFor(`document.querySelector('[data-test="rp-narrative"]').dataset.state === 'generating'`, 10000);
      if (attempt === 1) {
        results.narrative.sawGenerating = await js(`document.querySelector('[data-test="rp-narrative"]').dataset.state === 'generating'`);
        await shot('7-narrative-generating');
      }
      await waitFor(`document.querySelector('[data-test="rp-narrative"]').dataset.state !== 'generating'`, 900000);
      await sleep(1500);
      const state = await js(`document.querySelector('[data-test="rp-narrative"]').dataset.state`);
      results.narrative.attempts.push({ attempt, seconds: Math.round((Date.now() - tGen) / 100) / 10, state, toast: await toast(), exchanges: chatLog.slice(chatAt) });
      if (state !== 'not-generated') break;
      await sleep(3000);
    }
    results.narrative.stateAfter = await js(`document.querySelector('[data-test="rp-narrative"]').dataset.state`);
    results.narrative.row = await js(`document.querySelector('[data-test="rp-narrative"]').innerText`);
    results.narrative.provider = await js(`document.querySelector('[data-test="rp-narrative-provider"]')?.innerText ?? null`);
    results.narrative.model = await js(`document.querySelector('[data-test="rp-narrative-model"]')?.innerText ?? null`);
    results.narrative.chatRequestsForGenerate = chatRequests - chatBefore;
    const withNarrative = await srcdoc();
    const section = withNarrative.match(/<section data-section="narrative"[\s\S]*?<\/section>/)?.[0] ?? '';
    results.narrative.previewHasSection = section !== '';
    results.narrative.previewMarkedAiWritten = section.includes('✦ AI-written');
    results.narrative.text = section.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    await shot('8-narrative-ready');
  }
  if (results.narrative?.stateAfter === 'ready') {
    // Reuse: export again and ask to generate again (no regenerate) → no model request.
    const chatBeforeReuse = chatRequests;
    const settingsNow = await js(`window.insight.report.settings()`);
    const reuse = await js(`window.insight.report.narrative.generate(${JSON.stringify(settingsNow)})`);
    const reExport = {};
    for (const format of ['html', 'md', 'pdf']) {
      const r = await js(`window.insight.report.export({ format: '${format}', ...${JSON.stringify(settingsNow)} })`);
      const p = path.join(exportDir, `with-narrative.${format}`);
      if (r?.ok) fs.renameSync(r.path, p);
      reExport[format] = r?.ok ? p : r;
    }
    const reHtml = fs.readFileSync(reExport.html, 'utf8');
    const reMd = fs.readFileSync(reExport.md, 'utf8');
    await openReport();
    results.narrative.reuse = {
      generateReused: reuse?.reused === true,
      chatRequestsDuringReuse: chatRequests - chatBeforeReuse,
      htmlHasNarrative: reHtml.includes('data-section="narrative"') && reHtml.includes('✦ AI-written'),
      mdHasNarrative: /## AI narrative/.test(reMd) && reMd.includes('AI-written'),
      sameTextInHtml: results.narrative.text.length > 0 && reHtml.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').includes(results.narrative.text.slice(20, 120)),
      stateAfterReopen: await js(`document.querySelector('[data-test="rp-narrative"]').dataset.state`),
      exports: reExport,
    };
    results.offline.narrativeHtml = await openOffline(reExport.html, '9-narrative-html-offline');
  }

  // --- checks --------------------------------------------------------------------------------
  const sel = results.previewSections;
  results.checks = {
    noPrototypeBanner: results.screen.prototypeBanner === false,
    previewUnder1s: Math.max(...results.timings.previewToggleMs) < 1000 && Math.max(...results.timings.reportModelMs) < 1000,
    exportsUnder5s: Object.values(exportIpcMs).flat().every((ms) => ms < 5000) && Object.values(exportMs).every((ms) => ms < 5000),
    defaultFileNames: Object.values(results.exports).every((e) => /-health-\d{4}-\d{2}-\d{2}\.(html|pdf|md)$/.test(e.defaultPath ?? '')),
    allExportsWritten: Object.values(results.exports).every((e) => e.exists && e.bytes > 0),
    htmlMatchesPreview: results.html.matchesPreviewExceptFooter && JSON.stringify(results.html.sections) === JSON.stringify(sel),
    mdHeadingsMatchPreview: results.markdown.headings.length === sel.length,
    htmlSelfContained: !results.html.hasScript && !results.html.hasEventHandler && results.html.externalUrls.length === 0 && !results.html.hasFontFace,
    htmlOpensOffline: results.offline.html.loaded && results.offline.html.blockedRequests.length === 0,
    namesHiddenByDefault: results.names.defaultUnticked && results.names.hidden.realNamesInPreview.length === 0 && results.names.hidden.footerSaysHidden,
    namesShownWhenTicked: !results.names.shown.footerSaysHidden,
    badgesSaved: results.badgeSave.files.length === results.badges.length && results.badges.length === 4,
    badgeCopyWorks: results.badgeCopy.svgStartsWithSvg && results.badgeCopy.markdown.startsWith('!['),
    ...(results.narrative ? {
      narrativeReady: results.narrative.stateAfter === 'ready' && results.narrative.previewMarkedAiWritten,
      narrativeReused: !!results.narrative.reuse && results.narrative.reuse.generateReused && results.narrative.reuse.chatRequestsDuringReuse === 0 && results.narrative.reuse.htmlHasNarrative && results.narrative.reuse.mdHasNarrative,
    } : {}),
  };
}
