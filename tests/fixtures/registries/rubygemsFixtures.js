// Recorded rubygems.org and OSV.dev responses for the RubyGems lookups
// (RUBY-009). Trimmed to the fields the clients read; shapes match the live
// APIs:
// - GET /api/v1/versions/{gem}.json is an array, newest first, one element per
//   (number, platform). Yanked versions are not in it.
// - GET /api/v2/rubygems/{gem}/versions/{version}.json answers 404 for a
//   yanked version (rest-client 1.6.13 does, for example) and the version's
//   record otherwise.
// - A gem rubygems.org does not have answers 404 on the versions list.
// Serve them with fakeRegistryFetch({ responses: RUBYGEMS_RESPONSES }).

export const RUBYGEMS_PACKAGES = [
  { ecosystem: 'rubygems', package: 'rake', version: '13.1.0' },
  { ecosystem: 'rubygems', package: 'nokogiri', version: '1.15.5' },
  { ecosystem: 'rubygems', package: 'racc', version: '1.7.3' },
  { ecosystem: 'rubygems', package: 'rest-client', version: '1.6.13' }, // yanked
  { ecosystem: 'rubygems', package: 'bcrypt', version: '3.1.19' }, // only on the version endpoint
  { ecosystem: 'rubygems', package: 'private_gem', version: '1.0.0' }, // not on rubygems.org
];

const V1 = 'https://rubygems.org/api/v1/versions';
const V2 = 'https://rubygems.org/api/v2/rubygems';

export const RUBYGEMS_RESPONSES = {
  [`${V1}/rake.json`]: {
    json: [
      { number: '13.2.1', platform: 'ruby', prerelease: false, licenses: ['MIT'], created_at: '2024-04-05T22:39:38.155Z' },
      { number: '13.1.0', platform: 'ruby', prerelease: false, licenses: ['MIT'], created_at: '2023-10-30T01:41:43.006Z' },
      { number: '13.0.6', platform: 'ruby', prerelease: false, licenses: ['MIT'], created_at: '2021-07-09T01:39:21.537Z' },
    ],
  },
  // A prerelease on top (skipped for latest) and platform variants of a
  // version; the plain `ruby` platform is read first.
  [`${V1}/nokogiri.json`]: {
    json: [
      { number: '1.17.0.rc1', platform: 'ruby', prerelease: true, licenses: ['MIT'], created_at: '2024-11-20T00:00:00.000Z' },
      { number: '1.16.7', platform: 'x86_64-linux', prerelease: false, licenses: ['MIT'], created_at: '2024-07-27T17:30:00.000Z' },
      { number: '1.16.7', platform: 'ruby', prerelease: false, licenses: ['MIT'], created_at: '2024-07-27T17:29:00.000Z' },
      { number: '1.15.5', platform: 'arm64-darwin', prerelease: false, licenses: [], created_at: '2023-11-17T17:21:00.000Z' },
      { number: '1.15.5', platform: 'ruby', prerelease: false, licenses: ['MIT'], created_at: '2023-11-17T17:20:01.123Z' },
    ],
  },
  // Two licences.
  [`${V1}/racc.json`]: {
    json: [{ number: '1.7.3', platform: 'ruby', prerelease: false, licenses: ['Ruby', 'BSD-2-Clause'], created_at: '2023-11-02T06:00:00.000Z' }],
  },
  // 1.6.13 was yanked: missing from the list, 404 on the version endpoint.
  [`${V1}/rest-client.json`]: {
    json: [
      { number: '2.1.0', platform: 'x86-mswin32', prerelease: false, licenses: ['MIT'], created_at: '2019-08-22T01:07:47.061Z' },
      { number: '2.1.0', platform: 'ruby', prerelease: false, licenses: ['MIT'], created_at: '2019-08-21T20:51:58.000Z' },
      { number: '1.6.14', platform: 'ruby', prerelease: false, licenses: ['MIT'], created_at: '2019-08-21T00:00:00.000Z' },
    ],
  },
  // A list without the locked version, which the version endpoint still has.
  [`${V1}/bcrypt.json`]: {
    json: [{ number: '3.1.20', platform: 'ruby', prerelease: false, licenses: ['MIT'], created_at: '2023-11-18T00:00:00.000Z' }],
  },
  [`${V2}/bcrypt/versions/3.1.19.json`]: {
    json: { name: 'bcrypt', number: '3.1.19', platform: 'ruby', prerelease: false, yanked: false, licenses: ['MIT'], created_at: '2023-05-18T08:00:00.000Z' },
  },
  // private_gem: nothing here, so every rubygems.org URL for it answers 404.
};

// ---- OSV.dev ----------------------------------------------------------------

export const OSV_NOKOGIRI_ADVISORY = {
  id: 'GHSA-xc9x-jj77-9p9j',
  summary: 'Use-after-free in libxml2 via Nokogiri::XML::Reader',
  published: '2024-05-13T00:00:00Z',
  severity: [{ type: 'CVSS_V3', score: 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:N/I:N/A:L' }],
  affected: [
    {
      package: { ecosystem: 'RubyGems', name: 'nokogiri' },
      ranges: [{ type: 'ECOSYSTEM', events: [{ introduced: '0' }, { fixed: '1.16.5' }] }],
    },
  ],
};

/**
 * OSV.dev answers for the stage test: querybatch gives nokogiri one advisory
 * and nothing for the rest; the advisory's details come from /v1/vulns.
 * Only queries with ecosystem RubyGems get an answer.
 */
export function osvRubyGemsResponse(body) {
  return {
    results: body.queries.map((q) =>
      q.package.ecosystem === 'RubyGems' && q.package.name === 'nokogiri' ? { vulns: [{ id: OSV_NOKOGIRI_ADVISORY.id }] } : {},
    ),
  };
}
