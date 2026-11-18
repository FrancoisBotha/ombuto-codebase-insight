// PyPI client (DEPHL-005, FR-051), JSON API.
//
// GET https://pypi.org/pypi/{name}/json            → latest (info.version)
// GET https://pypi.org/pypi/{name}/{version}/json  → that release:
// - licence: info.license_expression, else info.license when it is a short
//   one-line name (some projects paste the whole licence text there), else
//   the last part of each "License :: ..." classifier
// - deprecation: PyPI has none; a yanked release counts, with its reason
// - publish date: the earliest upload time of the release's files
// A release PyPI does not have (404) is left out, not an error.
import { seg, text, toSeconds, versionInfo } from './common.js';

export const PYPI_API = 'https://pypi.org/pypi';

function licenseOf(info) {
  const expr = text(info?.license_expression);
  if (expr) return expr;
  const declared = text(info?.license);
  if (declared && declared.length <= 100 && !/[\r\n]/.test(declared)) return declared;
  const classifiers = Array.isArray(info?.classifiers) ? info.classifiers : [];
  const fromClassifier = classifiers
    .filter((c) => typeof c === 'string' && c.startsWith('License ::'))
    .map((c) => c.split('::').pop().trim())
    .filter(Boolean);
  return fromClassifier.length ? fromClassifier.join(' OR ') : null;
}

function earliestUpload(files) {
  const times = (Array.isArray(files) ? files : []).map((f) => toSeconds(f?.upload_time_iso_8601 ?? f?.upload_time)).filter((t) => t !== null);
  return times.length ? Math.min(...times) : null;
}

export async function lookup(http, name, versions) {
  const project = await http.getJson(`${PYPI_API}/${seg(name)}/json`);
  const out = [];
  for (const v of versions) {
    let release;
    try {
      release = await http.getJson(`${PYPI_API}/${seg(name)}/${seg(v)}/json`);
    } catch (err) {
      if (err?.status === 404) continue;
      throw err;
    }
    const info = release?.info;
    const yanked = info?.yanked === true;
    out.push(
      versionInfo(v, {
        license: licenseOf(info),
        isDeprecated: yanked,
        deprecationMsg: yanked ? (text(info?.yanked_reason) ?? 'Yanked') : null,
        publishedAt: earliestUpload(release?.urls),
      }),
    );
  }
  return { latestVersion: text(project?.info?.version), versions: out };
}
