// NPX-003 (epic 44 §3.2): the real MCP server, started through the launcher
// bin (`ombuto-codebase-insight mcp --repo <path> --user-data <dir>`), against
// the seeded Insight tools fixture. The launcher spawns the real Electron
// binary with ELECTRON_RUN_AS_NODE=1 and inherits stdio, so this test's pipes
// reach the server directly: an initialize + tools/list exchange completes
// over stdio, every stdout line is a protocol message, and the launcher exits
// with the server's code once stdin closes.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { buildToolsFixture } from '../main/ai/tools/toolsFixture.js';
import { listTools } from '../../../src/main/ai/tools/registry.js';
import { MCP_PROTOCOL_VERSION } from '../../../src/mcp/mcpHandler.js';

const ROOT = path.resolve(import.meta.dirname, '../../..');
const BIN = path.join(ROOT, 'bin', 'ombuto-codebase-insight.js');

describe('MCP server through the launcher (real Electron)', () => {
  let fx;
  let child;
  let stdout = '';
  let stderr = '';
  const lines = [];
  const waiters = new Map();

  const request = (id, method, params) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no reply to ${method}; stderr: ${stderr}`)), 30_000);
      waiters.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) })}\n`);
    });

  beforeAll(async () => {
    fx = await buildToolsFixture();
    fs.writeFileSync(path.join(fx.userDataPath, 'tool-access.json'), JSON.stringify({ toolAccess: { enabled: true } }));
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE; // the launcher must set it, not the caller
    child = spawn(process.execPath, [BIN, 'mcp', '--repo', fx.repoPath, '--user-data', fx.userDataPath], {
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    child.stderr.on('data', (d) => (stderr += d));
    child.stdout.setEncoding('utf8');
    let buf = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      buf += chunk;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        lines.push(line);
        const msg = JSON.parse(line);
        waiters.get(msg.id)?.(msg);
        waiters.delete(msg.id);
      }
    });
  }, 60_000);

  afterAll(() => {
    if (child && child.exitCode === null) child.kill();
    fx?.cleanup();
  });

  it('completes initialize + tools/list over stdio, keeps stdout for the protocol and exits 0', async () => {
    const init = await request(1, 'initialize', {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'vitest', version: '1' },
    });
    expect(init.result.protocolVersion).toBe(MCP_PROTOCOL_VERSION);
    expect(init.result.serverInfo.name).toBe('insight-mcp');
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);

    const list = await request(2, 'tools/list');
    expect(list.result.tools.map((t) => t.name)).toEqual(listTools().map((t) => t.name));

    const code = await new Promise((resolve) => {
      child.once('exit', (c) => resolve(c));
      child.stdin.end();
    });
    expect(code).toBe(0);
    // Every byte on stdout is a JSON-RPC message from the server.
    expect(stdout.split('\n').filter((l) => l.trim()).length).toBe(lines.length);
    for (const line of lines) expect(JSON.parse(line).jsonrpc).toBe('2.0');
    expect(lines).toHaveLength(2);
    expect(stderr).toContain('[insight-mcp] serving');
  }, 60_000);
});
