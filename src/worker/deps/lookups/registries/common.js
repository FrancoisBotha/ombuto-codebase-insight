// Shared helpers for the registry clients (DEPHL-005).
//
// Every client exports `lookup(http, name, versions)`: it asks its registry
// about one package (name) and the locked versions of it, through the
// DEPHL-004 HTTP helper (`http`), and resolves to
//   { latestVersion: string|null,
//     versions: Array<{version, license, isDeprecated, deprecationMsg, publishedAt}> }
// Versions the registry does not list are left out (they stay not checked).
// HTTP trouble is thrown as LookupHttpError; ./index.js turns it into
// "not checked" plus a reason naming the registry.
//
// Request URLs carry only the package name and a version (NFR-013): a locked
// version, or one the registry itself returned (the latest, a page link).

/** ISO date / HTTP date → Unix seconds, or null. */
export function toSeconds(value) {
  const ms = typeof value === 'string' && value.trim() ? Date.parse(value) : NaN;
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

/** Trimmed non-empty string, else null. */
export function text(value) {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

/**
 * One raw_package_version answer.
 * @param {string} version
 * @param {{license?: string|null, isDeprecated?: boolean, deprecationMsg?: string|null, publishedAt?: number|null}} [info]
 */
export function versionInfo(version, { license = null, deprecationMsg = null, isDeprecated = text(deprecationMsg) !== null, publishedAt = null } = {}) {
  return {
    version,
    license: text(license),
    isDeprecated: Boolean(isDeprecated),
    deprecationMsg: isDeprecated ? text(deprecationMsg) : null,
    publishedAt: Number.isFinite(publishedAt) ? publishedAt : null,
  };
}

/** Thrown when a registry answers with a shape the client cannot read. */
export function parseError(message) {
  const err = new Error(message);
  err.kind = 'parse';
  return err;
}

export const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Path segment: percent-encoded so a name can never add path, query or fragment parts. */
export const seg = (s) => encodeURIComponent(s);
