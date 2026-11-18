// crates.io client (DEPHL-005, FR-051).
//
// GET https://crates.io/api/v1/crates/{name}            → the crate and its versions
// GET https://crates.io/api/v1/crates/{name}/{version}  → only for a locked
//     version missing from that list
// - latest: crate.max_stable_version, else newest_version / max_version
// - licence: the version's license (SPDX expression)
// - deprecation: crates.io has none; a yanked version counts, with its
//   yank message
// - publish date: the version's created_at
// crates.io asks crawlers for at most one request a second; ./index.js gives
// this client its own rate limit for that.
import { isObject, seg, text, toSeconds, versionInfo } from './common.js';

export const CRATES_API = 'https://crates.io/api/v1/crates';

function infoOf(locked, v) {
  const yanked = v?.yanked === true;
  return versionInfo(locked, {
    license: v?.license,
    isDeprecated: yanked,
    deprecationMsg: yanked ? (text(v?.yank_message) ?? 'Yanked') : null,
    publishedAt: toSeconds(v?.created_at),
  });
}

export async function lookup(http, name, versions) {
  const doc = await http.getJson(`${CRATES_API}/${seg(name)}`);
  const crate = doc?.crate;
  const listed = new Map((Array.isArray(doc?.versions) ? doc.versions : []).filter(isObject).map((v) => [v.num, v]));
  const out = [];
  for (const locked of versions) {
    let v = listed.get(locked);
    if (!v) {
      try {
        v = (await http.getJson(`${CRATES_API}/${seg(name)}/${seg(locked)}`))?.version;
      } catch (err) {
        if (err?.status === 404) continue;
        throw err;
      }
      if (!isObject(v)) continue;
    }
    out.push(infoOf(locked, v));
  }
  return { latestVersion: text(crate?.max_stable_version) ?? text(crate?.newest_version) ?? text(crate?.max_version), versions: out };
}
