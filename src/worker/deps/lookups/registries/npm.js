// npm registry client (DEPHL-005, FR-051).
//
// GET https://registry.npmjs.org/{name} (scoped names keep the @ and encode
// the slash). One packument per package holds every version:
// - latest: dist-tags.latest
// - licence: versions[v].license (a string, or the legacy { type } object or
//   licenses array)
// - deprecation: versions[v].deprecated (the message; any non-empty string)
// - publish date: time[v]
import { isObject, text, toSeconds, versionInfo } from './common.js';

export const NPM_REGISTRY = 'https://registry.npmjs.org';

export function packumentUrl(name) {
  return `${NPM_REGISTRY}/${encodeURIComponent(name).replace(/^%40/, '@')}`;
}

function licenseOf(manifest) {
  const one = (l) => (typeof l === 'string' ? text(l) : isObject(l) ? text(l.type) : null);
  const direct = one(manifest?.license);
  if (direct) return direct;
  const list = Array.isArray(manifest?.licenses) ? manifest.licenses.map(one).filter(Boolean) : [];
  return list.length ? list.join(' OR ') : null;
}

export async function lookup(http, name, versions) {
  const doc = await http.getJson(packumentUrl(name));
  const all = isObject(doc?.versions) ? doc.versions : {};
  const time = isObject(doc?.time) ? doc.time : {};
  const out = [];
  for (const v of versions) {
    const manifest = all[v];
    if (!isObject(manifest)) continue;
    out.push(versionInfo(v, { license: licenseOf(manifest), deprecationMsg: text(manifest.deprecated), publishedAt: toSeconds(time[v]) }));
  }
  return { latestVersion: text(doc?.['dist-tags']?.latest), versions: out };
}
