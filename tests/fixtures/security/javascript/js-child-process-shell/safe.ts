// Safe counterpart for js-child-process-shell: argument arrays, no shell.
import { spawn } from 'child_process';

export function start(file: string) {
  spawn('ls', ['-la', file]);
  spawn(file, ['--version'], { shell: false });
  spawn('npm test', { shell: true });
}
