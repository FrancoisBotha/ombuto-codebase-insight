// @vitest-environment happy-dom
// RUBY-010 (epic 30 §3 UI and help, §6): Ruby's label, colour and icon,
// Inventory's Ruby language units, empty states that list supported
// languages, and the help screens and glossary entries that mention Ruby.
import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia } from 'pinia';
import { languageLabel, languageColor, fileIcon } from '../../../src/renderer/lib/codeLanguage.js';
import { TYPE_NEEDS } from '../../../src/renderer/lib/diagramGalleryModel.js';
import { NO_EXPORTS_NOTE } from '../../../src/renderer/lib/moduleApiViewModel.js';
import { getMetric } from '../../../src/shared/help/glossary.js';
import InventoryView from '../../../src/renderer/views/InventoryView.vue';

const root = (rel) => fileURLToPath(new URL('../../../' + rel, import.meta.url));
const read = (rel) => readFileSync(root(rel), 'utf8');
const help = (screen) => read(`src/shared/help/screens/${screen}.md`);

describe('codeLanguage.js — Ruby (RUBY-010)', () => {
  it('labels Ruby "Ruby"', () => {
    expect(languageLabel('ruby')).toBe('Ruby');
  });

  it('colours Ruby with the palette red', () => {
    expect(languageColor('ruby')).toBe('var(--om-tone-red-fg)');
    expect(languageColor('ruby', 3)).toBe('var(--om-tone-red-fg)');
  });

  it('gives Ruby files the mdi-language-ruby icon in the palette red', () => {
    expect(fileIcon('ruby', false)).toEqual(['mdi-language-ruby', 'var(--om-tone-red-fg)']);
  });
});

describe('InventoryView.vue — Ruby language units (RUBY-010)', () => {
  afterEach(() => {
    delete window.insight;
  });

  const SUMMARY = {
    commitSha: 'b'.repeat(40),
    totals: { files: 4, sourceFiles: 4, binaryFiles: 0, generatedFiles: 0, lines: 300, sourceLines: 300, bytes: 9000 },
    languages: [{ language: 'ruby', files: 4, lines: 300, bytes: 9000, share: 1 }],
    sizeDistribution: null,
    largestFiles: [],
    folders: [],
  };
  const SYMBOLS = {
    commitSha: 'b'.repeat(40),
    lines: { total: 300, code: 220, comment: 40, blank: 40 },
    linesByLanguage: [{ language: 'ruby', files: 4, total: 300, code: 220, comment: 40, blank: 40 }],
    symbols: { functions: 2, classes: 3, methods: 11, types: 0, kinds: { class: 3, module: 2, method: 11, function: 2, field: 5 } },
    largestFunctions: [],
    languageUnits: [{ language: 'ruby', symbols: 23, exports: 16, kinds: { class: 3, module: 2, method: 11, function: 2, field: 5 } }],
  };

  async function mountRuby() {
    window.insight = { inventory: { summary: async () => SUMMARY, symbols: async () => SYMBOLS } };
    const wrapper = mount(InventoryView, {
      global: { plugins: [createPinia()], directives: { hover: {} }, stubs: { Teleport: true } },
    });
    await flushPromises();
    const tab = wrapper.findAll('button').find((b) => b.text() === 'Ruby');
    expect(tab, 'Ruby tab').toBeTruthy();
    await tab.trigger('click');
    return wrapper;
  }

  const unitCell = (wrapper, label) => {
    const lbl = wrapper.find('[data-test="units"]').findAll('span').find((s) => s.text() === label);
    expect(lbl, `unit ${label}`).toBeTruthy();
    return (lbl.element.closest('.om-tooltip-root') ?? lbl.element).nextElementSibling;
  };

  it('has a Ruby tab that counts Ruby methods, classes and modules', async () => {
    const wrapper = await mountRuby();
    expect(unitCell(wrapper, 'Methods').textContent).toBe('11');
    expect(unitCell(wrapper, 'Classes').textContent).toBe('3');
    expect(unitCell(wrapper, 'Modules').textContent).toBe('2');
    expect(wrapper.text()).not.toContain('Not detected in this repository');
    wrapper.unmount();
  });
});

describe('empty states treat Ruby as supported (RUBY-010)', () => {
  it('Complexity lists Ruby among the supported languages', () => {
    expect(read('src/renderer/views/ComplexityView.vue')).toMatch(/supported language \([^)]*Ruby[^)]*\)/);
  });

  it('class diagrams and Module API say Ruby code qualifies', () => {
    expect(TYPE_NEEDS.class).toContain('Ruby');
    expect(NO_EXPORTS_NOTE).toContain('Ruby');
    expect(read('src/renderer/lib/stateTestApiModel.js')).toMatch(/module_api:[^\n]*Ruby/);
  });

  it('Dependencies lists Gemfile.lock among the supported lockfiles', () => {
    expect(read('src/renderer/views/DepsView.vue')).toMatch(/const LOCKFILES = '[^']*Gemfile\.lock/);
  });
});

describe('help screens and glossary mention Ruby (RUBY-010)', () => {
  it.each(['complexity', 'architecture', 'quality', 'deps', 'diagrams', 'inventory'])('%s help mentions Ruby', (screen) => {
    expect(help(screen)).toMatch(/Ruby|Gemfile\.lock/);
  });

  it('Complexity help lists Ruby as a supported language', () => {
    expect(help('complexity')).toMatch(/supported languages are [^.]*Ruby/);
  });

  it('Dependencies help names Gemfile.lock', () => {
    expect(help('deps')).toContain('Gemfile.lock');
  });

  // RUBY-010 said Rails graphs look sparse until epic 31; RAILS-009 replaced that with how the edges are found.
  it('Architecture help says how a Rails app gets its import edges (constant references, Zeitwerk)', () => {
    const text = help('architecture');
    expect(text).toMatch(/Rails/);
    expect(text).toMatch(/constant/);
    expect(text).toMatch(/Zeitwerk/);
  });

  it('glossary entries that list ecosystems or per-language rules mention Ruby', () => {
    expect(getMetric('package_count').long).toMatch(/Bundler|RubyGems/);
    expect(getMetric('untested_files').long).toMatch(/Ruby|_spec\.rb/);
  });
});
