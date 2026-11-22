// Fixture for js-child-process-shell. Never executed.
import { spawn } from 'child_process';
import * as cp from 'child_process';

export function start(cmd: string) {
  return spawn(cmd, { shell: true }); // expect-match
}

export function list(dir: string) {
  return cp.execFileSync(`ls ${dir}`, { shell: '/bin/bash' }); // expect-match
}
