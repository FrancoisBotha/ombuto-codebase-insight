// TOOLS-008: the MCP half of the source-scope check, driven over stdio exactly
// as an external agent does (initialize, tools/list, tools/call), with
// insight.db (and its -wal) hashed before and after.
//   node mcp-check.mjs <worktree> <repo> <userData> <out.json>
// Starts `ELECTRON_RUN_AS_NODE=1 electron <worktree>/src/mcp/server.js --repo <repo> --user-data <userData>`
// and stops that child (by its own handle) when done.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [worktree, repo, userData, outFile] = process.argv.slice(2);
const { insightDbPath, repoId } = await import(pathToFileURL(path.join(worktree, 'src/shared/db/insightDb.js')).href);
const dbFile = insightDbPath(repoId(repo), { userDataPath: userData });
const sha = (f) => (fs.existsSync(f) ? crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex') : null);
const hashes = () => ({ db: sha(dbFile), wal: sha(dbFile + '-wal'), mtimeMs: fs.statSync(dbFile).mtimeMs });

const electron = path.join(worktree, 'node_modules/electron/dist/electron.exe');
const child = spawn(electron, [path.join(worktree, 'src/mcp/server.js'), '--repo', repo, '--user-data', userData], {
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  stdio: ['pipe', 'pipe', 'pipe'],
});
let buf = '';
const waiting = new Map();
child.stdout.on('data', (d) => {
  buf += d;
  for (let i; (i = buf.indexOf('\n')) >= 0; ) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    const msg = JSON.parse(line);
    waiting.get(msg.id)?.(msg);
  }
});
let stderr = '';
child.stderr.on('data', (d) => (stderr += d));
let id = 0;
const rpc = (method, params) =>
  new Promise((resolve) => {
    const n = ++id;
    waiting.set(n, resolve);
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n');
  });
const text = (r) => r.result?.content?.map((c) => c.text).join('\n') ?? JSON.stringify(r.error ?? r.result);

const out = { pid: child.pid, before: hashes() };
out.initialize = (await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'tools-008-check', version: '1' } })).result;
child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
out.tools = (await rpc('tools/list', {})).result?.tools?.map((t) => t.name) ?? [];
const call = async (name, args) => {
  const r = await rpc('tools/call', { name, arguments: args });
  return { isError: r.result?.isError === true, text: text(r).slice(0, 400) };
};
out.readFile = await call('read_file', { path: 'pyproject.toml', start_line: 1, end_line: 5 });
out.searchCode = await call('search_code', { query: 'import' });
out.runSqlContent = await call('run_sql', { sql: 'SELECT blob_sha, content FROM raw_blob_content LIMIT 1' });
out.runSqlMetrics = await call('run_sql', { sql: 'SELECT count(*) AS n FROM metric_file' });
out.listChokepoints = await call('list_chokepoints', { limit: 3 });
child.stdin.end();
await new Promise((r) => child.once('exit', r));
out.after = hashes();
out.unchanged = out.before.db === out.after.db && out.before.wal === out.after.wal && out.before.mtimeMs === out.after.mtimeMs;
out.stderr = stderr.slice(0, 2000);
fs.writeFileSync(outFile, JSON.stringify(out, null, 2));
console.log(JSON.stringify({ tools: out.tools.length, unchanged: out.unchanged, readFile: out.readFile, runSqlContent: out.runSqlContent }, null, 1));
