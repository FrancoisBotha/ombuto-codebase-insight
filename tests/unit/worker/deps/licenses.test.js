// DEPHL-006 (epic 8 FR-052): metric_dependency.license_flag follows the rule
// list committed in src/worker/deps/licenses.js (ok / copyleft / unknown /
// none), covering SPDX expressions and a licence change between the used and
// the latest version.
import { describe, it, expect } from 'vitest';
import {
  LICENSE_FLAG_RULES,
  LICENSE_FLAGS,
  classifyLicense,
  licenseFlag,
} from '../../../../src/worker/deps/licenses.js';

describe('LICENSE_FLAG_RULES', () => {
  it('is a frozen, documented rule list whose flags are ok / copyleft / unknown / none', () => {
    expect(Object.isFrozen(LICENSE_FLAG_RULES)).toBe(true);
    expect(LICENSE_FLAGS).toEqual(['ok', 'copyleft', 'unknown', 'none']);
    expect(LICENSE_FLAG_RULES.length).toBeGreaterThanOrEqual(5);
    for (const r of LICENSE_FLAG_RULES) {
      expect(typeof r.id).toBe('string');
      expect(typeof r.description).toBe('string');
      expect(r.description.length).toBeGreaterThan(10);
    }
    const ids = LICENSE_FLAG_RULES.map((r) => r.id);
    expect(ids).toEqual(expect.arrayContaining(['none', 'copyleft', 'ok', 'unknown', 'spdx-and', 'spdx-or', 'licence-change']));
  });
});

describe('classifyLicense', () => {
  it('none: nothing declared', () => {
    for (const l of [null, undefined, '', '   ', 'NONE', 'UNLICENSED']) expect(classifyLicense(l), String(l)).toBe('none');
  });

  it('ok: permissive SPDX ids and common registry spellings', () => {
    for (const l of ['MIT', 'mit', 'Apache-2.0', 'BSD-3-Clause', 'ISC', '0BSD', 'CC0-1.0', 'MIT License', 'Apache Software License', 'BSD']) {
      expect(classifyLicense(l), l).toBe('ok');
    }
  });

  it('copyleft: GPL family incl. -only / -or-later / +, LGPL, AGPL, MPL, EPL', () => {
    for (const l of ['GPL-3.0', 'GPL-2.0-only', 'GPL-3.0-or-later', 'LGPL-2.1+', 'AGPL-3.0-only', 'MPL-2.0', 'EPL-2.0', 'GPLv3']) {
      expect(classifyLicense(l), l).toBe('copyleft');
    }
  });

  it('unknown: unrecognised ids, LicenseRef, NOASSERTION, SEE LICENSE IN, malformed expressions', () => {
    for (const l of ['LicenseRef-Proprietary', 'NOASSERTION', 'SEE LICENSE IN LICENSE.txt', 'Weird-License-1.0', '(MIT AND', 'MIT OR OR Apache-2.0']) {
      expect(classifyLicense(l), l).toBe('unknown');
    }
  });

  it('SPDX expressions: OR takes the most permissive choice, AND the most restrictive, WITH the licence', () => {
    expect(classifyLicense('MIT OR Apache-2.0')).toBe('ok');
    expect(classifyLicense('(MIT OR GPL-3.0-only)')).toBe('ok');
    expect(classifyLicense('GPL-3.0 OR LicenseRef-Custom')).toBe('copyleft');
    expect(classifyLicense('MIT AND GPL-2.0-only')).toBe('copyleft');
    expect(classifyLicense('MIT AND LicenseRef-Custom')).toBe('unknown');
    expect(classifyLicense('(MIT OR Apache-2.0) AND BSD-3-Clause')).toBe('ok');
    expect(classifyLicense('GPL-2.0-only WITH Classpath-exception-2.0')).toBe('copyleft');
    expect(classifyLicense('MIT/Apache-2.0')).toBe('ok'); // crates.io legacy form
    expect(classifyLicense('mit or apache-2.0')).toBe('ok');
  });
});

describe('licenseFlag (used vs latest version)', () => {
  it('is the used licence class when the latest version has the same licence or none declared', () => {
    expect(licenseFlag('MIT', 'MIT')).toBe('ok');
    expect(licenseFlag('MIT', null)).toBe('ok');
    expect(licenseFlag('GPL-3.0', undefined)).toBe('copyleft');
    expect(licenseFlag(null, 'MIT')).toBe('none');
  });

  it('a licence change to a more restrictive or unknown licence in the latest version flags the dependency', () => {
    expect(licenseFlag('MIT', 'AGPL-3.0-only')).toBe('copyleft');
    expect(licenseFlag('Apache-2.0', 'LicenseRef-BUSL-1.1')).toBe('unknown');
    expect(licenseFlag('MIT', 'Apache-2.0')).toBe('ok'); // changed, but still permissive
    expect(licenseFlag('GPL-3.0', 'MIT')).toBe('copyleft'); // used version is still copyleft
  });
});
