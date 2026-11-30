// @vitest-environment happy-dom
// CCPP-010 (epic 53 §3 UI and help, §6): the C and C++ labels, colours and
// icons, Inventory's C and C++ language units, empty states that list
// supported languages, the help screens and glossary entries that mention C
// and C++, the assumption register, and the Pipeline help-chat context's
// partial-parse count.
import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia } from 'pinia';
import { languageLabel, languageColor, fileIcon } from '../../../src/renderer/lib/codeLanguage.js';
import { TYPE_NEEDS } from '../../../src/renderer/lib/diagramGalleryModel.js';
import { NO_EXPORTS_NOTE } from '../../../src/renderer/lib/moduleApiViewModel.js';
import { getMetric } from '../../../src/shared/help/glossary.js';
import { buildScreenContext } from '../../../src/main/help/screenContext.js';
import { makeTempDb, seedCommit, fakeBlobSha, COMMIT_A } from '../main/queries/seedInsightDb.js';
import InventoryView from '../../../src/renderer/views/InventoryView.vue';

const root = (rel) => fileURLToPath(new URL('../../../' + rel, import.meta.url));
const read = (rel) => readFileSync(root(rel), 'utf8');
const help = (screen) => read(`src/shared/help/screens/${screen}.md`);
const json = (rel) => JSON.parse(read(rel));
const PALETTE = /^var\(--om-[a-z0-9-]+\)$/;

describe('codeLanguage.js — C and C++ (CCPP-010)', () => {
  it('labels C "C" and C++ "C++"', () => {
    expect(languageLabel('c')).toBe('C');
    expect(languageLabel('cpp')).toBe('C++');
  });

  it('gives C and C++ their own palette colours, whatever the row index', () => {
    for (const id of ['c', 'cpp']) {
      expect(languageColor(id)).toMatch(PALETTE);
      expect(languageColor(id, 3)).toBe(languageColor(id, 0));
      expect(languageColor(id, 5)).toBe(languageColor(id, 0));
    }
    expect(languageColor('c')).not.toBe(languageColor('cpp'));
  });

  it('gives C and C++ files the mdi-language-c / mdi-language-cpp icons in their colour', () => {
    expect(fileIcon('c', false)).toEqual(['mdi-language-c', languageColor('c')]);
    expect(fileIcon('cpp', false)).toEqual(['mdi-language-cpp', languageColor('cpp')]);
  });
});

describe('InventoryView.vue — C and C++ language units (CCPP-010)', () => {
  afterEach(() => {
    delete window.insight;
  });

  const sha = 'c'.repeat(40);
  const C_KINDS = { function: 7, struct: 3, union: 1, enum: 2, typedef: 4, macro: 5, variable: 2, field: 9 };
  const CPP_KINDS = { namespace: 2, class: 4, struct: 1, method: 12, function: 6, typedef: 3, enum: 1, field: 8 };
  const SUMMARY = {
    commitSha: sha,
    totals: { files: 6, sourceFiles: 6, binaryFiles: 0, generatedFiles: 0, lines: 900, sourceLines: 900, bytes: 30000 },
    languages: [
      { language: 'cpp', files: 4, lines: 600, bytes: 20000, share: 0.67 },
      { language: 'c', files: 2, lines: 300, bytes: 10000, share: 0.33 },
    ],
    sizeDistribution: null,
    largestFiles: [],
    folders: [],
  };
  const SYMBOLS = {
    commitSha: sha,
    lines: { total: 900, code: 700, comment: 120, blank: 80 },
    linesByLanguage: [],
    symbols: { functions: 13, classes: 8, methods: 12, types: 3, kinds: {} },
    largestFunctions: [],
    languageUnits: [
      { language: 'c', symbols: 33, exports: 9, kinds: C_KINDS },
      { language: 'cpp', symbols: 37, exports: 20, kinds: CPP_KINDS },
    ],
  };

  async function mountTab(label) {
    window.insight = { inventory: { summary: async () => SUMMARY, symbols: async () => SYMBOLS } };
    const wrapper = mount(InventoryView, {
      global: { plugins: [createPinia()], directives: { hover: {} }, stubs: { Teleport: true } },
    });
    await flushPromises();
    const tab = wrapper.findAll('button').find((b) => b.text() === label);
    expect(tab, `${label} tab`).toBeTruthy();
    await tab.trigger('click');
    return wrapper;
  }

  const unitCell = (wrapper, label) => {
    const lbl = wrapper.find('[data-test="units"]').findAll('span').find((s) => s.text() === label);
    expect(lbl, `unit ${label}`).toBeTruthy();
    return (lbl.element.closest('.om-tooltip-root') ?? lbl.element).nextElementSibling;
  };

  it('has a C tab that counts C functions, structs, unions, enums, typedefs and macros', async () => {
    const wrapper = await mountTab('C');
    expect(unitCell(wrapper, 'Functions').textContent).toBe('7');
    expect(unitCell(wrapper, 'Structs').textContent).toBe('3');
    expect(unitCell(wrapper, 'Unions').textContent).toBe('1');
    expect(unitCell(wrapper, 'Enums').textContent).toBe('2');
    expect(unitCell(wrapper, 'Typedefs').textContent).toBe('4');
    expect(unitCell(wrapper, 'Macros').textContent).toBe('5');
    expect(wrapper.text()).not.toContain('Not detected in this repository');
    wrapper.unmount();
  });

  it('has a C++ tab that counts C++ functions, methods, classes and namespaces', async () => {
    const wrapper = await mountTab('C++');
    expect(unitCell(wrapper, 'Functions').textContent).toBe('6');
    expect(unitCell(wrapper, 'Methods').textContent).toBe('12');
    expect(unitCell(wrapper, 'Classes / structs').textContent).toBe('5');
    expect(unitCell(wrapper, 'Namespaces').textContent).toBe('2');
    expect(unitCell(wrapper, 'Type aliases').textContent).toBe('3');
    expect(wrapper.text()).not.toContain('Not detected in this repository');
    wrapper.unmount();
  });
});

describe('empty states treat C and C++ as supported (CCPP-010)', () => {
  it('Complexity lists C and C++ among the supported languages', () => {
    expect(read('src/renderer/views/ComplexityView.vue')).toMatch(/supported language \([^)]*\bC, C\+\+[^)]*\)/);
  });

  it('class diagrams and Module API say C and C++ code qualifies', () => {
    expect(TYPE_NEEDS.class).toMatch(/\bC\b[^+]/);
    expect(TYPE_NEEDS.class).toContain('C++');
    expect(NO_EXPORTS_NOTE).toContain('C++');
    expect(read('src/renderer/lib/stateTestApiModel.js')).toMatch(/module_api:[^\n]*C\+\+/);
  });

  it('Dependencies and the package tree list conan.lock and vcpkg.json among the supported lockfiles', () => {
    expect(read('src/renderer/views/DepsView.vue')).toMatch(/const LOCKFILES = '[^']*conan\.lock[^']*vcpkg\.json/);
    expect(TYPE_NEEDS.package_tree).toContain('conan.lock');
  });
});

describe('help screens and glossary mention C and C++ (CCPP-010)', () => {
  it.each(['complexity', 'architecture', 'quality', 'deps', 'diagrams', 'inventory'])('%s help mentions C++', (screen) => {
    expect(help(screen)).toMatch(/C\+\+|conan\.lock/);
  });

  it('Complexity help lists C and C++ as supported languages', () => {
    expect(help('complexity')).toMatch(/supported languages are [^.]*\bC, C\+\+/);
  });

  it('Architecture help explains include roots', () => {
    const text = help('architecture');
    expect(text).toMatch(/#include/);
    expect(text).toMatch(/include roots/i);
    expect(text).toMatch(/CMakeLists\.txt/);
    expect(text).toMatch(/compile_commands\.json/);
  });

  it('Architecture help explains that macros can leave files partially parsed', () => {
    expect(help('architecture')).toMatch(/parsed partially \(macros\)/);
    expect(help('architecture')).toMatch(/macro/i);
  });

  it('Code Quality help names the C/C++ smells, dead-code rules and test frameworks', () => {
    const text = help('quality');
    expect(text).toMatch(/goto/);
    expect(text).toMatch(/strcpy/);
    expect(text).toMatch(/static/);
    expect(text).toMatch(/GoogleTest/);
  });

  it('Dependencies help names conan.lock and vcpkg.json', () => {
    expect(help('deps')).toContain('conan.lock');
    expect(help('deps')).toContain('vcpkg.json');
  });

  it('Diagrams help says class diagrams cover C structs and C++ classes', () => {
    expect(help('diagrams')).toMatch(/Class diagram:[^\n]*C\+\+/);
  });

  it('glossary entries that list ecosystems or per-language rules mention C and C++', () => {
    expect(getMetric('package_count').long).toMatch(/Conan/);
    expect(getMetric('package_count').long).toMatch(/vcpkg/);
    expect(getMetric('untested_files').long).toMatch(/_test\.cpp|test_foo\.c/);
    expect(getMetric('smells').long).toMatch(/C\/C\+\+|C\+\+/);
    expect(getMetric('dead_code').long).toMatch(/static/);
  });
});

describe('assumptions describe C and C++ correctly (CCPP-010)', () => {
  const byId = (file, id) => json(file).entries.find((e) => e.id === id);

  it.each(['src/shared/help/assumptions.manual.json', 'src/shared/help/assumptions.json'])('%s: anti-patterns are not checked for C and C++', (file) => {
    expect(byId(file, 'antipatterns.languages.out-of-scope').statement).toMatch(/C and C\+\+ code is not checked/);
  });

  it.each(['src/shared/help/assumptions.manual.json', 'src/shared/help/assumptions.json'])('%s: tests map C and C++ files by name and include', (file) => {
    expect(byId(file, 'quality.tests').statement).toMatch(/foo_test\.cpp/);
  });

  it.each(['src/shared/help/assumptions.manual.json', 'src/shared/help/assumptions.json'])('%s: an exported C/C++ function with no caller is not dead code', (file) => {
    const entry = byId(file, 'quality.dead_code.c-family');
    expect(entry.statement).toMatch(/C and C\+\+/);
    expect(entry.statement).toMatch(/exported function[^.]*never reported/);
  });
});

describe('screenContext.js — Pipeline partial parses (CCPP-010)', () => {
  it('the indexing context gives the C/C++ files parsed partially (macros)', () => {
    const { db, cleanup } = makeTempDb();
    try {
      seedCommit(db, {
        commitSha: COMMIT_A,
        files: [
          { path: 'src/a.c', lines: 10, language: 'c' },
          { path: 'src/b.cpp', lines: 10, language: 'cpp' },
          { path: 'src/c.cpp', lines: 10, language: 'cpp' },
        ],
        stages: { load_reporting: { status: 'done' } },
      });
      const mark = db.prepare("UPDATE raw_blob SET parse_status = 'parsed', parse_error = ? WHERE blob_sha = ?");
      mark.run('parsed partially (macros): 1 ERROR node', fakeBlobSha(`${COMMIT_A}:src/a.c`));
      mark.run('parsed partially (macros): 2 ERROR nodes', fakeBlobSha(`${COMMIT_A}:src/b.cpp`));
      const c = buildScreenContext(db, { screen: 'indexing' }, { commitSha: COMMIT_A });
      expect(c.text).toContain('2 C/C++ files parsed partially (macros)');
      expect(c.facts.partialCFamilyFiles).toBe(2);
    } finally {
      cleanup?.();
    }
  });
});
