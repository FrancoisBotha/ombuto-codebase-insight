// Shapes run_sql rows (TOOLS-003, epic 36 §3.2 / §3.3): the cell cut, the
// column mask list and the shared secret rules. The query host applies it to
// every row it returns, so nothing unmasked leaves the child process. Only
// src/main/ai/tools/ imports this module.
import { detect as detectSecrets } from '../../../shared/secretRules.js';
import { isMaskedColumn, MASKED_VALUE } from './maskedColumns.js';

/** A cell is cut to this many characters. */
export const CELL_MAX_CHARS = 2000;

/** Text past the cut that is still scanned for secrets, so a secret across the cut is masked, not half shown. */
export const MASK_SCAN_MARGIN = 4096;

const CUT_MARK = '…';

/** `text` with every secret the shared rules find replaced by its masked preview. */
export function maskSecretsInText(text) {
  if (typeof text !== 'string' || text === '') return text;
  const found = detectSecrets(text);
  if (found.length === 0) return text;
  const starts = [0];
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
  let out = text;
  for (const f of [...found].reverse()) {
    const from = starts[f.line - 1] + f.column - 1;
    const to = starts[f.endLine - 1] + f.endColumn - 1;
    out = `${out.slice(0, from)}${f.maskedPreview}${out.slice(to)}`;
  }
  return out;
}

/** A run of this many characters of a known secret counts as showing it. */
export const SECRET_FRAGMENT_CHARS = 8;

const SECRET_LIKE = /[A-Za-z0-9+/=_.-]{8,}/g;

/**
 * The secret values on a line a secret finding points at, for masking:
 * - spans the shared secret rules find on the line;
 * - words matching the finding's masked preview (its text before the first
 *   and after the last `*`);
 * - else the whole trimmed line.
 *
 * @param {string} line
 * @param {string} maskedPreview
 * @returns {string[]}
 */
export function secretsOnLine(line, maskedPreview) {
  const out = new Set();
  for (const f of detectSecrets(line)) {
    if (f.line === 1 && f.endLine === 1) out.add(line.slice(f.column - 1, f.endColumn - 1));
  }
  const preview = String(maskedPreview ?? '');
  const star = preview.indexOf('*');
  const prefix = star === -1 ? '' : preview.slice(0, star);
  const suffix = star === -1 ? '' : preview.slice(preview.lastIndexOf('*') + 1);
  if (prefix !== '' || suffix !== '') {
    for (const w of line.match(SECRET_LIKE) ?? []) if (w.startsWith(prefix) && w.endsWith(suffix) && w.length > prefix.length + suffix.length) out.add(w);
  }
  if (out.size === 0 && line.trim().length >= SECRET_FRAGMENT_CHARS) out.add(line.trim());
  return [...out];
}

/**
 * The masker for the secrets a database's findings point at.
 *
 * @param {Array<{secret: string, preview: string}>} secrets
 * @returns {{mask: (text: string) => string, size: number}}
 */
export function createSecretMasker(secrets) {
  const list = secrets
    .filter((s) => typeof s.secret === 'string' && s.secret.length >= SECRET_FRAGMENT_CHARS)
    .sort((a, b) => b.secret.length - a.secret.length);
  const fragments = new Set();
  for (const { secret } of list) {
    if (/\s/.test(secret)) continue; // a whole-line fallback is masked only when it appears in full
    const lc = secret.toLowerCase();
    for (let i = 0; i + SECRET_FRAGMENT_CHARS <= lc.length; i += 1) fragments.add(lc.slice(i, i + SECRET_FRAGMENT_CHARS));
  }
  const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const whole = list.map((s) => ({ re: new RegExp(escape(s.secret), 'gi'), preview: `[secret masked: ${s.preview}]` }));
  function mask(text) {
    if (typeof text !== 'string' || text.length < SECRET_FRAGMENT_CHARS || list.length === 0) return text;
    let out = text;
    for (const { re, preview } of whole) out = out.replace(re, preview);
    if (fragments.size === 0) return out;
    const lc = out.toLowerCase();
    const hit = new Uint8Array(out.length);
    let any = false;
    for (let i = 0; i + SECRET_FRAGMENT_CHARS <= lc.length; i += 1) {
      if (fragments.has(lc.slice(i, i + SECRET_FRAGMENT_CHARS))) {
        hit.fill(1, i, i + SECRET_FRAGMENT_CHARS);
        any = true;
      }
    }
    if (!any) return out;
    let res = '';
    for (let i = 0; i < out.length; i += 1) {
      if (hit[i]) {
        if (i === 0 || !hit[i - 1]) res += '[secret masked]';
      } else {
        res += out[i];
      }
    }
    return res;
  }
  return { mask, size: list.length };
}

const NO_SECRETS = createSecretMasker([]);

/** Unique result names: a repeated name gets _2, _3 and so on. */
export function uniqueNames(names) {
  const seen = new Map();
  return names.map((n) => {
    const count = (seen.get(n) ?? 0) + 1;
    seen.set(n, count);
    return count === 1 ? n : `${n}_${count}`;
  });
}

/**
 * One cell as run_sql returns it.
 *
 * @param {unknown} value
 * @param {{table: string|null, column: string|null}} origin  the result column's origin (stmt.columns())
 * @param {number} [cellMax]
 * @param {{mask: (text: string) => string}} [secrets]  the database's known secrets (createSecretMasker)
 * @returns {{value: unknown, cut: boolean}}
 */
export function shapeCell(value, origin, cellMax = CELL_MAX_CHARS, secrets = NO_SECRETS) {
  if (value === null || value === undefined) return { value: null, cut: false };
  if (isMaskedColumn(origin?.table, origin?.column)) return { value: MASKED_VALUE, cut: false };
  if (typeof value === 'bigint') return { value: Number.isSafeInteger(Number(value)) ? Number(value) : value.toString(), cut: false };
  if (value instanceof Uint8Array) return { value: `[blob ${value.byteLength} bytes]`, cut: false };
  if (typeof value !== 'string') return { value, cut: false };
  const scanned = value.length > cellMax + MASK_SCAN_MARGIN ? value.slice(0, cellMax + MASK_SCAN_MARGIN) : value;
  const masked = secrets.mask(maskSecretsInText(scanned));
  if (masked.length <= cellMax && value.length <= cellMax + MASK_SCAN_MARGIN) return { value: masked, cut: false };
  return { value: `${masked.slice(0, cellMax - CUT_MARK.length)}${CUT_MARK}`, cut: true };
}
