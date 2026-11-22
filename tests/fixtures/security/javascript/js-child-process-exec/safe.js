// Safe counterpart for js-child-process-exec: constant commands (directly, via
// a constant-only variable or a constant ternary), argument arrays, and
// RegExp#exec.
const { exec, execFile, execSync } = require('child_process');

const SUDO = process.platform === 'win32' ? '' : 'sudo ';

exec('git status', () => {});
execFile('git', ['log', process.argv[2]], () => {});

function update(useBun) {
  const down = `${SUDO}docker compose down`;
  execSync(down, { stdio: 'inherit' });
  execSync(useBun ? 'bun run build' : 'npm run build');
}

const pattern = /v(\d+)/;
const m = pattern.exec(process.version);
module.exports = { m, update };
