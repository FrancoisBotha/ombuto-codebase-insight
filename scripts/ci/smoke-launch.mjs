#!/usr/bin/env node
// Pack-and-launch smoke test (NPX-007, epic 44 §3.4). In a clean temp
// directory, outside the checkout:
//
//   1. installs the packed tarball with npm, as a user's npx would;
//   2. checks node-llama-cpp was not installed with it;
//   3. runs the installed bin with --version and checks the output;
//   4. makes a small fixture git repository and runs the bin with its path,
//      with Chromium's remote debugging on a free local port;
//   5. passes once the main window (dist/renderer/index.html) has finished
//      loading and Vue has mounted into #app, and the app is still running
//      a few seconds later. It fails when the app exits first (a crash) or
//      the window has not loaded within the timeout.
//
//   node scripts/ci/smoke-launch.mjs <tarball.tgz>
//   (Linux CI runs it under `xvfb-run -a`.)
//
// Env: SMOKE_TIMEOUT_MS (default 180000), SMOKE_SETTLE_MS (default 5000),
// SMOKE_KEEP_TEMP=1 keeps the temp directory.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const BIN = 'ombuto-codebase-insight';
const IS_WIN = process.platform === 'win32';

/** The installed bin shim in `<dir>/node_modules/.bin`, the .cmd one on Windows. */
export function installedBinPath(dir, platform = process.platform) {
  return path.join(dir, 'node_modules', '.bin', platform === 'win32' ? `${BIN}.cmd` : BIN);
}

/** The DevTools target of the app's main window, or null. */
export function findMainPage(targets) {
  return (targets ?? []).find(
    (t) => t.type === 'page' && typeof t.url === 'string' && t.url.replace(/\\/g, '/').includes('/dist/renderer/index.html') && t.webSocketDebuggerUrl,
  ) ?? null;
}

/** Evaluated in the window: true once the page has loaded and Vue mounted the app. */
export function windowLoadedExpression() {
  return "document.readyState === 'complete' && !!document.querySelector('#app') && document.querySelector('#app').childElementCount > 0";
}

const log = (msg) => process.stdout.write(`smoke: ${msg}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Quotes one argument for a Windows cmd.exe command line. */
const winQuote = (a) => (/[\s"&|<>^]/.test(a) ? `"${a.replace(/"/g, '""')}"` : a);

/** Spawn options and command for a .cmd shim (Windows needs a shell) or a plain binary. */
function command(cmd, args) {
  if (!IS_WIN) return { file: cmd, args, shell: false };
  return { file: [cmd, ...args].map(winQuote).join(' '), args: [], shell: true };
}

/** Runs a command to completion; throws with its output when it fails. */
function run(cmd, args, opts = {}) {
  const c = command(cmd, args);
  const res = spawnSync(c.file, c.args, { shell: c.shell, encoding: 'utf8', ...opts });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(`${cmd} ${args.join(' ')} exited ${res.status}\n${res.stdout ?? ''}\n${res.stderr ?? ''}`);
  }
  return res.stdout ?? '';
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function makeFixtureRepo(dir) {
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'README.md'), '# Smoke fixture\n');
  fs.writeFileSync(
    path.join(dir, 'src', 'index.js'),
    'export function add(a, b) {\n  return a + b;\n}\n\nexport function isEven(n) {\n  return n % 2 === 0;\n}\n',
  );
  const git = (...args) => run('git', ['-c', 'user.name=Smoke Test', '-c', 'user.email=smoke@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: dir });
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '-m', 'Smoke fixture');
}

/** Evaluates the load check in a page over the DevTools protocol (Node's global WebSocket). */
function evaluateInPage(wsUrl, expression, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const timer = setTimeout(() => {
      ws.close();
      reject(new Error('DevTools evaluate timed out'));
    }, timeoutMs);
    ws.addEventListener('open', () => {
      ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }));
    });
    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data));
      if (msg.id !== 1) return;
      clearTimeout(timer);
      ws.close();
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result?.result?.value);
    });
    ws.addEventListener('error', () => {
      clearTimeout(timer);
      reject(new Error('DevTools websocket error'));
    });
  });
}

/** Kills the launcher and everything under it (Electron and its helpers). */
function killTree(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  try {
    if (IS_WIN) spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    else process.kill(-child.pid, 'SIGKILL');
  } catch {
    // Already gone.
  }
}

async function waitForWindow({ child, port, timeoutMs, exited }) {
  const deadline = Date.now() + timeoutMs;
  const expression = windowLoadedExpression();
  while (Date.now() < deadline) {
    if (exited.done) throw new Error(`the app exited before its main window loaded (code ${exited.code}, signal ${exited.signal})`);
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      const page = findMainPage(await res.json());
      if (page && (await evaluateInPage(page.webSocketDebuggerUrl, expression)) === true) return page;
    } catch {
      // DevTools not listening yet, or the page is still navigating.
    }
    await sleep(500);
  }
  throw new Error(`the main window did not load within ${timeoutMs} ms`);
}

async function launchAndWait({ bin, cwd, fixture, timeoutMs, settleMs }) {
  const port = await freePort();
  const c = command(bin, [fixture, `--remote-debugging-port=${port}`]);
  log(`launching ${BIN} ${fixture} (DevTools port ${port})`);
  const child = spawn(c.file, c.args, { cwd, shell: c.shell, stdio: 'inherit', detached: !IS_WIN });
  const exited = { done: false, code: null, signal: null };
  child.on('exit', (code, signal) => Object.assign(exited, { done: true, code, signal }));
  child.on('error', (error) => Object.assign(exited, { done: true, code: `spawn error: ${error.message}` }));
  try {
    const page = await waitForWindow({ child, port, timeoutMs, exited });
    log(`main window loaded: ${page.url}`);
    await sleep(settleMs);
    if (exited.done) throw new Error(`the app exited ${settleMs} ms after its window loaded (code ${exited.code}, signal ${exited.signal})`);
    log(`app still running after ${settleMs} ms`);
  } finally {
    killTree(child);
  }
}

async function main([tarballArg]) {
  if (!tarballArg) {
    process.stderr.write('usage: node scripts/ci/smoke-launch.mjs <tarball.tgz>\n');
    return 2;
  }
  const tarball = path.resolve(tarballArg);
  const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const timeoutMs = Number(process.env.SMOKE_TIMEOUT_MS) || 180_000;
  const settleMs = Number(process.env.SMOKE_SETTLE_MS) || 5000;

  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'oci-smoke-')));
  const installDir = path.join(tmp, 'install');
  const fixture = path.join(tmp, 'fixture-repo');
  fs.mkdirSync(installDir);
  fs.writeFileSync(path.join(installDir, 'package.json'), JSON.stringify({ name: 'oci-smoke', version: '0.0.0', private: true }, null, 2));
  try {
    log(`installing ${tarball} into ${installDir}`);
    run('npm', ['install', '--no-audit', '--no-fund', tarball], { cwd: installDir, stdio: ['ignore', 'inherit', 'inherit'] });

    if (fs.existsSync(path.join(installDir, 'node_modules', 'node-llama-cpp'))) {
      throw new Error('node-llama-cpp was installed with the package');
    }
    log('node-llama-cpp not installed: OK');

    const bin = installedBinPath(installDir);
    const printed = run(bin, ['--version'], { cwd: installDir }).trim();
    if (printed !== version) throw new Error(`--version printed "${printed}", expected "${version}"`);
    log(`--version: ${printed}`);

    makeFixtureRepo(fixture);
    await launchAndWait({ bin, cwd: installDir, fixture, timeoutMs, settleMs });
    log('PASS');
    return 0;
  } catch (error) {
    process.stderr.write(`smoke: FAIL: ${error.message}\n`);
    return 1;
  } finally {
    if (process.env.SMOKE_KEEP_TEMP === '1') log(`kept ${tmp}`);
    else {
      await sleep(1000); // Let killed processes release their file handles (Windows).
      try {
        fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
      } catch (error) {
        log(`could not remove ${tmp}: ${error.message}`);
      }
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
