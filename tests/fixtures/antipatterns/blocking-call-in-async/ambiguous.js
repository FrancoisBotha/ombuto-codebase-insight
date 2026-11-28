// async/blocking-call-in-async: ambiguous (JS) -> no finding. The callee
// can't be resolved to a modelled module.
import fse from 'fs-extra';

export async function load(fs, p) {
  return fs.readFileSync(p);
}

export async function loadExtra(p) {
  return fse.readJsonSync(p);
}

export async function loadInline(p) {
  return require('fs').readFileSync(p);
}

export async function loadThis(p) {
  return this.fs.readFileSync(p);
}
