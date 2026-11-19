// CDIAG-011 (epic 17 FR-117, NFR-032): the export menu, default filenames,
// keyboard shortcuts and the diagrams:export request check, shared by the
// Diagrams screen and main.
import { describe, it, expect } from 'vitest';
import {
  EXPORT_FORMATS, PNG_SCALE, exportFileName, exportMenu, exportShortcut, shortcutLabel, slug, validateExportRequest,
} from '../../../../src/shared/diagrams/diagramExport.js';

const SHA = 'abcdef1234567890';

describe('export formats', () => {
  it('writes .mmd, .puml, .svg and .png at 2x', () => {
    expect(EXPORT_FORMATS).toEqual(['mmd', 'puml', 'svg', 'png']);
    expect(PNG_SCALE).toBe(2);
  });
});

describe('exportFileName (criterion 2)', () => {
  it('is <repo>-<diagram>-<short sha>.<ext>', () => {
    expect(exportFileName({ repoName: 'harbor', title: 'Database schema', type: 'erd', commitSha: SHA }, 'mmd')).toBe('harbor-database-schema-abcdef1.mmd');
    expect(exportFileName({ repoName: 'My Repo', title: 'Classes in src/models', type: 'class', commitSha: SHA }, 'png')).toBe('my-repo-classes-in-src-models-abcdef1.png');
  });

  it('falls back to the type label without a title and drops the sha segment without a commit', () => {
    expect(exportFileName({ repoName: 'harbor', title: null, type: 'git_graph', commitSha: null }, 'svg')).toBe('harbor-git-graph.svg');
    expect(exportFileName({ repoName: '', title: 'Module graph', type: 'module_graph', commitSha: SHA }, 'puml')).toBe('repo-module-graph-abcdef1.puml');
  });

  it('turns hostile names into a safe file name', () => {
    const n = exportFileName({ repoName: '../../etc', title: '<script>alert("x")</script>\n@enduml', type: 'erd', commitSha: SHA }, 'svg');
    expect(n).toMatch(/^[a-z0-9-]+\.svg$/);
    expect(n).not.toMatch(/[\\/<>:"|?*]/);
    expect(slug('a'.repeat(200)).length).toBeLessThanOrEqual(60);
  });
});

describe('exportMenu (criteria 1, 3, 4)', () => {
  it('lists the prototype items with their shortcuts', () => {
    const items = exportMenu('erd', { mac: true });
    expect(items.map((i) => i.id)).toEqual(['mmd', 'puml', 'svg', 'png', 'copy']);
    expect(items.map((i) => i.label)).toEqual(['Mermaid', 'PlantUML', 'SVG', 'PNG · 2×', 'Copy Mermaid']);
    expect(items.map((i) => i.ext)).toEqual(['.mmd', '.puml', '.svg', '.png', '']);
    expect(items.map((i) => i.shortcut)).toEqual(['⌘⇧M', '', '⌘⇧S', '⌘⇧P', '⌘C']);
    expect(items.every((i) => i.disabled === false && i.reason === null)).toBe(true);
  });

  it('uses Ctrl on Windows and Linux', () => {
    expect(exportMenu('erd', { mac: false }).map((i) => i.shortcut)).toEqual(['Ctrl+Shift+M', '', 'Ctrl+Shift+S', 'Ctrl+Shift+P', 'Ctrl+C']);
    expect(shortcutLabel('M', { shift: true, mac: false })).toBe('Ctrl+Shift+M');
  });

  it('disables PlantUML with a reason for the git graph', () => {
    const puml = exportMenu('git_graph').find((i) => i.id === 'puml');
    expect(puml.disabled).toBe(true);
    expect(puml.reason).toMatch(/PlantUML/);
    expect(exportMenu('git_graph').filter((i) => i.disabled)).toHaveLength(1);
  });

  it('disables picture formats with a reason while there is no drawing', () => {
    const items = exportMenu('erd', { pictureReason: 'Laying out…' });
    expect(items.find((i) => i.id === 'svg')).toMatchObject({ disabled: true, reason: 'Laying out…' });
    expect(items.find((i) => i.id === 'png')).toMatchObject({ disabled: true, reason: 'Laying out…' });
    expect(items.find((i) => i.id === 'mmd').disabled).toBe(false);
  });
});

describe('exportShortcut (criterion 3)', () => {
  const key = (k, over = {}) => ({ key: k, metaKey: false, ctrlKey: true, shiftKey: false, altKey: false, ...over });
  it('maps ⌘⇧M / ⌘⇧S / ⌘⇧P / ⌘C (Ctrl elsewhere)', () => {
    expect(exportShortcut(key('M', { shiftKey: true }))).toBe('mmd');
    expect(exportShortcut(key('s', { shiftKey: true }))).toBe('svg');
    expect(exportShortcut(key('P', { shiftKey: true, ctrlKey: false, metaKey: true }))).toBe('png');
    expect(exportShortcut(key('c'))).toBe('copy');
  });
  it('ignores other keys', () => {
    expect(exportShortcut(key('m'))).toBeNull();
    expect(exportShortcut(key('c', { shiftKey: true }))).toBeNull();
    expect(exportShortcut(key('S', { ctrlKey: false, shiftKey: true }))).toBeNull();
    expect(exportShortcut(key('p', { shiftKey: true, altKey: true }))).toBeNull();
  });
});

describe('validateExportRequest', () => {
  it('accepts text formats as strings and PNG as bytes', () => {
    expect(validateExportRequest({ format: 'mmd', fileName: 'a-b.mmd', data: 'erDiagram\n' })).toEqual({ format: 'mmd', fileName: 'a-b.mmd', data: 'erDiagram\n' });
    const png = validateExportRequest({ format: 'png', fileName: 'a.png', data: new Uint8Array([137, 80, 78, 71]) });
    expect(png.data).toBeInstanceOf(Uint8Array);
    expect(validateExportRequest({ format: 'png', fileName: 'a.png', data: new Uint8Array([1]).buffer }).data).toBeInstanceOf(Uint8Array);
  });

  it('keeps the file name a bare name with the format extension', () => {
    expect(validateExportRequest({ format: 'svg', fileName: '../../evil', data: '<svg/>' }).fileName).toBe('evil.svg');
    expect(validateExportRequest({ format: 'svg', fileName: 'C:\\x\\y:z.svg', data: '<svg/>' }).fileName).toBe('y-z.svg');
    expect(validateExportRequest({ format: 'puml', fileName: '', data: '@startuml\n' }).fileName).toBe('diagram.puml');
  });

  it('rejects bad requests', () => {
    expect(() => validateExportRequest(null)).toThrow(TypeError);
    expect(() => validateExportRequest({ format: 'exe', fileName: 'a', data: '' })).toThrow(TypeError);
    expect(() => validateExportRequest({ format: 'mmd', fileName: 'a', data: 42 })).toThrow(TypeError);
    expect(() => validateExportRequest({ format: 'png', fileName: 'a', data: 'not bytes' })).toThrow(TypeError);
  });
});
