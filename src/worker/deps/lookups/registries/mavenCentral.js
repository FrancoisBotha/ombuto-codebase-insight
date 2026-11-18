// Maven Central client (DEPHL-005, FR-051).
//
// Packages are "groupId:artifactId", as the Maven and Gradle parsers write
// them.
// GET https://repo1.maven.org/maven2/{group/path}/{artifact}/maven-metadata.xml
//     → latest: <versioning><release>, else <latest>, else the last <version>
// GET .../{artifact}/{version}/{artifact}-{version}.pom:
// - licence: the pom's <licenses><license><name> (several joined with OR).
//   Licences inherited from a parent pom are not followed (left unknown).
// - deprecation: Maven has none; a <distributionManagement><relocation>
//   counts, with its <message> or "Relocated to g:a:v"
// - publish date: the pom's Last-Modified header
// A version Central does not have (404) is left out, not an error.
import { parseXml, child, children, childText } from '../../lockfiles/miniXml.js';
import { parseError, seg, text, toSeconds, versionInfo } from './common.js';

export const MAVEN_CENTRAL = 'https://repo1.maven.org/maven2';

function coordinates(name) {
  const parts = String(name).split(':');
  if (parts.length !== 2 || !text(parts[0]) || !text(parts[1])) throw parseError('package is not a groupId:artifactId coordinate');
  return { group: parts[0], artifact: parts[1] };
}

function readXml(body) {
  try {
    return parseXml(body.text);
  } catch {
    throw parseError('response was not valid XML');
  }
}

function latestOf(metadata) {
  const versioning = child(metadata, 'versioning');
  const listed = children(child(versioning, 'versions'), 'version')
    .map((v) => text(v.text))
    .filter(Boolean);
  return childText(versioning, 'release') ?? childText(versioning, 'latest') ?? listed.at(-1) ?? null;
}

function relocationOf(pom, { group, artifact }, version) {
  const relocation = child(child(pom, 'distributionManagement'), 'relocation');
  if (!relocation) return null;
  const message = childText(relocation, 'message');
  if (message) return message;
  const g = childText(relocation, 'groupId') ?? group;
  const a = childText(relocation, 'artifactId') ?? artifact;
  const v = childText(relocation, 'version') ?? version;
  return `Relocated to ${g}:${a}:${v}`;
}

function licenseOf(pom) {
  const names = children(child(pom, 'licenses'), 'license')
    .map((l) => childText(l, 'name'))
    .filter(Boolean);
  return names.length ? names.join(' OR ') : null;
}

export async function lookup(http, name, versions) {
  const coords = coordinates(name);
  const base = `${MAVEN_CENTRAL}/${coords.group.split('.').map(seg).join('/')}/${seg(coords.artifact)}`;
  const metadata = readXml(await http.getText(`${base}/maven-metadata.xml`));
  const out = [];
  for (const v of versions) {
    let body;
    try {
      body = await http.getText(`${base}/${seg(v)}/${seg(`${coords.artifact}-${v}`)}.pom`);
    } catch (err) {
      if (err?.status === 404) continue;
      throw err;
    }
    const pom = readXml(body);
    out.push(
      versionInfo(v, {
        license: licenseOf(pom),
        deprecationMsg: relocationOf(pom, coords, v),
        publishedAt: toSeconds(body.headers?.['last-modified']),
      }),
    );
  }
  return { latestVersion: latestOf(metadata), versions: out };
}
