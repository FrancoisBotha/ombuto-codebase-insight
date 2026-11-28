// TOOLS-004 (epic 36 §3.5, FR-201, NFR-070): the insight-mcp stdio server.
// A spawned server (plain Node here; Electron runs it with
// ELECTRON_RUN_AS_NODE=1) answers initialize and tools/list from the
// registry, runs list_hotspots and run_sql on the fixture repo, refuses when
// Settings > AI tool access is off, errors clearly for a repo with no
// analysis, and logs every call to userData/tool-calls.jsonl. The fixture
// insight.db hash is unchanged afterwards, and the server never imports a
// network module.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildToolsFixture, COMMIT_A } from '../main/ai/tools/toolsFixture.js';
import { insightDbPath, repoId } from '../../../src/shared/db/insightDb.js';
import { listTools } from '../../../src/main/ai/tools/registry.js';
import { createToolAccessStore } from '../../../src/main/settings/toolAccessStore.js';
import { MCP_PROTOCOL_VERSION, TOOL_ACCESS_OFF_MESSAGE } from '../../../src/mcp/mcpHandler.js';

const ROOT = path.resolve(import.meta.dirname, '../../..');
const SERVER = path.join(ROOT, 'src', 'mcp', 'server.js');

const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

/** Writes Settings > AI tool access as main's electron-store does (userData/tool-access.json). */
function writeToolAccess(userDataPath, toolAccess) {
  fs.writeFileSync(path.join(userDataPath, 'tool-access.json'), JSON.stringify({ toolAccess }, null, '\t'));
}

function readLog(userDataPath) {
  const file = path.join(userDataPath, 'tool-calls.jsonl');
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

/** Spawns the server and returns a tiny newline-delimited JSON-RPC client. */
function startServer({ repoPath, userDataPath }) {
  const child = spawn(process.execPath, [SERVER, '--repo', repoPath, '--user-data', userDataPath], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  const pending = new Map();
  const lines = [];
  let buf = '';
  let stderr = '';
  child.stderr.on('data', (d) => (stderr += d));
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      lines.push(line);
      const msg = JSON.parse(line);
      const waiter = pending.get(msg.id);
      if (waiter) {
        pending.delete(msg.id);
        waiter(msg);
      }
    }
  });
  let nextId = 1;
  const send = (obj) => child.stdin.write(`${JSON.stringify(obj)}\n`);
  const request = (method, params) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => reject(new Error(`no reply to ${method}; stderr: ${stderr}`)), 20_000);
      pending.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      send({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) });
    });
  const stop = () =>
    new Promise((resolve) => {
      if (child.exitCode !== null) return resolve(child.exitCode);
      child.once('exit', (code) => resolve(code));
      child.stdin.end();
    });
  return { child, request, send, stop, lines, stderr: () => stderr };
}

const callTool = (srv, name, args = {}) => srv.request('tools/call', { name, arguments: args });
const payload = (reply) => JSON.parse(reply.result.content[0].text);

describe('insight-mcp server (spawned)', () => {
  let fx;
  let dbFile;
  let hashBefore;
  let srv;

  beforeAll(async () => {
    fx = await buildToolsFixture();
    dbFile = insightDbPath(repoId(fx.repoPath), { userDataPath: fx.userDataPath });
    hashBefore = sha256(dbFile);
    writeToolAccess(fx.userDataPath, { enabled: true });
    srv = startServer(fx);
  }, 60_000);

  afterAll(async () => {
    if (srv) await srv.stop();
    // NFR-068: nothing the server did changed insight.db.
    if (dbFile) expect(sha256(dbFile)).toBe(hashBefore);
    fx?.cleanup();
  });

  it('answers initialize with the pinned protocol version and the tools capability', async () => {
    const reply = await srv.request('initialize', {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'vitest', version: '1' },
    });
    expect(reply.jsonrpc).toBe('2.0');
    expect(reply.result.protocolVersion).toBe(MCP_PROTOCOL_VERSION);
    expect(reply.result.capabilities.tools).toBeDefined();
    expect(reply.result.serverInfo.name).toBe('insight-mcp');
    srv.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  });

  it('pins its version even when a client asks for another', async () => {
    const reply = await srv.request('initialize', { protocolVersion: '2099-01-01', capabilities: {}, clientInfo: { name: 'x', version: '1' } });
    expect(reply.result.protocolVersion).toBe(MCP_PROTOCOL_VERSION);
  });

  it('lists the registry tools with their descriptions and input schemas', async () => {
    const reply = await srv.request('tools/list');
    const expected = listTools().map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema }));
    expect(reply.result.tools).toEqual(expected);
    expect(reply.result.tools.map((t) => t.name)).toEqual(expect.arrayContaining(['list_hotspots', 'run_sql', 'list_chokepoints']));
  });

  it('runs list_hotspots on the latest analysed commit', async () => {
    const reply = await callTool(srv, 'list_hotspots', { limit: 3 });
    expect(reply.result.isError).toBe(false);
    const out = payload(reply);
    expect(out.commit).toBe(COMMIT_A);
    expect(out.rows.length).toBeGreaterThan(0);
    expect(out.rows.length).toBeLessThanOrEqual(3);
    expect(typeof out.truncated).toBe('boolean');
  });

  it('runs run_sql, and refuses a write', async () => {
    const ok = await callTool(srv, 'run_sql', { sql: 'SELECT COUNT(*) AS n FROM raw_snapshot' });
    expect(ok.result.isError).toBe(false);
    expect(payload(ok).rows).toEqual([{ n: 2 }]);

    const bad = await callTool(srv, 'run_sql', { sql: 'DELETE FROM raw_snapshot' });
    expect(bad.result.isError).toBe(true);
  }, 30_000);

  it('answers an unknown tool as a tool error, and an unknown method as a JSON-RPC error', async () => {
    const unknown = await callTool(srv, 'drop_everything');
    expect(unknown.result.isError).toBe(true);
    const method = await srv.request('resources/list');
    expect(method.error.code).toBe(-32601);
  });

  it('answers a parse error without dying', async () => {
    srv.child.stdin.write('{not json\n');
    const reply = await srv.request('ping');
    expect(reply.result).toEqual({});
    expect(srv.lines.some((l) => JSON.parse(l).error?.code === -32700)).toBe(true);
  });

  it('reads the setting on every call: off lists no tools and refuses calls, on again works', async () => {
    writeToolAccess(fx.userDataPath, { enabled: false });
    const list = await srv.request('tools/list');
    expect(list.result.tools).toEqual([]);
    const refused = await callTool(srv, 'list_hotspots');
    expect(refused.result.isError).toBe(true);
    expect(refused.result.content[0].text).toBe(TOOL_ACCESS_OFF_MESSAGE);
    expect(TOOL_ACCESS_OFF_MESSAGE).toBe('Insight tool access is turned off in Settings');

    writeToolAccess(fx.userDataPath, { enabled: true, scopes: { source: false } });
    const scoped = await srv.request('tools/list');
    const names = scoped.result.tools.map((t) => t.name);
    expect(names).toContain('list_hotspots');
    expect(names).not.toContain('read_file');
    const off = await callTool(srv, 'read_file', { path: 'src/app.js' });
    expect(off.result.isError).toBe(true);
    writeToolAccess(fx.userDataPath, { enabled: true });
  });

  it('logs every call to userData/tool-calls.jsonl without result rows or file content', async () => {
    await callTool(srv, 'read_file', { path: 'src/config.js' });
    const log = readLog(fx.userDataPath);
    const tools = log.map((e) => e.tool);
    expect(tools).toEqual(expect.arrayContaining(['list_hotspots', 'run_sql', 'read_file', 'drop_everything']));
    for (const e of log) {
      expect(Object.keys(e).sort()).toEqual(['args', 'caller', 'duration_ms', 'rows', 'status', 'time', 'tool', 'truncated']);
      expect(e.caller).toBe('mcp');
      expect(Number.isNaN(Date.parse(e.time))).toBe(false);
      expect(typeof e.duration_ms).toBe('number');
    }
    const hot = log.find((e) => e.tool === 'list_hotspots' && e.status === 'ok');
    expect(hot.args).toEqual({ limit: 3 });
    expect(hot.rows).toBeGreaterThan(0);
    expect(log.find((e) => e.status === 'disabled')?.tool).toBe('list_hotspots');
    const text = fs.readFileSync(path.join(fx.userDataPath, 'tool-calls.jsonl'), 'utf8');
    expect(text).not.toContain('AKIA'); // read_file's content never reaches the log
  });
});

describe('insight-mcp server with no analysis', () => {
  let userDataPath;
  let repoPath;
  let srv;

  beforeAll(() => {
    userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-mcp-ud-'));
    repoPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-mcp-repo-'));
    writeToolAccess(userDataPath, { enabled: true });
    srv = startServer({ repoPath, userDataPath });
  });

  afterAll(async () => {
    await srv.stop();
    fs.rmSync(userDataPath, { recursive: true, force: true });
    fs.rmSync(repoPath, { recursive: true, force: true });
  });

  it('answers every call with a clear error and creates no database', async () => {
    for (const [name, args] of [
      ['list_hotspots', {}],
      ['run_sql', { sql: 'SELECT 1' }],
      ['describe_schema', {}],
    ]) {
      const reply = await callTool(srv, name, args);
      expect(reply.result.isError).toBe(true);
      expect(reply.result.content[0].text).toMatch(/has not been analysed/i);
    }
    expect(fs.existsSync(insightDbPath(repoId(repoPath), { userDataPath }))).toBe(false);
    expect(readLog(userDataPath).every((e) => e.status === 'no_database')).toBe(true);
  });
});

describe('insight-mcp server is off by default', () => {
  it('lists nothing and refuses when the setting has never been saved', async () => {
    const userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-mcp-ud-'));
    const repoPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-mcp-repo-'));
    const srv = startServer({ repoPath, userDataPath });
    try {
      expect((await srv.request('tools/list')).result.tools).toEqual([]);
      const reply = await callTool(srv, 'list_hotspots');
      expect(reply.result.content[0].text).toBe(TOOL_ACCESS_OFF_MESSAGE);
    } finally {
      await srv.stop();
      fs.rmSync(userDataPath, { recursive: true, force: true });
      fs.rmSync(repoPath, { recursive: true, force: true });
    }
  });

  it('the store reads toolAccess.enabled as off unless it is true', () => {
    const mem = (v) => ({ get: (k, d) => (k === 'toolAccess' && v !== undefined ? v : d), set() {} });
    expect(createToolAccessStore({ store: mem(undefined) }).isEnabled()).toBe(false);
    expect(createToolAccessStore({ store: mem({ enabled: 'yes' }) }).isEnabled()).toBe(false);
    expect(createToolAccessStore({ store: mem({ enabled: true }) }).isEnabled()).toBe(true);
  });
});

describe('insight-mcp has no network listener (NFR-070)', () => {
  it('neither server.js nor anything it imports from this project imports net, http or https', () => {
    const seen = new Set();
    const offenders = [];
    const walk = (file) => {
      if (seen.has(file)) return;
      seen.add(file);
      // isIP is a pure address check (the egress allowlist store validates host entries with it); it opens nothing.
      const text = fs.readFileSync(file, 'utf8').replace(/^import { isIP } from 'node:net';$/m, '');
      const specs = [...text.matchAll(/(?:import\s[^'"]*?from\s*|import\s*\(\s*|import\s+|require\s*\(\s*)['"]([^'"]+)['"]/g)].map((m) => m[1]);
      for (const spec of specs) {
        if (/^(node:)?(net|http|https|http2|tls|dgram)$/.test(spec)) offenders.push(`${path.relative(ROOT, file)} -> ${spec}`);
        if (spec.startsWith('.')) walk(path.resolve(path.dirname(file), spec));
      }
    };
    walk(SERVER);
    expect(seen.size).toBeGreaterThan(3);
    expect(offenders).toEqual([]);
  });
});
