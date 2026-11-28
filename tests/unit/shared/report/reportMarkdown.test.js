// SHARE-003: the Markdown report renderer (FR-153). Headings and tables per
// section in report order, architecture linking to an SVG exported alongside,
// Markdown escaping of every path and name, the shared footer, golden files.
import { describe, it, expect, vi } from 'vitest';
import { renderReportMarkdown, escapeMarkdown } from '../../../../src/shared/report/reportMarkdown.js';
import { reportFooterText, renderReportHtml } from '../../../../src/shared/report/reportHtml.js';
import { REPORT_SECTION_LABELS } from '../../../../src/shared/report/reportSections.js';
import {
  fullModel,
  minimalModel,
  modelWithUnavailable,
  unavailableModel,
  RENDER_OPTIONS,
  HOSTILE,
  HOSTILE_PATH,
  HOSTILE_REPO,
} from './reportMarkdownFixtures.js';

const SVG = 'fixture-repo-architecture.svg';
const headings = (md) => md.split('\n').filter((l) => /^## /.test(l)).map((l) => l.slice(3));

/** Unescaped pipes in one line (a backslash escapes the next character). */
function cellPipes(line) {
  let n = 0;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '\\') i++;
    else if (line[i] === '|') n++;
  }
  return n;
}

/** Tables as arrays of lines (consecutive lines starting with "|"). */
function tables(md) {
  const out = [];
  let cur = null;
  for (const line of md.split('\n')) {
    if (line.startsWith('|')) (cur ??= []).push(line);
    else if (cur) out.push(cur), (cur = null);
  }
  if (cur) out.push(cur);
  return out;
}

describe('renderReportMarkdown: sections', () => {
  it('renders a heading per selected available section, in report (HTML) order', () => {
    const md = renderReportMarkdown(fullModel(), { ...RENDER_OPTIONS, architectureSvgName: SVG });
    expect(headings(md)).toEqual([
      'Summary',
      'AI narrative',
      'Health breakdown',
      'Trend',
      'Top hotspots',
      'Key risks',
      'Code quality',
      'Dependency health',
      'Secrets',
      'Architecture',
    ]);
  });

  it('follows the model order, not object key order', () => {
    const m = fullModel();
    const reordered = { narrative: m.sections.narrative, secrets: m.sections.secrets, summary: m.sections.summary };
    const md = renderReportMarkdown({ ...m, options: { ...m.options, sections: ['summary', 'secrets', 'narrative'] }, sections: reordered }, RENDER_OPTIONS);
    expect(headings(md)).toEqual(['Summary', 'AI narrative', 'Secrets']);
  });

  it('uses tables for the section data', () => {
    const md = renderReportMarkdown(fullModel(), { ...RENDER_OPTIONS, architectureSvgName: SVG });
    const t = tables(md);
    expect(t.length).toBeGreaterThanOrEqual(8);
    for (const table of t) {
      expect(table[1]).toMatch(/^\|( ?:?-+:? ?\|)+$/);
      const cols = cellPipes(table[0]);
      for (const row of table) expect(cellPipes(row)).toBe(cols);
    }
  });

  it('links the architecture section to the SVG file exported alongside', () => {
    const md = renderReportMarkdown(fullModel(), { ...RENDER_OPTIONS, architectureSvgName: SVG });
    expect(md).toContain(`![Module graph](${SVG})`);
    expect(md).toContain('Showing the 20 largest of 31 modules.');
  });

  it('omits the architecture section when no SVG is exported alongside', () => {
    for (const name of [undefined, null, '']) {
      const md = renderReportMarkdown(fullModel(), { ...RENDER_OPTIONS, architectureSvgName: name });
      expect(headings(md)).not.toContain('Architecture');
      expect(md).not.toContain('Module graph');
      expect(md).not.toContain('.svg');
    }
  });

  it('encodes the SVG file name in the link destination', () => {
    const md = renderReportMarkdown(fullModel(), { ...RENDER_OPTIONS, architectureSvgName: 'my repo (x)<y>.svg' });
    expect(md).toContain('![Module graph](my%20repo%20%28x%29%3Cy%3E.svg)');
  });

  it('omits unavailable sections instead of rendering them empty', () => {
    const md = renderReportMarkdown(modelWithUnavailable(), { ...RENDER_OPTIONS, architectureSvgName: SVG });
    expect(headings(md)).toEqual(['Summary', 'Health breakdown']);
    expect(md).not.toContain('No previous analysis');
  });

  it('marks the AI narrative as AI-written', () => {
    const md = renderReportMarkdown(fullModel(), RENDER_OPTIONS);
    const narrative = md.slice(md.indexOf('## AI narrative'));
    expect(narrative).toContain('✦ AI-written');
  });

  it('shows off subscores as off with their reason, and provisional scores', () => {
    const md = renderReportMarkdown(fullModel(), RENDER_OPTIONS);
    expect(md).toMatch(/\| Secrets \| Off \|/);
    expect(md).toContain('The secret scan was off for this analysis.');
    expect(md).toMatch(/provisional/i);
    expect(md).toContain('v1');
  });

  it('counts confident dead code and names the uncounted possible-dynamic-use and test-only findings (DEADC-012)', () => {
    const md = renderReportMarkdown(fullModel(), RENDER_OPTIONS);
    expect(md).toContain(
      '| Dead code | 4 findings (2 unreferenced exports, 1 unimported files, 1 unused privates); not counted: 1 possible dynamic use, 2 used only by tests |',
    );
  });

  it('renders a model with no analysis as a title, the reason and the footer', () => {
    const md = renderReportMarkdown(unavailableModel(), RENDER_OPTIONS);
    expect(headings(md)).toEqual([]);
    expect(md).toContain('Analyse a repository first.');
    expect(md.trimEnd().endsWith(reportFooterText(unavailableModel(), RENDER_OPTIONS))).toBe(true);
  });
});

describe('renderReportMarkdown: dependency check counts (DEPCK-004)', () => {
  const COVERS = 'Outdated, licence and deprecation figures cover the packages the registry answered for.';
  const withCounts = (notChecked, registryNotChecked) => {
    const m = fullModel();
    Object.assign(m.sections.deps, { notChecked, registryNotChecked });
    return renderReportMarkdown(m, RENDER_OPTIONS);
  };

  it('states both counts, and what the outdated figures cover when the registry missed packages', () => {
    const md = withCounts(3, 521);
    expect(md).toContain('2 outdated packages, 1 a major version behind, 0 deprecated, 3 not checked for advisories, 521 not checked against the registry. ' + COVERS);
  });

  it('adds no coverage sentence when every package was checked against the registry', () => {
    const md = withCounts(0, 0);
    expect(md).toContain('0 not checked for advisories, 0 not checked against the registry.');
    expect(md).not.toContain(COVERS);
  });

  it('shows the Dependencies sub-score note in the health breakdown', () => {
    const m = fullModel();
    m.sections.health.subscores.push({
      key: 'dependencies', label: 'Dependencies', status: 'analysed', score: 80, weight: 0.1, tone: 'green', reason: null,
      note: '521 packages not checked against the registry (6 direct)',
    });
    const md = renderReportMarkdown(m, RENDER_OPTIONS);
    expect(md).toContain('| Dependencies | 80 / 100 | 0.1 | 521 packages not checked against the registry \\(6 direct\\) |');
  });
});

describe('renderReportMarkdown: escaping', () => {
  const md = renderReportMarkdown(fullModel(), { ...RENDER_OPTIONS, architectureSvgName: SVG });

  it('leaves no raw HTML, links, images or code spans from fixture strings', () => {
    // No unescaped "<" anywhere (raw HTML or autolinks).
    expect(md).not.toMatch(/(?<!\\)</);
    expect(md).toContain('\\<script\\>');
    expect(md).not.toMatch(/(?<!\\)\[link\]/);
    expect(md).not.toContain('](https://evil.example)');
    expect(md).not.toContain('![img]');
    expect(md).not.toMatch(/(?<!\\)`code/);
    expect(md).not.toMatch(/(?<!\\)\*bold/);
    // The only image is the architecture link.
    expect(md.match(/!\[/g)).toEqual(['![']);
  });

  it('keeps multi-line text inside its cell or paragraph (no injected headings, rows or lists)', () => {
    expect(md).not.toMatch(/^# Injected/m);
    expect(md).not.toMatch(/^- list item/m);
    expect(md).not.toMatch(/^\| a \| b \|$/m);
  });

  it('escapes the repository name in the title', () => {
    const title = md.split('\n')[0];
    expect(title.startsWith('# ')).toBe(true);
    expect(title).toContain(escapeMarkdown(HOSTILE_REPO));
    expect(title).not.toContain('[x](');
  });

  it('escapes paths, package names and rule names', () => {
    expect(md).toContain(escapeMarkdown(HOSTILE_PATH));
    expect(md).toContain(escapeMarkdown(`@evil/pkg|${HOSTILE}`));
    expect(md).toContain(escapeMarkdown(`AWS **Access** Key | ${HOSTILE}`));
    expect(md).not.toContain(HOSTILE);
  });

  it('escapeMarkdown backslash-escapes Markdown, HTML and table syntax', () => {
    expect(escapeMarkdown('a|b')).toBe('a\\|b');
    expect(escapeMarkdown('*x* _y_ `z` [l](u) <h> ~s~ !i #h &e \\')).toBe(
      '\\*x\\* \\_y\\_ \\`z\\` \\[l\\]\\(u\\) \\<h\\> \\~s\\~ \\!i \\#h \\&e \\\\',
    );
    expect(escapeMarkdown('line\nnext\r\nthird')).toBe('line next third');
    expect(escapeMarkdown('- item')).toBe('\\- item');
    expect(escapeMarkdown('+ item')).toBe('\\+ item');
    expect(escapeMarkdown('1. item')).toBe('1\\. item');
    expect(escapeMarkdown('2) item')).toBe('2\\) item');
    expect(escapeMarkdown('1.0.0')).toBe('1.0.0');
    expect(escapeMarkdown('src/app.js')).toBe('src/app.js');
    expect(escapeMarkdown('left-pad')).toBe('left-pad');
    expect(escapeMarkdown(null)).toBe('');
    expect(escapeMarkdown(42)).toBe('42');
  });

  it('never lets an escaped pipe end with a dangling backslash', () => {
    // "a\" + "|" must stay one cell: the backslash is escaped, then the pipe.
    expect(cellPipes(`| ${escapeMarkdown('a\\|b')} |`)).toBe(2);
  });
});

describe('renderReportMarkdown: footer', () => {
  it.each([['full', fullModel], ['minimal', minimalModel], ['unavailable', unavailableModel]])(
    '%s model ends with the actual HTML footer text', (_, makeModel) => {
      const m = makeModel();
      const md = renderReportMarkdown(m, { ...RENDER_OPTIONS, architectureSvgName: SVG });
      const html = renderReportHtml(m, RENDER_OPTIONS);
      expect(md.trimEnd().split('\n').at(-1)).toBe(html.match(/<footer>(.*?)<\/footer>/s)[1]);
      const htmlKeys = [...html.matchAll(/<section[^>]*class="section-([^" ]+)"/g)].map((match) => REPORT_SECTION_LABELS[match[1]]);
      expect(headings(md)).toEqual(htmlKeys);
    },
  );

  it('uses the current date and unknown version just like HTML', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-21T12:00:00Z'));
    try {
      const m = minimalModel();
      const footer = renderReportMarkdown(m).trimEnd().split('\n').at(-1);
      expect(footer).toBe(renderReportHtml(m).match(/<footer>(.*?)<\/footer>/s)[1]);
      expect(footer).toContain('Insight unknown on 21 November 2026.');
    } finally {
      vi.useRealTimers();
    }
  });

  it('lists only rendered sections, including architecture only with an exported SVG', () => {
    const m = fullModel();
    for (const architectureSvgName of [undefined, SVG]) {
      const md = renderReportMarkdown(m, { ...RENDER_OPTIONS, architectureSvgName });
      const footer = md.trimEnd().split('\n').at(-1);
      expect(footer).toContain(`Includes: ${headings(md).join(', ')}.`);
      expect(footer.includes('Architecture')).toBe(Boolean(architectureSvgName));
    }
  });

  it('does not claim a narrative that was deselected', () => {
    const m = fullModel();
    m.options.sections = ['summary'];
    const footer = renderReportMarkdown(m, RENDER_OPTIONS).trimEnd().split('\n').at(-1);
    expect(footer).toContain('Includes: Summary.');
    expect(footer).not.toContain('AI');
  });

});

describe('renderReportMarkdown: golden files', () => {
  it('full model', async () => {
    const md = renderReportMarkdown(fullModel(), { ...RENDER_OPTIONS, architectureSvgName: SVG });
    await expect(md).toMatchFileSnapshot('./golden/report-full.md');
  });

  it('minimal model', async () => {
    const md = renderReportMarkdown(minimalModel(), RENDER_OPTIONS);
    await expect(md).toMatchFileSnapshot('./golden/report-minimal.md');
  });

  it('every section label is a known label', () => {
    const md = renderReportMarkdown(fullModel(), { ...RENDER_OPTIONS, architectureSvgName: SVG });
    for (const h of headings(md)) expect(Object.values(REPORT_SECTION_LABELS)).toContain(h);
  });
});
