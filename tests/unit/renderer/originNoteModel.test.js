// Origin notes (epic 32 §3 "Origin note", §6, PIPE-006): which muted line a
// screen shows when its results are older than the open commit, read from
// pipeline_run.stage_switches of the open commit's run.
import { describe, it, expect } from 'vitest';
import { originNote, ORIGIN_KINDS } from '../../../src/renderer/lib/originNoteModel.js';

const HEAD = 'h'.repeat(40);
const OLD = '3f2a91c' + '0'.repeat(33);
const NOW = 1_800_000_000_000; // ms
const TWO_DAYS_AGO = NOW / 1000 - 2 * 86_400;

const origin = (stageSwitches, extra = {}) => ({ runId: 7, commitSha: HEAD, stageSwitches, commits: { [OLD]: TWO_DAYS_AGO }, embedCoverage: null, ...extra });
const ALL_RAN = Object.fromEntries(
  ['extract_history', 'extract_blame', 'dependencies', 'secret_scan', 'ai_enrichment', 'embed_code'].map((id) => [id, { state: 'ran', fromCommit: null }]),
);

describe('originNote', () => {
  it('lists the screens that can show a note', () => {
    expect([...ORIGIN_KINDS].sort()).toEqual(['dependencies', 'history', 'index', 'ownership', 'secrets', 'summaries']);
  });

  it("shows no note for an old run's '{}', a run where every switch ran, or no origin at all", () => {
    for (const kind of ORIGIN_KINDS) {
      expect(originNote(kind, origin({}), { now: NOW }), kind).toBeNull();
      expect(originNote(kind, origin(ALL_RAN, { embedCoverage: { covered: 1, total: 2 } }), { now: NOW }), kind).toBeNull();
      expect(originNote(kind, null, { now: NOW }), kind).toBeNull();
    }
    expect(originNote('nope', origin({ dependencies: { state: 'carried', fromCommit: OLD } }), { now: NOW })).toBeNull();
  });

  it("Dependencies: 'Dependencies from <sha7> · 2 days ago' when its rows were carried", () => {
    const o = origin({ ...ALL_RAN, dependencies: { state: 'carried', fromCommit: OLD } });
    expect(originNote('dependencies', o, { now: NOW }).text).toBe('Dependencies from 3f2a91c · 2 days ago');
    // Without a known commit date the sha alone.
    expect(originNote('dependencies', { ...o, commits: {} }, { now: NOW }).text).toBe('Dependencies from 3f2a91c');
    // Off but never run (nothing carried): the screen's own empty state, no note.
    expect(originNote('dependencies', origin({ dependencies: { state: 'off', fromCommit: null } }), { now: NOW })).toBeNull();
    // Off in Settings keeps the global behaviour: no note.
    expect(originNote('dependencies', origin({ dependencies: { state: 'off_global', fromCommit: null } }), { now: NOW })).toBeNull();
  });

  it('secret findings and module summaries show their origin commit when carried', () => {
    const o = origin({ secret_scan: { state: 'carried', fromCommit: OLD }, ai_enrichment: { state: 'carried', fromCommit: OLD } });
    expect(originNote('secrets', o, { now: NOW }).text).toBe('Secret findings from 3f2a91c · 2 days ago');
    expect(originNote('summaries', o, { now: NOW }).text).toBe('Summaries from 3f2a91c · 2 days ago');
    // Off at a commit that already had its own results: nothing is older, no note.
    const own = origin({ secret_scan: { state: 'off', fromCommit: HEAD }, ai_enrichment: { state: 'off', fromCommit: HEAD } });
    expect(originNote('secrets', own, { now: NOW })).toBeNull();
    expect(originNote('summaries', own, { now: NOW })).toBeNull();
  });

  it("Hotspots / Commit History: 'History up to <sha7>' when Extract history was off", () => {
    const o = origin({ ...ALL_RAN, extract_history: { state: 'off', fromCommit: OLD }, extract_blame: { state: 'off', fromCommit: OLD } });
    expect(originNote('history', o, { now: NOW }).text).toBe('History up to 3f2a91c');
    expect(originNote('ownership', o, { now: NOW }).text).toBe('History up to 3f2a91c');
    // History off with no earlier history: the existing "history unavailable" state.
    expect(originNote('history', origin({ extract_history: { state: 'off', fromCommit: null } }), { now: NOW })).toBeNull();
    // History off, but the open commit itself already had it.
    expect(originNote('history', origin({ extract_history: { state: 'off', fromCommit: HEAD } }), { now: NOW })).toBeNull();
  });

  it('ownership panels also note when only Extract blame was off', () => {
    const o = origin({ ...ALL_RAN, extract_blame: { state: 'off', fromCommit: OLD } });
    expect(originNote('ownership', o, { now: NOW }).text).toBe('History up to 3f2a91c');
    expect(originNote('history', o, { now: NOW })).toBeNull();
  });

  it("Ask: 'Index covers N% of files' when embed_code was off and coverage is below 100%", () => {
    const off = { ...ALL_RAN, embed_code: { state: 'off', fromCommit: OLD } };
    expect(originNote('index', origin(off, { embedCoverage: { covered: 94, total: 100 } }), { now: NOW }).text).toBe('Index covers 94% of files');
    // Rounded down, so it never claims 100% while a file is missing.
    expect(originNote('index', origin(off, { embedCoverage: { covered: 999, total: 1000 } }), { now: NOW }).text).toBe('Index covers 99% of files');
    expect(originNote('index', origin(off, { embedCoverage: { covered: 100, total: 100 } }), { now: NOW })).toBeNull();
    // Never embedded: Ask's own "not embedded yet" state, no note.
    expect(originNote('index', origin(off, { embedCoverage: { covered: 0, total: 100 } }), { now: NOW })).toBeNull();
    expect(originNote('index', origin(off, { embedCoverage: null }), { now: NOW })).toBeNull();
    // Embed code ran: no note even with partial coverage.
    expect(originNote('index', origin(ALL_RAN, { embedCoverage: { covered: 5, total: 10 } }), { now: NOW })).toBeNull();
  });

  it('every note carries a tooltip explaining where the results come from', () => {
    const o = origin({ dependencies: { state: 'carried', fromCommit: OLD } });
    expect(originNote('dependencies', o, { now: NOW }).tip).toMatch(/off for this repo/i);
  });
});
