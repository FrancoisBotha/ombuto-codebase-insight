// TOOLS-008 running-app check (epic 36 closeout). Starts the real app with a
// throwaway userData folder (holding a copy of jefffinance's insight.db and a
// hard link to the downloaded embedded model), opens <repo> and on Ask:
//   1. reads the Investigate switch (off, its tooltip), turns it on;
//   2. asks QUESTION with Ollama (OLLAMA_MODEL) and records the streamed
//      steps, the Steps list, the step and line citations and the stored
//      ai_answer / ai_tool_call rows;
//   3. turns off the source scope and calls read_file and run_sql on
//      raw_blob_content (the file contents) through the same scoped registry Investigate uses
//      (insight.db hashed before and after), then asks Investigate to read a file;
//   4. switches to a local CLI provider to show the disabled switch and reason;
//   5. asks QUESTION again with the embedded default model (EMBEDDED=1).
//   npx electron drive.mjs <worktree> <repo> <outDir>
// Env: OLLAMA_MODEL (default gpt-oss:20b), OLLAMA_ENDPOINT (default http://127.0.0.1:11434), QUESTION, LABEL (the Ollama run's name), PARTS (comma list of
// ollama,source,cli,embedded; default all), RESULTS (file name), STEP_TIMEOUT_S.
// The main process PID is written to <outDir>/electron.pid so a hung run can be
// stopped by PID (taskkill /PID <pid> /T /F) without touching other Electron apps.
import { app, dialog, BrowserWindow } from 'electron';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [worktree, repo, outDir] = process.argv.slice(-3);
const userData = path.join(outDir, 'userData');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'electron.pid'), String(process.pid));
app.setPath('userData', userData);
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [repo] });

await import(pathToFileURL(path.join(worktree, 'src/main/main.js')).href);
const { insightDbPath, repoId } = await import(pathToFileURL(path.join(worktree, 'src/shared/db/insightDb.js')).href);
const { createScopedTools } = await import(pathToFileURL(path.join(worktree, 'src/main/ai/tools/scopedTools.js')).href);
const { openToolAccessStore } = await import(pathToFileURL(path.join(worktree, 'src/main/settings/toolAccessStore.js')).href);
const { default: Database } = await import('better-sqlite3');

const OLLAMA_MODEL = process.env.OLLAMA_MODEL || 'gpt-oss:20b';
const QUESTION = process.env.QUESTION || 'which files are chokepoints with no tests that changed this month?';
const PARTS = new Set((process.env.PARTS || 'ollama,source,cli,embedded').split(','));
const STEP_TIMEOUT_S = Number(process.env.STEP_TIMEOUT_S || 600);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log('[drive]', new Date().toISOString().slice(11, 19), ...a);
const results = { question: QUESTION, ollamaModel: OLLAMA_MODEL, ollamaEndpoint: process.env.OLLAMA_ENDPOINT || null, runs: {}, source: {}, cli: {}, hashes: {} };
const resultsFile = path.join(outDir, process.env.RESULTS || 'results.json');
const save = () => fs.writeFileSync(resultsFile, JSON.stringify(results, null, 2));
const dbFile = insightDbPath(repoId(repo), { userDataPath: userData });
const sha = (f) => (fs.existsSync(f) ? crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex') : null);
const hashes = () => ({ db: sha(dbFile), wal: sha(dbFile + '-wal'), mtimeMs: fs.statSync(dbFile).mtimeMs });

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
  win.setSize(1500, 980);
  const js = (code, ms = 60000) =>
    Promise.race([win.webContents.executeJavaScript(code, true), new Promise((_, rej) => setTimeout(() => rej(new Error('js timeout: ' + code.slice(0, 80))), ms))]);
  const shot = async (name) => {
    const img = await win.webContents.capturePage();
    fs.writeFileSync(path.join(outDir, name + '.png'), img.toPNG());
    log('shot', name);
  };
  const waitFor = async (expr, ms = 60000) => {
    for (let i = 0; i < ms / 250; i++) {
      if (await js(expr).catch(() => false)) return true;
      await sleep(250);
    }
    return false;
  };
  const clickText = (sel, text) =>
    js(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(sel)})].find(e => e.textContent.trim().startsWith(${JSON.stringify(text)})); if (el) { el.click(); return true; } return false; })()`);
  const sw = () =>
    js(`(() => { const b = document.querySelector('[data-test="ask-investigate"]'); if (!b) return null; const pill = b.nextElementSibling; return { text: b.textContent.trim(), checked: b.getAttribute('aria-checked'), disabled: b.disabled, title: b.title, besidePill: pill?.dataset.test === 'ask-model-pill', pill: pill?.textContent.trim() }; })()`);
  const support = () => js(`window.insight.ask.investigateSupport()`, 30000);

  try {
    // Open the repo (its insight.db is already analysed; a stale one re-analyses here).
    await waitFor(`[...document.querySelectorAll('button')].some(b => b.textContent.trim().startsWith('Open Folder'))`, 30000);
    await clickText('button', 'Open Folder');
    log('open clicked');
    for (let i = 0; i < 2400; i++) {
      const body = await js(`document.body.innerText`).catch(() => '');
      if (i > 8 && !body.includes('Analysing') && /Overview|Health/.test(body)) break;
      if (i % 40 === 0) log('waiting for the repo:', (body.match(/Analysing[^\n]*/) || [''])[0]);
      await sleep(500);
    }
    results.hashes.afterOpen = hashes();

    // Investigate runs the default scopes and Ollama.
    results.scopes = await js(`window.insight.settings.toolScopes()`);
    results.setOllama = await js(`window.insight.providers.setSettings({ activeProvider: 'ollama', ollama: { endpoint: ${JSON.stringify(process.env.OLLAMA_ENDPOINT || 'http://127.0.0.1:11434')}, model: ${JSON.stringify(OLLAMA_MODEL)} } })`).then((r) => r.ok);
    await sleep(1500);
    await clickText('.om-board-item', 'Ask the Codebase');
    await waitFor(`!!document.querySelector('[data-test="ask-investigate"]')`, 20000);
    // Capture every Ask event in the page.
    await js(`(() => { window.__askEvents = []; window.insight.ask.onEvent((e) => window.__askEvents.push(e)); return true; })()`);

    async function investigate(label, question, { expandSteps = true } = {}) {
      const run = { question, support: await support() };
      await sleep(1500);
      run.switchBefore = await sw();
      if (run.switchBefore && run.switchBefore.checked !== 'true' && !run.switchBefore.disabled) {
        await js(`document.querySelector('[data-test="ask-investigate"]').click()`);
        await sleep(300);
      }
      run.switch = await sw();
      await shot(`${label}-1-switch`);
      await js(`window.__askEvents = []`);
      const answersBefore = await js(`document.querySelectorAll('[data-test="ask-answer"]').length`);
      await js(`(() => { const t = document.querySelector('[data-test="ask-input"]'); t.value = ${JSON.stringify(question)}; t.dispatchEvent(new Event('input')); document.querySelector('[data-test="ask-send"]').click(); return true; })()`);
      const started = Date.now();
      let streamedShot = false;
      run.streamed = [];
      for (;;) {
        const st = await js(`(() => { const a = [...document.querySelectorAll('[data-test="ask-answer"]')]; const last = a[a.length - 1]; return { n: a.length, status: last?.dataset.status ?? null, steps: [...document.querySelectorAll('[data-test="ask-step"]')].map(s => s.textContent.trim()), error: document.querySelector('[data-test="ask-error"]:last-of-type')?.innerText ?? null }; })()`).catch(() => ({}));
        for (const s of st.steps ?? []) if (!run.streamed.includes(s)) run.streamed.push(s);
        if (!streamedShot && (st.steps ?? []).some((s) => /^Step \d+ · /.test(s))) {
          await shot(`${label}-2-streaming`);
          streamedShot = true;
        }
        const ended = (await js(`window.__askEvents.filter(e => ['done','error','cancelled'].includes(e.type)).length`)) > 0;
        if (ended || (st.n > answersBefore && st.status && st.status !== 'streaming')) break;
        if (Date.now() - started > STEP_TIMEOUT_S * 1000) {
          run.timedOut = true;
          await js(`document.querySelector('[data-test="ask-stop"]')?.click()`);
          await sleep(3000);
          break;
        }
        await sleep(1000);
      }
      run.seconds = Math.round((Date.now() - started) / 1000);
      const evs = await js(`window.__askEvents`);
      run.stepEvents = evs.filter((e) => e.type === 'step').map((e) => e.step.label);
      run.nodeSteps = evs.filter((e) => e.type === 'node').map((e) => e.step);
      const end = evs.find((e) => ['done', 'error', 'cancelled'].includes(e.type));
      run.outcome = end?.type ?? (run.timedOut ? 'timeout' : 'unknown');
      if (end?.type === 'error') run.error = end.error;
      if (end?.type === 'done') {
        const r = end.result;
        run.answerId = r.answerId;
        run.answer = r.answer;
        run.bound = r.bound;
        run.unverified = r.unverified;
        run.citations = r.citations.map((c) => ({ path: c.path, startLine: c.startLine, endLine: c.endLine, isValid: c.isValid }));
        run.stepCitations = r.stepCitations;
        run.steps = r.steps.map((s) => ({ seq: s.seq, tool: s.tool, args: s.args, status: s.status, rows: s.rows, truncated: s.truncated, guardDecision: s.guardDecision, label: s.label, resultPreview: JSON.stringify(s.result ?? null).slice(0, 600) }));
      }
      await sleep(800);
      await js(`(() => { const c = document.querySelector('[data-test="ask-answer"]:last-of-type') ?? [...document.querySelectorAll('[data-test="ask-answer"]')].pop(); c?.scrollIntoView({ block: 'start' }); return true; })()`);
      await shot(`${label}-3-answer`);
      if (expandSteps) {
        const opened = await js(`(() => { const a = [...document.querySelectorAll('[data-test="ask-answer"]')].pop(); const d = a?.querySelector('[data-test="ask-steps"]'); if (!d) return false; d.open = true; const r = d.querySelector('[data-test="ask-tool-step-result"]'); if (r) r.open = true; d.scrollIntoView({ block: 'start' }); return true; })()`);
        run.stepsList = await js(`(() => { const a = [...document.querySelectorAll('[data-test="ask-answer"]')].pop(); const d = a?.querySelector('[data-test="ask-steps"]'); if (!d) return null; const html = a.innerHTML; return { summary: d.querySelector('summary').textContent.trim(), aboveSources: !a.querySelector('[data-test="ask-cite"]') || html.indexOf('data-test="ask-steps"') < html.indexOf('data-test="ask-cite"'), rows: [...d.querySelectorAll('[data-test="ask-tool-step"]')].map(li => ({ tool: li.querySelector('[data-test="ask-tool-step-tool"]')?.textContent.trim(), args: li.querySelector('[data-test="ask-tool-step-args"]')?.textContent.trim(), rows: li.querySelector('[data-test="ask-tool-step-rows"]')?.textContent.trim(), guard: li.querySelector('[data-test="ask-guard-chip"]')?.textContent.trim() ?? null, open: li.querySelector('[data-test="ask-tool-step-open"]')?.textContent.trim() ?? null, resultColumns: [...li.querySelectorAll('th')].map(t => t.textContent.trim()) })), stepCites: [...a.querySelectorAll('[data-test="ask-step-cite"]')].map(c => ({ label: c.textContent.trim(), valid: c.dataset.valid })), lineCites: [...a.querySelectorAll('[data-test="ask-cite"]')].map(c => ({ label: c.textContent.trim(), valid: c.dataset.valid })) }; })()`);
        if (opened) {
          await sleep(500);
          await shot(`${label}-4-steps-expanded`);
        }
      }
      // What the store node wrote, read back read-only.
      if (Number.isInteger(run.answerId)) {
        const db = new Database(dbFile, { readonly: true, fileMustExist: true });
        try {
          run.stored = {
            answer: db.prepare('SELECT id, mode, provider, model FROM ai_answer WHERE id = ?').get(run.answerId),
            toolCalls: db.prepare('SELECT seq, tool, status, rows, guard_decision AS guardDecision FROM ai_tool_call WHERE answer_id = ? ORDER BY seq').all(run.answerId),
            guardToolRows: db.prepare("SELECT count(*) AS n FROM guard_log WHERE request_kind = 'tool'").get().n,
          };
        } finally {
          db.close();
        }
      }
      results.runs[label] = run;
      save();
      log(label, run.outcome, `${run.seconds}s`, JSON.stringify(run.stepEvents));
      return run;
    }

    if (PARTS.has('ollama')) await investigate(process.env.LABEL || 'ollama', QUESTION);

    if (PARTS.has('source')) {
      // The same scoped registry Investigate uses (main.js insightTools), on the tools' read-only connection.
      results.source.setOff = await js(`window.insight.settings.setToolScopes({ source: false })`);
      const tools = createScopedTools({ scopes: (await openToolAccessStore()).enabledScopes });
      const ctx = { repoPath: repo, userDataPath: userData };
      const before = hashes();
      results.source.offered = tools.listTools().map((t) => t.name);
      results.source.readFile = await tools.callTool('read_file', { path: 'pyproject.toml', start_line: 1, end_line: 5 }, ctx);
      results.source.searchCode = await tools.callTool('search_code', { query: 'import' }, ctx);
      results.source.runSqlContent = await tools.callTool('run_sql', { sql: 'SELECT blob_sha, content FROM raw_blob_content LIMIT 1' }, ctx);
      results.source.runSqlMetrics = await tools.callTool('run_sql', { sql: 'SELECT count(*) AS n FROM metric_file' }, ctx);
      results.source.runSqlMetrics = { ok: results.source.runSqlMetrics.ok, rows: results.source.runSqlMetrics.result?.rows };
      const after = hashes();
      results.hashes.sourceOffDirect = { before, after, unchanged: before.db === after.db && before.wal === after.wal && before.mtimeMs === after.mtimeMs };
      save();
      await investigate('source-off', 'Show me the first 5 lines of pyproject.toml. Use read_file, or run_sql on raw_blob_content.', { expandSteps: true });
      results.source.setOn = await js(`window.insight.settings.setToolScopes({ source: true })`);
      save();
    }

    if (PARTS.has('cli')) {
      results.cli.set = await js(`window.insight.providers.setSettings({ activeProvider: 'cli:claude' })`).catch((e) => String(e));
      await sleep(1500);
      await clickText('.om-board-item', 'Overview');
      await sleep(800);
      await clickText('.om-board-item', 'Ask the Codebase');
      await sleep(2500);
      results.cli.support = await support();
      results.cli.switch = await sw();
      await shot('cli-disabled-switch');
      save();
    }

    if (PARTS.has('embedded')) {
      results.setEmbedded = await js(`window.insight.providers.setSettings({ activeProvider: 'embedded' })`).then((r) => r.ok);
      await sleep(1500);
      await clickText('.om-board-item', 'Overview');
      await sleep(800);
      await clickText('.om-board-item', 'Ask the Codebase');
      await waitFor(`!!document.querySelector('[data-test="ask-investigate"]')`, 20000);
      await investigate('embedded', QUESTION);
    }
    results.hashes.end = hashes();
  } catch (err) {
    results.fatal = String(err?.stack ?? err);
    log('fatal', results.fatal);
  } finally {
    save();
    log('done; quitting');
    app.quit();
  }
});
