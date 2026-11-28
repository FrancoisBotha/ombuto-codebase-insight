// SHARE-005 (epic 22 FR-155, NFR-001): the report:badges, report:copy and
// report:saveBadges handlers. Electron-free: main's query() / currentRepo(),
// the folder dialog, writeFile and the clipboard are injected. The badges
// come from the open snapshot (report_snapshot, metric_cycle, report_hotspot
// and report_risk); "Save badges..." writes <id>.svg files to the folder the
// user picks and nothing is written without that dialog. The Markdown
// snippet's path is relative to the repo root when the folder is inside the
// repo, and just the file name otherwise.
import { describe, it, expect, afterEach, vi } from 'vitest';
import path from 'node:path';
import os from 'node:os';
import { createReportBadgeHandlers, getBadgeValues, badgeSnippetPath } from '../../../../src/main/report/reportBadgesIpc.js';
import { BADGE_IDS, renderBadgeSvg, buildBadges } from '../../../../src/shared/report/badges.js';
import { getReportOverview } from '../../../../src/main/queries/reportQueries.js';
import { IPC } from '../../../../src/shared/ipcChannels.js';
import { buildReportFixture, CURRENT } from './reportFixture.js';

const ROOT = path.join(os.tmpdir(), 'insight-badges-test', 'my-repo');
const OUTSIDE = path.join(os.tmpdir(), 'insight-badges-test', 'elsewhere');

let fixture = null;
afterEach(() => {
  fixture?.cleanup();
  fixture = null;
});

async function setup({ picked = { canceled: false, filePaths: [path.join(ROOT, 'docs', 'badges')] }, repo = true, db = true } = {}) {
  fixture = await buildReportFixture();
  const open = repo ? { repoId: 'repo-1', headSha: CURRENT, path: ROOT, name: 'my-repo' } : null;
  const deps = {
    query: (fn) => (open && db ? fn(fixture.db, open) : null),
    currentRepo: () => open,
    showOpenDialog: vi.fn(async () => picked),
    writeFile: vi.fn(async () => {}),
    writeClipboard: vi.fn(),
    defaultDir: () => path.join(os.tmpdir(), 'Downloads'),
  };
  return { deps, handlers: createReportBadgeHandlers(deps) };
}

describe('report badge channels', () => {
  it('are defined and documented in the ipcChannels header', async () => {
    expect(IPC.REPORT_BADGES).toBe('report:badges');
    expect(IPC.REPORT_COPY).toBe('report:copy');
    expect(IPC.REPORT_SAVE_BADGES).toBe('report:saveBadges');
    const fs = await import('node:fs');
    const text = fs.readFileSync(new URL('../../../../src/shared/ipcChannels.js', import.meta.url), 'utf8');
    const header = text.slice(0, text.indexOf('export const IPC'));
    for (const key of ['REPORT_BADGES', 'REPORT_COPY', 'REPORT_SAVE_BADGES']) expect(header).toMatch(new RegExp(`^//\\s+${key}\\b`, 'm'));
  });
});

describe('getBadgeValues (the open snapshot)', () => {
  it('reads the health score, cycles and the tested-files share from report_snapshot', async () => {
    fixture = await buildReportFixture();
    const v = getBadgeValues(fixture.db, CURRENT);
    const overview = getReportOverview(fixture.db, CURRENT);
    const c = overview.summary.coverage;
    expect(v.available).toBe(true);
    expect(v.healthScore).toBe(overview.healthScore);
    expect(v.cycles).toBe(overview.summary.cycles);
    expect(c.sourceFiles).toBeGreaterThan(0);
    expect(v.testedFiles).toEqual({ sourceFiles: c.sourceFiles, tested: c.sourceFiles - c.untestedFiles, share: (c.sourceFiles - c.untestedFiles) / c.sourceFiles });
  });

  it('counts ranked hotspots with a critical risk on the file', async () => {
    fixture = await buildReportFixture();
    const { db } = fixture;
    // The fixture's untested top hotspot is critical (KRISK-003); start from no critical risk.
    expect(getBadgeValues(db, CURRENT).criticalHotspots).toBe(1);
    db.prepare("DELETE FROM report_risk WHERE commit_sha = ? AND severity = 'critical'").run(CURRENT);
    expect(getBadgeValues(db, CURRENT).criticalHotspots).toBe(0);
    const hot = db.prepare('SELECT path FROM report_hotspot WHERE commit_sha = ? ORDER BY rank').all(CURRENT).map((r) => r.path);
    expect(hot.length).toBeGreaterThan(0);
    const next = db.prepare('SELECT COALESCE(MAX(rank), 0) + 1 AS n FROM report_risk WHERE commit_sha = ?').get(CURRENT).n;
    const ins = db.prepare(
      "INSERT INTO report_risk (commit_sha, rank, category, severity, title, detail, target_kind, target_ref) VALUES (?, ?, 'complexity', ?, 't', 'd', ?, ?)",
    );
    ins.run(CURRENT, next, 'critical', 'file', hot[0]);
    ins.run(CURRENT, next + 1, 'critical', 'file', hot[0]); // same file twice: counted once
    ins.run(CURRENT, next + 2, 'high', 'file', hot[hot.length - 1]); // not critical
    ins.run(CURRENT, next + 3, 'critical', 'file', 'not/a/hotspot.js'); // not a ranked hotspot
    expect(getBadgeValues(db, CURRENT).criticalHotspots).toBe(1);
  });

  it('is unavailable for a commit that was not analysed', async () => {
    fixture = await buildReportFixture();
    expect(getBadgeValues(fixture.db, 'f'.repeat(40))).toMatchObject({ available: false });
  });
});

describe('badgeSnippetPath', () => {
  it('is relative to the repo root (forward slashes) when the folder is inside the repo', () => {
    expect(badgeSnippetPath(path.join(ROOT, 'docs', 'badges'), ROOT, 'health.svg')).toBe('docs/badges/health.svg');
    expect(badgeSnippetPath(ROOT, ROOT, 'health.svg')).toBe('health.svg');
  });

  it('is just the file name when the folder is outside the repo (or unknown)', () => {
    expect(badgeSnippetPath(OUTSIDE, ROOT, 'health.svg')).toBe('health.svg');
    expect(badgeSnippetPath(`${ROOT}-sibling`, ROOT, 'health.svg')).toBe('health.svg');
    expect(badgeSnippetPath(path.dirname(ROOT), ROOT, 'health.svg')).toBe('health.svg');
    expect(badgeSnippetPath(null, ROOT, 'health.svg')).toBe('health.svg');
    expect(badgeSnippetPath(OUTSIDE, null, 'health.svg')).toBe('health.svg');
  });
});

describe('report:badges', () => {
  it('returns every badge for the open snapshot in the requested style', async () => {
    const { handlers } = await setup();
    const res = handlers.badges({ style: 'large' });
    expect(res.available).toBe(true);
    expect(res.commitSha).toBe(CURRENT);
    expect(res.style).toBe('large');
    expect(res.badges.map((b) => b.id)).toEqual(BADGE_IDS);
    const expected = buildBadges(getBadgeValues(fixture.db, CURRENT), { style: 'large' });
    for (const [i, b] of res.badges.entries()) {
      expect(b.svg).toBe(expected[i].svg);
      expect(b.markdown).toBe(`![${b.label}: ${b.value}](${b.id}.svg)`);
    }
    expect(res.note).toMatch(/analysed commit/i);
    const tested = res.badges.find((b) => b.id === 'tested-files');
    expect(tested.label).toBe('tested files');
    expect(JSON.stringify(res).toLowerCase()).not.toContain('coverage');
  });

  it('defaults to the Flat style and rejects an unknown style', async () => {
    const { handlers } = await setup();
    expect(handlers.badges().style).toBe('flat');
    expect(() => handlers.badges({ style: 'plastic' })).toThrow(TypeError);
  });

  it('is unavailable with no repo open', async () => {
    const { handlers } = await setup({ repo: false });
    expect(handlers.badges()).toMatchObject({ available: false, reason: 'Analyse a repository first.', badges: [] });
  });
});

describe('report:copy', () => {
  it('copies a badge as SVG or Markdown to the clipboard', async () => {
    const { deps, handlers } = await setup();
    const health = handlers.badges({ style: 'square' }).badges[0];
    expect(handlers.copy({ id: 'health', format: 'svg', style: 'square' })).toEqual({ ok: true, format: 'svg' });
    expect(deps.writeClipboard).toHaveBeenLastCalledWith(health.svg);
    expect(handlers.copy({ id: 'health', format: 'markdown' })).toEqual({ ok: true, format: 'markdown' });
    expect(deps.writeClipboard).toHaveBeenLastCalledWith(health.markdown);
    expect(health.svg).toBe(renderBadgeSvg({ label: health.label, value: health.value, colour: health.colour, style: 'square' }));
  });

  it('copies given SVG or Markdown text as is', async () => {
    const { deps, handlers } = await setup();
    expect(handlers.copy({ format: 'markdown', text: '![a: b](a.svg)' })).toEqual({ ok: true, format: 'markdown' });
    expect(deps.writeClipboard).toHaveBeenLastCalledWith('![a: b](a.svg)');
  });

  it('rejects malformed requests and writes no file', async () => {
    const { deps, handlers } = await setup();
    expect(() => handlers.copy({ id: 'health', format: 'png' })).toThrow(TypeError);
    expect(() => handlers.copy({ id: 'nope', format: 'svg' })).toThrow(TypeError);
    expect(() => handlers.copy(null)).toThrow(TypeError);
    expect(deps.writeClipboard).not.toHaveBeenCalled();
    expect(deps.writeFile).not.toHaveBeenCalled();
    expect(deps.showOpenDialog).not.toHaveBeenCalled();
  });

  it('fails without a snapshot', async () => {
    const { deps, handlers } = await setup({ repo: false });
    expect(handlers.copy({ id: 'health', format: 'svg' })).toMatchObject({ ok: false });
    expect(deps.writeClipboard).not.toHaveBeenCalled();
  });
});

describe('report:saveBadges', () => {
  it('asks for a folder and writes <id>.svg there; snippets are relative to the repo root inside the repo', async () => {
    const folder = path.join(ROOT, 'docs', 'badges');
    const { deps, handlers } = await setup({ picked: { canceled: false, filePaths: [folder] } });
    const res = await handlers.saveBadges({ ids: ['tested-files', 'health'], style: 'flat' }, 'win');
    expect(deps.showOpenDialog).toHaveBeenCalledTimes(1);
    const [options, win] = deps.showOpenDialog.mock.calls[0];
    expect(win).toBe('win');
    expect(options.properties).toEqual(expect.arrayContaining(['openDirectory', 'createDirectory']));
    expect(options.defaultPath).toBe(path.join(os.tmpdir(), 'Downloads'));
    expect(res).toMatchObject({ ok: true, folder, insideRepo: true });
    const expected = handlers.badges({ style: 'flat' }).badges;
    const svgOf = (id) => expected.find((b) => b.id === id).svg;
    expect(deps.writeFile.mock.calls).toEqual([
      [path.join(folder, 'health.svg'), svgOf('health')],
      [path.join(folder, 'tested-files.svg'), svgOf('tested-files')],
    ]);
    expect(res.files.map((f) => [f.id, f.path, f.markdown])).toEqual([
      ['health', path.join(folder, 'health.svg'), expect.stringMatching(/\]\(docs\/badges\/health\.svg\)$/)],
      ['tested-files', path.join(folder, 'tested-files.svg'), expect.stringMatching(/\]\(docs\/badges\/tested-files\.svg\)$/)],
    ]);
    // Later snippets (report:badges, Copy Markdown) use the saved folder.
    expect(handlers.badges().badges[0].markdown).toMatch(/\]\(docs\/badges\/health\.svg\)$/);
    handlers.copy({ id: 'cycles', format: 'markdown' });
    expect(deps.writeClipboard).toHaveBeenLastCalledWith(expect.stringMatching(/\]\(docs\/badges\/cycles\.svg\)$/));
  });

  it('uses just the file name in the snippet when the folder is outside the repo', async () => {
    const { deps, handlers } = await setup({ picked: { canceled: false, filePaths: [OUTSIDE] } });
    const res = await handlers.saveBadges({ ids: ['cycles'], style: 'large' });
    expect(res).toMatchObject({ ok: true, folder: OUTSIDE, insideRepo: false });
    expect(res.files[0].markdown).toMatch(/\]\(cycles\.svg\)$/);
    expect(deps.writeFile).toHaveBeenCalledWith(path.join(OUTSIDE, 'cycles.svg'), expect.stringContaining('>CYCLES</text>'));
  });

  it('writes nothing when the dialog is cancelled or returns no folder', async () => {
    for (const picked of [{ canceled: true, filePaths: [] }, { canceled: false, filePaths: [] }, null]) {
      const { deps, handlers } = await setup({ picked });
      await expect(handlers.saveBadges({ ids: BADGE_IDS, style: 'flat' })).resolves.toEqual({ ok: false, canceled: true });
      expect(deps.showOpenDialog).toHaveBeenCalledTimes(1);
      expect(deps.writeFile).not.toHaveBeenCalled();
      fixture.cleanup();
      fixture = null;
    }
  });

  it('never writes without the dialog: report:badges and report:copy write no file', async () => {
    const { deps, handlers } = await setup();
    handlers.badges();
    handlers.badges({ style: 'large' });
    handlers.copy({ id: 'health', format: 'svg' });
    handlers.copy({ id: 'health', format: 'markdown' });
    expect(deps.writeFile).not.toHaveBeenCalled();
    expect(deps.showOpenDialog).not.toHaveBeenCalled();
  });

  it('rejects bad requests before any dialog, and shows no dialog without a snapshot', async () => {
    const { deps, handlers } = await setup();
    await expect(handlers.saveBadges({ ids: [], style: 'flat' })).rejects.toThrow(TypeError);
    await expect(handlers.saveBadges({ ids: ['bogus'], style: 'flat' })).rejects.toThrow(TypeError);
    await expect(handlers.saveBadges({ ids: ['health'], style: 'plastic' })).rejects.toThrow(TypeError);
    await expect(handlers.saveBadges(null)).rejects.toThrow(TypeError);
    expect(deps.showOpenDialog).not.toHaveBeenCalled();
    fixture.cleanup();
    fixture = null;

    const none = await setup({ repo: false });
    await expect(none.handlers.saveBadges({ ids: ['health'], style: 'flat' })).resolves.toMatchObject({ ok: false, canceled: false });
    expect(none.deps.showOpenDialog).not.toHaveBeenCalled();
    expect(none.deps.writeFile).not.toHaveBeenCalled();
  });

  it('reports a write error', async () => {
    const { deps, handlers } = await setup({ picked: { canceled: false, filePaths: [OUTSIDE] } });
    deps.writeFile.mockRejectedValueOnce(new Error('EACCES'));
    await expect(handlers.saveBadges({ ids: ['health'], style: 'flat' })).resolves.toEqual({ ok: false, canceled: false, error: 'EACCES' });
  });
});
