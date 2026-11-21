// rubygems.org client (RUBY-009, epic 30 FR-183).
//
// GET https://rubygems.org/api/v1/versions/{gem}.json
//     → every published version, newest first, one element per (number,
//       platform). Yanked versions are not in it. 404 for a gem rubygems.org
//       does not have (the gem stays not checked).
// GET https://rubygems.org/api/v2/rubygems/{gem}/versions/{version}.json
//     → only for a locked version missing from that list. 404 means
//       rubygems.org no longer serves the version: it was yanked.
// - latest: the newest version that is not a prerelease
// - licence: the version's licenses, joined with " OR " (a gemspec's
//   licenses are alternatives); the plain `ruby` platform build is read first
// - deprecation: rubygems.org has none; a yanked version counts
// - publish date: the version's created_at
// A locked version only reaches here as ecosystem, name and version, so a GIT
// gem whose version was never published under the same name on rubygems.org
// also reads as yanked.
import { isObject, seg, text, toSeconds, versionInfo } from './common.js';

export const RUBYGEMS_API = 'https://rubygems.org/api';
const YANKED = 'Yanked';

function licenseOf(v) {
  const names = (Array.isArray(v?.licenses) ? v.licenses : []).map(text).filter(Boolean);
  return names.length ? [...new Set(names)].join(' OR ') : null;
}

function infoOf(locked, v) {
  const yanked = v?.yanked === true;
  return versionInfo(locked, {
    license: licenseOf(v),
    isDeprecated: yanked,
    deprecationMsg: yanked ? YANKED : null,
    publishedAt: toSeconds(v?.created_at),
  });
}

/** The ruby-platform build of a version first, then the first one with a licence. */
function pickBuild(builds) {
  return builds.find((b) => b.platform === 'ruby') ?? builds.find((b) => licenseOf(b) !== null) ?? builds[0];
}

export async function lookup(http, name, versions) {
  const list = await http.getJson(`${RUBYGEMS_API}/v1/versions/${seg(name)}.json`);
  const builds = (Array.isArray(list) ? list : []).filter((v) => isObject(v) && text(v.number));
  const byNumber = new Map();
  for (const b of builds) {
    if (!byNumber.has(b.number)) byNumber.set(b.number, []);
    byNumber.get(b.number).push(b);
  }

  const out = [];
  for (const locked of versions) {
    const listed = byNumber.get(locked);
    if (listed) {
      out.push(infoOf(locked, pickBuild(listed)));
      continue;
    }
    let v;
    try {
      v = await http.getJson(`${RUBYGEMS_API}/v2/rubygems/${seg(name)}/versions/${seg(locked)}.json`);
    } catch (err) {
      if (err?.status !== 404) throw err;
      out.push(versionInfo(locked, { isDeprecated: true, deprecationMsg: YANKED }));
      continue;
    }
    if (isObject(v)) out.push(infoOf(locked, v));
  }

  const latest = builds.find((b) => b.prerelease !== true);
  return { latestVersion: text(latest?.number), versions: out };
}
