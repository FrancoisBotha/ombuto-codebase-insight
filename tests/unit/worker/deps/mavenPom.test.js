// Maven pom.xml parser (DEPHL-002, FR-049): the project's own <dependencies>,
// versions resolved through properties and dependencyManagement in the same
// pom; BOM- or parent-managed entries are skipped and counted in a log line.
import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { parseMavenPom } from '../../../../src/worker/deps/lockfiles/mavenPom.js';

const FIX = path.resolve(__dirname, '../../../fixtures/lockfiles/maven');
const read = (name) => fs.readFileSync(path.join(FIX, name), 'utf8');
const rows = (entries) => entries.map((e) => [e.package, e.version, e.isDirect, e.isDev]);

describe('parseMavenPom', () => {
  it('reads the fixture, resolving same-pom properties and dependencyManagement', () => {
    const log = vi.fn();
    const entries = parseMavenPom(read('pom.xml'), { path: 'service/pom.xml', log });
    expect(rows(entries)).toEqual([
      ['com.example:demo-core', '1.4.0', true, false],
      ['com.fasterxml.jackson.core:jackson-databind', '2.15.3', true, false],
      ['com.google.guava:guava', '32.1.3-jre', true, false],
      ['org.apache.commons:commons-lang3', '3.14.0', true, false],
      ['org.junit.jupiter:junit-jupiter', '5.10.1', true, true],
      ['org.projectlombok:lombok', '1.18.30', true, false],
    ]);
  });

  it('skips entries it cannot resolve (BOM-managed, parent-defined) and logs the count', () => {
    const log = vi.fn();
    parseMavenPom(read('pom.xml'), { path: 'service/pom.xml', log });
    expect(log).toHaveBeenCalledTimes(1);
    const message = log.mock.calls[0][0];
    expect(message).toMatch(/\b3\b/);
    expect(message).toContain('service/pom.xml');
  });

  it('does not log when every version resolves', () => {
    const log = vi.fn();
    const pom = `<project><dependencies><dependency><groupId>g</groupId><artifactId>a</artifactId><version>1.0</version></dependency></dependencies></project>`;
    expect(rows(parseMavenPom(pom, { path: 'pom.xml', log }))).toEqual([['g:a', '1.0', true, false]]);
    expect(log).not.toHaveBeenCalled();
  });

  it('resolves ${project.parent.version} and inherits the version from <parent>', () => {
    const pom = `<project>
      <parent><groupId>com.acme</groupId><artifactId>root</artifactId><version>2.0.1</version></parent>
      <artifactId>child</artifactId>
      <dependencies>
        <dependency><groupId>com.acme</groupId><artifactId>a</artifactId><version>\${project.version}</version></dependency>
        <dependency><groupId>com.acme</groupId><artifactId>b</artifactId><version>\${project.parent.version}</version></dependency>
      </dependencies>
    </project>`;
    expect(rows(parseMavenPom(pom, { path: 'pom.xml', log: () => {} }))).toEqual([
      ['com.acme:a', '2.0.1', true, false],
      ['com.acme:b', '2.0.1', true, false],
    ]);
  });

  it('skips version ranges and self-referencing properties instead of guessing', () => {
    const log = vi.fn();
    const pom = `<project><properties><loop>\${loop}</loop></properties><dependencies>
      <dependency><groupId>g</groupId><artifactId>range</artifactId><version>[1.0,2.0)</version></dependency>
      <dependency><groupId>g</groupId><artifactId>loop</artifactId><version>\${loop}</version></dependency>
    </dependencies></project>`;
    expect(parseMavenPom(pom, { path: 'pom.xml', log })).toEqual([]);
    expect(log.mock.calls[0][0]).toMatch(/\b2\b/);
  });

  it('returns no entries for a pom without dependencies', () => {
    expect(parseMavenPom('<project><artifactId>x</artifactId></project>', { path: 'pom.xml', log: () => {} })).toEqual([]);
  });

  it('throws on malformed XML or a non-pom document', () => {
    expect(() => parseMavenPom('<project><dependencies></project>', { path: 'pom.xml' })).toThrow();
    expect(() => parseMavenPom('<settings></settings>', { path: 'pom.xml' })).toThrow(/project/);
  });
});
