// EGRS-005 (epic 35 FR-197, §6): the External Service Calls view model.
// Sorting and grouping (flagged, the rest, Expected), the capability / when it
// runs / flagged filters, the destination name forms (host, local, "from X",
// dynamic), the runs-when badge tones, the stat strip and the evidence text.
import { describe, it, expect } from 'vitest';
import {
  RUNS_WHEN, EGRESS_TABS, LOWER_BOUND_NOTE, INSTALLED_UNSEEN_NOTE,
  destinationName, destinationRow, sortDestinations, groupDestinations, filterDestinations,
  filterOptions, statStrip, evidenceText, siteRow, identityText, packageRows, declaredGroups, normaliseTab,
} from '../../../src/renderer/lib/egressModel.js';

const dest = (over) => ({
  destinationKey: 'api.example.com', host: 'api.example.com', serviceLabel: null, capabilities: ['http'],
  siteCount: 1, runsWhen: ['user'], hasIdentityReads: false, isLocal: false, installedUnseen: false,
  package: null, confidence: 'confirmed', envNames: [], expected: false, flagged: false, reasons: [], ...over,
});

const LIST = [
  dest({ destinationKey: 'api.github.com', host: 'api.github.com', siteCount: 4, expected: true }),
  dest({ destinationKey: 'zeta.example.com', host: 'zeta.example.com', siteCount: 2 }),
  dest({ destinationKey: 'o1.ingest.sentry.io', host: 'o1.ingest.sentry.io', serviceLabel: 'Sentry', capabilities: ['telemetry'], runsWhen: ['startup'], flagged: true, reasons: ['start-up', 'telemetry'] }),
  dest({ destinationKey: 'from UPDATE_URL', host: null, capabilities: ['update'], runsWhen: ['startup'], envNames: ['UPDATE_URL'], confidence: 'likely', flagged: true, reasons: ['start-up', 'update'], siteCount: 3 }),
  dest({ destinationKey: 'dynamic', host: null, capabilities: ['http', 'websocket'], runsWhen: ['background', 'user'], confidence: 'possible', siteCount: 5, flagged: true, reasons: ['background'] }),
  dest({ destinationKey: 'localhost', host: 'localhost', isLocal: true, runsWhen: ['startup'], siteCount: 1 }),
  dest({ destinationKey: 'alpha.example.com', host: 'alpha.example.com', siteCount: 2 }),
];
const keys = (rows) => rows.map((r) => r.key);

describe('destination names', () => {
  it('shows hosts plainly, with a local badge for loopback', () => {
    expect(destinationName(dest())).toMatchObject({ kind: 'host', text: 'api.example.com', local: false });
    expect(destinationName(dest({ destinationKey: 'localhost', host: 'localhost', isLocal: true }))).toMatchObject({ kind: 'host', local: true });
  });
  it('reads "from X" for an environment variable and "dynamic" otherwise', () => {
    expect(destinationName(dest({ destinationKey: 'from UPDATE_URL', host: null, envNames: ['UPDATE_URL'] }))).toMatchObject({ kind: 'env', text: 'UPDATE_URL', prefix: 'from' });
    expect(destinationName(dest({ destinationKey: 'dynamic', host: null }))).toMatchObject({ kind: 'dynamic', text: 'dynamic' });
  });
});

describe('destination rows', () => {
  it('maps runs-when badges to the OmBadge tones (start-up orange, background yellow, user blue, unknown grey)', () => {
    expect(RUNS_WHEN.startup).toMatchObject({ label: 'start-up', tone: 'orange' });
    expect(RUNS_WHEN.background).toMatchObject({ label: 'background', tone: 'yellow' });
    expect(RUNS_WHEN.user).toMatchObject({ label: 'user', tone: 'blue' });
    expect(RUNS_WHEN.unknown).toMatchObject({ label: 'unknown', tone: 'neutral' });
    const r = destinationRow(dest({ runsWhen: ['user', 'startup', 'weird'] }));
    expect(r.when.map((w) => w.k)).toEqual(['startup', 'user', 'unknown']);
    expect(destinationRow(dest({ runsWhen: [] })).when.map((w) => w.tone)).toEqual(['neutral']);
  });
  it('marks possible rows muted and keeps the flag reasons as chips', () => {
    expect(destinationRow(dest({ confidence: 'possible' })).muted).toBe(true);
    expect(destinationRow(dest({ confidence: 'likely' })).muted).toBe(false);
    expect(destinationRow(LIST[2])).toMatchObject({ flagged: true, reasons: ['start-up', 'telemetry'], service: 'Sentry', capabilities: ['telemetry'], sites: 1 });
  });
  it('labels an installed-but-unseen SDK as a possible destination with no call site', () => {
    const r = destinationRow(dest({ destinationKey: '@sentry/node', host: null, installedUnseen: true, package: '@sentry/node', siteCount: 0, confidence: null, runsWhen: [] }));
    expect(r.confidence).toBe('possible');
    expect(r.muted).toBe(true);
    expect(r.note).toBe(INSTALLED_UNSEEN_NOTE);
    expect(r.service).toBe('@sentry/node');
  });
});

describe('sorting and grouping', () => {
  it('puts flagged rows first, then the rest, then Expected', () => {
    const g = groupDestinations(LIST.map(destinationRow));
    expect(keys(g.flagged)).toEqual(['dynamic', 'from UPDATE_URL', 'o1.ingest.sentry.io']);
    expect(keys(g.rest)).toEqual(['alpha.example.com', 'zeta.example.com', 'localhost']);
    expect(keys(g.expected)).toEqual(['api.github.com']);
  });
  it('sorts by site count, then name, within a group', () => {
    expect(keys(sortDestinations([LIST[1], LIST[6], LIST[5]].map(destinationRow)))).toEqual(['alpha.example.com', 'zeta.example.com', 'localhost']);
  });
  it('an expected row never lands in the flagged group', () => {
    const g = groupDestinations([destinationRow(dest({ expected: true, flagged: true, reasons: ['start-up'] }))]);
    expect(g.flagged).toEqual([]);
    expect(g.expected).toHaveLength(1);
  });
});

describe('filters', () => {
  const rows = LIST.map(destinationRow);
  it('filters by capability', () => {
    expect(keys(filterDestinations(rows, { capability: 'websocket' }))).toEqual(['dynamic']);
    expect(keys(filterDestinations(rows, { capability: 'telemetry' }))).toEqual(['o1.ingest.sentry.io']);
  });
  it('filters by when it runs', () => {
    expect(keys(filterDestinations(rows, { runsWhen: 'background' }))).toEqual(['dynamic']);
    expect(keys(filterDestinations(rows, { runsWhen: 'startup' })).sort()).toEqual(['from UPDATE_URL', 'localhost', 'o1.ingest.sentry.io']);
  });
  it('filters by flagged and combines filters', () => {
    expect(filterDestinations(rows, { flagged: 'flagged' }).every((r) => r.flagged)).toBe(true);
    expect(filterDestinations(rows, { flagged: 'flagged' })).toHaveLength(3);
    expect(filterDestinations(rows, { flagged: 'unflagged' }).some((r) => r.flagged)).toBe(false);
    expect(keys(filterDestinations(rows, { flagged: 'flagged', runsWhen: 'startup', capability: 'update' }))).toEqual(['from UPDATE_URL']);
    expect(filterDestinations(rows, {})).toHaveLength(rows.length);
    expect(filterDestinations(rows, undefined)).toHaveLength(rows.length);
  });
  it('offers the capabilities present, in catalogue order', () => {
    const o = filterOptions(rows);
    expect(o.capability.map((x) => x.value)).toEqual(['http', 'websocket', 'telemetry', 'update']);
    expect(o.runsWhen.map((x) => x.value)).toEqual(['startup', 'background', 'user', 'unknown']);
    expect(o.flagged.map((x) => x.value)).toEqual(['flagged', 'unflagged']);
  });
});

describe('stat strip', () => {
  it('shows destinations, call sites, phone-home flags, telemetry SDKs, dynamic and the last audit', () => {
    const s = statStrip({ destinations: 9, callSites: 31, phoneHomeFlags: 2, telemetrySdks: 1, dynamicCount: 3, lastAudit: null });
    expect(s.map((c) => c.k)).toEqual(['destinations', 'callSites', 'phoneHomeFlags', 'telemetrySdks', 'dynamic', 'lastAudit']);
    expect(s.map((c) => c.v)).toEqual(['9', '31', '2', '1', '3', 'never']);
    expect(s.find((c) => c.k === 'phoneHomeFlags').warn).toBe(true);
  });
  it('shows the last audit date and result', () => {
    const s = statStrip({ destinations: 0, callSites: 0, phoneHomeFlags: 0, telemetrySdks: 0, dynamicCount: 0, lastAudit: { createdAt: Date.UTC(2026, 10, 20), summaryMd: 'No other start-up calls.' } });
    const a = s.find((c) => c.k === 'lastAudit');
    expect(a.v).toBe('2026-11-20');
    expect(a.tip).toContain('No other start-up calls.');
    expect(s.find((c) => c.k === 'phoneHomeFlags').warn).toBe(false);
  });
  it('is empty without stats', () => {
    expect(statStrip(null)).toEqual([]);
  });
});

describe('detail panel text', () => {
  it('describes the evidence for each destination source', () => {
    expect(evidenceText({ path: 'src/sentry.js', line: 4, evidence: { source: 'literal', literalCandidates: [{ path: 'src/sentry.js', line: 4, value: 'https://o1.ingest.sentry.io' }] } })).toEqual({ text: 'literal at src/sentry.js:4', code: null });
    expect(evidenceText({ path: 'src/a.js', line: 9, evidence: { source: 'literal', literalCandidates: [] } }).text).toBe('literal at src/a.js:9');
    expect(evidenceText({ path: 'src/a.js', line: 9, evidence: { source: 'constant', literalCandidates: [{ path: 'src/a.js', line: 2 }] } }).text).toBe('constant at src/a.js:2');
    expect(evidenceText({ path: 'src/a.js', line: 9, evidence: { source: 'env', envName: 'UPDATE_URL' } })).toEqual({ text: 'from', code: 'UPDATE_URL' });
    expect(evidenceText({ path: 'src/a.js', line: 9, evidence: { source: 'config' } }).text).toBe('config key, used at src/a.js:9');
    expect(evidenceText({ path: 'src/a.js', line: 9, evidence: { source: 'dynamic' } }).text).toBe('dynamic: built at runtime at src/a.js:9');
  });
  it('builds a site row with its location, runs-when badge and snippet', () => {
    const content = Array.from({ length: 10 }, (_, i) => 'line ' + (i + 1)).join('\n');
    const r = siteRow({ path: 'src/sentry.js', line: 4, api: 'Sentry.init', capability: 'telemetry', runsWhen: 'startup', evidence: { source: 'literal', literalCandidates: [] } }, content);
    expect(r.loc).toBe('src/sentry.js:4');
    expect(r.when).toMatchObject({ k: 'startup', tone: 'orange' });
    expect(r.code.find((l) => l.hit).n).toBe(4);
    expect(r.code[0].n).toBe(1);
    expect(siteRow({ path: 'a.js', line: 1, runsWhen: 'unknown', evidence: {} }, null).code).toEqual([]);
  });
  it('phrases identity reads', () => {
    expect(identityText('os.hostname')).toBe('reads os.hostname()');
    expect(identityText('navigator.userAgent')).toBe('reads navigator.userAgent');
  });
});

describe('packages and declared', () => {
  it('lists network-capable packages, used before installed-but-unseen', () => {
    const rows = packageRows([
      { ecosystem: 'npm', package: '@sentry/node', version: '7', isDirect: true, state: 'installed-but-unseen', siteCount: 0, serviceLabel: 'Sentry', capabilities: ['telemetry'], initPhonesHome: true },
      { ecosystem: 'npm', package: 'axios', version: '1', isDirect: true, state: 'used', siteCount: 3, serviceLabel: null, capabilities: ['http'], initPhonesHome: false },
    ]);
    expect(rows.map((r) => r.name)).toEqual(['axios', '@sentry/node']);
    expect(rows[1]).toMatchObject({ stateLabel: 'installed, unseen', tone: 'yellow', direct: 'direct' });
    expect(rows[0]).toMatchObject({ stateLabel: 'used', tone: 'green' });
  });
  it('groups declared services, CSP entries and endpoint-like env names', () => {
    const g = declaredGroups([
      { source: 'env_name', name: 'API_URL', path: 'src/a.js', line: 3, detail: {} },
      { source: 'infra', name: 'postgres', path: 'compose.yml', line: 5, detail: { image: 'postgres:16' } },
      { source: 'csp', name: 'https://api.example.com', path: 'index.html', line: 7, detail: {} },
    ]);
    expect(g.map((x) => x.k)).toEqual(['infra', 'csp', 'env_name']);
    expect(g.map((x) => x.rows.length)).toEqual([1, 1, 1]);
    expect(g[0].rows[0]).toMatchObject({ name: 'postgres', loc: 'compose.yml:5', detail: 'postgres:16' });
  });
});

describe('tabs and notes', () => {
  it('has Destinations, Packages, Declared and Audit tabs', () => {
    expect(EGRESS_TABS.map((t) => t.k)).toEqual(['destinations', 'packages', 'declared', 'audit']);
    expect(normaliseTab('declared')).toBe('declared');
    expect(normaliseTab('nope')).toBe('destinations');
    expect(normaliseTab(undefined)).toBe('destinations');
  });
  it('states the lower bound plainly', () => {
    expect(LOWER_BOUND_NOTE).toMatch(/lower bound/i);
    expect(LOWER_BOUND_NOTE).toMatch(/runtime/i);
  });
});
