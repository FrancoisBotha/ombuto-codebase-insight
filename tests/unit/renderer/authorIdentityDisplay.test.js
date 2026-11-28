// AUTHID-011 (epic 46 FR-229): owners shown as identities with their merged
// line share and member names on hover, bots and agents badged and listed
// after the human owners under "Automation", "No human owner" for bus factor
// 0, the machine-authored / agent-assisted shares, the Overview strip's
// machine-authored cell, bot / agent badges on commits (Commit History, the
// blame strip, the git graph diagram) and the hotspot reason's owner count.
import { describe, it, expect } from 'vitest';
import { AUTHOR_KIND_BADGES, authorKindBadge } from '../../../src/renderer/lib/authorKindModel.js';
import {
  blameLineFn,
  machineShareLines,
  ownerGroups,
  ownershipCells,
  topAuthorBars,
} from '../../../src/renderer/lib/ownershipModel.js';
import { listRows, inspectorModel } from '../../../src/renderer/lib/commitHistoryModel.js';
import { commitRows } from '../../../src/renderer/lib/historyModel.js';
import { buildGitView } from '../../../src/renderer/lib/gitDiagramModel.js';
import { summaryCells } from '../../../src/renderer/lib/overviewModel.js';
import { hotspotReason } from '../../../src/shared/history/hotspotMetrics.js';
import { getMetric } from '../../../src/shared/help/glossary.js';

const DAY = 86_400;
const HEAD_AT = Date.UTC(2026, 10, 1) / 1000;

const OWN = {
  commitSha: 'a'.repeat(40), path: 'src/app.js', historyAvailable: true, blamed: true, lines: 100,
  authorCount: 2, busFactor: 1,
  topOwner: { identityId: 1, name: 'Kyohei Fukuda', email: 'k@x.test', kind: 'human', share: 0.6 },
  owners: [
    {
      identityId: 7, name: 'Cursor Agent', kind: 'agent', linesOwned: 30, share: 0.3, commitCount: 4,
      members: [{ name: 'Cursor Agent', email: 'cursoragent@cursor.com' }],
    },
    {
      identityId: 1, name: 'Kyohei Fukuda', kind: 'human', linesOwned: 50, share: 0.6, commitCount: 12,
      members: [{ name: 'hand-dot', email: 'k@x.test' }, { name: 'Kyohei Fukuda', email: 'K@x.test' }],
    },
    {
      identityId: 9, name: 'dependabot[bot]', kind: 'bot', linesOwned: 10, share: 0.1, commitCount: 2,
      members: [{ name: 'dependabot[bot]', email: '49699333+dependabot[bot]@users.noreply.github.com' }],
    },
    {
      identityId: 3, name: 'Bo Builder', kind: 'human', linesOwned: 10, share: 0.4, commitCount: 1,
      members: [{ name: 'Bo Builder', email: 'bo@x.test' }],
    },
  ],
  authors: [],
  machineLines: 40, assistedLines: 5, blamedLines: 100, machineShare: 0.4,
};

describe('authorKindBadge', () => {
  it('labels bots "Bot" and agents "AI agent"; humans and unknown kinds get none', () => {
    expect(authorKindBadge('bot')).toMatchObject({ label: 'Bot' });
    expect(authorKindBadge('agent')).toMatchObject({ label: 'AI agent' });
    expect(authorKindBadge('human')).toBeNull();
    expect(authorKindBadge(undefined)).toBeNull();
    expect(AUTHOR_KIND_BADGES.bot.tone).toBeTruthy();
    expect(AUTHOR_KIND_BADGES.agent.icon).toBeTruthy();
  });
});

describe('ownerGroups (Hotspots inspector, File view owners)', () => {
  it('lists human identities first with their merged share, then bots and agents under Automation', () => {
    const g = ownerGroups(OWN);
    expect(g.humans.map((o) => o.name)).toEqual(['Kyohei Fukuda', 'Bo Builder']);
    expect(g.humans[0].pct).toBe('60%');
    expect(g.humans[0].badge).toBeNull();
    expect(g.automation.map((o) => o.name)).toEqual(['Cursor Agent', 'dependabot[bot]']);
    expect(g.automation.map((o) => o.badge.label)).toEqual(['AI agent', 'Bot']);
    expect(g.automationLabel).toBe('Automation');
    expect(g.noHumanOwner).toBe(false);
  });

  it('the hover tip lists every member name of the identity', () => {
    const [kyohei] = ownerGroups(OWN).humans;
    expect(kyohei.tip).toContain('hand-dot');
    expect(kyohei.tip).toContain('Kyohei Fukuda');
    expect(kyohei.tip).toContain('50 lines');
    expect(kyohei.members).toEqual(['hand-dot', 'Kyohei Fukuda']);
  });

  it('falls back to the older authors list as human identities', () => {
    const g = ownerGroups({ ...OWN, owners: undefined, authors: [{ name: 'Ann', email: 'a@x', linesOwned: 3, share: 1, commitCount: 1 }] });
    expect(g.humans.map((o) => o.name)).toEqual(['Ann']);
    expect(g.automation).toEqual([]);
    expect(g.humans[0].tip).toContain('Ann');
  });

  it('says "No human owner" for a file with bus factor 0', () => {
    const own = { ...OWN, authorCount: 0, busFactor: 0, topOwner: null, owners: OWN.owners.filter((o) => o.kind !== 'human') };
    const g = ownerGroups(own);
    expect(g.noHumanOwner).toBe(true);
    expect(g.note).toBe('No human owner');
    expect(g.humans).toEqual([]);
    expect(g.automation).toHaveLength(2);
  });

  it('is empty without blame or history', () => {
    expect(ownerGroups(null)).toMatchObject({ humans: [], automation: [], noHumanOwner: false });
    expect(ownerGroups(OWN, { historyOff: true })).toMatchObject({ humans: [], automation: [] });
  });

  it('topAuthorBars keeps humans before automation, badged', () => {
    const bars = topAuthorBars(OWN);
    expect(bars.map((b) => b.name)).toEqual(['Kyohei Fukuda', 'Bo Builder', 'Cursor Agent', 'dependabot[bot]']);
    expect(bars[2].badge.label).toBe('AI agent');
  });
});

describe('ownershipCells with bus factor 0', () => {
  it('reads "No human owner"', () => {
    const cells = ownershipCells({ ...OWN, authorCount: 0, busFactor: 0, topOwner: null });
    const bus = cells.find((c) => c.k === 'Bus factor');
    const top = cells.find((c) => c.k === 'Top owner');
    expect(bus.u).toBe('No human owner');
    expect(top.u).toBe('No human owner');
  });
});

describe('machineShareLines', () => {
  it('shows Machine-authored and, when non-zero, Agent-assisted', () => {
    expect(machineShareLines(OWN).map((l) => l.text)).toEqual(['Machine-authored: 40%', 'Agent-assisted: 5%']);
    expect(machineShareLines({ ...OWN, assistedLines: 0 }).map((l) => l.text)).toEqual(['Machine-authored: 40%']);
    expect(machineShareLines({ ...OWN, machineLines: 0, machineShare: 0, assistedLines: 0 }).map((l) => l.text)).toEqual(['Machine-authored: 0%']);
  });

  it('is empty without blame', () => {
    expect(machineShareLines(null)).toEqual([]);
    expect(machineShareLines({ ...OWN, machineShare: null, machineLines: null, assistedLines: null, blamedLines: null })).toEqual([]);
    expect(machineShareLines(OWN, { historyOff: true })).toEqual([]);
  });
});

describe('Overview summary strip', () => {
  const base = { files: 10, loc: 100, contributors: 3, activeContributors: 1, commits: 50, ageDays: 40, firstCommitAt: HEAD_AT - 40 * DAY };

  it("has a Machine-authored cell with the repository's share and a glossary help tooltip", () => {
    const cells = summaryCells({ ...base, machineShare: 0.123, automation: 2 });
    const m = cells.find((c) => c.metric === 'machine_authored');
    expect(m).toBeTruthy();
    expect(m.k).toBe('Machine-authored');
    expect(m.v).toBe('12%');
    expect(m.value).toBeCloseTo(0.123);
    expect(getMetric('machine_authored')).not.toBeNull();
  });

  it('shows — without blame', () => {
    const m = summaryCells({ ...base, machineShare: null }).find((c) => c.metric === 'machine_authored');
    expect(m.v).toBe('—');
  });
});

describe('commit badges', () => {
  const commit = (kind, name) => ({
    sha: 'f'.repeat(40), subject: 'x', authorName: name, identityName: name, authorKind: kind,
    authoredAt: HEAD_AT, committedAt: HEAD_AT, linesAdded: 1, linesDeleted: 0, parentShas: [],
  });

  it('Commit History list and inspector badge bot and agent commits', () => {
    const rows = listRows([commit('bot', 'dependabot[bot]'), commit('agent', 'Devin'), commit('human', 'Ann')], null, HEAD_AT);
    expect(rows.map((r) => r.badge?.label ?? null)).toEqual(['Bot', 'AI agent', null]);
    expect(inspectorModel({ ...commit('agent', 'Devin'), files: [], notes: [] }).badge.label).toBe('AI agent');
    expect(inspectorModel({ ...commit('human', 'Ann'), files: [], notes: [] }).badge).toBeNull();
  });

  it('File History rows badge bot and agent commits', () => {
    expect(commitRows([commit('bot', 'dependabot[bot]')])[0].badge.label).toBe('Bot');
  });

  it('the blame strip tooltip badges bot and agent lines', () => {
    const strip = {
      blamed: true, headCommittedAt: HEAD_AT, newestAt: HEAD_AT,
      ranges: [
        { startLine: 1, endLine: 1, sha: '1'.repeat(40), authoredAt: HEAD_AT - DAY, authorName: 'Cursor Agent', authorKind: 'agent' },
        { startLine: 2, endLine: 2, sha: '2'.repeat(40), authoredAt: HEAD_AT - DAY, authorName: 'dependabot[bot]', authorKind: 'bot' },
        { startLine: 3, endLine: 3, sha: '3'.repeat(40), authoredAt: HEAD_AT - DAY, authorName: 'Ann', authorKind: 'human' },
      ],
    };
    const fn = blameLineFn(strip);
    expect(fn(1).tip).toContain('AI agent');
    expect(fn(1).kind).toBe('agent');
    expect(fn(2).tip).toContain('Bot');
    expect(fn(3).tip).not.toMatch(/Bot|AI agent/);
  });

  it('the git graph diagram badges bot and agent commits', () => {
    const view = buildGitView({
      commits: [
        { sha: 'a'.repeat(40), parents: ['b'.repeat(40)], subject: 'bump', authorName: 'dependabot[bot]', authorKind: 'bot' },
        { sha: 'b'.repeat(40), parents: [], subject: 'init', authorName: 'Ann', authorKind: 'human' },
      ],
    }, null);
    expect(view.rows.map((r) => r.badge?.label ?? null)).toEqual(['Bot', null]);
  });
});

describe('hotspot reason', () => {
  it('reads "1 owner" / "N owners" from human identities, and "no human owner" for bus factor 0', () => {
    expect(hotspotReason({ churnCommits: 4, complexitySum: 10, busFactor: 1 })).toBe('Changed in 4 commits, complexity 10, 1 owner');
    expect(hotspotReason({ churnCommits: 4, complexitySum: 10, busFactor: 3 })).toBe('Changed in 4 commits, complexity 10, 3 owners');
    expect(hotspotReason({ churnCommits: 1, complexitySum: 10, busFactor: 0 })).toBe('Changed in 1 commit, complexity 10, no human owner');
  });
});
