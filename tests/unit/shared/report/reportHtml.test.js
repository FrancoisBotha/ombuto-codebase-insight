// @vitest-environment happy-dom
// SHARE-002 (epic 22 FR-153, NFR-045): the HTML report renderer. One
// self-contained, printable, script-free document used for the preview and the
// HTML / PDF exports: inline CSS (light theme, A4 width, print rules), inline
// SVG score bars and architecture diagram (the Epic 17 diagramSvg renderer),
// system fonts, no script and no external URL, every repo-derived string
// escaped. Golden files: tests/fixtures/report/golden (UPDATE_GOLDEN=1 rewrites them).
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  renderReportHtml,
  reportFooterText,
  renderedSectionKeys,
  escapeHtml,
  formatReportDate,
  REPORT_FONT_STACK,
  AI_WRITTEN_MARK,
} from '../../../../src/shared/report/reportHtml.js';
import { fullModel, minimalModel, hostileModel, emptyModel, HOSTILE, NARRATIVE_TEXT } from '../../../fixtures/report/reportModels.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const GOLDEN = path.join(ROOT, 'tests/fixtures/report/golden');

const OPTS = Object.freeze({ appVersion: '0.1.0', generatedAt: new Date(Date.UTC(2026, 10, 21, 9, 30)) });
const render = (model, opts = {}) => renderReportHtml(model, { ...OPTS, ...opts });
const parse = (html) => new DOMParser().parseFromString(html, 'text/html');
const sectionKeys = (doc) => [...doc.querySelectorAll('section[data-section]')].map((s) => s.getAttribute('data-section'));

function golden(name, actual) {
  const file = path.join(GOLDEN, name);
  if (process.env.UPDATE_GOLDEN === '1' || !fs.existsSync(file)) {
    if (process.env.UPDATE_GOLDEN !== '1') throw new Error(`Missing golden file ${name}; run with UPDATE_GOLDEN=1`);
    fs.writeFileSync(file, actual);
  }
  expect(actual).toBe(fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n'));
}

const PAINT_ATTRS = new Set(['style', 'fill', 'stroke', 'marker-start', 'marker-mid', 'marker-end', 'clip-path', 'mask', 'filter', 'cursor']);

/** No script, no handler, no external reference anywhere in the document. */
function assertInert(html) {
  const doc = parse(html);
  expect(doc.querySelectorAll('script, iframe, object, embed, img, link, base, form, foreignObject, image, use').length).toBe(0);
  expect(html).not.toMatch(/<script/i);
  for (const el of doc.querySelectorAll('*')) {
    for (const a of el.attributes) {
      const name = a.name.toLowerCase();
      expect(name.startsWith('on'), `${el.tagName} ${a.name}`).toBe(false);
      expect(['src', 'href', 'xlink:href', 'srcset', 'action', 'formaction', 'poster', 'background'].includes(name), `${el.tagName} ${a.name}`).toBe(false);
      // CSS and paint attributes may only reference the SVG's own #markers.
      if (PAINT_ATTRS.has(name)) for (const m of a.value.matchAll(/url\(([^)]*)\)/gi)) expect(m[1].trim()).toMatch(/^#[\w-]+$/);
      // no attribute value is a URL (escaped text attributes such as aria-label may only mention one in prose)
      if (name !== 'xmlns') expect(a.value.trim(), `${el.tagName} ${a.name}`).not.toMatch(/^(https?:|data:|file:|blob:|javascript:|\/\/)/i);
    }
  }
  // Every real tag (escaped text holds no '<'): the only URL is the SVG namespace.
  const tags = (html.match(/<[^>]*>/g) ?? []).join('\n').replaceAll('http://www.w3.org/2000/svg', '');
  expect(tags).not.toMatch(/https?:|data:|file:|blob:|javascript:|\/\//i);
  expect(tags).not.toMatch(/\s(src|href)\s*=/i);
  // CSS: one inline <style>, no url(), no @import.
  const styles = [...doc.querySelectorAll('style')].map((s) => s.textContent).join('\n');
  expect(styles).not.toMatch(/url\(|@import|https?:/i);
  return doc;
}

describe('renderReportHtml (SHARE-002)', () => {
  describe('document', () => {
    it('is one complete HTML document with a single inline stylesheet and inline SVG', () => {
      const html = render(fullModel());
      expect(html.startsWith('<!DOCTYPE html>\n<html lang="en">')).toBe(true);
      expect(html.trimEnd().endsWith('</html>')).toBe(true);
      expect(html).toContain('<meta charset="utf-8">');
      const doc = parse(html);
      expect(doc.querySelectorAll('style').length).toBe(1);
      expect(doc.querySelector('title').textContent).toContain('fixture-repo');
      expect(doc.querySelectorAll('svg').length).toBeGreaterThan(1);
    });

    it('uses a light theme, A4 width, print styles with break-inside: avoid on sections and rows, and the system font stack', () => {
      const html = render(fullModel());
      const css = parse(html).querySelector('style').textContent;
      expect(css).toMatch(/color-scheme:\s*light/);
      expect(css).toMatch(/background:\s*#fff(fff)?\b/);
      expect(css).toMatch(/@page\s*\{[^}]*size:\s*A4/);
      expect(css).toMatch(/max-width:\s*210mm/);
      expect(css).toMatch(/@media print/);
      expect(css).toMatch(/section[^{]*\{[^}]*break-inside:\s*avoid/);
      expect(css).toMatch(/tr[^{]*\{[^}]*break-inside:\s*avoid/);
      expect(REPORT_FONT_STACK).toMatch(/^system-ui,/);
      expect(REPORT_FONT_STACK).toMatch(/sans-serif$/);
      expect(css).toContain(`font-family: ${REPORT_FONT_STACK}`);
      // no web fonts
      expect(css).not.toMatch(/@font-face/);
    });

    it('draws the health score and every analysed subscore as an inline SVG bar', () => {
      const doc = parse(render(fullModel()));
      const bars = doc.querySelectorAll('section[data-section="health"] svg[data-bar]');
      expect(bars.length).toBe(1 + fullModel().sections.health.subscores.length);
      const ownership = doc.querySelector('svg[data-bar="ownership"]');
      expect(ownership.querySelector('rect[data-fill]').getAttribute('width')).toBe('33.3');
    });

    it('shows a subscore that is switched off as off, with its reason and no bar fill', () => {
      const m = fullModel();
      m.sections.health.subscores[6] = { ...m.sections.health.subscores[6], status: 'off', score: null, weight: null, tone: 'neutral', reason: 'The secret scan was off for this analysis.' };
      const doc = parse(render(m));
      const row = doc.querySelector('tr[data-subscore="secrets"]');
      expect(row.textContent).toContain('off');
      expect(row.textContent).toContain('The secret scan was off for this analysis.');
      expect(row.querySelector('rect[data-fill]')).toBeNull();
    });

    it('draws the architecture section as the Epic 17 diagram SVG, inline, in light colours', () => {
      const doc = parse(render(fullModel()));
      const sec = doc.querySelector('section[data-section="architecture"]');
      const svg = sec.querySelector('svg[data-diagram]');
      expect(svg).not.toBeNull();
      // diagramSvg's markers and node labels
      expect(svg.querySelector('marker#dg-g-arrow')).not.toBeNull();
      const labels = [...svg.querySelectorAll('text')].map((t) => t.textContent);
      for (const n of fullModel().sections.architecture.diagram.nodes) expect(labels).toContain(n.label);
      // no XML prolog inside HTML; light background, not the dark theme inset
      expect(sec.innerHTML).not.toContain('<?xml');
      expect(sec.innerHTML).not.toContain('#1a1e24');
      expect(sec.innerHTML).toContain('#f4f5f7');
    });

    it('uses a supplied elkjs layout for the diagram when given one', () => {
      const m = fullModel();
      const nodes = {};
      m.sections.architecture.diagram.nodes.forEach((n, i) => { nodes[n.id] = { x: 1000 + i * 200, y: 7, width: 120, height: 36 }; });
      const doc = parse(render(m, { architectureLayout: { kind: 'graph', width: 2000, height: 60, nodes, edges: {} } }));
      const rect = doc.querySelector('svg[data-diagram] rect[x="1000"]');
      expect(rect).not.toBeNull();
    });

    it('says when the architecture graph is capped', () => {
      const m = fullModel();
      Object.assign(m.sections.architecture, { truncated: true, note: 'Showing the 20 largest of 31 modules.' });
      const doc = parse(render(m));
      expect(doc.querySelector('section[data-section="architecture"]').textContent).toContain('Showing the 20 largest of 31 modules.');
    });
  });

  describe('safety (NFR-045)', () => {
    it('has no script, no event handler and no external URL in src, href or CSS url() — full model', () => {
      assertInert(render(fullModel()));
    });

    it('stays inert with hostile paths, package names, rule names, labels and narrative', () => {
      const html = render(hostileModel());
      const doc = assertInert(html);
      // the hostile strings survive only as text
      const text = doc.body.textContent;
      for (const h of HOSTILE) expect(text).toContain(h);
      // the diagram's hostile labels are escaped inside the SVG too
      const svgText = [...doc.querySelectorAll('svg[data-diagram] text')].map((t) => t.textContent).join('\n');
      expect(svgText).toContain('<script>alert(1)</script>');
      // enum-like values were whitelisted: no hostile class names
      for (const el of doc.querySelectorAll('[class]')) expect(el.getAttribute('class')).toMatch(/^[a-z0-9 -]+$/);
      for (const el of doc.querySelectorAll('[data-section]')) expect(el.getAttribute('data-section')).toMatch(/^[a-z]+$/);
    });

    it('escapes the repo name in the title and the app version in the footer', () => {
      const m = fullModel();
      m.repo.name = '</title><script>alert(5)</script>';
      m.sections.summary.repoName = m.repo.name;
      const html = render(m, { appVersion: '<b>9</b>' });
      const doc = assertInert(html);
      expect(doc.querySelector('title').textContent).toContain('</title><script>alert(5)</script>');
      expect(doc.querySelector('footer').textContent).toContain('<b>9</b>');
      expect(doc.querySelectorAll('b').length).toBe(0);
    });

    it('escapeHtml escapes markup and quotes and drops control characters', () => {
      expect(escapeHtml(`<a href="x">'&'</a>\u0000\u0007`)).toBe('&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
      expect(escapeHtml(null)).toBe('');
      expect(escapeHtml(42)).toBe('42');
    });

    it('never includes the narrative provider markup or a source line (renders model text only)', () => {
      const html = render(hostileModel());
      expect(html).not.toContain('<img');
      expect(html).not.toContain('<a ');
      expect(html).not.toContain('<link');
    });
  });

  describe('footer', () => {
    it('reads "Generated locally by Ombuto Codebase Insight <version> on <date>" plus what is included, names hidden, AI narrative marked', () => {
      const doc = parse(render(fullModel()));
      const footer = doc.querySelector('footer').textContent.replace(/\s+/g, ' ').trim();
      expect(footer).toContain('Generated locally by Ombuto Codebase Insight 0.1.0 on 21 November 2026.');
      expect(footer).toContain('Includes: Summary, AI narrative, Health breakdown, Trend, Top hotspots, Key risks, Code quality, Dependency health, Secrets, Architecture.');
      expect(footer).toContain('Metrics and file paths only, no source code.');
      expect(footer).toContain('Contributor names hidden.');
      expect(footer).toContain(`The AI narrative is marked ${AI_WRITTEN_MARK}.`);
    });

    it('adjusts to included names, no AI narrative and the sections actually rendered', () => {
      const text = reportFooterText(minimalModel(), OPTS);
      expect(text).toBe(
        'Generated locally by Ombuto Codebase Insight 0.1.0 on 21 November 2026. Includes: Summary, Health breakdown. ' +
          'Metrics and file paths only, no source code. Contributor names included.',
      );
      expect(text).not.toContain('AI');
    });

    it('marks the AI narrative section itself "✦ AI-written"', () => {
      const doc = parse(render(fullModel()));
      const sec = doc.querySelector('section[data-section="narrative"]');
      expect(sec.textContent).toContain(AI_WRITTEN_MARK);
      expect(sec.textContent).toContain(NARRATIVE_TEXT);
      expect(sec.textContent).toContain('llama3.2:3b');
    });

    it('formats dates as "21 November 2026" (UTC) from a Date, an ISO string or epoch milliseconds', () => {
      expect(formatReportDate(new Date(Date.UTC(2026, 10, 21)))).toBe('21 November 2026');
      expect(formatReportDate('2026-01-02T23:59:00Z')).toBe('2 January 2026');
      expect(formatReportDate(Date.UTC(2025, 4, 9))).toBe('9 May 2025');
      expect(formatReportDate('nope')).toBe('an unknown date');
    });

    it('uses "unknown" for a missing app version', () => {
      expect(reportFooterText(minimalModel(), { generatedAt: OPTS.generatedAt })).toContain('Ombuto Codebase Insight unknown on 21 November 2026.');
    });
  });

  describe('unavailable sections', () => {
    it('omits unavailable sections instead of rendering them empty', () => {
      const m = minimalModel();
      const doc = parse(render(m));
      expect(sectionKeys(doc)).toEqual(['summary', 'health']);
      expect(renderedSectionKeys(m)).toEqual(['summary', 'health']);
      const text = doc.body.textContent;
      for (const reason of ['No previous analysis to compare with.', 'No dependencies found', 'The secret scan is off', 'No modules were found', 'not generated']) {
        expect(text).not.toContain(reason);
      }
      for (const heading of ['Trend', 'Dependency health', 'Secrets', 'Architecture', 'AI narrative']) {
        expect([...doc.querySelectorAll('h2')].map((h) => h.textContent)).not.toContain(heading);
      }
    });

    it('omits sections that are not selected, and a narrative without text', () => {
      const m = fullModel();
      delete m.sections.deps;
      m.sections.narrative.text = '   ';
      expect(renderedSectionKeys(m)).not.toContain('deps');
      expect(renderedSectionKeys(m)).not.toContain('narrative');
      expect(sectionKeys(parse(render(m)))).not.toContain('narrative');
    });

    it('omits an available architecture section whose diagram has nothing to draw', () => {
      const m = fullModel();
      m.sections.architecture.diagram = { ...m.sections.architecture.diagram, nodes: [], edges: [] };
      expect(sectionKeys(parse(render(m)))).not.toContain('architecture');
    });

    it('renders every section of the full model in report order (narrative after the summary)', () => {
      expect(sectionKeys(parse(render(fullModel())))).toEqual([
        'summary', 'narrative', 'health', 'trend', 'hotspots', 'risks', 'quality', 'deps', 'secrets', 'architecture',
      ]);
    });

    it('renders a model with no analysis as its reason and the footer, with no sections', () => {
      const doc = assertInert(render(emptyModel()));
      expect(sectionKeys(doc)).toEqual([]);
      expect(doc.body.textContent).toContain('Analyse a repository first.');
      expect(doc.querySelector('footer').textContent).toContain('Includes: no sections.');
    });
  });

  describe('content', () => {
    it('shows paths, package names, rule names and anonymised owners from the model', () => {
      const doc = parse(render(fullModel()));
      const text = (key) => doc.querySelector(`section[data-section="${key}"]`).textContent;
      expect(text('hotspots')).toContain('src/app.js');
      expect(text('hotspots')).toContain('Contributor A');
      expect(text('risks')).toContain('Committed AWS access key ID in config/app.env');
      expect(text('deps')).toContain('vitest');
      expect(text('deps')).toContain('gpl-lib');
      expect(text('deps')).toContain('GPL-3.0');
      expect(text('secrets')).toContain('AWS access key ID');
      expect(text('secrets')).toContain('config/app.env');
      expect(text('summary')).toContain('Files with a mapped test');
      // labelled "Files with a mapped test", never "coverage" (only the "not line coverage" disclaimer)
      expect(text('summary').replace('not line coverage', '')).not.toMatch(/coverage/i);
      expect(text('trend')).toContain('+1.2');
      expect(text('health')).toContain('provisional-5');
    });

    it('states both dependency check counts, and what the outdated figures cover when the registry missed packages (DEPCK-004)', () => {
      const COVERS = 'Outdated, licence and deprecation figures cover the packages the registry answered for.';
      const deps = (notChecked, registryNotChecked) => {
        const m = fullModel();
        Object.assign(m.sections.deps, { notChecked, registryNotChecked });
        return parse(render(m)).querySelector('section[data-section="deps"]').textContent;
      };
      const missed = deps(3, 521);
      expect(missed).toContain('3 not checked for advisories, 521 not checked against the registry.');
      expect(missed).toContain(COVERS);
      const all = deps(0, 0);
      expect(all).toContain('0 not checked for advisories, 0 not checked against the registry.');
      expect(all).not.toContain(COVERS);
    });

    it('shows the Dependencies sub-score note in the health breakdown (DEPCK-004)', () => {
      const m = fullModel();
      const sub = m.sections.health.subscores.find((s) => s.key === 'dependencies');
      sub.note = '521 packages not checked against the registry (6 direct)';
      const row = parse(render(m)).querySelector('tr[data-subscore="dependencies"]');
      expect(row.textContent).toContain('521 packages not checked against the registry (6 direct)');
    });

    it('rows of tables carry break-inside: avoid through the tr rule', () => {
      const doc = parse(render(fullModel()));
      expect(doc.querySelectorAll('section[data-section="risks"] tbody tr').length).toBe(fullModel().sections.risks.risks.length);
    });
  });

  describe('quality dead code (DEADC-012)', () => {
    it('shows the confident count and names the uncounted possible-dynamic-use and test-only findings', () => {
      const m = fullModel();
      m.sections.quality.deadCode = { count: 2, unreferencedExports: 1, unimportedFiles: 1, unusedPrivates: 0, possibleDynamicUse: 3, testOnlyUse: 4, total: 9 };
      const row = [...parse(render(m)).querySelectorAll('section[data-section="quality"] tr')].find((r) => r.querySelector('th')?.textContent === 'Dead code');
      expect(row.querySelector('td').textContent).toBe(
        '2 (1 unreferenced exports, 1 unimported files, 0 unused privates); not counted: 3 possibly used dynamically, 4 used only by tests',
      );
    });

    it('names the uncounted findings even when no confident finding is left', () => {
      const m = fullModel();
      m.sections.quality.deadCode = { count: 0, unreferencedExports: 0, unimportedFiles: 0, unusedPrivates: 0, possibleDynamicUse: 0, testOnlyUse: 1, total: 1 };
      const row = [...parse(render(m)).querySelectorAll('section[data-section="quality"] tr')].find((r) => r.querySelector('th')?.textContent === 'Dead code');
      expect(row.querySelector('td').textContent).toBe('0; not counted: 1 used only by tests');
    });
  });

  describe('golden files', () => {
    it('full model', () => {
      golden('report-full.html', render(fullModel()));
    });

    it('minimal model', () => {
      golden('report-minimal.html', render(minimalModel()));
    });

    it('is deterministic', () => {
      expect(render(fullModel())).toBe(render(fullModel()));
    });
  });
});
