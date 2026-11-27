// error-handling/swallowed-exception: nothing in this file may be reported.
// The spike's silent.js cases. Each protected call is resolved and has a side
// effect unless the case says otherwise, so only the named excuse keeps it silent.
import fs from 'node:fs';
import path from 'node:path';
import { db } from './db.js';
import { logger } from './log.js';
import { telemetry } from './telemetry.js';

// comment
export function commented() {
  try { db.insert(1); } catch (e) { /* the cache is optional; a miss is fine */ }
}

// intent name
export function intent() {
  try { db.insert(1); } catch (_ignored) {}
}

// cleanup
export function cleanup(fd) {
  try { fs.closeSync(fd); } catch (e) {}
}

// optional import
export function optional() {
  let sharp;
  try { sharp = require('sharp'); } catch (e) {}
  return sharp;
}

// the handler does something
export function handled() {
  try { db.insert(1); } catch (e) { logger.warn('insert failed', e); }
}

// fallback variant: returns a default, never this rule
export function fallback(text) {
  try { return db.load(text); } catch (e) { return null; }
}

// in finally
export function inFinally(conn) {
  try { conn.work(); } finally { try { db.audit(conn); } catch (e) {} }
}

// optional binding (ES2019)
export function optionalBinding() {
  try { telemetry.flush(); } catch {}
}

// no side effect
export function tryResolve(raw) {
  let value = raw;
  try { value = path.resolve(raw); } catch (e) {}
  return value;
}

// the binding is used
export function rethrow() {
  try { db.insert(1); } catch (e) { throw e; }
}

// the only side-effecting call is inside a nested function, not run here
export function deferred(schedule) {
  try {
    const run = () => db.insert(1);
    schedule(run);
  } catch (e) {}
}
