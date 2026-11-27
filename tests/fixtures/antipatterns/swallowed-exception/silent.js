// Nothing in this file may be reported.
function commented() {
  try { risky(); } catch (e) { /* the cache is optional; a miss is fine */ }
}
function intent() {
  try { risky(); } catch (_ignored) {}
}
function cleanup(stream) {
  try { stream.close(); } catch (e) {}
}
function optional() {
  let sharp;
  try { sharp = require('sharp'); } catch {}
  return sharp;
}
function handled() {
  try { risky(); } catch (e) { logger.warn('risky failed', e); }
}
function fallback(text) {
  try { return JSON.parse(text); } catch { return null; } // fallback variant: recorded, never shown
}
function inFinally(conn) {
  try { work(); } finally { try { conn.release(); } catch (e) {} }
}
function optionalBinding() {
  try { telemetry.flush(); } catch {}
}
function tryParse(raw) {
  let value = raw;
  try { value = decodeURIComponent(raw); } catch (e) {}
  return value;
}
