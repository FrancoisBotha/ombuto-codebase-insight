// error-handling/swallowed-exception: regression, so no finding.
// The deliberate idioms the XLAP-001 spike labelled: best-effort cleanup of
// several things, and probing or parsing that has no effect outside the function.
import fs from 'node:fs';
import { URL } from 'node:url';

export function removeTemp(file, dir) {
  try {
    fs.unlinkSync(file);
    fs.rmdirSync(dir);
  } catch (e) {}
}

export function isFile(p) {
  let found = false;
  try {
    fs.statSync(p);
    found = true;
  } catch (e) {}
  return found;
}

export function host(raw) {
  let h = null;
  try {
    h = new URL(raw).host;
  } catch (e) {}
  return h;
}
