// Mocked registry responses for the DEPHL-005 registry client tests
// (tests/unit/worker/deps/registryClients.test.js, registryLookups.test.js and
// the NFR-013 payload test in osvClient.test.js). Shapes follow each
// registry's public API; values are trimmed to what the clients read.
//
// Every registry has one package with a deprecated (or yanked / relocated)
// version and one with a missing licence. No network access.
import { vi } from 'vitest';

/** Packages as the stage hands them over, with local fields that must never be sent. */
export const REGISTRY_PACKAGES = [
  { ecosystem: 'npm', package: 'lodash', version: '4.17.20', lockfilePath: 'web/package-lock.json', blobSha: 'f'.repeat(40) },
  { ecosystem: 'npm', package: 'left-pad', version: '1.3.0', repoPath: 'C:/secret/repo' },
  { ecosystem: 'npm', package: '@acme/untitled', version: '0.1.0', isDirect: true },
  { ecosystem: 'pypi', package: 'requests', version: '2.28.0' },
  { ecosystem: 'pypi', package: 'oldlib', version: '1.0.0' },
  { ecosystem: 'maven', package: 'com.google.guava:guava', version: '31.1-jre' },
  { ecosystem: 'maven', package: 'org.example:legacy', version: '1.0' },
  { ecosystem: 'nuget', package: 'Newtonsoft.Json', version: '13.0.1' },
  { ecosystem: 'nuget', package: 'Old.Package', version: '1.0.0' },
  { ecosystem: 'go', package: 'github.com/pkg/errors', version: 'v0.9.1' },
  { ecosystem: 'go', package: 'github.com/BurntSushi/toml', version: 'v1.3.2' },
  { ecosystem: 'crates', package: 'serde', version: '1.0.193' },
  { ecosystem: 'crates', package: 'failure', version: '0.1.1' },
];

const NUGET_REG = 'https://api.nuget.org/v3/registration5-gz-semver2';
const nugetLeaf = (id, version, entry = {}) => ({
  '@id': `${NUGET_REG}/${id.toLowerCase()}/${version}.json`,
  catalogEntry: { id, version, listed: true, published: '2021-03-22T20:00:00+00:00', ...entry },
});

/** url → { json } | { text, headers } | { status } */
export const REGISTRY_RESPONSES = {
  // ---- npm -----------------------------------------------------------------
  'https://registry.npmjs.org/lodash': {
    json: {
      name: 'lodash',
      'dist-tags': { latest: '4.17.21' },
      versions: { '4.17.20': { version: '4.17.20', license: 'MIT' }, '4.17.21': { version: '4.17.21', license: 'MIT' } },
      time: { '4.17.20': '2020-08-13T16:53:54.152Z', '4.17.21': '2021-02-20T15:42:16.891Z' },
    },
  },
  'https://registry.npmjs.org/left-pad': {
    json: {
      name: 'left-pad',
      'dist-tags': { latest: '1.3.0' },
      versions: { '1.3.0': { version: '1.3.0', license: { type: 'WTFPL' }, deprecated: 'use String.prototype.padStart()' } },
      time: { '1.3.0': '2018-04-09T01:49:24.346Z' },
    },
  },
  'https://registry.npmjs.org/@acme%2Funtitled': {
    json: {
      name: '@acme/untitled',
      'dist-tags': { latest: '0.2.0' },
      versions: { '0.1.0': { version: '0.1.0' }, '0.2.0': { version: '0.2.0' } },
      time: { '0.1.0': '2024-01-02T03:04:05.000Z' },
    },
  },

  // ---- PyPI ----------------------------------------------------------------
  'https://pypi.org/pypi/requests/json': { json: { info: { name: 'requests', version: '2.32.3' } } },
  'https://pypi.org/pypi/requests/2.28.0/json': {
    json: {
      info: {
        name: 'requests',
        version: '2.28.0',
        license: 'Apache 2.0',
        license_expression: null,
        classifiers: ['License :: OSI Approved :: Apache Software License', 'Programming Language :: Python :: 3'],
        yanked: false,
        yanked_reason: null,
      },
      urls: [{ upload_time_iso_8601: '2022-06-09T14:44:44.000000Z' }, { upload_time_iso_8601: '2022-06-09T14:44:42.000000Z' }],
    },
  },
  'https://pypi.org/pypi/oldlib/json': { json: { info: { name: 'oldlib', version: '1.0.1' } } },
  'https://pypi.org/pypi/oldlib/1.0.0/json': {
    json: {
      info: {
        name: 'oldlib',
        version: '1.0.0',
        license: '',
        license_expression: null,
        classifiers: ['Development Status :: 4 - Beta'],
        yanked: true,
        yanked_reason: 'Broken wheel',
      },
      urls: [{ upload_time_iso_8601: '2019-01-01T00:00:00.000000Z' }],
    },
  },

  // ---- Maven Central -------------------------------------------------------
  'https://repo1.maven.org/maven2/com/google/guava/guava/maven-metadata.xml': {
    text: `<?xml version="1.0" encoding="UTF-8"?>
<metadata>
  <groupId>com.google.guava</groupId>
  <artifactId>guava</artifactId>
  <versioning>
    <latest>33.0.0-jre</latest>
    <release>33.0.0-jre</release>
    <versions><version>31.1-jre</version><version>33.0.0-jre</version></versions>
  </versioning>
</metadata>`,
  },
  'https://repo1.maven.org/maven2/com/google/guava/guava/31.1-jre/guava-31.1-jre.pom': {
    headers: { 'last-modified': 'Mon, 28 Feb 2022 21:10:00 GMT' },
    text: `<?xml version="1.0" encoding="UTF-8"?>
<project xmlns="http://maven.apache.org/POM/4.0.0">
  <modelVersion>4.0.0</modelVersion>
  <groupId>com.google.guava</groupId>
  <artifactId>guava</artifactId>
  <version>31.1-jre</version>
  <licenses>
    <license>
      <name>Apache License, Version 2.0</name>
      <url>http://www.apache.org/licenses/LICENSE-2.0.txt</url>
    </license>
  </licenses>
</project>`,
  },
  'https://repo1.maven.org/maven2/org/example/legacy/maven-metadata.xml': {
    text: `<metadata><groupId>org.example</groupId><artifactId>legacy</artifactId>
<versioning><release>1.0</release><versions><version>1.0</version></versions></versioning></metadata>`,
  },
  'https://repo1.maven.org/maven2/org/example/legacy/1.0/legacy-1.0.pom': {
    text: `<project>
  <groupId>org.example</groupId>
  <artifactId>legacy</artifactId>
  <version>1.0</version>
  <distributionManagement>
    <relocation>
      <groupId>org.example</groupId>
      <artifactId>modern</artifactId>
      <version>2.0</version>
      <message>Moved to org.example:modern</message>
    </relocation>
  </distributionManagement>
</project>`,
  },

  // ---- NuGet ---------------------------------------------------------------
  [`${NUGET_REG}/newtonsoft.json/index.json`]: {
    json: {
      count: 1,
      items: [
        {
          '@id': `${NUGET_REG}/newtonsoft.json/index.json#page/13.0.1/13.0.4-beta1`,
          lower: '13.0.1',
          upper: '13.0.4-beta1',
          items: [
            nugetLeaf('Newtonsoft.Json', '13.0.1', { licenseExpression: 'MIT', published: '2021-03-22T20:00:00+00:00' }),
            nugetLeaf('Newtonsoft.Json', '13.0.3', { licenseExpression: 'MIT', published: '2023-03-08T07:00:00+00:00' }),
            nugetLeaf('Newtonsoft.Json', '13.0.4-beta1', { licenseExpression: 'MIT', published: '2024-01-01T00:00:00+00:00' }),
          ],
        },
      ],
    },
  },
  [`${NUGET_REG}/old.package/index.json`]: {
    json: {
      count: 1,
      items: [{ '@id': `${NUGET_REG}/old.package/page/1.0.0/1.1.0.json`, lower: '1.0.0', upper: '1.1.0' }],
    },
  },
  [`${NUGET_REG}/old.package/page/1.0.0/1.1.0.json`]: {
    json: {
      lower: '1.0.0',
      upper: '1.1.0',
      items: [
        nugetLeaf('Old.Package', '1.0.0', {
          licenseExpression: '',
          licenseUrl: 'https://example.com/old-package/license.html',
          published: '2015-06-01T10:00:00+00:00',
          deprecation: { reasons: ['Legacy'], message: 'Use New.Package instead' },
        }),
        // Unlisted: NuGet marks it with a 1900 publish date.
        nugetLeaf('Old.Package', '1.1.0', { published: '1900-01-01T00:00:00+00:00', listed: false }),
      ],
    },
  },

  // ---- Go module proxy -----------------------------------------------------
  'https://proxy.golang.org/github.com/pkg/errors/@latest': { json: { Version: 'v0.9.1', Time: '2020-01-14T19:47:44Z' } },
  'https://proxy.golang.org/github.com/pkg/errors/@v/v0.9.1.mod': {
    text: '// Deprecated: use the standard library errors package.\nmodule github.com/pkg/errors\n',
  },
  // v0.9.1 is the latest, so its publish date comes from @latest (no .info request).
  'https://proxy.golang.org/github.com/!burnt!sushi/toml/@latest': { json: { Version: 'v1.4.0', Time: '2024-06-12T00:00:00Z' } },
  'https://proxy.golang.org/github.com/!burnt!sushi/toml/@v/v1.4.0.mod': { text: 'module github.com/BurntSushi/toml\n\ngo 1.18\n' },
  'https://proxy.golang.org/github.com/!burnt!sushi/toml/@v/v1.3.2.info': { json: { Version: 'v1.3.2', Time: '2023-05-31T00:00:00Z' } },

  // ---- crates.io -----------------------------------------------------------
  'https://crates.io/api/v1/crates/serde': {
    json: {
      crate: { name: 'serde', max_stable_version: '1.0.215', max_version: '1.0.215', newest_version: '1.0.215' },
      versions: [
        { num: '1.0.215', license: 'MIT OR Apache-2.0', yanked: false, created_at: '2024-11-11T00:00:00.000000+00:00' },
        { num: '1.0.193', license: 'MIT OR Apache-2.0', yanked: false, created_at: '2023-11-20T21:43:09.000000+00:00' },
      ],
    },
  },
  'https://crates.io/api/v1/crates/failure': {
    json: {
      crate: { name: 'failure', max_stable_version: '0.1.8', newest_version: '0.1.8' },
      versions: [{ num: '0.1.8', license: 'MIT OR Apache-2.0', yanked: false, created_at: '2020-05-04T00:00:00.000000+00:00' }],
    },
  },
  // Not in the crate's versions list, so the client asks for it on its own.
  'https://crates.io/api/v1/crates/failure/0.1.1': {
    json: { version: { num: '0.1.1', license: null, yanked: true, yank_message: null, created_at: '2017-11-14T00:00:00.000000+00:00' } },
  },
};

/** Every URL the clients should request for REGISTRY_PACKAGES, in no particular order. */
export const EXPECTED_REGISTRY_URLS = Object.keys(REGISTRY_RESPONSES);

/**
 * A stub fetch serving REGISTRY_RESPONSES. Records every call.
 *
 * @param {{fail?: (url: URL) => (Response|Error|'hang'|null|undefined), responses?: object}} [options]
 */
export function fakeRegistryFetch({ fail = () => null, responses = REGISTRY_RESPONSES } = {}) {
  const calls = [];
  const fetch = vi.fn(async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method ?? 'GET', body: init.body ?? null, headers: new Headers(init.headers) });
    const failure = fail(new URL(String(url)));
    if (failure === 'hang') {
      return new Promise((_, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
    }
    if (failure instanceof Error) throw failure;
    if (failure instanceof Response) return failure;
    const r = responses[String(url)];
    if (!r) return new Response('not found', { status: 404, statusText: 'Not Found' });
    if (r.status) return new Response('error', { status: r.status });
    if (r.text !== undefined) return new Response(r.text, { status: 200, headers: r.headers ?? {} });
    return new Response(JSON.stringify(r.json), { status: 200, headers: { 'content-type': 'application/json', ...(r.headers ?? {}) } });
  });
  return { fetch, calls };
}
