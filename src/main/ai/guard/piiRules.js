// PII patterns for the outbound guard (GUARD-001, FR-071).
//
// Pure detection of personal data in a payload: emails, phone numbers,
// IPv4/IPv6 addresses, payment card numbers (Luhn-validated) and South African
// ID numbers (date + Luhn validated). Numbers failing their checksum are not
// reported. Returns character spans; the caller decides what to do with them.
import { isIPv6 } from 'node:net';

/** Luhn (mod 10) checksum over a string of digits. */
export function luhnValid(digits) {
  if (typeof digits !== 'string' || !/^\d+$/.test(digits)) return false;
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

/**
 * South African ID number: YYMMDD SSSS C A Z (13 digits). YYMMDD must be a
 * real date, C (citizenship) is 0, 1 or 2, and Z is the Luhn check digit.
 */
export function saIdValid(value) {
  if (typeof value !== 'string' || !/^\d{13}$/.test(value)) return false;
  const mm = Number(value.slice(2, 4));
  const dd = Number(value.slice(4, 6));
  if (mm < 1 || mm > 12 || dd < 1) return false;
  // Any century: the leap-day check uses the two-digit year (00 counts as leap, as in 2000).
  const yy = Number(value.slice(0, 2));
  const daysIn = [31, yy % 4 === 0 ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mm - 1];
  if (dd > daysIn) return false;
  if (!'012'.includes(value[10])) return false;
  return luhnValid(value);
}

function ipv4Valid(value) {
  return value.split('.').every((o) => Number(o) <= 255);
}

function cardValid(raw) {
  const digits = raw.replace(/[ -]/g, '');
  if (digits.length < 13 || digits.length > 19) return false;
  // Major networks start with 2-6 (Mastercard 2/5, Amex/Diners/JCB 3, Visa 4, Discover/UnionPay 6).
  if (!/^[2-6]/.test(digits)) return false;
  return luhnValid(digits);
}

function phoneValid(raw) {
  const n = raw.replace(/\D/g, '').length;
  return n >= 8 && n <= 15;
}

function ipv6Valid(raw) {
  // Needs a digit somewhere so words like "face::cafe" are less likely; isIPv6 does the rest.
  return /\d/.test(raw) && raw.length >= 3 && isIPv6(raw);
}

/**
 * Rules in priority order: when spans overlap, the earlier rule wins (so a
 * 13-digit SA ID is not also reported as a card, and a card is not a phone).
 * `type` is the redaction placeholder type.
 */
const RULES = [
  {
    id: 'email',
    type: 'email',
    regex: /(?<![\w.%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*\.[A-Za-z]{2,}(?![\w-])/g,
  },
  {
    id: 'ipv6',
    type: 'ip',
    regex: /(?<![\w:.])[0-9A-Fa-f]{0,4}(?::[0-9A-Fa-f]{0,4}){2,7}(?![\w:])/g,
    accept: ipv6Valid,
  },
  {
    id: 'ipv4',
    type: 'ip',
    regex: /(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?!\d|\.\d)/g,
    accept: ipv4Valid,
  },
  {
    id: 'national-id-za',
    type: 'national-id',
    regex: /(?<![\d])\d{13}(?!\d)/g,
    accept: saIdValid,
  },
  {
    id: 'card',
    type: 'card',
    regex: /(?<![\d-])\d(?:[ -]?\d){12,18}(?![\d])/g,
    accept: cardValid,
  },
  {
    id: 'phone',
    type: 'phone',
    // International (+CC ...) or a local number with a trunk prefix 0 or a
    // bracketed area code; separators are required for the local form.
    regex: /(?<![\w+.])(?:\+\d{1,3}(?:[ .-]?\(?\d{1,4}\)?)(?:[ .-]?\d{2,5}){1,4}|(?:\(0?\d{1,4}\)|0\d{1,4})(?:[ .-]\d{2,5}){1,3})(?![\w])/g,
    accept: phoneValid,
  },
];

/** Placeholder type for each PII rule id. */
export const PII_RULE_TYPES = Object.freeze(Object.fromEntries(RULES.map((r) => [r.id, r.type])));

/**
 * Detect PII in `text`. Returns [{ rule, type, start, end }] in text order;
 * `end` is exclusive.
 */
export function detectPii(text) {
  if (typeof text !== 'string' || text.length === 0) return [];
  const accepted = [];
  const overlaps = (start, end) => accepted.some((a) => start < a.end && end > a.start);
  for (const rule of RULES) {
    for (const m of text.matchAll(rule.regex)) {
      const value = m[0];
      const start = m.index;
      const end = start + value.length;
      if (rule.accept && !rule.accept(value)) continue;
      if (overlaps(start, end)) continue;
      accepted.push({ rule: rule.id, type: rule.type, start, end });
    }
  }
  return accepted.sort((a, b) => a.start - b.start);
}
