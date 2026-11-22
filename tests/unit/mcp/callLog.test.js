// TOOLS-004 (epic 36 §3.5 / §7, NFR-070): the MCP call log,
// userData/tool-calls.jsonl, one JSON line per call (time, caller mcp, tool,
// args, rows, truncated, status, duration), never result rows or file
// content, rotated at 5 MB.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCallLog, CALL_LOG_FILE, CALL_LOG_MAX_BYTES } from '../../../src/mcp/callLog.js';

let dir;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-calllog-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const lines = (file) => fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

describe('MCP call log', () => {
  it('is userData/tool-calls.jsonl, rotated at 5 MB', () => {
    expect(CALL_LOG_FILE).toBe('tool-calls.jsonl');
    expect(CALL_LOG_MAX_BYTES).toBe(5 * 1024 * 1024);
  });

  it('appends one line per call with only the logged fields', () => {
    const log = createCallLog({ userDataPath: dir, now: () => new Date('2026-11-22T10:00:00Z') });
    log.append({ tool: 'list_hotspots', args: { limit: 3 }, rows: 3, truncated: true, status: 'ok', durationMs: 12.6, result: { rows: [{ secret: 'x' }] } });
    log.append({ tool: 'read_file', args: { path: 'a.js' }, rows: 1, truncated: false, status: 'ok', durationMs: 1 });
    const out = lines(path.join(dir, CALL_LOG_FILE));
    expect(out).toEqual([
      { time: '2026-11-22T10:00:00.000Z', caller: 'mcp', tool: 'list_hotspots', args: { limit: 3 }, rows: 3, truncated: true, status: 'ok', duration_ms: 13 },
      { time: '2026-11-22T10:00:00.000Z', caller: 'mcp', tool: 'read_file', args: { path: 'a.js' }, rows: 1, truncated: false, status: 'ok', duration_ms: 1 },
    ]);
  });

  it('creates the userData folder when it is missing', () => {
    const nested = path.join(dir, 'new');
    createCallLog({ userDataPath: nested }).append({ tool: 't', args: {}, rows: 0, truncated: false, status: 'ok', durationMs: 0 });
    expect(lines(path.join(nested, CALL_LOG_FILE))).toHaveLength(1);
  });

  it('rotates to tool-calls.1.jsonl when the next line would pass the limit', () => {
    const log = createCallLog({ userDataPath: dir, maxBytes: 400 });
    for (let i = 0; i < 10; i++) log.append({ tool: `t${i}`, args: { i }, rows: 0, truncated: false, status: 'ok', durationMs: 0 });
    const current = path.join(dir, CALL_LOG_FILE);
    const rotated = path.join(dir, 'tool-calls.1.jsonl');
    expect(fs.existsSync(rotated)).toBe(true);
    expect(fs.statSync(current).size).toBeLessThanOrEqual(400);
    expect(fs.statSync(rotated).size).toBeLessThanOrEqual(400);
    expect(lines(current).at(-1).tool).toBe('t9');
  });

  it('never throws when the log cannot be written', () => {
    const file = path.join(dir, 'blocker');
    fs.writeFileSync(file, '');
    const log = createCallLog({ userDataPath: path.join(file, 'sub') });
    expect(() => log.append({ tool: 't', args: {}, rows: 0, truncated: false, status: 'ok', durationMs: 0 })).not.toThrow();
  });
});
