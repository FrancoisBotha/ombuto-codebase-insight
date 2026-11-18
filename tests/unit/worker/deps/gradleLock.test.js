// gradle.lockfile parser (DEPHL-002, FR-049): `group:artifact:version=configs`
// lines, dev when every configuration is a test one, direct from build.gradle.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { parseGradleLock } from '../../../../src/worker/deps/lockfiles/gradleLock.js';

const FIX = path.resolve(__dirname, '../../../fixtures/lockfiles/gradle');
const read = (name) => fs.readFileSync(path.join(FIX, name), 'utf8');
const rows = (entries) => entries.map((e) => [e.package, e.version, e.isDirect, e.isDev]);

describe('parseGradleLock', () => {
  it('reads the fixture, marking direct dependencies from build.gradle and test-only ones dev', () => {
    const entries = parseGradleLock(read('gradle.lockfile'), { path: 'gradle.lockfile', manifestText: read('build.gradle') });
    expect(rows(entries)).toEqual([
      ['com.fasterxml.jackson.core:jackson-annotations', '2.15.3', false, false],
      ['com.fasterxml.jackson.core:jackson-core', '2.15.3', false, false],
      ['com.fasterxml.jackson.core:jackson-databind', '2.15.3', true, false],
      ['com.google.guava:guava', '32.1.3-jre', true, false],
      ['junit:junit', '4.13.2', true, true],
      ['org.hamcrest:hamcrest-core', '1.3', false, true],
      ['org.slf4j:slf4j-api', '2.0.9', true, false],
    ]);
  });

  it('marks nothing direct without a build.gradle', () => {
    const entries = parseGradleLock(read('gradle.lockfile'), { path: 'gradle.lockfile', manifestText: null });
    expect(entries).toHaveLength(7);
    expect(entries.some((e) => e.isDirect)).toBe(false);
  });

  it('treats androidTest and integrationTest configurations as dev', () => {
    const lock = [
      'androidx.test:runner:1.5.2=debugAndroidTestRuntimeClasspath',
      'org.testcontainers:postgresql:1.19.3=integrationTestRuntimeClasspath',
      'com.squareup.okhttp3:okhttp:4.12.0=releaseRuntimeClasspath',
    ].join('\r\n');
    expect(rows(parseGradleLock(lock, { path: 'app/gradle.lockfile' }))).toEqual([
      ['androidx.test:runner', '1.5.2', false, true],
      ['com.squareup.okhttp3:okhttp', '4.12.0', false, false],
      ['org.testcontainers:postgresql', '1.19.3', false, true],
    ]);
  });

  it('throws on a malformed lockfile', () => {
    expect(() => parseGradleLock('com.google.guava:guava=compileClasspath\n', { path: 'gradle.lockfile' })).toThrow(/gradle\.lockfile/);
    expect(() => parseGradleLock('<html>not a lockfile</html>\n', { path: 'gradle.lockfile' })).toThrow();
  });
});
