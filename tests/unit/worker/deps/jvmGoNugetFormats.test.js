// DEPHL-002 formats through the default registry and the unchanged
// deps_secrets stage: go.sum, packages.lock.json, gradle.lockfile and pom.xml
// land in raw_lockfile / raw_lockfile_entry with ecosystem go | nuget | maven.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { runDepsSecrets } from '../../../../src/worker/stages/depsSecrets.js';
import { LOCKFILE_FORMATS, defaultLockfileRegistry } from '../../../../src/worker/deps/lockfiles/index.js';
import { makeTempDb, seedCommit, fakeBlobSha, COMMIT_A } from '../../main/queries/seedInsightDb.js';

const FIX = path.resolve(__dirname, '../../../fixtures/lockfiles');
const read = (rel) => fs.readFileSync(path.join(FIX, rel), 'utf8');

describe('DEPHL-002 lockfile formats', () => {
  let t;
  let db;

  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    t.cleanup();
  });

  const shaOf = (p) => fakeBlobSha(`${COMMIT_A}:${p}`);
  const entries = (blobSha) =>
    db
      .prepare('SELECT package, version, is_direct, is_dev FROM raw_lockfile_entry WHERE blob_sha = ? ORDER BY package, version')
      .all(blobSha)
      .map((r) => [r.package, r.version, r.is_direct, r.is_dev]);

  it('registers go.sum, nuget-lock, gradle and maven in the format registry', () => {
    const byFormat = Object.fromEntries(LOCKFILE_FORMATS.map((f) => [f.format, f]));
    expect(byFormat['go.sum']).toMatchObject({ ecosystem: 'go', manifest: 'go.mod' });
    expect(byFormat['nuget-lock']).toMatchObject({ ecosystem: 'nuget' });
    expect(byFormat.gradle).toMatchObject({ ecosystem: 'maven', manifest: 'build.gradle' });
    expect(byFormat.maven).toMatchObject({ ecosystem: 'maven' });

    expect(defaultLockfileRegistry.formatForPath('svc/go.sum').format).toBe('go.sum');
    expect(defaultLockfileRegistry.formatForPath('src/App/packages.lock.json').format).toBe('nuget-lock');
    expect(defaultLockfileRegistry.formatForPath('app/gradle.lockfile').format).toBe('gradle');
    expect(defaultLockfileRegistry.formatForPath('core/pom.xml').format).toBe('maven');
    expect(defaultLockfileRegistry.formatForPath('go.mod')).toBeNull();
    expect(defaultLockfileRegistry.formatForPath('build.gradle')).toBeNull();
    expect(defaultLockfileRegistry.formatForPath('settings-gradle.lockfile')).toBeNull();
  });

  it('detects and parses the four formats into raw_lockfile and raw_lockfile_entry', () => {
    seedCommit(db, {
      commitSha: COMMIT_A,
      files: [
        { path: 'svc/go.mod', content: read('go/go.mod') },
        { path: 'svc/go.sum', content: read('go/go.sum') },
        { path: 'dotnet/Demo/packages.lock.json', content: read('nuget/packages.lock.json') },
        { path: 'android/build.gradle', content: read('gradle/build.gradle') },
        { path: 'android/gradle.lockfile', content: read('gradle/gradle.lockfile') },
        { path: 'java/pom.xml', content: read('maven/pom.xml') },
        // Build output is someone else's pom.
        { path: 'java/target/classes/META-INF/maven/x/pom.xml', content: '<project>broken' },
      ],
      runStatus: null,
    });
    const ctx = { db, commitSha: COMMIT_A, isExcluded: () => false, progress: () => {} };
    const result = db.transaction(() => runDepsSecrets(ctx))();
    expect(result.warning ?? null).toBeNull();

    expect(db.prepare('SELECT blob_sha, ecosystem, format FROM raw_lockfile ORDER BY format').all()).toEqual([
      { blob_sha: shaOf('svc/go.sum'), ecosystem: 'go', format: 'go.sum' },
      { blob_sha: shaOf('android/gradle.lockfile'), ecosystem: 'maven', format: 'gradle' },
      { blob_sha: shaOf('java/pom.xml'), ecosystem: 'maven', format: 'maven' },
      { blob_sha: shaOf('dotnet/Demo/packages.lock.json'), ecosystem: 'nuget', format: 'nuget-lock' },
    ]);

    const go = entries(shaOf('svc/go.sum'));
    expect(go).toHaveLength(7);
    expect(go.find((r) => r[0] === 'github.com/pkg/errors')).toEqual(['github.com/pkg/errors', 'v0.9.1', 1, 0]);
    expect(go.find((r) => r[0] === 'gopkg.in/yaml.v3')).toEqual(['gopkg.in/yaml.v3', 'v3.0.1', 0, 0]);

    const nuget = entries(shaOf('dotnet/Demo/packages.lock.json'));
    expect(nuget.find((r) => r[0] === 'Newtonsoft.Json')).toEqual(['Newtonsoft.Json', '13.0.3', 1, 0]);
    expect(nuget.some((r) => r[0] === 'Demo.Core')).toBe(false);

    const gradle = entries(shaOf('android/gradle.lockfile'));
    expect(gradle.find((r) => r[0] === 'junit:junit')).toEqual(['junit:junit', '4.13.2', 1, 1]);
    expect(gradle.find((r) => r[0] === 'org.hamcrest:hamcrest-core')).toEqual(['org.hamcrest:hamcrest-core', '1.3', 0, 1]);

    const maven = entries(shaOf('java/pom.xml'));
    expect(maven).toHaveLength(6);
    expect(maven.find((r) => r[0] === 'com.google.guava:guava')).toEqual(['com.google.guava:guava', '32.1.3-jre', 1, 0]);
    expect(console.warn).toHaveBeenCalledWith(expect.stringMatching(/maven.*java\/pom\.xml.*\b3\b/));
  });
});
