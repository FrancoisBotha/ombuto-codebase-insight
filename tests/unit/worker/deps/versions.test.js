// DEPHL-006 (epic 8 FR-052): ecosystem-aware version parsing for
// metric_dependency.is_outdated / major_behind and for matching OSV affected
// ranges. Semver (npm, crates, NuGet), PEP 440 (PyPI), Maven and Go
// (including pseudo-versions). Versions that cannot be compared give
// major_behind 0.
import { describe, it, expect } from 'vitest';
import {
  compareVersions,
  parseVersion,
  majorBehind,
  isOutdated,
  isAffected,
} from '../../../../src/worker/deps/versions.js';

const sign = (n) => (n === null ? null : Math.sign(n));

describe('compareVersions', () => {
  it('semver (npm, crates): numeric parts, pre-releases before the release, build metadata ignored', () => {
    expect(sign(compareVersions('npm', '1.2.3', '1.10.0'))).toBe(-1);
    expect(sign(compareVersions('npm', '2.0.0-rc.1', '2.0.0'))).toBe(-1);
    expect(sign(compareVersions('npm', '2.0.0-alpha.2', '2.0.0-alpha.10'))).toBe(-1);
    expect(sign(compareVersions('npm', '2.0.0-alpha', '2.0.0-alpha.1'))).toBe(-1);
    expect(sign(compareVersions('npm', '2.0.0-1', '2.0.0-alpha'))).toBe(-1);
    expect(sign(compareVersions('npm', 'v1.0.0+build.5', '1.0.0'))).toBe(0);
    expect(sign(compareVersions('crates', '0.9.9', '0.10.0'))).toBe(-1);
  });

  it('NuGet: four-part versions and case-insensitive pre-release labels', () => {
    expect(sign(compareVersions('nuget', '4.0.0.1', '4.0.0.2'))).toBe(-1);
    expect(sign(compareVersions('nuget', '1.0.0-BETA', '1.0.0-beta'))).toBe(0);
    expect(sign(compareVersions('nuget', '13.0.1', '13.0.3'))).toBe(-1);
  });

  it('PEP 440 (PyPI): dev < pre < release < post, epochs, alternative spellings, trailing zeros', () => {
    const ordered = ['1.0.dev1', '1.0a1', '1.0b2', '1.0rc1', '1.0', '1.0.post1', '1.1'];
    for (let i = 0; i < ordered.length - 1; i++) {
      expect(sign(compareVersions('pypi', ordered[i], ordered[i + 1])), `${ordered[i]} < ${ordered[i + 1]}`).toBe(-1);
    }
    expect(sign(compareVersions('pypi', '1.0', '1.0.0'))).toBe(0);
    expect(sign(compareVersions('pypi', '1.0alpha1', '1.0a1'))).toBe(0);
    expect(sign(compareVersions('pypi', '1.0-1', '1.0.post1'))).toBe(0);
    expect(sign(compareVersions('pypi', '2.0', '1!0.5'))).toBe(-1);
    expect(sign(compareVersions('pypi', '2.28.0', '2.31.0'))).toBe(-1);
  });

  it('Maven: qualifiers alpha < beta < milestone < rc < snapshot < release < sp, Final = release', () => {
    const ordered = ['1.0-alpha-1', '1.0-beta', '1.0-M2', '1.0-RC1', '1.0-SNAPSHOT', '1.0', '1.0-sp1'];
    for (let i = 0; i < ordered.length - 1; i++) {
      expect(sign(compareVersions('maven', ordered[i], ordered[i + 1])), `${ordered[i]} < ${ordered[i + 1]}`).toBe(-1);
    }
    expect(sign(compareVersions('maven', '5.3.0.Final', '5.3.0'))).toBe(0);
    expect(sign(compareVersions('maven', '31.1-jre', '32.1.3-jre'))).toBe(-1);
    expect(sign(compareVersions('maven', '1.0', '1.0.0'))).toBe(0);
  });

  it('Go: v prefix, +incompatible, and pseudo-versions order before the tagged release they precede', () => {
    expect(sign(compareVersions('go', 'v1.2.3', 'v1.10.0'))).toBe(-1);
    expect(sign(compareVersions('go', 'v2.0.0+incompatible', 'v2.0.0'))).toBe(0);
    // vX.0.0-timestamp-hash: before any tag
    expect(sign(compareVersions('go', 'v0.0.0-20200101120000-abcdefabcdef', 'v0.1.0'))).toBe(-1);
    // vX.Y.(Z+1)-0.timestamp-hash: after vX.Y.Z, before vX.Y.(Z+1)
    expect(sign(compareVersions('go', 'v1.2.3', 'v1.2.4-0.20210101000000-abcdefabcdef'))).toBe(-1);
    expect(sign(compareVersions('go', 'v1.2.4-0.20210101000000-abcdefabcdef', 'v1.2.4'))).toBe(-1);
    // two pseudo-versions on the same base order by timestamp
    expect(sign(compareVersions('go', 'v0.0.0-20200101120000-abcdefabcdef', 'v0.0.0-20210101120000-123456123456'))).toBe(-1);
    expect(parseVersion('go', 'v0.0.0-20200101120000-abcdefabcdef')).toMatchObject({ pseudo: true });
    expect(parseVersion('go', 'v1.2.3')).toMatchObject({ pseudo: false });
  });

  it('returns null when either version cannot be parsed for the ecosystem', () => {
    expect(compareVersions('npm', 'git+https://github.com/x/y.git', '1.0.0')).toBeNull();
    expect(compareVersions('npm', '1.0.0', 'latest')).toBeNull();
    expect(compareVersions('maven', '${project.version}', '1.0')).toBeNull();
    expect(compareVersions('pypi', 'not a version', '1.0')).toBeNull();
    expect(compareVersions('unknown-eco', '1.0.0', '2.0.0')).toBeNull();
  });
});

describe('majorBehind / isOutdated', () => {
  it('counts major versions between used and latest per ecosystem', () => {
    expect(majorBehind('npm', '1.4.0', '3.0.1')).toBe(2);
    expect(majorBehind('npm', '3.0.0', '3.9.0')).toBe(0);
    expect(majorBehind('pypi', '1.26.4', '2.1.0')).toBe(1);
    expect(majorBehind('maven', '4.13.2', '5.10.1')).toBe(1);
    expect(majorBehind('go', 'v0.0.0-20200101120000-abcdefabcdef', 'v1.3.0')).toBe(1);
    expect(majorBehind('nuget', '11.0.2', '13.0.3')).toBe(2);
  });

  it('is 0 when versions are not comparable, or used is not behind', () => {
    expect(majorBehind('npm', 'github:user/repo#abc', '3.0.0')).toBe(0);
    expect(majorBehind('npm', '3.0.0', 'nonsense')).toBe(0);
    expect(majorBehind('npm', '4.0.0', '3.0.0')).toBe(0);
    expect(majorBehind('pypi', '1!1.0', '2.0')).toBe(0);
  });

  it('isOutdated is 1 when latest is newer, 0 when equal, newer or not comparable', () => {
    expect(isOutdated('npm', '1.0.0', '1.0.1')).toBe(1);
    expect(isOutdated('npm', '1.0.1', '1.0.1')).toBe(0);
    expect(isOutdated('npm', 'file:../x', '1.0.1')).toBe(0);
    expect(isOutdated('pypi', '2.0', '2.0.0')).toBe(0);
  });
});

describe('isAffected (OSV affected ranges)', () => {
  const ranges = (type, events) => [{ ranges: [{ type, events }] }];

  it('introduced / fixed ranges, ecosystem-aware', () => {
    const a = ranges('ECOSYSTEM', [{ introduced: '2.3.0' }, { fixed: '2.31.0' }]);
    expect(isAffected('pypi', '2.28.0', a)).toBe(true);
    expect(isAffected('pypi', '2.31.0', a)).toBe(false);
    expect(isAffected('pypi', '2.2', a)).toBe(false);
  });

  it('introduced 0, last_affected, several intervals in one range and explicit version lists', () => {
    expect(isAffected('npm', '0.1.0', ranges('SEMVER', [{ introduced: '0' }, { fixed: '1.0.0' }]))).toBe(true);
    expect(isAffected('npm', '1.2.0', ranges('SEMVER', [{ introduced: '1.0.0' }, { last_affected: '1.2.0' }]))).toBe(true);
    expect(isAffected('npm', '1.2.1', ranges('SEMVER', [{ introduced: '1.0.0' }, { last_affected: '1.2.0' }]))).toBe(false);
    const two = ranges('SEMVER', [{ introduced: '1.0.0' }, { fixed: '1.1.0' }, { introduced: '2.0.0' }, { fixed: '2.0.5' }]);
    expect(isAffected('npm', '1.5.0', two)).toBe(false);
    expect(isAffected('npm', '2.0.4', two)).toBe(true);
    expect(isAffected('maven', '2.14.0', [{ versions: ['2.14.0', '2.14.1'] }])).toBe(true);
    expect(isAffected('go', 'v1.2.3', ranges('SEMVER', [{ introduced: '0' }, { fixed: '1.2.4' }]))).toBe(true);
  });

  it('returns null when no range can be evaluated (GIT ranges only, unparsable bounds)', () => {
    expect(isAffected('npm', '1.0.0', ranges('GIT', [{ introduced: 'abc' }]))).toBeNull();
    expect(isAffected('npm', '1.0.0', [])).toBeNull();
    expect(isAffected('npm', 'weird', ranges('SEMVER', [{ introduced: '0' }]))).toBeNull();
  });
});
