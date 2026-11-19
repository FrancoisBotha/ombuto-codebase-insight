// A stubbed child_process.spawn for the CLI provider tests (LCLI-002). No real
// binary is ever run: spawn() records its arguments and returns a fake child
// whose stdout/stderr/exit the test (or a scripted `behave` callback) drives.
import { EventEmitter } from 'node:events';

/** A fake ChildProcess: stdin collects what is written, stdout/stderr are emitters. */
export function fakeChild({ pid = 4242 } = {}) {
  const child = new EventEmitter();
  child.pid = pid;
  child.stdinText = '';
  child.stdinEnded = false;
  child.killed = false;
  child.killSignals = [];
  child.stdin = Object.assign(new EventEmitter(), {
    write(chunk) {
      child.stdinText += String(chunk);
      return true;
    },
    end(chunk) {
      if (chunk !== undefined) child.stdinText += String(chunk);
      child.stdinEnded = true;
      child.emit('stdin-end');
    },
  });
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = (signal) => {
    child.killed = true;
    child.killSignals.push(signal);
    return true;
  };
  /** Emits `text` on stdout, then exits with `code`. */
  child.finish = (text = '', code = 0, stderr = '') => {
    if (text) child.stdout.emit('data', Buffer.from(text, 'utf8'));
    if (stderr) child.stderr.emit('data', Buffer.from(stderr, 'utf8'));
    child.emit('exit', code, null);
    child.emit('close', code, null);
  };
  return child;
}

/**
 * @param {(child: ReturnType<typeof fakeChild>, call: {file: string, args: string[], options: object}) => void} [behave]
 *   called once stdin has been ended; default: answer 'OK.' and exit 0. Calls
 *   to taskkill (the Windows tree kill) get a child that exits at once.
 */
export function stubSpawn(behave = (child) => child.finish('OK.')) {
  const calls = [];
  const children = [];
  const spawn = (file, args, options) => {
    const call = { file, args, options };
    calls.push(call);
    const child = fakeChild({ pid: 4242 + calls.length - 1 });
    children.push(child);
    if (/taskkill/i.test(String(file))) {
      setImmediate(() => child.finish('', 0));
      return child;
    }
    child.on('stdin-end', () => setImmediate(() => behave(child, call)));
    return child;
  };
  return { spawn, calls, children, cliCalls: () => calls.filter((c) => !/taskkill/i.test(String(c.file))) };
}

/** A findCli stub: every CLI is installed at a fixed absolute path. */
export const installedAt = (cliPath) => async (id) => ({ id, installed: true, path: cliPath });
