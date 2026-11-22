#!/usr/bin/env node
// insight-mcp: the local stdio MCP server for external agents (TOOLS-004,
// epic 36 §3.5, FR-201, NFR-070). One server serves one repository:
//
//   ELECTRON_RUN_AS_NODE=1 electron <app>/src/mcp/server.js --repo <path> [--user-data <dir>]
//
// ELECTRON_RUN_AS_NODE makes Electron behave as Node, so the app's
// better-sqlite3 build loads. --user-data defaults to the app's userData
// folder (see defaultUserDataPath); insight.db is resolved through
// src/shared/db/insightDb.js exactly as the app does, and opened read-only
// by the tool registry for each call. Nothing is ever written to insight.db.
//
// Transport: newline-delimited JSON-RPC 2.0 on stdin/stdout (MCP stdio). The
// server has no network listener and imports no network module. stdout
// carries protocol messages only; diagnostics go to stderr.
//
// Settings > AI tool access (toolAccess.enabled and toolAccess.scopes in
// userData/tool-access.json, the electron-store file main writes) is read on
// every request. Every tools/call is logged to userData/tool-calls.jsonl.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { insightDbPath, repoId } from '../shared/db/insightDb.js';
import { listTools, callTool } from '../main/ai/tools/registry.js';
import { openToolAccessStore } from '../main/settings/toolAccessStore.js';
import { createMcpHandler } from './mcpHandler.js';
import { createCallLog } from './callLog.js';

/** The Electron app name, which names its userData folder (package.json `name`). */
export const APP_NAME = 'ombuto-codebase-insight';

/** Electron's app.getPath('userData') for this app, computed without Electron. */
export function defaultUserDataPath({ platform = process.platform, env = process.env, home = os.homedir() } = {}) {
  if (platform === 'win32') return path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), APP_NAME);
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', APP_NAME);
  return path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), APP_NAME);
}

/** @returns {{repo: string|null, userData: string|null}} */
export function parseArgs(argv) {
  const out = { repo: null, userData: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const [flag, inline] = a.includes('=') ? [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)] : [a, undefined];
    const value = () => inline ?? argv[++i] ?? null;
    if (flag === '--repo') out.repo = value();
    else if (flag === '--user-data') out.userData = value();
  }
  return out;
}

function main() {
  // Anything a module logs must not corrupt the protocol stream.
  console.log = console.info = console.warn = console.debug = console.error;

  const args = parseArgs(process.argv.slice(2));
  if (!args.repo) {
    process.stderr.write('Usage: ELECTRON_RUN_AS_NODE=1 electron src/mcp/server.js --repo <path> [--user-data <dir>]\n');
    process.exit(2);
  }
  const repoPath = path.resolve(args.repo);
  const userDataPath = path.resolve(args.userData ?? defaultUserDataPath());
  const dbPath = insightDbPath(repoId(repoPath), { userDataPath });

  // The electron-store file main writes; it reads the file on every get.
  let store = null;
  let storeOpening = null;
  const ensureStore = () => {
    storeOpening ??= openToolAccessStore({ cwd: userDataPath })
      .then((s) => (store = s))
      .catch((err) => {
        process.stderr.write(`[insight-mcp] could not open Settings > AI tool access: ${err?.message ?? err}\n`);
        storeOpening = null; // try again on the next request
      });
    return storeOpening;
  };

  const handler = createMcpHandler({
    access: () => (store ? { enabled: store.isEnabled(), scopes: store.enabledScopes() } : { enabled: false, scopes: [] }),
    listTools,
    callTool: (name, toolArgs, { scopes }) => callTool(name, toolArgs, { repoPath, userDataPath, scopes }),
    analysisProblem: () =>
      fs.existsSync(dbPath)
        ? null
        : `No Insight analysis for ${repoPath}: the repository has not been analysed yet. Open it in Ombuto Codebase Insight and run an analysis first.`,
    log: createCallLog({ userDataPath }),
  });

  const write = (msg) => {
    if (msg) process.stdout.write(`${JSON.stringify(msg)}\n`);
  };

  // One request at a time, in arrival order.
  let chain = Promise.resolve();
  const enqueue = (line) => {
    chain = chain.then(async () => {
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        write(handler.parseError());
        return;
      }
      await ensureStore();
      if (Array.isArray(msg)) {
        const replies = (await Promise.all(msg.map((m) => handler.handle(m)))).filter(Boolean);
        if (replies.length) write(replies);
        return;
      }
      write(await handler.handle(msg));
    });
  };

  let buf = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line) enqueue(line);
    }
  });
  process.stdin.on('end', () => {
    const rest = buf.trim();
    buf = '';
    if (rest) enqueue(rest);
    // The client closed stdin: finish what is queued, then leave. The query
    // host child is unref'd and killed on exit.
    chain.finally(() => process.stdout.write('', () => process.exit(0)));
  });

  process.stderr.write(`[insight-mcp] serving ${repoPath} (userData ${userDataPath})\n`);
}

const isEntry = (() => {
  try {
    return process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(new URL(import.meta.url));
  } catch {
    return false;
  }
})();
if (isEntry) main();
