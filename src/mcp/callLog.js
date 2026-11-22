// The insight-mcp call log (TOOLS-004, epic 36 §3.5 / §7, NFR-070):
// userData/tool-calls.jsonl, one JSON line per tools/call with
//   time, caller ('mcp'), tool, args, rows (a count), truncated, status, duration_ms.
// Result rows and file content are never written. When the next line would
// take the file past 5 MB it is renamed to tool-calls.1.jsonl (replacing the
// previous one) and a new file is started. Nothing here touches insight.db.
//
// Appending never throws: a log that can't be written must not break a call.
import fs from 'node:fs';
import path from 'node:path';

export const CALL_LOG_FILE = 'tool-calls.jsonl';
export const CALL_LOG_ROTATED_FILE = 'tool-calls.1.jsonl';
export const CALL_LOG_MAX_BYTES = 5 * 1024 * 1024;

/**
 * @param {{userDataPath: string, maxBytes?: number, now?: () => Date}} options
 */
export function createCallLog({ userDataPath, maxBytes = CALL_LOG_MAX_BYTES, now = () => new Date() }) {
  const file = path.join(userDataPath, CALL_LOG_FILE);
  const rotated = path.join(userDataPath, CALL_LOG_ROTATED_FILE);

  return {
    path: file,

    /**
     * @param {{tool: string, args: unknown, rows: number, truncated: boolean, status: string, durationMs: number}} call
     */
    append({ tool, args, rows, truncated, status, durationMs }) {
      const entry = {
        time: now().toISOString(),
        caller: 'mcp',
        tool: typeof tool === 'string' ? tool : String(tool),
        args: args ?? {},
        rows: Number.isFinite(rows) ? rows : 0,
        truncated: truncated === true,
        status,
        duration_ms: Math.round(durationMs ?? 0),
      };
      const line = `${JSON.stringify(entry)}\n`;
      try {
        fs.mkdirSync(userDataPath, { recursive: true });
        let size = 0;
        try {
          size = fs.statSync(file).size;
        } catch {
          // no log yet
        }
        if (size > 0 && size + Buffer.byteLength(line) > maxBytes) fs.renameSync(file, rotated);
        fs.appendFileSync(file, line);
      } catch (err) {
        process.stderr.write(`[insight-mcp] could not write the call log: ${err?.message ?? err}\n`);
      }
    },
  };
}
