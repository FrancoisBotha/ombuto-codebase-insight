// NuGet client (DEPHL-005, FR-051), the registration (package metadata) API.
//
// GET https://api.nuget.org/v3/registration5-gz-semver2/{id-lowercase}/index.json
// The index holds pages of versions in ascending order, each either inline or
// as a link ('@id') to fetch. Pages are read from the newest back, fetching
// linked ones only until the latest stable version and every asked-about
// version have been seen. Page links come from NuGet itself and are only
// followed on https://api.nuget.org (NFR-013: nothing else is contacted).
// - latest: the newest listed stable version (else the newest listed one)
// - licence: catalogEntry.licenseExpression (a licence URL is not an SPDX
//   expression, so it counts as missing)
// - deprecation: catalogEntry.deprecation (message, else its reasons)
// - publish date: catalogEntry.published (NuGet marks unlisted versions with
//   a 1900 date, which is dropped)
import { isObject, parseError, text, toSeconds, versionInfo } from './common.js';

export const NUGET_REGISTRATION = 'https://api.nuget.org/v3/registration5-gz-semver2';
const NUGET_HOST = 'api.nuget.org';

/** NuGet's normalised form: lower case, no build metadata, 1.0 → 1.0.0, 1.0.0.0 → 1.0.0. */
export function normaliseNugetVersion(version) {
  const [core, ...pre] = String(version).trim().toLowerCase().split('+')[0].split('-');
  let parts = core.split('.');
  while (parts.length < 3) parts.push('0');
  if (parts.length === 4 && parts[3] === '0') parts = parts.slice(0, 3);
  parts = parts.map((p) => (/^\d+$/.test(p) ? String(Number(p)) : p));
  return [parts.join('.'), ...pre].join('-');
}

function pageUrl(page) {
  const id = text(page?.['@id']);
  let url;
  try {
    url = new URL(id);
  } catch {
    throw parseError('registration page has no usable link');
  }
  if (url.protocol !== 'https:' || url.host !== NUGET_HOST) throw parseError('registration page link points outside api.nuget.org');
  url.hash = '';
  url.search = '';
  return url.href;
}

function deprecationOf(entry) {
  const d = entry?.deprecation;
  if (!isObject(d)) return null;
  const reasons = Array.isArray(d.reasons) ? d.reasons.filter((r) => typeof r === 'string' && r.trim()) : [];
  return text(d.message) ?? (reasons.length ? reasons.join(', ') : 'Deprecated');
}

function publishedOf(entry) {
  const t = toSeconds(entry?.published);
  return t !== null && new Date(t * 1000).getUTCFullYear() > 1900 ? t : null;
}

export async function lookup(http, name, versions) {
  const index = await http.getJson(`${NUGET_REGISTRATION}/${encodeURIComponent(String(name).toLowerCase())}/index.json`);
  const pages = Array.isArray(index?.items) ? index.items : [];
  const wanted = new Map(versions.map((v) => [normaliseNugetVersion(v), v]));
  const found = new Map(); // locked version → info
  let latestStable = null;
  let latestAny = null;

  for (let i = pages.length - 1; i >= 0; i--) {
    if (latestStable && found.size === wanted.size) break;
    const page = pages[i];
    const leaves = Array.isArray(page?.items) ? page.items : (await http.getJson(pageUrl(page)))?.items;
    const entries = (Array.isArray(leaves) ? leaves : []).map((l) => l?.catalogEntry).filter(isObject);
    for (let j = entries.length - 1; j >= 0; j--) {
      const entry = entries[j];
      const v = text(entry.version);
      if (!v) continue;
      if (entry.listed !== false) {
        if (!latestAny) latestAny = v;
        if (!latestStable && !v.split('+')[0].includes('-')) latestStable = v;
      }
      const locked = wanted.get(normaliseNugetVersion(v));
      if (locked !== undefined && !found.has(locked)) {
        found.set(locked, versionInfo(locked, { license: entry.licenseExpression, deprecationMsg: deprecationOf(entry), publishedAt: publishedOf(entry) }));
      }
    }
  }
  return { latestVersion: latestStable ?? latestAny, versions: [...found.values()] };
}
